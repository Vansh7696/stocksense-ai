/**
 * StockSense AI — Causal Strategy Backtesting Service (Phase 2 Milestone 3)
 *
 * Orchestrates historical candle queries (respecting quarantine governance &
 * MARKET_DATA_SERVE_MAX_DATE), optional NIFTY 50 benchmark alignment,
 * Python FastAPI causal simulation, and user-scoped BacktestRun persistence.
 */

import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import mlClientService from './mlClient.service.js';
import { resolveStockIdentifier } from '../controllers/stock.controller.js';
import { computeEffectivePriceQueryBounds } from '../utils/candleQuery.js';

export const ALLOWED_BACKTEST_STRATEGIES = new Set([
  'SMA_CROSSOVER',
  'RSI_MEAN_REVERSION',
  'MACD_MOMENTUM',
  'BOLLINGER_BREAKOUT',
]);

export const QUARANTINE_START = new Date('2026-07-14T00:00:00.000Z');
export const QUARANTINE_END = new Date('2026-11-09T23:59:59.999Z');

function isDateInQuarantine(dateObj) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return false;
  return dateObj.getTime() >= QUARANTINE_START.getTime() && dateObj.getTime() <= QUARANTINE_END.getTime();
}

export function formatBacktestRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.userId,
    stockId: row.stockId,
    symbol: row.stock?.symbol,
    companyName: row.stock?.companyName,
    exchange: row.stock?.exchange?.code,
    strategy: row.strategy,
    interval: row.interval,
    startDate: new Date(row.startDate).toISOString(),
    endDate: new Date(row.endDate).toISOString(),
    initialCapital: Number(row.initialCapital),
    finalEquity: Number(row.finalEquity),
    totalReturnPct: Number(row.totalReturnPct),
    maxDrawdownPct: Number(row.maxDrawdownPct),
    sharpeRatio: Number(row.sharpeRatio),
    winRatePct: Number(row.winRatePct),
    profitFactor: row.profitFactor !== null ? Number(row.profitFactor) : null,
    totalTrades: row.totalTrades,
    totalTransactionCosts: Number(row.totalTransactionCosts),
    benchmarkSymbol: row.benchmarkSymbol,
    benchmarkReturnPct: row.benchmarkReturnPct !== null ? Number(row.benchmarkReturnPct) : null,
    config: row.configSnapshot || {},
    metrics: row.metricsSnapshot || {},
    trades: Array.isArray(row.tradesSnapshot) ? row.tradesSnapshot : [],
    equityCurve: Array.isArray(row.equityCurveSnapshot) ? row.equityCurveSnapshot : [],
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/**
 * Executes a causal walk-forward strategy backtest and persists the run.
 */
export async function executeAndPersistBacktest(userId, input = {}, options = {}) {
  if (!userId) {
    throw new AppError('Authentication required to run backtests.', 401, 'UNAUTHORIZED');
  }

  const {
    stockId,
    symbol,
    exchange,
    strategy = 'SMA_CROSSOVER',
    startDate,
    endDate,
    initialCapital = 100000,
    positionSizePct = 95,
    slippageBps = 5,
    brokerageBps = 5,
    sttBps = 10,
    stopLossPct = 5,
    takeProfitPct = 12,
    params = {},
  } = input;

  const normalizedStrategy = String(strategy || '').toUpperCase().trim();
  if (!ALLOWED_BACKTEST_STRATEGIES.has(normalizedStrategy)) {
    throw new AppError(
      `Unsupported strategy "${strategy}". Allowed strategies: ${Array.from(ALLOWED_BACKTEST_STRATEGIES).join(', ')}`,
      400,
      'INVALID_STRATEGY'
    );
  }

  const identifier = stockId || symbol;
  if (!identifier) {
    throw new AppError('Stock symbol or ID is required.', 400, 'MISSING_STOCK_IDENTIFIER');
  }

  const parsedStart = startDate ? new Date(startDate) : null;
  const parsedEnd = endDate ? new Date(endDate) : null;
  if (parsedStart && Number.isNaN(parsedStart.getTime())) {
    throw new AppError('Invalid startDate timestamp.', 400, 'INVALID_DATE_RANGE');
  }
  if (parsedEnd && Number.isNaN(parsedEnd.getTime())) {
    throw new AppError('Invalid endDate timestamp.', 400, 'INVALID_DATE_RANGE');
  }
  if (parsedStart && parsedEnd && parsedStart >= parsedEnd) {
    throw new AppError('startDate must precede endDate.', 400, 'INVALID_DATE_RANGE');
  }

  // Strictly block explicit quarantine partition requests (2026-07-14 .. 2026-11-09 inclusive)
  if (isDateInQuarantine(parsedStart) || isDateInQuarantine(parsedEnd)) {
    throw new AppError(
      'Backtest dates cannot target the quarantined Phase 5C.3 partition (2026-07-14 through 2026-11-09).',
      422,
      'QUARANTINE_PARTITION_BLOCKED'
    );
  }
  if (parsedStart && parsedEnd && parsedStart <= QUARANTINE_START && parsedEnd >= QUARANTINE_END) {
    throw new AppError(
      'Backtest date window intersects the quarantined Phase 5C.3 partition (2026-07-14 through 2026-11-09).',
      422,
      'QUARANTINE_PARTITION_BLOCKED'
    );
  }

  const stock = await resolveStockIdentifier(identifier, exchange, {
    include: { exchange: true },
  });

  const { effectiveFromDate, effectiveToDate } = computeEffectivePriceQueryBounds(
    parsedStart,
    parsedEnd
  );

  // Exclude quarantined range at query level regardless of caller bounds
  const candleWhere = {
    stockId: stock.id,
    interval: '1D',
    NOT: {
      AND: [
        { timestamp: { gte: QUARANTINE_START } },
        { timestamp: { lte: QUARANTINE_END } },
      ],
    },
  };

  if (effectiveFromDate || effectiveToDate) {
    candleWhere.timestamp = {
      ...(effectiveFromDate ? { gte: effectiveFromDate } : {}),
      ...(effectiveToDate ? { lte: effectiveToDate } : {}),
    };
  }

  const candlesDesc = await prisma.historicalPrice.findMany({
    where: candleWhere,
    orderBy: { timestamp: 'desc' },
    take: 1500,
    select: {
      timestamp: true,
      open: true,
      high: true,
      low: true,
      close: true,
      volume: true,
    },
  });

  const candles = candlesDesc.reverse();
  if (candles.some((c) => isDateInQuarantine(new Date(c.timestamp)))) {
    throw new AppError(
      'Quarantined historical observation detected; aborting backtest cleanly.',
      422,
      'QUARANTINE_PARTITION_BLOCKED'
    );
  }

  if (candles.length >= 2) {
    const earliest = new Date(candles[0].timestamp);
    const latest = new Date(candles[candles.length - 1].timestamp);
    if (earliest < QUARANTINE_START && latest > QUARANTINE_END) {
      throw new AppError(
        'Backtest window spans across quarantined Phase 5C.3 partition (2026-07-14 through 2026-11-09); cannot stitch disconnected periods.',
        422,
        'QUARANTINE_PARTITION_BLOCKED'
      );
    }
  }

  if (candles.length < 60) {
    throw new AppError(
      `Insufficient clean historical candles for ${stock.symbol}: found ${candles.length}, minimum 60 required.`,
      422,
      'INSUFFICIENT_BACKTEST_HISTORY'
    );
  }

  // Attempt to load authentic NIFTY 50 benchmark candles over matching span if present in DB
  let benchmarkCandles = [];
  const niftyStock = await prisma.stock.findFirst({
    where: {
      symbol: { in: ['NIFTY 50', 'NIFTY50', 'NIFTY'] },
    },
    select: { id: true },
  });

  if (niftyStock) {
    const bWhere = {
      stockId: niftyStock.id,
      interval: '1D',
      timestamp: {
        gte: candles[0].timestamp,
        lte: candles[candles.length - 1].timestamp,
      },
      NOT: {
        AND: [
          { timestamp: { gte: QUARANTINE_START } },
          { timestamp: { lte: QUARANTINE_END } },
        ],
      },
    };
    const bDesc = await prisma.historicalPrice.findMany({
      where: bWhere,
      orderBy: { timestamp: 'desc' },
      take: 1500,
      select: {
        timestamp: true,
        open: true,
        high: true,
        low: true,
        close: true,
        volume: true,
      },
    });
    benchmarkCandles = bDesc.reverse();
  }

  const mlResult = await mlClientService.runBacktest(
    {
      symbol: stock.symbol,
      strategy: normalizedStrategy,
      candles,
      benchmarkCandles,
      benchmarkSymbol: 'NIFTY 50',
      initialCapital: Number(initialCapital),
      positionSizePct: Number(positionSizePct),
      slippageBps: Number(slippageBps),
      brokerageBps: Number(brokerageBps),
      sttBps: Number(sttBps),
      stopLossPct: stopLossPct !== null && stopLossPct !== undefined ? Number(stopLossPct) : null,
      takeProfitPct:
        takeProfitPct !== null && takeProfitPct !== undefined ? Number(takeProfitPct) : null,
      params,
    },
    { correlationId: options.correlationId }
  );

  const metrics = mlResult.metrics || {};
  const actualStart = new Date(candles[0].timestamp);
  const actualEnd = new Date(candles[candles.length - 1].timestamp);

  const saved = await prisma.backtestRun.create({
    data: {
      userId,
      stockId: stock.id,
      strategy: normalizedStrategy,
      interval: '1D',
      startDate: actualStart,
      endDate: actualEnd,
      initialCapital: Number(metrics.initial_capital ?? initialCapital),
      finalEquity: Number(metrics.final_equity ?? initialCapital),
      totalReturnPct: Number(metrics.total_return_pct ?? 0),
      maxDrawdownPct: Number(metrics.max_drawdown_pct ?? 0),
      sharpeRatio: Number(metrics.sharpe_ratio ?? 0),
      winRatePct: Number(metrics.win_rate_pct ?? 0),
      profitFactor:
        metrics.profit_factor !== null && metrics.profit_factor !== undefined
          ? Number(metrics.profit_factor)
          : null,
      totalTrades: Number(metrics.total_trades ?? 0),
      totalTransactionCosts: Number(metrics.total_transaction_costs ?? 0),
      benchmarkSymbol: metrics.benchmark_symbol || 'NIFTY 50',
      benchmarkReturnPct:
        metrics.benchmark_return_pct !== null && metrics.benchmark_return_pct !== undefined
          ? Number(metrics.benchmark_return_pct)
          : null,
      configSnapshot: {
        initialCapital: Number(initialCapital),
        positionSizePct: Number(positionSizePct),
        slippageBps: Number(slippageBps),
        brokerageBps: Number(brokerageBps),
        sttBps: Number(sttBps),
        stopLossPct,
        takeProfitPct,
        params,
        causalityMode: mlResult.causality_mode || 'STRICT_T_PLUS_1_OPEN',
        barsAnalyzed: mlResult.bars_analyzed || candles.length,
        warmupBars: mlResult.warmup_bars || 0,
      },
      metricsSnapshot: metrics,
      tradesSnapshot: mlResult.trades || [],
      equityCurveSnapshot: mlResult.equity_curve || [],
    },
    include: {
      stock: { include: { exchange: { select: { code: true } } } },
    },
  });

  return formatBacktestRun(saved);
}

export async function listUserBacktestRuns(userId, limit = 25) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 25));
  const rows = await prisma.backtestRun.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: safeLimit,
    include: {
      stock: { include: { exchange: { select: { code: true } } } },
    },
  });
  return rows.map((row) => formatBacktestRun(row));
}

export async function getUserBacktestRunById(userId, runId) {
  const row = await prisma.backtestRun.findUnique({
    where: { id: runId },
    include: {
      stock: { include: { exchange: { select: { code: true } } } },
    },
  });

  if (!row || row.userId !== userId) {
    throw new AppError('Backtest run not found.', 404, 'BACKTEST_NOT_FOUND');
  }
  return formatBacktestRun(row);
}

export default {
  executeAndPersistBacktest,
  listUserBacktestRuns,
  getUserBacktestRunById,
  formatBacktestRun,
};
