import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { getNewsFeed, syncNewsFeeds } from '../controllers/news.controller.js';

const router = Router();

router.get('/', getNewsFeed);
router.post('/sync', requireAuth, requireRole('ADMIN'), csrfProtection, syncNewsFeeds);

export default router;
