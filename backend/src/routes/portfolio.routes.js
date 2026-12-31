import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { validate } from '../middleware/validate.js';
import { analyticsRateLimiter } from '../middleware/authRateLimiter.js';
import {
  listPortfoliosHandler,
  getPortfolioHandler,
  createPortfolioHandler,
  updatePortfolioHandler,
  archivePortfolioHandler,
  restorePortfolioHandler,
  addManualHoldingHandler,
  updateManualHoldingHandler,
  removeManualHoldingHandler,
  adjustVirtualCashHandler,
  getPortfolioAnalyticsHandler,
  getPortfolioRiskHandler,
} from '../controllers/portfolio.controller.js';

const router = Router();

const portfolioIdParams = z.object({
  id: z.string().uuid('Invalid portfolio ID format'),
});

const holdingIdParams = z.object({
  id: z.string().uuid('Invalid portfolio ID format'),
  holdingId: z.string().uuid('Invalid holding ID format'),
});

const createPortfolioSchema = z.object({
  name: z.string().trim().min(1, 'Portfolio name is required').max(120),
  description: z.string().trim().max(500).nullable().optional(),
  portfolioType: z.string().trim().max(24).optional(),
  isDefault: z.boolean().optional(),
});

const updatePortfolioSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  isDefault: z.boolean().optional(),
});

const restorePortfolioSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
}).optional();

const addHoldingSchema = z.object({
  stockIdentifier: z.string().trim().min(1).max(80).optional(),
  symbol: z.string().trim().min(1).max(32).optional(),
  exchange: z.string().trim().max(16).nullable().optional(),
  quantity: z.union([z.number(), z.string()]),
  averageBuyPrice: z.union([z.number(), z.string()]),
}).refine((val) => Boolean(val.stockIdentifier || val.symbol), {
  message: 'Either symbol or stockIdentifier is required',
});

const updateHoldingSchema = z.object({
  quantity: z.union([z.number(), z.string()]).optional(),
  averageBuyPrice: z.union([z.number(), z.string()]).optional(),
});

const adjustCashSchema = z.object({
  action: z.string().trim().min(1).max(16),
  amount: z.union([z.number(), z.string()]),
  description: z.string().trim().max(256).nullable().optional(),
});

const analyticsQuerySchema = z.object({
  range: z.string().trim().max(12).optional(),
});

router.use(requireAuth);
router.use(analyticsRateLimiter);

router.get('/', listPortfoliosHandler);
router.post('/', csrfProtection, validate(createPortfolioSchema), createPortfolioHandler);
router.get('/:id', validate(portfolioIdParams, 'params'), getPortfolioHandler);
router.get('/:id/analytics', validate(portfolioIdParams, 'params'), validate(analyticsQuerySchema, 'query'), getPortfolioAnalyticsHandler);
router.get('/:id/risk', validate(portfolioIdParams, 'params'), validate(analyticsQuerySchema, 'query'), getPortfolioRiskHandler);
router.patch('/:id', csrfProtection, validate(portfolioIdParams, 'params'), validate(updatePortfolioSchema), updatePortfolioHandler);
router.delete('/:id', csrfProtection, validate(portfolioIdParams, 'params'), archivePortfolioHandler);
router.post('/:id/restore', csrfProtection, validate(portfolioIdParams, 'params'), validate(restorePortfolioSchema), restorePortfolioHandler);

router.post('/:id/holdings', csrfProtection, validate(portfolioIdParams, 'params'), validate(addHoldingSchema), addManualHoldingHandler);
router.patch('/:id/holdings/:holdingId', csrfProtection, validate(holdingIdParams, 'params'), validate(updateHoldingSchema), updateManualHoldingHandler);
router.delete('/:id/holdings/:holdingId', csrfProtection, validate(holdingIdParams, 'params'), removeManualHoldingHandler);
router.post('/:id/cash', csrfProtection, validate(portfolioIdParams, 'params'), validate(adjustCashSchema), adjustVirtualCashHandler);

export default router;
