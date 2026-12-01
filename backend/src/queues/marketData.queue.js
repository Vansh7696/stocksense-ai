import { Queue, Worker } from 'bullmq';
import { getQueueConnectionOptions } from './connection.js';
import { addAlertEvaluationJob } from './alert.queue.js';
import defaultIngestionService, {
  ALLOWED_INGESTION_EXCHANGES,
} from '../services/historical/historicalIngestion.service.js';
import defaultPrisma from '../config/prisma.js';
import { fetchLatestChronologicalCandles } from '../utils/candleQuery.js';
import { AppError } from '../middleware/errorHandler.js';
import logger from '../utils/logger.js';

export const MARKET_DATA_QUEUE_NAME = 'stocksense-market-data-ingestion';

const INTERVAL_ALIAS_MAP = {
  day: '1D',
  daily: '1D',
  '1d': '1D',
  week: '1W',
  '1w': '1W',
  month: '1M',
  '1m': '1m',
};

export function normalizeIngestionInterval(interval = '1D') {
  const raw = String(interval || '1D').trim();
  if (raw === '1M') return '1M';
  return INTERVAL_ALIAS_MAP[raw.toLowerCase()] || raw;
}

export function normalizeAndValidateExchange(exchange = 'NSE') {
  const raw = exchange === undefined ? 'NSE' : exchange;
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!ALLOWED_INGESTION_EXCHANGES.has(normalized)) {
    throw new AppError(
      `Unsupported exchange "${exchange}". Allowed exchanges: ${Array.from(ALLOWED_INGESTION_EXCHANGES).join(', ')}.`,
      400,
      'INVALID_EXCHANGE'
    );
  }
  return normalized;
}

let marketDataQueueInstance = null;

export function getMarketDataQueue() {
  if (!marketDataQueueInstance) {
    marketDataQueueInstance = new Queue(MARKET_DATA_QUEUE_NAME, {
      connection: getQueueConnectionOptions(),
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 2000 },
      },
    });
  }
  return marketDataQueueInstance;
}

/**
 * Safely and idempotently closes the MarketData BullMQ Queue handle if initialized.
 */
export async function closeMarketDataQueue() {
  if (!marketDataQueueInstance) return;
  const queueToClose = marketDataQueueInstance;
  marketDataQueueInstance = null;
  await queueToClose.close();
}

/**
 * Enqueue a market data ingestion task.
 *
 * @param {{ symbol: string, exchange?: string, interval?: string, startDate?: string, endDate?: string, incremental?: boolean }} data
 * @returns {Promise<Job>}
 */
export async function addMarketDataIngestionJob(data) {
  const queue = getMarketDataQueue();
  const normalizedExchange = normalizeAndValidateExchange(data?.exchange);
  const normalizedInterval = normalizeIngestionInterval(data?.interval || '1D');
  const dedupKey = `ingest-${String(data?.symbol || '').toUpperCase()}-${normalizedExchange}-${normalizedInterval}-${data?.startDate || 'all'}`;

  return queue.add('ingest-historical-candles', {
    ...data,
    exchange: normalizedExchange,
    interval: normalizedInterval,
  }, {
    jobId: dedupKey,
  });
}

/**
 * Builds the concrete processor for MarketDataWorker jobs.
 * Runs idempotent historical ingestion (preserving Redis distributed locking),
 * propagates exchange selection, and enqueues downstream alert evaluation when fresh prices are persisted.
 */
export function buildMarketDataProcessor({
  ingestionService = defaultIngestionService,
  enqueueAlertJob = addAlertEvaluationJob,
  prismaClient = defaultPrisma,
} = {}) {
  return async (job) => {
    const {
      symbol,
      exchange = 'NSE',
      interval = '1D',
      startDate,
      endDate,
      incremental,
    } = job.data || {};

    if (!symbol) {
      throw new Error('MarketDataWorker job requires a target stock symbol.');
    }

    const normalizedExchange = normalizeAndValidateExchange(exchange);
    const normalizedInterval = normalizeIngestionInterval(interval);
    logger.info(`[MarketDataWorker] Processing ingestion job ${job.id} for ${symbol} (${normalizedExchange}, ${normalizedInterval})`);

    const ingestionSummary = await ingestionService.ingest({
      symbol,
      exchange: normalizedExchange,
      interval: normalizedInterval,
      from: startDate,
      to: endDate,
      incremental: incremental !== undefined ? Boolean(incremental) : (!startDate && !endDate),
    });

    if (ingestionSummary.status === 'FAILED') {
      throw new Error(`Historical ingestion failed for ${symbol} (${normalizedExchange}, ${normalizedInterval}).`);
    }

    let alertsEnqueued = 0;
    const stock = await prismaClient.stock.findFirst({
      where: {
        symbol: String(symbol).trim().toUpperCase(),
        exchange: { code: normalizedExchange },
        isActive: true,
      },
      select: { id: true, symbol: true },
    });

    if (stock && (ingestionSummary.totalInserted > 0 || ingestionSummary.totalUpdated > 0)) {
      const { candles } = await fetchLatestChronologicalCandles({
        prismaClient,
        stockId: stock.id,
        interval: normalizedInterval,
        limit: 2,
      });
      if (candles.length > 0) {
        const latestBar = candles[candles.length - 1];
        const prevBar = candles.length >= 2 ? candles[candles.length - 2] : null;
        await enqueueAlertJob({
          stockId: stock.id,
          symbol: stock.symbol,
          currentPrice: parseFloat(latestBar.close.toString()),
          previousClose: prevBar ? parseFloat(prevBar.close.toString()) : undefined,
          candleTimestamp: latestBar.timestamp instanceof Date
            ? latestBar.timestamp.toISOString()
            : String(latestBar.timestamp),
        });
        alertsEnqueued = 1;
      }
    }

    return {
      status: ingestionSummary.status,
      symbol,
      exchange: normalizedExchange,
      interval: normalizedInterval,
      inserted: ingestionSummary.totalInserted || 0,
      updated: ingestionSummary.totalUpdated || 0,
      alertsEnqueued,
      processedAt: new Date().toISOString(),
    };
  };
}

/**
 * Creates and starts a BullMQ worker to process market data ingestion jobs.
 *
 * @param {{ concurrency?: number, processor?: Function, ingestionService?: Object, enqueueAlertJob?: Function, prismaClient?: Object }} [options]
 * @returns {Worker}
 */
export function createMarketDataWorker(options = {}) {
  const processor = options.processor || buildMarketDataProcessor(options);

  const worker = new Worker(
    MARKET_DATA_QUEUE_NAME,
    processor,
    {
      connection: getQueueConnectionOptions(),
      concurrency: options.concurrency || 2,
    }
  );

  worker.on('completed', (job) => {
    logger.info(`[MarketDataWorker] Ingestion job ${job.id} for ${job.data.symbol} completed successfully.`);
  });

  worker.on('failed', (job, err) => {
    logger.error(`[MarketDataWorker] Ingestion job ${job?.id} failed: ${err.message}`, {
      jobId: job?.id,
      symbol: job?.data?.symbol,
      error: err.message,
    });
  });

  return worker;
}
