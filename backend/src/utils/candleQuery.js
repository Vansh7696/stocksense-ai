import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { classifyCandleCompleteness } from './tradingCalendar.js';
import {
  CANONICAL_INTERVALS,
  ALLOWED_PRICE_INTERVALS,
  normalizeCanonicalInterval,
  resolveCanonicalIntervalOrThrow,
} from './intervals.js';

export {
  CANONICAL_INTERVALS,
  ALLOWED_PRICE_INTERVALS,
  normalizeCanonicalInterval,
  resolveCanonicalIntervalOrThrow,
};

/**
 * Resolves effective price query date bounds, applying optional environment date ceiling.
 *
 * @param {Date|null} fromDate User-specified start date
 * @param {Date|null} toDate User-specified end date
 * @param {string|undefined} maxDateEnv Optional environment variable ceiling
 * @returns {{ effectiveFromDate: Date|null, effectiveToDate: Date|null, maxServeDate: Date|null }}
 */
export function computeEffectivePriceQueryBounds(fromDate, toDate, maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE) {
  let maxServeDate = null;
  if (maxDateEnv && typeof maxDateEnv === 'string' && maxDateEnv.trim().length > 0) {
    const parsed = new Date(maxDateEnv.trim());
    if (!Number.isNaN(parsed.getTime())) {
      maxServeDate = parsed;
    }
  }

  let effectiveToDate = toDate;
  if (maxServeDate) {
    if (!effectiveToDate || effectiveToDate > maxServeDate) {
      effectiveToDate = maxServeDate;
    }
  }

  return {
    effectiveFromDate: fromDate,
    effectiveToDate,
    maxServeDate,
  };
}

/**
 * Maps Prisma database connectivity errors into a safe HTTP 503 AppError
 * without leaking internal hostnames, connection strings, or stack traces.
 *
 * @param {Error} err
 * @returns {never}
 */
export function rethrowSafeDatabaseError(err) {
  if (
    err?.code === 'P1001' ||
    err?.code === 'P1002' ||
    err?.name === 'PrismaClientInitializationError' ||
    err?.message?.includes("Can't reach database server")
  ) {
    throw new AppError(
      'Database service temporarily unavailable. Failed to query historical market data.',
      503,
      'DATABASE_UNAVAILABLE'
    );
  }
  throw err;
}

/**
 * Queries the most recent `limit` historical candles in descending timestamp order
 * (respecting `MARKET_DATA_SERVE_MAX_DATE`) and reverses them into ascending
 * chronological order required by technical indicator, feature, pattern, and ML engines.
 *
 * @param {Object} params
 * @param {Object} [params.prismaClient]
 * @param {string} params.stockId
 * @param {string} [params.interval='1D']
 * @param {number} [params.limit=500]
 * @param {string|undefined} [params.maxDateEnv]
 * @returns {Promise<{ candles: Array<Object>, latestTimestamp: string|null, maxServeDate: Date|null }>}
 */
export async function fetchLatestChronologicalCandles({
  prismaClient = prisma,
  stockId,
  interval = '1D',
  limit = 500,
  maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
}) {
  const { effectiveToDate, maxServeDate } = computeEffectivePriceQueryBounds(null, null, maxDateEnv);

  const where = {
    stockId,
    interval,
    ...(effectiveToDate ? { timestamp: { lte: effectiveToDate } } : {}),
  };

  let rawDescCandles;
  try {
    rawDescCandles = await prismaClient.historicalPrice.findMany({
      where,
      orderBy: [
        { timestamp: 'desc' },
        { id: 'desc' },
      ],
      take: limit,
    });
  } catch (dbErr) {
    rethrowSafeDatabaseError(dbErr);
  }

  if (!Array.isArray(rawDescCandles) || rawDescCandles.length === 0) {
    return { candles: [], latestTimestamp: null, maxServeDate };
  }

  // Querying DESC selects the newest window; sort chronologically ascending afterward
  // so mock callers returning pre-sorted ascending arrays are also handled deterministically.
  const candles = [...rawDescCandles].sort((a, b) => {
    const ta = new Date(a.timestamp).getTime();
    const tb = new Date(b.timestamp).getTime();
    return ta - tb;
  });

  const latestRaw = candles[candles.length - 1]?.timestamp;
  const latestTimestamp = latestRaw instanceof Date
    ? latestRaw.toISOString()
    : (latestRaw ? String(latestRaw) : null);

  return {
    candles,
    latestTimestamp,
    maxServeDate,
  };
}

/**
 * Attaches authentic `latestCandle` summary (from persisted 1D OHLCV bars in PostgreSQL,
 * respecting MARKET_DATA_SERVE_MAX_DATE) to each stock or index entity. Never fabricates prices.
 *
 * @param {Array<Object>} stocks
 * @param {Object} [prismaClient]
 * @param {string|undefined} [maxDateEnv]
 * @returns {Promise<Array<Object>>}
 */
export async function attachLatestCandlesToStocks(
  stocks = [],
  prismaClient = prisma,
  maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE
) {
  if (!Array.isArray(stocks) || stocks.length === 0) {
    return stocks;
  }

  const { effectiveToDate } = computeEffectivePriceQueryBounds(null, null, maxDateEnv);
  const now = new Date();

  const enriched = await Promise.all(
    stocks.map(async (stock) => {
      if (!stock?.id || !prismaClient?.historicalPrice?.findMany) {
        return { ...stock, latestCandle: null };
      }

      try {
        const recentDesc = await prismaClient.historicalPrice.findMany({
          where: {
            stockId: stock.id,
            interval: '1D',
            ...(effectiveToDate ? { timestamp: { lte: effectiveToDate } } : {}),
          },
          orderBy: [
            { timestamp: 'desc' },
            { id: 'desc' },
          ],
          take: 2,
          select: {
            timestamp: true,
            open: true,
            close: true,
            volume: true,
          },
        });

        if (!Array.isArray(recentDesc) || recentDesc.length === 0) {
          return { ...stock, latestCandle: null };
        }

        const latest = recentDesc[0];
        const prev = recentDesc.length >= 2 ? recentDesc[1] : null;
        const closePrice = parseFloat(latest.close.toString());
        const refPrice = prev
          ? parseFloat(prev.close.toString())
          : parseFloat(latest.open.toString());

        if (!Number.isFinite(closePrice) || closePrice <= 0) {
          return { ...stock, latestCandle: null };
        }

        const change = Number.isFinite(refPrice) && refPrice > 0 ? closePrice - refPrice : 0;
        const changePct = Number.isFinite(refPrice) && refPrice > 0 ? (change / refPrice) * 100 : 0;
        const tsIso = latest.timestamp instanceof Date
          ? latest.timestamp.toISOString()
          : String(latest.timestamp);

        return {
          ...stock,
          latestCandle: {
            close: Number(closePrice.toFixed(4)),
            previousClose: Number.isFinite(refPrice) ? Number(refPrice.toFixed(4)) : null,
            change: Number(change.toFixed(2)),
            changePct: Number(changePct.toFixed(2)),
            volume: latest.volume !== undefined && latest.volume !== null ? latest.volume.toString() : null,
            timestamp: tsIso,
            dataFreshness: 'HISTORICAL_CLOSE',
            candleCompleteness: classifyCandleCompleteness({
              timestamp: tsIso,
              interval: '1D',
              now,
            }),
          },
        };
      } catch {
        return { ...stock, latestCandle: null };
      }
    })
  );

  return enriched;
}

/**
 * Derives authentic market breadth and top gainers/losers strictly from stocks with stored candles.
 */
export function buildMarketSnapshotFromStocks(enrichedStocks = []) {
  const withPrices = enrichedStocks.filter(
    (s) => s?.latestCandle && Number.isFinite(s.latestCandle.changePct)
  );

  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  let latestTimestamp = null;

  for (const s of withPrices) {
    if (s.latestCandle.change > 0) advances++;
    else if (s.latestCandle.change < 0) declines++;
    else unchanged++;

    if (!latestTimestamp || (s.latestCandle.timestamp && s.latestCandle.timestamp > latestTimestamp)) {
      latestTimestamp = s.latestCandle.timestamp;
    }
  }

  const toMoverItem = (s) => ({
    id: s.id,
    symbol: s.symbol,
    companyName: s.companyName,
    exchange: s.exchange?.code || 'NSE',
    close: s.latestCandle.close,
    change: s.latestCandle.change,
    changePct: s.latestCandle.changePct,
    timestamp: s.latestCandle.timestamp,
    dataFreshness: s.latestCandle.dataFreshness,
  });

  const topGainers = withPrices
    .filter((s) => s.latestCandle.changePct > 0)
    .sort((a, b) => b.latestCandle.changePct - a.latestCandle.changePct)
    .slice(0, 5)
    .map(toMoverItem);

  const topLosers = withPrices
    .filter((s) => s.latestCandle.changePct < 0)
    .sort((a, b) => a.latestCandle.changePct - b.latestCandle.changePct)
    .slice(0, 5)
    .map(toMoverItem);

  return {
    breadth: {
      advances,
      declines,
      unchanged,
      evaluatedCount: withPrices.length,
    },
    topGainers,
    topLosers,
    asOfDate: latestTimestamp ? latestTimestamp.split('T')[0] : null,
    dataFreshness: withPrices.length > 0 ? 'HISTORICAL_CLOSE' : 'UNAVAILABLE',
  };
}
