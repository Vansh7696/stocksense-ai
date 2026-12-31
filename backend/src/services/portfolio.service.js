import { Prisma } from '@prisma/client';
import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { resolveStockIdentifier } from '../controllers/stock.controller.js';
import {
  attachLatestCandlesToStocks,
  computeEffectivePriceQueryBounds,
} from '../utils/candleQuery.js';
import {
  getExpectedTradingDays,
  getLatestExpectedCompletedTradingDay,
  toKolkataDateString,
} from '../utils/tradingCalendar.js';
import {
  computePct,
  computeWeightedAverageAddition,
  formatScaled,
  mulIntScaled,
  parseScaled,
  scaledToNumber,
} from '../utils/decimalMath.js';

export const MAX_ACTIVE_PORTFOLIOS_PER_USER = 20;
export const PORTFOLIO_TYPES = Object.freeze({
  MANUAL: 'MANUAL',
  PAPER_TRADING: 'PAPER_TRADING',
});
export const PORTFOLIO_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  ARCHIVED: 'ARCHIVED',
});

export const DEFAULT_PRICE_STALE_TRADING_DAYS = Math.max(
  1,
  parseInt(process.env.PORTFOLIO_PRICE_STALE_TRADING_DAYS || '5', 10) || 5
);

function normalizePortfolioName(name) {
  if (!name || typeof name !== 'string') {
    throw new AppError('Portfolio name is required.', 400, 'INVALID_PORTFOLIO_NAME');
  }
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 120) {
    throw new AppError(
      'Portfolio name must be between 1 and 120 characters.',
      400,
      'INVALID_PORTFOLIO_NAME'
    );
  }
  return trimmed;
}

function normalizeOptionalDescription(description) {
  if (description === undefined || description === null) return null;
  const trimmed = String(description).trim();
  if (trimmed.length > 500) {
    throw new AppError(
      'Portfolio description must not exceed 500 characters.',
      400,
      'INVALID_PORTFOLIO_DESCRIPTION'
    );
  }
  return trimmed.length > 0 ? trimmed : null;
}

export const INITIAL_PAPER_TRADING_CASH_INR = '1000000.0000';

function normalizeAndValidatePortfolioType(portfolioType = PORTFOLIO_TYPES.MANUAL) {
  const normalized = String(portfolioType || PORTFOLIO_TYPES.MANUAL).trim().toUpperCase();
  if (
    normalized !== PORTFOLIO_TYPES.MANUAL &&
    normalized !== PORTFOLIO_TYPES.PAPER_TRADING
  ) {
    throw new AppError(
      `Invalid portfolioType "${portfolioType}". Allowed types: MANUAL, PAPER_TRADING.`,
      400,
      'INVALID_PORTFOLIO_TYPE'
    );
  }
  return normalized;
}

function assertPositiveIntQuantity(quantity) {
  const num = typeof quantity === 'string' && quantity.trim() !== '' ? Number(quantity) : quantity;
  if (!Number.isInteger(num) || num <= 0 || num > 100000000) {
    throw new AppError(
      'Holding quantity must be a positive integer between 1 and 100,000,000.',
      400,
      'INVALID_QUANTITY'
    );
  }
  return num;
}

function assertPositivePriceScaled(price) {
  let scaled;
  try {
    scaled = parseScaled(price);
  } catch {
    throw new AppError(
      'Average purchase price must be a valid positive decimal number.',
      400,
      'INVALID_PRICE'
    );
  }
  if (scaled <= 0n || scaled > parseScaled('10000000.0000')) {
    throw new AppError(
      'Average purchase price must be greater than 0 and at most 10,000,000 INR.',
      400,
      'INVALID_PRICE'
    );
  }
  return scaled;
}

/**
 * Classifies latest candle freshness against the expected completed Indian trading day
 * (respecting optional MARKET_DATA_SERVE_MAX_DATE quarantine ceiling).
 */
export function classifyPriceAvailability(latestCandle, {
  now = new Date(),
  maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
  staleTradingDays = DEFAULT_PRICE_STALE_TRADING_DAYS,
} = {}) {
  if (!latestCandle || !latestCandle.timestamp || !(Number(latestCandle.close) > 0)) {
    return {
      priceStatus: 'UNAVAILABLE',
      priceAsOf: null,
      tradingDaysStale: null,
      latestCloseScaled: null,
    };
  }

  const { maxServeDate } = computeEffectivePriceQueryBounds(null, null, maxDateEnv);
  const candleDayIst = toKolkataDateString(latestCandle.timestamp);
  const expectedDayIst = getLatestExpectedCompletedTradingDay(now, { maxDate: maxServeDate });

  let tradingDaysStale = 0;
  if (candleDayIst < expectedDayIst) {
    const missedDays = getExpectedTradingDays(candleDayIst, expectedDayIst)
      .filter((day) => day > candleDayIst);
    tradingDaysStale = missedDays.length;
  }

  return {
    priceStatus: tradingDaysStale > staleTradingDays ? 'STALE' : 'FRESH',
    priceAsOf: latestCandle.timestamp,
    tradingDaysStale,
    latestCloseScaled: parseScaled(latestCandle.close),
  };
}

function formatHoldingSummary(holding, stockWithCandle, portfolioTotalValuedScaled, valuationOpts) {
  const avgPriceScaled = parseScaled(holding.averageBuyPrice);
  const investedScaled = parseScaled(holding.investedAmount);
  const realizedScaled = parseScaled(holding.realizedPnl);
  const latestCandle = stockWithCandle?.latestCandle || null;
  const priceMeta = classifyPriceAvailability(latestCandle, valuationOpts);

  let currentValueScaled = null;
  let unrealizedPnlScaled = null;
  let unrealizedPnlPct = null;
  let weightPct = null;

  if (priceMeta.latestCloseScaled !== null) {
    currentValueScaled = mulIntScaled(priceMeta.latestCloseScaled, holding.quantity);
    unrealizedPnlScaled = currentValueScaled - investedScaled;
    unrealizedPnlPct = computePct(unrealizedPnlScaled, investedScaled);
    if (portfolioTotalValuedScaled > 0n) {
      weightPct = computePct(currentValueScaled, portfolioTotalValuedScaled);
    }
  }

  return {
    id: holding.id,
    portfolioId: holding.portfolioId,
    stockId: holding.stockId,
    symbol: stockWithCandle?.symbol || holding.stock?.symbol || null,
    companyName: stockWithCandle?.companyName || holding.stock?.companyName || null,
    exchange: stockWithCandle?.exchange?.code || holding.stock?.exchange?.code || null,
    sector: stockWithCandle?.sector || holding.stock?.sector || null,
    quantity: holding.quantity,
    averageBuyPrice: scaledToNumber(avgPriceScaled),
    investedAmount: scaledToNumber(investedScaled),
    realizedPnl: scaledToNumber(realizedScaled),
    latestPrice: priceMeta.latestCloseScaled !== null ? scaledToNumber(priceMeta.latestCloseScaled) : null,
    priceAsOf: priceMeta.priceAsOf,
    priceStatus: priceMeta.priceStatus,
    tradingDaysStale: priceMeta.tradingDaysStale,
    currentValue: currentValueScaled !== null ? scaledToNumber(currentValueScaled) : null,
    unrealizedPnl: unrealizedPnlScaled !== null ? scaledToNumber(unrealizedPnlScaled) : null,
    unrealizedPnlPct,
    weightPct,
    createdAt: holding.createdAt,
    updatedAt: holding.updatedAt,
  };
}

async function buildEnrichedPortfolioResponse(portfolioRows, {
  prismaClient = prisma,
  maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
  staleTradingDays = DEFAULT_PRICE_STALE_TRADING_DAYS,
  now = new Date(),
} = {}) {
  const uniqueStocks = new Map();
  for (const p of portfolioRows) {
    for (const h of p.holdings || []) {
      if (h.stock && !uniqueStocks.has(h.stock.id)) {
        uniqueStocks.set(h.stock.id, h.stock);
      }
    }
  }

  const enrichedStockList = await attachLatestCandlesToStocks(
    Array.from(uniqueStocks.values()),
    prismaClient,
    maxDateEnv
  );
  const stockMap = new Map(enrichedStockList.map((s) => [s.id, s]));
  const valuationOpts = { now, maxDateEnv, staleTradingDays };

  return portfolioRows.map((p) => {
    const activeHoldings = (p.holdings || []).filter((h) => h.quantity > 0);
    let totalInvestedScaled = 0n;
    let totalValuedMarketScaled = 0n;
    let totalValuedInvestedScaled = 0n;
    let valuedHoldingsCount = 0;
    let staleHoldingsCount = 0;
    const unpricedSymbols = [];

    for (const h of activeHoldings) {
      const investedScaled = parseScaled(h.investedAmount);
      totalInvestedScaled += investedScaled;
      const stk = stockMap.get(h.stockId) || h.stock;
      const priceMeta = classifyPriceAvailability(stk?.latestCandle || null, valuationOpts);
      if (priceMeta.latestCloseScaled !== null) {
        totalValuedMarketScaled += mulIntScaled(priceMeta.latestCloseScaled, h.quantity);
        totalValuedInvestedScaled += investedScaled;
        valuedHoldingsCount += 1;
        if (priceMeta.priceStatus === 'STALE') {
          staleHoldingsCount += 1;
        }
      } else {
        unpricedSymbols.push(stk?.symbol || h.stockId);
      }
    }

    let valuationCompleteness = 'EMPTY';
    if (activeHoldings.length > 0) {
      if (valuedHoldingsCount === activeHoldings.length) {
        valuationCompleteness = staleHoldingsCount > 0 ? 'STALE' : 'COMPLETE';
      } else if (valuedHoldingsCount > 0) {
        valuationCompleteness = 'PARTIAL';
      } else {
        valuationCompleteness = 'UNAVAILABLE';
      }
    }

    const cashScaled = parseScaled(p.cashBalance);
    const realizedScaled = parseScaled(p.realizedPnl);
    const hasValuedData = activeHoldings.length === 0 || valuedHoldingsCount > 0;
    const currentValueScaled = hasValuedData ? totalValuedMarketScaled + cashScaled : null;
    const unrealizedPnlScaled = valuedHoldingsCount > 0
      ? totalValuedMarketScaled - totalValuedInvestedScaled
      : null;

    const holdings = activeHoldings.map((h) =>
      formatHoldingSummary(h, stockMap.get(h.stockId) || h.stock, totalValuedMarketScaled, valuationOpts)
    );

    return {
      id: p.id,
      userId: p.userId,
      name: p.name,
      description: p.description,
      portfolioType: p.portfolioType,
      status: p.status,
      currency: p.currency,
      isDefault: p.isDefault,
      initialCashBalance: scaledToNumber(parseScaled(p.initialCashBalance)),
      cashBalance: scaledToNumber(cashScaled),
      realizedPnl: scaledToNumber(realizedScaled),
      archivedAt: p.archivedAt,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      summary: {
        holdingsCount: activeHoldings.length,
        valuedHoldingsCount,
        unpricedHoldingsCount: unpricedSymbols.length,
        staleHoldingsCount,
        unpricedSymbols,
        valuationCompleteness,
        totalInvested: scaledToNumber(totalInvestedScaled),
        holdingsMarketValue: valuedHoldingsCount > 0
          ? scaledToNumber(totalValuedMarketScaled)
          : (activeHoldings.length === 0 ? 0 : null),
        currentValue: currentValueScaled !== null ? scaledToNumber(currentValueScaled) : null,
        unrealizedPnl: unrealizedPnlScaled !== null ? scaledToNumber(unrealizedPnlScaled) : null,
        unrealizedPnlPct: unrealizedPnlScaled !== null
          ? computePct(unrealizedPnlScaled, totalValuedInvestedScaled)
          : null,
      },
      holdings,
    };
  });
}

export async function lockUserRow(tx, userId) {
  const rows = await tx.$queryRaw`
    SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE
  `;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new AppError('Authenticated user record not found.', 401, 'UNAUTHORIZED');
  }
}

export async function lockOwnedPortfolio(tx, userId, portfolioId, { requireActive = true } = {}) {
  const rows = await tx.$queryRaw`
    SELECT id, "userId", name, description, "portfolioType", status, currency,
           "initialCashBalance", "cashBalance", "realizedPnl", "isDefault", "archivedAt"
    FROM "portfolios"
    WHERE id = ${portfolioId} AND "userId" = ${userId}
    FOR UPDATE
  `;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new AppError(`Portfolio "${portfolioId}" not found.`, 404, 'PORTFOLIO_NOT_FOUND');
  }
  const portfolio = rows[0];
  if (requireActive && portfolio.status !== PORTFOLIO_STATUSES.ACTIVE) {
    throw new AppError(
      'Archived portfolios are read-only. Restore the portfolio before making changes.',
      409,
      'PORTFOLIO_ARCHIVED'
    );
  }
  return portfolio;
}

const PORTFOLIO_WITH_HOLDINGS_INCLUDE = {
  holdings: {
    orderBy: [{ createdAt: 'asc' }],
    include: {
      stock: {
        include: {
          exchange: { select: { code: true, name: true } },
        },
      },
    },
  },
};

function mapUniqueConstraintError(err) {
  if (err?.code !== 'P2002') throw err;
  const metaTarget = String(err?.meta?.target || err?.message || '').toLowerCase();
  if (metaTarget.includes('active_name') || metaTarget.includes('name')) {
    throw new AppError(
      'An active portfolio with this name already exists.',
      409,
      'PORTFOLIO_NAME_CONFLICT'
    );
  }
  if (metaTarget.includes('default')) {
    throw new AppError(
      'Concurrent default portfolio conflict. Please retry.',
      409,
      'DEFAULT_PORTFOLIO_CONFLICT'
    );
  }
  throw new AppError('Duplicate portfolio constraint violation.', 409, 'DUPLICATE_PORTFOLIO');
}

/**
 * Lists portfolios owned strictly by `userId`.
 */
export async function listPortfolios(userId, { includeArchived = false, prismaClient = prisma, valuationOpts = {} } = {}) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const rows = await prismaClient.portfolio.findMany({
    where: {
      userId,
      ...(includeArchived ? {} : { status: PORTFOLIO_STATUSES.ACTIVE }),
    },
    orderBy: [{ status: 'asc' }, { isDefault: 'desc' }, { createdAt: 'asc' }],
    include: PORTFOLIO_WITH_HOLDINGS_INCLUDE,
  });

  return buildEnrichedPortfolioResponse(rows, { prismaClient, ...valuationOpts });
}

/**
 * Retrieves one owned portfolio with per-holding market availability metadata.
 */
export async function getPortfolioById(userId, portfolioId, { prismaClient = prisma, valuationOpts = {} } = {}) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const row = await prismaClient.portfolio.findFirst({
    where: { id: portfolioId, userId },
    include: PORTFOLIO_WITH_HOLDINGS_INCLUDE,
  });
  if (!row) {
    throw new AppError(`Portfolio "${portfolioId}" not found.`, 404, 'PORTFOLIO_NOT_FOUND');
  }

  const [enriched] = await buildEnrichedPortfolioResponse([row], { prismaClient, ...valuationOpts });
  return enriched;
}

/**
 * Creates a MANUAL (0 cash) or PAPER_TRADING (₹10,00,000 initial cash + ledger entry) portfolio
 * inside a user-locked transaction enforcing active limits & uniqueness.
 */
export async function createPortfolio(
  userId,
  { name, description = null, portfolioType = PORTFOLIO_TYPES.MANUAL, isDefault = false } = {},
  { prismaClient = prisma, maxActivePortfolios = MAX_ACTIVE_PORTFOLIOS_PER_USER } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const cleanName = normalizePortfolioName(name);
  const cleanDescription = normalizeOptionalDescription(description);
  const cleanType = normalizeAndValidatePortfolioType(portfolioType);
  const wantDefault = Boolean(isDefault);
  const isPaper = cleanType === PORTFOLIO_TYPES.PAPER_TRADING;
  const startingCash = isPaper ? INITIAL_PAPER_TRADING_CASH_INR : '0.0000';

  let created;
  try {
    created = await prismaClient.$transaction(async (tx) => {
      await lockUserRow(tx, userId);

      const activeCount = await tx.portfolio.count({
        where: { userId, status: PORTFOLIO_STATUSES.ACTIVE },
      });
      if (activeCount >= maxActivePortfolios) {
        throw new AppError(
          `Maximum active portfolio limit (${maxActivePortfolios}) reached. Archive an unused portfolio before creating another.`,
          422,
          'PORTFOLIO_LIMIT_REACHED'
        );
      }

      const nameDup = await tx.$queryRaw`
        SELECT id FROM "portfolios"
        WHERE "userId" = ${userId} AND status = 'ACTIVE' AND LOWER(name) = LOWER(${cleanName})
        LIMIT 1
      `;
      if (Array.isArray(nameDup) && nameDup.length > 0) {
        throw new AppError(
          `An active portfolio named "${cleanName}" already exists.`,
          409,
          'PORTFOLIO_NAME_CONFLICT'
        );
      }

      if (wantDefault) {
        await tx.portfolio.updateMany({
          where: { userId, isDefault: true, status: PORTFOLIO_STATUSES.ACTIVE },
          data: { isDefault: false },
        });
      }

      const portfolioRow = await tx.portfolio.create({
        data: {
          userId,
          name: cleanName,
          description: cleanDescription,
          portfolioType: cleanType,
          status: PORTFOLIO_STATUSES.ACTIVE,
          currency: 'INR',
          initialCashBalance: startingCash,
          cashBalance: startingCash,
          realizedPnl: '0.0000',
          isDefault: wantDefault,
          archivedAt: null,
        },
        include: PORTFOLIO_WITH_HOLDINGS_INCLUDE,
      });

      if (isPaper) {
        await tx.virtualCashLedger.create({
          data: {
            portfolioId: portfolioRow.id,
            userId,
            orderId: null,
            entryType: 'INITIAL_DEPOSIT',
            amount: startingCash,
            balanceAfter: startingCash,
            description: `Initial simulated paper-trading deposit for "${cleanName}" (₹10,00,000.00 INR).`,
          },
        });
      }

      return portfolioRow;
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    mapUniqueConstraintError(err);
  }

  const [enriched] = await buildEnrichedPortfolioResponse([created], { prismaClient });
  return enriched;
}

/**
 * Updates metadata or default flag on an ACTIVE owned portfolio.
 */
export async function updatePortfolio(
  userId,
  portfolioId,
  { name, description, isDefault } = {},
  { prismaClient = prisma } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const updates = {};
  if (name !== undefined) updates.name = normalizePortfolioName(name);
  if (description !== undefined) updates.description = normalizeOptionalDescription(description);
  if (isDefault !== undefined) updates.isDefault = Boolean(isDefault);

  if (Object.keys(updates).length === 0) {
    throw new AppError('No valid portfolio fields provided to update.', 400, 'EMPTY_UPDATE_PAYLOAD');
  }

  let updated;
  try {
    updated = await prismaClient.$transaction(async (tx) => {
      if (updates.isDefault === true) {
        await lockUserRow(tx, userId);
      }
      const existing = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: true });

      if (updates.name && updates.name.toLowerCase() !== existing.name.toLowerCase()) {
        const dup = await tx.$queryRaw`
          SELECT id FROM "portfolios"
          WHERE "userId" = ${userId} AND status = 'ACTIVE' AND LOWER(name) = LOWER(${updates.name}) AND id <> ${portfolioId}
          LIMIT 1
        `;
        if (Array.isArray(dup) && dup.length > 0) {
          throw new AppError(
            `An active portfolio named "${updates.name}" already exists.`,
            409,
            'PORTFOLIO_NAME_CONFLICT'
          );
        }
      }

      if (updates.isDefault === true) {
        await tx.portfolio.updateMany({
          where: { userId, isDefault: true, status: PORTFOLIO_STATUSES.ACTIVE, id: { not: portfolioId } },
          data: { isDefault: false },
        });
      }

      return tx.portfolio.update({
        where: { id: portfolioId },
        data: updates,
        include: PORTFOLIO_WITH_HOLDINGS_INCLUDE,
      });
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    mapUniqueConstraintError(err);
  }

  const [enriched] = await buildEnrichedPortfolioResponse([updated], { prismaClient });
  return enriched;
}

/**
 * Soft-archives an owned portfolio while preserving all holdings and financial audit history.
 */
export async function archivePortfolio(userId, portfolioId, { prismaClient = prisma } = {}) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const archived = await prismaClient.$transaction(async (tx) => {
    const existing = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: false });
    if (existing.status === PORTFOLIO_STATUSES.ARCHIVED) {
      throw new AppError('Portfolio is already archived.', 409, 'PORTFOLIO_ALREADY_ARCHIVED');
    }

    return tx.portfolio.update({
      where: { id: portfolioId },
      data: {
        status: PORTFOLIO_STATUSES.ARCHIVED,
        archivedAt: new Date(),
        isDefault: false,
      },
      include: PORTFOLIO_WITH_HOLDINGS_INCLUDE,
    });
  });

  const [enriched] = await buildEnrichedPortfolioResponse([archived], { prismaClient });
  return enriched;
}

/**
 * Restores a previously archived portfolio back to ACTIVE state if within limits and name-unique.
 */
export async function restorePortfolio(
  userId,
  portfolioId,
  { name } = {},
  { prismaClient = prisma, maxActivePortfolios = MAX_ACTIVE_PORTFOLIOS_PER_USER } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');
  const overrideName = name !== undefined ? normalizePortfolioName(name) : null;

  let restored;
  try {
    restored = await prismaClient.$transaction(async (tx) => {
      await lockUserRow(tx, userId);
      const existing = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: false });
      if (existing.status !== PORTFOLIO_STATUSES.ARCHIVED) {
        throw new AppError('Only archived portfolios can be restored.', 409, 'PORTFOLIO_NOT_ARCHIVED');
      }

      const activeCount = await tx.portfolio.count({
        where: { userId, status: PORTFOLIO_STATUSES.ACTIVE },
      });
      if (activeCount >= maxActivePortfolios) {
        throw new AppError(
          `Maximum active portfolio limit (${maxActivePortfolios}) reached. Cannot restore until another portfolio is archived.`,
          422,
          'PORTFOLIO_LIMIT_REACHED'
        );
      }

      const targetName = overrideName || existing.name;
      const dup = await tx.$queryRaw`
        SELECT id FROM "portfolios"
        WHERE "userId" = ${userId} AND status = 'ACTIVE' AND LOWER(name) = LOWER(${targetName})
        LIMIT 1
      `;
      if (Array.isArray(dup) && dup.length > 0) {
        throw new AppError(
          `Cannot restore: active portfolio "${targetName}" already exists. Provide a new name to restore.`,
          409,
          'PORTFOLIO_NAME_CONFLICT'
        );
      }

      return tx.portfolio.update({
        where: { id: portfolioId },
        data: {
          name: targetName,
          status: PORTFOLIO_STATUSES.ACTIVE,
          archivedAt: null,
        },
        include: PORTFOLIO_WITH_HOLDINGS_INCLUDE,
      });
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    mapUniqueConstraintError(err);
  }

  const [enriched] = await buildEnrichedPortfolioResponse([restored], { prismaClient });
  return enriched;
}

/**
 * Adds or weighted-average-merges a stock holding into an ACTIVE MANUAL portfolio.
 * Never alters virtual cash balances.
 */
export async function addOrMergeManualHolding(
  userId,
  portfolioId,
  { stockIdentifier, symbol, exchange = null, quantity, averageBuyPrice } = {},
  { prismaClient = prisma } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const rawTarget = (stockIdentifier || symbol || '').trim();
  if (!rawTarget) {
    throw new AppError('Stock identifier or symbol is required.', 400, 'MISSING_STOCK_IDENTIFIER');
  }

  const qty = assertPositiveIntQuantity(quantity);
  const unitPriceScaled = assertPositivePriceScaled(averageBuyPrice);
  const stock = await resolveStockIdentifier(rawTarget, exchange);

  await prismaClient.$transaction(async (tx) => {
    const portfolio = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: true });
    if (portfolio.portfolioType !== PORTFOLIO_TYPES.MANUAL) {
      throw new AppError(
        'Direct holding edits are permitted only on MANUAL portfolios.',
        422,
        'INVALID_PORTFOLIO_TYPE_FOR_MANUAL_HOLDING'
      );
    }

    const existingRows = await tx.$queryRaw`
      SELECT id, quantity, "averageBuyPrice", "investedAmount"
      FROM "portfolio_holdings"
      WHERE "portfolioId" = ${portfolioId} AND "stockId" = ${stock.id}
      FOR UPDATE
    `;

    if (Array.isArray(existingRows) && existingRows.length > 0) {
      const current = existingRows[0];
      const merged = computeWeightedAverageAddition({
        oldQty: Number(current.quantity),
        oldInvestedScaled: parseScaled(current.investedAmount),
        addQty: qty,
        addUnitPriceScaled: unitPriceScaled,
      });
      await tx.portfolioHolding.update({
        where: { id: current.id },
        data: {
          quantity: merged.newQty,
          averageBuyPrice: formatScaled(merged.newAvgPriceScaled),
          investedAmount: formatScaled(merged.newInvestedScaled),
        },
      });
    } else {
      const investedScaled = mulIntScaled(unitPriceScaled, qty);
      await tx.portfolioHolding.create({
        data: {
          portfolioId,
          stockId: stock.id,
          quantity: qty,
          averageBuyPrice: formatScaled(unitPriceScaled),
          investedAmount: formatScaled(investedScaled),
          realizedPnl: '0.0000',
        },
      });
    }
  });

  return getPortfolioById(userId, portfolioId, { prismaClient });
}

/**
 * Updates quantity and/or averageBuyPrice of a manual holding in an ACTIVE MANUAL portfolio.
 */
export async function updateManualHolding(
  userId,
  portfolioId,
  holdingId,
  { quantity, averageBuyPrice } = {},
  { prismaClient = prisma } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');
  if (quantity === undefined && averageBuyPrice === undefined) {
    throw new AppError('Provide quantity or averageBuyPrice to update.', 400, 'EMPTY_UPDATE_PAYLOAD');
  }

  await prismaClient.$transaction(async (tx) => {
    const portfolio = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: true });
    if (portfolio.portfolioType !== PORTFOLIO_TYPES.MANUAL) {
      throw new AppError(
        'Direct holding edits are permitted only on MANUAL portfolios.',
        422,
        'INVALID_PORTFOLIO_TYPE_FOR_MANUAL_HOLDING'
      );
    }

    const rows = await tx.$queryRaw`
      SELECT id, quantity, "averageBuyPrice"
      FROM "portfolio_holdings"
      WHERE id = ${holdingId} AND "portfolioId" = ${portfolioId}
      FOR UPDATE
    `;
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new AppError(`Holding "${holdingId}" not found in portfolio.`, 404, 'HOLDING_NOT_FOUND');
    }

    const current = rows[0];
    const nextQty = quantity !== undefined ? assertPositiveIntQuantity(quantity) : Number(current.quantity);
    const nextPriceScaled = averageBuyPrice !== undefined
      ? assertPositivePriceScaled(averageBuyPrice)
      : parseScaled(current.averageBuyPrice);
    const nextInvestedScaled = mulIntScaled(nextPriceScaled, nextQty);

    await tx.portfolioHolding.update({
      where: { id: holdingId },
      data: {
        quantity: nextQty,
        averageBuyPrice: formatScaled(nextPriceScaled),
        investedAmount: formatScaled(nextInvestedScaled),
      },
    });
  });

  return getPortfolioById(userId, portfolioId, { prismaClient });
}

/**
 * Removes a manual holding from an ACTIVE MANUAL portfolio.
 */
export async function removeManualHolding(
  userId,
  portfolioId,
  holdingId,
  { prismaClient = prisma } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  await prismaClient.$transaction(async (tx) => {
    const portfolio = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: true });
    if (portfolio.portfolioType !== PORTFOLIO_TYPES.MANUAL) {
      throw new AppError(
        'Direct holding removals are permitted only on MANUAL portfolios.',
        422,
        'INVALID_PORTFOLIO_TYPE_FOR_MANUAL_HOLDING'
      );
    }

    const existing = await tx.portfolioHolding.findFirst({
      where: { id: holdingId, portfolioId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppError(`Holding "${holdingId}" not found in portfolio.`, 404, 'HOLDING_NOT_FOUND');
    }

    await tx.portfolioHolding.delete({ where: { id: holdingId } });
  });

  return getPortfolioById(userId, portfolioId, { prismaClient });
}
