import crypto from 'node:crypto';
import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { resolveStockIdentifier } from '../controllers/stock.controller.js';
import { fetchLatestChronologicalCandles } from '../utils/candleQuery.js';
import {
  classifyPriceAvailability,
  DEFAULT_PRICE_STALE_TRADING_DAYS,
  getPortfolioById,
  lockOwnedPortfolio,
  PORTFOLIO_TYPES,
} from './portfolio.service.js';
import {
  computeWeightedAverageAddition,
  divByIntScaled,
  formatScaled,
  mulIntScaled,
  parseScaled,
  scaledToNumber,
  sumScaled,
} from '../utils/decimalMath.js';

export const PAPER_ORDER_DISCLOSURE =
  'Simulated end-of-day (1D) close execution only — no live broker orders, slippage, or real-money settlement.';

export const PAPER_TRADE_MAX_PRICE_STALE_DAYS = Math.max(
  1,
  parseInt(
    process.env.PAPER_TRADE_MAX_PRICE_AGE_DAYS || String(DEFAULT_PRICE_STALE_TRADING_DAYS),
    10
  ) || DEFAULT_PRICE_STALE_TRADING_DAYS
);

export const MAX_ORDER_SHARE_QTY = 1000000;
export const MAX_CASH_ADJUSTMENT_INR = '100000000.0000';

function assertWholeShareQuantity(quantity) {
  const num = typeof quantity === 'string' && quantity.trim() !== '' ? Number(quantity) : quantity;
  if (!Number.isInteger(num) || num <= 0 || num > MAX_ORDER_SHARE_QTY) {
    throw new AppError(
      `Order quantity must be a positive whole-share integer between 1 and ${MAX_ORDER_SHARE_QTY.toLocaleString('en-IN')}. Fractional shares are not permitted.`,
      400,
      'INVALID_ORDER_QUANTITY'
    );
  }
  return num;
}

function normalizeOrderSide(side) {
  const upper = String(side || '').trim().toUpperCase();
  if (upper !== 'BUY' && upper !== 'SELL') {
    throw new AppError('Order side must be BUY or SELL.', 400, 'INVALID_ORDER_SIDE');
  }
  return upper;
}

function normalizeOrderType(orderType = 'MARKET') {
  const upper = String(orderType || 'MARKET').trim().toUpperCase();
  if (upper !== 'MARKET') {
    throw new AppError(
      `Unsupported orderType "${orderType}". Simulated execution supports MARKET orders only.`,
      400,
      'INVALID_ORDER_TYPE'
    );
  }
  return upper;
}

function computeOrderRequestHash({ portfolioId, stockId, side, orderType, quantity }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ portfolioId, stockId, side, orderType, quantity }))
    .digest('hex');
}

function formatPaperOrder(order) {
  if (!order) return null;
  return {
    id: order.id,
    portfolioId: order.portfolioId,
    userId: order.userId,
    stockId: order.stockId,
    symbol: order.stock?.symbol || null,
    companyName: order.stock?.companyName || null,
    exchange: order.stock?.exchange?.code || null,
    side: order.side,
    orderType: order.orderType,
    quantity: order.quantity,
    executedPrice: order.executedPrice !== null && order.executedPrice !== undefined
      ? scaledToNumber(parseScaled(order.executedPrice))
      : null,
    totalValue: order.totalValue !== null && order.totalValue !== undefined
      ? scaledToNumber(parseScaled(order.totalValue))
      : null,
    realizedPnl: order.realizedPnl !== null && order.realizedPnl !== undefined
      ? scaledToNumber(parseScaled(order.realizedPnl))
      : null,
    priceTimestamp: order.priceTimestamp,
    priceSource: order.priceSource,
    priceBasis: order.priceBasis,
    status: order.status,
    rejectionReason: order.rejectionReason,
    idempotencyKey: order.idempotencyKey,
    notes: order.notes,
    executedAt: order.executedAt,
    disclosure: PAPER_ORDER_DISCLOSURE,
  };
}

function formatLedgerEntry(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    portfolioId: entry.portfolioId,
    userId: entry.userId,
    orderId: entry.orderId,
    entryType: entry.entryType,
    amount: scaledToNumber(parseScaled(entry.amount)),
    balanceAfter: scaledToNumber(parseScaled(entry.balanceAfter)),
    description: entry.description,
    createdAt: entry.createdAt,
  };
}

/**
 * Resolves latest persisted permitted 1D close price for paper execution.
 * Returns rejection metadata instead of fabricating a price when missing or stale.
 */
async function resolvePermittedExecutionCandle(tx, stockId, {
  now = new Date(),
  maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
  maxStaleTradingDays = PAPER_TRADE_MAX_PRICE_STALE_DAYS,
} = {}) {
  const { candles } = await fetchLatestChronologicalCandles({
    prismaClient: tx,
    stockId,
    interval: '1D',
    limit: 1,
    maxDateEnv,
  });

  if (!Array.isArray(candles) || candles.length === 0) {
    return {
      ok: false,
      code: 'MARKET_PRICE_UNAVAILABLE',
      reason: 'No persisted 1D closing price is available for this stock. Simulated execution refused.',
    };
  }

  const latest = candles[candles.length - 1];
  const closeVal = Number(latest.close);
  if (!Number.isFinite(closeVal) || closeVal <= 0) {
    return {
      ok: false,
      code: 'MARKET_PRICE_UNAVAILABLE',
      reason: 'Latest persisted 1D closing price is invalid. Simulated execution refused.',
    };
  }

  const availability = classifyPriceAvailability(
    {
      timestamp: latest.timestamp instanceof Date ? latest.timestamp.toISOString() : String(latest.timestamp),
      close: closeVal,
    },
    {
      now,
      maxDateEnv,
      staleTradingDays: maxStaleTradingDays,
    }
  );

  if (availability.priceStatus === 'STALE') {
    return {
      ok: false,
      code: 'MARKET_PRICE_STALE',
      reason: `Latest market close (${availability.priceAsOf}) is ${availability.tradingDaysStale} trading days old (limit: ${maxStaleTradingDays} trading days).`,
    };
  }

  return {
    ok: true,
    priceScaled: availability.latestCloseScaled,
    priceTimestamp: latest.timestamp instanceof Date ? latest.timestamp : new Date(latest.timestamp),
    priceSource: latest.dataSource || 'HISTORICAL_CLOSE_1D',
  };
}

/**
 * Executes a simulated BUY or SELL order atomically inside a locked PostgreSQL transaction.
 * Persists REJECTED audit rows cleanly (with null execution price/totals) when business rules fail.
 */
export async function executePaperOrder(
  userId,
  {
    portfolioId,
    stockIdentifier,
    symbol,
    exchange = null,
    side,
    orderType = 'MARKET',
    quantity,
    idempotencyKey = null,
    notes = null,
  } = {},
  {
    prismaClient = prisma,
    now = new Date(),
    maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
    maxStaleTradingDays = PAPER_TRADE_MAX_PRICE_STALE_DAYS,
    beforeCommitHook = null,
  } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');
  if (!portfolioId || typeof portfolioId !== 'string') {
    throw new AppError('portfolioId is required.', 400, 'MISSING_PORTFOLIO_ID');
  }

  const rawStockRef = (stockIdentifier || symbol || '').trim();
  if (!rawStockRef) {
    throw new AppError('symbol or stockIdentifier is required.', 400, 'MISSING_STOCK_IDENTIFIER');
  }

  const cleanSide = normalizeOrderSide(side);
  const cleanOrderType = normalizeOrderType(orderType);
  const qty = assertWholeShareQuantity(quantity);
  const cleanIdemKey = idempotencyKey ? String(idempotencyKey).trim().slice(0, 80) : null;
  const cleanNotes = notes ? String(notes).trim().slice(0, 280) : null;

  const stock = await resolveStockIdentifier(rawStockRef, exchange);
  const requestHash = computeOrderRequestHash({
    portfolioId,
    stockId: stock.id,
    side: cleanSide,
    orderType: cleanOrderType,
    quantity: qty,
  });

  const txOutcome = await prismaClient.$transaction(async (tx) => {
    const portfolio = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: true });
    if (portfolio.portfolioType !== PORTFOLIO_TYPES.PAPER_TRADING) {
      throw new AppError(
        'Paper trading orders can only be executed in PAPER_TRADING portfolios.',
        422,
        'INVALID_PORTFOLIO_TYPE_FOR_PAPER_TRADING'
      );
    }

    if (cleanIdemKey) {
      const existingOrder = await tx.paperOrder.findUnique({
        where: {
          portfolioId_idempotencyKey: {
            portfolioId,
            idempotencyKey: cleanIdemKey,
          },
        },
        include: {
          stock: { include: { exchange: { select: { code: true } } } },
        },
      });

      if (existingOrder) {
        if (existingOrder.requestHash && existingOrder.requestHash !== requestHash) {
          throw new AppError(
            'idempotencyKey was already used with different order parameters.',
            409,
            'IDEMPOTENCY_KEY_CONFLICT'
          );
        }
        if (existingOrder.status === 'REJECTED') {
          return {
            status: 'REJECTED',
            errorCode: 'PAPER_ORDER_REJECTED',
            reason: existingOrder.rejectionReason || 'Order was previously rejected.',
            order: existingOrder,
            idempotentReplay: true,
          };
        }
        return {
          status: 'EXECUTED',
          idempotentReplay: true,
          order: existingOrder,
        };
      }
    }

    const persistRejected = async (errorCode, rejectionReason) => {
      const rejectedOrder = await tx.paperOrder.create({
        data: {
          portfolioId,
          userId,
          stockId: stock.id,
          side: cleanSide,
          orderType: cleanOrderType,
          quantity: qty,
          executedPrice: null,
          totalValue: null,
          realizedPnl: null,
          priceTimestamp: null,
          priceSource: null,
          priceBasis: 'HISTORICAL_CLOSE_1D',
          status: 'REJECTED',
          rejectionReason: rejectionReason.slice(0, 256),
          idempotencyKey: cleanIdemKey,
          requestHash,
          notes: cleanNotes,
        },
        include: {
          stock: { include: { exchange: { select: { code: true } } } },
        },
      });
      return { status: 'REJECTED', errorCode, reason: rejectionReason, order: rejectedOrder };
    };

    const priceRes = await resolvePermittedExecutionCandle(tx, stock.id, {
      now,
      maxDateEnv,
      maxStaleTradingDays,
    });
    if (!priceRes.ok) {
      return persistRejected(priceRes.code, priceRes.reason);
    }

    const execPriceScaled = priceRes.priceScaled;
    const totalValueScaled = mulIntScaled(execPriceScaled, qty);
    const totalValueStr = formatScaled(totalValueScaled);
    const execPriceStr = formatScaled(execPriceScaled);
    const cashScaled = parseScaled(portfolio.cashBalance);

    const holdingRows = await tx.$queryRaw`
      SELECT id, quantity, "averageBuyPrice", "investedAmount", "realizedPnl"
      FROM "portfolio_holdings"
      WHERE "portfolioId" = ${portfolioId} AND "stockId" = ${stock.id}
      FOR UPDATE
    `;
    const holding = Array.isArray(holdingRows) && holdingRows.length > 0 ? holdingRows[0] : null;

    if (cleanSide === 'BUY') {
      if (cashScaled < totalValueScaled) {
        return persistRejected(
          'INSUFFICIENT_CASH',
          `Insufficient virtual cash: required ₹${formatScaled(totalValueScaled, 2)}, available ₹${formatScaled(cashScaled, 2)}.`
        );
      }

      const newCashScaled = cashScaled - totalValueScaled;
      const newCashStr = formatScaled(newCashScaled);

      const order = await tx.paperOrder.create({
        data: {
          portfolioId,
          userId,
          stockId: stock.id,
          side: 'BUY',
          orderType: cleanOrderType,
          quantity: qty,
          executedPrice: execPriceStr,
          totalValue: totalValueStr,
          realizedPnl: null,
          priceTimestamp: priceRes.priceTimestamp,
          priceSource: priceRes.priceSource,
          priceBasis: 'HISTORICAL_CLOSE_1D',
          status: 'EXECUTED',
          rejectionReason: null,
          idempotencyKey: cleanIdemKey,
          requestHash,
          notes: cleanNotes,
        },
        include: {
          stock: { include: { exchange: { select: { code: true } } } },
        },
      });

      if (holding) {
        const merged = computeWeightedAverageAddition({
          oldQty: Number(holding.quantity),
          oldInvestedScaled: parseScaled(holding.investedAmount),
          addQty: qty,
          addUnitPriceScaled: execPriceScaled,
        });
        await tx.portfolioHolding.update({
          where: { id: holding.id },
          data: {
            quantity: merged.newQty,
            averageBuyPrice: formatScaled(merged.newAvgPriceScaled),
            investedAmount: formatScaled(merged.newInvestedScaled),
          },
        });
      } else {
        await tx.portfolioHolding.create({
          data: {
            portfolioId,
            stockId: stock.id,
            quantity: qty,
            averageBuyPrice: execPriceStr,
            investedAmount: totalValueStr,
            realizedPnl: '0.0000',
          },
        });
      }

      if (typeof beforeCommitHook === 'function') {
        await beforeCommitHook(tx, { order, stage: 'BEFORE_LEDGER_AND_CASH_UPDATE' });
      }

      await tx.portfolio.update({
        where: { id: portfolioId },
        data: { cashBalance: newCashStr },
      });

      await tx.virtualCashLedger.create({
        data: {
          portfolioId,
          userId,
          orderId: order.id,
          entryType: 'BUY_DEBIT',
          amount: formatScaled(-totalValueScaled),
          balanceAfter: newCashStr,
          description: `Simulated BUY ${qty} ${stock.symbol} @ ₹${formatScaled(execPriceScaled, 2)}`,
        },
      });

      return { status: 'EXECUTED', idempotentReplay: false, order };
    }

    // SELL execution
    const oldQty = holding ? Number(holding.quantity) : 0;
    if (!holding || oldQty < qty) {
      return persistRejected(
        'INSUFFICIENT_SHARES',
        `Insufficient shares of ${stock.symbol} to sell: requested ${qty}, held ${oldQty}.`
      );
    }

    const oldInvestedScaled = parseScaled(holding.investedAmount);
    const oldHoldingRealizedScaled = parseScaled(holding.realizedPnl);
    const oldPortfolioRealizedScaled = parseScaled(portfolio.realizedPnl);
    const isCompleteExit = qty === oldQty;

    const costRelievedScaled = isCompleteExit
      ? oldInvestedScaled
      : divByIntScaled(oldInvestedScaled * BigInt(qty), oldQty);
    const newQty = oldQty - qty;
    const newInvestedScaled = isCompleteExit ? 0n : oldInvestedScaled - costRelievedScaled;
    const newAvgPriceScaled = isCompleteExit ? 0n : parseScaled(holding.averageBuyPrice);
    const orderRealizedScaled = totalValueScaled - costRelievedScaled;
    const newCashScaled = cashScaled + totalValueScaled;
    const newCashStr = formatScaled(newCashScaled);

    const order = await tx.paperOrder.create({
      data: {
        portfolioId,
        userId,
        stockId: stock.id,
        side: 'SELL',
        orderType: cleanOrderType,
        quantity: qty,
        executedPrice: execPriceStr,
        totalValue: totalValueStr,
        realizedPnl: formatScaled(orderRealizedScaled),
        priceTimestamp: priceRes.priceTimestamp,
        priceSource: priceRes.priceSource,
        priceBasis: 'HISTORICAL_CLOSE_1D',
        status: 'EXECUTED',
        rejectionReason: null,
        idempotencyKey: cleanIdemKey,
        requestHash,
        notes: cleanNotes,
      },
      include: {
        stock: { include: { exchange: { select: { code: true } } } },
      },
    });

    await tx.portfolioHolding.update({
      where: { id: holding.id },
      data: {
        quantity: newQty,
        averageBuyPrice: formatScaled(newAvgPriceScaled),
        investedAmount: formatScaled(newInvestedScaled),
        realizedPnl: formatScaled(oldHoldingRealizedScaled + orderRealizedScaled),
      },
    });

    if (typeof beforeCommitHook === 'function') {
      await beforeCommitHook(tx, { order, stage: 'BEFORE_LEDGER_AND_CASH_UPDATE' });
    }

    await tx.portfolio.update({
      where: { id: portfolioId },
      data: {
        cashBalance: newCashStr,
        realizedPnl: formatScaled(oldPortfolioRealizedScaled + orderRealizedScaled),
      },
    });

    await tx.virtualCashLedger.create({
      data: {
        portfolioId,
        userId,
        orderId: order.id,
        entryType: 'SELL_CREDIT',
        amount: totalValueStr,
        balanceAfter: newCashStr,
        description: `Simulated SELL ${qty} ${stock.symbol} @ ₹${formatScaled(execPriceScaled, 2)}`,
      },
    });

    return { status: 'EXECUTED', idempotentReplay: false, order };
  });

  if (txOutcome.status === 'REJECTED') {
    throw new AppError(txOutcome.reason, 422, txOutcome.errorCode, {
      rejectedOrder: formatPaperOrder(txOutcome.order),
    });
  }

  const updatedPortfolio = await getPortfolioById(userId, portfolioId, {
    prismaClient,
    valuationOpts: { now, maxDateEnv, staleTradingDays: maxStaleTradingDays },
  });

  return {
    idempotentReplay: Boolean(txOutcome.idempotentReplay),
    order: formatPaperOrder(txOutcome.order),
    portfolio: updatedPortfolio,
  };
}

/**
 * Adjusts virtual cash (TOPUP or WITHDRAW) atomically on an ACTIVE PAPER_TRADING portfolio.
 */
export async function adjustVirtualCash(
  userId,
  portfolioId,
  { action, amount, description = null } = {},
  { prismaClient = prisma } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const upperAction = String(action || '').trim().toUpperCase();
  if (upperAction !== 'TOPUP' && upperAction !== 'WITHDRAW') {
    throw new AppError('Cash action must be TOPUP or WITHDRAW.', 400, 'INVALID_CASH_ACTION');
  }

  let amountScaled;
  try {
    amountScaled = parseScaled(amount);
  } catch {
    throw new AppError('Cash adjustment amount must be a valid decimal number.', 400, 'INVALID_CASH_AMOUNT');
  }
  if (amountScaled <= 0n || amountScaled > parseScaled(MAX_CASH_ADJUSTMENT_INR)) {
    throw new AppError('Cash adjustment amount must be positive and within allowed bounds.', 400, 'INVALID_CASH_AMOUNT');
  }

  await prismaClient.$transaction(async (tx) => {
    const portfolio = await lockOwnedPortfolio(tx, userId, portfolioId, { requireActive: true });
    if (portfolio.portfolioType !== PORTFOLIO_TYPES.PAPER_TRADING) {
      throw new AppError(
        'Virtual cash adjustments are allowed only on PAPER_TRADING portfolios.',
        422,
        'INVALID_PORTFOLIO_TYPE_FOR_CASH'
      );
    }

    const currentCash = parseScaled(portfolio.cashBalance);
    if (upperAction === 'WITHDRAW' && currentCash < amountScaled) {
      throw new AppError(
        `Insufficient virtual cash for withdrawal: requested ₹${formatScaled(amountScaled, 2)}, available ₹${formatScaled(currentCash, 2)}.`,
        422,
        'INSUFFICIENT_CASH'
      );
    }

    const signedDelta = upperAction === 'TOPUP' ? amountScaled : -amountScaled;
    const nextCash = currentCash + signedDelta;
    const nextCashStr = formatScaled(nextCash);

    await tx.portfolio.update({
      where: { id: portfolioId },
      data: { cashBalance: nextCashStr },
    });

    await tx.virtualCashLedger.create({
      data: {
        portfolioId,
        userId,
        orderId: null,
        entryType: upperAction === 'TOPUP' ? 'CASH_TOPUP' : 'CASH_WITHDRAW',
        amount: formatScaled(signedDelta),
        balanceAfter: nextCashStr,
        description: description
          ? String(description).trim().slice(0, 256)
          : `Virtual cash ${upperAction.toLowerCase()} (₹${formatScaled(amountScaled, 2)})`,
      },
    });
  });

  return getPortfolioById(userId, portfolioId, { prismaClient });
}

/**
 * Lists paginated PaperOrders owned by `userId` (preserving archived portfolio history).
 */
export async function listPaperOrders(
  userId,
  { portfolioId = null, symbol = null, side = null, status = null, page = 1, limit = 25 } = {},
  { prismaClient = prisma } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const skip = (safePage - 1) * safeLimit;

  if (portfolioId) {
    const owned = await prismaClient.portfolio.findFirst({
      where: { id: portfolioId, userId },
      select: { id: true },
    });
    if (!owned) {
      throw new AppError(`Portfolio "${portfolioId}" not found.`, 404, 'PORTFOLIO_NOT_FOUND');
    }
  }

  const where = {
    userId,
    ...(portfolioId ? { portfolioId } : {}),
    ...(side ? { side: String(side).trim().toUpperCase() } : {}),
    ...(status ? { status: String(status).trim().toUpperCase() } : {}),
    ...(symbol ? { stock: { symbol: String(symbol).trim().toUpperCase() } } : {}),
  };

  const [orders, totalRecords] = await Promise.all([
    prismaClient.paperOrder.findMany({
      where,
      orderBy: [{ executedAt: 'desc' }],
      skip,
      take: safeLimit,
      include: {
        stock: { include: { exchange: { select: { code: true } } } },
      },
    }),
    prismaClient.paperOrder.count({ where }),
  ]);

  return {
    orders: orders.map(formatPaperOrder),
    pagination: {
      page: safePage,
      limit: safeLimit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / safeLimit) || 1,
    },
  };
}

/**
 * Lists paginated VirtualCashLedger entries owned by `userId`.
 */
export async function listVirtualCashLedger(
  userId,
  { portfolioId = null, entryType = null, page = 1, limit = 50 } = {},
  { prismaClient = prisma } = {}
) {
  if (!userId) throw new AppError('User authentication required.', 401, 'UNAUTHORIZED');

  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const skip = (safePage - 1) * safeLimit;

  if (portfolioId) {
    const owned = await prismaClient.portfolio.findFirst({
      where: { id: portfolioId, userId },
      select: { id: true },
    });
    if (!owned) {
      throw new AppError(`Portfolio "${portfolioId}" not found.`, 404, 'PORTFOLIO_NOT_FOUND');
    }
  }

  const where = {
    userId,
    ...(portfolioId ? { portfolioId } : {}),
    ...(entryType ? { entryType: String(entryType).trim().toUpperCase() } : {}),
  };

  const [entries, totalRecords] = await Promise.all([
    prismaClient.virtualCashLedger.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip,
      take: safeLimit,
    }),
    prismaClient.virtualCashLedger.count({ where }),
  ]);

  return {
    entries: entries.map(formatLedgerEntry),
    pagination: {
      page: safePage,
      limit: safeLimit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / safeLimit) || 1,
    },
  };
}

/**
 * Verifies exact ledger, cash, realized P&L, and holdings cost-basis reconciliation for a portfolio.
 */
export async function verifyPortfolioReconciliation(portfolioId, { prismaClient = prisma } = {}) {
  const portfolio = await prismaClient.portfolio.findUnique({
    where: { id: portfolioId },
    include: {
      holdings: true,
      orders: { where: { status: 'EXECUTED' } },
      cashLedger: true,
    },
  });
  if (!portfolio) {
    throw new AppError(`Portfolio "${portfolioId}" not found.`, 404, 'PORTFOLIO_NOT_FOUND');
  }

  const ledgerSumScaled = sumScaled(portfolio.cashLedger.map((e) => parseScaled(e.amount)));
  const cashScaled = parseScaled(portfolio.cashBalance);

  const depositsScaled = sumScaled(
    portfolio.cashLedger
      .filter((e) => e.entryType === 'INITIAL_DEPOSIT' || e.entryType === 'CASH_TOPUP' || e.entryType === 'CASH_WITHDRAW')
      .map((e) => parseScaled(e.amount))
  );
  const ordersRealizedScaled = sumScaled(
    portfolio.orders
      .filter((o) => o.side === 'SELL' && o.realizedPnl !== null)
      .map((o) => parseScaled(o.realizedPnl))
  );
  const portfolioRealizedScaled = parseScaled(portfolio.realizedPnl);
  const investedSumScaled = sumScaled(portfolio.holdings.map((h) => parseScaled(h.investedAmount)));

  const cashMatchesLedger = ledgerSumScaled === cashScaled;
  const realizedMatchesOrders = ordersRealizedScaled === portfolioRealizedScaled;
  const identityHolds = (investedSumScaled + cashScaled) === (depositsScaled + portfolioRealizedScaled);

  return {
    reconciled: cashMatchesLedger && realizedMatchesOrders && identityHolds,
    cashMatchesLedger,
    realizedMatchesOrders,
    identityHolds,
    cashBalance: formatScaled(cashScaled),
    ledgerSum: formatScaled(ledgerSumScaled),
    investedTotal: formatScaled(investedSumScaled),
    netDeposits: formatScaled(depositsScaled),
    realizedPnl: formatScaled(portfolioRealizedScaled),
    ordersRealizedPnl: formatScaled(ordersRealizedScaled),
  };
}
