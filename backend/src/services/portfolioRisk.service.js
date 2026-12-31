import prisma from '../config/prisma.js';
import {
  DEFAULT_PRICE_STALE_TRADING_DAYS,
  getPortfolioById,
  PORTFOLIO_TYPES,
} from './portfolio.service.js';
import { getPortfolioAnalytics, normalizeAnalyticsRange } from './portfolioAnalytics.service.js';
import { computePct, parseScaled, scaledToNumber, sumScaled } from '../utils/decimalMath.js';

export const MIN_TRADING_DAYS_FOR_RISK_STATS = 20;

function classifyConcentrationLevel(hhi, top1Pct) {
  if (hhi === null || top1Pct === null) return 'UNAVAILABLE';
  if (hhi >= 0.25 || top1Pct >= 40) return 'HIGH';
  if (hhi >= 0.15 || top1Pct >= 25) return 'MODERATE';
  return 'LOW';
}

/**
 * Computes Portfolio Risk Analytics:
 * - Equity vs Cash allocation & manual/paper separation
 * - Sector allocation breakdown (grouping missing sectors into "Unclassified")
 * - Concentration metrics (Top-1, Top-3, HHI, effective holdings count)
 * - Statistical Volatility (σ√252) & Max Drawdown strictly gated on >= 20 complete trading days
 */
export async function getPortfolioRiskAnalytics(
  userId,
  portfolioId,
  {
    range = '1Y',
  } = {},
  {
    prismaClient = prisma,
    now = new Date(),
    maxDateEnv = process.env.MARKET_DATA_SERVE_MAX_DATE,
    staleTradingDays = DEFAULT_PRICE_STALE_TRADING_DAYS,
  } = {}
) {
  const cleanRange = normalizeAnalyticsRange(range);
  const [portfolio, analytics] = await Promise.all([
    getPortfolioById(userId, portfolioId, {
      prismaClient,
      valuationOpts: { now, maxDateEnv, staleTradingDays },
    }),
    getPortfolioAnalytics(
      userId,
      portfolioId,
      { range: cleanRange },
      { prismaClient, now, maxDateEnv, staleTradingDays }
    ),
  ]);

  const isPaper = portfolio.portfolioType === PORTFOLIO_TYPES.PAPER_TRADING;
  const activeHoldings = portfolio.holdings || [];
  const pricedHoldings = activeHoldings.filter((h) => h.currentValue !== null && h.currentValue > 0);
  const unpricedHoldings = activeHoldings.filter((h) => h.currentValue === null);

  const equityMarketScaled = sumScaled(pricedHoldings.map((h) => parseScaled(h.currentValue)));
  const cashScaled = parseScaled(portfolio.cashBalance);
  const totalValuedAssetsScaled = equityMarketScaled + cashScaled;

  const equityValue = scaledToNumber(equityMarketScaled);
  const cashBalance = scaledToNumber(cashScaled);
  const totalValuedAssets = scaledToNumber(totalValuedAssetsScaled);

  const equityAllocationPct = totalValuedAssetsScaled > 0n
    ? computePct(equityMarketScaled, totalValuedAssetsScaled)
    : 0;
  const cashAllocationPct = isPaper && totalValuedAssetsScaled > 0n
    ? computePct(cashScaled, totalValuedAssetsScaled)
    : 0;

  // Sector breakdown
  const sectorMap = new Map();
  for (const h of pricedHoldings) {
    const sectorName = h.sector && String(h.sector).trim() ? String(h.sector).trim() : 'Unclassified';
    if (!sectorMap.has(sectorName)) {
      sectorMap.set(sectorName, {
        sector: sectorName,
        marketValueScaled: 0n,
        holdingsCount: 0,
        symbols: [],
      });
    }
    const bucket = sectorMap.get(sectorName);
    bucket.marketValueScaled += parseScaled(h.currentValue);
    bucket.holdingsCount += 1;
    bucket.symbols.push(h.symbol);
  }

  const sectorAllocation = Array.from(sectorMap.values())
    .map((bucket) => ({
      sector: bucket.sector,
      marketValue: scaledToNumber(bucket.marketValueScaled),
      equityWeightPct: equityMarketScaled > 0n ? computePct(bucket.marketValueScaled, equityMarketScaled) : 0,
      portfolioWeightPct: totalValuedAssetsScaled > 0n
        ? computePct(bucket.marketValueScaled, totalValuedAssetsScaled)
        : 0,
      holdingsCount: bucket.holdingsCount,
      symbols: bucket.symbols,
    }))
    .sort((a, b) => b.marketValue - a.marketValue);

  // Concentration Risk across equity holdings
  const sortedByValue = [...pricedHoldings].sort((a, b) => b.currentValue - a.currentValue);
  let concentration = {
    status: activeHoldings.length === 0 ? 'EMPTY' : pricedHoldings.length === 0 ? 'UNAVAILABLE' : 'COMPUTED',
    top1Symbol: null,
    top1WeightPct: null,
    top3WeightPct: null,
    herfindahlIndex: null,
    hhiBps: null,
    effectivePositionsCount: null,
    concentrationLevel: 'UNAVAILABLE',
    pricedHoldingsCount: pricedHoldings.length,
    unpricedHoldingsCount: unpricedHoldings.length,
  };

  if (pricedHoldings.length > 0 && equityMarketScaled > 0n) {
    const weights = sortedByValue.map((h) => Number(parseScaled(h.currentValue)) / Number(equityMarketScaled));
    const hhi = weights.reduce((acc, w) => acc + w * w, 0);
    const top1Pct = Number((weights[0] * 100).toFixed(2));
    const top3Pct = Number((weights.slice(0, 3).reduce((acc, w) => acc + w, 0) * 100).toFixed(2));
    const hhiRounded = Number(hhi.toFixed(4));

    concentration = {
      status: unpricedHoldings.length > 0 ? 'PARTIAL' : 'COMPUTED',
      top1Symbol: sortedByValue[0].symbol,
      top1WeightPct: top1Pct,
      top3WeightPct: top3Pct,
      herfindahlIndex: hhiRounded,
      hhiBps: Math.round(hhi * 10000),
      effectivePositionsCount: hhi > 0 ? Number((1 / hhi).toFixed(2)) : null,
      concentrationLevel: classifyConcentrationLevel(hhiRounded, top1Pct),
      pricedHoldingsCount: pricedHoldings.length,
      unpricedHoldingsCount: unpricedHoldings.length,
    };
  }

  // Statistical Risk Metrics (strictly >= 20 complete positive trading days)
  const completePoints = (analytics.equityCurve || []).filter(
    (pt) => pt.status === 'COMPLETE' && pt.totalValue !== null && pt.totalValue > 0
  );
  const observationDays = completePoints.length;

  let volatility = {
    status: 'INSUFFICIENT_DATA',
    observationDays,
    requiredMinimumDays: MIN_TRADING_DAYS_FOR_RISK_STATS,
    dailyVolatilityPct: null,
    annualizedVolatilityPct: null,
    meanDailyReturnPct: null,
    maxDrawdownPct: null,
    maxDrawdownPeakDate: null,
    maxDrawdownTroughDate: null,
    valueAtRisk95DailyPct: null,
    reason: null,
  };

  if (activeHoldings.length === 0 && !isPaper) {
    volatility.status = 'EMPTY';
    volatility.reason = 'Add holdings to calculate volatility and drawdown.';
  } else if (observationDays < MIN_TRADING_DAYS_FOR_RISK_STATS) {
    volatility.status = observationDays === 0 ? 'UNAVAILABLE' : 'INSUFFICIENT_DATA';
    volatility.reason = `At least ${MIN_TRADING_DAYS_FOR_RISK_STATS} complete trading days are required for statistical risk metrics (found ${observationDays}).`;
  } else {
    const dailyReturns = [];
    for (let i = 1; i < completePoints.length; i += 1) {
      const prev = completePoints[i - 1].totalValue;
      const curr = completePoints[i].totalValue;
      if (prev > 0) {
        dailyReturns.push((curr - prev) / prev);
      }
    }

    if (dailyReturns.length < MIN_TRADING_DAYS_FOR_RISK_STATS - 1) {
      volatility.status = 'INSUFFICIENT_DATA';
      volatility.reason = 'Insufficient valid consecutive daily return observations.';
    } else {
      const meanRet = dailyReturns.reduce((sum, r) => sum + r, 0) / dailyReturns.length;
      const variance = dailyReturns.reduce((sum, r) => sum + (r - meanRet) ** 2, 0) / (dailyReturns.length - 1);
      const dailyStd = Math.sqrt(Math.max(0, variance));
      const annualizedVol = dailyStd * Math.sqrt(252);
      const var95 = meanRet - 1.645 * dailyStd;

      let peakVal = completePoints[0].totalValue;
      let peakDate = completePoints[0].date;
      let maxDd = 0;
      let ddPeakDate = completePoints[0].date;
      let ddTroughDate = completePoints[0].date;

      for (const pt of completePoints) {
        if (pt.totalValue > peakVal) {
          peakVal = pt.totalValue;
          peakDate = pt.date;
        }
        const dd = peakVal > 0 ? (peakVal - pt.totalValue) / peakVal : 0;
        if (dd > maxDd) {
          maxDd = dd;
          ddPeakDate = peakDate;
          ddTroughDate = pt.date;
        }
      }

      volatility = {
        status: analytics.overview.curveStatus === 'PARTIAL' ? 'PARTIAL_HISTORY' : 'COMPUTED',
        observationDays,
        requiredMinimumDays: MIN_TRADING_DAYS_FOR_RISK_STATS,
        dailyVolatilityPct: Number((dailyStd * 100).toFixed(4)),
        annualizedVolatilityPct: Number((annualizedVol * 100).toFixed(4)),
        meanDailyReturnPct: Number((meanRet * 100).toFixed(4)),
        maxDrawdownPct: Number((maxDd * 100).toFixed(4)),
        maxDrawdownPeakDate: ddPeakDate,
        maxDrawdownTroughDate: ddTroughDate,
        valueAtRisk95DailyPct: Number((var95 * 100).toFixed(4)),
        reason: null,
      };
    }
  }

  const methodologyDisclosures = [
    `Annualized volatility uses sample daily return standard deviation scaled by sqrt(252) over >= ${MIN_TRADING_DAYS_FOR_RISK_STATS} complete EOD trading days.`,
    'Concentration HHI (0 to 1) is computed strictly across priced equity holdings.',
    isPaper
      ? 'Cash allocation reflects the audited PAPER_TRADING virtual cash balance.'
      : 'MANUAL portfolios enforce zero virtual cash; cash allocation is fixed at 0%.',
  ];
  if (unpricedHoldings.length > 0) {
    methodologyDisclosures.push(
      `Excluded unpriced holdings from sector/concentration weights: ${unpricedHoldings.map((h) => h.symbol).join(', ')}.`
    );
  }

  return {
    portfolioId: portfolio.id,
    name: portfolio.name,
    portfolioType: portfolio.portfolioType,
    status: portfolio.status,
    range: cleanRange,
    valuationCompleteness: portfolio.summary.valuationCompleteness,
    allocation: {
      equityValue,
      cashBalance,
      totalValuedAssets,
      equityAllocationPct,
      cashAllocationPct,
    },
    sectorAllocation,
    unpricedSymbols: unpricedHoldings.map((h) => h.symbol),
    concentration,
    volatility,
    methodologyDisclosures,
  };
}
