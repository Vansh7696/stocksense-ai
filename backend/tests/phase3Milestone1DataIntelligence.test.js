/**
 * Phase 3 Milestone 1 Integration & Unit Tests
 * Covers:
 * - Empirical feature drift partition (quarantine exclusion & persistence)
 * - Market data quality auditing (OHLC, duplicates, negative volume, corporate-action spike guard, gaps, staleness)
 * - Fundamentals validation, honest UNCONFIGURED fallback & DataSourceLog audit trail
 * - News alias association, relevance scoring, reliability weights & SHA-256 deduplication
 * - Monitoring & Admin RBAC HTTP endpoints (/api/monitoring/* & /api/admin/*)
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import crypto from 'node:crypto';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import redisClient from '../src/config/redis.js';
import mlClientService from '../src/services/mlClient.service.js';
import featureDriftService, {
  PERMITTED_TRAINING_MAX_DATE,
  OOS_CERTIFICATION_FLOOR_DATE,
} from '../src/services/monitoring/featureDrift.service.js';
import dataQualityService from '../src/services/monitoring/dataQuality.service.js';
import ingestionMonitorService from '../src/services/monitoring/ingestionMonitor.service.js';
import fundamentalsService from '../src/services/fundamentals.service.js';
import newsService from '../src/services/news.service.js';
import { generateAccessToken } from '../src/services/auth.service.js';

function makeDailyCandle(dateStr, closePrice, overrides = {}) {
  return {
    timestamp: new Date(`${dateStr}T00:00:00.000Z`),
    open: overrides.open ?? closePrice * 0.995,
    high: overrides.high ?? closePrice * 1.01,
    low: overrides.low ?? closePrice * 0.99,
    close: overrides.close ?? closePrice,
    volume: overrides.volume ?? 100000,
    ...overrides,
  };
}

describe('Phase 3 Milestone 1: Data Intelligence, Quality & Feature Drift', () => {
  const runSuffix = crypto.randomBytes(4).toString('hex');
  let user;
  let admin;
  let userJwt;
  let adminJwt;
  let testStock;

  before(async () => {
    user = await prisma.user.create({
      data: {
        email: `p3m1-u-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'P3M1 User',
        role: 'USER',
      },
    });
    admin = await prisma.user.create({
      data: {
        email: `p3m1-a-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'P3M1 Admin',
        role: 'ADMIN',
      },
    });

    const idleExpiresAt = new Date(Date.now() + 3600 * 1000);
    const absoluteExpiresAt = new Date(Date.now() + 86400 * 1000);
    const userSession = await prisma.userSession.create({
      data: { userId: user.id, idleExpiresAt, absoluteExpiresAt },
    });
    const adminSession = await prisma.userSession.create({
      data: { userId: admin.id, idleExpiresAt, absoluteExpiresAt },
    });

    userJwt = generateAccessToken(user, userSession.id);
    adminJwt = generateAccessToken(admin, adminSession.id);

    testStock = await prisma.stock.findFirst({
      where: { isActive: true, instrumentType: 'EQUITY' },
      include: { exchange: true },
    });
  });

  after(async () => {
    await prisma.user.deleteMany({
      where: { id: { in: [user?.id, admin?.id].filter(Boolean) } },
    });
    await prisma.featureDriftRecord.deleteMany({
      where: { modelId: `test-model-${runSuffix}` },
    });
    await prisma.dataQualityReport.deleteMany({
      where: { interval: '1D' },
    }).catch(() => {});
    await prisma.companyFundamental.deleteMany({
      where: { source: 'P3M1_TEST_FEED' },
    });
    await prisma.newsArticle.deleteMany({
      where: { source: { in: [`Reuters Test ${runSuffix}`, `Blog Test ${runSuffix}`] } },
    });
    await prisma.dataSourceLog.deleteMany({
      where: { provider: { in: ['FUNDAMENTALS_FEED', 'NEWS_RSS_FEEDS'] } },
    });
    await redisClient.del('stocksense:fundamentals:sync_cooldown').catch(() => {});
  });

  test('1. DataQuality audits missing sessions, invalid OHLC, negative volume, duplicates & corporate-action spikes', () => {
    const clean = [
      makeDailyCandle('2026-11-23', 100),
      makeDailyCandle('2026-11-24', 102),
      makeDailyCandle('2026-11-25', 101),
    ];
    const cleanAudit = dataQualityService.auditStockOhlcvQuality({
      stock: { id: 1, symbol: 'TESTEQ', exchange: { code: 'NSE' }, instrumentToken: 'NSE_EQ|TEST' },
      interval: '1D',
      candles: clean,
      referenceNow: new Date('2026-11-25T12:00:00Z'),
    });
    assert.equal(cleanAudit.overallStatus, 'HEALTHY');
    assert.equal(cleanAudit.invalidOhlcCount, 0);
    assert.equal(cleanAudit.duplicateCandlesCount, 0);

    // Bad candles: duplicate date, high < close, negative volume, and unannotated +60% spike
    const dirty = [
      makeDailyCandle('2026-11-23', 100),
      makeDailyCandle('2026-11-23', 100), // duplicate
      makeDailyCandle('2026-11-25', 105, { high: 95, volume: -10 }), // invalid OHLC + negative vol
      makeDailyCandle('2026-11-26', 175), // huge spike without corporate action
    ];
    const dirtyAudit = dataQualityService.auditStockOhlcvQuality({
      stock: { id: 1, symbol: 'DIRTYEQ', exchange: { code: 'NSE' }, instrumentToken: 'NSE_EQ|DIRTY' },
      interval: '1D',
      candles: dirty,
      referenceNow: new Date('2026-11-30T12:00:00Z'),
    });
    assert.equal(dirtyAudit.overallStatus, 'CRITICAL');
    assert.equal(dirtyAudit.duplicateCandlesCount, 1);
    assert.equal(dirtyAudit.invalidOhlcCount, 1);
    assert.equal(dirtyAudit.negativeVolumeCount, 1);
    assert.equal(dirtyAudit.priceSpikeCount, 1);
    assert.ok(dirtyAudit.isStale);

    // Same jump explained by corporate action should NOT flag priceSpikeCount
    const splitCandles = [
      makeDailyCandle('2026-11-25', 1000),
      makeDailyCandle('2026-11-26', 500),
    ];
    const splitAudit = dataQualityService.auditStockOhlcvQuality({
      stock: { id: 2, symbol: 'SPLITEQ', exchange: { code: 'NSE' }, instrumentToken: 'NSE_EQ|SPLIT' },
      interval: '1D',
      candles: splitCandles,
      corporateActions: [{ actionType: 'SPLIT', exDate: new Date('2026-11-26T00:00:00Z') }],
      referenceNow: new Date('2026-11-26T12:00:00Z'),
    });
    assert.equal(splitAudit.priceSpikeCount, 0);
  });

  test('2. FeatureDriftService enforces non-quarantined training partition and persists per-stock/model drift records', async (t) => {
    if (!testStock) {
      t.skip('No equity stock seeded in test DB');
      return;
    }

    assert.equal(PERMITTED_TRAINING_MAX_DATE, '2026-03-11');
    assert.equal(OOS_CERTIFICATION_FLOOR_DATE, '2026-11-10');

    // Build synthetic pre-quarantine candles (240 days starting 2025-07-01, ending <= 2026-02-25 <= 2026-03-11)
    // plus quarantined/post-quarantine candles (2026-11-01..2026-12-10)
    const mockCandles = [];
    for (let i = 0; i < 240; i++) {
      const d = new Date('2025-07-01T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + i);
      mockCandles.push({ timestamp: d, open: 100 + i * 0.1, high: 102 + i * 0.1, low: 99 + i * 0.1, close: 101 + i * 0.1, volume: 10000 + i * 10 });
    }
    for (let i = 0; i < 40; i++) {
      const d = new Date('2026-11-01T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + i);
      mockCandles.push({ timestamp: d, open: 150 + i * 0.5, high: 153 + i * 0.5, low: 148 + i * 0.5, close: 151 + i * 0.5, volume: 25000 + i * 20 });
    }

    const fakePrisma = {
      stock: {
        findFirst: async () => testStock,
      },
      historicalPrice: {
        findMany: async () => mockCandles,
      },
      featureDriftRecord: prisma.featureDriftRecord,
    };

    let capturedPayload = null;
    const fakeMlClient = {
      getActiveModels: async () => ({ active_champions: { 1: { model_id: `test-model-${runSuffix}`, horizon: 1 } } }),
      engineerFeatures: async (candlesSlice) => {
        // Guard: baseline slice passed cleanly without quarantine dates (if ended <= 2026-03-11)
        return {
          features: candlesSlice.map((c, idx) => ({
            timestamp: c.timestamp,
            rsi_14: 45 + (idx % 15),
            volatility_20: 0.01 + (idx % 5) * 0.002,
          })),
        };
      },
      analyzeFeatureDrift: async (payload) => {
        capturedPayload = payload;
        return {
          status: 'success',
          overall_severity: 'WARNING',
          overall_health_score: 0.78,
          features_analyzed: 2,
          stable_features_count: 1,
          warning_features_count: 1,
          critical_features_count: 0,
          feature_details: {
            rsi_14: {
              feature_type: 'BOUNDED_OSCILLATOR',
              statistical_method: 'KS_AND_WASSERSTEIN',
              psi: 0.04,
              ks_statistic: 0.09,
              ks_pvalue: 0.42,
              wasserstein_distance: 1.5,
              severity: 'NORMAL',
              status: 'STABLE',
              quality: { missing_ratio: 0, out_of_bounds_ratio: 0 },
              baseline_stats: { mean: 51, std: 9, count: 40 },
              current_stats: { mean: 53, std: 10, count: 25 },
            },
            volatility_20: {
              feature_type: 'VOLATILITY',
              statistical_method: 'QUANTILE_PSI_AND_KS',
              psi: 0.19,
              ks_statistic: 0.25,
              ks_pvalue: 0.02,
              wasserstein_distance: 0.015,
              severity: 'WARNING',
              status: 'SLIGHT_SHIFT',
              quality: { missing_ratio: 0, out_of_bounds_ratio: 0 },
              baseline_stats: { mean: 0.012, std: 0.004, count: 40 },
              current_stats: { mean: 0.021, std: 0.006, count: 25 },
            },
          },
        };
      },
      getDriftStatus: async () => ({ status: 'success', drift_telemetry: {} }),
    };

    const evalRes = await featureDriftService.evaluateStockFeatureDrift({
      symbol: testStock.symbol,
      prismaClient: fakePrisma,
      mlClient: fakeMlClient,
      thresholds: { warning_psi: 0.15, critical_psi: 0.30 },
    });

    assert.equal(evalRes.status, 'SUCCESS');
    assert.equal(evalRes.persisted, true);
    assert.equal(evalRes.overallSeverity, 'WARNING');
    assert.ok(capturedPayload.baseline_features && Object.keys(capturedPayload.baseline_features).length > 0);
    assert.equal(capturedPayload.thresholds.warning_psi, 0.15);

    const report = await featureDriftService.getDriftMonitoringReport({
      modelId: `test-model-${runSuffix}`,
      mlClient: fakeMlClient,
    });
    assert.ok(report.totalHistoricalRecords >= 2);
    assert.ok(report.perStockSummary.some((s) => s.symbol === testStock.symbol && s.overallSeverity === 'WARNING'));
    assert.ok(report.perModelSummary.some((m) => m.modelId === `test-model-${runSuffix}` && m.warningCount >= 1));
    assert.ok(report.trends.length >= 2);
  });

  test('3. Fundamentals validator rejects invalid magnitudes and sync handles UNCONFIGURED + mocked HTTP', async (t) => {
    const bad = fundamentalsService.validateFundamentalPayload({
      symbol: 'INFY',
      fiscalPeriod: 'FY2026',
      marketCapCr: -50,
    });
    assert.equal(bad.valid, false);

    const unconfigured = await fundamentalsService.syncConfiguredFundamentals({ feedUrl: '' });
    assert.equal(unconfigured.status, 'UNCONFIGURED');
    assert.equal(unconfigured.configured, false);

    if (!testStock) {
      t.skip('No equity stock seeded');
      return;
    }

    const mockHttp = {
      get: async () => ({
        data: [
          {
            symbol: testStock.symbol,
            fiscalPeriod: `Q2-FY27-${runSuffix.slice(0, 3)}`,
            asOfDate: '2026-10-01',
            peRatio: 21.5,
            marketCapCr: 150000,
            revenueCr: 45000,
            source: 'P3M1_TEST_FEED',
          },
          {
            symbol: testStock.symbol,
            fiscalPeriod: 'BAD',
            marketCapCr: -10,
          },
        ],
      }),
    };

    const syncRes = await fundamentalsService.syncConfiguredFundamentals({
      feedUrl: 'https://feeds.example.test/fundamentals.json',
      httpClient: mockHttp,
      force: true,
    });
    assert.equal(syncRes.status, 'PARTIAL');
    assert.equal(syncRes.upsertedCount, 1);
    assert.equal(syncRes.rejectedCount, 1);
  });

  test('4. NewsService associates articles by company name/alias, assigns reliability & relevance, and deduplicates', async () => {
    const relianceRows = await prisma.stock.findMany({
      where: { symbol: 'RELIANCE', isActive: true },
      select: { id: true, symbol: true, companyName: true },
    });
    const relianceIds = relianceRows.map((r) => r.id);

    const origAnalyze = mlClientService.analyzeSentiment;
    mlClientService.analyzeSentiment = async (sym, headlines) => ({
      symbol: sym,
      overall_polarity: 0.25,
      overall_label: 'BULLISH',
      confidence: 0.8,
      sample_count: headlines.length,
      bullish_ratio: 1,
      bearish_ratio: 0,
      neutral_ratio: 0,
      status: 'AVAILABLE',
      data_freshness: 'LIVE',
      is_synthetic: false,
      headlines: headlines.map((h) => ({ ...h, polarity: 0.25, label: 'BULLISH', confidence: 0.8, key_drivers: [] })),
      analyzed_at_utc: new Date().toISOString(),
    });

    try {
      const articles = [
        {
          title: 'Reliance Industries posts strong retail EBITDA growth',
          summary: 'Mukesh Ambani conglomerate beats consensus on Jio ARPU.',
          url: `https://news.example.test/r1-${runSuffix}`,
          source: `Reuters Test ${runSuffix}`,
          publishedAt: new Date(),
        },
        {
          title: 'Reliance Industries posts strong retail EBITDA growth',
          summary: 'Duplicate story with same URL should be deduplicated.',
          url: `https://news.example.test/r1-${runSuffix}`,
          source: `Reuters Test ${runSuffix}`,
          publishedAt: new Date(),
        },
        {
          title: 'Generic macro commodity commentary',
          url: `https://blog.example.test/m1-${runSuffix}`,
          source: `Blog Test ${runSuffix}`,
          publishedAt: new Date(),
        },
      ];

      const res = await newsService.ingestArticles(articles);
      assert.equal(res.insertedCount, 2);

      const savedAlias = await prisma.newsArticle.findFirst({
        where: { url: `https://news.example.test/r1-${runSuffix}` },
      });
      assert.ok(savedAlias);
      if (relianceIds.length > 0) {
        assert.equal(savedAlias.symbol, 'RELIANCE');
        assert.ok(relianceIds.includes(savedAlias.stockId));
      }
      assert.ok(Number(savedAlias.sourceReliability) > 0.7);
      assert.ok(Number(savedAlias.relevanceScore) > 0.2);

      const feedSummary = await newsService.getNewsFreshnessSummary();
      assert.ok(feedSummary.totalArticles >= 2);
    } finally {
      mlClientService.analyzeSentiment = origAnalyze;
    }
  });

  test('5. IngestionMonitorService returns DataSourceLog history and bullmq failed job telemetry', async () => {
    const telemetry = await ingestionMonitorService.getIngestionHistoryAndFailedJobs({
      marketQueue: {
        getFailed: async () => [
          { id: 'job-99', name: 'daily-market-sync', data: { symbol: 'HDFCBANK' }, attemptsMade: 3, failedReason: 'Timeout', timestamp: Date.now() },
        ],
      },
      alertQueue: { getFailed: async () => [] },
    });
    assert.equal(telemetry.failedJobsCount, 1);
    assert.equal(telemetry.failedJobs[0].jobId, 'job-99');
    assert.ok(Array.isArray(telemetry.ingestionLogs));
    assert.ok(telemetry.freshness?.fundamentals !== undefined);
  });

  test('6. Monitoring & Admin Monitoring routes enforce Auth + RBAC', async () => {
    const unauthSummary = await request(app).get('/api/monitoring/summary');
    assert.equal(unauthSummary.status, 401);

    const userSummary = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${userJwt}`);
    assert.equal(userSummary.status, 200);
    assert.ok(userSummary.body.data.dataQuality);
    assert.ok(userSummary.body.data.freshness);

    const userQualityForbidden = await request(app)
      .post('/api/admin/monitoring/quality/run')
      .set('Authorization', `Bearer ${userJwt}`)
      .send({});
    assert.equal(userQualityForbidden.status, 403);

    const adminQualityOk = await request(app)
      .post('/api/admin/monitoring/quality/run')
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ persist: true });
    assert.equal(adminQualityOk.status, 200);
    assert.ok(adminQualityOk.body.data.overallStatus);

    const adminSyncFundamentals = await request(app)
      .post('/api/admin/fundamentals/sync')
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({});
    assert.equal(adminSyncFundamentals.status, 200);
    assert.equal(adminSyncFundamentals.body.data.status, 'UNCONFIGURED');

    const adminIngestionOk = await request(app)
      .get('/api/admin/monitoring/ingestion')
      .set('Authorization', `Bearer ${adminJwt}`);
    assert.equal(adminIngestionOk.status, 200);
    assert.ok(Array.isArray(adminIngestionOk.body.data.ingestionLogs));
  });

  test('7. Partition helper strictly excludes quarantine (2026-07-14..2026-11-09) from training baseline and worker handles monitoring jobs', async () => {
    const sampleCandles = [
      makeDailyCandle('2026-03-10', 100),
      makeDailyCandle('2026-03-11', 101),
      makeDailyCandle('2026-07-15', 999), // Inside quarantine
      makeDailyCandle('2026-11-09', 999), // Inside quarantine end
    ];
    for (let i = 10; i <= 30; i++) {
      sampleCandles.push(makeDailyCandle(`2026-11-${String(i).padStart(2, '0')}`, 110 + i));
    }

    const part = featureDriftService.partitionCandlesForDriftEvaluation(sampleCandles, 30);
    assert.equal(part.baselineCandles.length, 2);
    assert.ok(part.baselineCandles.every((c) => new Date(c.timestamp).toISOString().slice(0, 10) <= '2026-03-11'));
    assert.ok(part.currentEvalStartDate >= '2026-11-10');

    const { buildMarketDataProcessor } = await import('../src/queues/marketData.queue.js');
    const processor = buildMarketDataProcessor();
    const jobRes = await processor({ id: 'm1-job', name: 'sync-fundamentals', data: {} });
    assert.equal(jobRes.status, 'UNCONFIGURED');
  });

  test('8. Enforces interval-aware staleness, rejects <20 post-quarantine fallback, and blocks bad CSRF origin', async () => {
    // Interval-aware staleness: 1W within 7 days -> fresh; >7 days -> stale; 1M >35 days -> stale
    const freshWeekly = dataQualityService.evaluateIntervalStaleness({
      interval: '1W',
      latestTimestamp: new Date('2026-11-23T00:00:00Z'),
      latestCandleDate: '2026-11-23',
      expectedLatestTradingDay: '2026-11-27',
    });
    assert.equal(freshWeekly.isStale, false);

    const staleWeekly = dataQualityService.evaluateIntervalStaleness({
      interval: '1W',
      latestTimestamp: new Date('2026-11-09T00:00:00Z'),
      latestCandleDate: '2026-11-09',
      expectedLatestTradingDay: '2026-11-27',
    });
    assert.equal(staleWeekly.isStale, true);

    const staleIntraday = dataQualityService.evaluateIntervalStaleness({
      interval: '15m',
      latestTimestamp: new Date('2026-12-02T04:00:00.000Z'), // 09:30 IST
      latestCandleDate: '2026-12-02',
      expectedLatestTradingDay: '2026-12-02',
      referenceNow: new Date('2026-12-02T06:00:00.000Z'), // 11:30 IST (120m lag > 45m)
    });
    assert.equal(staleIntraday.isStale, true);

    // Fewer than 20 post-quarantine candles NEVER falls back to pre-quarantine dates
    const insufficientCandles = [];
    for (let i = 0; i < 240; i++) {
      const d = new Date('2025-07-01T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + i);
      insufficientCandles.push(makeDailyCandle(d.toISOString().slice(0, 10), 100));
    }
    for (let i = 10; i <= 18; i++) {
      insufficientCandles.push(makeDailyCandle(`2026-11-${i}`, 120));
    }
    const fakePrismaShort = {
      stock: { findFirst: async () => testStock },
      historicalPrice: { findMany: async () => insufficientCandles },
    };
    const noFallbackRes = await featureDriftService.evaluateStockFeatureDrift({
      symbol: testStock.symbol,
      prismaClient: fakePrismaShort,
      mlClient: { engineerFeatures: async () => ({ features: [] }) },
    });
    assert.equal(noFallbackRes.status, 'INSUFFICIENT_POST_QUARANTINE_OBSERVATIONS');
    assert.equal(noFallbackRes.persisted, false);

    // CSRF rejection for cookie-authenticated session with untrusted Origin or missing X-CSRF-Token
    const badOriginRes = await request(app)
      .post('/api/admin/monitoring/quality/run')
      .set('Cookie', [`stocksense_access_token=${adminJwt}`])
      .set('Origin', 'https://untrusted-attacker.example')
      .send({});
    assert.equal(badOriginRes.status, 403);

    const missingCsrfRes = await request(app)
      .post('/api/admin/monitoring/quality/run')
      .set('Cookie', [`stocksense_access_token=${adminJwt}`])
      .set('Origin', 'http://localhost:5173')
      .send({});
    assert.equal(missingCsrfRes.status, 403);
  });
});
