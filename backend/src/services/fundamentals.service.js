/**
 * StockSense AI — Company Fundamentals & Corporate Actions Service (Phase 2 Milestone 4)
 * Strictly serves persisted verified fundamental statements and exchange corporate actions.
 * Returns explicit UNAVAILABLE status when no verified data exists; never fabricates metrics.
 */

import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { resolveStockIdentifier } from '../controllers/stock.controller.js';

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

export default {
  formatFundamental,
  formatCorporateAction,
  getStockFundamentals,
  getStockCorporateActions,
  upsertFundamentalSnapshot,
  upsertCorporateAction,
};
