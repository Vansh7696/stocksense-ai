import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  getAlertNotificationsApi,
  markNotificationReadApi,
  markAllNotificationsReadApi,
} from '../src/services/api.js';

describe('Phase 2 Milestone 5: Notification Center UI Contracts', () => {
  test('1. Exports notification inbox listing, mark-read, and mark-all-read helpers', () => {
    assert.equal(typeof getAlertNotificationsApi, 'function');
    assert.equal(typeof markNotificationReadApi, 'function');
    assert.equal(typeof markAllNotificationsReadApi, 'function');
  });
});
