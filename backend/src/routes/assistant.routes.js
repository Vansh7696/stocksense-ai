/**
 * StockSense AI — Phase 3 Milestone 3: AI Research Assistant Routes (/api/assistant)
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { assistantMessageRateLimiter } from '../middleware/assistantRateLimiter.js';
import {
  createConversationHandler,
  listConversationsHandler,
  getConversationByIdHandler,
  updateConversationHandler,
  deleteConversationHandler,
  sendConversationMessageHandler,
} from '../controllers/assistant.controller.js';

const router = Router();

// All assistant routes require an authenticated user session
router.use(requireAuth);

router.post('/conversations', csrfProtection, createConversationHandler);
router.get('/conversations', listConversationsHandler);
router.get('/conversations/:id', getConversationByIdHandler);
router.patch('/conversations/:id', csrfProtection, updateConversationHandler);
router.delete('/conversations/:id', csrfProtection, deleteConversationHandler);
router.post(
  '/conversations/:id/messages',
  csrfProtection,
  assistantMessageRateLimiter,
  sendConversationMessageHandler
);

export default router;
