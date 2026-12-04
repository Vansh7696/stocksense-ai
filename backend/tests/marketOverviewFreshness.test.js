/**
 * StockSense AI — Phase 6: Market-Data Freshness & Provider Auth Status Tests
 * Tests independent assessment of Upstox broker authentication vs PostgreSQL OHLCV
 * freshness across weekends, holidays, active syncs, stale states, and controller payload.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import prisma from '../src/config/prisma.js';
import cacheService from '../src/services/cache.service.js';
import tokenService from '../src/services/token.service.js';
import {
  resolveProviderAuthStatus,
  assessMarketDataFreshness,
  getMarketOverview,
} from '../src/controllers/market.controller.js';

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

describe('Phase 6: Backend Provider Auth vs Market-Data Freshness Tests', () => {
  test('1. resolveProviderAuthStatus cleanly separates CONNECTED, NOT_CONFIGURED, and AUTH_ERROR', () => {
    assert.equal(resolveProviderAuthStatus({ active: true, configured: true }), 'CONNECTED');
    assert.equal(resolveProviderAuthStatus({ active: false, configured: false }), 'NOT_CONFIGURED');
    assert.equal(resolveProviderAuthStatus(null), 'NOT_CONFIGURED');
    assert.equal(
      resolveProviderAuthStatus({ active: false, configured: true, code: 'REAUTHORIZATION_REQUIRED' }),
      'AUTH_ERROR'
    );
    assert.equal(
      resolveProviderAuthStatus({ active: false, configured: false, source: 'ERROR' }),
      'AUTH_ERROR'
    );
  });

  test('2. assessMarketDataFreshness marks data CURRENT before post-close cutoff, STALE after cutoff when behind, SYNCHRONIZING during active lock, and UNAVAILABLE when empty', () => {
    // Wed Dec 2 12:15 IST (before 16:00 IST close cutoff) with Dec 1 candle -> CURRENT
    const currentPreClose = assessMarketDataFreshness({
      latestCandleTimestamp: '2026-11-30T18:30:00.000Z', // 2026-12-01 IST
      lastSyncedAt: '2026-12-02T06:46:16.000Z',
      lastSyncStatus: 'SUCCESS',
      dataSource: 'UPSTOX',
      now: new Date('2026-12-02T06:45:00.000Z'),
    });
    assert.equal(currentPreClose.status, 'CURRENT');
    assert.equal(currentPreClose.latestCandleDate, '2026-12-01');
    assert.equal(currentPreClose.expectedTradingDay, '2026-12-01');

    // Wed Dec 2 16:30 IST (after 16:00 IST cutoff) still holding only Nov 9 candle -> STALE
    const staleAfterClose = assessMarketDataFreshness({
      latestCandleTimestamp: '2026-11-08T18:30:00.000Z', // 2026-11-09 IST
      lastSyncedAt: '2026-11-10T10:37:03.000Z',
      lastSyncStatus: 'SUCCESS',
      dataSource: 'UPSTOX',
      now: new Date('2026-12-02T11:00:00.000Z'),
    });
    assert.equal(staleAfterClose.status, 'STALE');
    assert.equal(staleAfterClose.latestCandleDate, '2026-11-09');
    assert.equal(staleAfterClose.expectedTradingDay, '2026-12-02');

    // Active sync lock -> SYNCHRONIZING
    const syncing = assessMarketDataFreshness({
      latestCandleTimestamp: '2026-11-08T18:30:00.000Z',
      isSynchronizing: true,
      now: new Date('2026-12-02T11:00:00.000Z'),
    });
    assert.equal(syncing.status, 'SYNCHRONIZING');
    assert.equal(syncing.isSynchronizing, true);

    // No stored candles -> UNAVAILABLE
    const unavailable = assessMarketDataFreshness({
      latestCandleTimestamp: null,
      now: new Date('2026-12-02T11:00:00.000Z'),
    });
    assert.equal(unavailable.status, 'UNAVAILABLE');
    assert.equal(unavailable.latestCandleDate, null);
  });

  test('3. assessMarketDataFreshness never falsely treats weekends or exchange holidays as stale/failure', () => {
    // Saturday Dec 5, 2026 with Friday Dec 4 candle -> CURRENT
    const weekend = assessMarketDataFreshness({
      latestCandleTimestamp: '2026-12-03T18:30:00.000Z', // 2026-12-04 IST (Friday)
      lastSyncStatus: 'SUCCESS',
      now: new Date('2026-12-05T12:00:00.000Z'),
    });
    assert.equal(weekend.status, 'CURRENT');
    assert.equal(weekend.expectedTradingDay, '2026-12-04');

    // Friday Dec 25, 2026 (Christmas Holiday) with Thursday Dec 24 candle -> CURRENT
    const christmasHoliday = assessMarketDataFreshness({
      latestCandleTimestamp: '2026-12-23T18:30:00.000Z', // 2026-12-24 IST
      lastSyncStatus: 'SUCCESS',
      now: new Date('2026-12-25T11:30:00.000Z'),
    });
    assert.equal(christmasHoliday.status, 'CURRENT');
    assert.equal(christmasHoliday.expectedTradingDay, '2026-12-24');
  });

  test('4. getMarketOverview exposes independent connected authStatus alongside STALE dataFreshness when token exists but DB lags', async () => {
    const origEnv = process.env.MARKET_DATA_SERVE_MAX_DATE;
    const origStockCount = prisma.stock.count;
    const origExchangeFindMany = prisma.exchange.findMany;
    const origStockGroupBy = prisma.stock.groupBy;
    const origStockFindMany = prisma.stock.findMany;
    const origSysConfigFindUnique = prisma.systemConfig.findUnique;
    const origDsLogFindFirst = prisma.dataSourceLog.findFirst;
    const origPriceFindFirst = prisma.historicalPrice.findFirst;
    const origPriceFindMany = prisma.historicalPrice.findMany;
    const origTokenStatus = tokenService.getTokenStatus;
    const origCacheGetOrSet = cacheService.getOrSet;

    try {
      delete process.env.MARKET_DATA_SERVE_MAX_DATE;
      prisma.stock.count = async () => 5;
      prisma.exchange.findMany = async () => [{ code: 'NSE', _count: { stocks: 5 } }];
      prisma.stock.groupBy = async () => [{ instrumentType: 'EQUITY', _count: { id: 5 } }];
      prisma.stock.findMany = async () => [];
      prisma.systemConfig.findUnique = async () => null;
      prisma.historicalPrice.findMany = async () => [];
      prisma.historicalPrice.findFirst = async () => ({
        timestamp: new Date('2026-11-08T18:30:00.000Z'), // Nov 9 IST (stale)
        dataSource: 'UPSTOX',
      });
      prisma.dataSourceLog.findFirst = async ({ where }) => {
        if (where?.operation === 'SYNC_OHLCV') {
          return {
            provider: 'UPSTOX',
            operation: 'SYNC_OHLCV',
            status: 'SUCCESS',
            createdAt: new Date('2026-11-10T10:37:03.000Z'),
          };
        }
        return null;
      };
      // Token is ACTIVE, yet DB stopped at Nov 9 -> must show authStatus CONNECTED and dataFreshness STALE
      tokenService.getTokenStatus = async () => ({
        configured: true,
        active: true,
        code: 'ACTIVE',
        source: 'ENVIRONMENT_VARIABLE',
        expiresAt: 'Static .env override',
        reason: 'Active (Static Override)',
      });
      cacheService.getOrSet = async (_k, _t, fn) => ({ data: await fn(), cached: false });

      const res = createMockRes();
      await getMarketOverview({}, res, (err) => { throw err; });

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.data.provider.authStatus, 'CONNECTED');
      assert.equal(res.body.data.provider.active, true);
      assert.equal(res.body.data.dataFreshness.status, 'STALE');
      assert.equal(res.body.data.dataFreshness.latestCandleDate, '2026-11-09');
      assert.equal(res.body.data.dataFreshness.lastSyncedAt, '2026-11-10T10:37:03.000Z');
      assert.equal(res.body.data.dataFreshness.dataSource, 'UPSTOX');
    } finally {
      if (origEnv !== undefined) process.env.MARKET_DATA_SERVE_MAX_DATE = origEnv;
      prisma.stock.count = origStockCount;
      prisma.exchange.findMany = origExchangeFindMany;
      prisma.stock.groupBy = origStockGroupBy;
      prisma.stock.findMany = origStockFindMany;
      prisma.systemConfig.findUnique = origSysConfigFindUnique;
      prisma.dataSourceLog.findFirst = origDsLogFindFirst;
      prisma.historicalPrice.findFirst = origPriceFindFirst;
      prisma.historicalPrice.findMany = origPriceFindMany;
      tokenService.getTokenStatus = origTokenStatus;
      cacheService.getOrSet = origCacheGetOrSet;
    }
  });
});
