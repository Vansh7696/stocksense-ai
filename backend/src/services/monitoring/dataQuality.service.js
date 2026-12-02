/**
 * StockSense AI — Phase 3 Milestone 1: Persisted Data-Quality Auditor
 *
 * Inspects persisted OHLCV series, corporate actions, fundamentals, and news articles for:
 * - Duplicate candles, invalid OHLC relationships, negative/invalid volume
 * - Unexpected single-session price jumps (cross-checked against CorporateAction ex-dates)
 * - Out-of-order timestamps & missing expected NSE/BSE trading sessions (weekends/holidays excluded)
 * - Stale market data relative to expected completed trading session (Asia/Kolkata)
 * - Invalid symbol/interval mappings & inconsistent financial records
 */

import defaultPrisma from '../../config/prisma.js';
import {
  ALLOWED_PRICE_INTERVALS,
  computeEffectivePriceQueryBounds,
} from '../../utils/candleQuery.js';
import {
  toKolkataDateString,
  isTradingDay,
  getExpectedTradingDays,
  analyzeCandleGaps,
  getLatestExpectedCompletedTradingDay,
} from '../../utils/tradingCalendar.js';
import { isMissingSchemaError } from './prismaSchemaGuard.js';
import logger from '../../utils/logger.js';

const EQUITY_PRICE_SPIKE_PCT = 20.0; // Daily NSE/BSE circuit-level move threshold unless corporate-action explained

const INTRADAY_STALE_LAG_MINUTES = {
  '1m': 15,
  '5m': 30,
  '15m': 45,
  '30m': 90,
  '1h': 120,
};

/**
 * Interval-aware market-data staleness evaluator honoring NSE trading calendar and IST session hours.
 */
export function evaluateIntervalStaleness({
  interval = '1D',
  latestTimestamp,
  latestCandleDate,
  expectedLatestTradingDay,
  referenceNow = new Date(),
  maxServeDate = null,
} = {}) {
  if (!latestCandleDate || !expectedLatestTradingDay) {
    return { isStale: true, thresholdDescription: 'No persisted bars' };
  }

  if (interval === '1D') {
    return {
      isStale: latestCandleDate < expectedLatestTradingDay,
      thresholdDescription: `Expected >= ${expectedLatestTradingDay} (1D session)`,
    };
  }

  const latestMs = new Date(`${latestCandleDate}T00:00:00+05:30`).getTime();
  const expectedMs = new Date(`${expectedLatestTradingDay}T00:00:00+05:30`).getTime();

  if (interval === '1W') {
    const lagDays = Math.round((expectedMs - latestMs) / 86400000);
    return {
      isStale: lagDays > 7,
      thresholdDescription: 'Max 7 calendar days behind latest completed trading week (1W)',
    };
  }

  if (interval === '1M') {
    const lagDays = Math.round((expectedMs - latestMs) / 86400000);
    return {
      isStale: lagDays > 35,
      thresholdDescription: 'Max 35 calendar days behind latest completed trading month (1M)',
    };
  }

  const lagMinutes = INTRADAY_STALE_LAG_MINUTES[interval] || 60;
  if (latestCandleDate < expectedLatestTradingDay) {
    return {
      isStale: true,
      thresholdDescription: `Expected intraday bars on >= ${expectedLatestTradingDay} (max ${lagMinutes}m live lag)`,
    };
  }

  const effectiveNow = maxServeDate && referenceNow > maxServeDate ? maxServeDate : referenceNow;
  const nowIstDate = toKolkataDateString(effectiveNow);
  const istParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(effectiveNow);
  const hour = Number(istParts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(istParts.find((p) => p.type === 'minute')?.value || 0);
  const istMinutes = hour * 60 + minute;

  if (isTradingDay(nowIstDate) && istMinutes >= 9 * 60 + 20 && istMinutes <= 15 * 60 + 30) {
    const latestBarMs = new Date(latestTimestamp).getTime();
    const ageMinutes = (effectiveNow.getTime() - latestBarMs) / 60000;
    return {
      isStale: ageMinutes > lagMinutes,
      thresholdDescription: `Intraday ${interval} max ${lagMinutes}m lag during IST session`,
    };
  }

  return {
    isStale: false,
    thresholdDescription: `Intraday ${interval} up to date for ${expectedLatestTradingDay}`,
  };
}

/**
 * Pure auditor evaluating persisted OHLCV candles + corporate action context for a single stock.
 */
export function auditStockOhlcvQuality({
  stock,
  interval = '1D',
  candles = [],
  corporateActions = [],
  referenceNow = new Date(),
  maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
} = {}) {
  const anomalies = [];
  const intervalValid = ALLOWED_PRICE_INTERVALS.has(interval);
  if (!intervalValid) {
    anomalies.push({
      type: 'INVALID_INTERVAL',
      severity: 'CRITICAL',
      message: `Interval "${interval}" is outside ALLOWED_PRICE_INTERVALS.`,
    });
  }

  if (!stock?.instrumentToken) {
    anomalies.push({
      type: 'UNRESOLVED_INSTRUMENT_TOKEN',
      severity: 'WARNING',
      message: `Active stock ${stock?.symbol || 'UNKNOWN'} lacks a verified broker instrumentToken.`,
    });
  }

  const { maxServeDate } = computeEffectivePriceQueryBounds(null, null, maxDateEnv);
  const expectedLatestTradingDay = getLatestExpectedCompletedTradingDay(referenceNow, {
    cutoffMinutes: 16 * 60,
    maxDate: maxServeDate,
  });

  if (!Array.isArray(candles) || candles.length === 0) {
    anomalies.push({
      type: 'NO_CANDLES',
      severity: 'CRITICAL',
      message: `No persisted ${interval} candles found for ${stock?.symbol || 'UNKNOWN'}.`,
    });
    return {
      stockId: stock?.id || null,
      symbol: stock?.symbol || 'UNKNOWN',
      exchange: stock?.exchange?.code || stock?.exchange || 'NSE',
      interval,
      overallStatus: 'CRITICAL',
      barsChecked: 0,
      missingSessionsCount: 0,
      duplicateCandlesCount: 0,
      invalidOhlcCount: 0,
      negativeVolumeCount: 0,
      priceSpikeCount: 0,
      outOfOrderCount: 0,
      latestCandleDate: null,
      expectedTradingDay: expectedLatestTradingDay,
      isStale: true,
      anomalies,
    };
  }

  let duplicateCandlesCount = 0;
  let invalidOhlcCount = 0;
  let negativeVolumeCount = 0;
  let priceSpikeCount = 0;
  let outOfOrderCount = 0;

  const seenTimestamps = new Set();
  const actionDates = corporateActions
    .filter((a) => a?.exDate && ['SPLIT', 'BONUS', 'DIVIDEND', 'RIGHTS'].includes(String(a.actionType).toUpperCase()))
    .map((a) => ({
      actionType: a.actionType,
      title: a.title,
      ms: new Date(a.exDate).getTime(),
      dateStr: toKolkataDateString(a.exDate),
    }));

  let prevTs = null;
  let prevClose = null;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const tsMs = new Date(c.timestamp).getTime();
    const dateIst = Number.isNaN(tsMs) ? 'INVALID' : toKolkataDateString(c.timestamp);

    if (Number.isNaN(tsMs)) {
      invalidOhlcCount++;
      anomalies.push({ type: 'INVALID_TIMESTAMP', severity: 'CRITICAL', index: i });
      continue;
    }

    if (prevTs !== null && tsMs < prevTs) {
      outOfOrderCount++;
      anomalies.push({
        type: 'OUT_OF_ORDER_TIMESTAMP',
        severity: 'CRITICAL',
        date: dateIst,
      });
    }

    if (seenTimestamps.has(tsMs)) {
      duplicateCandlesCount++;
      anomalies.push({
        type: 'DUPLICATE_CANDLE',
        severity: 'CRITICAL',
        date: dateIst,
      });
    } else {
      seenTimestamps.add(tsMs);
    }

    const open = Number(c.open);
    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);
    const vol = Number(c.volume);

    const validNums = Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close);
    const validRel = validNums && open > 0 && high > 0 && low > 0 && close > 0 && high >= low && high >= open && high >= close && low <= open && low <= close;

    if (!validRel) {
      invalidOhlcCount++;
      anomalies.push({
        type: 'INVALID_OHLC_RELATIONSHIP',
        severity: 'CRITICAL',
        date: dateIst,
        ohlc: { open, high, low, close },
      });
    }

    if (!Number.isFinite(vol) || vol < 0) {
      negativeVolumeCount++;
      anomalies.push({
        type: 'NEGATIVE_OR_INVALID_VOLUME',
        severity: 'CRITICAL',
        date: dateIst,
        volume: String(c.volume),
      });
    }

    if (interval === '1D' && prevClose && prevClose > 0 && Number.isFinite(close)) {
      const movePct = Math.abs(((close - prevClose) / prevClose) * 100);
      if (movePct >= EQUITY_PRICE_SPIKE_PCT) {
        // Check whether a corporate action occurred within +/- 3 calendar days of ex-date
        const nearbyAction = actionDates.find((a) => Math.abs(tsMs - a.ms) <= 3 * 86400000);
        if (nearbyAction) {
          anomalies.push({
            type: 'CORPORATE_ACTION_PRICE_ADJUSTMENT',
            severity: 'INFO',
            date: dateIst,
            movePct: Number(movePct.toFixed(2)),
            explainedBy: `${nearbyAction.actionType}: ${nearbyAction.title} (${nearbyAction.dateStr})`,
          });
        } else {
          priceSpikeCount++;
          anomalies.push({
            type: 'UNEXPECTED_PRICE_SPIKE',
            severity: 'WARNING',
            date: dateIst,
            movePct: Number(movePct.toFixed(2)),
            previousClose: prevClose,
            close,
          });
        }
      }
    }

    prevTs = tsMs;
    if (Number.isFinite(close) && close > 0) {
      prevClose = close;
    }
  }

  const orderedAsc = [...candles].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  const latestCandle = orderedAsc[orderedAsc.length - 1];
  const firstDateIst = toKolkataDateString(orderedAsc[0].timestamp);
  const latestCandleDate = toKolkataDateString(latestCandle.timestamp);

  let missingSessionsCount = 0;
  if (interval === '1D') {
    const boundedTo = expectedLatestTradingDay >= firstDateIst ? expectedLatestTradingDay : latestCandleDate;
    const expectedTradingDays = getExpectedTradingDays(firstDateIst, boundedTo);
    const gapReport = analyzeCandleGaps(
      expectedTradingDays,
      orderedAsc.map((c) => c.timestamp)
    );
    missingSessionsCount = gapReport.missingTradingDaysCount;
    if (gapReport.unexpectedGaps.length > 0) {
      anomalies.push({
        type: 'MISSING_TRADING_SESSIONS',
        severity: missingSessionsCount >= 3 ? 'WARNING' : 'INFO',
        missingCount: missingSessionsCount,
        unexpectedGaps: gapReport.unexpectedGaps.slice(0, 10),
      });
    }
  }

  const { isStale, thresholdDescription } = evaluateIntervalStaleness({
    interval,
    latestTimestamp: latestCandle.timestamp,
    latestCandleDate,
    expectedLatestTradingDay,
    referenceNow,
    maxServeDate,
  });
  if (isStale) {
    anomalies.push({
      type: 'STALE_MARKET_DATA',
      severity: 'WARNING',
      interval,
      latestCandleDate,
      expectedTradingDay: expectedLatestTradingDay,
      thresholdDescription,
    });
  }

  const hasCritical =
    duplicateCandlesCount > 0 ||
    invalidOhlcCount > 0 ||
    negativeVolumeCount > 0 ||
    outOfOrderCount > 0 ||
    !intervalValid;

  const hasWarning = isStale || priceSpikeCount > 0 || missingSessionsCount >= 3 || !stock?.instrumentToken;
  const overallStatus = hasCritical ? 'CRITICAL' : (hasWarning ? 'WARNING' : 'HEALTHY');

  return {
    stockId: stock?.id || null,
    symbol: stock?.symbol || 'UNKNOWN',
    exchange: stock?.exchange?.code || stock?.exchange || 'NSE',
    interval,
    overallStatus,
    barsChecked: candles.length,
    missingSessionsCount,
    duplicateCandlesCount,
    invalidOhlcCount,
    negativeVolumeCount,
    priceSpikeCount,
    outOfOrderCount,
    latestCandleDate,
    expectedTradingDay: expectedLatestTradingDay,
    isStale,
    anomalies: anomalies.slice(0, 50),
  };
}

/**
 * Audits cross-table financial consistency in company_fundamentals & news_articles.
 */
export async function auditFinancialRecordsConsistency(prismaClient = defaultPrisma) {
  const issues = [];
  let fundamentalsChecked = 0;
  let newsChecked = 0;

  try {
    if (prismaClient?.companyFundamental?.findMany) {
      const fundamentals = await prismaClient.companyFundamental.findMany({
        take: 500,
        orderBy: { fetchedAt: 'desc' },
        select: {
          id: true,
          stockId: true,
          fiscalPeriod: true,
          marketCapCr: true,
          revenueCr: true,
          dividendYieldPct: true,
          debtToEquity: true,
          asOfDate: true,
          source: true,
        },
      });
      fundamentalsChecked = fundamentals.length;
      const nowMs = Date.now();

      for (const f of fundamentals) {
        if (f.asOfDate && new Date(f.asOfDate).getTime() > nowMs + 86400000) {
          issues.push({
            domain: 'FUNDAMENTALS',
            type: 'FUTURE_AS_OF_DATE',
            severity: 'WARNING',
            recordId: f.id,
            fiscalPeriod: f.fiscalPeriod,
          });
        }
        if ((f.marketCapCr !== null && Number(f.marketCapCr) < 0) ||
            (f.revenueCr !== null && Number(f.revenueCr) < 0) ||
            (f.dividendYieldPct !== null && Number(f.dividendYieldPct) < 0)) {
          issues.push({
            domain: 'FUNDAMENTALS',
            type: 'NEGATIVE_FINANCIAL_MAGNITUDE',
            severity: 'CRITICAL',
            recordId: f.id,
            fiscalPeriod: f.fiscalPeriod,
          });
        }
      }
    }

    if (prismaClient?.newsArticle?.findMany) {
      const articles = await prismaClient.newsArticle.findMany({
        take: 500,
        orderBy: { fetchedAt: 'desc' },
        select: {
          id: true,
          url: true,
          externalHash: true,
          stockId: true,
          symbol: true,
          publishedAt: true,
          sentimentPolarity: true,
        },
      });
      newsChecked = articles.length;
      for (const a of articles) {
        if (!a.url || (!a.url.startsWith('http://') && !a.url.startsWith('https://'))) {
          issues.push({ domain: 'NEWS', type: 'INVALID_URL', severity: 'WARNING', recordId: a.id });
        }
        if (a.sentimentPolarity !== null && (Number(a.sentimentPolarity) < -1 || Number(a.sentimentPolarity) > 1)) {
          issues.push({ domain: 'NEWS', type: 'OUT_OF_RANGE_SENTIMENT', severity: 'CRITICAL', recordId: a.id });
        }
      }
    }
  } catch (err) {
    logger.warn('[DataQuality] Cross-table consistency audit warning:', { error: err.message });
  }

  return {
    fundamentalsChecked,
    newsChecked,
    issuesCount: issues.length,
    issues: issues.slice(0, 50),
  };
}

/**
 * Executes a persisted OHLCV + cross-table data quality audit across canonical / active equities.
 */
export async function runDataQualityAudit({
  symbols = null,
  exchange = 'NSE',
  interval = '1D',
  persist = true,
  prismaClient = defaultPrisma,
  now = new Date(),
} = {}) {
  const startTime = Date.now();
  const stockWhere = {
    isActive: true,
    instrumentType: 'EQUITY',
    exchange: { code: String(exchange).toUpperCase() },
  };
  if (Array.isArray(symbols) && symbols.length > 0) {
    stockWhere.symbol = { in: symbols.map((s) => String(s).trim().toUpperCase()) };
  }

  const targetStocks = await prismaClient.stock.findMany({
    where: stockWhere,
    orderBy: { symbol: 'asc' },
    take: 25,
    include: { exchange: { select: { code: true } } },
  });

  const { effectiveToDate } = computeEffectivePriceQueryBounds(null, null, process.env.MARKET_DATA_SERVE_MAX_DATE);
  const reports = [];

  for (const stock of targetStocks) {
    const [candles, corporateActions] = await Promise.all([
      prismaClient.historicalPrice.findMany({
        where: {
          stockId: stock.id,
          interval,
          ...(effectiveToDate ? { timestamp: { lte: effectiveToDate } } : {}),
        },
        orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
      }),
      typeof prismaClient.corporateAction?.findMany === 'function'
        ? prismaClient.corporateAction.findMany({
            where: { stockId: stock.id },
            orderBy: { exDate: 'desc' },
            take: 25,
          }).catch(() => [])
        : Promise.resolve([]),
    ]);

    const result = auditStockOhlcvQuality({
      stock,
      interval,
      candles,
      corporateActions,
      referenceNow: now,
    });
    reports.push(result);
  }

  const consistency = await auditFinancialRecordsConsistency(prismaClient);

  let persisted = false;
  let pendingMigration = false;
  if (persist && reports.length > 0 && prismaClient?.dataQualityReport?.createMany) {
    try {
      await prismaClient.dataQualityReport.createMany({
        data: reports.map((r) => ({
          stockId: r.stockId,
          symbol: r.symbol,
          exchange: r.exchange,
          interval: r.interval,
          overallStatus: r.overallStatus,
          barsChecked: r.barsChecked,
          missingSessionsCount: r.missingSessionsCount,
          duplicateCandlesCount: r.duplicateCandlesCount,
          invalidOhlcCount: r.invalidOhlcCount,
          negativeVolumeCount: r.negativeVolumeCount,
          priceSpikeCount: r.priceSpikeCount,
          outOfOrderCount: r.outOfOrderCount,
          latestCandleDate: r.latestCandleDate,
          isStale: r.isStale,
          anomalies: r.anomalies,
          checkedAt: now,
        })),
      });
      persisted = true;
    } catch (err) {
      if (isMissingSchemaError(err)) {
        pendingMigration = true;
        logger.warn('[DataQuality] data_quality_reports table unavailable pending migration; returning live audit report.');
      } else {
        throw err;
      }
    }
  }

  const criticalCount = reports.filter((r) => r.overallStatus === 'CRITICAL').length;
  const warningCount = reports.filter((r) => r.overallStatus === 'WARNING').length;
  const healthyCount = reports.filter((r) => r.overallStatus === 'HEALTHY').length;

  return {
    overallStatus: criticalCount > 0 ? 'CRITICAL' : (warningCount > 0 ? 'WARNING' : 'HEALTHY'),
    stocksAudited: reports.length,
    healthyCount,
    warningCount,
    criticalCount,
    consistency,
    reports,
    persisted,
    pendingMigration,
    durationMs: Date.now() - startTime,
    checkedAt: now.toISOString(),
  };
}

/**
 * Returns latest persisted DataQualityReport snapshots or executes an on-demand read-only audit fallback.
 */
export async function getLatestDataQualityStatus({
  symbol = null,
  interval = '1D',
  prismaClient = defaultPrisma,
} = {}) {
  let latestRows = [];
  let pendingMigration = false;

  if (prismaClient?.dataQualityReport?.findMany) {
    try {
      latestRows = await prismaClient.dataQualityReport.findMany({
        where: {
          ...(symbol ? { symbol: String(symbol).trim().toUpperCase() } : {}),
          interval,
        },
        orderBy: { checkedAt: 'desc' },
        take: 25,
      });
    } catch (err) {
      if (isMissingSchemaError(err)) {
        pendingMigration = true;
      } else {
        throw err;
      }
    }
  }

  if (latestRows.length === 0) {
    const liveAudit = await runDataQualityAudit({
      symbols: symbol ? [symbol] : null,
      interval,
      persist: false,
      prismaClient,
    });
    return {
      source: 'LIVE_AUDIT',
      ...liveAudit,
      pendingMigration: pendingMigration || Boolean(liveAudit.pendingMigration),
    };
  }

  // Deduplicate to latest report per (symbol, exchange, interval)
  const latestByStock = new Map();
  for (const row of latestRows) {
    const key = `${row.symbol}:${row.exchange}:${row.interval}`;
    if (!latestByStock.has(key)) {
      latestByStock.set(key, row);
    }
  }
  const deduped = Array.from(latestByStock.values());
  const criticalCount = deduped.filter((r) => r.overallStatus === 'CRITICAL').length;
  const warningCount = deduped.filter((r) => r.overallStatus === 'WARNING').length;

  return {
    source: 'PERSISTED',
    pendingMigration,
    overallStatus: criticalCount > 0 ? 'CRITICAL' : (warningCount > 0 ? 'WARNING' : 'HEALTHY'),
    stocksAudited: deduped.length,
    healthyCount: deduped.filter((r) => r.overallStatus === 'HEALTHY').length,
    warningCount,
    criticalCount,
    reports: deduped,
    checkedAt: deduped[0]?.checkedAt ? new Date(deduped[0].checkedAt).toISOString() : new Date().toISOString(),
  };
}

export default {
  evaluateIntervalStaleness,
  auditStockOhlcvQuality,
  auditFinancialRecordsConsistency,
  runDataQualityAudit,
  getLatestDataQualityStatus,
};
