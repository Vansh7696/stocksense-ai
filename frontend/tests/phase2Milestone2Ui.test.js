import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  getRecommendationsApi,
  getStockRecommendationApi,
  generateStockRecommendationApi,
} from '../src/services/api.js';

describe('Phase 2 Milestone 2: Explainable Recommendations UI API Contracts', () => {
  test('1. Exports recommendation listing, stock synthesis, and on-demand refresh helpers', () => {
    assert.equal(typeof getRecommendationsApi, 'function');
    assert.equal(typeof getStockRecommendationApi, 'function');
    assert.equal(typeof generateStockRecommendationApi, 'function');
  });
});
