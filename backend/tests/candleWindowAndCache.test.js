import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import prisma from '../src/config/prisma.js';
import mlClientService from '../src/services/mlClient.service.js';
import cacheService, { CACHE_TTL, CacheService } from '../src/services/cache.service.js';
import { fetchLatestChronologicalCandles } from '../src/utils/candleQuery.js';
import { getStockIndicators, getStockFeatures } from '../src/controllers/indicator.controller.js';
import { getStockPatterns } from '../src/controllers/pattern.controller.js';
import { getStockPrices } from '../src/controllers/stock.controller.js';
import { getMarketOverview, getMarketIndices } from '../src/controllers/market.controller.js';
import tokenService from '../src/services/token.service.js';
import { AppError } from '../src/middleware/errorHandler.js';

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

describe('Milestone 5 — Step 3: Candle Window Ordering, Governance Bounds & Cache Keys', () => {
  test('fetchLatestChronologicalCandles requests DESC newest window, respects MARKET_DATA_SERVE_MAX_DATE, and returns ASC order', async () => {
    let capturedQuery = null;
    const newestDescCandles = [
      { id: 'c3', timestamp: new Date('2025-05-03T09:15:00Z'), open: 103, high: 105, low: 102, close: 104, volume: 300n },
      { id: 'c2', timestamp: new Date('2025-05-02T09:15:00Z'), open: 102, high: 104, low: 101, close: 103, volume: 200n },
      { id: 'c1', timestamp: new Date('2025-05-01T09:15:00Z'), open: 101, high: 103, low: 100, close: 102, volume: 100n },
    ];

    const mockPrisma = {
      historicalPrice: {
        findMany: async (args) => {
          capturedQuery = args;
          return newestDescCandles;
        },
      },
    };

    const result = await fetchLatestChronologicalCandles({
      prismaClient: mockPrisma,
      stockId: 'stock-uuid-1',
      interval: '1D',
      limit: 500,
      maxDateEnv: '2026-07-13T23:59:59.000Z',
    });

    assert.deepEqual(capturedQuery.orderBy, [{ timestamp: 'desc' }, { id: 'desc' }]);
    assert.equal(capturedQuery.take, 500);
    assert.equal(capturedQuery.where.stockId, 'stock-uuid-1');
    assert.equal(capturedQuery.where.interval, '1D');
    assert.equal(capturedQuery.where.timestamp.lte.toISOString(), '2026-07-13T23:59:59.000Z');

    assert.deepEqual(
      result.candles.map((c) => c.id),
      ['c1', 'c2', 'c3']
    );
    assert.equal(result.latestTimestamp, '2025-05-03T09:15:00.000Z');
    assert.equal(result.maxServeDate.toISOString(), '2026-07-13T23:59:59.000Z');
  });

  test('fetchLatestChronologicalCandles maps DB connectivity failures to 503 DATABASE_UNAVAILABLE', async () => {
    const failingPrisma = {
      historicalPrice: {
        findMany: async () => {
          const err = new Error("Can't reach database server at localhost:5432");
          err.code = 'P1001';
          throw err;
        },
      },
    };

    await assert.rejects(
      () =>
        fetchLatestChronologicalCandles({
          prismaClient: failingPrisma,
          stockId: 'stock-uuid-1',
        }),
      (err) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.statusCode, 503);
        assert.equal(err.code, 'DATABASE_UNAVAILABLE');
        assert.ok(!err.message.includes('5432'));
        return true;
      }
    );
  });

  test('CacheService invalidateStockPricesCache clears prices, indicators, features, patterns, predictions, list, and market namespaces', async () => {
    const deletedKeys = [];
    const storeKeys = [
      'stocksense:cache:stocks:prices:stock-1:interval=1D',
      'stocksense:cache:stocks:indicators:stock-1:interval=1D',
      'stocksense:cache:stocks:features:stock-1:interval=1D',
      'stocksense:cache:stocks:patterns:stock-1:interval=1D',
      'stocksense:cache:stocks:predictions:stock-1:NSE:2025-05-03',
      'stocksense:cache:stocks:list:page=1',
      'stocksense:cache:market:overview',
    ];
    const mockRedis = {
      status: 'ready',
      scan: async (_cursor, _matchKw, pattern) => {
        const prefix = pattern.replace(/\*$/, '');
        return ['0', storeKeys.filter((k) => k.startsWith(prefix))];
      },
      del: async (...keys) => {
        deletedKeys.push(...keys);
        return keys.length;
      },
    };

    const cs = new CacheService({ redisClient: mockRedis });
    const totalDeleted = await cs.invalidateStockPricesCache('stock-1');

    assert.equal(totalDeleted, 7);
    assert.deepEqual(deletedKeys.sort(), [...storeKeys].sort());
    assert.equal(CACHE_TTL.STOCK_INDICATORS, 300);
    assert.equal(CACHE_TTL.STOCK_FEATURES, 300);
    assert.equal(CACHE_TTL.STOCK_PATTERNS, 300);
  });

  test('attachLatestCandlesToStocks & buildMarketSnapshotFromStocks compute authentic movers and handle missing candles safely', async () => {
    const { attachLatestCandlesToStocks, buildMarketSnapshotFromStocks } = await import('../src/utils/candleQuery.js');
    const mockPrisma = {
      historicalPrice: {
        findMany: async ({ where }) => {
          if (where.stockId === 'id-up') {
            return [
              { timestamp: new Date('2026-03-11T09:15:00Z'), open: 100, close: 110, volume: 5000n },
              { timestamp: new Date('2026-03-10T09:15:00Z'), open: 98, close: 100, volume: 4000n },
            ];
          }
          if (where.stockId === 'id-dn') {
            return [
              { timestamp: new Date('2026-03-11T09:15:00Z'), open: 200, close: 190, volume: 3000n },
              { timestamp: new Date('2026-03-10T09:15:00Z'), open: 202, close: 200, volume: 3500n },
            ];
          }
          return [];
        },
      },
    };

    const enriched = await attachLatestCandlesToStocks(
      [
        { id: 'id-up', symbol: 'GAINCO', companyName: 'Gain Co', exchange: { code: 'NSE' } },
        { id: 'id-dn', symbol: 'LOSSCO', companyName: 'Loss Co', exchange: { code: 'NSE' } },
        { id: 'id-none', symbol: 'NODATA', companyName: 'No Data Co', exchange: { code: 'NSE' } },
      ],
      mockPrisma
    );

    assert.equal(enriched[0].latestCandle.close, 110);
    assert.equal(enriched[0].latestCandle.changePct, 10);
    assert.equal(enriched[0].latestCandle.dataFreshness, 'HISTORICAL_CLOSE');
    assert.equal(enriched[0].ltp, undefined);
    assert.equal(enriched[2].latestCandle, null);

    const snapshot = buildMarketSnapshotFromStocks(enriched);
    assert.equal(snapshot.breadth.advances, 1);
    assert.equal(snapshot.breadth.declines, 1);
    assert.equal(snapshot.breadth.evaluatedCount, 2);
    assert.equal(snapshot.topGainers[0].symbol, 'GAINCO');
    assert.equal(snapshot.topLosers[0].symbol, 'LOSSCO');
    assert.equal(snapshot.dataFreshness, 'HISTORICAL_CLOSE');

    const emptySnapshot = buildMarketSnapshotFromStocks([{ id: 'x', latestCandle: null }]);
    assert.equal(emptySnapshot.breadth.evaluatedCount, 0);
    assert.equal(emptySnapshot.dataFreshness, 'UNAVAILABLE');
  });

  test('indicator, feature, and pattern controllers key cache by latest candle timestamp and pass ascending latest window to ML', async () => {
    const originalStockFindUnique = prisma.stock.findUnique;
    const originalPriceFindMany = prisma.historicalPrice.findMany;
    const originalComputeIndicators = mlClientService.computeIndicators;
    const originalEngineerFeatures = mlClientService.engineerFeatures;
    const originalAnalyzePatterns = mlClientService.analyzeTechnicalPatterns;
    const originalCacheGet = cacheService.get;
    const originalCacheSet = cacheService.set;

    const fakeStock = {
      id: '11111111-1111-4111-8111-111111111111',
      symbol: 'RELIANCE',
      companyName: 'Reliance Industries Limited',
      exchange: { code: 'NSE', name: 'National Stock Exchange' },
    };

    const makeDescBatch = (latestDay) => [
      { id: 'b', timestamp: new Date(`2025-06-${latestDay}T09:15:00Z`), open: 110, high: 112, low: 109, close: 111, volume: 200n },
      { id: 'a', timestamp: new Date('2025-06-01T09:15:00Z'), open: 100, high: 102, low: 99, close: 101, volume: 100n },
    ];

    let activeDay = '02';
    const memoryCache = new Map();
    const seenIndicatorCandles = [];
    const seenFeatureCandles = [];
    const seenPatternCandles = [];

    prisma.stock.findUnique = async () => fakeStock;
    prisma.historicalPrice.findMany = async (args) => {
      assert.deepEqual(args.orderBy, [{ timestamp: 'desc' }, { id: 'desc' }]);
      return makeDescBatch(activeDay);
    };
    cacheService.get = async (k) => (memoryCache.has(k) ? memoryCache.get(k) : null);
    cacheService.set = async (k, val) => {
      memoryCache.set(k, val);
      return true;
    };
    mlClientService.computeIndicators = async (_sym, candles) => {
      seenIndicatorCandles.push(candles);
      return {
        total_candles: candles.length,
        warmup_status: 'INSUFFICIENT_OBSERVATIONS',
        indicators: { close: candles.map((c) => c.close) },
        latest: { timestamp: candles[candles.length - 1].timestamp.toISOString() },
        metadata: {},
      };
    };
    mlClientService.engineerFeatures = async (_sym, candles) => {
      seenFeatureCandles.push(candles);
      return {
        total_rows: candles.length,
        feature_count: 23,
        feature_names: [],
        features: [{ timestamp: candles[candles.length - 1].timestamp.toISOString() }],
        metadata: {},
      };
    };
    mlClientService.analyzeTechnicalPatterns = async (candles) => {
      seenPatternCandles.push(candles);
      return {
        stance: 'NEUTRAL',
        technical_score: 0,
        summary: 'ok',
        patterns: [],
        support_resistance: [],
        signals: [],
        indicators: { close_price: candles[candles.length - 1].close },
        total_candles_analyzed: candles.length,
      };
    };

    try {
      // 1. Indicators: miss -> hit -> miss on newer candle timestamp
      const resInd1 = createMockRes();
      await getStockIndicators(
        { params: { id: fakeStock.id }, query: {}, correlationId: 'cid-1' },
        resInd1,
        (err) => { throw err; }
      );
      assert.equal(resInd1.statusCode, 200);
      assert.equal(resInd1.body.meta.cached, false);
      assert.equal(seenIndicatorCandles[0][0].id, 'a');
      assert.equal(seenIndicatorCandles[0][1].id, 'b');

      const resIndHit = createMockRes();
      await getStockIndicators(
        { params: { id: fakeStock.id }, query: {}, correlationId: 'cid-2' },
        resIndHit,
        (err) => { throw err; }
      );
      assert.equal(resIndHit.body.meta.cached, true);
      assert.equal(seenIndicatorCandles.length, 1);

      activeDay = '03';
      const resIndNewBar = createMockRes();
      await getStockIndicators(
        { params: { id: fakeStock.id }, query: {}, correlationId: 'cid-3' },
        resIndNewBar,
        (err) => { throw err; }
      );
      assert.equal(resIndNewBar.body.meta.cached, false);
      assert.equal(seenIndicatorCandles.length, 2);

      // 2. Features: miss -> hit
      const resFeat1 = createMockRes();
      await getStockFeatures(
        { params: { id: fakeStock.id }, query: { dropNa: 'true' }, correlationId: 'cid-4' },
        resFeat1,
        (err) => { throw err; }
      );
      assert.equal(resFeat1.statusCode, 200);
      assert.equal(resFeat1.body.meta.cached, false);
      assert.equal(seenFeatureCandles[0][0].id, 'a');

      const resFeatHit = createMockRes();
      await getStockFeatures(
        { params: { id: fakeStock.id }, query: { dropNa: 'true' }, correlationId: 'cid-5' },
        resFeatHit,
        (err) => { throw err; }
      );
      assert.equal(resFeatHit.body.meta.cached, true);
      assert.equal(seenFeatureCandles.length, 1);

      // 3. Patterns: miss -> hit
      const resPat1 = createMockRes();
      await getStockPatterns(
        { params: { id: fakeStock.id }, query: {}, correlationId: 'cid-6' },
        resPat1,
        (err) => { throw err; }
      );
      assert.equal(resPat1.statusCode, 200);
      assert.equal(resPat1.body.meta.cached, false);
      assert.equal(seenPatternCandles[0][0].id, 'a');

      const resPatHit = createMockRes();
      await getStockPatterns(
        { params: { id: fakeStock.id }, query: {}, correlationId: 'cid-7' },
        resPatHit,
        (err) => { throw err; }
      );
      assert.equal(resPatHit.body.meta.cached, true);
      assert.equal(seenPatternCandles.length, 1);
    } finally {
      prisma.stock.findUnique = originalStockFindUnique;
      prisma.historicalPrice.findMany = originalPriceFindMany;
      mlClientService.computeIndicators = originalComputeIndicators;
      mlClientService.engineerFeatures = originalEngineerFeatures;
      mlClientService.analyzeTechnicalPatterns = originalAnalyzePatterns;
      cacheService.get = originalCacheGet;
      cacheService.set = originalCacheSet;
    }
  });

  test('Task E: alternateListing respects MARKET_DATA_SERVE_MAX_DATE and market overview/indices cache keys include ceiling', async () => {
    const origEnv = process.env.MARKET_DATA_SERVE_MAX_DATE;
    const origStockFindUnique = prisma.stock.findUnique;
    const origStockFindFirst = prisma.stock.findFirst;
    const origStockCount = prisma.stock.count;
    const origStockFindMany = prisma.stock.findMany;
    const origStockGroupBy = prisma.stock.groupBy;
    const origExchangeFindMany = prisma.exchange.findMany;
    const origSysConfigFindUnique = prisma.systemConfig.findUnique;
    const origDsLogFindFirst = prisma.dataSourceLog.findFirst;
    const origPriceCount = prisma.historicalPrice.count;
    const origPriceFindMany = prisma.historicalPrice.findMany;
    const origTokenStatus = tokenService.getTokenStatus;
    const origCacheGetOrSet = cacheService.getOrSet;

    const capturedCacheKeys = [];
    let capturedAltSomeWhere = null;
    let capturedAltCountWhere = null;

    try {
      process.env.MARKET_DATA_SERVE_MAX_DATE = '2026-07-13T23:59:59.999Z';

      const altBseId = '22222222-2222-4222-8222-222222222222';
      prisma.stock.findUnique = async () => ({
        id: altBseId,
        symbol: 'RELIANCE',
        companyName: 'Reliance Industries',
        isin: 'INE002A01018',
        instrumentToken: 'BSE_EQ|INE002A01018',
        exchange: { code: 'BSE' },
      });
      prisma.historicalPrice.count = async ({ where }) => {
        if (where.stockId === 'nse-id') {
          capturedAltCountWhere = where;
          return 12;
        }
        return 0;
      };
      prisma.historicalPrice.findMany = async () => [];
      prisma.stock.findMany = async () => [];
      prisma.stock.findFirst = async ({ where }) => {
        capturedAltSomeWhere = where?.historicalPrices?.some || null;
        return {
          id: 'nse-id',
          symbol: 'RELIANCE',
          companyName: 'Reliance Industries',
          exchange: { code: 'NSE', name: 'National Stock Exchange' },
        };
      };
      cacheService.getOrSet = async (key, _ttl, fn) => {
        capturedCacheKeys.push(key);
        const data = await fn();
        return { data, cached: false };
      };

      const resAlt = createMockRes();
      await getStockPrices(
        { params: { id: altBseId }, query: { interval: '1D' } },
        resAlt,
        (err) => { throw err; }
      );
      assert.ok(capturedAltSomeWhere?.timestamp?.lte instanceof Date, 'alternateListing query must enforce lte ceiling');
      assert.ok(capturedAltCountWhere?.timestamp?.lte instanceof Date, 'alternateListing count must enforce lte ceiling');
      assert.equal(resAlt.body.data.alternateListing.candlesCount, 12);

      // Market overview & indices cache keys must include max ceiling when set
      prisma.stock.count = async () => 5;
      prisma.exchange.findMany = async () => [];
      prisma.stock.groupBy = async () => [];
      prisma.stock.findMany = async () => [];
      tokenService.getTokenStatus = async () => ({ active: false, configured: false, code: 'NOT_CONFIGURED', source: 'NONE' });
      prisma.systemConfig.findUnique = async () => null;
      prisma.dataSourceLog.findFirst = async () => null;

      const resOv = createMockRes();
      await getMarketOverview({}, resOv, (err) => { throw err; });
      const resIdx = createMockRes();
      await getMarketIndices({}, resIdx, (err) => { throw err; });

      const ovKey1 = capturedCacheKeys.find((k) => k.includes('market:overview'));
      const idxKey1 = capturedCacheKeys.find((k) => k.includes('market:indices'));
      assert.match(ovKey1, /max=2026-07-13/);
      assert.match(idxKey1, /max=2026-07-13/);

      delete process.env.MARKET_DATA_SERVE_MAX_DATE;
      const resOvDefault = createMockRes();
      await getMarketOverview({}, resOvDefault, (err) => { throw err; });
      const ovKey2 = capturedCacheKeys[capturedCacheKeys.length - 1];
      assert.notEqual(ovKey1, ovKey2, 'Changing MARKET_DATA_SERVE_MAX_DATE must alter market:overview cache key');
    } finally {
      if (origEnv === undefined) delete process.env.MARKET_DATA_SERVE_MAX_DATE;
      else process.env.MARKET_DATA_SERVE_MAX_DATE = origEnv;
      prisma.stock.findUnique = origStockFindUnique;
      prisma.stock.findFirst = origStockFindFirst;
      prisma.stock.count = origStockCount;
      prisma.stock.findMany = origStockFindMany;
      prisma.stock.groupBy = origStockGroupBy;
      prisma.exchange.findMany = origExchangeFindMany;
      prisma.systemConfig.findUnique = origSysConfigFindUnique;
      prisma.dataSourceLog.findFirst = origDsLogFindFirst;
      prisma.historicalPrice.count = origPriceCount;
      prisma.historicalPrice.findMany = origPriceFindMany;
      tokenService.getTokenStatus = origTokenStatus;
      cacheService.getOrSet = origCacheGetOrSet;
    }
  });

  test('Phase 5: getStockPrices with latest=true returns newest 1000 candles chronologically ascending without oldest-first truncation', async () => {
    const origStockFindFirst = prisma.stock.findFirst;
    const origPriceCount = prisma.historicalPrice.count;
    const origPriceFindMany = prisma.historicalPrice.findMany;
    const origCacheGetOrSet = cacheService.getOrSet;

    const totalBars = 1250;
    const allCandles = Array.from({ length: totalBars }, (_, idx) => {
      const ts = new Date(Date.UTC(2022, 0, 1, 18, 30, 0) + idx * 86400000);
      return {
        id: `c-${idx}`,
        timestamp: ts,
        open: '800.00',
        high: '810.00',
        low: '795.00',
        close: String((800 + idx).toFixed(2)),
        volume: BigInt(1000 + idx),
        interval: '1D',
        dataSource: 'UPSTOX',
      };
    });

    const capturedQueries = [];
    const capturedKeys = [];

    try {
      prisma.stock.findFirst = async () => ({
        id: 'hdfc-id',
        symbol: 'HDFCBANK',
        companyName: 'HDFC Bank Limited',
        isin: 'INE040A01034',
        instrumentToken: 'NSE_EQ|INE040A01034',
        exchange: { code: 'NSE' },
      });

      prisma.historicalPrice.count = async () => allCandles.length;
      prisma.historicalPrice.findMany = async (args) => {
        capturedQueries.push(args);
        const descOrder = args.orderBy?.[0]?.timestamp === 'desc';
        const ordered = descOrder ? [...allCandles].reverse() : [...allCandles];
        const skip = args.skip || 0;
        const take = args.take || 100;
        return ordered.slice(skip, skip + take);
      };
      cacheService.getOrSet = async (key, _ttl, fn) => {
        capturedKeys.push(key);
        const data = await fn();
        return { data, cached: false };
      };

      const resLatest = createMockRes();
      await getStockPrices(
        { params: { id: 'HDFCBANK' }, query: { exchange: 'NSE', interval: '1D', limit: '1000', latest: 'true', page: '1' } },
        resLatest,
        (err) => { throw err; }
      );

      const latestCandles = resLatest.body.data.candles;
      assert.equal(latestCandles.length, 1000);
      assert.equal(resLatest.body.data.pagination.totalRecords, 1250);
      assert.equal(resLatest.body.data.pagination.totalPages, 2);
      assert.deepEqual(capturedQueries[0].orderBy, [{ timestamp: 'desc' }, { id: 'desc' }]);
      // Chronological ascending within newest window: index 250 .. 1249
      assert.equal(latestCandles[0].close, '1050.00');
      assert.equal(latestCandles[999].close, '2049.00');
      assert.ok(new Date(latestCandles[0].timestamp) < new Date(latestCandles[999].timestamp));

      // Page 2 with latest=true returns remaining older 250 candles in chronological ascending order (0 .. 249)
      const resPage2 = createMockRes();
      await getStockPrices(
        { params: { id: 'HDFCBANK' }, query: { exchange: 'NSE', interval: '1D', limit: '1000', latest: 'true', page: '2' } },
        resPage2,
        (err) => { throw err; }
      );
      assert.equal(resPage2.body.data.candles.length, 250);
      assert.equal(resPage2.body.data.candles[0].close, '800.00');
      assert.equal(resPage2.body.data.candles[249].close, '1049.00');
      assert.ok(capturedKeys[0].includes('latest=true'));
      assert.notEqual(capturedKeys[0], capturedKeys[1]);
    } finally {
      prisma.stock.findFirst = origStockFindFirst;
      prisma.historicalPrice.count = origPriceCount;
      prisma.historicalPrice.findMany = origPriceFindMany;
      cacheService.getOrSet = origCacheGetOrSet;
    }
  });
});
