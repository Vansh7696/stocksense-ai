/**
 * StockSense AI — Fundamentals & Corporate Actions Controller (Phase 2 Milestone 4)
 */

import fundamentalsService from '../services/fundamentals.service.js';

export async function getFundamentals(req, res, next) {
  try {
    const { id } = req.params;
    const exchange = req.query.exchange ? String(req.query.exchange).toUpperCase() : undefined;
    const data = await fundamentalsService.getStockFundamentals(id, exchange);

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

export async function getCorporateActions(req, res, next) {
  try {
    const { id } = req.params;
    const exchange = req.query.exchange ? String(req.query.exchange).toUpperCase() : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    const data = await fundamentalsService.getStockCorporateActions(id, exchange, limit);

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
