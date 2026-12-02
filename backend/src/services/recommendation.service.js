/**
 * StockSense AI — Unified Explainable Recommendation Service (Phase 2 Milestone 2)
 *
 * Synthesizes multi-horizon quantitative ML probabilities, candlestick pattern signals,
 * technical indicator alignment, and verified financial news sentiment into an
 * explainable BUY / HOLD / SELL / NO_SIGNAL decision with contradiction detection
 * and strict data-freshness / warmup gating.
 */

import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import mlClientService from './mlClient.service.js';
import { fetchLatestChronologicalCandles } from '../utils/candleQuery.js';
import { resolveStockIdentifier } from '../controllers/stock.controller.js';
import newsService from './news.service.js';
import logger from '../utils/logger.js';

export const VALID_RECOMMENDATION_HORIZONS = new Set([1, 3, 5]);
export const VALID_RECOMMENDATION_ACTIONS = new Set(['BUY', 'HOLD', 'SELL', 'NO_SIGNAL']);

export const RECOMMENDATION_DISCLAIMER =
  'Quantitative research output for educational and analytical evaluation only. Not personalized investment advice under SEBI regulations.';

const DEFAULT_MAX_STALE_DAYS = 14;
const RECOMMENDATION_TTL_HOURS = 24;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function round4(val) {
  return Math.round(val * 10000) / 10000;
}

/**
 * Formats a Prisma Recommendation row into clean JSON-safe API payload.
 *
 * @param {Object} row
 * @returns {Object}
 */
export function formatRecommendation(row) {
  if (!row) return null;
  return {
    id: row.id,
    stockId: row.stockId,
    symbol: row.stock?.symbol || undefined,
    companyName: row.stock?.companyName || undefined,
    exchange: row.stock?.exchange?.code || undefined,
    horizon: row.horizon,
    action: row.action,
    confidence: Number(row.confidence),
    compositeScore: Number(row.compositeScore),
    technicalScore: row.technicalScore !== null ? Number(row.technicalScore) : null,
    sentimentPolarity: row.sentimentPolarity !== null ? Number(row.sentimentPolarity) : null,
    factors: row.factorsSnapshot || {},
    contradictions: Array.isArray(row.contradictions) ? row.contradictions : [],
    dataFreshness: row.dataFreshness,
    candleTimestamp: row.candleTimestamp ? new Date(row.candleTimestamp).toISOString() : null,
    modelManifestVersion: row.modelManifestVersion || null,
    rationale: row.rationale,
    expiresAt: new Date(row.expiresAt).toISOString(),
    createdAt: new Date(row.createdAt).toISOString(),
    disclaimer: RECOMMENDATION_DISCLAIMER,
  };
}

/**
 * Evaluates candle staleness using either MARKET_DATA_SERVE_MAX_DATE (when set)
 * or the provided wall-clock reference timestamp.
 */
export function evaluateCandleFreshness(
  latestTimestamp,
  maxServeDate = null,
  referenceNow = new Date(),
  maxStaleDays = Number(process.env.RECOMMENDATION_MAX_STALE_DAYS || DEFAULT_MAX_STALE_DAYS)
) {
  if (!latestTimestamp) {
    return {
      isStale: true,
      ageDays: null,
      dataFreshness: 'UNAVAILABLE',
    };
  }

  const candleMs = new Date(latestTimestamp).getTime();
  if (Number.isNaN(candleMs)) {
    return {
      isStale: true,
      ageDays: null,
      dataFreshness: 'UNAVAILABLE',
    };
  }

  const refDate =
    maxServeDate && referenceNow.getTime() > maxServeDate.getTime()
      ? maxServeDate
      : referenceNow;

  const ageDays = Math.max(0, (refDate.getTime() - candleMs) / (1000 * 60 * 60 * 24));
  const isStale = ageDays > maxStaleDays;

  return {
    isStale,
    ageDays: Math.round(ageDays * 100) / 100,
    dataFreshness: isStale ? 'STALE' : 'FRESH',
  };
}

/**
 * Pure deterministic synthesizer combining ML inference, pattern recognition,
 * indicators, and authentic sentiment into a BUY / HOLD / SELL / NO_SIGNAL output.
 */
export function synthesizeRecommendation({
  symbol,
  horizon = 1,
  candles = [],
  latestTimestamp = null,
  maxServeDate = null,
  mlPrediction = null,
  patterns = null,
  indicators = null,
  sentimentSummary = null,
  referenceNow = new Date(),
}) {
  const expiresAt = new Date(referenceNow.getTime() + RECOMMENDATION_TTL_HOURS * 60 * 60 * 1000);
  const effectiveLatestTs =
    latestTimestamp ||
    (candles.length > 0 ? candles[candles.length - 1].timestamp : null);

  if (!Array.isArray(candles) || candles.length === 0) {
    return {
      action: 'NO_SIGNAL',
      confidence: 0,
      compositeScore: 0,
      technicalScore: null,
      sentimentPolarity: null,
      dataFreshness: 'UNAVAILABLE',
      candleTimestamp: null,
      modelManifestVersion: null,
      contradictions: [
        {
          code: 'NO_HISTORICAL_DATA',
          severity: 'BLOCKING',
          message: `No 1D historical OHLCV candles are available for ${symbol}.`,
        },
      ],
      factorsSnapshot: {
        candlesAnalyzed: 0,
        disclaimer: RECOMMENDATION_DISCLAIMER,
      },
      rationale: `NO_SIGNAL: Cannot generate an explainable recommendation for ${symbol} because historical price data is unavailable.`,
      expiresAt,
    };
  }

  const freshness = evaluateCandleFreshness(effectiveLatestTs, maxServeDate, referenceNow);
  if (freshness.isStale) {
    return {
      action: 'NO_SIGNAL',
      confidence: 0.15,
      compositeScore: 0,
      technicalScore: null,
      sentimentPolarity: null,
      dataFreshness: 'STALE',
      candleTimestamp: new Date(effectiveLatestTs),
      modelManifestVersion: null,
      contradictions: [
        {
          code: 'STALE_DATA',
          severity: 'BLOCKING',
          message: `Latest candle is ${freshness.ageDays} days old, exceeding the freshness threshold.`,
        },
      ],
      factorsSnapshot: {
        candlesAnalyzed: candles.length,
        ageDays: freshness.ageDays,
        disclaimer: RECOMMENDATION_DISCLAIMER,
      },
      rationale: `NO_SIGNAL: Market data for ${symbol} is stale (${freshness.ageDays} days old). Directional signal generation is suspended pending fresh OHLCV synchronization.`,
      expiresAt,
    };
  }

  if (candles.length < 200) {
    return {
      action: 'NO_SIGNAL',
      confidence: 0.2,
      compositeScore: 0,
      technicalScore: null,
      sentimentPolarity: null,
      dataFreshness: 'INSUFFICIENT_HISTORY',
      candleTimestamp: new Date(effectiveLatestTs),
      modelManifestVersion: null,
      contradictions: [
        {
          code: 'INSUFFICIENT_CANDLES',
          severity: 'BLOCKING',
          message: `Only ${candles.length} historical candles present; at least 200 chronological sessions are required for calibrated feature extraction.`,
        },
      ],
      factorsSnapshot: {
        candlesAnalyzed: candles.length,
        requiredCandles: 200,
        disclaimer: RECOMMENDATION_DISCLAIMER,
      },
      rationale: `NO_SIGNAL: Insufficient historical warmup (${candles.length}/200 candles) for ${symbol}.`,
      expiresAt,
    };
  }

  const horizonPred =
    mlPrediction?.predictions?.[horizon] ||
    mlPrediction?.predictions?.[String(horizon)] ||
    null;

  if (!horizonPred?.probabilities) {
    return {
      action: 'NO_SIGNAL',
      confidence: 0.2,
      compositeScore: 0,
      technicalScore: null,
      sentimentPolarity: null,
      dataFreshness: freshness.dataFreshness,
      candleTimestamp: new Date(effectiveLatestTs),
      modelManifestVersion: null,
      contradictions: [
        {
          code: 'ML_PREDICTION_UNAVAILABLE',
          severity: 'BLOCKING',
          message: `No directional ML forecast returned for ${horizon}D horizon.`,
        },
      ],
      factorsSnapshot: {
        candlesAnalyzed: candles.length,
        disclaimer: RECOMMENDATION_DISCLAIMER,
      },
      rationale: `NO_SIGNAL: Calibrated ML forecast for ${symbol} (${horizon}D horizon) is unavailable.`,
      expiresAt,
    };
  }

  const probs = horizonPred.probabilities;
  const pUp = Number(probs.UP || 0);
  const pDown = Number(probs.DOWN || 0);
  const pNeutral = Number(probs.NEUTRAL || 0);
  const mlScore = clamp(pUp - pDown, -1, 1);
  const mlConf = Number(horizonPred.confidence || Math.max(pUp, pDown, pNeutral));

  const shaShort = horizonPred.artifact_sha256
    ? String(horizonPred.artifact_sha256).slice(0, 8)
    : 'local';
  const modelManifestVersion = horizonPred.model_id
    ? `${horizonPred.model_id}:${shaShort}`
    : 'champion-unknown';

  const rawPatternScore =
    patterns && typeof patterns.technical_score === 'number'
      ? patterns.technical_score
      : 0;
  const patternNorm = clamp(rawPatternScore / 100, -1, 1);

  const hasAuthenticSentiment =
    Boolean(sentimentSummary) &&
    Number(sentimentSummary.sample_count || 0) > 0 &&
    !sentimentSummary.is_synthetic;
  const sentimentPolarity = hasAuthenticSentiment
    ? clamp(Number(sentimentSummary.overall_polarity || 0), -1, 1)
    : null;

  const rsi =
    typeof indicators?.latest?.rsi === 'number'
      ? indicators.latest.rsi
      : typeof patterns?.indicators?.rsi === 'number'
        ? patterns.indicators.rsi
        : null;

  const weights =
    sentimentPolarity !== null
      ? { ml: 0.55, technical: 0.30, sentiment: 0.15 }
      : { ml: 0.65, technical: 0.35, sentiment: 0.0 };

  const compositeScore = round4(
    clamp(
      weights.ml * mlScore +
        weights.technical * patternNorm +
        weights.sentiment * (sentimentPolarity ?? 0),
      -1,
      1
    )
  );

  // Detect signal contradictions
  const contradictions = [];
  let confidencePenalty = 0;

  const mlDir = Math.abs(mlScore) >= 0.12 ? Math.sign(mlScore) : 0;
  const techDir = Math.abs(patternNorm) >= 0.15 ? Math.sign(patternNorm) : 0;
  const sentDir =
    sentimentPolarity !== null && Math.abs(sentimentPolarity) >= 0.15
      ? Math.sign(sentimentPolarity)
      : 0;

  if (mlDir !== 0 && techDir !== 0 && mlDir !== techDir) {
    contradictions.push({
      code: 'ML_VS_PATTERN',
      severity: 'HIGH',
      message: `ML forecast (${mlDir > 0 ? 'bullish' : 'bearish'}) diverges from candlestick/S&R structure (${techDir > 0 ? 'bullish' : 'bearish'}).`,
    });
    confidencePenalty += 0.18;
  }

  if (mlDir !== 0 && sentDir !== 0 && mlDir !== sentDir) {
    contradictions.push({
      code: 'ML_VS_SENTIMENT',
      severity: 'MEDIUM',
      message: `ML forecast diverges from verified news sentiment (${sentDir > 0 ? 'positive' : 'negative'}).`,
    });
    confidencePenalty += 0.10;
  }

  if (rsi !== null && compositeScore > 0.12 && rsi >= 75) {
    contradictions.push({
      code: 'RSI_EXTREME_OVERBOUGHT',
      severity: 'MEDIUM',
      message: `RSI(14) at ${rsi.toFixed(1)} signals overbought risk against bullish positioning.`,
    });
    confidencePenalty += 0.10;
  } else if (rsi !== null && compositeScore < -0.12 && rsi <= 25) {
    contradictions.push({
      code: 'RSI_EXTREME_OVERSOLD',
      severity: 'MEDIUM',
      message: `RSI(14) at ${rsi.toFixed(1)} signals oversold rebound risk against bearish positioning.`,
    });
    confidencePenalty += 0.10;
  }

  const baseConfidence = 0.5 * mlConf + 0.5 * Math.min(1, Math.abs(compositeScore) + 0.35);
  const confidence = round4(clamp(baseConfidence - confidencePenalty, 0.05, 0.99));

  const hasHighConflict = contradictions.some((c) => c.severity === 'HIGH');

  let action = 'HOLD';
  if (confidence < 0.35) {
    action = 'NO_SIGNAL';
  } else if (compositeScore >= 0.16 && confidence >= 0.55 && !hasHighConflict) {
    action = 'BUY';
  } else if (compositeScore <= -0.16 && confidence >= 0.55 && !hasHighConflict) {
    action = 'SELL';
  } else {
    action = 'HOLD';
  }

  const conflictNote =
    contradictions.length > 0
      ? ` Risk filters flagged ${contradictions.length} conflict(s): ${contradictions.map((c) => c.code).join(', ')}.`
      : ' All active quantitative and structural signals are aligned.';

  const rationale = `${action} (${horizon}D): Composite score ${compositeScore.toFixed(2)} with ${(confidence * 100).toFixed(1)}% heuristic conviction for ${symbol} (ML edge ${(mlScore * 100).toFixed(1)}%, technical structure ${(patternNorm * 100).toFixed(1)}%${sentimentPolarity !== null ? `, news sentiment ${sentimentPolarity.toFixed(2)}` : ', sentiment unavailable'}).${conflictNote}`;

  const factorsSnapshot = {
    candlesAnalyzed: candles.length,
    ageDays: freshness.ageDays,
    convictionModel: 'HEURISTIC_COMPOSITE_RULE',
    isCalibratedProbability: false,
    weights,
    ml: {
      horizon,
      predictedClass: horizonPred.predicted_class,
      predictedLabel: horizonPred.predicted_label,
      probabilities: probs,
      directionalEdge: round4(mlScore),
      confidence: round4(mlConf),
      topAttributions: Array.isArray(horizonPred.attributions)
        ? horizonPred.attributions.slice(0, 5)
        : [],
    },
    technical: {
      stance: patterns?.stance || 'NEUTRAL',
      rawScore: rawPatternScore,
      normalizedScore: round4(patternNorm),
      patternsDetected: Array.isArray(patterns?.patterns) ? patterns.patterns.length : 0,
      rsi14: rsi,
      closePrice: Number(candles[candles.length - 1].close),
    },
    sentiment: hasAuthenticSentiment
      ? {
          status: 'AVAILABLE',
          polarity: round4(sentimentPolarity),
          label: sentimentSummary.overall_label,
          sampleCount: sentimentSummary.sample_count,
        }
      : {
          status: 'UNAVAILABLE',
          polarity: null,
          label: null,
          sampleCount: 0,
        },
    disclaimer: RECOMMENDATION_DISCLAIMER,
  };

  return {
    action,
    confidence,
    compositeScore,
    technicalScore: patterns ? round4(rawPatternScore) : null,
    sentimentPolarity: sentimentPolarity !== null ? round4(sentimentPolarity) : null,
    dataFreshness: freshness.dataFreshness,
    candleTimestamp: new Date(effectiveLatestTs),
    modelManifestVersion,
    contradictions,
    factorsSnapshot,
    rationale,
    expiresAt,
  };
}

/**
 * Generates or returns cached non-expired Recommendation for a stock and horizon.
 */
export async function getOrGenerateRecommendation(
  stockIdentifier,
  { exchange, horizon = 1, forceRefresh = false, correlationId, referenceNow = new Date() } = {}
) {
  const parsedHorizon = Number(horizon);
  if (!VALID_RECOMMENDATION_HORIZONS.has(parsedHorizon)) {
    throw new AppError(
      'Invalid horizon. Supported values are 1, 3, and 5 trading sessions.',
      400,
      'INVALID_HORIZON'
    );
  }

  const stock = await resolveStockIdentifier(stockIdentifier, exchange, {
    include: { exchange: true },
  });

  const { candles, latestTimestamp, maxServeDate } = await fetchLatestChronologicalCandles({
    stockId: stock.id,
    interval: '1D',
    limit: 250,
  });

  if (!forceRefresh) {
    const existing = await prisma.recommendation.findFirst({
      where: {
        stockId: stock.id,
        horizon: parsedHorizon,
        expiresAt: { gt: referenceNow },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        stock: { include: { exchange: { select: { code: true } } } },
      },
    });

    if (existing) {
      const existingCandleMs = existing.candleTimestamp ? existing.candleTimestamp.getTime() : 0;
      const latestCandleMs = latestTimestamp ? new Date(latestTimestamp).getTime() : 0;
      const existingCandleCount = Number(existing.factorsSnapshot?.candlesAnalyzed ?? -1);
      const latestNewsRow = await prisma.newsArticle
        .findFirst({
          where: {
            OR: [{ stockId: stock.id }, { symbol: stock.symbol }],
          },
          orderBy: { fetchedAt: 'desc' },
          select: { fetchedAt: true },
        })
        .catch(() => null);
      const hasNewerNews =
        latestNewsRow?.fetchedAt && latestNewsRow.fetchedAt.getTime() > existing.createdAt.getTime();

      if (
        existingCandleMs >= latestCandleMs &&
        existingCandleCount === candles.length &&
        !hasNewerNews
      ) {
        return {
          recommendation: formatRecommendation(existing),
          cached: true,
        };
      }
    }
  }

  // Only invoke ML/pattern/indicator pipelines when >= 200 fresh candles exist
  let mlPrediction = null;
  let patterns = null;
  let indicators = null;
  let sentimentSummary = null;

  const freshness = evaluateCandleFreshness(latestTimestamp, maxServeDate, referenceNow);
  if (candles.length >= 200 && !freshness.isStale) {
    const persistedHeadlines = await newsService
      .getPersistedHeadlinesForStock(stock.id, stock.symbol, 15)
      .catch(() => []);

    const [mlRes, patRes, indRes, sentRes] = await Promise.allSettled([
      mlClientService.predictMultiHorizon(stock.symbol, { candles, correlationId }),
      mlClientService.analyzeTechnicalPatterns(candles, stock.symbol, { correlationId }),
      mlClientService.computeIndicators(stock.symbol, candles, {}, { correlationId }),
      persistedHeadlines.length > 0
        ? mlClientService.analyzeSentiment(stock.symbol, persistedHeadlines, { correlationId })
        : mlClientService.getSentimentSummary(stock.symbol, { correlationId }),
    ]);

    if (mlRes.status === 'fulfilled') {
      mlPrediction = mlRes.value;
    } else {
      logger.warn('Recommendation ML prediction failed:', {
        symbol: stock.symbol,
        error: mlRes.reason?.message,
      });
    }

    if (patRes.status === 'fulfilled') patterns = patRes.value;
    if (indRes.status === 'fulfilled') indicators = indRes.value;
    if (sentRes.status === 'fulfilled') sentimentSummary = sentRes.value;
  }

  const synthesized = synthesizeRecommendation({
    symbol: stock.symbol,
    horizon: parsedHorizon,
    candles,
    latestTimestamp,
    maxServeDate,
    mlPrediction,
    patterns,
    indicators,
    sentimentSummary,
    referenceNow,
  });

  const saved = await prisma.recommendation.create({
    data: {
      stockId: stock.id,
      horizon: parsedHorizon,
      action: synthesized.action,
      confidence: synthesized.confidence,
      compositeScore: synthesized.compositeScore,
      technicalScore: synthesized.technicalScore,
      sentimentPolarity: synthesized.sentimentPolarity,
      factorsSnapshot: synthesized.factorsSnapshot,
      contradictions: synthesized.contradictions,
      dataFreshness: synthesized.dataFreshness,
      candleTimestamp: synthesized.candleTimestamp,
      modelManifestVersion: synthesized.modelManifestVersion,
      rationale: synthesized.rationale,
      expiresAt: synthesized.expiresAt,
    },
    include: {
      stock: { include: { exchange: { select: { code: true } } } },
    },
  });

  return {
    recommendation: formatRecommendation(saved),
    cached: false,
  };
}

/**
 * Lists the latest active recommendation per stock across covered equities.
 */
export async function listLatestRecommendations({
  horizon = 1,
  action = null,
  symbol = null,
  limit = 50,
  offset = 0,
} = {}) {
  const parsedHorizon = Number(horizon);
  if (!VALID_RECOMMENDATION_HORIZONS.has(parsedHorizon)) {
    throw new AppError(
      'Invalid horizon. Supported values are 1, 3, and 5 trading sessions.',
      400,
      'INVALID_HORIZON'
    );
  }

  let normalizedAction = null;
  if (action && action !== 'ALL') {
    normalizedAction = String(action).toUpperCase().trim();
    if (!VALID_RECOMMENDATION_ACTIONS.has(normalizedAction)) {
      throw new AppError(
        'Invalid action filter. Supported: BUY, HOLD, SELL, NO_SIGNAL.',
        400,
        'INVALID_ACTION'
      );
    }
  }

  const safeLimit = clamp(Number(limit) || 50, 1, 100);
  const safeOffset = Math.max(0, Number.isFinite(Number(offset)) ? Math.floor(Number(offset)) : 0);

  // Build where WITHOUT action so PostgreSQL selects the single latest row per stock FIRST
  const baseWhere = {
    horizon: parsedHorizon,
  };

  if (symbol && String(symbol).trim().length > 0) {
    baseWhere.stock = {
      symbol: { contains: String(symbol).trim().toUpperCase(), mode: 'insensitive' },
    };
  }

  const latestPerStockRows = await prisma.recommendation.findMany({
    where: baseWhere,
    distinct: ['stockId'],
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      stock: {
        select: {
          id: true,
          symbol: true,
          companyName: true,
          sector: true,
          exchange: { select: { code: true } },
        },
      },
    },
  });

  const summary = {
    total: latestPerStockRows.length,
    BUY: 0,
    HOLD: 0,
    SELL: 0,
    NO_SIGNAL: 0,
  };

  for (const row of latestPerStockRows) {
    if (summary[row.action] !== undefined) {
      summary[row.action] += 1;
    }
  }

  const filteredRows = normalizedAction
    ? latestPerStockRows.filter((row) => row.action === normalizedAction)
    : latestPerStockRows;

  const pagedRows = filteredRows.slice(safeOffset, safeOffset + safeLimit);
  const formatted = pagedRows.map((row) => formatRecommendation(row));

  return {
    recommendations: formatted,
    summary,
    pagination: {
      total: filteredRows.length,
      limit: safeLimit,
      offset: safeOffset,
    },
    horizon: parsedHorizon,
    disclaimer: RECOMMENDATION_DISCLAIMER,
  };
}

export default {
  formatRecommendation,
  evaluateCandleFreshness,
  synthesizeRecommendation,
  getOrGenerateRecommendation,
  listLatestRecommendations,
};
