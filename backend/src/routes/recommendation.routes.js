import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { analyticsRateLimiter } from '../middleware/authRateLimiter.js';
import {
  listRecommendations,
  generateRecommendation,
} from '../controllers/recommendation.controller.js';

const router = Router();

router.get('/', requireAuth, listRecommendations);
router.post('/:stockId/generate', requireAuth, csrfProtection, analyticsRateLimiter, generateRecommendation);

export default router;
