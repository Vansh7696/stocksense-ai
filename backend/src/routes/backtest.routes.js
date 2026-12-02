import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { analyticsRateLimiter } from '../middleware/authRateLimiter.js';
import {
  runBacktest,
  listBacktestRuns,
  getBacktestRun,
} from '../controllers/backtest.controller.js';

const router = Router();

router.use(requireAuth);

router.get('/runs', listBacktestRuns);
router.get('/runs/:runId', getBacktestRun);
router.post('/run', csrfProtection, analyticsRateLimiter, runBacktest);

export default router;
