/**
 * Phase 2 Milestone 2 Integration & Unit Tests
 * Covers Unified Explainable Recommendation Engine:
 * - Deterministic synthesis (BUY / HOLD / SELL / NO_SIGNAL)
 * - Contradiction resolution & confidence penalties
 * - Staleness & warmup gating (respecting quarantine maxServeDate)
 * - PostgreSQL Recommendation persistence, cache hit/refresh, and list endpoint
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import { config } from '../src/config/index.js';
import mlClientService from '../src/services/mlClient.service.js';
import recommendationService from '../src/services/recommendation.service.js';

function makeCandles(count, endDate = new Date()) {
  const arr = [];
  const startMs = endDate.getTime() - (count - 1) * 24 * 60 * 60 * 1000;
  for (let i = 0; i < count; i += 1) {
    arr.push({
      timestamp: new Date(startMs + i * 24 * 60 * 60 * 1000),
      open: 2400 + i * 0.5,
      high: 2415 + i * 0.5,
      low: 2390 + i * 0.5,
      close: 2408 + i * 0.5,
      volume: 1200000n,
    });
  }
  return arr;
}

describe('Phase 2 Milestone 2: Unified Explainable Recommendation Engine', () => {
  let authJwt = '';
  let relianceStock = null;

  before(async () => {
    authJwt = jwt.sign(
      { sub: '11111111-2222-4333-8444-555555555555', email: 'rec.tester@stocksense.test', role: 'USER' },
      config.jwt.secret,
      { expiresIn: '1h' }
    );
    relianceStock = await prisma.stock.findFirst({
      where: { symbol: 'RELIANCE' },
      include: { exchange: true },
    });
  });

  after(async () => {
    if (relianceStock) {
      await prisma.recommendation.deleteMany({
        where: { stockId: relianceStock.id },
      });
    }
  });

  test('1. Synthesizes BUY when aligned bullish ML, patterns, and indicators are fresh', () => {
    const now = new Date('2026-07-12T10:00:00.000Z');
    const candles = makeCandles(210, new Date('2026-07-12T09:15:00.000Z'));

    const res = recommendationService.synthesizeRecommendation({
      symbol: 'RELIANCE',
      horizon: 1,
      candles,
      latestTimestamp: '2026-07-12T09:15:00.000Z',
      mlPrediction: {
        predictions: {
          1: {
            horizon: 1,
            predicted_class: 2,
            predicted_label: 'UP',
            confidence: 0.78,
            probabilities: { DOWN: 0.08, NEUTRAL: 0.14, UP: 0.78 },
            model_id: 'lightgbm_h1',
            artifact_sha256: 'abc12345deadbeef',
            attributions: [{ feature: 'rsi_14', value: 58.2, contribution: 0.24, direction: 'BULLISH' }],
          },
        },
      },
      patterns: { stance: 'BULLISH', technical_score: 65, patterns: [{ name: 'Bullish Engulfing' }] },
      indicators: { latest: { rsi: 58.2 } },
      sentimentSummary: null,
      referenceNow: now,
    });

    assert.equal(res.action, 'BUY');
    assert.ok(res.confidence >= 0.55);
    assert.ok(res.compositeScore >= 0.16);
    assert.equal(res.contradictions.length, 0);
    assert.equal(res.dataFreshness, 'FRESH');
    assert.equal(res.factorsSnapshot.sentiment.status, 'UNAVAILABLE');
  });

  test('2. Resolves ML vs Pattern and RSI contradictions by downgrading action & penalizing confidence', () => {
    const now = new Date('2026-07-12T10:00:00.000Z');
    const candles = makeCandles(210, new Date('2026-07-12T09:15:00.000Z'));

    const holdRes = recommendationService.synthesizeRecommendation({
      symbol: 'RELIANCE',
      horizon: 1,
      candles,
      latestTimestamp: '2026-07-12T09:15:00.000Z',
      mlPrediction: {
        predictions: {
          1: {
            horizon: 1,
            predicted_class: 2,
            predicted_label: 'UP',
            confidence: 0.72,
            probabilities: { DOWN: 0.12, NEUTRAL: 0.16, UP: 0.72 },
            model_id: 'lightgbm_h1',
          },
        },
      },
      patterns: { stance: 'BEARISH', technical_score: -60, patterns: [{ name: 'Shooting Star' }] },
      indicators: { latest: { rsi: 62.0 } },
      referenceNow: now,
    });

    assert.equal(holdRes.action, 'HOLD');
    assert.ok(holdRes.contradictions.some((c) => c.code === 'ML_VS_PATTERN'));

    // Adding extreme overbought RSI drives dual conflict confidence below 0.35 -> NO_SIGNAL
    const dualRes = recommendationService.synthesizeRecommendation({
      symbol: 'RELIANCE',
      horizon: 1,
      candles,
      latestTimestamp: '2026-07-12T09:15:00.000Z',
      mlPrediction: {
        predictions: {
          1: {
            horizon: 1,
            predicted_class: 2,
            predicted_label: 'UP',
            confidence: 0.72,
            probabilities: { DOWN: 0.12, NEUTRAL: 0.16, UP: 0.72 },
            model_id: 'lightgbm_h1',
          },
        },
      },
      patterns: { stance: 'BEARISH', technical_score: -60, patterns: [{ name: 'Shooting Star' }] },
      indicators: { latest: { rsi: 78.5 } },
      referenceNow: now,
    });

    assert.equal(dualRes.action, 'NO_SIGNAL');
    assert.ok(dualRes.contradictions.some((c) => c.code === 'ML_VS_PATTERN'));
    assert.ok(dualRes.contradictions.some((c) => c.code === 'RSI_EXTREME_OVERBOUGHT'));
  });

  test('3. Rejects stale or insufficient candle history with NO_SIGNAL without invoking ML', () => {
    const now = new Date('2026-07-12T10:00:00.000Z');
    const staleCandles = makeCandles(210, new Date('2026-06-01T09:15:00.000Z'));

    const staleRes = recommendationService.synthesizeRecommendation({
      symbol: 'RELIANCE',
      horizon: 1,
      candles: staleCandles,
      latestTimestamp: '2026-06-01T09:15:00.000Z',
      referenceNow: now,
    });
    assert.equal(staleRes.action, 'NO_SIGNAL');
    assert.equal(staleRes.dataFreshness, 'STALE');
    assert.equal(staleRes.contradictions[0].code, 'STALE_DATA');

    const shortCandles = makeCandles(45, new Date('2026-07-12T09:15:00.000Z'));
    const shortRes = recommendationService.synthesizeRecommendation({
      symbol: 'RELIANCE',
      horizon: 1,
      candles: shortCandles,
      latestTimestamp: '2026-07-12T09:15:00.000Z',
      referenceNow: now,
    });
    assert.equal(shortRes.action, 'NO_SIGNAL');
    assert.equal(shortRes.dataFreshness, 'INSUFFICIENT_HISTORY');
    assert.equal(shortRes.contradictions[0].code, 'INSUFFICIENT_CANDLES');
  });

  test('4. Rejects unauthenticated API access with 401', async () => {
    const res1 = await request(app).get('/api/recommendations');
    assert.equal(res1.status, 401);

    const stockId = relianceStock?.id || 'RELIANCE';
    const res2 = await request(app).get(`/api/stocks/${stockId}/recommendation`);
    assert.equal(res2.status, 401);
  });

  test('5. GET /api/stocks/:id/recommendation persists to PostgreSQL, caches, and lists via /api/recommendations', async (t) => {
    if (!relianceStock) {
      t.skip('Seeded RELIANCE stock missing');
      return;
    }

    await prisma.recommendation.deleteMany({ where: { stockId: relianceStock.id } });

    const origFindMany = prisma.historicalPrice.findMany;
    const origPredict = mlClientService.predictMultiHorizon;
    const origPatterns = mlClientService.analyzeTechnicalPatterns;
    const origIndicators = mlClientService.computeIndicators;
    const origSentiment = mlClientService.getSentimentSummary;

    const now = new Date();
    const freshCandlesDesc = makeCandles(210, now).reverse();

    prisma.historicalPrice.findMany = async () => freshCandlesDesc;
    mlClientService.predictMultiHorizon = async () => ({
      predictions: {
        1: {
          horizon: 1,
          predicted_class: 2,
          predicted_label: 'UP',
          confidence: 0.79,
          probabilities: { DOWN: 0.08, NEUTRAL: 0.13, UP: 0.79 },
          model_id: 'lightgbm_h1',
          artifact_sha256: 'deadbeef1234',
          attributions: [{ feature: 'macd_histogram', value: 1.85, contribution: 0.31, direction: 'BULLISH' }],
        },
      },
    });
    mlClientService.analyzeTechnicalPatterns = async () => ({
      stance: 'BULLISH',
      technical_score: 55,
      patterns: [{ name: 'Hammer' }],
    });
    mlClientService.computeIndicators = async () => ({
      latest: { rsi: 56.4 },
    });
    mlClientService.getSentimentSummary = async () => ({
      sample_count: 0,
      status: 'UNAVAILABLE',
      is_synthetic: false,
    });

    try {
      const res1 = await request(app)
        .get(`/api/stocks/${relianceStock.id}/recommendation?horizon=1`)
        .set('Authorization', `Bearer ${authJwt}`);

      assert.equal(res1.status, 200);
      assert.equal(res1.body.success, true);
      assert.equal(res1.body.meta.cached, false);
      assert.equal(res1.body.data.action, 'BUY');
      assert.equal(res1.body.data.symbol, 'RELIANCE');
      assert.equal(res1.body.data.horizon, 1);

      // Repeat call hits persisted PostgreSQL Recommendation record
      const res2 = await request(app)
        .get(`/api/stocks/${relianceStock.id}/recommendation?horizon=1`)
        .set('Authorization', `Bearer ${authJwt}`);
      assert.equal(res2.status, 200);
      assert.equal(res2.body.meta.cached, true);
      assert.equal(res2.body.data.id, res1.body.data.id);

      // Force refresh creates updated recommendation record
      const resRefresh = await request(app)
        .post(`/api/recommendations/${relianceStock.id}/generate`)
        .set('Authorization', `Bearer ${authJwt}`)
        .send({ horizon: 1 });
      assert.equal(resRefresh.status, 200);
      assert.equal(resRefresh.body.meta.cached, false);
      assert.notEqual(resRefresh.body.data.id, res1.body.data.id);

      // List latest recommendations across covered stocks
      const listRes = await request(app)
        .get('/api/recommendations?horizon=1&action=BUY')
        .set('Authorization', `Bearer ${authJwt}`);
      assert.equal(listRes.status, 200);
      assert.ok(listRes.body.data.recommendations.length >= 1);
      assert.ok(listRes.body.data.summary.BUY >= 1);
    } finally {
      prisma.historicalPrice.findMany = origFindMany;
      mlClientService.predictMultiHorizon = origPredict;
      mlClientService.analyzeTechnicalPatterns = origPatterns;
      mlClientService.computeIndicators = origIndicators;
      mlClientService.getSentimentSummary = origSentiment;
    }
  });

  test('6. listLatestRecommendations applies action filter AFTER resolving latest per stock across horizons & pagination', async (t) => {
    const stocks = await prisma.stock.findMany({
      where: { isActive: true },
      orderBy: { symbol: 'asc' },
      take: 3,
      include: { exchange: true },
    });
    if (stocks.length < 3) {
      t.skip('Need at least 3 seeded stocks for recommendation history test');
      return;
    }

    const [stockA, stockB, stockC] = stocks;
    const stockIds = stocks.map((s) => s.id);
    await prisma.recommendation.deleteMany({});

    const tOld = new Date('2026-07-12T08:00:00Z');
    const tNew = new Date('2026-07-12T10:00:00Z');
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);

    await prisma.recommendation.createMany({
      data: [
        // Stock A: older BUY, newest SELL (h=1); also newest BUY on h=3
        {
          stockId: stockA.id,
          horizon: 1,
          action: 'BUY',
          confidence: 0.72,
          compositeScore: 0.35,
          factorsSnapshot: {},
          contradictions: [],
          dataFreshness: 'FRESH',
          rationale: 'Older BUY',
          expiresAt,
          createdAt: tOld,
        },
        {
          stockId: stockA.id,
          horizon: 1,
          action: 'SELL',
          confidence: 0.78,
          compositeScore: -0.4,
          factorsSnapshot: {},
          contradictions: [],
          dataFreshness: 'FRESH',
          rationale: 'Newest SELL',
          expiresAt,
          createdAt: tNew,
        },
        {
          stockId: stockA.id,
          horizon: 3,
          action: 'BUY',
          confidence: 0.69,
          compositeScore: 0.3,
          factorsSnapshot: {},
          contradictions: [],
          dataFreshness: 'FRESH',
          rationale: 'H3 BUY',
          expiresAt,
          createdAt: tNew,
        },
        // Stock B: older SELL, newest BUY (h=1)
        {
          stockId: stockB.id,
          horizon: 1,
          action: 'SELL',
          confidence: 0.65,
          compositeScore: -0.25,
          factorsSnapshot: {},
          contradictions: [],
          dataFreshness: 'FRESH',
          rationale: 'Older SELL',
          expiresAt,
          createdAt: tOld,
        },
        {
          stockId: stockB.id,
          horizon: 1,
          action: 'BUY',
          confidence: 0.81,
          compositeScore: 0.48,
          factorsSnapshot: {},
          contradictions: [],
          dataFreshness: 'FRESH',
          rationale: 'Newest BUY',
          expiresAt,
          createdAt: tNew,
        },
        // Stock C: latest NO_SIGNAL (h=1)
        {
          stockId: stockC.id,
          horizon: 1,
          action: 'NO_SIGNAL',
          confidence: 0.15,
          compositeScore: 0,
          factorsSnapshot: {},
          contradictions: [{ code: 'STALE_DATA' }],
          dataFreshness: 'STALE',
          rationale: 'Stale data NO_SIGNAL',
          expiresAt,
          createdAt: tNew,
        },
      ],
    });

    try {
      // Filtering action=BUY on h=1 must include ONLY Stock B, NEVER superseded Stock A
      const buyRes = await request(app)
        .get('/api/recommendations?horizon=1&action=BUY')
        .set('Authorization', `Bearer ${authJwt}`);
      assert.equal(buyRes.status, 200);
      assert.deepEqual(
        buyRes.body.data.recommendations.map((r) => r.stockId),
        [stockB.id]
      );
      assert.equal(buyRes.body.data.summary.total, 3);
      assert.equal(buyRes.body.data.summary.BUY, 1);
      assert.equal(buyRes.body.data.summary.SELL, 1);
      assert.equal(buyRes.body.data.summary.NO_SIGNAL, 1);

      // Filtering action=SELL on h=1 includes ONLY Stock A
      const sellRes = await request(app)
        .get('/api/recommendations?horizon=1&action=SELL')
        .set('Authorization', `Bearer ${authJwt}`);
      assert.deepEqual(
        sellRes.body.data.recommendations.map((r) => r.stockId),
        [stockA.id]
      );

      // Filtering action=NO_SIGNAL includes ONLY Stock C
      const noSigRes = await request(app)
        .get('/api/recommendations?horizon=1&action=NO_SIGNAL')
        .set('Authorization', `Bearer ${authJwt}`);
      assert.deepEqual(
        noSigRes.body.data.recommendations.map((r) => r.stockId),
        [stockC.id]
      );

      // Horizon isolation: h=3 BUY includes Stock A
      const h3Res = await request(app)
        .get('/api/recommendations?horizon=3&action=BUY')
        .set('Authorization', `Bearer ${authJwt}`);
      assert.deepEqual(
        h3Res.body.data.recommendations.map((r) => r.stockId),
        [stockA.id]
      );

      // Pagination & empty result check
      const page2 = await request(app)
        .get('/api/recommendations?horizon=1&limit=1&offset=1')
        .set('Authorization', `Bearer ${authJwt}`);
      assert.equal(page2.status, 200);
      assert.equal(page2.body.data.recommendations.length, 1);
      assert.equal(page2.body.data.pagination.total, 3);

      const emptyPage = await request(app)
        .get('/api/recommendations?horizon=5&action=BUY')
        .set('Authorization', `Bearer ${authJwt}`);
      assert.equal(emptyPage.status, 200);
      assert.equal(emptyPage.body.data.recommendations.length, 0);
    } finally {
      await prisma.recommendation.deleteMany({ where: { stockId: { in: stockIds } } });
    }
  });

  test('7. Invalidates recommendation cache on historical backfill (same latest timestamp) and forward ingestion, using honest conviction copy', async (t) => {
    if (!relianceStock) {
      t.skip('RELIANCE missing');
      return;
    }

    await prisma.recommendation.deleteMany({ where: { stockId: relianceStock.id } });
    const origFindMany = prisma.historicalPrice.findMany;
    const origPredict = mlClientService.predictMultiHorizon;
    const origPatterns = mlClientService.analyzeTechnicalPatterns;
    const origIndicators = mlClientService.computeIndicators;
    const origSentiment = mlClientService.getSentimentSummary;

    const latestTime = new Date();
    const shortEnd = makeCandles(50, latestTime).reverse();
    const backfilledSameEnd = makeCandles(210, latestTime).reverse();
    const forwardEnd = makeCandles(210, new Date(latestTime.getTime() + 86400 * 1000)).reverse();

    let currentMockCandles = shortEnd;
    prisma.historicalPrice.findMany = async () => currentMockCandles;
    mlClientService.predictMultiHorizon = async () => ({
      predictions: {
        1: {
          horizon: 1,
          predicted_class: 2,
          predicted_label: 'UP',
          confidence: 0.76,
          probabilities: { DOWN: 0.1, NEUTRAL: 0.14, UP: 0.76 },
          model_id: 'lightgbm_h1',
        },
      },
    });
    mlClientService.analyzeTechnicalPatterns = async () => ({
      stance: 'BULLISH',
      technical_score: 50,
      patterns: [],
    });
    mlClientService.computeIndicators = async () => ({ latest: { rsi: 55 } });
    mlClientService.getSentimentSummary = async () => ({ sample_count: 0, is_synthetic: false });

    try {
      // 1. Initial < 200 candles -> NO_SIGNAL
      const rShort = await recommendationService.getOrGenerateRecommendation(relianceStock.id, {
        horizon: 1,
      });
      assert.equal(rShort.cached, false);
      assert.equal(rShort.recommendation.action, 'NO_SIGNAL');

      // 2. Backfill older candles keeping identical latest timestamp -> MUST NOT return cached NO_SIGNAL!
      currentMockCandles = backfilledSameEnd;
      const rBackfill = await recommendationService.getOrGenerateRecommendation(relianceStock.id, {
        horizon: 1,
      });
      assert.equal(rBackfill.cached, false);
      assert.equal(rBackfill.recommendation.action, 'BUY');
      assert.ok(!rBackfill.recommendation.rationale.toLowerCase().includes('calibrated'));
      assert.equal(rBackfill.recommendation.factors.isCalibratedProbability, false);

      // 3. Forward candle added -> MUST recompute
      currentMockCandles = forwardEnd;
      const rForward = await recommendationService.getOrGenerateRecommendation(relianceStock.id, {
        horizon: 1,
      });
      assert.equal(rForward.cached, false);
      assert.notEqual(rForward.recommendation.id, rBackfill.recommendation.id);
    } finally {
      prisma.historicalPrice.findMany = origFindMany;
      mlClientService.predictMultiHorizon = origPredict;
      mlClientService.analyzeTechnicalPatterns = origPatterns;
      mlClientService.computeIndicators = origIndicators;
      mlClientService.getSentimentSummary = origSentiment;
    }
  });
});
