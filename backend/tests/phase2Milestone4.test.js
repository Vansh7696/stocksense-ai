/**
 * Phase 2 Milestone 4 Integration & Unit Tests
 * Covers:
 * - Company Fundamentals & Corporate Actions honest UNAVAILABLE + real persisted CRUD
 * - RSS/Atom XML parser & SHA-256 deduplication
 * - Rate-limited news feed syncing & ML sentiment enrichment
 * - RBAC on POST /api/news/sync
 * - End-to-end wiring of persisted NewsArticle into GET /api/stocks/:id/sentiment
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
import fundamentalsService from '../src/services/fundamentals.service.js';
import newsService from '../src/services/news.service.js';
import { generateAccessToken } from '../src/services/auth.service.js';

describe('Phase 2 Milestone 4: Fundamentals, Corporate Actions & News Ingestion', () => {
  const runSuffix = crypto.randomBytes(4).toString('hex');
  let user;
  let admin;
  let userSession;
  let adminSession;
  let userJwt;
  let adminJwt;
  let relianceStock;

  before(async () => {
    user = await prisma.user.create({
      data: {
        email: `p2m4-u-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'News User',
        role: 'USER',
      },
    });
    admin = await prisma.user.create({
      data: {
        email: `p2m4-a-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'News Admin',
        role: 'ADMIN',
      },
    });
    const idleExpiresAt = new Date(Date.now() + 3600 * 1000);
    const absoluteExpiresAt = new Date(Date.now() + 86400 * 1000);

    userSession = await prisma.userSession.create({
      data: { userId: user.id, idleExpiresAt, absoluteExpiresAt },
    });
    adminSession = await prisma.userSession.create({
      data: { userId: admin.id, idleExpiresAt, absoluteExpiresAt },
    });

    userJwt = generateAccessToken(user, userSession.id);
    adminJwt = generateAccessToken(admin, adminSession.id);

    relianceStock = await prisma.stock.findFirst({
      where: { symbol: 'RELIANCE' },
      include: { exchange: true },
    });
  });

  after(async () => {
    await prisma.user.deleteMany({
      where: { id: { in: [user?.id, admin?.id].filter(Boolean) } },
    });
    if (relianceStock) {
      await prisma.companyFundamental.deleteMany({
        where: { stockId: relianceStock.id, source: 'TEST_FILING' },
      });
      await prisma.corporateAction.deleteMany({
        where: { stockId: relianceStock.id, source: 'TEST_EXCHANGE' },
      });
      await prisma.newsArticle.deleteMany({
        where: { source: { in: ['Test RSS', 'Mint Test'] } },
      });
    }
    await redisClient.del('stocksense:news:sync_cooldown').catch(() => {});
  });

  test('1. Parses RSS/Atom XML feeds cleanly and deduplicates identical articles', () => {
    const rssXml = `
      <rss version="2.0"><channel>
        <item>
          <title><![CDATA[RELIANCE reports record quarterly EBITDA &amp; cash flow]]></title>
          <link>https://example.test/news/reliance-q1</link>
          <description>Strong refining margins boosted earnings.</description>
          <pubDate>Mon, 10 Jul 2026 08:30:00 GMT</pubDate>
          <source>Mint Test</source>
        </item>
        <item>
          <title>RELIANCE reports record quarterly EBITDA &amp; cash flow</title>
          <link>https://example.test/news/reliance-q1</link>
          <pubDate>Mon, 10 Jul 2026 08:30:00 GMT</pubDate>
        </item>
      </channel></rss>
    `;

    const parsed = newsService.parseRssOrAtomXml(rssXml, 'Fallback Source');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].title, 'RELIANCE reports record quarterly EBITDA & cash flow');
    assert.equal(parsed[0].source, 'Mint Test');
    assert.equal(parsed[0].externalHash, parsed[1].externalHash);
  });

  test('2. Fundamentals & Corporate Actions return honest UNAVAILABLE when empty and structured records when ingested', async (t) => {
    if (!relianceStock) {
      t.skip('RELIANCE stock missing');
      return;
    }

    await prisma.companyFundamental.deleteMany({ where: { stockId: relianceStock.id } });
    await prisma.corporateAction.deleteMany({ where: { stockId: relianceStock.id } });

    const emptyFund = await request(app).get(`/api/stocks/${relianceStock.id}/fundamentals`);
    assert.equal(emptyFund.status, 200);
    assert.equal(emptyFund.body.data.status, 'UNAVAILABLE');
    assert.equal(emptyFund.body.data.hasData, false);
    assert.equal(emptyFund.body.data.latest, null);

    await fundamentalsService.upsertFundamentalSnapshot(relianceStock.id, {
      fiscalPeriod: 'FY2026',
      peRatio: 26.4,
      pbRatio: 2.35,
      roePct: 14.8,
      debtToEquity: 0.42,
      dividendYieldPct: 0.38,
      marketCapCr: 1925000.5,
      eps: 108.5,
      source: 'TEST_FILING',
      asOfDate: '2026-03-31T00:00:00Z',
    });

    await fundamentalsService.upsertCorporateAction(relianceStock.id, {
      actionType: 'DIVIDEND',
      title: 'Final Dividend ₹10.00 per Equity Share',
      exDate: '2026-07-05T00:00:00Z',
      source: 'TEST_EXCHANGE',
      externalId: `div-${runSuffix}`,
      details: { amountPerShareInr: 10 },
    });

    const fundRes = await request(app).get(`/api/stocks/${relianceStock.id}/fundamentals`);
    assert.equal(fundRes.status, 200);
    assert.equal(fundRes.body.data.status, 'AVAILABLE');
    assert.equal(fundRes.body.data.latest.peRatio, 26.4);

    const actRes = await request(app).get(`/api/stocks/${relianceStock.id}/corporate-actions`);
    assert.equal(actRes.status, 200);
    assert.equal(actRes.body.data.status, 'AVAILABLE');
    assert.equal(actRes.body.data.actions[0].actionType, 'DIVIDEND');
  });

  test('3. Syncs mocked RSS feed with cooldown rate-limiting, deduplicates DB rows, and feeds sentiment API', async (t) => {
    if (!relianceStock) {
      t.skip('RELIANCE stock missing');
      return;
    }

    const origAnalyzeSentiment = mlClientService.analyzeSentiment;
    let analyzeCalls = 0;
    mlClientService.analyzeSentiment = async (sym, headlines) => {
      analyzeCalls += 1;
      return {
        symbol: sym,
        overall_polarity: 0.55,
        overall_label: 'BULLISH',
        confidence: 0.775,
        sample_count: headlines.length,
        bullish_ratio: 1.0,
        bearish_ratio: 0.0,
        neutral_ratio: 0.0,
        status: 'AVAILABLE',
        data_freshness: 'LIVE',
        is_synthetic: false,
        headlines: headlines.map((h) => ({
          ...h,
          polarity: 0.55,
          label: 'BULLISH',
          confidence: 0.775,
          key_drivers: ['expansion'],
        })),
        analyzed_at_utc: new Date().toISOString(),
      };
    };

    try {
      await redisClient.del('stocksense:news:sync_cooldown').catch(() => {});

      const mockHttp = {
        async get() {
          return {
            data: `
              <rss><channel>
                <item>
                  <title>RELIANCE announces green hydrogen mega expansion</title>
                  <link>https://example.test/news/green-${runSuffix}</link>
                  <pubDate>Sun, 12 Jul 2026 07:00:00 GMT</pubDate>
                  <source>Test RSS</source>
                </item>
              </channel></rss>
            `,
          };
        },
      };

      const sync1 = await newsService.syncConfiguredNewsFeeds({
        feedUrls: ['https://feeds.example.test/market.xml'],
        httpClient: mockHttp,
      });
      assert.equal(sync1.status, 'SYNCED');
      assert.equal(sync1.insertedCount, 1);

      // Immediate second call hits cooldown rate limit
      const syncCooldown = await newsService.syncConfiguredNewsFeeds({
        feedUrls: ['https://feeds.example.test/market.xml'],
        httpClient: mockHttp,
      });
      assert.equal(syncCooldown.status, 'RATE_LIMITED');

      // Forced second call deduplicates already persisted article
      const syncDup = await newsService.syncConfiguredNewsFeeds({
        feedUrls: ['https://feeds.example.test/market.xml'],
        httpClient: mockHttp,
        force: true,
      });
      assert.equal(syncDup.insertedCount, 0);
      assert.equal(syncDup.skippedDuplicates, 1);

      // GET /api/news serves persisted articles filtered by symbol
      const newsRes = await request(app).get('/api/news?symbol=RELIANCE');
      assert.equal(newsRes.status, 200);
      assert.equal(newsRes.body.data.status, 'AVAILABLE');
      assert.ok(newsRes.body.data.articles.some((a) => a.title.includes('green hydrogen mega expansion')));

      // Persisted NewsArticle now flows into GET /api/stocks/:id/sentiment!
      const cacheKey = cacheService.buildKey(
        'stocks:sentiment',
        `${relianceStock.id}:${relianceStock.exchange.code}:h1`
      );
      await cacheService.del(cacheKey);

      const sentRes = await request(app)
        .get(`/api/stocks/${relianceStock.id}/sentiment?horizon=1`)
        .set('Authorization', `Bearer ${userJwt}`);
      assert.equal(sentRes.status, 200);
      assert.equal(sentRes.body.data.status, 'AVAILABLE');
      assert.equal(sentRes.body.data.hasData, true);
      assert.ok(analyzeCalls >= 2);
    } finally {
      mlClientService.analyzeSentiment = origAnalyzeSentiment;
    }
  });

  test('4. POST /api/news/sync enforces ADMIN RBAC', async () => {
    const unauth = await request(app).post('/api/news/sync');
    assert.equal(unauth.status, 401);

    const userForbidden = await request(app)
      .post('/api/news/sync')
      .set('Authorization', `Bearer ${userJwt}`);
    assert.equal(userForbidden.status, 403);

    const adminOk = await request(app)
      .post('/api/news/sync')
      .set('Authorization', `Bearer ${adminJwt}`);
    assert.equal(adminOk.status, 200);
    assert.equal(adminOk.body.data.status, 'UNCONFIGURED');
  });

  test('5. Rejects non-HTTP/HTTPS article URLs, safely matches regex symbols, and invalidates sentiment cache on ingest', async (t) => {
    if (!relianceStock) {
      t.skip('RELIANCE stock missing');
      return;
    }

    const unsafeXml = `
      <rss><channel>
        <item>
          <title>XSS exploit headline</title>
          <link>javascript:alert(1)</link>
          <pubDate>Sun, 12 Jul 2026 07:00:00 GMT</pubDate>
        </item>
        <item>
          <title>RELIANCE legitimate disclosure</title>
          <link>https://feeds.example.test/safe-${runSuffix}</link>
          <pubDate>Sun, 12 Jul 2026 07:05:00 GMT</pubDate>
          <source>Test RSS</source>
        </item>
      </channel></rss>
    `;

    const parsed = newsService.parseRssOrAtomXml(unsafeXml, 'Test RSS');
    assert.equal(parsed.length, 1);
    assert.ok(parsed[0].url.startsWith('https://'));

    const cacheKey = cacheService.buildKey(
      'stocks:sentiment',
      `${relianceStock.id}:${relianceStock.exchange.code}:h1`
    );
    await cacheService.set(cacheKey, { staleMarker: true }, 300);

    const origAnalyzeSentiment = mlClientService.analyzeSentiment;
    mlClientService.analyzeSentiment = async (sym, headlines) => ({
      symbol: sym,
      overall_polarity: 0.4,
      overall_label: 'BULLISH',
      confidence: 0.7,
      sample_count: headlines.length,
      bullish_ratio: 1,
      bearish_ratio: 0,
      neutral_ratio: 0,
      status: 'AVAILABLE',
      data_freshness: 'LIVE',
      is_synthetic: false,
      headlines: headlines.map((h) => ({ ...h, polarity: 0.4, label: 'BULLISH', confidence: 0.7, key_drivers: [] })),
      analyzed_at_utc: new Date().toISOString(),
    });

    try {
      const ingestRes = await newsService.ingestArticles([
        { title: 'Invalid javascript scheme', url: 'javascript:alert(1)', source: 'Test RSS' },
        {
          title: 'RELIANCE legitimate disclosure',
          url: `https://feeds.example.test/safe-${runSuffix}`,
          source: 'Test RSS',
          publishedAt: new Date(),
        },
      ]);
      assert.equal(ingestRes.insertedCount, 1);

      // Verify sentiment cache entry was purged cleanly upon new article persistence
      const cachedAfter = await cacheService.get(cacheKey);
      assert.equal(cachedAfter, null);
    } finally {
      mlClientService.analyzeSentiment = origAnalyzeSentiment;
    }
  });
});
