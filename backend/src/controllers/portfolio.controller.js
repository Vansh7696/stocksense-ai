import * as portfolioService from '../services/portfolio.service.js';
import { adjustVirtualCash } from '../services/paperTrading.service.js';
import { getPortfolioAnalytics } from '../services/portfolioAnalytics.service.js';
import { getPortfolioRiskAnalytics } from '../services/portfolioRisk.service.js';

export async function listPortfoliosHandler(req, res, next) {
  try {
    const includeArchived = String(req.query?.includeArchived || '').toLowerCase() === 'true';
    const portfolios = await portfolioService.listPortfolios(req.user.id, { includeArchived });
    return res.json({
      success: true,
      data: { portfolios },
    });
  } catch (err) {
    next(err);
  }
}

export async function getPortfolioHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.getPortfolioById(req.user.id, req.params.id);
    return res.json({
      success: true,
      data: { portfolio },
    });
  } catch (err) {
    next(err);
  }
}

export async function createPortfolioHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.createPortfolio(req.user.id, req.body || {});
    return res.status(201).json({
      success: true,
      data: { portfolio },
      message: 'Portfolio created successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function updatePortfolioHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.updatePortfolio(req.user.id, req.params.id, req.body || {});
    return res.json({
      success: true,
      data: { portfolio },
      message: 'Portfolio updated successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function archivePortfolioHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.archivePortfolio(req.user.id, req.params.id);
    return res.json({
      success: true,
      data: {
        portfolio,
        archived: true,
        restorable: true,
      },
      message: 'Portfolio archived successfully. Historical records remain preserved.',
    });
  } catch (err) {
    next(err);
  }
}

export async function restorePortfolioHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.restorePortfolio(req.user.id, req.params.id, req.body || {});
    return res.json({
      success: true,
      data: { portfolio },
      message: 'Portfolio restored successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function addManualHoldingHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.addOrMergeManualHolding(
      req.user.id,
      req.params.id,
      req.body || {}
    );
    return res.status(201).json({
      success: true,
      data: { portfolio },
      message: 'Manual holding added successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function updateManualHoldingHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.updateManualHolding(
      req.user.id,
      req.params.id,
      req.params.holdingId,
      req.body || {}
    );
    return res.json({
      success: true,
      data: { portfolio },
      message: 'Manual holding updated successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function removeManualHoldingHandler(req, res, next) {
  try {
    const portfolio = await portfolioService.removeManualHolding(
      req.user.id,
      req.params.id,
      req.params.holdingId
    );
    return res.json({
      success: true,
      data: { portfolio },
      message: 'Manual holding removed successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function adjustVirtualCashHandler(req, res, next) {
  try {
    const portfolio = await adjustVirtualCash(req.user.id, req.params.id, req.body || {});
    return res.json({
      success: true,
      data: { portfolio },
      message: 'Virtual cash balance updated successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function getPortfolioAnalyticsHandler(req, res, next) {
  try {
    const analytics = await getPortfolioAnalytics(req.user.id, req.params.id, {
      range: req.query?.range || '3M',
    });
    return res.json({
      success: true,
      data: { analytics },
    });
  } catch (err) {
    next(err);
  }
}

export async function getPortfolioRiskHandler(req, res, next) {
  try {
    const risk = await getPortfolioRiskAnalytics(req.user.id, req.params.id, {
      range: req.query?.range || '1Y',
    });
    return res.json({
      success: true,
      data: { risk },
    });
  } catch (err) {
    next(err);
  }
}
