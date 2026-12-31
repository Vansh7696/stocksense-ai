import { Queue, Worker } from 'bullmq';
import { config } from '../config/index.js';
import { getQueueConnectionOptions } from './connection.js';
import { addAlertEvaluationJob } from './alert.queue.js';
import defaultIngestionService, {
  ALLOWED_INGESTION_EXCHANGES,
  INITIAL_NSE_EQUITIES,
  getKolkataDateString,
} from '../services/historical/historicalIngestion.service.js';
import defaultPrisma from '../config/prisma.js';
import { fetchLatestChronologicalCandles } from '../utils/candleQuery.js';
import {
  isTradingDay,
  getExchangeHoliday,
  getLatestExpectedCompletedTradingDay,
  isIntradaySessionComplete,
  toKolkataDateString,
} from '../utils/tradingCalendar.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  resolveCanonicalIntervalOrThrow,
  isIntradayInterval,
} from '../utils/intervals.js';
import logger from '../utils/logger.js';

export const MARKET_DATA_QUEUE_NAME = 'stocksense-market-data-ingestion';
export const DAILY_SYNC_SCHEDULER_ID = 'daily-post-market-ohlcv-sync';
export const DEFAULT_DAILY_SYNC_CRON = '0 16 * * 1-5';
export const DEFAULT_DAILY_SYNC_TIMEZONE = 'Asia/Kolkata';

const TERMINAL_JOB_STATES = new Set(['completed', 'failed']);
const MAX_JOB_RUN_SUFFIX = 100;

export function normalizeIngestionInterval(interval = '1D') {
  return resolveCanonicalIntervalOrThrow(interval);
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
    marketDataQueueInstance.on('error', (err) => {
      logger.warn(`[MarketDataQueue] Redis/BullMQ queue error: ${err.message}`);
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

function sanitizeJobIdSegment(value) {
  return String(value || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_');
}

function resolveTargetDescriptor(data = {}) {
  if (Array.isArray(data.symbols) && data.symbols.length > 0) {
    const cleaned = [...new Set(data.symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean))].sort();
    return cleaned.length === INITIAL_NSE_EQUITIES.length &&
      INITIAL_NSE_EQUITIES.every((s) => cleaned.includes(s))
      ? 'ALL'
      : cleaned.join('_');
  }
  if (data.all) return 'ALL';
  return String(data.symbol || '').trim().toUpperCase();
}

/**
 * Builds a deterministic, BullMQ-safe (colon-free) job identifier scoped by
 * symbol/target, exchange, interval, and date/window.
 */
export function buildMarketDataJobId(data = {}, options = {}) {
  const normalizedExchange = normalizeAndValidateExchange(data?.exchange);
  const normalizedInterval = normalizeIngestionInterval(data?.interval || '1D');
  const target = sanitizeJobIdSegment(resolveTargetDescriptor(data) || 'UNKNOWN');

  let windowSegment;
  if (data?.startDate || data?.endDate) {
    windowSegment = `range-${sanitizeJobIdSegment(data.startDate || 'open')}-${sanitizeJobIdSegment(data.endDate || 'open')}`;
  } else {
    const syncDate = options.syncDate || data?.syncDate || getKolkataDateString(options.now || new Date());
    windowSegment = `inc-${sanitizeJobIdSegment(syncDate)}`;
  }

  const base = `ingest-${target}-${normalizedExchange}-${sanitizeJobIdSegment(normalizedInterval)}-${windowSegment}`;
  if (options.runNumber && options.runNumber > 1) {
    return `${base}-r${options.runNumber}`;
  }
  return base;
}

/**
 * Resolves the next safe jobId for enqueueing without deleting historical completed/failed jobs
 * and while preserving deduplication for genuinely concurrent waiting/active/delayed jobs.
 */
async function resolveDeduplicatedJobId(queue, baseJobId) {
  if (!queue || typeof queue.getJob !== 'function') {
    return baseJobId;
  }

  for (let run = 1; run <= MAX_JOB_RUN_SUFFIX; run++) {
    const candidateId = run === 1 ? baseJobId : `${baseJobId}-r${run}`;
    const existingJob = await queue.getJob(candidateId);
    if (!existingJob) {
      return candidateId;
    }

    const state = typeof existingJob.getState === 'function'
      ? await existingJob.getState()
      : null;

    if (!TERMINAL_JOB_STATES.has(state)) {
      // Active / waiting / delayed / paused job with same scope -> deduplicate concurrently
      return candidateId;
    }
  }

  return `${baseJobId}-${Date.now()}`;
}

/**
 * Enqueue a market data ingestion task.
 *
 * - Scopes jobId by symbol(s), exchange, interval, and date/window (IST).
 * - Preserves BullMQ deduplication while a matching job is active/waiting/delayed.
 * - Never blocks future incremental jobs behind retained completed/failed history.
 *
 * @param {{ symbol?: string, symbols?: string[], all?: boolean, exchange?: string, interval?: string, startDate?: string, endDate?: string, incremental?: boolean, syncDate?: string }} data
 * @param {{ queue?: Queue, jobId?: string, now?: Date, syncDate?: string }} [options]
 * @returns {Promise<Job>}
 */
export async function addMarketDataIngestionJob(data, options = {}) {
  const queue = options.queue || getMarketDataQueue();
  const normalizedExchange = normalizeAndValidateExchange(data?.exchange);
  const normalizedInterval = normalizeIngestionInterval(data?.interval || '1D');

  const baseJobId = options.jobId
    ? sanitizeJobIdSegment(options.jobId)
    : buildMarketDataJobId(
        {
          ...data,
          exchange: normalizedExchange,
          interval: normalizedInterval,
        },
        options
      );

  const selectedJobId = options.jobId
    ? baseJobId
    : await resolveDeduplicatedJobId(queue, baseJobId);

  return queue.add(
    'ingest-historical-candles',
    {
      ...data,
      exchange: normalizedExchange,
      interval: normalizedInterval,
    },
    {
      jobId: selectedJobId,
    }
  );
}

function resolveSyncTargets(explicitSymbols) {
  if (Array.isArray(explicitSymbols) && explicitSymbols.length > 0) {
    const cleaned = explicitSymbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
    if (cleaned.length > 0) {
      return { symbols: cleaned, useAll: false };
    }
  }
  const configuredSymbols = config.marketDataSync?.symbols;
  if (Array.isArray(configuredSymbols) && configuredSymbols.length > 0) {
    return { symbols: configuredSymbols, useAll: false };
  }
  return { symbols: INITIAL_NSE_EQUITIES, useAll: true };
}

/**
 * Registers (or idempotently updates) the automated post-market daily NSE EOD
 * incremental synchronization schedule using BullMQ Job Schedulers.
 *
 * Default: Monday–Friday at 16:00 Asia/Kolkata.
 */
export async function registerDailyMarketSyncSchedule(options = {}) {
  const queue = options.queue || getMarketDataQueue();
  const schedulerId = options.schedulerId || DAILY_SYNC_SCHEDULER_ID;
  const pattern = options.pattern || config.marketDataSync?.cron || DEFAULT_DAILY_SYNC_CRON;
  const tz = options.tz || config.marketDataSync?.timezone || DEFAULT_DAILY_SYNC_TIMEZONE;
  const exchange = normalizeAndValidateExchange(
    options.exchange || config.marketDataSync?.exchange || 'NSE'
  );
  const interval = normalizeIngestionInterval(
    options.interval || config.marketDataSync?.interval || '1D'
  );
  const { symbols, useAll } = resolveSyncTargets(options.symbols);

  const scheduledJob = await queue.upsertJobScheduler(
    schedulerId,
    {
      pattern,
      tz,
    },
    {
      name: 'scheduled-daily-ohlcv-sync',
      data: {
        symbols,
        all: useAll,
        exchange,
        interval,
        incremental: true,
        scheduled: true,
      },
      opts: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
      },
    }
  );

  logger.info(`[MarketDataScheduler] Registered idempotent daily market sync schedule "${schedulerId}"`, {
    schedulerId,
    pattern,
    tz,
    exchange,
    interval,
    symbols,
  });

  return scheduledJob;
}

/**
 * Reads current daily scheduler metadata from BullMQ/Redis.
 */
export async function getDailyMarketSyncScheduleStatus(options = {}) {
  const queue = options.queue || getMarketDataQueue();
  const schedulerId = options.schedulerId || DAILY_SYNC_SCHEDULER_ID;
  if (typeof queue.getJobScheduler === 'function') {
    return queue.getJobScheduler(schedulerId);
  }
  if (typeof queue.getJobSchedulers === 'function') {
    const list = await queue.getJobSchedulers();
    return Array.isArray(list) ? list.find((s) => s.id === schedulerId || s.key === schedulerId) || null : null;
  }
  return null;
}

/**
 * Removes the registered daily market sync scheduler if present.
 */
export async function removeDailyMarketSyncSchedule(options = {}) {
  const queue = options.queue || getMarketDataQueue();
  const schedulerId = options.schedulerId || DAILY_SYNC_SCHEDULER_ID;
  if (typeof queue.removeJobScheduler === 'function') {
    return queue.removeJobScheduler(schedulerId);
  }
  return false;
}

/**
 * Enqueues an immediate incremental market-data synchronization job for development
 * or operational catch-up without waiting for the scheduled 16:00 IST window.
 */
export async function triggerManualMarketSync(options = {}) {
  const exchange = normalizeAndValidateExchange(
    options.exchange || config.marketDataSync?.exchange || 'NSE'
  );
  const interval = normalizeIngestionInterval(
    options.interval || config.marketDataSync?.interval || '1D'
  );
  const { symbols, useAll } = resolveSyncTargets(options.symbols);

  return addMarketDataIngestionJob(
    {
      symbols,
      all: useAll,
      exchange,
      interval,
      incremental: true,
      manual: true,
    },
    options
  );
}

/**
 * Enqueues a non-OHLCV data-intelligence or feed-sync background job onto MarketDataQueue.
 */
export async function addMonitoringJob(jobName, payload = {}, options = {}) {
  const allowed = [
    'sync-news-feeds',
    'sync-fundamentals',
    'evaluate-drift',
    'audit-data-quality',
    'recompute-contextual-sentiment',
  ];
  if (!allowed.includes(jobName)) {
    throw new Error(`Unsupported monitoring job type: ${jobName}`);
  }
  const queue = getMarketDataQueue();
  return queue.add(jobName, payload, options);
}

/**
 * Builds the concrete processor for MarketDataWorker jobs.
 * Runs idempotent historical ingestion (preserving Redis distributed locking),
 * skips non-trading days safely when already current, fails loudly on partial/failed
 * symbol runs so BullMQ retries trigger, and enqueues downstream alert evaluation.
 */
export function buildMarketDataProcessor({
  ingestionService = defaultIngestionService,
  enqueueAlertJob = addAlertEvaluationJob,
  prismaClient = defaultPrisma,
  nowProvider = () => new Date(),
} = {}) {
  return async (job) => {
    if (job?.name === 'sync-news-feeds') {
      const { default: newsService } = await import('../services/news.service.js');
      return newsService.syncConfiguredNewsFeeds(job.data || {});
    }
    if (job?.name === 'recompute-contextual-sentiment') {
      const { default: newsService } = await import('../services/news.service.js');
      return newsService.recomputeStaleArticleSentiments(job.data || {});
    }
    if (job?.name === 'sync-fundamentals') {
      const { default: fundamentalsService } = await import('../services/fundamentals.service.js');
      return fundamentalsService.syncConfiguredFundamentals(job.data || {});
    }
    if (job?.name === 'evaluate-drift') {
      const { default: featureDriftService } = await import('../services/monitoring/featureDrift.service.js');
      return featureDriftService.evaluateStockFeatureDrift(job.data || {});
    }
    if (job?.name === 'audit-data-quality') {
      const { default: dataQualityService } = await import('../services/monitoring/dataQuality.service.js');
      return dataQualityService.runDataQualityAudit(job.data || {});
    }

    const {
      symbol,
      symbols,
      all,
      exchange = 'NSE',
      interval = '1D',
      startDate,
      endDate,
      incremental,
      scheduled = false,
    } = job.data || {};

    const hasBatchTargets = Boolean(all) || (Array.isArray(symbols) && symbols.length > 0);
    if (!symbol && !hasBatchTargets) {
      throw new Error('MarketDataWorker job requires a target stock symbol.');
    }

    const normalizedExchange = normalizeAndValidateExchange(exchange);
    const normalizedInterval = normalizeIngestionInterval(interval);
    const targetSymbols = Array.isArray(symbols) && symbols.length > 0
      ? symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
      : (all ? INITIAL_NSE_EQUITIES : [String(symbol).trim().toUpperCase()]);

    const now = nowProvider();
    const todayKolkata = getKolkataDateString(now);

    logger.info(
      `[MarketDataWorker] Processing ingestion job ${job.id} for ${hasBatchTargets ? targetSymbols.join(',') : symbol} (${normalizedExchange}, ${normalizedInterval})`,
      { jobId: job.id, scheduled: Boolean(scheduled), exchange: normalizedExchange, interval: normalizedInterval }
    );

    // Non-trading day guard for scheduled runs: if exchange is closed today (weekend/holiday)
    // and all target symbols already hold the latest expected completed trading day, skip safely
    // without touching Upstox or existing rows.
    let effectiveEndDate = endDate;
    if (scheduled && !startDate && !endDate && !isTradingDay(todayKolkata)) {
      const expectedTradingDay = getLatestExpectedCompletedTradingDay(now);
      const holidayName = getExchangeHoliday(todayKolkata);
      const reason = holidayName ? `Holiday: ${holidayName}` : 'Weekend';

      let lagDetected = false;
      if (prismaClient?.historicalPrice?.findFirst && prismaClient?.stock?.findMany) {
        const dbStocks = await prismaClient.stock.findMany({
          where: {
            symbol: { in: targetSymbols },
            exchange: { code: normalizedExchange },
            isActive: true,
          },
          select: { id: true, symbol: true },
        });
        for (const s of dbStocks) {
          const latestRow = await prismaClient.historicalPrice.findFirst({
            where: { stockId: s.id, interval: normalizedInterval },
            orderBy: { timestamp: 'desc' },
            select: { timestamp: true },
          });
          const rowBehind = !latestRow || (
            isIntradayInterval(normalizedInterval)
              ? !isIntradaySessionComplete({
                  latestTimestamp: latestRow.timestamp,
                  interval: normalizedInterval,
                  targetDateStr: expectedTradingDay,
                  now,
                })
              : toKolkataDateString(latestRow.timestamp) < expectedTradingDay
          );
          if (rowBehind) {
            lagDetected = true;
            break;
          }
        }
      }

      if (!lagDetected) {
        logger.info(`[MarketDataWorker] Skipping scheduled sync on non-trading day ${todayKolkata} (${reason}); DB current through ${expectedTradingDay}.`);
        return {
          status: 'SKIPPED_NON_TRADING_DAY',
          scheduled: true,
          reason,
          expectedTradingDay,
          symbols: targetSymbols,
          exchange: normalizedExchange,
          interval: normalizedInterval,
          inserted: 0,
          updated: 0,
          alertsEnqueued: 0,
          processedAt: now.toISOString(),
        };
      }

      effectiveEndDate = expectedTradingDay;
    }

    const ingestionSummary = await ingestionService.ingest({
      ...(hasBatchTargets ? { symbols: targetSymbols, all: Boolean(all) } : { symbol }),
      exchange: normalizedExchange,
      interval: normalizedInterval,
      from: startDate,
      to: effectiveEndDate,
      incremental: incremental !== undefined ? Boolean(incremental) : (!startDate && !effectiveEndDate),
    });

    const details = Array.isArray(ingestionSummary?.details) ? ingestionSummary.details : [];
    const failedDetails = details.filter((d) => d.status === 'FAILED' || d.status === 'PARTIAL');

    if (failedDetails.length > 0) {
      for (const fd of failedDetails) {
        logger.error('[MarketDataWorker] Symbol synchronization failed', {
          jobId: job.id,
          symbol: fd.symbol,
          exchange: normalizedExchange,
          interval: normalizedInterval,
          status: fd.status,
          timestamp: now.toISOString(),
          error: fd.error || (fd.failedChunks?.[0]?.error) || 'Symbol ingestion incomplete',
          failedChunksCount: fd.failedChunksCount || 0,
        });
      }
    }

    if (ingestionSummary.status === 'FAILED' || ingestionSummary.status === 'PARTIAL') {
      const failedSymbols = failedDetails.map((d) => d.symbol).join(', ') || targetSymbols.join(', ');
      throw new Error(
        `Historical ingestion ${ingestionSummary.status.toLowerCase()} for ${failedSymbols} (${normalizedExchange}, ${normalizedInterval}).`
      );
    }

    let alertsEnqueued = 0;
    const symbolsWithFreshData = details.length > 0
      ? details
          .filter((d) => d.status === 'SUCCESS' && ((d.inserted || 0) > 0 || (d.updated || 0) > 0))
          .map((d) => d.symbol)
      : ((ingestionSummary.totalInserted > 0 || ingestionSummary.totalUpdated > 0) && symbol
          ? [String(symbol).trim().toUpperCase()]
          : []);

    for (const sym of symbolsWithFreshData) {
      const stock = await prismaClient.stock.findFirst({
        where: {
          symbol: sym,
          exchange: { code: normalizedExchange },
          isActive: true,
        },
        select: { id: true, symbol: true },
      });

      if (stock) {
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
          alertsEnqueued += 1;
        }
      }
    }

    return {
      status: ingestionSummary.status,
      symbol: symbol || undefined,
      symbols: hasBatchTargets ? targetSymbols : undefined,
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
      concurrency: options.concurrency || 1,
    }
  );

  worker.on('completed', (job) => {
    const label = job?.data?.symbol || (Array.isArray(job?.data?.symbols) ? job.data.symbols.join(',') : 'ALL');
    logger.info(`[MarketDataWorker] Ingestion job ${job.id} for ${label} completed successfully.`);
  });

  worker.on('failed', (job, err) => {
    const label = job?.data?.symbol || (Array.isArray(job?.data?.symbols) ? job.data.symbols.join(',') : 'ALL');
    logger.error(`[MarketDataWorker] Ingestion job ${job?.id} failed: ${err.message}`, {
      jobId: job?.id,
      symbol: label,
      exchange: job?.data?.exchange || 'NSE',
      interval: job?.data?.interval || '1D',
      timestamp: new Date().toISOString(),
      error: err.message,
    });
  });

  worker.on('error', (err) => {
    logger.error(`[MarketDataWorker] Worker connection error (will auto-reconnect cleanly): ${err.message}`);
  });

  return worker;
}
