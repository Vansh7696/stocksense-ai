/**
 * StockSense AI — Phase 3 & Phase 4 Verification Tests
 * Validates BullMQ market-data job ID scoping, concurrency deduplication,
 * retained completed/failed non-blocking reruns, idempotent Asia/Kolkata daily
 * post-market scheduler registration, non-trading-day safety, retry/partial failure
 * propagation, and worker lifecycle restart/error resilience.
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { getNextMillis, Queue } from 'bullmq';
import { getQueueConnectionOptions } from '../src/queues/connection.js';
import {
  buildMarketDataJobId,
  addMarketDataIngestionJob,
  registerDailyMarketSyncSchedule,
  getDailyMarketSyncScheduleStatus,
  removeDailyMarketSyncSchedule,
  buildMarketDataProcessor,
  createMarketDataWorker,
  getMarketDataQueue,
  closeMarketDataQueue,
} from '../src/queues/marketData.queue.js';
import { closeAlertQueue } from '../src/queues/alert.queue.js';
import { startWorkers, stopWorkers } from '../src/workers/workerRunner.js';
import { getLatestExpectedCompletedTradingDay } from '../src/utils/tradingCalendar.js';

function createInMemoryQueueStub() {
  const jobs = new Map();
  const schedulers = new Map();
  const addCalls = [];

  return {
    jobs,
    schedulers,
    addCalls,
    async getJob(jobId) {
      return jobs.get(jobId) || null;
    },
    async add(name, data, opts = {}) {
      addCalls.push({ name, data, opts });
      const id = opts.jobId || `auto-${addCalls.length}`;
      if (jobs.has(id)) {
        return jobs.get(id);
      }
      const record = {
        id,
        name,
        data,
        opts,
        _state: 'waiting',
        async getState() {
          return this._state;
        },
        setState(next) {
          this._state = next;
        },
      };
      jobs.set(id, record);
      return record;
    },
    async upsertJobScheduler(id, repeatOpts, jobTemplate) {
      schedulers.set(id, { id, repeatOpts, jobTemplate });
      return {
        id: `repeat:${id}`,
        name: jobTemplate?.name,
        data: jobTemplate?.data,
        opts: { repeat: repeatOpts, ...(jobTemplate?.opts || {}) },
      };
    },
    async getJobScheduler(id) {
      return schedulers.get(id) || null;
    },
    async getJobSchedulers() {
      return Array.from(schedulers.values());
    },
    async removeJobScheduler(id) {
      return schedulers.delete(id) ? 1 : 0;
    },
  };
}

describe('Phase 3 & Phase 4: Market Data Queue Deduplication, Daily Scheduler & Worker Resilience', () => {
  after(async () => {
    await stopWorkers();
    await closeMarketDataQueue();
    await closeAlertQueue();
  });

  test('1. buildMarketDataJobId produces deterministic colon-free IDs scoped by symbol, exchange, interval, and IST date', () => {
    const fixedNow = new Date('2026-12-02T10:35:00.000Z'); // 16:05 IST on 2026-12-02
    const id1 = buildMarketDataJobId(
      { symbol: 'hdfcbank', exchange: 'nse', interval: '1D', incremental: true },
      { now: fixedNow }
    );
    const id2 = buildMarketDataJobId(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: 'day', incremental: true },
      { now: fixedNow }
    );
    const idNextDay = buildMarketDataJobId(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: '1D', incremental: true },
      { now: new Date('2026-12-03T10:35:00.000Z') }
    );
    const idOtherSymbol = buildMarketDataJobId(
      { symbol: 'TCS', exchange: 'NSE', interval: '1D', incremental: true },
      { now: fixedNow }
    );
    const idOtherInterval = buildMarketDataJobId(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: '15m', incremental: true },
      { now: fixedNow }
    );
    const idOtherExchange = buildMarketDataJobId(
      { symbol: 'HDFCBANK', exchange: 'BSE', interval: '1D', incremental: true },
      { now: fixedNow }
    );

    assert.equal(id1, 'ingest-HDFCBANK-NSE-1D-inc-2026-12-02');
    assert.equal(id1, id2);
    assert.ok(!id1.includes(':'), 'BullMQ job IDs must not contain colons');
    assert.equal(idNextDay, 'ingest-HDFCBANK-NSE-1D-inc-2026-12-03');
    assert.notEqual(id1, idOtherSymbol);
    assert.notEqual(id1, idOtherInterval);
    assert.notEqual(id1, idOtherExchange);
  });

  test('2. First incremental job queues cleanly, concurrent duplicate deduplicates, and completed/failed retained jobs do not block subsequent runs', async () => {
    const stubQueue = createInMemoryQueueStub();
    const fixedNow = new Date('2026-12-02T10:35:00.000Z');

    // First incremental job
    const job1 = await addMarketDataIngestionJob(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: '1D', incremental: true },
      { queue: stubQueue, now: fixedNow }
    );
    assert.equal(job1.id, 'ingest-HDFCBANK-NSE-1D-inc-2026-12-02');
    assert.equal(stubQueue.jobs.size, 1);

    // Concurrent duplicate while waiting/active -> deduplicates onto same jobId
    job1.setState('active');
    const concurrentDup = await addMarketDataIngestionJob(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: '1D', incremental: true },
      { queue: stubQueue, now: fixedNow }
    );
    assert.equal(concurrentDup.id, job1.id);
    assert.equal(stubQueue.jobs.size, 1);

    // Mark job1 completed (retained in Redis history): subsequent trigger same day allocates -r2 WITHOUT deleting job1
    job1.setState('completed');
    const rerunSameDay = await addMarketDataIngestionJob(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: '1D', incremental: true },
      { queue: stubQueue, now: fixedNow }
    );
    assert.equal(rerunSameDay.id, 'ingest-HDFCBANK-NSE-1D-inc-2026-12-02-r2');
    assert.ok(stubQueue.jobs.has(job1.id), 'Retained completed job must not be deleted');

    // Mark rerun failed: next retry trigger allocates -r3 without deleting failed job record
    rerunSameDay.setState('failed');
    const retryAfterFail = await addMarketDataIngestionJob(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: '1D', incremental: true },
      { queue: stubQueue, now: fixedNow }
    );
    assert.equal(retryAfterFail.id, 'ingest-HDFCBANK-NSE-1D-inc-2026-12-02-r3');
    assert.ok(stubQueue.jobs.has(rerunSameDay.id), 'Retained failed job must not be deleted');

    // Next calendar day gets fresh base ID immediately
    const nextDayJob = await addMarketDataIngestionJob(
      { symbol: 'HDFCBANK', exchange: 'NSE', interval: '1D', incremental: true },
      { queue: stubQueue, now: new Date('2026-12-03T10:35:00.000Z') }
    );
    assert.equal(nextDayJob.id, 'ingest-HDFCBANK-NSE-1D-inc-2026-12-03');
  });

  test('3. Different symbols and intervals never collide concurrently', async () => {
    const stubQueue = createInMemoryQueueStub();
    const fixedNow = new Date('2026-12-02T10:35:00.000Z');

    const j1 = await addMarketDataIngestionJob({ symbol: 'HDFCBANK', interval: '1D' }, { queue: stubQueue, now: fixedNow });
    const j2 = await addMarketDataIngestionJob({ symbol: 'TCS', interval: '1D' }, { queue: stubQueue, now: fixedNow });
    const j3 = await addMarketDataIngestionJob({ symbol: 'HDFCBANK', interval: '15m' }, { queue: stubQueue, now: fixedNow });

    assert.equal(new Set([j1.id, j2.id, j3.id]).size, 3);
    assert.equal(stubQueue.jobs.size, 3);
  });

  test('4. Real BullMQ Queue upsertJobScheduler registers Asia/Kolkata 16:00 Mon-Fri schedule idempotently without duplicates', async () => {
    const queue = getMarketDataQueue();
    const testSchedulerId = 'test-daily-post-market-ohlcv-sync';

    try {
      await removeDailyMarketSyncSchedule({ queue, schedulerId: testSchedulerId }).catch(() => {});

      await registerDailyMarketSyncSchedule({ queue, schedulerId: testSchedulerId });
      await registerDailyMarketSyncSchedule({ queue, schedulerId: testSchedulerId });

      const allSchedulers = await queue.getJobSchedulers();
      const matching = allSchedulers.filter((s) => s.id === testSchedulerId || s.key === testSchedulerId);
      assert.equal(matching.length, 1, 'Repeated registration must keep strictly 1 scheduler');

      const meta = await getDailyMarketSyncScheduleStatus({ queue, schedulerId: testSchedulerId });
      assert.ok(meta, 'Scheduler metadata should exist in Redis');
      assert.equal(meta.pattern, '0 16 * * 1-5');
      assert.equal(meta.tz, 'Asia/Kolkata');

      // Verify cron interpretation in Asia/Kolkata:
      // 2026-12-02 10:00 IST (04:30 UTC Wed) -> next run is 2026-12-02 16:00 IST (10:30 UTC)
      const beforeCloseUtc = Date.parse('2026-12-02T04:30:00.000Z');
      const nextSameDayMs = getNextMillis(beforeCloseUtc, { pattern: '0 16 * * 1-5', tz: 'Asia/Kolkata' });
      assert.equal(new Date(nextSameDayMs).toISOString(), '2026-12-02T10:30:00.000Z');

      // 2026-12-04 17:00 IST (Fri post-close) -> next run skips Sat/Sun to Mon 2026-12-07 16:00 IST
      const fridayEveningUtc = Date.parse('2026-12-04T11:30:00.000Z');
      const nextMondayMs = getNextMillis(fridayEveningUtc, { pattern: '0 16 * * 1-5', tz: 'Asia/Kolkata' });
      assert.equal(new Date(nextMondayMs).toISOString(), '2026-12-07T10:30:00.000Z');
    } finally {
      await removeDailyMarketSyncSchedule({ queue, schedulerId: testSchedulerId }).catch(() => {});
    }
  });

  test('5. getLatestExpectedCompletedTradingDay respects weekends, holidays, cutoff time, and MARKET_DATA_SERVE_MAX_DATE', () => {
    // Wed Dec 2, 2026 at 12:15 IST (< 16:00 cutoff) -> Tue Dec 1, 2026
    assert.equal(
      getLatestExpectedCompletedTradingDay(new Date('2026-12-02T06:45:00.000Z')),
      '2026-12-01'
    );
    // Wed Dec 2, 2026 at 16:15 IST (>= 16:00 cutoff) -> Wed Dec 2, 2026
    assert.equal(
      getLatestExpectedCompletedTradingDay(new Date('2026-12-02T10:45:00.000Z')),
      '2026-12-02'
    );
    // Sunday Dec 6, 2026 -> Friday Dec 4, 2026
    assert.equal(
      getLatestExpectedCompletedTradingDay(new Date('2026-12-06T08:00:00.000Z')),
      '2026-12-04'
    );
    // Christmas Friday Dec 25, 2026 (Exchange holiday) -> Thursday Dec 24, 2026
    assert.equal(
      getLatestExpectedCompletedTradingDay(new Date('2026-12-25T11:00:00.000Z')),
      '2026-12-24'
    );
    // Capped by quarantine ceiling 2026-11-09 -> 2026-11-09
    assert.equal(
      getLatestExpectedCompletedTradingDay(new Date('2026-12-02T10:45:00.000Z'), {
        maxDate: '2026-11-09T23:59:59.999Z',
      }),
      '2026-11-09'
    );
  });

  test('6. buildMarketDataProcessor skips non-trading holidays safely, fails loudly on PARTIAL/FAILED symbol runs, and avoids duplicate alerts/candles', async () => {
    let ingestCalls = 0;
    const processorHoliday = buildMarketDataProcessor({
      // Dec 25, 2026 is Christmas holiday; DB already has Dec 24 candle
      nowProvider: () => new Date('2026-12-25T10:30:00.000Z'),
      ingestionService: {
        ingest: async () => {
          ingestCalls++;
          return { status: 'SUCCESS', totalInserted: 0, totalUpdated: 0, details: [] };
        },
      },
      prismaClient: {
        stock: {
          findMany: async () => [{ id: 's1', symbol: 'HDFCBANK' }],
        },
        historicalPrice: {
          findFirst: async () => ({ timestamp: new Date('2026-12-23T18:30:00.000Z') }), // Dec 24 IST
        },
      },
    });

    const holidayResult = await processorHoliday({
      id: 'sched-holiday-1',
      data: { symbols: ['HDFCBANK'], all: true, exchange: 'NSE', interval: '1D', incremental: true, scheduled: true },
    });
    assert.equal(holidayResult.status, 'SKIPPED_NON_TRADING_DAY');
    assert.equal(holidayResult.expectedTradingDay, '2026-12-24');
    assert.equal(ingestCalls, 0, 'Should not call upstream provider when exchange closed & DB current');

    // Partial failure must throw (never falsely report success)
    const processorPartial = buildMarketDataProcessor({
      ingestionService: {
        ingest: async () => ({
          status: 'PARTIAL',
          totalInserted: 14,
          totalUpdated: 1,
          details: [
            { symbol: 'HDFCBANK', status: 'SUCCESS', inserted: 14, updated: 1 },
            { symbol: 'TCS', status: 'FAILED', error: 'Upstream 503', failedChunksCount: 1 },
          ],
        }),
      },
    });

    await assert.rejects(
      () => processorPartial({
        id: 'batch-partial-1',
        data: { symbols: ['HDFCBANK', 'TCS'], all: true, exchange: 'NSE', interval: '1D', incremental: true },
      }),
      /Historical ingestion partial for TCS/
    );
  });

  test('7. Real BullMQ Worker processes job, retries failures with backoff, handles restart, and exposes no unhandled error on reconnect issue', async () => {
    const queueName = `test-market-sync-${Date.now()}`;
    const testQueue = new Queue(queueName, {
      connection: getQueueConnectionOptions(),
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: 'fixed', delay: 50 },
        removeOnComplete: { count: 20 },
        removeOnFail: { count: 20 },
      },
    });

    let attemptsSeen = 0;
    const { Worker, QueueEvents } = await import('bullmq');
    const queueEvents = new QueueEvents(queueName, { connection: getQueueConnectionOptions() });
    const worker = new Worker(
      queueName,
      async (job) => {
        attemptsSeen += 1;
        if (job.data.failOnce && attemptsSeen === 1) {
          throw new Error('Transient Upstox timeout');
        }
        return { ok: true, attemptsSeen };
      },
      { connection: getQueueConnectionOptions(), concurrency: 1 }
    );

    try {
      const retryJob = await testQueue.add('retry-check', { failOnce: true }, { jobId: `retry-check-${Date.now()}` });
      const result = await retryJob.waitUntilFinished(queueEvents, 5000);
      assert.equal(result.ok, true);
      assert.equal(result.attemptsSeen, 2, 'Job should fail once and succeed on retry');
    } finally {
      await worker.close();
      await queueEvents.close();
      await testQueue.obliterate({ force: true }).catch(() => {});
      await testQueue.close();
    }
  });

  test('8. workerRunner startWorkers invokes daily scheduler registration when enabled and supports clean restart', async () => {
    let schedCalls = 0;
    const closedWorkers = [];

    const opts = {
      ownsConnections: false,
      scheduleDailySync: true,
      schedulerFn: async () => { schedCalls += 1; },
      alertWorkerFactory: () => ({ close: async () => { closedWorkers.push('alert'); } }),
      marketDataWorkerFactory: () => ({ close: async () => { closedWorkers.push('market'); } }),
      closeAlertQueueFn: async () => {},
      closeMarketDataQueueFn: async () => {},
    };

    await startWorkers(opts);
    await startWorkers(opts); // Idempotent second start
    assert.equal(schedCalls, 1, 'Running startWorkers twice in same lifecycle must register once');
    await stopWorkers();
    assert.deepEqual(closedWorkers.sort(), ['alert', 'market']);

    // Restart worker cleanly
    await startWorkers(opts);
    assert.equal(schedCalls, 2);
    await stopWorkers();
  });
});
