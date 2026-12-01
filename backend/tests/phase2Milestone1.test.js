/**
 * Phase 2 Milestone 1 Integration Tests
 * Covers: RBAC enforcement (requireRole), read-only drift & admin telemetry routes,
 * user session listing/revocation & ownership isolation, and CSRF enforcement.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import crypto from 'node:crypto';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import { config } from '../src/config/index.js';
import mlClientService from '../src/services/mlClient.service.js';
import { generateAccessToken } from '../src/services/auth.service.js';

describe('Phase 2 Milestone 1: RBAC, Drift Telemetry & Session Management', () => {
  const runSuffix = crypto.randomBytes(4).toString('hex');
  const standardEmail = `p2m1-user-${runSuffix}@stocksense.test`;
  const adminEmail = `p2m1-admin-${runSuffix}@stocksense.test`;

  let standardUser;
  let adminUser;
  let userSession1;
  let userSession2;
  let adminSession;
  let userJwt;
  let adminJwt;

  before(async () => {
    standardUser = await prisma.user.create({
      data: {
        email: standardEmail,
        passwordHash: 'not-a-real-login-hash',
        fullName: 'Phase2 Standard User',
        role: 'USER',
        isActive: true,
      },
    });

    adminUser = await prisma.user.create({
      data: {
        email: adminEmail,
        passwordHash: 'not-a-real-login-hash',
        fullName: 'Phase2 Admin User',
        role: 'ADMIN',
        isActive: true,
      },
    });

    const idleExpiresAt = new Date(Date.now() + 3600 * 1000);
    const absoluteExpiresAt = new Date(Date.now() + 24 * 3600 * 1000);

    userSession1 = await prisma.userSession.create({
      data: {
        userId: standardUser.id,
        userAgent: 'Phase2TestBrowser/1.0',
        ipAddress: '127.0.0.1',
        idleExpiresAt,
        absoluteExpiresAt,
      },
    });

    userSession2 = await prisma.userSession.create({
      data: {
        userId: standardUser.id,
        userAgent: 'Phase2MobileApp/2.0',
        ipAddress: '127.0.0.2',
        idleExpiresAt,
        absoluteExpiresAt,
      },
    });

    adminSession = await prisma.userSession.create({
      data: {
        userId: adminUser.id,
        userAgent: 'Phase2AdminConsole/1.0',
        ipAddress: '127.0.0.3',
        idleExpiresAt,
        absoluteExpiresAt,
      },
    });

    userJwt = generateAccessToken(standardUser, userSession1.id);
    adminJwt = generateAccessToken(adminUser, adminSession.id);
  });

  after(async () => {
    await prisma.user.deleteMany({
      where: {
        id: {
          in: [standardUser?.id, adminUser?.id].filter(Boolean),
        },
      },
    });
  });

  test('1. Admin monitoring routes reject unauthenticated users with 401', async () => {
    const res1 = await request(app).get('/api/admin/monitoring/drift');
    assert.equal(res1.status, 401);

    const res2 = await request(app).get('/api/admin/system/summary');
    assert.equal(res2.status, 401);
  });

  test('2. Admin monitoring routes reject non-ADMIN users and resist header/token role spoofing', async () => {
    const resUser = await request(app)
      .get('/api/admin/monitoring/drift')
      .set('Authorization', `Bearer ${userJwt}`)
      .set('X-User-Role', 'ADMIN');
    assert.equal(resUser.status, 403);
    assert.equal(resUser.body.error.code, 'FORBIDDEN');

    const resSummary = await request(app)
      .get('/api/admin/system/summary')
      .set('Authorization', `Bearer ${userJwt}`);
    assert.equal(resSummary.status, 403);

    // Forged JWT claiming ADMIN for a non-existent DB user must fail closed
    const forgedJwt = jwt.sign(
      { sub: '00000000-0000-4000-8000-000000000999', role: 'ADMIN' },
      config.jwt.secret,
      { expiresIn: '5m' }
    );
    const resForged = await request(app)
      .get('/api/admin/monitoring/drift')
      .set('Authorization', `Bearer ${forgedJwt}`);
    assert.equal(resForged.status, 403);
  });

  test('3. Admin monitoring routes succeed for verified ADMIN users and preserve 503 on legacy ingest', async () => {
    const origGetDrift = mlClientService.getDriftStatus;
    const origGetModels = mlClientService.getActiveModels;

    mlClientService.getDriftStatus = async () => ({
      status: 'success',
      drift_telemetry: {
        rsi_14: { psi: 0.04, status: 'STABLE' },
      },
    });
    mlClientService.getActiveModels = async () => ({
      champions: { 1: { model_id: 'lightgbm_h1' } },
    });

    try {
      const driftRes = await request(app)
        .get('/api/admin/monitoring/drift')
        .set('Authorization', `Bearer ${adminJwt}`);

      assert.equal(driftRes.status, 200);
      assert.equal(driftRes.body.success, true);
      assert.equal(driftRes.body.data.monitoringStatus, 'ACTIVE');
      assert.equal(driftRes.body.data.monitoredFeatureCount, 1);
      assert.equal(driftRes.body.data.driftTelemetry.rsi_14.status, 'STABLE');
      assert.match(driftRes.headers['cache-control'], /no-store/);

      const summaryRes = await request(app)
        .get('/api/admin/system/summary')
        .set('Authorization', `Bearer ${adminJwt}`);

      assert.equal(summaryRes.status, 200);
      assert.equal(summaryRes.body.data.database.status, 'CONNECTED');
      assert.equal(summaryRes.body.data.mlService.status, 'AVAILABLE');

      // Legacy admin ingest endpoint MUST remain 503 ADMIN_API_DISABLED
      const ingestRes = await request(app)
        .post('/api/admin/instruments/ingest')
        .set('Authorization', `Bearer ${adminJwt}`);
      assert.equal(ingestRes.status, 503);
      assert.equal(ingestRes.body.error.code, 'ADMIN_API_DISABLED');
    } finally {
      mlClientService.getDriftStatus = origGetDrift;
      mlClientService.getActiveModels = origGetModels;
    }
  });

  test('4. GET /api/auth/sessions lists own active sessions with isCurrent flag and excludes others', async () => {
    const res = await request(app)
      .get('/api/auth/sessions')
      .set('Authorization', `Bearer ${userJwt}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.count, 2);

    const ids = res.body.data.sessions.map((s) => s.id);
    assert.ok(ids.includes(userSession1.id));
    assert.ok(ids.includes(userSession2.id));
    assert.ok(!ids.includes(adminSession.id));

    const current = res.body.data.sessions.find((s) => s.id === userSession1.id);
    const other = res.body.data.sessions.find((s) => s.id === userSession2.id);
    assert.equal(current.isCurrent, true);
    assert.equal(other.isCurrent, false);
  });

  test('5. DELETE /api/auth/sessions/:sessionId enforces cookie CSRF, ownership, and authoritative revocation', async () => {
    const origin = config.cors?.origin || 'http://localhost:5173';

    // Cookie-authenticated state change without CSRF token MUST be rejected with 403
    const resNoCsrf = await request(app)
      .delete(`/api/auth/sessions/${userSession2.id}`)
      .set('Origin', origin)
      .set('Cookie', [`stocksense_access_token=${userJwt}`]);
    assert.equal(resNoCsrf.status, 403);
    assert.equal(resNoCsrf.body.error.code, 'MISSING_CSRF_TOKEN');

    // Fetch valid CSRF cookie + token
    const csrfRes = await request(app).get('/api/auth/csrf');
    const csrfCookie = csrfRes.headers['set-cookie'];
    const csrfToken = csrfRes.body.data.csrfToken;

    // Cross-user revocation must return 404 SESSION_NOT_FOUND
    const resForeign = await request(app)
      .delete(`/api/auth/sessions/${adminSession.id}`)
      .set('Origin', origin)
      .set('Authorization', `Bearer ${userJwt}`)
      .set('Cookie', csrfCookie)
      .set('X-CSRF-Token', csrfToken);
    assert.equal(resForeign.status, 404);
    assert.equal(resForeign.body.error.code, 'SESSION_NOT_FOUND');

    // Own secondary session revocation succeeds and rejects future use
    const resOwn = await request(app)
      .delete(`/api/auth/sessions/${userSession2.id}`)
      .set('Origin', origin)
      .set('Authorization', `Bearer ${userJwt}`)
      .set('Cookie', [`stocksense_access_token=${userJwt}`, ...csrfCookie])
      .set('X-CSRF-Token', csrfToken);
    assert.equal(resOwn.status, 200);
    assert.equal(resOwn.body.data.revoked, true);

    const revokedToken = generateAccessToken(standardUser, userSession2.id);
    const resRevokedUse = await request(app)
      .get('/api/auth/sessions')
      .set('Authorization', `Bearer ${revokedToken}`);
    assert.equal(resRevokedUse.status, 401);
    assert.equal(resRevokedUse.body.error.code, 'SESSION_REVOKED');
  });
});
