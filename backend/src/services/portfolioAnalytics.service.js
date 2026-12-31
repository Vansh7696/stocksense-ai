import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { computeEffectivePriceQueryBounds } from '../utils/candleQuery.js';
import { toKolkataDateString } from '../utils/tradingCalendar.js';
import {
  computePct,
  parseScaled,
  scaledToNumber,
  mulIntScaled,
  sumScaled,
} from '../utils/decimalMath.js';
import {
  DEFAULT_PRICE_STALE_TRADING_DAYS,
  getPortfolioById,
  PORTFOLIO_TYPES,
} from './portfolio.service.js';

export const ANALYTICS_RANGE_DAYS = Object.freeze({
  '1M': 30,
  '3M': 90,
  '6M': 180,
  '1Y': 365,
  ALL: null,
});

export function normalizeAnalyticsRange(range = '3M') {
  const upper = String(range || '3M').trim().toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(ANALYTICS_RANGE_DAYS, upper)) {
    throw new AppError(
      `Invalid analytics range "${range}". Allowed ranges: 1M, 3M, 6M, 1Y, ALL.`,
      400,
      'INVALID_ANALYTICS_RANGE'
    );
  }
  return upper;
}

function resolveRangeBounds(
  range,
  {
    now = new Date(),
    maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
    isPaper = false,
    earliestEventDate = null,
  } = {}
) {
  const { maxServeDate } = computeEffectivePriceQueryBounds(null, null, maxDateEnv);
  const effectiveEnd = maxServeDate && maxServeDate < now ? maxServeDate : now;
  const days = ANALYTICS_RANGE_DAYS[range];
  const fiveYearsAgo = new Date(effectiveEnd.getTime() - 5 * 365 * 86_400_000);

  let startDate;
  if (days !== null) {
    startDate = new Date(effectiveEnd.getTime() - days * 86_400_000);
  } else if (isPaper && earliestEventDate instanceof Date && !Number.isNaN(earliestEventDate.getTime())) {
    startDate = earliestEventDate > fiveYearsAgo ? earliestEventDate : fiveYearsAgo;
  } else {
    startDate = fiveYearsAgo;
  }

  return { startDate, endDate: effectiveEnd };
}

async function findBenchmarkStock(prismaClient) {
  return prismaClient.stock.findFirst({
    where: {
      isActive: true,
      symbol: { in: ['NIFTY 50', 'NIFTY50', '^NSEI'] },
    },
    select: {
      id: true,
      symbol: true,
      companyName: true,
    },
  });
}

/**
 * Canonical Execution-Timestamp Historical Replay Convention (PAPER_TRADING):
 * - Cash ledger entries (INITIAL_DEPOSIT, CASH_TOPUP, CASH_WITHDRAW) align to `createdAt` (IST date).
 * - Executed PaperOrders align to actual execution date `executedAt` (IST date), NEVER `priceTimestamp`,
 *   preventing non-trading-day / pre-close orders from retroactively sorting before INITIAL_DEPOSIT.
 * - Ties on timestamp resolve in strict lifecycle order: INITIAL_DEPOSIT -> CASH -> ORDER.
 */
function buildPaperStateResolver(orders, ledgerEntries) {
  const events = [];

  for (const l of ledgerEntries) {
    if (l.entryType === 'INITIAL_DEPOSIT' || l.entryType === 'CASH_TOPUP' || l.entryType === 'CASH_WITHDRAW') {
      const refTs = new Date(l.createdAt);
      events.push({
        ts: refTs.getTime(),
        dayIst: toKolkataDateString(refTs),
        kind: 'CASH',
        priority: l.entryType === 'INITIAL_DEPOSIT' ? 0 : 1,
        amountScaled: parseScaled(l.amount),
      });
    }
  }

  for (const o of orders) {
    if (o.status !== 'EXECUTED') continue;
    const refTs = new Date(o.executedAt || o.priceTimestamp);
    const totalScaled = parseScaled(o.totalValue);
    events.push({
      ts: refTs.getTime(),
      dayIst: toKolkataDateString(refTs),
      kind: 'ORDER',
      priority: 2,
      side: o.side,
      stockId: o.stockId,
      quantity: o.quantity,
      cashDeltaScaled: o.side === 'BUY' ? -totalScaled : totalScaled,
    });
  }

  events.sort((a, b) => {
    if (a.dayIst !== b.dayIst) return a.dayIst < b.dayIst ? -1 : 1;
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.priority - b.priority;
  });

  let cursor = 0;
  let cashScaled = 0n;
  const qtyByStock = new Map();

  return function advanceThroughDay(dayIst) {
    while (cursor < events.length && events[cursor].dayIst <= dayIst) {
      const ev = events[cursor];
      if (ev.kind === 'CASH') {
        cashScaled += ev.amountScaled;
      } else {
        cashScaled += ev.cashDeltaScaled;
        const prev = qtyByStock.get(ev.stockId) || 0;
        const next = ev.side === 'BUY' ? prev + ev.quantity : Math.max(0, prev - ev.quantity);
        if (next === 0) qtyByStock.delete(ev.stockId);
        else qtyByStock.set(ev.stockId, next);
      }
      cursor += 1;
    }

    return {
      cashScaled,
      heldQuantities: new Map(qtyByStock),
    };
  };
}

/**
 * Computes Portfolio Analytics (Overview, Attribution, Historical 1D Equity Curve & Optional Benchmark).
 * Strictly separates MANUAL vs PAPER_TRADING accounting and never fabricates missing prices.
 */
export async function getPortfolioAnalytics(
  userId,
  portfolioId,
  {
    range = '3M',
  } = {},
  {
    prismaClient = prisma,
    now = new Date(),
    maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
    staleTradingDays = DEFAULT_PRICE_STALE_TRADING_DAYS,
  } = {}
) {
  const cleanRange = normalizeAnalyticsRange(range);
  const portfolio = await getPortfolioById(userId, portfolioId, {
    prismaClient,
    valuationOpts: { now, maxDateEnv, staleTradingDays },
  });

  const isPaper = portfolio.portfolioType === PORTFOLIO_TYPES.PAPER_TRADING;

  let executedOrders = [];
  let cashLedger = [];
  if (isPaper) {
    [executedOrders, cashLedger] = await Promise.all([
      prismaClient.paperOrder.findMany({
        where: { portfolioId, userId, status: 'EXECUTED' },
        orderBy: [{ executedAt: 'asc' }],
        select: {
          id: true,
          status: true,
          stockId: true,
          side: true,
          quantity: true,
          totalValue: true,
          priceTimestamp: true,
          executedAt: true,
          stock: { select: { id: true, symbol: true } },
        },
      }),
      prismaClient.virtualCashLedger.findMany({
        where: { portfolioId, userId },
        orderBy: [{ createdAt: 'asc' }],
        select: {
          id: true,
          entryType: true,
          amount: true,
          createdAt: true,
        },
      }),
    ]);
  }

  // Collect all stockIds involved (active holdings + executed paper trades)
  const relevantStockMap = new Map();
  for (const h of portfolio.holdings) {
    relevantStockMap.set(h.stockId, h.symbol);
  }
  for (const o of executedOrders) {
    if (!relevantStockMap.has(o.stockId)) {
      relevantStockMap.set(o.stockId, o.stock?.symbol || o.stockId);
    }
  }
  const relevantStockIds = Array.from(relevantStockMap.keys());

  const inceptionDates = [new Date(portfolio.createdAt)];
  for (const l of cashLedger) {
    if (l.createdAt) inceptionDates.push(new Date(l.createdAt));
  }
  for (const o of executedOrders) {
    if (o.executedAt) inceptionDates.push(new Date(o.executedAt));
  }
  const earliestEventDate = new Date(Math.min(...inceptionDates.map((d) => d.getTime())));
  const latestEventDate = new Date(Math.max(...inceptionDates.map((d) => d.getTime())));
  const inceptionDayIst = isPaper ? toKolkataDateString(earliestEventDate) : null;
  const latestEventDayIst = isPaper ? toKolkataDateString(latestEventDate) : null;

  const { startDate, endDate } = resolveRangeBounds(cleanRange, {
    now,
    maxDateEnv,
    isPaper,
    earliestEventDate,
  });

  const benchmarkStock = await findBenchmarkStock(prismaClient);
  const queryStockIds = benchmarkStock
    ? Array.from(new Set([...relevantStockIds, benchmarkStock.id]))
    : relevantStockIds;

  const candles = queryStockIds.length > 0
    ? await prismaClient.historicalPrice.findMany({
        where: {
          stockId: { in: queryStockIds },
          interval: '1D',
          timestamp: { gte: startDate, lte: endDate },
        },
        orderBy: [{ timestamp: 'asc' }],
        select: {
          stockId: true,
          timestamp: true,
          close: true,
        },
      })
    : [];

  const priceByDayAndStock = new Map();
  const benchmarkByDay = new Map();
  const allDaysSet = new Set();

  for (const c of candles) {
    const closeNum = Number(c.close);
    if (!(closeNum > 0)) continue;
    const dayIst = toKolkataDateString(c.timestamp);
    if (benchmarkStock && c.stockId === benchmarkStock.id) {
      benchmarkByDay.set(dayIst, closeNum);
    }
    if (relevantStockMap.has(c.stockId)) {
      allDaysSet.add(dayIst);
      if (!priceByDayAndStock.has(dayIst)) {
        priceByDayAndStock.set(dayIst, new Map());
      }
      priceByDayAndStock.get(dayIst).set(c.stockId, parseScaled(c.close));
    }
  }

  const sortedDays = Array.from(allDaysSet).sort();

  const manualStaticQuantities = new Map(
    portfolio.holdings.map((h) => [h.stockId, h.quantity])
  );
  const advancePaper = isPaper ? buildPaperStateResolver(executedOrders, cashLedger) : null;

  const equityCurve = [];
  let completePointsCount = 0;
  let partialPointsCount = 0;

  for (const dayIst of sortedDays) {
    if (isPaper && inceptionDayIst && dayIst < inceptionDayIst) {
      continue;
    }
    const dayPrices = priceByDayAndStock.get(dayIst) || new Map();
    const state = isPaper
      ? advancePaper(dayIst)
      : { cashScaled: 0n, heldQuantities: manualStaticQuantities };

    let holdingsMarketScaled = 0n;
    let pricedCount = 0;
    const heldEntries = Array.from(state.heldQuantities.entries()).filter(([, qty]) => qty > 0);
    const missingSymbols = [];

    for (const [stkId, qty] of heldEntries) {
      const priceScaled = dayPrices.get(stkId);
      if (priceScaled !== undefined) {
        holdingsMarketScaled += mulIntScaled(priceScaled, qty);
        pricedCount += 1;
      } else {
        missingSymbols.push(relevantStockMap.get(stkId) || stkId);
      }
    }

    const isEmptyOnDay = heldEntries.length === 0;
    const isComplete = isEmptyOnDay || pricedCount === heldEntries.length;
    if (isComplete) {
      completePointsCount += 1;
    } else if (pricedCount > 0) {
      partialPointsCount += 1;
    }

    const cashValue = scaledToNumber(state.cashScaled);
    const valuedHoldingsValue = pricedCount > 0 || isEmptyOnDay ? scaledToNumber(holdingsMarketScaled) : null;
    const totalValue = isComplete ? scaledToNumber(state.cashScaled + holdingsMarketScaled) : null;

    equityCurve.push({
      date: dayIst,
      totalValue,
      valuedHoldingsValue,
      cashValue,
      benchmarkValue: null,
      status: isEmptyOnDay
        ? 'COMPLETE'
        : isComplete
          ? 'COMPLETE'
          : pricedCount > 0
            ? 'PARTIAL'
            : 'UNAVAILABLE',
      missingSymbols,
    });
  }

  // Align optional benchmark (NIFTY 50) without synthetic fills
  let benchmarkMeta = {
    available: false,
    symbol: benchmarkStock?.symbol || null,
    companyName: benchmarkStock?.companyName || null,
    status: 'UNAVAILABLE',
    benchmarkReturnPct: null,
    portfolioReturnPct: null,
    excessReturnPct: null,
    reason: benchmarkStock
      ? 'Insufficient overlapping benchmark trading days in selected window.'
      : 'Benchmark index data not ingested in database.',
  };

  if (benchmarkStock && equityCurve.length >= 2) {
    const overlapping = equityCurve.filter(
      (pt) => pt.status === 'COMPLETE' && pt.totalValue > 0 && benchmarkByDay.has(pt.date)
    );
    if (overlapping.length >= 2) {
      const firstPt = overlapping[0];
      const lastPt = overlapping[overlapping.length - 1];
      const baseBench = benchmarkByDay.get(firstPt.date);
      const endBench = benchmarkByDay.get(lastPt.date);
      const baseEquity = firstPt.totalValue;

      for (const pt of equityCurve) {
        if (benchmarkByDay.has(pt.date) && baseBench > 0) {
          pt.benchmarkValue = Number((baseEquity * (benchmarkByDay.get(pt.date) / baseBench)).toFixed(2));
        }
      }

      const benchRetPct = Number((((endBench - baseBench) / baseBench) * 100).toFixed(4));
      const portOverlapRetPct = Number((((lastPt.totalValue - baseEquity) / baseEquity) * 100).toFixed(4));
      benchmarkMeta = {
        available: true,
        symbol: benchmarkStock.symbol,
        companyName: benchmarkStock.companyName,
        status: overlapping.length === equityCurve.length ? 'FULL_OVERLAP' : 'PARTIAL_OVERLAP',
        overlapDays: overlapping.length,
        benchmarkReturnPct: benchRetPct,
        portfolioReturnPct: portOverlapRetPct,
        excessReturnPct: Number((portOverlapRetPct - benchRetPct).toFixed(4)),
        reason: null,
      };
    }
  }

  // Period return from complete curve points
  const completeCurve = equityCurve.filter((pt) => pt.status === 'COMPLETE' && pt.totalValue !== null);
  let periodReturnPct = null;
  let periodReturnStatus = 'INSUFFICIENT_DATA';
  if (completeCurve.length >= 2 && completeCurve[0].totalValue > 0) {
    const startVal = completeCurve[0].totalValue;
    const endVal = completeCurve[completeCurve.length - 1].totalValue;
    periodReturnPct = Number((((endVal - startVal) / startVal) * 100).toFixed(4));
    periodReturnStatus = partialPointsCount > 0 ? 'PARTIAL_HISTORY' : 'COMPUTED';
  }

  let curveStatus = 'EMPTY';
  if (relevantStockIds.length > 0 || (isPaper && equityCurve.length > 0)) {
    if (equityCurve.length === 0) {
      curveStatus = 'UNAVAILABLE';
    } else if (completePointsCount === equityCurve.length) {
      curveStatus = 'COMPLETE';
    } else if (completePointsCount > 0 || partialPointsCount > 0) {
      curveStatus = 'PARTIAL';
    } else {
      curveStatus = 'UNAVAILABLE';
    }
  }

  // Holdings attribution (weight by current valued market value; P&L contribution)
  const totalHoldingsMarketScaled = sumScaled(
    portfolio.holdings
      .filter((h) => h.currentValue !== null)
      .map((h) => parseScaled(h.currentValue))
  );
  const totalAssetValueScaled = totalHoldingsMarketScaled + parseScaled(portfolio.cashBalance);

  const holdingsAttribution = portfolio.holdings
    .map((h) => {
      const assetWeightPct = h.currentValue !== null && totalAssetValueScaled > 0n
        ? computePct(parseScaled(h.currentValue), totalAssetValueScaled)
        : null;
      return {
        holdingId: h.id,
        stockId: h.stockId,
        symbol: h.symbol,
        companyName: h.companyName,
        exchange: h.exchange,
        sector: h.sector || 'Unclassified',
        quantity: h.quantity,
        averageBuyPrice: h.averageBuyPrice,
        investedAmount: h.investedAmount,
        latestPrice: h.latestPrice,
        priceAsOf: h.priceAsOf,
        priceStatus: h.priceStatus,
        currentValue: h.currentValue,
        unrealizedPnl: h.unrealizedPnl,
        unrealizedPnlPct: h.unrealizedPnlPct,
        equityWeightPct: h.weightPct,
        totalPortfolioWeightPct: assetWeightPct,
      };
    })
    .sort((a, b) => (b.currentValue ?? -1) - (a.currentValue ?? -1));

  const valuedAttribution = holdingsAttribution.filter((h) => h.unrealizedPnl !== null);
  const topGainers = [...valuedAttribution]
    .filter((h) => h.unrealizedPnl > 0)
    .sort((a, b) => b.unrealizedPnl - a.unrealizedPnl)
    .slice(0, 5);
  const topLosers = [...valuedAttribution]
    .filter((h) => h.unrealizedPnl < 0)
    .sort((a, b) => a.unrealizedPnl - b.unrealizedPnl)
    .slice(0, 5);

  const cashWeightPct = totalAssetValueScaled > 0n
    ? computePct(parseScaled(portfolio.cashBalance), totalAssetValueScaled)
    : 0;

  const disclosures = [
    isPaper
      ? 'Paper trading curve replays INITIAL_DEPOSIT, cash ledger events (createdAt), and EXECUTED 1D orders (executedAt) strictly in chronological IST execution-date order against persisted 1D EOD closes.'
      : 'Manual portfolio curve marks current share quantities across persisted 1D closes (historical trade dates are not tracked for manual holdings).',
    'Missing closes on any trading day are excluded cleanly from complete totals rather than fabricated or forward-filled.',
  ];
  if (isPaper && latestEventDayIst) {
    const lastCurveDay = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].date : null;
    if (!lastCurveDay || latestEventDayIst > lastCurveDay) {
      disclosures.push(
        `Non-trading-day or post-close activity through ${latestEventDayIst} is reflected in live Overview balances and enters the EOD curve once the next completed 1D close is persisted.`
      );
    }
  }
  if (portfolio.summary.valuationCompleteness === 'STALE') {
    disclosures.push('One or more holdings rely on stale (>5 trading days old) EOD prices.');
  }
  if (portfolio.summary.unpricedHoldingsCount > 0) {
    disclosures.push(
      `Missing EOD prices for: ${portfolio.summary.unpricedSymbols.join(', ')}. Valuation is incomplete.`
    );
  }

  return {
    portfolioId: portfolio.id,
    name: portfolio.name,
    portfolioType: portfolio.portfolioType,
    status: portfolio.status,
    range: cleanRange,
    window: {
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
    },
    overview: {
      ...portfolio.summary,
      initialCashBalance: portfolio.initialCashBalance,
      cashBalance: portfolio.cashBalance,
      cashWeightPct,
      realizedPnl: portfolio.realizedPnl,
      totalPnl: portfolio.summary.unrealizedPnl !== null
        ? Number((portfolio.summary.unrealizedPnl + portfolio.realizedPnl).toFixed(4))
        : portfolio.realizedPnl,
      periodReturnPct,
      periodReturnStatus,
      equityPointsCount: equityCurve.length,
      completePointsCount,
      curveStatus,
    },
    equityCurve,
    benchmark: benchmarkMeta,
    holdingsAttribution,
    topGainers,
    topLosers,
    disclosures,
  };
}
