import prisma from '../config/prisma.js';
import redisClient, { isRedisReady } from '../config/redis.js';
import cacheService, { CACHE_TTL } from '../services/cache.service.js';
import tokenService from '../services/token.service.js';
import { HISTORICAL_INGESTION_LOCK_KEY } from '../services/historical/historicalIngestion.service.js';
import {
  attachLatestCandlesToStocks,
  buildMarketSnapshotFromStocks,
  computeEffectivePriceQueryBounds,
} from '../utils/candleQuery.js';
import {
  getLatestExpectedCompletedTradingDay,
  toKolkataDateString,
} from '../utils/tradingCalendar.js';

/**
 * Normalizes Upstox token status metadata into a clear 3-state auth status:
 * CONNECTED | NOT_CONFIGURED | AUTH_ERROR.
 */
export function resolveProviderAuthStatus(tokenStatus) {
  if (!tokenStatus) return 'NOT_CONFIGURED';
  if (tokenStatus.active === true) return 'CONNECTED';
  if (
    tokenStatus.source === 'ERROR' ||
    tokenStatus.configured === true ||
    tokenStatus.code === 'AUTH_ERROR'
  ) {
    return 'AUTH_ERROR';
  }
  return 'NOT_CONFIGURED';
}

/**
 * Evaluates historical market-data freshness independently from broker token auth status
 * using the verified NSE trading calendar (excluding weekends, holidays, and pre-16:00 IST hours)
 * plus active Redis ingestion lock status.
 */
export function assessMarketDataFreshness({
  latestCandleTimestamp = null,
  lastSyncedAt = null,
  lastSyncStatus = null,
  dataSource = null,
  isSynchronizing = false,
  maxServeDate = null,
  now = new Date(),
} = {}) {
  const referenceNow = now instanceof Date ? now : new Date(now);
  const expectedTradingDay = getLatestExpectedCompletedTradingDay(referenceNow, {
    cutoffMinutes: 16 * 60,
    maxDate: maxServeDate,
  });

  const latestTsIso = latestCandleTimestamp
    ? (latestCandleTimestamp instanceof Date
        ? latestCandleTimestamp.toISOString()
        : String(latestCandleTimestamp))
    : null;
  const latestCandleDate = latestTsIso ? toKolkataDateString(latestTsIso) : null;

  let status;
  if (isSynchronizing) {
    status = 'SYNCHRONIZING';
  } else if (!latestCandleDate) {
    status = 'UNAVAILABLE';
  } else if (latestCandleDate >= expectedTradingDay) {
    status = 'CURRENT';
  } else {
    status = 'STALE';
  }

  return {
    status,
    latestCandleTimestamp: latestTsIso,
    latestCandleDate,
    expectedTradingDay,
    lastSyncedAt: lastSyncedAt
      ? (lastSyncedAt instanceof Date ? lastSyncedAt.toISOString() : String(lastSyncedAt))
      : null,
    lastSyncStatus: lastSyncStatus || null,
    dataSource: dataSource || null,
    isSynchronizing: Boolean(isSynchronizing),
    evaluatedAt: referenceNow.toISOString(),
  };
}

/**
 * GET /api/market/overview
 * Real platform market overview aggregate without fabricated live prices.
 * Returns total active instrument counts, exchange breakdowns,
 * instrument type breakdowns, Upstox provider status, and last ingestion metadata.
 */
export async function getMarketOverview(req, res, next) {
  try {
    const { effectiveToDate, maxServeDate } = computeEffectivePriceQueryBounds(null, null);
    const cacheKey = cacheService.buildKey(
      'market:overview',
      maxServeDate ? `max=${maxServeDate.toISOString()}` : 'default'
    );

    const { data, cached } = await cacheService.getOrSet(
      cacheKey,
      CACHE_TTL.MARKET_OVERVIEW,
      async () => {
        const [
          totalActiveInstruments,
          exchangesData,
          typeCountsData,
          tokenStatus,
          ingestionConfig,
          latestDataSourceLog,
          activeEquitiesSample,
          latestCandleRow,
          latestOhlcvSuccessLog,
          latestOhlcvAttemptLog,
          historicalSyncConfig,
        ] = await Promise.all([
          // 1. Total active instruments
          prisma.stock.count({ where: { isActive: true } }),

          // 2. Counts grouped by Exchange code
          prisma.exchange.findMany({
            select: {
              code: true,
              _count: {
                select: {
                  stocks: { where: { isActive: true } },
                },
              },
            },
          }),

          // 3. Counts grouped by Instrument Type
          prisma.stock.groupBy({
            by: ['instrumentType'],
            where: { isActive: true },
            _count: { id: true },
          }),

          // 4. Provider token status
          tokenService.getTokenStatus(),

          // 5. Instrument ingestion summary config
          prisma.systemConfig.findUnique({
            where: { key: 'UPSTOX_INSTRUMENT_INGESTION_SUMMARY' },
          }),

          // 6. Latest instrument data source log fallback
          prisma.dataSourceLog.findFirst({
            where: { provider: 'UPSTOX', operation: 'INSTRUMENT_UPDATE' },
            orderBy: { createdAt: 'desc' },
          }),

          // 7. Sample active equities for authentic EOD breadth & movers calculation
          prisma.stock.findMany({
            where: { isActive: true, instrumentType: 'EQUITY' },
            orderBy: { symbol: 'asc' },
            take: 25,
            select: {
              id: true,
              symbol: true,
              companyName: true,
              exchange: { select: { code: true } },
            },
          }),

          // 8. Latest stored 1D candle across active instruments (respecting MARKET_DATA_SERVE_MAX_DATE)
          typeof prisma.historicalPrice?.findFirst === 'function'
            ? prisma.historicalPrice
                .findFirst({
                  where: {
                    interval: '1D',
                    ...(effectiveToDate ? { timestamp: { lte: effectiveToDate } } : {}),
                  },
                  orderBy: { timestamp: 'desc' },
                  select: { timestamp: true, dataSource: true },
                })
                .catch(() => null)
            : Promise.resolve(null),

          // 9. Latest successful / partial SYNC_OHLCV execution log
          typeof prisma.dataSourceLog?.findFirst === 'function'
            ? prisma.dataSourceLog
                .findFirst({
                  where: {
                    operation: 'SYNC_OHLCV',
                    status: { in: ['SUCCESS', 'PARTIAL'] },
                  },
                  orderBy: { createdAt: 'desc' },
                })
                .catch(() => null)
            : Promise.resolve(null),

          // 10. Latest overall SYNC_OHLCV attempt log (captures recent FAILED runs too)
          typeof prisma.dataSourceLog?.findFirst === 'function'
            ? prisma.dataSourceLog
                .findFirst({
                  where: { operation: 'SYNC_OHLCV' },
                  orderBy: { createdAt: 'desc' },
                })
                .catch(() => null)
            : Promise.resolve(null),

          // 11. Historical ingestion summary config
          typeof prisma.systemConfig?.findUnique === 'function'
            ? prisma.systemConfig
                .findUnique({ where: { key: 'UPSTOX_HISTORICAL_INGESTION_SUMMARY' } })
                .catch(() => null)
            : Promise.resolve(null),
        ]);

        // Check active distributed ingestion lock in Redis (SYNCHRONIZING state)
        let isSynchronizing = false;
        if (isRedisReady() && redisClient && typeof redisClient.exists === 'function') {
          try {
            const lockExists = await redisClient.exists(HISTORICAL_INGESTION_LOCK_KEY);
            isSynchronizing = Number(lockExists) > 0;
          } catch {
            isSynchronizing = false;
          }
        }

        // Format exchange counts map: e.g. { NSE: 15, BSE: 4 }
        const exchanges = {};
        for (const ex of exchangesData) {
          exchanges[ex.code] = ex._count.stocks;
        }

        // Format instrument type counts map: e.g. { EQUITY: 17, INDEX: 2 }
        const instrumentTypes = {};
        for (const t of typeCountsData) {
          instrumentTypes[t.instrumentType] = t._count.id;
        }

        // Parse last instrument ingestion summary
        let lastIngestion = null;
        if (ingestionConfig?.value) {
          try {
            lastIngestion = JSON.parse(ingestionConfig.value);
          } catch {
            lastIngestion = null;
          }
        }

        if (!lastIngestion && latestDataSourceLog) {
          lastIngestion = {
            status: latestDataSourceLog.status,
            recordsProcessed: latestDataSourceLog.recordsProcessed,
            errorMessage: latestDataSourceLog.errorMessage,
            executionTimeMs: latestDataSourceLog.executionTimeMs,
            timestamp: latestDataSourceLog.createdAt.toISOString(),
          };
        }

        let historicalSyncSummary = null;
        if (historicalSyncConfig?.value) {
          try {
            historicalSyncSummary = JSON.parse(historicalSyncConfig.value);
          } catch {
            historicalSyncSummary = null;
          }
        }

        const equitiesWithCandles = await attachLatestCandlesToStocks(activeEquitiesSample, prisma);
        const marketSnapshot = buildMarketSnapshotFromStocks(equitiesWithCandles);

        const resolvedLatestCandleTs =
          latestCandleRow?.timestamp || marketSnapshot?.asOfTimestamp || null;
        const lastSyncedAt =
          latestOhlcvSuccessLog?.createdAt || historicalSyncSummary?.timestamp || null;
        const lastSyncStatus =
          latestOhlcvAttemptLog?.status || historicalSyncSummary?.status || null;
        const resolvedDataSource =
          latestCandleRow?.dataSource ||
          latestOhlcvSuccessLog?.provider ||
          (resolvedLatestCandleTs ? 'UPSTOX' : null);

        const dataFreshness = assessMarketDataFreshness({
          latestCandleTimestamp: resolvedLatestCandleTs,
          lastSyncedAt,
          lastSyncStatus,
          dataSource: resolvedDataSource,
          isSynchronizing,
          maxServeDate,
        });

        const authStatus = resolveProviderAuthStatus(tokenStatus);

        return {
          summary: {
            totalActiveInstruments,
            exchanges,
            instrumentTypes,
          },
          provider: {
            name: 'UPSTOX',
            status: tokenStatus.code,
            authStatus,
            configured: tokenStatus.configured,
            active: tokenStatus.active,
            source: tokenStatus.source,
            reason: tokenStatus.reason,
            expiresAt: tokenStatus.expiresAt,
          },
          dataFreshness,
          lastIngestion,
          marketSnapshot,
        };
      }
    );

    return res.json({
      success: true,
      data,
      meta: {
        cached,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/market/indices
 * Retrieve verified market indices (e.g. NIFTY 50, SENSEX, NIFTY BANK) stored in the database.
 * Does not synthesize or fabricate live prices.
 */
export async function getMarketIndices(req, res, next) {
  try {
    const { maxServeDate } = computeEffectivePriceQueryBounds(null, null);
    const cacheKey = cacheService.buildKey(
      'market:indices',
      maxServeDate ? `max=${maxServeDate.toISOString()}` : 'default'
    );

    const { data, cached } = await cacheService.getOrSet(
      cacheKey,
      CACHE_TTL.MARKET_INDICES,
      async () => {
        const indices = await prisma.stock.findMany({
          where: {
            OR: [
              { instrumentType: 'INDEX' },
              { segment: { in: ['NSE_INDEX', 'BSE_INDEX'] } },
            ],
            isActive: true,
          },
          orderBy: { symbol: 'asc' },
          select: {
            id: true,
            symbol: true,
            companyName: true,
            instrumentToken: true,
            exchangeToken: true,
            segment: true,
            instrumentType: true,
            exchange: {
              select: {
                id: true,
                code: true,
                name: true,
              },
            },
            createdAt: true,
            updatedAt: true,
          },
        });

        const enrichedIndices = await attachLatestCandlesToStocks(indices, prisma);

        return {
          totalIndices: enrichedIndices.length,
          indices: enrichedIndices,
        };
      }
    );

    return res.json({
      success: true,
      data,
      meta: {
        cached,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
}
