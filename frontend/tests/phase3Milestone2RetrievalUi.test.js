import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  searchNewsApi,
  getStockEvidenceApi,
  getRetrievalTelemetryApi,
  recomputeContextualSentimentApi,
} from '../src/services/api.js';
import { getSentimentMeta } from '../src/utils/sentiment.js';

describe('Phase 3 Milestone 2: Contextual Sentiment & Grounded Retrieval UI Contracts', () => {
  test('1. Exports M2 search, evidence, monitoring, and recompute API helpers', () => {
    assert.equal(typeof searchNewsApi, 'function');
    assert.equal(typeof getStockEvidenceApi, 'function');
    assert.equal(typeof getRetrievalTelemetryApi, 'function');
    assert.equal(typeof recomputeContextualSentimentApi, 'function');
  });

  test('2. getSentimentMeta handles both legacy (BULLISH/BEARISH) and canonical (POSITIVE/NEGATIVE) labels', () => {
    assert.equal(getSentimentMeta('POSITIVE').variant, 'bullish');
    assert.equal(getSentimentMeta('BULLISH').variant, 'bullish');
    assert.equal(getSentimentMeta('NEGATIVE').variant, 'bearish');
    assert.equal(getSentimentMeta('BEARISH').variant, 'bearish');
    assert.equal(getSentimentMeta('NEUTRAL').variant, 'neutral');
  });
});
