import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  getNewsFeedApi,
  syncNewsFeedsApi,
  getStockFundamentalsApi,
  getStockCorporateActionsApi,
} from '../src/services/api.js';

describe('Phase 2 Milestone 4: News, Fundamentals & Corporate Actions UI Contracts', () => {
  test('1. Exports news feed, RSS sync, stock fundamentals, and corporate actions helpers', () => {
    assert.equal(typeof getNewsFeedApi, 'function');
    assert.equal(typeof syncNewsFeedsApi, 'function');
    assert.equal(typeof getStockFundamentalsApi, 'function');
    assert.equal(typeof getStockCorporateActionsApi, 'function');
  });
});
