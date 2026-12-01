/**
 * StockSense AI — Financial News Feed Controller (Phase 2 Milestone 4)
 */

import newsService from '../services/news.service.js';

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
