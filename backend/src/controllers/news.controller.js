/**
 * StockSense AI — Financial News Feed Controller (Phase 2 Milestone 4)
 */

import newsService from '../services/news.service.js';
import groundedRetrieval from '../services/retrieval/groundedRetrieval.service.js';
import cacheService, { buildDeterministicQueryString, CACHE_TTL } from '../services/cache.service.js';

export async function getNewsFeed(req, res, next) {
  try {
    const { symbol, stockId, sentiment, limit } = req.query;
    const data = await newsService.listNewsArticles({
      symbol,
      stockId,
      sentimentLabel: sentiment,
      limit: limit ? Number(limit) : 30,
    });

    return res.status(200).json({
      success: true,
      data,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function syncNewsFeeds(req, res, next) {
  try {
    const force = req.body?.force === true || req.query.force === 'true';
    const result = await newsService.syncConfiguredNewsFeeds({
      force,
      correlationId: req.correlationId,
    });

    return res.status(200).json({
      success: true,
      data: result,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function searchNews(req, res, next) {
  try {
    const queryStr = buildDeterministicQueryString(req.query);
    const cacheKey = cacheService.buildKey('news:search', queryStr || 'default');
    const cached = await cacheService.get(cacheKey);
    if (cached) {
      return res.status(200).json({
        success: true,
        data: cached,
        meta: {
          cached: true,
          correlationId: req.correlationId,
          timestamp: new Date().toISOString(),
        },
      });
    }

    const data = await groundedRetrieval.searchGroundedNews(req.query);
    if (data.status === 'INVALID_QUERY') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_RETRIEVAL_QUERY',
          message: data.errors.join(' '),
          details: data.errors,
        },
      });
    }

    if (data.status === 'AVAILABLE' && data.results.length > 0) {
      await cacheService.set(cacheKey, data, CACHE_TTL.STOCK_SEARCH || 120);
    }

    return res.status(200).json({
      success: true,
      data,
      meta: {
        cached: false,
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}
