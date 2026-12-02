/**
 * Phase 3 Milestone 2 Unit, Integration, Security & Regression Tests
 * Covers Contextual Sentiment Engine + Grounded Retrieval + News Pipeline + APIs.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import crypto from 'node:crypto';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import redisClient from '../src/config/redis.js';
import mlClientService from '../src/services/mlClient.service.js';
import cacheService from '../src/services/cache.service.js';
import newsService from '../src/services/news.service.js';
import contextualSentiment from '../src/services/sentiment/contextualSentiment.service.js';
import groundedRetrieval from '../src/services/retrieval/groundedRetrieval.service.js';
import llmAdapter from '../src/services/retrieval/llmAdapter.js';
import { generateAccessToken } from '../src/services/auth.service.js';

describe('Phase 3 Milestone 2: Contextual Sentiment & Grounded Retrieval', () => {
  const runSuffix = crypto.randomBytes(4).toString('hex');
  const testSourceA = `Reuters India M2-${runSuffix}`;
  const testSourceB = `Economic Times M2-${runSuffix}`;
  const testUnknownSource = `UnknownBlogM2-${runSuffix}`;
  let user;
  let admin;
  let userJwt;
  let adminJwt;
  let hdfcStock;

  before(async () => {
    user = await prisma.user.create({
      data: {
        email: `p3m2-u-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'P3M2 User',
        role: 'USER',
      },
    });
    admin = await prisma.user.create({
      data: {
        email: `p3m2-a-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'P3M2 Admin',
        role: 'ADMIN',
      },
    });

    const idleExpiresAt = new Date(Date.now() + 3600 * 1000);
    const absoluteExpiresAt = new Date(Date.now() + 86400 * 1000);
    const userSess = await prisma.userSession.create({ data: { userId: user.id, idleExpiresAt, absoluteExpiresAt } });
    const adminSess = await prisma.userSession.create({ data: { userId: admin.id, idleExpiresAt, absoluteExpiresAt } });

    userJwt = generateAccessToken(user, userSess.id);
    adminJwt = generateAccessToken(admin, adminSess.id);

    hdfcStock = await prisma.stock.findFirst({
      where: { symbol: 'HDFCBANK', exchange: { code: 'NSE' }, isActive: true },
      include: { exchange: true },
    });
  });

  after(async () => {
    await prisma.user.deleteMany({
      where: { id: { in: [user?.id, admin?.id].filter(Boolean) } },
    });
    await prisma.newsArticle.deleteMany({
      where: { source: { in: [testSourceA, testSourceB, testUnknownSource] } },
    });
    await prisma.dataSourceLog.deleteMany({
      where: { provider: 'RSS_FEEDS', operation: 'SYNC_NEWS' },
    });
    await redisClient.del('stocksense:news:sync_cooldown').catch(() => {});
    await cacheService.invalidatePattern(cacheService.buildKey('stocks:sentiment', '*')).catch(() => {});
    await cacheService.invalidatePattern(cacheService.buildKey('news:search', '*')).catch(() => {});
  });

  test('1. Sentiment unit tests: positive, negative, neutral, negation, strong/weak, empty/malformed/XSS', () => {
    const pos = contextualSentiment.computeDeterministicLexiconSentiment(
      'HDFC Bank posts record high quarterly profit growth and beats estimates'
    );
    assert.equal(pos.label, 'POSITIVE');
    assert.ok(pos.score > 0.45);
    assert.ok(pos.confidence > 0.6);

    const neg = contextualSentiment.computeDeterministicLexiconSentiment(
      'Company faces SEBI probe after massive fraud and margin compression slump'
    );
    assert.equal(neg.label, 'NEGATIVE');
    assert.ok(neg.score < -0.45);

    const neu = contextualSentiment.computeDeterministicLexiconSentiment(
      'Company board to meet on Wednesday to consider quarterly schedule'
    );
    assert.equal(neu.label, 'NEUTRAL');
    assert.ok(Math.abs(neu.score) < 0.15);

    const mixedNegation = contextualSentiment.computeDeterministicLexiconSentiment(
      'Company failed to show profit growth amid steady demand'
    );
    assert.ok(mixedNegation.score < pos.score);

    const strong = contextualSentiment.computeDeterministicLexiconSentiment('Massive profit surge and record high rally beats estimates');
    const weak = contextualSentiment.computeDeterministicLexiconSentiment('Marginal growth noted');
    assert.ok(strong.score > weak.score);

    const empty = contextualSentiment.computeDeterministicLexiconSentiment('', '');
    assert.equal(empty.label, 'NEUTRAL');
    assert.equal(empty.confidence, 0);

    const sanitized = contextualSentiment.sanitizeArticleText('<script>alert(1)</script><b>Clean</b> profit\u0000 report');
    assert.equal(sanitized, 'Clean profit report');
  });

  test('2. Relevance, source reliability, and time decay handle edge cases without inflation', () => {
    const refNow = new Date('2026-12-02T12:00:00Z');
    const stockIndex = contextualSentiment.buildContextualStockIndex([
      { id: 's-yes', symbol: 'YES', companyName: 'Yes Enterprises Limited', sector: 'Services', exchange: { code: 'NSE' } },
      { id: 's-bse', symbol: '500325', companyName: 'Reliance Industries Ltd', sector: 'Energy', exchange: { code: 'BSE' } },
      { id: 's-hdfc', symbol: 'HDFCBANK', companyName: 'HDFC Bank Ltd', sector: 'Banking', exchange: { code: 'NSE' } },
      { id: 's-rel', symbol: 'RELIANCE', companyName: 'Reliance Industries Ltd', sector: 'Energy', exchange: { code: 'NSE' } },
    ]);

    // Direct NSE priority over BSE scrip code
    const directRel = contextualSentiment.evaluateArticleStockRelevance(
      { title: 'Reliance Industries accelerates Jio retail expansion', summary: 'Quarterly margins improve.' },
      stockIndex
    );
    assert.equal(directRel.symbol, 'RELIANCE');
    assert.equal(directRel.coverageType, 'DIRECT');
    assert.ok(directRel.relevanceScore >= 0.7);

    // Common-word ambiguous lowercase match
    const ambiguous = contextualSentiment.evaluateArticleStockRelevance(
      { title: 'Can Indian markets sustain momentum yes or no?', summary: '' },
      [{ id: 's-yes', symbol: 'YES', companyName: 'Yes Bank Ltd', aliases: ['yes bank'], sectorTerms: ['banking'], isCommonWordTicker: true, isNumericCode: false }]
    );
    assert.ok(ambiguous.coverageType === 'AMBIGUOUS' || ambiguous.coverageType === 'UNRELATED');
    assert.ok(ambiguous.relevanceScore <= 0.35);

    // Market-wide news
    const macro = contextualSentiment.evaluateArticleStockRelevance(
      { title: 'RBI holds repo rate steady as Nifty 50 consolidates', summary: '' },
      [{ id: 's-x', symbol: 'ZZZZ', companyName: 'Zed Corp', aliases: ['zed corp'], sectorTerms: [], isCommonWordTicker: false, isNumericCode: false }]
    );
    assert.equal(macro.coverageType, 'MARKET_WIDE');

    // Source reliability: verified tier vs unknown
    const reutersMeta = contextualSentiment.resolveDetailedSourceReliability('Reuters India', 'https://www.reuters.com/markets/a');
    const unknownMeta = contextualSentiment.resolveDetailedSourceReliability('Random Unverified Blog', 'https://randomblog.example/a');
    assert.ok(reutersMeta.reliability >= 0.9);
    assert.equal(reutersMeta.verified, true);
    assert.ok(unknownMeta.reliability <= 0.4);
    assert.equal(unknownMeta.verified, false);

    // Time decay: fresh > old, missing !== 1.0, future clamped conservatively
    const freshDecay = contextualSentiment.computeTimeDecay({ publishedAt: new Date('2026-12-02T11:00:00Z'), referenceNow: refNow });
    const oldDecay = contextualSentiment.computeTimeDecay({ publishedAt: new Date('2026-11-20T12:00:00Z'), referenceNow: refNow });
    const missingDecay = contextualSentiment.computeTimeDecay({ publishedAt: refNow, publishedAtMissing: true, referenceNow: refNow });
    const futureDecay = contextualSentiment.computeTimeDecay({ publishedAt: new Date('2026-12-10T12:00:00Z'), referenceNow: refNow });
    assert.ok(freshDecay.freshnessScore > oldDecay.freshnessScore);
    assert.ok(missingDecay.freshnessScore < 0.4);
    assert.equal(missingDecay.timestampStatus, 'MISSING');
    assert.equal(futureDecay.timestampStatus, 'FUTURE_CLAMPED');
    assert.ok(futureDecay.freshnessScore < 0.5);
  });

  test('3. Stock-level contextual aggregation deduplicates syndicated copies and handles INSUFFICIENT_EVIDENCE / lookbacks', () => {
    const refNow = new Date('2026-12-02T12:00:00Z');
    const emptyAgg = contextualSentiment.aggregateStockContextualSentiment([], { symbol: 'HDFCBANK', referenceNow: refNow });
    assert.equal(emptyAgg.status, 'UNAVAILABLE');
    assert.equal(emptyAgg.articleCount, 0);

    const singleAgg = contextualSentiment.aggregateStockContextualSentiment(
      [{ title: 'HDFC Bank net profit surges 18%', source: 'Reuters', publishedAt: '2026-12-02T09:00:00Z', externalHash: 'h1' }],
      { symbol: 'HDFCBANK', minUsableArticles: 2, referenceNow: refNow }
    );
    assert.equal(singleAgg.status, 'INSUFFICIENT_EVIDENCE');
    assert.equal(singleAgg.articleCount, 1);

    // Duplicate near-identical headlines should be deduplicated so they do not inflate score or count
    const mixed = [
      { title: 'HDFC Bank net profit surges 18% in Q2', source: 'Reuters India', url: 'https://reuters.com/a', publishedAt: '2026-12-02T10:00:00Z', externalHash: 'd1' },
      { title: 'UPDATE: HDFC Bank net profit surges 18% in Q2', source: 'UnknownWire', url: 'https://mirror.example/a', publishedAt: '2026-12-02T09:30:00Z', externalHash: 'd2' },
      { title: 'HDFC Bank reports steep drop and margin compression amid headwinds', source: 'Mint', url: 'https://livemint.com/b', publishedAt: '2026-12-01T10:00:00Z', externalHash: 'd3' },
      { title: 'HDFC Bank launches digital portal last month', source: 'Business Standard', url: 'https://bs.in/old', publishedAt: '2026-10-01T10:00:00Z', externalHash: 'old1' },
    ];

    const agg7d = contextualSentiment.aggregateStockContextualSentiment(mixed, {
      symbol: 'HDFCBANK',
      windowDays: 7,
      referenceNow: refNow,
    });
    assert.equal(agg7d.status, 'AVAILABLE');
    assert.equal(agg7d.articleCount, 2); // 1 duplicate skipped + 1 out-of-window excluded
    assert.equal(agg7d.deduplicatedCount, 1);
    assert.equal(agg7d.sourceDiversity, 2);
    assert.equal(agg7d.positiveCount, 1);
    assert.equal(agg7d.negativeCount, 1);
  });

  test('4. Retrieval unit tests: validation, BM25 ranking, excerpt source disclosure & LLM citation guard', () => {
    const bad = groundedRetrieval.validateRetrievalQueryParams({ sentiment: 'INVALID', minRelevance: 2, from: '2026-12-05', to: '2026-12-01' });
    assert.equal(bad.valid, false);
    assert.ok(bad.errors.length >= 3);

    const clamped = groundedRetrieval.validateRetrievalQueryParams({ limit: 9999, q: 'profit' });
    assert.equal(clamped.valid, true);
    assert.equal(clamped.params.limit, 50);

    const exFull = groundedRetrieval.buildEvidenceExcerpt({ title: 'T1', summary: '<img src=x onerror=alert(1)>Earnings surge beat estimates cleanly. Second sentence.' }, ['surge']);
    assert.equal(exFull.excerptSource, 'HEADLINE_AND_SUMMARY');
    assert.ok(!exFull.excerpt.includes('<img'));

    const exHead = groundedRetrieval.buildEvidenceExcerpt({ title: 'Headline Only Story', summary: null }, []);
    assert.equal(exHead.excerptSource, 'HEADLINE_ONLY');
    assert.equal(exHead.hasFullSummary, false);

    const bm = groundedRetrieval.computeBm25Scores(
      [
        { title: 'Generic market wrap', summary: 'Quiet day' },
        { title: 'HDFC Bank net profit surge drives rally', summary: 'Strong credit growth beats profit forecasts' },
      ],
      ['profit', 'surge']
    );
    assert.ok(bm[1] > bm[0]);

    const adapter = llmAdapter.createLlmAdapter({});
    assert.equal(adapter.provider, 'DETERMINISTIC_ONLY');
    const guard = llmAdapter.validateEvidenceGrounding(['ev-1', 'ev-fake'], [{ evidenceId: 'ev-1' }]);
    assert.equal(guard.grounded, false);
    assert.deepEqual(guard.invalidCitationIds, ['ev-fake']);
  });

  test('5. End-to-end ingestion -> persistence -> contextual /sentiment & /search & /evidence & cache invalidation', async (t) => {
    if (!hdfcStock) {
      t.skip('HDFCBANK stock missing from test DB');
      return;
    }

    const origAnalyze = mlClientService.analyzeSentiment;
    mlClientService.analyzeSentiment = async (sym, headlines) => ({
      symbol: sym,
      overall_polarity: 0.45,
      overall_label: 'BULLISH',
      confidence: 0.72,
      sample_count: headlines.length,
      bullish_ratio: 1,
      bearish_ratio: 0,
      neutral_ratio: 0,
      status: 'AVAILABLE',
      data_freshness: 'LIVE',
      is_synthetic: false,
      headlines: headlines.map((h) => ({
        ...h,
        polarity: h.title.toLowerCase().includes('probe') ? -0.6 : 0.65,
        label: h.title.toLowerCase().includes('probe') ? 'BEARISH' : 'BULLISH',
        confidence: 0.82,
        key_drivers: ['growth'],
      })),
      analyzed_at_utc: new Date().toISOString(),
    });

    try {
      const batch = [
        { title: 'Bad XSS URL ignored', url: 'javascript:alert(1)', source: testSourceA },
        {
          title: 'HDFC Bank profit surges 20% with strong retail loan growth',
          summary: 'Net interest income expands strongly ahead of expectations.',
          url: `https://feeds.example.test/hdfc-1-${runSuffix}`,
          source: testSourceA,
          publishedAt: new Date(Date.now() - 2 * 3600000),
        },
        {
          title: 'HDFC Bank branch network expansion announced for FY27',
          url: `https://feeds.example.test/hdfc-2-${runSuffix}`,
          source: testSourceB,
          publishedAt: new Date(Date.now() - 12 * 3600000),
        },
      ];

      const ingestRes = await newsService.ingestArticles(batch);
      assert.equal(ingestRes.insertedCount, 2);
      assert.equal(ingestRes.failedCount, 1);

      // Verify M2 contextual fields persisted in PostgreSQL
      const stored = await prisma.newsArticle.findFirst({
        where: { url: `https://feeds.example.test/hdfc-1-${runSuffix}` },
      });
      assert.ok(stored);
      assert.equal(stored.symbol, 'HDFCBANK');
      assert.ok(stored.scoringVersion);
      assert.ok(Number(stored.freshnessScore) > 0.8);
      assert.ok(stored.contextualScore !== null);

      // Search API: GET /api/news/search
      const searchRes = await request(app)
        .get(`/api/news/search?q=profit+growth&symbol=HDFCBANK&minRelevance=0.3`);
      assert.equal(searchRes.status, 200);
      assert.equal(searchRes.body.data.status, 'AVAILABLE');
      assert.ok(searchRes.body.data.results.some((r) => r.articleId === stored.id));
      assert.ok(searchRes.body.data.evidence[0].evidenceId.startsWith('ev-'));
      assert.ok(searchRes.body.data.retrievalLatencyMs >= 0);

      // Invalid query -> 400
      const badSearch = await request(app).get('/api/news/search?sentiment=BOGUS');
      assert.equal(badSearch.status, 400);

      // Stock Sentiment API: GET /api/stocks/:id/sentiment (Auth required + contextual aggregation)
      const unauthSent = await request(app).get(`/api/stocks/${hdfcStock.id}/sentiment`);
      assert.equal(unauthSent.status, 401);

      const sentRes = await request(app)
        .get(`/api/stocks/${hdfcStock.id}/sentiment?windowDays=30`)
        .set('Authorization', `Bearer ${userJwt}`);
      assert.equal(sentRes.status, 200);
      assert.equal(sentRes.body.data.status, 'AVAILABLE');
      assert.equal(sentRes.body.data.sentimentLabel, 'POSITIVE');
      assert.ok(sentRes.body.data.sourceDiversity >= 2);
      assert.ok(sentRes.body.data.scoringVersion);

      // Stock Evidence API: GET /api/stocks/:id/evidence (Auth required)
      const unauthEv = await request(app).get(`/api/stocks/${hdfcStock.id}/evidence`);
      assert.equal(unauthEv.status, 401);

      const evRes = await request(app)
        .get(`/api/stocks/${hdfcStock.id}/evidence?q=expansion`)
        .set('Authorization', `Bearer ${userJwt}`);
      assert.equal(evRes.status, 200);
      assert.equal(evRes.body.data.stock.symbol, 'HDFCBANK');
      assert.ok(evRes.body.data.results.length >= 1);

      // Monitoring Retrieval endpoint + Recompute RBAC/CSRF
      const unauthMon = await request(app).get('/api/monitoring/retrieval');
      assert.equal(unauthMon.status, 401);

      const monRes = await request(app)
        .get('/api/monitoring/retrieval')
        .set('Authorization', `Bearer ${userJwt}`);
      assert.equal(monRes.status, 200);
      assert.ok(monRes.body.data.retrieval.totalQueries >= 1);

      const userRecompute = await request(app)
        .post('/api/admin/news/recompute-sentiment')
        .set('Authorization', `Bearer ${userJwt}`)
        .send({});
      assert.equal(userRecompute.status, 403);

      const badCsrf = await request(app)
        .post('/api/admin/news/recompute-sentiment')
        .set('Cookie', [`stocksense_access_token=${adminJwt}`])
        .set('Origin', 'http://localhost:5173')
        .send({});
      assert.equal(badCsrf.status, 403);

      const adminRecompute = await request(app)
        .post('/api/admin/news/recompute-sentiment')
        .set('Authorization', `Bearer ${adminJwt}`)
        .send({ force: true, batchSize: 10 });
      assert.equal(adminRecompute.status, 200);
      assert.equal(adminRecompute.body.data.status, 'SUCCESS');
    } finally {
      mlClientService.analyzeSentiment = origAnalyze;
    }
  });

  test('6. Resilience: handles P2022 schemaFallback, worker recompute dispatch, and empty DB cleanly', async () => {
    // Missing M2 columns trigger safe P2022 fallback cleanly without throwing
    let callCount = 0;
    const fallbackPrisma = {
      newsArticle: {
        findMany: async () => {
          callCount++;
          if (callCount === 1) {
            const err = new Error('column "contextualScore" does not exist in the current database');
            err.code = 'P2022';
            throw err;
          }
          return [];
        },
      },
    };
    const res = await groundedRetrieval.searchGroundedNews(
      { q: 'profit', symbol: 'TCS' },
      { prismaClient: fallbackPrisma }
    );
    assert.equal(res.status, 'UNAVAILABLE');
    assert.equal(res.schemaFallback, true);
    assert.equal(callCount, 2);

    const { buildMarketDataProcessor } = await import('../src/queues/marketData.queue.js');
    const processor = buildMarketDataProcessor();
    const jobRes = await processor({ id: 'm2-job', name: 'recompute-contextual-sentiment', data: { batchSize: 5 } });
    assert.equal(jobRes.status, 'SUCCESS');
    assert.ok(jobRes.scoringVersion);
  });
});
