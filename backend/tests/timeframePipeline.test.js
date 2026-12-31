import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import prisma from '../src/config/prisma.js';
import cacheService from '../src/services/cache.service.js';
import mlClientService from '../src/services/mlClient.service.js';
import { AppError } from '../src/middleware/errorHandler.js';
import {
  CANONICAL_INTERVALS,
  ALLOWED_PRICE_INTERVALS,
  INTERVAL_DEFAULT_LOOKBACK_DAYS,
  normalizeCanonicalInterval,
  resolveCanonicalIntervalOrThrow,
  isIntradayInterval,
  getDefaultLookbackDaysForInterval,
  parseCanonicalIntervalList,
} from '../src/utils/intervals.js';
import {
  analyzeIntervalCandleCoverage,
  isIntradaySessionComplete,
} from '../src/utils/tradingCalendar.js';
import { getStockPrices } from '../src/controllers/stock.controller.js';
import { getStockIndicators } from '../src/controllers/indicator.controller.js';
import { getStockPatterns } from '../src/controllers/pattern.controller.js';
import { UpstoxProvider } from '../src/providers/upstox/UpstoxProvider.js';
import { HistoricalIngestionService } from '../src/services/historical/historicalIngestion.service.js';
import {
  normalizeIngestionInterval,
  buildMarketDataJobId,
  buildMarketDataProcessor,
} from '../src/queues/marketData.queue.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createInMemoryRedisMock() {
  const store = new Map();
  return {
    status: 'ready',
    async set(key, value, ...args) {
      if (args.includes('NX') && store.has(key)) {
        return null;
      }
      store.set(key, value);
      return 'OK';
    },
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async eval(_script, _numKeys, key, arg1) {
      const current = store.get(key);
      if (current !== arg1) return 0;
      if (_script.includes('del')) {
        store.delete(key);
      }
      return 1;
    },
  };
}

describe('Multi-Timeframe Historical Chart & Ingestion Pipeline Suite (No DB Mutation)', () => {
  describe('1. Canonical Interval Normalization & 1H/1h vs 1m/1M Disambiguation', () => {
    test('normalizes all 8 canonical intervals and unambiguous aliases cleanly', () => {
      assert.deepEqual(CANONICAL_INTERVALS, ['1m', '5m', '15m', '30m', '1h', '1D', '1W', '1M']);
      assert.equal(ALLOWED_PRICE_INTERVALS.size, 8);

      // Strict preservation of 1m (minute) vs 1M (month)
      assert.equal(normalizeCanonicalInterval('1m'), '1m');
      assert.equal(normalizeCanonicalInterval('1min'), '1m');
      assert.equal(normalizeCanonicalInterval('1M'), '1M');
      assert.equal(normalizeCanonicalInterval('1mo'), '1M');
      assert.equal(normalizeCanonicalInterval('month'), '1M');

      // 1H / 1h / 60m -> canonical 1h
      assert.equal(normalizeCanonicalInterval('1H'), '1h');
      assert.equal(normalizeCanonicalInterval('1h'), '1h');
      assert.equal(normalizeCanonicalInterval('60m'), '1h');
      assert.equal(normalizeCanonicalInterval('60M'), '1h');

      // Remaining canonical & case-variants
      assert.equal(normalizeCanonicalInterval('5m'), '5m');
      assert.equal(normalizeCanonicalInterval('5M'), '5m');
      assert.equal(normalizeCanonicalInterval('15m'), '15m');
      assert.equal(normalizeCanonicalInterval('15M'), '15m');
      assert.equal(normalizeCanonicalInterval('30m'), '30m');
      assert.equal(normalizeCanonicalInterval('30M'), '30m');
      assert.equal(normalizeCanonicalInterval('1d'), '1D');
      assert.equal(normalizeCanonicalInterval('1D'), '1D');
      assert.equal(normalizeCanonicalInterval('day'), '1D');
      assert.equal(normalizeCanonicalInterval('1w'), '1W');
      assert.equal(normalizeCanonicalInterval('1W'), '1W');
      assert.equal(normalizeCanonicalInterval('week'), '1W');
    });

    test('rejects invalid intervals with HTTP 400 INVALID_INTERVAL and defaults empty to 1D', () => {
      assert.equal(resolveCanonicalIntervalOrThrow(undefined), '1D');
      assert.equal(resolveCanonicalIntervalOrThrow(''), '1D');
      assert.equal(resolveCanonicalIntervalOrThrow('1H'), '1h');
      assert.equal(resolveCanonicalIntervalOrThrow('1m'), '1m');
      assert.equal(resolveCanonicalIntervalOrThrow('1M'), '1M');

      for (const bad of ['2hr', '1y', 'invalidInterval', '4h', '15s']) {
        assert.throws(
          () => resolveCanonicalIntervalOrThrow(bad),
          (err) => err instanceof AppError && err.statusCode === 400 && err.code === 'INVALID_INTERVAL'
        );
      }
    });

    test('parses multi-interval lists and --all-timeframes deterministically', () => {
      assert.deepEqual(parseCanonicalIntervalList('1D, 1H, 1m, 1M, 1h, 1w'), ['1D', '1h', '1m', '1M', '1W']);
      assert.deepEqual(parseCanonicalIntervalList(null, { allTimeframes: true }), [
        '1m',
        '5m',
        '15m',
        '30m',
        '1h',
        '1D',
        '1W',
        '1M',
      ]);
      assert.throws(() => parseCanonicalIntervalList('1D,bogus'), (err) => err.code === 'INVALID_INTERVAL');
    });
  });

  describe('2. Backend API Controllers Handle All 8 Intervals & Case Aliases (Mocked Store)', () => {
    const mockStock = {
      id: '11111111-1111-4111-8111-111111111111',
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services Limited',
      isin: 'INE467B01029',
      instrumentToken: 'NSE_EQ|INE467B01029',
      exchange: { code: 'NSE' },
    };

    test('getStockPrices serves all 8 canonical intervals and normalizes 1H->1h, 1w->1W without 1m/1M collision', async () => {
      const origStockFindUnique = prisma.stock.findUnique;
      const origPriceCount = prisma.historicalPrice.count;
      const origPriceFindMany = prisma.historicalPrice.findMany;
      const origCacheGetOrSet = cacheService.getOrSet;

      const observedQueries = [];

      prisma.stock.findUnique = async () => mockStock;
      prisma.historicalPrice.count = async ({ where }) => {
        observedQueries.push({ op: 'count', interval: where.interval });
        return 1;
      };
      prisma.historicalPrice.findMany = async ({ where }) => {
        observedQueries.push({ op: 'findMany', interval: where.interval });
        return [
          {
            id: `candle-${where.interval}`,
            timestamp: new Date('2026-12-01T09:15:00.000Z'),
            open: '3900.0000',
            high: '3925.0000',
            low: '3890.0000',
            close: '3920.0000',
            volume: 250000n,
            interval: where.interval,
            dataSource: 'UPSTOX',
          },
        ];
      };
      cacheService.getOrSet = async (_key, _ttl, producer) => ({
        data: await producer(),
        cached: false,
      });

      try {
        const cases = [
          ['1m', '1m'],
          ['5m', '5m'],
          ['15m', '15m'],
          ['30m', '30m'],
          ['1h', '1h'],
          ['1H', '1h'],
          ['1D', '1D'],
          ['1d', '1D'],
          ['1W', '1W'],
          ['1w', '1W'],
          ['1M', '1M'],
          ['1mo', '1M'],
        ];

        for (const [inputInterval, expectedCanonical] of cases) {
          const req = {
            params: { id: mockStock.id },
            query: { interval: inputInterval, exchange: 'NSE', limit: '50', latest: 'true' },
          };
          const res = createMockRes();
          let nextErr = null;
          await getStockPrices(req, res, (e) => { nextErr = e; });

          assert.equal(nextErr, null, `Unexpected error for ${inputInterval}: ${nextErr?.message}`);
          assert.equal(res.statusCode, 200);
          assert.equal(res.body.data.interval, expectedCanonical);
          assert.equal(res.body.data.candles.length, 1);
          assert.equal(res.body.data.candles[0].interval, expectedCanonical);
        }

        const queriedIntervals = observedQueries.filter((q) => q.op === 'findMany').map((q) => q.interval);
        assert.deepEqual(queriedIntervals, ['1m', '5m', '15m', '30m', '1h', '1h', '1D', '1D', '1W', '1W', '1M', '1M']);
      } finally {
        prisma.stock.findUnique = origStockFindUnique;
        prisma.historicalPrice.count = origPriceCount;
        prisma.historicalPrice.findMany = origPriceFindMany;
        cacheService.getOrSet = origCacheGetOrSet;
      }
    });

    test('getStockIndicators and getStockPatterns normalize 1H->1h and reject invalid intervals', async () => {
      const origStockFindUnique = prisma.stock.findUnique;
      const origPriceFindMany = prisma.historicalPrice.findMany;
      const origCacheGet = cacheService.get;
      const origCacheSet = cacheService.set;
      const origComputeIndicators = mlClientService.computeIndicators;
      const origAnalyzePatterns = mlClientService.analyzeTechnicalPatterns;

      const intervalsSeen = [];
      prisma.stock.findUnique = async () => mockStock;
      prisma.historicalPrice.findMany = async ({ where }) => {
        intervalsSeen.push(where.interval);
        return [
          {
            id: 'c1',
            timestamp: new Date('2026-12-01T09:15:00.000Z'),
            open: '3900',
            high: '3920',
            low: '3890',
            close: '3915',
            volume: 1000n,
            interval: where.interval,
          },
        ];
      };
      cacheService.get = async () => null;
      cacheService.set = async () => true;
      mlClientService.computeIndicators = async () => ({
        total_candles: 1,
        warmup_status: 'INSUFFICIENT_OBSERVATIONS',
        indicators: { timestamps: ['2026-12-01T09:15:00.000Z'], sma: {} },
        latest: { close: 3915 },
        metadata: {},
      });
      mlClientService.analyzeTechnicalPatterns = async () => ({
        stance: 'NEUTRAL',
        technical_score: 0,
        patterns: [],
      });

      try {
        const indRes = createMockRes();
        let indErr = null;
        await getStockIndicators(
          { params: { id: mockStock.id }, query: { interval: '1H', limit: '10' } },
          indRes,
          (e) => { indErr = e; }
        );
        assert.equal(indErr, null);
        assert.equal(indRes.statusCode, 200);
        assert.equal(indRes.body.data.hasData, true);

        const patRes = createMockRes();
        let patErr = null;
        await getStockPatterns(
          { params: { id: mockStock.id }, query: { interval: '1H' } },
          patRes,
          (e) => { patErr = e; }
        );
        assert.equal(patErr, null);
        assert.equal(patRes.statusCode, 200);
        assert.deepEqual(intervalsSeen, ['1h', '1h']);

        let badErr = null;
        await getStockIndicators(
          { params: { id: mockStock.id }, query: { interval: 'invalidInterval' } },
          createMockRes(),
          (e) => { badErr = e; }
        );
        assert.equal(badErr.code, 'INVALID_INTERVAL');
        assert.equal(badErr.statusCode, 400);
      } finally {
        prisma.stock.findUnique = origStockFindUnique;
        prisma.historicalPrice.findMany = origPriceFindMany;
        cacheService.get = origCacheGet;
        cacheService.set = origCacheSet;
        mlClientService.computeIndicators = origComputeIndicators;
        mlClientService.analyzeTechnicalPatterns = origAnalyzePatterns;
      }
    });
  });

  describe('3. UpstoxProvider & Queue Strict Interval Mapping (No Silent Fallback)', () => {
    test('UpstoxProvider maps all 8 canonical timeframes + 1H alias accurately and throws on invalid interval', async () => {
      const requested = [];
      const mockClient = {
        get: async (url) => {
          requested.push(url);
          return { status: 'success', data: { candles: [] } };
        },
      };
      const provider = new UpstoxProvider({ client: mockClient });

      const expectedSegments = {
        '1m': '/minutes/1/',
        '5m': '/minutes/5/',
        '15m': '/minutes/15/',
        '30m': '/minutes/30/',
        '1h': '/hours/1/',
        '1H': '/hours/1/',
        '1D': '/days/1/',
        '1W': '/weeks/1/',
        '1M': '/months/1/',
      };

      for (const [tf, segment] of Object.entries(expectedSegments)) {
        const res = await provider.getHistoricalCandles('NSE_EQ|INE467B01029', tf, '2026-12-01', '2026-12-02');
        const lastUrl = requested[requested.length - 1];
        assert.ok(lastUrl.includes(segment), `Expected ${tf} URL (${lastUrl}) to include ${segment}`);
        if (tf === '1H') {
          assert.equal(res.interval, '1h');
          assert.ok(!lastUrl.includes('/days/1/'), '1H must never silently fall back to 1D');
        }
      }

      await assert.rejects(
        () => provider.getHistoricalCandles('NSE_EQ|INE467B01029', 'BAD_TF', '2026-12-01', '2026-12-02'),
        (err) => err.code === 'INVALID_INTERVAL' && err.statusCode === 400
      );

      await assert.rejects(
        () => provider.getIntradayCandles('NSE_EQ|INE467B01029', '1D'),
        (err) => err.code === 'INVALID_INTERVAL' && err.statusCode === 400
      );
    });

    test('marketData.queue normalizes 1H->1h, separates 1m vs 1M jobIds, and detects partial intraday Friday lag on weekends', async () => {
      assert.equal(normalizeIngestionInterval('1H'), '1h');
      assert.equal(normalizeIngestionInterval('1m'), '1m');
      assert.equal(normalizeIngestionInterval('1M'), '1M');
      assert.equal(normalizeIngestionInterval('1w'), '1W');
      assert.throws(() => normalizeIngestionInterval('bogus'), (err) => err.code === 'INVALID_INTERVAL');

      const fixedNow = new Date('2026-12-06T08:00:00.000Z'); // Sunday
      const jobMin = buildMarketDataJobId({ symbol: 'TCS', interval: '1m' }, { now: fixedNow });
      const jobMonth = buildMarketDataJobId({ symbol: 'TCS', interval: '1M' }, { now: fixedNow });
      const jobHourUpper = buildMarketDataJobId({ symbol: 'TCS', interval: '1H' }, { now: fixedNow });
      assert.notEqual(jobMin, jobMonth);
      assert.ok(jobHourUpper.includes('-1h-'));

      // Sunday Dec 6, 2026: Friday Dec 4 expected. DB only has 12:00 IST (06:30Z) 15m candle -> lag MUST trigger!
      let ingestCalled = 0;
      const processor = buildMarketDataProcessor({
        nowProvider: () => fixedNow,
        prismaClient: {
          stock: { findMany: async () => [{ id: 's1', symbol: 'TCS' }] },
          historicalPrice: {
            findFirst: async () => ({ timestamp: new Date('2026-12-04T06:30:00.000Z') }), // 12:00 IST Friday
          },
        },
        ingestionService: {
          ingest: async (opts) => {
            ingestCalled += 1;
            assert.equal(opts.interval, '15m');
            return { status: 'SUCCESS', totalInserted: 5, totalUpdated: 0, details: [] };
          },
        },
      });

      const res = await processor({
        id: 'weekend-intraday-catchup',
        data: { symbols: ['TCS'], exchange: 'NSE', interval: '15m', incremental: true, scheduled: true },
      });
      assert.equal(ingestCalled, 1);
      assert.equal(res.inserted, 5);
    });
  });

  describe('4. Interval-Aware Ingestion Lookback, Intraday Incremental Sync & Weekly/Monthly Gap Analysis', () => {
    test('uses interval-aware default lookback windows when years & from are omitted', () => {
      const service = new HistoricalIngestionService({
        prisma: {},
        redisClient: createInMemoryRedisMock(),
      });

      assert.equal(getDefaultLookbackDaysForInterval('1M'), INTERVAL_DEFAULT_LOOKBACK_DAYS['1M']);
      assert.equal(getDefaultLookbackDaysForInterval('1W'), 1095);
      assert.equal(getDefaultLookbackDaysForInterval('1D'), 1095);
      assert.equal(getDefaultLookbackDaysForInterval('1h'), 270);
      assert.equal(getDefaultLookbackDaysForInterval('30m'), 180);
      assert.equal(getDefaultLookbackDaysForInterval('15m'), 60);
      assert.equal(getDefaultLookbackDaysForInterval('5m'), 30);
      assert.equal(getDefaultLookbackDaysForInterval('1m'), 14);
      assert.equal(getDefaultLookbackDaysForInterval('1m', 2), 730);

      const range1m = service._validateDateRange(undefined, '2026-12-05', null, '1m');
      const range1M = service._validateDateRange(undefined, '2026-12-05', null, '1M');
      assert.equal(range1m.toDate, '2026-12-05');
      assert.equal(range1m.fromDate, '2026-11-21');
      assert.equal(range1M.toDate, '2026-12-05');
      assert.equal(range1M.fromDate, '2021-12-06');
      assert.ok(new Date(range1M.fromDate) < new Date(range1m.fromDate));

      // Verify omitted `from` with an even older historical `to` anchors lookback to `to` (never Date.now())
      const historical1m = service._validateDateRange(undefined, '2024-06-15', null, '1m');
      assert.deepEqual(historical1m, { fromDate: '2024-06-01', toDate: '2024-06-15' });

      assert.throws(
        () => service._validateDateRange(undefined, 'not-a-date', null, '1m'),
        (err) => err.code === 'INVALID_DATE_TO'
      );
      assert.throws(
        () => service._validateDateRange(undefined, '2099-01-01', null, '1m'),
        (err) => err.code === 'INVALID_DATE_FUTURE'
      );
    });

    test('intraday incremental sync fetches same-day afternoon bars when morning run stopped mid-session, and skips once 15:30 IST close stored', async () => {
      const mockStock = {
        id: 'stock-tcs-id',
        symbol: 'TCS',
        instrumentToken: 'NSE_EQ|INE467B01029',
        isActive: true,
        exchange: { code: 'NSE' },
      };

      const morningBarTs = new Date('2026-12-04T04:30:00.000Z'); // 10:00 IST (ends 10:15 IST < 15:30 IST)
      const afternoonNow = new Date('2026-12-04T10:35:00.000Z'); // 16:05 IST same day
      const closingBarTs = new Date('2026-12-04T09:45:00.000Z'); // 15:15 IST (15m bar ends 15:30 IST)

      let currentLatest = morningBarTs;
      let providerCalls = 0;

      const service = new HistoricalIngestionService({
        prisma: {
          stock: { findFirst: async () => mockStock },
          historicalPrice: {
            findFirst: async () => ({ timestamp: currentLatest }),
          },
          dataSourceLog: { create: async () => ({}) },
          systemConfig: { upsert: async () => ({}) },
        },
        persistence: {
          persistBatch: async (_stockId, _interval, candles) => ({
            inserted: candles.length,
            updated: 0,
            skipped: 0,
            errors: [],
          }),
        },
        cacheService: { invalidateStockPricesCache: async () => 1 },
        redisClient: createInMemoryRedisMock(),
        provider: {
          resolveInstrumentKey: () => mockStock.instrumentToken,
          getHistoricalCandles: async (_key, interval, from, to) => {
            providerCalls += 1;
            assert.equal(interval, '15m');
            assert.equal(from, '2026-12-04');
            assert.equal(to, '2026-12-04');
            return {
              status: 'SUCCESS',
              data: [
                {
                  timestamp: closingBarTs,
                  open: '3900.0000',
                  high: '3910.0000',
                  low: '3895.0000',
                  close: '3905.0000',
                  volume: 50000n,
                  dataSource: 'UPSTOX',
                },
              ],
              rejected: [],
              failedChunks: [],
            };
          },
        },
      });

      assert.equal(isIntradaySessionComplete({
        latestTimestamp: morningBarTs,
        interval: '15m',
        targetDateStr: '2026-12-04',
        now: afternoonNow,
      }), false);

      // Run 1: Same date as morning candle -> MUST fetch remaining intraday bars
      const run1 = await service.ingest({
        symbols: ['TCS'],
        interval: '15m',
        to: '2026-12-04',
        incremental: true,
        now: afternoonNow,
      });
      assert.equal(providerCalls, 1);
      assert.equal(run1.totalInserted, 1);
      assert.equal(run1.details[0].alreadyUpToDate, undefined);

      // Run 2: Now latest stored candle is 15:15 IST (bar ends 15:30 IST) -> skips cleanly
      currentLatest = closingBarTs;
      const run2 = await service.ingest({
        symbols: ['TCS'],
        interval: '15m',
        to: '2026-12-04',
        incremental: true,
        now: afternoonNow,
      });
      assert.equal(providerCalls, 1, 'Completed intraday session must not re-fetch');
      assert.equal(run2.details[0].alreadyUpToDate, true);
      assert.equal(isIntradayInterval('1H'), true);
    });

    test('weekly (1W) and monthly (1M) gap analysis measures ISO weeks/months instead of falsely flagging trading days as missing', () => {
      // 3 trading weeks in Nov 2026: Nov 2, Nov 9, Nov 16 (Mondays at 00:00 IST -> 18:30 UTC prev day)
      const weeklyCoverage = analyzeIntervalCandleCoverage({
        interval: '1W',
        fromDate: '2026-11-02',
        toDate: '2026-11-20',
        candleTimestamps: [
          new Date('2026-11-01T18:30:00.000Z'), // Week of Nov 2
          new Date('2026-11-08T18:30:00.000Z'), // Week of Nov 9
          new Date('2026-11-15T18:30:00.000Z'), // Week of Nov 16
        ],
      });
      assert.equal(weeklyCoverage.periodUnit, 'WEEK');
      assert.equal(weeklyCoverage.expectedTradingDaysCount, 3);
      assert.equal(weeklyCoverage.missingTradingDaysCount, 0);
      assert.equal(weeklyCoverage.coveragePercentage, 100);
      assert.deepEqual(weeklyCoverage.unexpectedGaps, []);

      // 3 months: Oct, Nov, Dec 2026
      const monthlyCoverage = analyzeIntervalCandleCoverage({
        interval: '1M',
        fromDate: '2026-10-01',
        toDate: '2026-12-05',
        candleTimestamps: [
          new Date('2026-09-30T18:30:00.000Z'), // 2026-10-01 IST
          new Date('2026-10-31T18:30:00.000Z'), // 2026-11-01 IST
          new Date('2026-11-30T18:30:00.000Z'), // 2026-12-01 IST
        ],
      });
      assert.equal(monthlyCoverage.periodUnit, 'MONTH');
      assert.equal(monthlyCoverage.expectedTradingDaysCount, 3);
      assert.equal(monthlyCoverage.missingTradingDaysCount, 0);
      assert.equal(monthlyCoverage.coveragePercentage, 100);

      // Verify missing 2 consecutive weeks triggers unexpectedGaps accurately
      const gappedWeekly = analyzeIntervalCandleCoverage({
        interval: '1W',
        fromDate: '2026-11-02',
        toDate: '2026-11-27',
        candleTimestamps: [
          new Date('2026-11-01T18:30:00.000Z'), // Week 1 present; Weeks 2 & 3 missing
          new Date('2026-11-22T18:30:00.000Z'), // Week 4 present
        ],
      });
      assert.equal(gappedWeekly.expectedTradingDaysCount, 4);
      assert.equal(gappedWeekly.missingTradingDaysCount, 2);
      assert.equal(gappedWeekly.unexpectedGaps.length, 1);
      assert.equal(gappedWeekly.unexpectedGaps[0].daysCount, 2);
    });
  });
});
