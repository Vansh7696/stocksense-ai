/**
 * StockSense AI — Explainable Recommendation Controller (Phase 2 Milestone 2)
 */

import recommendationService from '../services/recommendation.service.js';

/**
 * GET /api/stocks/:id/recommendation
 * Query params: horizon (1|3|5), exchange, refresh (true|false)
 */
export async function getStockRecommendation(req, res, next) {
  try {
    const { id } = req.params;
    const horizon = req.query.horizon !== undefined ? Number(req.query.horizon) : 1;
    const exchange = req.query.exchange ? String(req.query.exchange).toUpperCase() : undefined;
    const forceRefresh = req.query.refresh === 'true' || req.query.refresh === '1';

    const { recommendation, cached } = await recommendationService.getOrGenerateRecommendation(
      id,
      {
        exchange,
        horizon,
        forceRefresh,
        correlationId: req.correlationId,
      }
    );

    return res.status(200).json({
      success: true,
      data: recommendation,
      meta: {
        cached,
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/recommendations
 * Lists latest persisted recommendations across covered equities.
 */
export async function listRecommendations(req, res, next) {
  try {
    const horizon = req.query.horizon !== undefined ? Number(req.query.horizon) : 1;
    const action = req.query.action ? String(req.query.action).toUpperCase() : undefined;
    const symbol = req.query.symbol ? String(req.query.symbol) : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    const offset = req.query.offset !== undefined ? Number(req.query.offset) : 0;

    const result = await recommendationService.listLatestRecommendations({
      horizon,
      action,
      symbol,
      limit,
      offset,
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

/**
 * POST /api/recommendations/:stockId/generate
 * Explicitly refreshes/generates an explainable recommendation for a stock & horizon.
 */
export async function generateRecommendation(req, res, next) {
  try {
    const { stockId } = req.params;
    const horizon = req.body?.horizon !== undefined ? Number(req.body.horizon) : 1;
    const exchange = req.body?.exchange ? String(req.body.exchange).toUpperCase() : undefined;

    const { recommendation, cached } = await recommendationService.getOrGenerateRecommendation(
      stockId,
      {
        exchange,
        horizon,
        forceRefresh: true,
        correlationId: req.correlationId,
      }
    );

    return res.status(200).json({
      success: true,
      data: recommendation,
      meta: {
        cached,
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}
