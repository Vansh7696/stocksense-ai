import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  getUpstoxStartUrl,
  getUpstoxStatusApi,
  disconnectUpstoxApi,
  getUserSessionsApi,
  revokeUserSessionApi,
  getAdminDriftTelemetryApi,
  getAdminSystemSummaryApi,
} from '../src/services/api.js';

describe('Phase 2 Milestone 1: Settings, Upstox, Session & Admin Telemetry API Contracts', () => {
  test('1. Exports Upstox OAuth, session management, and admin telemetry helpers', () => {
    assert.equal(typeof getUpstoxStartUrl, 'function');
    assert.equal(typeof getUpstoxStatusApi, 'function');
    assert.equal(typeof disconnectUpstoxApi, 'function');
    assert.equal(typeof getUserSessionsApi, 'function');
    assert.equal(typeof revokeUserSessionApi, 'function');
    assert.equal(typeof getAdminDriftTelemetryApi, 'function');
    assert.equal(typeof getAdminSystemSummaryApi, 'function');
  });

  test('2. getUpstoxStartUrl builds the backend OAuth initiation URL', () => {
    const startUrl = getUpstoxStartUrl();
    assert.ok(startUrl.endsWith('/auth/upstox/start'));
  });
});
