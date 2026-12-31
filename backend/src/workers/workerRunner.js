import { createAlertWorker, closeAlertQueue } from '../queues/alert.queue.js';
import {
  createMarketDataWorker,
  closeMarketDataQueue,
  registerDailyMarketSyncSchedule,
} from '../queues/marketData.queue.js';
import { config, validateProductionEnvironment } from '../config/index.js';
import defaultPrisma from '../config/prisma.js';
import defaultRedisClient from '../config/redis.js';
import logger from '../utils/logger.js';

let alertWorker = null;
let marketDataWorker = null;
let startPromise = null;
let workerLifecycle = {
  started: false,
  ownsConnections: false,
  prismaClient: defaultPrisma,
  redisClient: defaultRedisClient,
  closeAlertQueueFn: closeAlertQueue,
  closeMarketDataQueueFn: closeMarketDataQueue,
  shutdownPromise: null,
};

/**
 * Starts background BullMQ workers cleanly. Idempotent when workers are already active.
 * Registers automated post-market daily OHLCV sync scheduler idempotently when enabled.
 * Closes owned Prisma/Redis connections on shutdown only when `ownsConnections: true`.
 */
export async function startWorkers(options = {}) {
  if (workerLifecycle.started) {
    return { alertWorker, marketDataWorker };
  }
  if (startPromise) {
    return startPromise;
  }

  startPromise = (async () => {
    logger.info('[Workers] Starting StockSense AI background task workers...');

    const alertFactory = options.alertWorkerFactory || createAlertWorker;
    const marketDataFactory = options.marketDataWorkerFactory || createMarketDataWorker;

    alertWorker = alertFactory({ concurrency: options.alertConcurrency || 5 });
    marketDataWorker = marketDataFactory({ concurrency: options.marketDataConcurrency || 1 });

    const shouldScheduleDaily =
      options.scheduleDailySync !== undefined
        ? Boolean(options.scheduleDailySync)
        : (Boolean(options.schedulerFn) || Boolean(config.marketDataSync?.enabled));

    if (shouldScheduleDaily) {
      const schedulerFn = options.schedulerFn || registerDailyMarketSyncSchedule;
      try {
        await schedulerFn(options.schedulerOptions || {});
      } catch (err) {
        logger.error(`[Workers] Failed to register daily market sync schedule: ${err.message}`, {
          error: err.message,
        });
      }
    }

    workerLifecycle = {
      started: true,
      ownsConnections: Boolean(options.ownsConnections),
      prismaClient: options.prismaClient !== undefined ? options.prismaClient : defaultPrisma,
      redisClient: options.redisClient !== undefined ? options.redisClient : defaultRedisClient,
      closeAlertQueueFn: options.closeAlertQueueFn || closeAlertQueue,
      closeMarketDataQueueFn: options.closeMarketDataQueueFn || closeMarketDataQueue,
      shutdownPromise: null,
    };

    logger.info('[Workers] AlertWorker and MarketDataWorker initialized and listening for jobs.');
    return { alertWorker, marketDataWorker };
  })();

  try {
    return await startPromise;
  } finally {
    startPromise = null;
  }
}

/**
 * Orderly, idempotent worker shutdown:
 * 1. Closes active BullMQ workers first before closing their queue handles.
 * 2. Closes queue handles safely.
 * 3. Closes Prisma and Redis connections only if owned by the worker subsystem.
 */
export async function stopWorkers(options = {}) {
  if (workerLifecycle.shutdownPromise) {
    return workerLifecycle.shutdownPromise;
  }

  const execShutdown = async () => {
    logger.info('[Workers] Gracefully shutting down background workers...');

    const activeAlertWorker = alertWorker;
    const activeMarketDataWorker = marketDataWorker;
    alertWorker = null;
    marketDataWorker = null;

    // 1. Close workers before queue handles
    const workerPromises = [];
    if (activeAlertWorker && typeof activeAlertWorker.close === 'function') {
      workerPromises.push(activeAlertWorker.close());
    }
    if (activeMarketDataWorker && typeof activeMarketDataWorker.close === 'function') {
      workerPromises.push(activeMarketDataWorker.close());
    }
    await Promise.allSettled(workerPromises);

    // 2. Close queue handles idempotently
    const closeAlertQ = options.closeAlertQueueFn || workerLifecycle.closeAlertQueueFn || closeAlertQueue;
    const closeMarketQ = options.closeMarketDataQueueFn || workerLifecycle.closeMarketDataQueueFn || closeMarketDataQueue;
    await Promise.allSettled([
      Promise.resolve(closeAlertQ()),
      Promise.resolve(closeMarketQ()),
    ]);

    // 3. Disconnect Prisma and Redis ONLY if owned by the worker subsystem
    const shouldCloseConnections =
      options.ownsConnections !== undefined
        ? Boolean(options.ownsConnections)
        : workerLifecycle.ownsConnections;

    if (shouldCloseConnections) {
      const db = workerLifecycle.prismaClient;
      const redis = workerLifecycle.redisClient;
      workerLifecycle.ownsConnections = false;

      const connPromises = [];
      if (redis && typeof redis.quit === 'function') {
        connPromises.push(redis.quit().catch(() => {}));
      }
      if (db && typeof db.$disconnect === 'function') {
        connPromises.push(db.$disconnect().catch(() => {}));
      }
      await Promise.allSettled(connPromises);
    }

    workerLifecycle.started = false;
    workerLifecycle.shutdownPromise = null;
    logger.info('[Workers] All background workers shut down cleanly.');
  };

  workerLifecycle.shutdownPromise = execShutdown();
  return workerLifecycle.shutdownPromise;
}

if (process.env.START_WORKER === 'true') {
  if (config.env === 'production') {
    try {
      validateProductionEnvironment();
    } catch (err) {
      logger.error('Fatal worker startup configuration error: Production environment invalid', {
        errors: err.validationErrors || [err.message],
      });
      process.exit(1);
    }
  }

  startWorkers({ ownsConnections: true });

  const handleSignal = async (signal) => {
    logger.info(`[Workers] Received ${signal}. Initiating graceful teardown...`);
    await stopWorkers();
    process.exit(0);
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));
}
