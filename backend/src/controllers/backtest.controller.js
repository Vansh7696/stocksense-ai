/**
 * StockSense AI — Strategy Backtesting Controller (Phase 2 Milestone 3)
 */

import backtestService from '../services/backtest.service.js';

export async function runBacktest(req, res, next) {
  try {
    const userId = req.user?.id || req.user?.sub || req.user?.userId;
    const run = await backtestService.executeAndPersistBacktest(userId, req.body || {}, {
      correlationId: req.correlationId,
    });

    return res.status(201).json({
      success: true,
      data: { run },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function listBacktestRuns(req, res, next) {
  try {
    const userId = req.user?.id || req.user?.sub || req.user?.userId;
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    const runs = await backtestService.listUserBacktestRuns(userId, limit);

    return res.status(200).json({
      success: true,
      data: { runs, count: runs.length },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getBacktestRun(req, res, next) {
  try {
    const userId = req.user?.id || req.user?.sub || req.user?.userId;
    const { runId } = req.params;
    const run = await backtestService.getUserBacktestRunById(userId, runId);

    return res.status(200).json({
      success: true,
      data: { run },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}
