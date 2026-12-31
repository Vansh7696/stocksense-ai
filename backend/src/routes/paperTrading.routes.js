import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { validate } from '../middleware/validate.js';
import { analyticsRateLimiter } from '../middleware/authRateLimiter.js';
import {
  executePaperOrderHandler,
  listPaperOrdersHandler,
  listVirtualCashLedgerHandler,
} from '../controllers/paperTrading.controller.js';

const router = Router();

const executeOrderSchema = z.object({
  portfolioId: z.string().uuid('Invalid portfolio ID format'),
  stockIdentifier: z.string().trim().min(1).max(80).optional(),
  symbol: z.string().trim().min(1).max(32).optional(),
  exchange: z.string().trim().max(16).nullable().optional(),
  side: z.string().trim().min(1).max(16),
  orderType: z.string().trim().max(16).optional(),
  quantity: z.union([z.number(), z.string()]),
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  notes: z.string().trim().max(240).nullable().optional(),
}).refine((val) => Boolean(val.stockIdentifier || val.symbol), {
  message: 'Either symbol or stockIdentifier is required',
});

const ordersQuerySchema = z.object({
  portfolioId: z.string().uuid('Invalid portfolio ID format').optional(),
  symbol: z.string().trim().max(32).optional(),
  side: z.string().trim().max(16).optional(),
  status: z.string().trim().max(16).optional(),
  page: z.string().optional(),
  limit: z.string().optional(),
});

const ledgerQuerySchema = z.object({
  portfolioId: z.string().uuid('Invalid portfolio ID format').optional(),
  entryType: z.string().trim().max(32).optional(),
  page: z.string().optional(),
  limit: z.string().optional(),
});

router.use(requireAuth);
router.use(analyticsRateLimiter);

router.post('/orders', csrfProtection, validate(executeOrderSchema), executePaperOrderHandler);
router.get('/orders', validate(ordersQuerySchema, 'query'), listPaperOrdersHandler);
router.get('/ledger', validate(ledgerQuerySchema, 'query'), listVirtualCashLedgerHandler);

export default router;
