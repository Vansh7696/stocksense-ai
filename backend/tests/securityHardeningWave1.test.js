/**
 * StockSense AI — Phase 5.2 Wave 1 Security Hardening Tests
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import app from '../src/app.js';
import { createMetricsAccessMiddleware } from '../src/routes/metrics.routes.js';
import { AppError } from '../src/middleware/errorHandler.js';
import {
  getWhitelistedOrigins,
  generateCsrfToken,
  CSRF_COOKIE_NAME,
  csrfProtection,
} from '../src/middleware/csrf.js';
import {
  createRedisRetryStrategy,
  buildRedisClientOptions,
  attachRedisLifecycleHandlers,
} from '../src/config/redis.js';
import { getQueueConnectionOptions } from '../src/queues/connection.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

describe('Phase 5.2 Wave 1 Security Hardening', () => {
  describe('Task 1: CSRF Localhost Origin Restrictions', () => {
    it('restricts hardcoded localhost origins to non-production environments', () => {
      const prodOrigins = getWhitelistedOrigins('production', 'https://app.stocksense.ai');
      assert.equal(prodOrigins.has('https://app.stocksense.ai'), true);
      assert.equal(prodOrigins.has('https://stocksense.ai'), true);
      assert.equal(prodOrigins.has('http://localhost:5173'), false);
      assert.equal(prodOrigins.has('http://localhost:5001'), false);

      const devOrigins = getWhitelistedOrigins('development', '');
      assert.equal(devOrigins.has('http://localhost:5173'), true);
      assert.equal(devOrigins.has('http://localhost:5001'), true);

      const testOrigins = getWhitelistedOrigins('test', '');
      assert.equal(testOrigins.has('http://localhost:5173'), true);
      assert.equal(testOrigins.has('http://localhost:5001'), true);
    });

    it('never adds wildcard CORS entries into the origin whitelist', () => {
      const prodOrigins = getWhitelistedOrigins('production', '*, https://app.stocksense.ai');
      assert.equal(prodOrigins.has('*'), false);
      assert.equal(prodOrigins.has('https://app.stocksense.ai'), true);
    });

    it('validates double-submit CSRF token + Origin enforcement using default test origins', () => {
      const { rawToken, cookieValue } = generateCsrfToken();
      let nextErr = null;
      const req = {
        method: 'POST',
        headers: {
          origin: 'http://localhost:5173',
          'x-csrf-token': rawToken,
        },
        cookies: {
          stocksense_access_token: 'cookie-jwt',
          [CSRF_COOKIE_NAME]: cookieValue,
        },
      };
      csrfProtection(req, {}, (err) => {
        nextErr = err || null;
      });
      assert.equal(nextErr, null);
    });
  });

  describe('Task 2: Nginx CSP Google Fonts Alignment', () => {
    it('allows Google Fonts style-src and font-src in production and frontend nginx configs', () => {
      const prodConf = fs.readFileSync(
        path.join(repoRoot, 'deploy/nginx/stocksense_production.conf'),
        'utf8'
      );
      const frontendConf = fs.readFileSync(
        path.join(repoRoot, 'frontend/nginx.conf'),
        'utf8'
      );

      for (const [label, conf] of [
        ['stocksense_production.conf', prodConf],
        ['frontend/nginx.conf', frontendConf],
      ]) {
        const cspMatches = conf.match(/Content-Security-Policy\s+"([^"]+)"/g) || [];
        assert.ok(cspMatches.length >= 2, `${label} should preserve CSP in both server and index.html location`);
        for (const cspLine of cspMatches) {
          assert.match(cspLine, /style-src[^;]*https:\/\/fonts\.googleapis\.com/, `${label}: style-src missing Google Fonts`);
          assert.match(cspLine, /font-src[^;]*https:\/\/fonts\.gstatic\.com/, `${label}: font-src missing Google Fonts`);
        }
      }
    });
  });

  describe('Task 3: Redis Bounded Exponential Backoff', () => {
    it('uses bounded exponential backoff without giving up in production/development', () => {
      const prodStrategy = createRedisRetryStrategy({
        env: 'production',
        baseDelayMs: 200,
        maxDelayMs: 30_000,
        randomFn: () => 0.5,
      });

      const d1 = prodStrategy(1);
      const d2 = prodStrategy(2);
      const d5 = prodStrategy(5);
      const d20 = prodStrategy(20);
      const d100 = prodStrategy(100);

      assert.ok(d1 >= 200 && d1 <= 250, `Expected attempt 1 delay in [200,250], got ${d1}`);
      assert.ok(d2 >= 400 && d2 <= 500, `Expected attempt 2 delay in [400,500], got ${d2}`);
      assert.ok(d5 > d2 && d5 <= 30_000, `Expected exponential growth at attempt 5, got ${d5}`);
      assert.equal(d20, 30_000);
      assert.equal(d100, 30_000);
    });

    it('caps retries in test mode so offline unit tests fail fast', () => {
      const testStrategy = createRedisRetryStrategy({ env: 'test', maxTestRetries: 3 });
      assert.equal(testStrategy(1), 100);
      assert.equal(testStrategy(3), 300);
      assert.equal(testStrategy(4), null);
    });

    it('supports REDIS_PASSWORD fallback and sets ready state only on ready event', () => {
      const splitOpts = buildRedisClientOptions('redis://redis-cluster.internal:6379', 'SplitSecret123', 'production');
      assert.equal(splitOpts.password, 'SplitSecret123');

      const embeddedOpts = buildRedisClientOptions('redis://:EmbeddedSecret@redis-cluster.internal:6379', 'SplitSecret123', 'production');
      assert.equal(embeddedOpts.password, undefined);

      const emitter = new EventEmitter();
      let readyState = false;
      attachRedisLifecycleHandlers(emitter, (ready) => {
        readyState = ready;
      }, 'test');

      emitter.emit('connect');
      assert.equal(readyState, false, 'connect alone before AUTH/READY must not report ready');

      emitter.emit('ready');
      assert.equal(readyState, true);

      emitter.emit('close');
      assert.equal(readyState, false);

      emitter.emit('ready');
      emitter.emit('error', new Error('NOAUTH'));
      assert.equal(readyState, false);
    });

    it('attaches retryStrategy while preserving BullMQ maxRetriesPerRequest: null', () => {
      const queueOpts = getQueueConnectionOptions();
      assert.equal(queueOpts.maxRetriesPerRequest, null);
      assert.equal(typeof queueOpts.retryStrategy, 'function');
    });
  });

  describe('Task 4: Metrics Endpoint Protection', () => {
    it('blocks invalid METRICS_AUTH_TOKEN and keeps /api/health accessible', async () => {
      const prevToken = process.env.METRICS_AUTH_TOKEN;
      process.env.METRICS_AUTH_TOKEN = 'valid_metrics_token_at_least_32_characters_long';
      try {
        const badMetrics = await request(app)
          .get('/metrics')
          .set('Authorization', 'Bearer wrong-token');
        assert.equal(badMetrics.status, 401);

        const badHeaderMetrics = await request(app)
          .get('/api/metrics/json')
          .set('X-Metrics-Token', 'wrong-token');
        assert.equal(badHeaderMetrics.status, 401);

        const healthRes = await request(app).get('/api/health');
        assert.notEqual(healthRes.status, 401);
        assert.notEqual(healthRes.status, 403);
      } finally {
        if (prevToken === undefined) {
          delete process.env.METRICS_AUTH_TOKEN;
        } else {
          process.env.METRICS_AUTH_TOKEN = prevToken;
        }
      }
    });

    it('enforces ADMIN role check and rejects USER role when METRICS_AUTH_TOKEN is absent', async () => {
      const prevToken = process.env.METRICS_AUTH_TOKEN;
      delete process.env.METRICS_AUTH_TOKEN;

      const makeRoleGuard = (allowedRole) => (req, _res, next) => {
        if (req.user?.role !== allowedRole) {
          return next(new AppError('Access denied: insufficient role permissions.', 403, 'FORBIDDEN'));
        }
        return next();
      };

      const userMiddleware = createMetricsAccessMiddleware({
        authMiddleware: (req, _res, next) => {
          req.user = { id: 'u1', role: 'USER' };
          next();
        },
        adminMiddleware: makeRoleGuard('ADMIN'),
      });

      const adminMiddleware = createMetricsAccessMiddleware({
        authMiddleware: (req, _res, next) => {
          req.user = { id: 'a1', role: 'ADMIN' };
          next();
        },
        adminMiddleware: makeRoleGuard('ADMIN'),
      });

      try {
        let userErr = null;
        await userMiddleware({ headers: {} }, {}, (err) => {
          userErr = err || null;
        });
        assert.equal(userErr?.statusCode, 403);
        assert.equal(userErr?.code, 'FORBIDDEN');

        let adminErr = null;
        let adminCalled = false;
        await adminMiddleware({ headers: {} }, {}, (err) => {
          adminErr = err || null;
          adminCalled = true;
        });
        assert.equal(adminErr, null);
        assert.equal(adminCalled, true);
      } finally {
        if (prevToken !== undefined) {
          process.env.METRICS_AUTH_TOKEN = prevToken;
        }
      }
    });

    it('blocks /metrics, /api/metrics/json, trailing slashes, and mixed-case variants at Nginx configs', () => {
      const nginxRegex = new RegExp('^/(api/)?metrics(/json)?/?$', 'i');
      const blockedPaths = [
        '/metrics',
        '/metrics/',
        '/api/metrics',
        '/api/metrics/',
        '/api/metrics/json',
        '/api/metrics/json/',
        '/API/METRICS/JSON',
        '/Api/Metrics/',
      ];
      for (const testPath of blockedPaths) {
        assert.equal(nginxRegex.test(testPath), true, `Expected Nginx regex to block ${testPath}`);
      }
      assert.equal(nginxRegex.test('/api/health'), false);
      assert.equal(nginxRegex.test('/api/stocks'), false);

      for (const relPath of ['deploy/nginx/stocksense_production.conf', 'frontend/nginx.conf']) {
        const conf = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
        assert.match(conf, /location\s+~\*\s+\^\/\(api\/\)\?metrics\(\/json\)\?\/\?\$/, `${relPath} missing case-insensitive trailing-slash metrics block rule`);
        assert.match(conf, /return 403;/, `${relPath} missing 403 block for metrics`);
      }
    });
  });

  describe('Task 5: Worker Fail-Closed Startup Validation', () => {
    it('exits non-zero when START_WORKER=true boots in production with invalid env config', () => {
      const workerPath = path.join(repoRoot, 'backend/src/workers/workerRunner.js');
      const result = spawnSync(process.execPath, [workerPath], {
        env: {
          ...process.env,
          START_WORKER: 'true',
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://prod_user:StrongPass99@db-cluster.internal:5432/stocksense_db',
          ALLOW_INSECURE_INTERNAL_DB_SSL: 'true',
          REDIS_URL: 'rediss://:StrongRedisPass99@redis-cluster.internal:6379',
          JWT_SECRET: '48b84bff11fcd4ce330072752d8cc2159f886567418ca6d4742ce6427dc2bf25',
          APP_ENCRYPTION_KEY: '61f46d549d73155d7467f219a8c4bcd413bddcdfb925f1475914ab039e9d5bd1',
          CSRF_SECRET: 'csrf_secret_high_entropy_32_character_signing_key_production!',
          CORS_ORIGIN: 'https://stocksense.ai',
        },
        encoding: 'utf8',
        timeout: 10000,
      });

      assert.equal(result.status, 1);
      const combinedOutput = `${result.stdout || ''}\n${result.stderr || ''}`;
      assert.match(combinedOutput, /Fatal worker startup configuration error/i);
    });
  });
});
