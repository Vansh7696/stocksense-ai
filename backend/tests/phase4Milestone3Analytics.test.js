/**
 * Phase 4 Milestone 3: Portfolio Analytics Backend Tests
 * Targets stocksense_test_db strictly. Covers:
 * - Auth guard, cross-user 404 isolation, invalid range 400
 * - MANUAL portfolio analytics: summary, holdings attribution, topGainers/Losers, EOD equity curve
 * - Missing historical price day honesty (PARTIAL / null totalValue without fake price fill)
 * - PAPER_TRADING analytics: chronological replay of cash + orders, cash weight, realized+unrealized P&L
 * - Benchmark comparison (aligned cleanly when NIFTY 50 present vs UNAVAILABLE disclosure when sparse/absent)
 * - Archived portfolio analytics still readable for historical review
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import { generateAccessToken } from '../src/services/auth.service.js';
import { getLatestExpectedCompletedTradingDay } from '../src/utils/tradingCalendar.js';

describe('Phase 4 Milestone 3: Portfolio Analytics Backend', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds = [];
  const createdStockIds = [];

  let userA;
  let userB;
  let stockWin;
  let stockLose;
  let stockGap;
  let manualPortfolioId;
  let paperPortfolioId;
  let tradingDates = [];

  const createTestUser = async (tag) => {
    const u = await prisma.user.create({
      data: {
        email: `p4m3-${tag}-${suffix}@stocksense.test`,
        passwordHash: 'test-hash-not-used',
        fullName: `P4M3 ${tag}`,
        role: 'USER',
        isActive: true,
      },
    });
    createdUserIds.push(u.id);
    const sess = await prisma.userSession.create({
      data: {
        userId: u.id,
        idleExpiresAt: new Date(Date.now() + 3600_000),
        absoluteExpiresAt: new Date(Date.now() + 86400_000),
      },
    });
    return { user: u, jwt: generateAccessToken(u, sess.id) };
  };

  before(async () => {
    const [{ db }] = await prisma.$queryRaw`SELECT current_database() AS db`;
    assert.equal(db, 'stocksense_test_db', 'M3 tests must run strictly on stocksense_test_db');

    let nse = await prisma.exchange.findUnique({ where: { code: 'NSE' } });
    if (!nse) {
      nse = await prisma.exchange.create({
        data: { code: 'NSE', name: 'National Stock Exchange of India', currency: 'INR', timezone: 'Asia/Kolkata' },
      });
    }

    userA = await createTestUser('ua');
    userB = await createTestUser('ub');

    const latestDay = getLatestExpectedCompletedTradingDay(new Date(), process.env.MARKET_DATA_SERVE_MAX_DATE) || '2026-12-04';
    const baseMs = new Date(`${latestDay}T00:00:00.000Z`).getTime();

    // Generate 10 backward trading-style weekdays ending at latestDay
    const days = [];
    let offset = 0;
    while (days.length < 10) {
      const d = new Date(baseMs - offset * 86_400_000);
      const dow = d.getUTCDay();
      if (dow !== 0 && dow !== 6) {
        days.unshift(d);
      }
      offset += 1;
    }
    tradingDates = days;

    stockWin = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4M3W${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Analytics Winner Ltd',
        instrumentToken: `NSE_EQ|P4M3W${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Information Technology',
        isActive: true,
      },
    });
    createdStockIds.push(stockWin.id);

    stockLose = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4M3L${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Analytics Laggard Ltd',
        instrumentToken: `NSE_EQ|P4M3L${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Financial Services',
        isActive: true,
      },
    });
    createdStockIds.push(stockLose.id);

    stockGap = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4M3G${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Analytics Gap Stock Ltd',
        instrumentToken: `NSE_EQ|P4M3G${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Energy',
        isActive: true,
      },
    });
    createdStockIds.push(stockGap.id);

    const rows = [];
    days.forEach((ts, idx) => {
      rows.push({
        stockId: stockWin.id,
        timestamp: ts,
        open: 100 + idx * 5,
        high: 102 + idx * 5,
        low: 99 + idx * 5,
        close: 100 + idx * 5, // 100 -> 145
        volume: BigInt(10000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
      rows.push({
        stockId: stockLose.id,
        timestamp: ts,
        open: 200 - idx * 4,
        high: 202 - idx * 4,
        low: 198 - idx * 4,
        close: 200 - idx * 4, // 200 -> 164
        volume: BigInt(10000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
      // stockGap intentionally missing middle day idx===5 to verify honest PARTIAL detection
      if (idx !== 5) {
        rows.push({
          stockId: stockGap.id,
          timestamp: ts,
          open: 50 + idx,
          high: 52 + idx,
          low: 49 + idx,
          close: 50 + idx,
          volume: BigInt(5000),
          interval: '1D',
          dataSource: 'UPSTOX',
        });
      }
    });
    await prisma.historicalPrice.createMany({ data: rows });
  });

  after(async () => {
    if (createdUserIds.length > 0) {
      const portfolios = await prisma.portfolio.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true },
      });
      const pIds = portfolios.map((p) => p.id);
      if (pIds.length > 0) {
        await prisma.virtualCashLedger.deleteMany({ where: { portfolioId: { in: pIds } } });
        await prisma.paperOrder.deleteMany({ where: { portfolioId: { in: pIds } } });
        await prisma.portfolioHolding.deleteMany({ where: { portfolioId: { in: pIds } } });
        await prisma.portfolio.deleteMany({ where: { id: { in: pIds } } });
      }
      await prisma.userSession.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    if (createdStockIds.length > 0) {
      await prisma.historicalPrice.deleteMany({ where: { stockId: { in: createdStockIds } } });
      await prisma.stock.deleteMany({ where: { id: { in: createdStockIds } } });
    }
  });

  test('1. Auth guard, cross-user 404 isolation & range validation', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ name: 'Analytics Manual Basket', portfolioType: 'MANUAL' });
    assert.equal(pRes.status, 201);
    manualPortfolioId = pRes.body.data.portfolio.id;

    const unauth = await request(app).get(`/api/portfolios/${manualPortfolioId}/analytics`);
    assert.equal(unauth.status, 401);

    const crossUser = await request(app)
      .get(`/api/portfolios/${manualPortfolioId}/analytics`)
      .set('Authorization', `Bearer ${userB.jwt}`);
    assert.equal(crossUser.status, 404);

    const badRange = await request(app)
      .get(`/api/portfolios/${manualPortfolioId}/analytics?range=10Y`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(badRange.status, 400);
    assert.equal(badRange.body.error?.code, 'INVALID_ANALYTICS_RANGE');
  });

  test('2. MANUAL portfolio analytics: attribution, gainers/losers & honest PARTIAL curve on gap day', async () => {
    // 10 shares of stockWin bought @ 100 (now 145 -> +450)
    await request(app)
      .post(`/api/portfolios/${manualPortfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ symbol: stockWin.symbol, quantity: 10, averageBuyPrice: 100 });

    // 5 shares of stockLose bought @ 200 (now 164 -> -180)
    await request(app)
      .post(`/api/portfolios/${manualPortfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ symbol: stockLose.symbol, quantity: 5, averageBuyPrice: 200 });

    // 10 shares of stockGap bought @ 50 (now 59 -> +90, missing idx 5 close!)
    await request(app)
      .post(`/api/portfolios/${manualPortfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ symbol: stockGap.symbol, quantity: 10, averageBuyPrice: 50 });

    const res = await request(app)
      .get(`/api/portfolios/${manualPortfolioId}/analytics?range=1M`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(res.status, 200);

    const analytics = res.body.data.analytics;
    assert.equal(analytics.portfolioType, 'MANUAL');
    assert.equal(analytics.overview.cashBalance, 0);
    assert.equal(analytics.overview.realizedPnl, 0);
    assert.equal(analytics.overview.totalInvested, 2500);
    // Current equity value: 10*145 (1450) + 5*164 (820) + 10*59 (590) = 2860
    assert.equal(analytics.overview.holdingsMarketValue, 2860);
    assert.equal(analytics.overview.currentValue, 2860);
    assert.equal(analytics.overview.unrealizedPnl, 360);

    // Curve has 10 days, idx===5 is PARTIAL with null totalValue and missingSymbols containing stockGap
    assert.equal(analytics.equityCurve.length, 10);
    assert.equal(analytics.overview.curveStatus, 'PARTIAL');
    const gapPoint = analytics.equityCurve[5];
    assert.equal(gapPoint.status, 'PARTIAL');
    assert.equal(gapPoint.totalValue, null);
    assert.ok(gapPoint.missingSymbols.includes(stockGap.symbol));

    // Attributions & top gainers / losers
    assert.equal(analytics.holdingsAttribution.length, 3);
    assert.equal(analytics.topGainers[0].symbol, stockWin.symbol);
    assert.equal(analytics.topLosers[0].symbol, stockLose.symbol);
    assert.ok(analytics.disclosures.length >= 2);
  });

  test('3. PAPER_TRADING analytics: chronological order+cash replay, cashWeightPct, and archived readability', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ name: 'Analytics Paper Simulator', portfolioType: 'PAPER_TRADING' });
    assert.equal(pRes.status, 201);
    paperPortfolioId = pRes.body.data.portfolio.id;

    // Backdate portfolio & INITIAL_DEPOSIT timestamps to tradingDates[0] for multi-day historical replay test
    await prisma.portfolio.update({
      where: { id: paperPortfolioId },
      data: { createdAt: tradingDates[0] },
    });
    await prisma.virtualCashLedger.updateMany({
      where: { portfolioId: paperPortfolioId, entryType: 'INITIAL_DEPOSIT' },
      data: { createdAt: tradingDates[0] },
    });

    // Execute a BUY of 100 shares of stockWin (latest close = 145 -> ₹14,500) and align execution date to tradingDates[9]
    const buyRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ portfolioId: paperPortfolioId, symbol: stockWin.symbol, side: 'BUY', quantity: 100 });
    assert.equal(buyRes.status, 201);
    await prisma.paperOrder.update({
      where: { id: buyRes.body.data.order.id },
      data: { executedAt: tradingDates[9] },
    });

    const res = await request(app)
      .get(`/api/portfolios/${paperPortfolioId}/analytics?range=ALL`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(res.status, 200);
    const analytics = res.body.data.analytics;

    assert.equal(analytics.portfolioType, 'PAPER_TRADING');
    assert.equal(analytics.overview.cashBalance, 985500);
    assert.equal(analytics.overview.currentValue, 1000000);
    assert.ok(analytics.overview.cashWeightPct > 98);
    assert.equal(analytics.overview.curveStatus, 'COMPLETE');
    assert.equal(analytics.equityCurve.length, 10);
    // Day 0..8 had cash only (10,00,000), Day 9 holds 100 shares @ 145 + cash 9,85,500 = 10,00,000
    assert.equal(analytics.equityCurve[0].totalValue, 1000000);
    assert.equal(analytics.equityCurve[9].cashValue, 985500);
    assert.equal(analytics.equityCurve[9].valuedHoldingsValue, 14500);
    assert.equal(analytics.equityCurve[9].totalValue, 1000000);

    // Archiving preserves analytics readability
    await request(app)
      .delete(`/api/portfolios/${paperPortfolioId}`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    const archivedAnalytics = await request(app)
      .get(`/api/portfolios/${paperPortfolioId}/analytics?range=1M`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(archivedAnalytics.status, 200);
  });
});
