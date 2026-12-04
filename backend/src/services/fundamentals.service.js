/**
 * StockSense AI — Company Fundamentals & Corporate Actions Service (Phase 2 Milestone 4)
 * Strictly serves persisted verified fundamental statements and exchange corporate actions.
 * Returns explicit UNAVAILABLE status when no verified data exists; never fabricates metrics.
 */

import axios from 'axios';
import prisma from '../config/prisma.js';
import redisClient, { isRedisReady } from '../config/redis.js';
import { AppError } from '../middleware/errorHandler.js';
import { resolveStockIdentifier } from '../controllers/stock.controller.js';
import logger from '../utils/logger.js';

const FUNDAMENTALS_SYNC_COOLDOWN_KEY = 'stocksense:fundamentals:sync_cooldown';
const FUNDAMENTALS_SYNC_COOLDOWN_SECONDS = 600;
const FUNDAMENTALS_STALE_DAYS = Number(process.env.FUNDAMENTALS_STALE_DAYS || 120);

export const ALLOWED_CORPORATE_ACTION_TYPES = new Set([
  'DIVIDEND',
  'BONUS',
  'SPLIT',
  'RIGHTS',
  'AGM',
  'EARNINGS',
  'OTHER',
]);

function toNullableNumber(val) {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function formatFundamental(row) {
  if (!row) return null;
  return {
    id: row.id,
    stockId: row.stockId,
    fiscalPeriod: row.fiscalPeriod,
    peRatio: toNullableNumber(row.peRatio),
    pbRatio: toNullableNumber(row.pbRatio),
    roePct: toNullableNumber(row.roePct),
    debtToEquity: toNullableNumber(row.debtToEquity),
    dividendYieldPct: toNullableNumber(row.dividendYieldPct),
    marketCapCr: toNullableNumber(row.marketCapCr),
    eps: toNullableNumber(row.eps),
    revenueCr: toNullableNumber(row.revenueCr),
    netProfitCr: toNullableNumber(row.netProfitCr),
    source: row.source,
    asOfDate: new Date(row.asOfDate).toISOString(),
    fetchedAt: new Date(row.fetchedAt).toISOString(),
  };
}

export function formatCorporateAction(row) {
  if (!row) return null;
  return {
    id: row.id,
    stockId: row.stockId,
    actionType: row.actionType,
    title: row.title,
    exDate: row.exDate ? new Date(row.exDate).toISOString() : null,
    recordDate: row.recordDate ? new Date(row.recordDate).toISOString() : null,
    details: row.details || {},
    source: row.source,
    externalId: row.externalId,
    fetchedAt: new Date(row.fetchedAt).toISOString(),
  };
}

export async function getStockFundamentals(stockIdentifier, exchange) {
  const stock = await resolveStockIdentifier(stockIdentifier, exchange, {
    include: { exchange: true },
  });

  const rows = await prisma.companyFundamental.findMany({
    where: { stockId: stock.id },
    orderBy: { asOfDate: 'desc' },
    take: 12,
  });

  const formatted = rows.map(formatFundamental);
  const hasData = formatted.length > 0;

  return {
    stock: {
      id: stock.id,
      symbol: stock.symbol,
      companyName: stock.companyName,
      exchange: stock.exchange.code,
    },
    status: hasData ? 'AVAILABLE' : 'UNAVAILABLE',
    hasData,
    latest: hasData ? formatted[0] : null,
    history: formatted,
    message: hasData
      ? null
      : `No verified company fundamental snapshots are persisted for ${stock.symbol}.`,
  };
}

export async function getStockCorporateActions(stockIdentifier, exchange, limit = 25) {
  const stock = await resolveStockIdentifier(stockIdentifier, exchange, {
    include: { exchange: true },
  });

  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const rows = await prisma.corporateAction.findMany({
    where: { stockId: stock.id },
    orderBy: [{ exDate: 'desc' }, { fetchedAt: 'desc' }],
    take: safeLimit,
  });

  const formatted = rows.map(formatCorporateAction);
  const hasData = formatted.length > 0;

  return {
    stock: {
      id: stock.id,
      symbol: stock.symbol,
      companyName: stock.companyName,
      exchange: stock.exchange.code,
    },
    status: hasData ? 'AVAILABLE' : 'UNAVAILABLE',
    hasData,
    actions: formatted,
    message: hasData
      ? null
      : `No persisted exchange corporate actions found for ${stock.symbol}.`,
  };
}

export async function upsertFundamentalSnapshot(stockId, payload) {
  if (!stockId || !payload?.fiscalPeriod || !payload?.source || !payload?.asOfDate) {
    throw new AppError(
      'stockId, fiscalPeriod, source, and asOfDate are required for fundamental ingestion.',
      400,
      'INVALID_FUNDAMENTAL_PAYLOAD'
    );
  }

  const row = await prisma.companyFundamental.upsert({
    where: {
      stockId_fiscalPeriod_source: {
        stockId,
        fiscalPeriod: String(payload.fiscalPeriod).trim(),
        source: String(payload.source).trim(),
      },
    },
    update: {
      peRatio: toNullableNumber(payload.peRatio),
      pbRatio: toNullableNumber(payload.pbRatio),
      roePct: toNullableNumber(payload.roePct),
      debtToEquity: toNullableNumber(payload.debtToEquity),
      dividendYieldPct: toNullableNumber(payload.dividendYieldPct),
      marketCapCr: toNullableNumber(payload.marketCapCr),
      eps: toNullableNumber(payload.eps),
      revenueCr: toNullableNumber(payload.revenueCr),
      netProfitCr: toNullableNumber(payload.netProfitCr),
      asOfDate: new Date(payload.asOfDate),
      fetchedAt: new Date(),
    },
    create: {
      stockId,
      fiscalPeriod: String(payload.fiscalPeriod).trim(),
      peRatio: toNullableNumber(payload.peRatio),
      pbRatio: toNullableNumber(payload.pbRatio),
      roePct: toNullableNumber(payload.roePct),
      debtToEquity: toNullableNumber(payload.debtToEquity),
      dividendYieldPct: toNullableNumber(payload.dividendYieldPct),
      marketCapCr: toNullableNumber(payload.marketCapCr),
      eps: toNullableNumber(payload.eps),
      revenueCr: toNullableNumber(payload.revenueCr),
      netProfitCr: toNullableNumber(payload.netProfitCr),
      source: String(payload.source).trim(),
      asOfDate: new Date(payload.asOfDate),
    },
  });

  return formatFundamental(row);
}

export async function upsertCorporateAction(stockId, payload) {
  const actionType = String(payload?.actionType || '').toUpperCase().trim();
  if (!stockId || !ALLOWED_CORPORATE_ACTION_TYPES.has(actionType) || !payload?.title || !payload?.externalId) {
    throw new AppError(
      'Valid stockId, actionType, title, and externalId are required for corporate action ingestion.',
      400,
      'INVALID_CORPORATE_ACTION_PAYLOAD'
    );
  }

  const row = await prisma.corporateAction.upsert({
    where: {
      stockId_externalId: {
        stockId,
        externalId: String(payload.externalId).trim(),
      },
    },
    update: {
      actionType,
      title: String(payload.title).trim(),
      exDate: payload.exDate ? new Date(payload.exDate) : null,
      recordDate: payload.recordDate ? new Date(payload.recordDate) : null,
      details: payload.details || {},
      source: String(payload.source || 'EXCHANGE_FILING').trim(),
      fetchedAt: new Date(),
    },
    create: {
      stockId,
      actionType,
      title: String(payload.title).trim(),
      exDate: payload.exDate ? new Date(payload.exDate) : null,
      recordDate: payload.recordDate ? new Date(payload.recordDate) : null,
      details: payload.details || {},
      source: String(payload.source || 'EXCHANGE_FILING').trim(),
      externalId: String(payload.externalId).trim(),
    },
  });

  return formatCorporateAction(row);
}

/**
 * Validates provider fundamental payload strictly without inventing defaults or placeholders.
 */
export function validateFundamentalPayload(payload = {}) {
  const errors = [];
  if (!payload?.fiscalPeriod || String(payload.fiscalPeriod).trim().length === 0) {
    errors.push('Missing fiscalPeriod');
  }
  if (!payload?.source || String(payload.source).trim().length === 0) {
    errors.push('Missing source attribution');
  }
  if (!payload?.asOfDate) {
    errors.push('Missing asOfDate');
  } else {
    const parsedDate = new Date(payload.asOfDate);
    if (Number.isNaN(parsedDate.getTime())) {
      errors.push(`Invalid asOfDate: ${payload.asOfDate}`);
    } else if (parsedDate.getTime() > Date.now() + 86400000) {
      errors.push(`Future asOfDate rejected: ${payload.asOfDate}`);
    }
  }

  for (const nonNegField of ['marketCapCr', 'revenueCr', 'dividendYieldPct']) {
    if (payload?.[nonNegField] !== null && payload?.[nonNegField] !== undefined) {
      const n = Number(payload[nonNegField]);
      if (!Number.isFinite(n) || n < 0) {
        errors.push(`Invalid negative or non-finite ${nonNegField}`);
      }
    }
  }

  for (const numericField of ['peRatio', 'pbRatio', 'roePct', 'debtToEquity', 'eps', 'netProfitCr']) {
    if (payload?.[numericField] !== null && payload?.[numericField] !== undefined) {
      const n = Number(payload[numericField]);
      if (!Number.isFinite(n)) {
        errors.push(`Invalid non-finite ${numericField}`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Synchronizes fundamental snapshots from configurable public/internal JSON feed (`FUNDAMENTALS_FEED_URL`).
 * Returns honest UNCONFIGURED when unset; preserves historical periods and records DataSourceLog audit trail.
 */
export async function syncConfiguredFundamentals({
  feedUrl = null,
  httpClient = axios,
  force = false,
  prismaClient = prisma,
  correlationId,
} = {}) {
  const startTime = Date.now();
  const targetUrl = feedUrl || (process.env.FUNDAMENTALS_FEED_URL ? String(process.env.FUNDAMENTALS_FEED_URL).trim() : '');

  if (!targetUrl) {
    return {
      configured: false,
      status: 'UNCONFIGURED',
      attempted: 0,
      upsertedCount: 0,
      rejectedCount: 0,
      message: 'No FUNDAMENTALS_FEED_URL configured; serving persisted snapshots only.',
    };
  }

  if (!force && isRedisReady()) {
    const onCooldown = await redisClient.get(FUNDAMENTALS_SYNC_COOLDOWN_KEY).catch(() => null);
    if (onCooldown) {
      return {
        configured: true,
        status: 'RATE_LIMITED',
        attempted: 0,
        upsertedCount: 0,
        rejectedCount: 0,
        message: 'Fundamentals feed sync is inside cooldown window.',
      };
    }
  }

  let rawItems = [];
  let fetchError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const resp = await httpClient.get(targetUrl, {
        timeout: 8000,
        headers: {
          'User-Agent': 'StockSenseAI/1.0 FundamentalsReader',
          ...(correlationId ? { 'X-Correlation-ID': correlationId } : {}),
        },
      });
      const body = resp?.data;
      rawItems = Array.isArray(body) ? body : (Array.isArray(body?.records) ? body.records : []);
      fetchError = null;
      break;
    } catch (err) {
      fetchError = err;
    }
  }

  if (fetchError) {
    await prismaClient.dataSourceLog.create({
      data: {
        provider: 'FUNDAMENTALS_FEED',
        operation: 'SYNC_FUNDAMENTALS',
        status: 'FAILED',
        recordsProcessed: 0,
        errorMessage: fetchError.message,
        executionTimeMs: Date.now() - startTime,
      },
    }).catch(() => {});

    return {
      configured: true,
      status: 'FAILED',
      attempted: 0,
      upsertedCount: 0,
      rejectedCount: 0,
      error: fetchError.message,
    };
  }

  let upsertedCount = 0;
  let rejectedCount = 0;
  const errors = [];

  for (const item of rawItems) {
    const validation = validateFundamentalPayload(item);
    if (!validation.valid) {
      rejectedCount++;
      errors.push({ symbol: item?.symbol || 'UNKNOWN', errors: validation.errors });
      continue;
    }

    try {
      let stockId = item.stockId;
      if (!stockId && item.symbol) {
        const stock = await prismaClient.stock.findFirst({
          where: {
            symbol: String(item.symbol).trim().toUpperCase(),
            ...(item.exchange ? { exchange: { code: String(item.exchange).trim().toUpperCase() } } : {}),
            isActive: true,
          },
          select: { id: true },
        });
        stockId = stock?.id || null;
      }

      if (!stockId) {
        rejectedCount++;
        errors.push({ symbol: item?.symbol || 'UNKNOWN', errors: ['Stock not found in active master'] });
        continue;
      }

      await upsertFundamentalSnapshot(stockId, item);
      upsertedCount++;
    } catch (err) {
      rejectedCount++;
      errors.push({ symbol: item?.symbol || 'UNKNOWN', errors: [err.message] });
    }
  }

  const finalStatus =
    rawItems.length === 0
      ? 'SUCCESS'
      : (rejectedCount === 0 ? 'SUCCESS' : (upsertedCount > 0 ? 'PARTIAL' : 'FAILED'));

  await prismaClient.dataSourceLog.create({
    data: {
      provider: 'FUNDAMENTALS_FEED',
      operation: 'SYNC_FUNDAMENTALS',
      status: finalStatus,
      recordsProcessed: upsertedCount,
      errorMessage: errors.length > 0 ? JSON.stringify({ rejectedCount, sampleErrors: errors.slice(0, 10) }) : null,
      executionTimeMs: Date.now() - startTime,
    },
  }).catch((logErr) => {
    logger.warn('[Fundamentals] Failed writing DataSourceLog:', { error: logErr.message });
  });

  if (isRedisReady()) {
    await redisClient.setex(FUNDAMENTALS_SYNC_COOLDOWN_KEY, FUNDAMENTALS_SYNC_COOLDOWN_SECONDS, '1').catch(() => {});
  }

  return {
    configured: true,
    status: finalStatus,
    attempted: rawItems.length,
    upsertedCount,
    rejectedCount,
    errors: errors.slice(0, 10),
  };
}

/**
 * Returns fundamentals data freshness, source attribution, and last sync attempt metadata.
 */
export async function getFundamentalsFreshnessSummary(prismaClient = prisma, referenceNow = new Date()) {
  const configured = Boolean(process.env.FUNDAMENTALS_FEED_URL && String(process.env.FUNDAMENTALS_FEED_URL).trim().length > 0);
  const [totalRecords, latestRecord, distinctStocks, latestSyncLog] = await Promise.all([
    prismaClient.companyFundamental.count(),
    prismaClient.companyFundamental.findFirst({
      orderBy: [{ fetchedAt: 'desc' }, { asOfDate: 'desc' }],
      select: { asOfDate: true, fetchedAt: true, source: true },
    }),
    prismaClient.companyFundamental.groupBy({
      by: ['stockId'],
    }),
    prismaClient.dataSourceLog.findFirst({
      where: { operation: 'SYNC_FUNDAMENTALS' },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  let status;
  let ageHours = null;
  if (totalRecords === 0) {
    status = configured ? 'UNAVAILABLE' : 'UNCONFIGURED';
  } else {
    const refMs = new Date(latestRecord.fetchedAt || latestRecord.asOfDate).getTime();
    ageHours = Number(((referenceNow.getTime() - refMs) / 3600000).toFixed(2));
    status = ageHours > FUNDAMENTALS_STALE_DAYS * 24 ? 'STALE' : 'CURRENT';
  }

  return {
    configured,
    status,
    totalRecords,
    coveredStocks: Array.isArray(distinctStocks) ? distinctStocks.length : 0,
    latestAsOfDate: latestRecord?.asOfDate ? new Date(latestRecord.asOfDate).toISOString() : null,
    latestFetchedAt: latestRecord?.fetchedAt ? new Date(latestRecord.fetchedAt).toISOString() : null,
    latestSource: latestRecord?.source || null,
    ageHours,
    lastSyncStatus: latestSyncLog?.status || null,
    lastSyncAt: latestSyncLog?.createdAt ? new Date(latestSyncLog.createdAt).toISOString() : null,
    lastSyncError: latestSyncLog?.status === 'FAILED' || latestSyncLog?.status === 'PARTIAL' ? latestSyncLog.errorMessage : null,
  };
}

export default {
  formatFundamental,
  formatCorporateAction,
  getStockFundamentals,
  getStockCorporateActions,
  upsertFundamentalSnapshot,
  upsertCorporateAction,
  validateFundamentalPayload,
  syncConfiguredFundamentals,
  getFundamentalsFreshnessSummary,
};
