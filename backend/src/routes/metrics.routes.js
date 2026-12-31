/**
 * StockSense AI — Metrics API Routes
 * Exposes application telemetry in standard Prometheus OpenMetrics and JSON formats.
 * Access is restricted to Prometheus/internal scrapers presenting METRICS_AUTH_TOKEN
 * or authenticated ADMIN users.
 */

import crypto from 'node:crypto';
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import metricsRegistry from '../services/metrics.service.js';

const router = Router();
const requireAdminRole = requireRole('ADMIN');

function tokensEqualTimingSafe(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Builds the metrics access middleware with injectable auth/admin handlers for testing.
 */
export function createMetricsAccessMiddleware({
  authMiddleware = requireAuth,
  adminMiddleware = requireAdminRole,
} = {}) {
  return (req, res, next) => {
    const configuredToken = (process.env.METRICS_AUTH_TOKEN || '').trim();
    if (configuredToken.length > 0) {
      const headerToken = typeof req.headers['x-metrics-token'] === 'string'
        ? req.headers['x-metrics-token'].trim()
        : '';
      const authHeader = typeof req.headers.authorization === 'string'
        ? req.headers.authorization
        : '';
      const bearerToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';

      if (
        tokensEqualTimingSafe(headerToken, configuredToken) ||
        tokensEqualTimingSafe(bearerToken, configuredToken)
      ) {
        return next();
      }
    }

    return authMiddleware(req, res, (authErr) => {
      if (authErr) {
        return next(authErr);
      }
      return adminMiddleware(req, res, next);
    });
  };
}

export const requireMetricsAccess = createMetricsAccessMiddleware();

/**
 * GET /metrics
 * Returns Prometheus OpenMetrics scrape output.
 */
router.get('/metrics', requireMetricsAccess, (req, res) => {
  const format = req.query.format;
  if (format === 'json') {
    return res.status(200).json({
      success: true,
      data: metricsRegistry.toJsonSnapshot(),
    });
  }

  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(metricsRegistry.toPrometheusFormat());
});

/**
 * GET /api/metrics/json
 * Returns structured JSON telemetry metrics.
 */
router.get('/metrics/json', requireMetricsAccess, (req, res) => {
  res.status(200).json({
    success: true,
    data: metricsRegistry.toJsonSnapshot(),
  });
});

export default router;
