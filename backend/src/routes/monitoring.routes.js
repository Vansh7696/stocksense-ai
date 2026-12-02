/**
 * StockSense AI — Phase 3 Milestone 1: Monitoring & Data Intelligence Routes (/api/monitoring)
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  getMonitoringSummary,
  getDriftReport,
  getDataQualityReport,
  getIngestionTelemetry,
  getRetrievalTelemetry,
} from '../controllers/monitoring.controller.js';

const router = Router();

router.use(requireAuth);

router.get('/summary', getMonitoringSummary);
router.get('/drift', getDriftReport);
router.get('/quality', getDataQualityReport);
router.get('/ingestion', getIngestionTelemetry);
router.get('/retrieval', getRetrievalTelemetry);

export default router;
