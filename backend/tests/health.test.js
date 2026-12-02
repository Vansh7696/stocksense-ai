import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../src/app.js';
import redisClient from '../src/config/redis.js';
import prisma from '../src/config/prisma.js';
import mlClientService from '../src/services/mlClient.service.js';

describe('Backend Gateway Health Checks', () => {
  after(async () => {
    try {
      await prisma.$disconnect();
    } catch (e) {
      // Ignored during cleanup
    }
  });

  test('GET / should return gateway metadata', async () => {
    const res = await request(app).get('/');
    assert.equal(res.status, 200);
    assert.equal(res.body.name, 'StockSense AI Backend API Gateway');
  });

  test('GET /api/health should report dependency connectivity accurately', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.service, 'stocksense-backend');
    assert.ok(typeof res.body.data.uptimeSeconds === 'number');
    assert.ok(['HEALTHY', 'DEGRADED', 'UNHEALTHY'].includes(res.body.data.status));
    assert.ok(['CONNECTED', 'DISCONNECTED'].includes(res.body.data.dependencies.database));
    assert.ok(['CONNECTED', 'DISCONNECTED'].includes(res.body.data.dependencies.redis));
    assert.ok(['CONNECTED', 'DISCONNECTED'].includes(res.body.data.dependencies.mlService));
  });

  test('GET /api/health?strict=true should respond with valid HTTP code based on health', async () => {
    const res = await request(app).get('/api/health?strict=true');
    // If healthy: 200, if degraded or unhealthy: 503
    assert.ok([200, 503].includes(res.status));
    assert.ok(res.body.data.status);
  });

  test('GET /api/health forwards X-Correlation-ID and surfaces ML readiness when connected', async (t) => {
    let seenCorrelationId = null;
    const mock = t.mock.method(mlClientService, 'checkHealth', async (opts) => {
      seenCorrelationId = opts?.correlationId;
      return {
        reachable: true,
        status: 'UP',
        ready: true,
        data: {
          status: 'UP',
          ready: true,
          models_loaded: true,
          loaded_models_count: 3,
          active_horizons: [1, 3, 5],
          version: '1.0.0',
          uptime_seconds: 12.34,
        },
        error: null,
      };
    });

    try {
      const res = await request(app)
        .get('/api/health')
        .set('X-Correlation-ID', 'gateway-health-trace-123');

      assert.equal(res.status, 200);
      assert.equal(seenCorrelationId, 'gateway-health-trace-123');
      assert.equal(res.body.data.dependencies.mlService, 'CONNECTED');
      assert.deepEqual(res.body.data.mlReadiness, {
        ready: true,
        modelsLoaded: true,
        loadedModelsCount: 3,
        activeHorizons: [1, 3, 5],
        version: '1.0.0',
        uptimeSeconds: 12.34,
      });
    } finally {
      mock.mock.restore();
    }
  });

  test('GET /api/health reports non-ready ML models as an issue while preserving CONNECTED status', async (t) => {
    const mock = t.mock.method(mlClientService, 'checkHealth', async () => ({
      reachable: true,
      status: 'UP',
      ready: false,
      data: {
        status: 'UP',
        ready: false,
        models_loaded: false,
        loaded_models_count: 0,
        active_horizons: [],
        version: '1.0.0',
        uptime_seconds: 2.5,
      },
      error: null,
    }));

    try {
      const res = await request(app).get('/api/health');
      assert.equal(res.status, 200);
      assert.equal(res.body.data.dependencies.mlService, 'CONNECTED');
      assert.equal(res.body.data.mlReadiness.ready, false);
      assert.ok(
        Array.isArray(res.body.data.issues) &&
          res.body.data.issues.some((msg) => msg.includes('active inference models are not loaded'))
      );
    } finally {
      mock.mock.restore();
    }
  });

  test('GET /non-existent-endpoint should return 404 NOT_FOUND', async () => {
    const res = await request(app).get('/api/undefined-endpoint-for-testing');
    assert.equal(res.status, 404);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });
});
