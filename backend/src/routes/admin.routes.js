import { Router } from 'express';
import prisma from '../config/prisma.js';
import redisClient, { isRedisReady } from '../config/redis.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import mlClientService from '../services/mlClient.service.js';

const router = Router();

/**
 * Administrative Routes (/api/admin)
 *
 * NOTE: Administrative ingestion triggers and status reporting over HTTP are
 * explicitly DISABLED pending full Role-Based Access Control (RBAC) in Milestone 4.
 *
 * The supported manual ingestion mechanism is the CLI script:
 *   npm run ingest:instruments
 *   npm run ingest:instruments -- --dry-run
 *   npm run ingest:instruments -- --limit=1000
 */

// Strict anti-caching headers for administrative routes
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

/**
 * /api/admin/instruments/ingest
 * Explicitly disabled pending RBAC. Directs operators to CLI.
 */
router.all('/instruments/ingest', (req, res) => {
  return res.status(503).json({
    error: {
      code: 'ADMIN_API_DISABLED',
      message: 'Administrative ingestion via HTTP API is disabled pending RBAC implementation. Use the CLI script: npm run ingest:instruments',
    },
  });
});

/**
 * /api/admin/instruments/status
 * Explicitly disabled pending RBAC. Protects sensitive operational metrics.
 */
router.all('/instruments/status', (req, res) => {
  return res.status(503).json({
    error: {
      code: 'ADMIN_API_DISABLED',
      message: 'Administrative status reporting via HTTP API is disabled pending RBAC implementation.',
    },
  });
});

/**
 * GET /api/admin/monitoring/drift
 * Read-only feature drift and ML model telemetry diagnostics (ADMIN only).
 */
router.get('/monitoring/drift', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const mlDrift = await mlClientService.getDriftStatus({
      correlationId: req.correlationId,
    });

    const driftTelemetry = mlDrift?.drift_telemetry || {};
    const monitoredFeatures = Object.keys(driftTelemetry).length;

    return res.status(200).json({
      success: true,
      data: {
        status: mlDrift?.status || 'success',
        monitoringStatus: monitoredFeatures > 0 ? 'ACTIVE' : 'NO_OBSERVATIONS',
        monitoredFeatureCount: monitoredFeatures,
        driftTelemetry,
        fetchedAt: new Date().toISOString(),
      },
      meta: {
        correlationId: req.correlationId,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/admin/system/summary
 * Read-only operational diagnostics across PostgreSQL, Redis, and ML registry (ADMIN only).
 */
router.get('/system/summary', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const now = new Date();
    const [
      userCount,
      stockCount,
      candleCount,
      activeSessionCount,
      redisPing,
      mlRegistry,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.stock.count({ where: { isActive: true } }),
      prisma.historicalPrice.count(),
      prisma.userSession.count({
        where: {
          revokedAt: null,
          absoluteExpiresAt: { gt: now },
        },
      }),
      isRedisReady()
        ? redisClient.ping().catch(() => 'ERROR')
        : Promise.resolve('DISCONNECTED'),
      mlClientService
        .getActiveModels({ correlationId: req.correlationId })
        .catch(() => null),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        database: {
          status: 'CONNECTED',
          counts: {
            users: userCount,
            activeStocks: stockCount,
            historicalCandles: candleCount,
            activeSessions: activeSessionCount,
          },
        },
        redis: {
          status: redisPing === 'PONG' ? 'CONNECTED' : redisPing,
        },
        mlService: {
          status: mlRegistry ? 'AVAILABLE' : 'UNAVAILABLE',
          models: mlRegistry || null,
        },
        checkedAt: now.toISOString(),
      },
      meta: {
        correlationId: req.correlationId,
      },
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
