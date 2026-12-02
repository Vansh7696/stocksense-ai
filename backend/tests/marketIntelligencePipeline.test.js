import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCandleCompleteness,
  isTradingDay,
} from '../src/utils/tradingCalendar.js';
import {
  toIsoTimestampOrNull,
  mapQuoteResponse,
  mapLtpResponse,
} from '../src/providers/upstox/upstox.mapper.js';
import {
  isIndianMarketOpen,
  resolveStreamQuotes,
} from '../src/controllers/stream.controller.js';
import { evaluateAlertsForStock, notificationHistory } from '../src/services/alertEvaluator.service.js';
import {
  buildMarketDataProcessor,
  normalizeIngestionInterval,
  normalizeAndValidateExchange,
} from '../src/queues/marketData.queue.js';
import { HistoricalIngestionService } from '../src/services/historical/historicalIngestion.service.js';
import { startWorkers, stopWorkers } from '../src/workers/workerRunner.js';
import prisma from '../src/config/prisma.js';

describe('Milestone 5 — Step 4: Timestamps, Candle Completeness, Real Stream Quotes, Alerts & Worker', () => {
  test('classifyCandleCompleteness never marks active intra-session bars complete based on start timestamp', () => {
    // Republic Day 2026 (Monday, holiday) -> closed
    assert.equal(isTradingDay('2026-01-26'), false);
    assert.equal(isIndianMarketOpen(new Date('2026-01-26T05:30:00.000Z')), false); // 11:00 IST holiday

    // Wednesday 2026-11-18 at 11:30 IST (06:00 UTC)
    const midSession = new Date('2026-11-18T06:00:00.000Z');
    assert.equal(
      classifyCandleCompleteness({ timestamp: '2026-11-18T03:45:00.000Z', interval: '1D', now: midSession }),
      'IN_PROGRESS'
    );
    // 5m bar starting at 11:28 IST (05:58 UTC) is still open at 11:30 IST despite start <= now
    assert.equal(
      classifyCandleCompleteness({ timestamp: '2026-11-18T05:58:00.000Z', interval: '5m', now: midSession }),
      'IN_PROGRESS'
    );
    // 5m bar starting at 11:20 IST (05:50 UTC) ended at 11:25 IST -> FINALIZED
    assert.equal(
      classifyCandleCompleteness({ timestamp: '2026-11-18T05:50:00.000Z', interval: '5m', now: midSession }),
      'FINALIZED'
    );
    // Daily bar after 15:30 IST (10:05 UTC) -> FINALIZED
    const postClose = new Date('2026-11-18T10:05:00.000Z');
    assert.equal(
      classifyCandleCompleteness({ timestamp: '2026-11-18T03:45:00.000Z', interval: '1D', now: postClose }),
      'FINALIZED'
    );
    // Explicit flag takes precedence
    assert.equal(
      classifyCandleCompleteness({ timestamp: '2026-11-18T03:45:00.000Z', interval: '1D', isFinalized: false, now: postClose }),
      'IN_PROGRESS'
    );
  });

  test('upstox.mapper normalizes timestamps consistently across quotes and LTP payloads', () => {
    assert.equal(toIsoTimestampOrNull('2026-03-10T15:30:00+05:30'), '2026-03-10T10:00:00.000Z');
    assert.equal(toIsoTimestampOrNull(1773136800), '2026-03-10T10:00:00.000Z');
    assert.equal(toIsoTimestampOrNull(1773136800000), '2026-03-10T10:00:00.000Z');
    assert.equal(toIsoTimestampOrNull(''), null);

    const q = mapQuoteResponse(
      {
        symbol: 'RELIANCE',
        last_price: 2500.5,
        ohlc: { open: 2490, high: 2510, low: 2480, close: 2495 },
        volume: 1000,
        timestamp: '2026-03-10T15:30:00+05:30',
      },
      'NSE_EQ|INE002A01018'
    );
    assert.equal(q.marketTimestamp, '2026-03-10T10:00:00.000Z');

    const ltp = mapLtpResponse(
      {
        last_price: 2500.5,
        instrument_token: 'NSE_EQ|INE002A01018',
        ltq: 10,
        volume: 1000,
        cp: 2480.0,
        last_trade_time: '1773136800000',
      },
      'NSE_EQ|INE002A01018'
    );
    assert.equal(ltp.marketTimestamp, '2026-03-10T10:00:00.000Z');
  });

  test('resolveStreamQuotes returns authentic DB/live quotes and marks missing stocks unavailable without fake prices', async () => {
    const stocks = [
      { id: 's1', symbol: 'RELIANCE', instrumentToken: 'NSE_EQ|INE002A01018', exchange: { code: 'NSE' } },
      { id: 's2', symbol: 'TCS', instrumentToken: 'NSE_EQ|INE467B01029', exchange: { code: 'NSE' } },
    ];

    const res = await resolveStreamQuotes(stocks, {
      now: new Date('2026-11-18T11:00:00.000Z'), // Post-market IST
      tokenManager: { getTokenStatus: async () => ({ active: false }) },
      candleFetcher: async ({ stockId }) => {
        if (stockId === 's1') {
          return {
            candles: [
              { timestamp: new Date('2026-11-17T03:45:00Z'), open: 2400, high: 2420, low: 2390, close: 2410, volume: 100n },
              { timestamp: new Date('2026-11-18T03:45:00Z'), open: 2410, high: 2450, low: 2405, close: 2434.1, volume: 150n },
            ],
          };
        }
        return { candles: [] };
      },
    });

    assert.equal(res.quotes.length, 1);
    assert.equal(res.quotes[0].symbol, 'RELIANCE');
    assert.equal(res.quotes[0].price, 2434.1);
    assert.equal(res.quotes[0].change, 24.1);
    assert.equal(res.quotes[0].dataFreshness, 'HISTORICAL_CLOSE');
    assert.equal(res.quotes[0].candleCompleteness, 'FINALIZED');

    assert.equal(res.unavailable.length, 1);
    assert.equal(res.unavailable[0].symbol, 'TCS');
    assert.equal(res.unavailable[0].price, null);
    assert.equal(res.unavailable[0].available, false);
    assert.equal(res.unavailable[0].dataFreshness, 'UNAVAILABLE');
  });

  test('evaluateAlertsForStock evaluates PCT_CHANGE_UP and PCT_CHANGE_DOWN idempotently', async () => {
    const origFindMany = prisma.stockAlert.findMany;
    const origUpdateMany = prisma.stockAlert.updateMany;
    const origTransaction = prisma.$transaction;
    const origNotificationCreate = prisma.alertNotification.create;
    const dbState = [
      { id: 'a-up', userId: 'u1', stockId: 'st-1', alertType: 'PCT_CHANGE_UP', targetValue: '5.0000', isActive: true, stock: { symbol: 'INFY' } },
      { id: 'a-dn', userId: 'u1', stockId: 'st-1', alertType: 'PCT_CHANGE_DOWN', targetValue: '4.0000', isActive: true, stock: { symbol: 'INFY' } },
    ];

    prisma.$transaction = async (cb) => cb(prisma);
    prisma.alertNotification.create = async ({ data }) => ({ id: `notif-${data.alertId}`, ...data });
    prisma.stockAlert.findMany = async () => dbState.filter((a) => a.isActive);
    prisma.stockAlert.updateMany = async ({ where, data }) => {
      const target = dbState.find((a) => a.id === where.id && a.isActive === where.isActive);
      if (!target) return { count: 0 };
      target.isActive = data.isActive;
      target.triggeredAt = data.triggeredAt;
      return { count: 1 };
    };

    try {
      notificationHistory.length = 0;
      // +6% from 1000 -> 1060 triggers PCT_CHANGE_UP (>= 5%)
      const trigUp = await evaluateAlertsForStock({
        stockId: 'st-1',
        symbol: 'INFY',
        previousClose: 1000,
        currentPrice: 1060,
      });
      assert.deepEqual(trigUp.map((a) => a.id), ['a-up']);

      // Re-evaluating same move does not duplicate trigger
      const dupRun = await evaluateAlertsForStock({
        stockId: 'st-1',
        symbol: 'INFY',
        previousClose: 1000,
        currentPrice: 1065,
      });
      assert.equal(dupRun.length, 0);

      // -5% from 1000 -> 950 triggers PCT_CHANGE_DOWN (>= 4% drop)
      const trigDn = await evaluateAlertsForStock({
        stockId: 'st-1',
        symbol: 'INFY',
        previousClose: 1000,
        currentPrice: 950,
      });
      assert.deepEqual(trigDn.map((a) => a.id), ['a-dn']);
    } finally {
      prisma.stockAlert.findMany = origFindMany;
      prisma.stockAlert.updateMany = origUpdateMany;
      prisma.$transaction = origTransaction;
      prisma.alertNotification.create = origNotificationCreate;
    }
  });

  test('buildMarketDataProcessor executes real ingestion, propagates failure, and enqueues alert evaluation', async () => {
    assert.equal(normalizeIngestionInterval('day'), '1D');
    assert.equal(normalizeIngestionInterval('1M'), '1M');

    const enqueuedAlerts = [];
    const ingestedCalls = [];
    const processor = buildMarketDataProcessor({
      ingestionService: {
        ingest: async (opts) => {
          ingestedCalls.push(opts);
          return { status: 'SUCCESS', totalInserted: 3, totalUpdated: 0 };
        },
      },
      enqueueAlertJob: async (payload) => {
        enqueuedAlerts.push(payload);
      },
      prismaClient: {
        stock: {
          findFirst: async () => ({ id: 'stock-rel', symbol: 'RELIANCE' }),
        },
        historicalPrice: {
          findMany: async () => [
            { id: 'c2', timestamp: new Date('2026-03-11T09:15:00Z'), close: '2550.0000' },
            { id: 'c1', timestamp: new Date('2026-03-10T09:15:00Z'), close: '2500.0000' },
          ],
        },
      },
    });

    const result = await processor({
      id: 'job-1',
      data: { symbol: 'RELIANCE', exchange: 'NSE', interval: 'day' },
    });

    assert.equal(ingestedCalls.length, 1);
    assert.equal(ingestedCalls[0].interval, '1D');
    assert.equal(ingestedCalls[0].incremental, true);
    assert.equal(result.inserted, 3);
    assert.equal(result.alertsEnqueued, 1);
    assert.equal(enqueuedAlerts[0].stockId, 'stock-rel');
    assert.equal(enqueuedAlerts[0].currentPrice, 2550);
    assert.equal(enqueuedAlerts[0].previousClose, 2500);

    const failingProcessor = buildMarketDataProcessor({
      ingestionService: {
        ingest: async () => ({ status: 'FAILED', totalInserted: 0, totalUpdated: 0 }),
      },
    });
    await assert.rejects(
      () => failingProcessor({ id: 'job-2', data: { symbol: 'RELIANCE' } }),
      /Historical ingestion failed/
    );
  });

  test('Task B: concurrent ingest() calls on singleton isolate lock tokens and never release another execution lock', async () => {
    const redisStore = new Map();
    const evalOps = [];
    const mockRedis = {
      status: 'ready',
      async set(key, val, exFlag, ttl, nxFlag) {
        if (exFlag === 'EX' && nxFlag === 'NX') {
          if (redisStore.has(key)) return null;
          redisStore.set(key, val);
          return 'OK';
        }
        redisStore.set(key, val);
        return 'OK';
      },
      async get(key) {
        return redisStore.get(key) ?? null;
      },
      async eval(script, _numKeys, key, token) {
        evalOps.push({ key, token, hasDel: script.includes('del') });
        if (redisStore.get(key) === token) {
          if (script.includes('del')) {
            redisStore.delete(key);
          }
          return 1;
        }
        return 0;
      },
    };

    let releaseFirstFetch;
    const firstFetchGate = new Promise((resolve) => {
      releaseFirstFetch = resolve;
    });

    const singletonService = new HistoricalIngestionService({
      redisClient: mockRedis,
      prisma: {
        stock: {
          findFirst: async () => ({
            id: 'stock-1',
            symbol: 'RELIANCE',
            instrumentToken: 'NSE_EQ|INE002A01018',
            exchange: { code: 'NSE' },
          }),
        },
        historicalPrice: { findFirst: async () => null },
        dataSourceLog: { create: async () => ({}) },
        systemConfig: { upsert: async () => ({}) },
      },
      provider: {
        getHistoricalCandles: async () => {
          await firstFetchGate;
          return { data: [], rejected: [], failedChunks: [] };
        },
      },
      persistence: { persistBatch: async () => ({ inserted: 0, updated: 0, skipped: 0, errors: [] }) },
      cacheService: { invalidateStockPricesCache: async () => 0 },
    });

    const firstPromise = singletonService.ingest({
      symbol: 'RELIANCE',
      from: '2026-03-01',
      to: '2026-03-05',
      dryRun: true,
    });

    // Wait microtask tick so first execution holds lock before second arrives
    await new Promise((r) => setTimeout(r, 15));
    const heldToken = redisStore.get('stocksense:lock:historical_ingestion');
    assert.ok(heldToken, 'First execution must hold Redis lock');

    // Concurrent second execution must reject 409 and MUST NOT delete or clear heldToken
    await assert.rejects(
      () => singletonService.ingest({ symbol: 'RELIANCE', from: '2026-03-01', to: '2026-03-05', dryRun: true }),
      (err) => err.code === 'INGESTION_ALREADY_IN_PROGRESS' && err.statusCode === 409
    );

    assert.equal(redisStore.get('stocksense:lock:historical_ingestion'), heldToken, 'Rejected concurrent run must leave first run lock untouched');

    releaseFirstFetch();
    const res = await firstPromise;
    assert.equal(res.status, 'SUCCESS');
    assert.equal(redisStore.get('stocksense:lock:historical_ingestion'), undefined, 'First run finally must cleanly release its own lock');
    assert.equal(singletonService._currentLockToken, null);
  });

  test('Task B: failed ingest() whose lock was superseded cannot delete the new owner lock', async () => {
    const redisStore = new Map();
    const mockRedis = {
      status: 'ready',
      async set(key, val, exFlag, _ttl, nxFlag) {
        if (exFlag === 'EX' && nxFlag === 'NX' && redisStore.has(key)) return null;
        redisStore.set(key, val);
        return 'OK';
      },
      async get(key) {
        return redisStore.get(key) ?? null;
      },
      async eval(script, _numKeys, key, token) {
        if (redisStore.get(key) === token) {
          if (script.includes('del')) redisStore.delete(key);
          return 1;
        }
        return 0;
      },
    };

    const service = new HistoricalIngestionService({
      redisClient: mockRedis,
      prisma: {
        stock: {
          findFirst: async () => ({
            id: 'stock-1',
            symbol: 'RELIANCE',
            instrumentToken: 'NSE_EQ|INE002A01018',
            exchange: { code: 'NSE' },
          }),
        },
        dataSourceLog: { create: async () => ({}) },
        systemConfig: { upsert: async () => ({}) },
      },
      provider: {
        getHistoricalCandles: async (_key, _iv, _from, _to, hooks) => {
          // Simulate Redis lock expiring & acquired by another worker
          redisStore.set('stocksense:lock:historical_ingestion', 'external-worker-token');
          await hooks.beforeChunk();
          return { data: [], rejected: [], failedChunks: [] };
        },
      },
    });

    await assert.rejects(
      () => service.ingest({ symbol: 'RELIANCE', from: '2026-03-01', to: '2026-03-05', dryRun: true }),
      (err) => err.code === 'INGESTION_LOCK_LOST'
    );
    assert.equal(redisStore.get('stocksense:lock:historical_ingestion'), 'external-worker-token');
  });

  test('Task C: workerRunner stopWorkers closes workers before queues, is idempotent, and respects connection ownership', async () => {
    const events = [];
    let alertClosed = 0;
    let marketClosed = 0;
    let dbDisconnected = 0;
    let redisQuit = 0;

    const fakeDb = { $disconnect: async () => { dbDisconnected++; events.push('db:disconnect'); } };
    const fakeRedis = { quit: async () => { redisQuit++; events.push('redis:quit'); } };

    // 1. Embedded mode (ownsConnections: false): must NOT disconnect shared DB/Redis
    await startWorkers({
      ownsConnections: false,
      prismaClient: fakeDb,
      redisClient: fakeRedis,
      alertWorkerFactory: () => ({ close: async () => { alertClosed++; events.push('worker:alert:close'); } }),
      marketDataWorkerFactory: () => ({ close: async () => { marketClosed++; events.push('worker:market:close'); } }),
      closeAlertQueueFn: async () => { events.push('queue:alert:close'); },
      closeMarketDataQueueFn: async () => { events.push('queue:market:close'); },
    });

    await stopWorkers();
    await stopWorkers(); // Repeated shutdown call must be safe and idempotent

    assert.equal(alertClosed, 1);
    assert.equal(marketClosed, 1);
    assert.equal(dbDisconnected, 0, 'Shared DB connection must NOT be closed when ownsConnections is false');
    assert.equal(redisQuit, 0, 'Shared Redis connection must NOT be closed when ownsConnections is false');
    assert.ok(events.indexOf('worker:alert:close') < events.indexOf('queue:alert:close'));
    assert.ok(events.indexOf('worker:market:close') < events.indexOf('queue:market:close'));

    // 2. Owned mode (ownsConnections: true): closes workers, then queues, then owned DB/Redis once
    events.length = 0;
    await startWorkers({
      ownsConnections: true,
      prismaClient: fakeDb,
      redisClient: fakeRedis,
      alertWorkerFactory: () => ({ close: async () => { events.push('worker:alert:close'); } }),
      marketDataWorkerFactory: () => ({ close: async () => { events.push('worker:market:close'); } }),
      closeAlertQueueFn: async () => { events.push('queue:alert:close'); },
      closeMarketDataQueueFn: async () => { events.push('queue:market:close'); },
    });

    await stopWorkers();
    await stopWorkers();

    assert.equal(dbDisconnected, 1);
    assert.equal(redisQuit, 1);
    assert.ok(events.indexOf('queue:market:close') < events.indexOf('redis:quit'));
  });

  test('Task D: propagates NSE and BSE exchanges cleanly and rejects unsupported exchanges explicitly', async () => {
    assert.equal(normalizeAndValidateExchange('bse'), 'BSE');
    assert.equal(normalizeAndValidateExchange(undefined), 'NSE');
    assert.throws(() => normalizeAndValidateExchange('NASDAQ'), /Unsupported exchange/);
    assert.throws(() => normalizeAndValidateExchange(''), /Unsupported exchange/);

    const redisStore = new Map();
    const queriedExchanges = [];
    const resolvedExchanges = [];

    const mockRedis = {
      status: 'ready',
      async set(key, val) {
        if (redisStore.has(key)) return null;
        redisStore.set(key, val);
        return 'OK';
      },
      async get(key) { return redisStore.get(key) ?? null; },
      async eval(script, _k, key, token) {
        if (redisStore.get(key) === token && script.includes('del')) {
          redisStore.delete(key);
          return 1;
        }
        return 0;
      },
    };

    const service = new HistoricalIngestionService({
      redisClient: mockRedis,
      prisma: {
        stock: {
          findFirst: async ({ where }) => {
            queriedExchanges.push(where.exchange.code);
            if (where.symbol === 'RELIANCE' && where.exchange.code === 'BSE') {
              return { id: 'bse-rel', symbol: 'RELIANCE', exchange: { code: 'BSE' }, instrumentToken: null };
            }
            return null;
          },
        },
        dataSourceLog: { create: async () => ({}) },
        systemConfig: { upsert: async () => ({}) },
      },
      provider: {
        resolveInstrumentKey: (_stock, exCode) => {
          resolvedExchanges.push(exCode);
          return exCode === 'BSE' ? 'BSE_EQ|INE002A01018' : null;
        },
        getHistoricalCandles: async () => ({ data: [], rejected: [], failedChunks: [] }),
      },
      persistence: { persistBatch: async () => ({ inserted: 0, updated: 0, skipped: 0, errors: [] }) },
    });

    // BSE stock resolves cleanly via processor -> ingestion service
    const processor = buildMarketDataProcessor({
      ingestionService: service,
      prismaClient: {
        stock: { findFirst: async () => null },
      },
    });
    const bseRes = await processor({
      id: 'job-bse-1',
      data: { symbol: 'RELIANCE', exchange: 'BSE', interval: '1D', startDate: '2026-03-01', endDate: '2026-03-05' },
    });
    assert.equal(bseRes.exchange, 'BSE');
    assert.deepEqual(queriedExchanges, ['BSE']);
    assert.deepEqual(resolvedExchanges, ['BSE']);

    // Unknown stock on NSE fails cleanly referencing NSE
    const nseMissing = await service.ingest({
      symbol: 'ONLYBSE',
      exchange: 'NSE',
      from: '2026-03-01',
      to: '2026-03-05',
      dryRun: true,
    });
    assert.equal(nseMissing.status, 'FAILED');
    assert.match(nseMissing.details[0].error, /Stock not found on NSE/);

    // Invalid exchange throws 400 INVALID_EXCHANGE
    await assert.rejects(
      () => service.ingest({ symbol: 'RELIANCE', exchange: 'INVALID_EX', from: '2026-03-01', to: '2026-03-05' }),
      (err) => err.code === 'INVALID_EXCHANGE' && err.statusCode === 400
    );
  });
});
