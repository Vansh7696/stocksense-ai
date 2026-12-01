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

/**
 * GET /api/stocks/:id/sentiment
 *
 * Retrieves market news sentiment summary, scored headlines, and multi-factor fusion
 * for an equity. Supports Redis caching with 5-minute TTL.
 */
export async function getStockSentiment(req, res, next) {
  try {
    const { id } = req.params;
    const exchangeParam = req.query.exchange?.toUpperCase();
    const horizonParam = req.query.horizon ? parseInt(req.query.horizon, 10) : 1;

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

    const cacheKey = cacheService.buildKey(
      'stocks:sentiment',
      `${stock.id}:${stock.exchange.code}:h${horizonParam}`
    );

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

    // 3. Query persisted real NewsArticle headlines first; score live via ML or return authentic UNAVAILABLE
    let persistedHeadlines = [];
    try {
      persistedHeadlines = await newsService.getPersistedHeadlinesForStock(
        stock.id,
        stock.symbol,
        15
      );
    } catch (newsErr) {
      logger.warn('Failed to query persisted news headlines:', { error: newsErr.message });
    }

    const sentimentSummary =
      persistedHeadlines.length > 0
        ? await mlClientService.analyzeSentiment(stock.symbol, persistedHeadlines, {
            correlationId: req.correlationId,
          })
        : await mlClientService.getSentimentSummary(stock.symbol, {
            correlationId: req.correlationId,
          });

    const sampleCount = Number(sentimentSummary?.sample_count || 0);
    const hasData = sampleCount > 0;
    const status = sentimentSummary?.status || (hasData ? 'AVAILABLE' : 'UNAVAILABLE');
    const dataFreshness = sentimentSummary?.data_freshness || (hasData ? 'LIVE' : 'UNAVAILABLE');
    const isSynthetic = Boolean(sentimentSummary?.is_synthetic);
    const statusMessage =
      sentimentSummary?.message ||
      (hasData ? null : 'No verified financial news headlines are currently available for this equity.');

    // 4. Compute multi-factor fusion strictly from real DB candle probabilities + verified sentiment
    let fusionResult = null;
    if (hasData) {
      try {
        const { candles } = await fetchLatestChronologicalCandles({
          stockId: stock.id,
          interval: '1D',
          limit: 250,
        });

        if (Array.isArray(candles) && candles.length >= 200) {
          const mlPrediction = await mlClientService.predictMultiHorizon(stock.symbol, {
            candles,
            correlationId: req.correlationId,
          });
          const horizonPred =
            mlPrediction?.predictions?.[horizonParam] ||
            mlPrediction?.predictions?.[String(horizonParam)];

          if (horizonPred?.probabilities) {
            fusionResult = await mlClientService.fusePredictionWithSentiment(
              {
                symbol: stock.symbol,
                horizon: horizonParam,
                technical_probabilities: horizonPred.probabilities,
                sentiment_polarity: sentimentSummary.overall_polarity,
                fusion_weight: 0.25,
              },
              { correlationId: req.correlationId }
            );
          }
        } else {
          logger.info('Skipping multi-factor fusion: insufficient historical candles (< 200).', {
            stockId: stock.id,
            symbol: stock.symbol,
            candleCount: candles?.length || 0,
          });
        }
      } catch (fusionErr) {
        logger.warn('Multi-factor fusion non-fatal warning:', { error: fusionErr.message });
      }
    }

    const payload = {
      symbol: stock.symbol,
      companyName: stock.companyName,
      exchange: stock.exchange.code,
      status,
      hasData,
      dataFreshness,
      isSynthetic,
      message: statusMessage,
      overallPolarity: sentimentSummary.overall_polarity ?? 0,
      overallLabel: sentimentSummary.overall_label || 'NEUTRAL',
      confidence: sentimentSummary.confidence ?? 0,
      sampleCount,
      ratios: {
        bullish: sentimentSummary.bullish_ratio ?? 0,
        bearish: sentimentSummary.bearish_ratio ?? 0,
        neutral: sentimentSummary.neutral_ratio ?? 0,
      },
      headlines: (sentimentSummary.headlines || []).map((h) => ({
        id: h.id,
        title: h.title,
        source: h.source,
        publishedAt: h.published_at,
        polarity: h.polarity,
        label: h.label,
        confidence: h.confidence,
        keyDrivers: h.key_drivers || [],
      })),
      fusion: fusionResult
        ? {
            horizon: fusionResult.horizon,
            technicalProbabilities: fusionResult.technical_probabilities,
            sentimentPolarity: fusionResult.sentiment_polarity,
            fusedProbabilities: fusionResult.fused_probabilities,
            fusedLabel: fusionResult.fused_label,
            confidence: fusionResult.confidence,
            alignment: fusionResult.alignment,
            alignmentDescription: fusionResult.alignment_description,
          }
        : null,
      analyzedAtUtc: sentimentSummary.analyzed_at_utc,
    };

    // 5. Cache in Redis only when authentic headlines exist (avoid caching UNAVAILABLE state)
    if (hasData) {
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
