/**
 * Phase 6 Frontend Unit Tests: Broker Auth vs Market-Data Freshness Header Statuses
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveUpstoxAuthBadge,
  resolveMarketDataFreshnessBadge,
} from '../src/utils/marketStatus.js';

describe('Phase 6: Frontend Header Auth & Data-Freshness Status Logic', () => {
  test('1. resolveUpstoxAuthBadge distinguishes Connected, Not configured, and Auth error states', () => {
    const connected = resolveUpstoxAuthBadge({
      active: true,
      configured: true,
      authStatus: 'CONNECTED',
      reason: 'Active (Static Override)',
    });
    assert.equal(connected.state, 'CONNECTED');
    assert.equal(connected.label, 'UPSTOX: CONNECTED');
    assert.equal(connected.variant, 'success');

    const notConfigured = resolveUpstoxAuthBadge({
      active: false,
      configured: false,
      authStatus: 'NOT_CONFIGURED',
    });
    assert.equal(notConfigured.state, 'NOT_CONFIGURED');
    assert.equal(notConfigured.label, 'UPSTOX: NOT CONFIGURED');
    assert.equal(notConfigured.variant, 'warning');

    const authError = resolveUpstoxAuthBadge({
      active: false,
      configured: true,
      authStatus: 'AUTH_ERROR',
      reason: 'Daily token expired at 03:30 AM IST',
    });
    assert.equal(authError.state, 'AUTH_ERROR');
    assert.equal(authError.label, 'UPSTOX: AUTH ERROR');
    assert.equal(authError.variant, 'danger');
  });

  test('2. resolveMarketDataFreshnessBadge renders Current, Stale, Synchronizing, and Unavailable accurately', () => {
    const current = resolveMarketDataFreshnessBadge({
      status: 'CURRENT',
      latestCandleTimestamp: '2026-11-30T18:30:00.000Z', // 01 Dec 2026 IST
      latestCandleDate: '2026-12-01',
      expectedTradingDay: '2026-12-01',
      lastSyncedAt: '2026-12-02T06:46:16.000Z',
      lastSyncStatus: 'SUCCESS',
      dataSource: 'UPSTOX',
      isSynchronizing: false,
    });
    assert.equal(current.state, 'CURRENT');
    assert.equal(current.variant, 'success');
    assert.match(current.label, /DATA: CURRENT.*01 Dec 2026/);
    assert.match(current.title, /Latest EOD candle: 01 Dec 2026/);

    const stale = resolveMarketDataFreshnessBadge({
      status: 'STALE',
      latestCandleTimestamp: '2026-11-08T18:30:00.000Z', // 09 Nov 2026 IST
      latestCandleDate: '2026-11-09',
      expectedTradingDay: '2026-12-01',
      lastSyncedAt: '2026-11-10T10:37:03.000Z',
      lastSyncStatus: 'SUCCESS',
    });
    assert.equal(stale.state, 'STALE');
    assert.equal(stale.variant, 'warning');
    assert.match(stale.label, /DATA: STALE.*09 Nov 2026/);
    assert.match(stale.title, /Expected completed session: 01 Dec 2026/);

    const syncing = resolveMarketDataFreshnessBadge({
      status: 'SYNCHRONIZING',
      latestCandleTimestamp: '2026-11-30T18:30:00.000Z',
      isSynchronizing: true,
    });
    assert.equal(syncing.state, 'SYNCHRONIZING');
    assert.equal(syncing.label, 'DATA: SYNCING');
    assert.equal(syncing.variant, 'info');

    const unavailable = resolveMarketDataFreshnessBadge({
      status: 'UNAVAILABLE',
      latestCandleTimestamp: null,
    });
    assert.equal(unavailable.state, 'UNAVAILABLE');
    assert.equal(unavailable.label, 'DATA: UNAVAILABLE');
    assert.equal(unavailable.variant, 'danger');
  });

  test('3. Active Upstox token NEVER masks stale database state', () => {
    const auth = resolveUpstoxAuthBadge({ active: true, configured: true, authStatus: 'CONNECTED' });
    const freshness = resolveMarketDataFreshnessBadge({
      status: 'STALE',
      latestCandleTimestamp: '2026-11-08T18:30:00.000Z',
      expectedTradingDay: '2026-12-02',
    });
    assert.equal(auth.state, 'CONNECTED');
    assert.equal(freshness.state, 'STALE');
  });
});
