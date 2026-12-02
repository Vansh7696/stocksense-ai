/**
 * StockSense AI — Stock Sentiment Controller (Phase 5C.9)
 * Orchestrates real-time financial market news sentiment intelligence,
 * polarity scoring, and multi-factor technical + sentiment Bayesian fusion.
 */

import { resolveStockIdentifier } from './stock.controller.js';
import mlClientService from '../services/mlClient.service.js';
import cacheService, { CACHE_TTL } from '../services/cache.service.js';
import logger from '../utils/logger.js';
import { AppError } from '../middleware/errorHandler.js';
import { fetchLatestChronologicalCandles } from '../utils/candleQuery.js';
import newsService from '../services/news.service.js';
import contextualSentiment, {
  aggregateStockContextualSentiment,
  normalizeToCanonicalSentimentLabel,
  toLegacySentimentLabel,
} from '../services/sentiment/contextualSentiment.service.js';
import groundedRetrieval from '../services/retrieval/groundedRetrieval.service.js';
import { AGGREGATION_CONFIG, CONTEXTUAL_SENTIMENT_VERSION } from '../config/sentiment.config.js';

/**
 * GET /api/stocks/:id/sentiment
 *
 * Retrieves contextual market news sentiment summary, weighted aggregation,
 * scored headlines, and multi-factor fusion for an equity.
 */
export async function getStockSentiment(req, res, next) {
  try {
    const { id } = req.params;
    const exchangeParam = req.query.exchange?.toUpperCase();
    const horizonParam = req.query.horizon ? parseInt(req.query.horizon, 10) : 1;
    const rawWindow = req.query.windowDays ?? req.query.lookbackDays;
    const windowDays = rawWindow
      ? Math.max(1, Math.min(AGGREGATION_CONFIG.maxLookbackDays, parseInt(rawWindow, 10) || AGGREGATION_CONFIG.defaultLookbackDays))
      : AGGREGATION_CONFIG.defaultLookbackDays;

    // 1. Resolve stock identifier unambiguously
    const stock = await resolveStockIdentifier(id, exchangeParam, {
      include: {
        exchange: {
          select: {
            id: true,
            code: true,
            name: true,
            currency: true,
            timezone: true,
          },
        },
      },
    });

    const keySuffix = rawWindow
      ? `${stock.id}:${stock.exchange.code}:h${horizonParam}:w${windowDays}`
      : `${stock.id}:${stock.exchange.code}:h${horizonParam}`;
    const cacheKey = cacheService.buildKey('stocks:sentiment', keySuffix);

    // 2. Check Redis cache
    const cachedData = await cacheService.get(cacheKey);
    if (cachedData) {
      return res.status(200).json({
        success: true,
        data: cachedData,
        meta: {
          cached: true,
          correlationId: req.correlationId,
          timestamp: new Date().toISOString(),
          stock: {
            id: stock.id,
            symbol: stock.symbol,
            companyName: stock.companyName,
            exchange: stock.exchange.code,
          },
        },
      });
    }

    // 3. Query persisted real NewsArticle rows; enrich with ML when reachable + compute contextual aggregation
    let persistedArticles = [];
    try {
      persistedArticles = await newsService.getPersistedArticlesForStock(stock.id, stock.symbol, 50);
    } catch (newsErr) {
      logger.warn('Failed to query persisted news articles:', { error: newsErr.message });
    }

    let sentimentSummary = null;
    if (persistedArticles.length > 0) {
      try {
        sentimentSummary = await mlClientService.analyzeSentiment(
          stock.symbol,
          persistedArticles.slice(0, 15).map((r) => ({
            id: r.id,
            title: r.title,
            summary: r.summary || undefined,
            source: r.source,
            published_at: new Date(r.publishedAt).toISOString(),
          })),
          { correlationId: req.correlationId }
        );
      } catch (mlErr) {
        logger.warn('ML sentiment endpoint unavailable; using contextual offline lexicon fallback:', {
          error: mlErr.message,
        });
      }
    } else {
      sentimentSummary = await mlClientService.getSentimentSummary(stock.symbol, {
        correlationId: req.correlationId,
      });
    }

    let payload;
    if (persistedArticles.length > 0) {
      const mlById = new Map();
      if (Array.isArray(sentimentSummary?.headlines)) {
        sentimentSummary.headlines.forEach((h) => {
          if (h?.id) mlById.set(h.id, h);
        });
      }

      const enrichedInputs = persistedArticles.map((r) => {
        const mlHit = mlById.get(r.id);
        return mlHit
          ? {
              ...r,
              sentimentPolarity: mlHit.polarity,
              sentimentLabel: mlHit.label,
              sentimentConfidence: mlHit.confidence,
              keyDrivers: mlHit.key_drivers || [],
            }
          : r;
      });

      let contextualAgg = aggregateStockContextualSentiment(enrichedInputs, {
        symbol: stock.symbol,
        windowDays,
        targetStock: stock,
      });
      // When default window has no recent articles but persisted DB rows exist, evaluate up to 365d
      // while preserving honest STALE / INSUFFICIENT_EVIDENCE metadata.
      if (!rawWindow && contextualAgg.articleCount === 0) {
        contextualAgg = aggregateStockContextualSentiment(enrichedInputs, {
          symbol: stock.symbol,
          windowDays: 365,
          targetStock: stock,
        });
      }

      const hasData = contextualAgg.articleCount > 0;
      const sampleCount = contextualAgg.articleCount;
      const overallPolarity = contextualAgg.sentimentScore;
      const overallLabel = contextualAgg.legacyLabel;

      let fusionResult = null;
      if (hasData) {
        fusionResult = await tryMultiFactorFusion({
          stock,
          horizonParam,
          sentimentPolarity: contextualAgg.contextualScore || overallPolarity,
          correlationId: req.correlationId,
        });
      }

      payload = {
        symbol: stock.symbol,
        companyName: stock.companyName,
        exchange: stock.exchange.code,
        status: hasData ? 'AVAILABLE' : 'UNAVAILABLE',
        hasData,
        dataFreshness: contextualAgg.dataFreshness,
        isSynthetic: false,
        message: contextualAgg.evidenceStatus === 'INSUFFICIENT_EVIDENCE' || !hasData ? contextualAgg.explanation : null,
        // Existing compatibility properties
        overallPolarity,
        overallLabel,
        confidence: contextualAgg.confidence,
        sampleCount,
        ratios: {
          bullish: sampleCount > 0 ? Number((contextualAgg.positiveCount / sampleCount).toFixed(4)) : 0,
          bearish: sampleCount > 0 ? Number((contextualAgg.negativeCount / sampleCount).toFixed(4)) : 0,
          neutral: sampleCount > 0 ? Number((contextualAgg.neutralCount / sampleCount).toFixed(4)) : 0,
        },
        // M2 Contextual properties
        sentimentLabel: contextualAgg.sentimentLabel,
        sentimentScore: contextualAgg.sentimentScore,
        contextualScore: contextualAgg.contextualScore,
        averageConfidence: contextualAgg.averageConfidence,
        averageRelevance: contextualAgg.averageRelevance,
        averageFreshness: contextualAgg.averageFreshness,
        sourceReliability: contextualAgg.sourceReliability,
        sourceDiversity: contextualAgg.sourceDiversity,
        windowDays: contextualAgg.windowDays,
        deduplicatedCount: contextualAgg.deduplicatedCount,
        positiveCount: contextualAgg.positiveCount,
        negativeCount: contextualAgg.negativeCount,
        neutralCount: contextualAgg.neutralCount,
        evidenceStatus: contextualAgg.evidenceStatus,
        lastUpdatedAt: contextualAgg.lastUpdatedAt,
        scoringVersion: contextualAgg.scoringVersion,
        explanation: contextualAgg.explanation,
        headlines: contextualAgg.articles.slice(0, 15).map((item) => ({
          id: item.raw.id,
          title: item.raw.title,
          source: item.raw.source,
          publishedAt: item.raw.publishedAt ? new Date(item.raw.publishedAt).toISOString() : null,
          polarity: item.sentimentScore,
          sentimentScore: item.sentimentScore,
          label: item.legacyLabel,
          sentimentLabel: item.sentimentLabel,
          confidence: item.confidence,
          relevanceScore: item.relevanceScore,
          coverageType: item.coverageType,
          sourceReliability: item.sourceReliability,
          freshnessScore: item.freshnessScore,
          contextualScore: item.contextualScore,
          explanation: item.explanation,
          url: item.raw.url || null,
          keyDrivers: item.keyDrivers || [],
        })),
        fusion: fusionResult,
        analyzedAtUtc: sentimentSummary?.analyzed_at_utc || new Date().toISOString(),
      };
    } else {
      const sampleCount = Number(sentimentSummary?.sample_count || 0);
      const hasData = sampleCount > 0;
      const status = sentimentSummary?.status || (hasData ? 'AVAILABLE' : 'UNAVAILABLE');
      const dataFreshness = sentimentSummary?.data_freshness || (hasData ? 'LIVE' : 'UNAVAILABLE');
      const isSynthetic = Boolean(sentimentSummary?.is_synthetic);
      const statusMessage =
        sentimentSummary?.message ||
        (hasData ? null : 'No verified financial news headlines are currently available for this equity.');

      let fusionResult = null;
      if (hasData) {
        fusionResult = await tryMultiFactorFusion({
          stock,
          horizonParam,
          sentimentPolarity: sentimentSummary.overall_polarity,
          correlationId: req.correlationId,
        });
      }

      const overallPolarity = sentimentSummary?.overall_polarity ?? 0;
      const canonical = normalizeToCanonicalSentimentLabel(sentimentSummary?.overall_label, overallPolarity);
      payload = {
        symbol: stock.symbol,
        companyName: stock.companyName,
        exchange: stock.exchange.code,
        status,
        hasData,
        dataFreshness,
        isSynthetic,
        message: statusMessage,
        overallPolarity,
        overallLabel: sentimentSummary?.overall_label || toLegacySentimentLabel(canonical),
        sentimentLabel: canonical,
        sentimentScore: overallPolarity,
        contextualScore: overallPolarity,
        confidence: sentimentSummary?.confidence ?? 0,
        averageConfidence: sentimentSummary?.confidence ?? 0,
        averageRelevance: hasData ? 0.5 : 0,
        averageFreshness: hasData ? 0.5 : 0,
        sourceReliability: hasData ? 0.5 : 0,
        sourceDiversity: hasData ? new Set((sentimentSummary?.headlines || []).map((h) => h.source)).size : 0,
        windowDays,
        deduplicatedCount: 0,
        positiveCount: 0,
        negativeCount: 0,
        neutralCount: 0,
        sampleCount,
        evidenceStatus: hasData ? 'AVAILABLE' : 'UNAVAILABLE',
        lastUpdatedAt: null,
        scoringVersion: CONTEXTUAL_SENTIMENT_VERSION,
        ratios: {
          bullish: sentimentSummary?.bullish_ratio ?? 0,
          bearish: sentimentSummary?.bearish_ratio ?? 0,
          neutral: sentimentSummary?.neutral_ratio ?? 0,
        },
        headlines: (sentimentSummary?.headlines || []).map((h) => ({
          id: h.id,
          title: h.title,
          source: h.source,
          publishedAt: h.published_at,
          polarity: h.polarity,
          label: h.label,
          sentimentLabel: normalizeToCanonicalSentimentLabel(h.label, h.polarity),
          confidence: h.confidence,
          keyDrivers: h.key_drivers || [],
        })),
        fusion: fusionResult,
        analyzedAtUtc: sentimentSummary?.analyzed_at_utc || new Date().toISOString(),
      };
    }

    // 5. Cache in Redis only when authentic headlines exist (avoid caching UNAVAILABLE state)
    if (payload.hasData) {
      const ttl = CACHE_TTL.DEFAULT || 300;
      await cacheService.set(cacheKey, payload, ttl);
    }

    return res.status(200).json({
      success: true,
      data: payload,
      meta: {
        cached: false,
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
        stock: {
          id: stock.id,
          symbol: stock.symbol,
          companyName: stock.companyName,
          exchange: stock.exchange.code,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

async function tryMultiFactorFusion({ stock, horizonParam, sentimentPolarity, correlationId }) {
  try {
    const { candles } = await fetchLatestChronologicalCandles({
      stockId: stock.id,
      interval: '1D',
      limit: 250,
    });

    if (!Array.isArray(candles) || candles.length < 200) {
      return null;
    }

    const mlPrediction = await mlClientService.predictMultiHorizon(stock.symbol, {
      candles,
      correlationId,
    });
    const horizonPred =
      mlPrediction?.predictions?.[horizonParam] ||
      mlPrediction?.predictions?.[String(horizonParam)];

    if (!horizonPred?.probabilities) return null;

    const fusionResult = await mlClientService.fusePredictionWithSentiment(
      {
        symbol: stock.symbol,
        horizon: horizonParam,
        technical_probabilities: horizonPred.probabilities,
        sentiment_polarity: sentimentPolarity,
        fusion_weight: 0.25,
      },
      { correlationId }
    );

    if (!fusionResult) return null;
    return {
      horizon: fusionResult.horizon,
      technicalProbabilities: fusionResult.technical_probabilities,
      sentimentPolarity: fusionResult.sentiment_polarity,
      fusedProbabilities: fusionResult.fused_probabilities,
      fusedLabel: fusionResult.fused_label,
      confidence: fusionResult.confidence,
      alignment: fusionResult.alignment,
      alignmentDescription: fusionResult.alignment_description,
    };
  } catch (fusionErr) {
    logger.warn('Multi-factor fusion non-fatal warning:', { error: fusionErr.message });
    return null;
  }
}

/**
 * GET /api/stocks/:id/evidence
 * Returns grounded, citation-ready supporting news evidence for a specific stock.
 */
export async function getStockEvidence(req, res, next) {
  try {
    const { id } = req.params;
    const exchangeParam = req.query.exchange?.toUpperCase();

    const stock = await resolveStockIdentifier(id, exchangeParam, {
      include: { exchange: { select: { code: true } } },
    });

    const data = await groundedRetrieval.searchGroundedNews({
      ...req.query,
      symbol: stock.symbol,
      company: req.query.company || stock.companyName,
    });

    if (data.status === 'INVALID_QUERY') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_EVIDENCE_QUERY',
          message: data.errors.join(' '),
          details: data.errors,
        },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        stock: {
          id: stock.id,
          symbol: stock.symbol,
          companyName: stock.companyName,
          exchange: stock.exchange?.code || null,
        },
        ...data,
      },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}
