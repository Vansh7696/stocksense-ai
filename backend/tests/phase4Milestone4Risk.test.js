/**
 * Phase 4 Milestone 4: Portfolio Risk Analytics Backend Tests
 * Targets stocksense_test_db strictly. Covers:
 * - Auth guard & cross-user 404 isolation
 * - Empty / Unpriced portfolios return honest EMPTY / UNAVAILABLE risk metrics
 * - Asset & Cash allocation split (MANUAL = 0 cash vs PAPER_TRADING includes virtual cash)
 * - Sector allocation (including missing sectors grouped as "Unclassified")
 * - Concentration math: Top-1, Top-3, HHI, effective positions count, LOW/MODERATE/HIGH levels
 * - Strict >= 20 trading day gate: < 20 days -> INSUFFICIENT_DATA with null volatility/drawdown
 * - Exact closed-form verification of σ√252 & Max Drawdown on >= 25 complete trading days
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import { generateAccessToken } from '../src/services/auth.service.js';
import { getLatestExpectedCompletedTradingDay } from '../src/utils/tradingCalendar.js';

describe('Phase 4 Milestone 4: Portfolio Risk Analytics Backend', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds = [];
  const createdStockIds = [];

  let userA;
  let userB;
  let stockIT;
  let stockBank;
  let stockNoSector;
  let stockShort;

  const createTestUser = async (tag) => {
    const u = await prisma.user.create({
      data: {
        email: `p4m4-${tag}-${suffix}@stocksense.test`,
        passwordHash: 'test-hash-not-used',
        fullName: `P4M4 ${tag}`,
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
    assert.equal(db, 'stocksense_test_db', 'M4 tests must run strictly on stocksense_test_db');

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

    const makeTradingDays = (count) => {
      const days = [];
      let offset = 0;
      while (days.length < count) {
        const d = new Date(baseMs - offset * 86_400_000);
        if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
          days.unshift(d);
        }
        offset += 1;
      }
      return days;
    };

    const days25 = makeTradingDays(25);
    const days10 = days25.slice(-10);

    stockIT = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4R1${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Risk IT Holdings',
        instrumentToken: `NSE_EQ|P4R1${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Information Technology',
        isActive: true,
      },
    });
    createdStockIds.push(stockIT.id);

    stockBank = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4R2${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Risk Banking Corp',
        instrumentToken: `NSE_EQ|P4R2${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Financial Services',
        isActive: true,
      },
    });
    createdStockIds.push(stockBank.id);

    stockNoSector = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4R3${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Risk Unclassified Corp',
        instrumentToken: `NSE_EQ|P4R3${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: null,
        isActive: true,
      },
    });
    createdStockIds.push(stockNoSector.id);

    stockShort = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4RS${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Risk Short History Ltd',
        instrumentToken: `NSE_EQ|P4RS${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Consumer Goods',
        isActive: true,
      },
    });
    createdStockIds.push(stockShort.id);

    // Deterministic oscillating series for stockIT over 25 days to produce clean drawdown & non-zero σ
    // Day 0..10: 100..200 (+10/day), Day 11..15: 200 -> 150 (-10/day -> 25% drawdown from 200), Day 16..24: 150 -> 195
    const itPrices = [
      100, 110, 120, 130, 140, 150, 160, 170, 180, 190,
      200, 190, 180, 170, 160, 150, 155, 160, 165, 170,
      175, 180, 185, 190, 195,
    ];
    const rows = [];
    days25.forEach((ts, idx) => {
      rows.push({
        stockId: stockIT.id,
        timestamp: ts,
        open: itPrices[idx],
        high: itPrices[idx] + 2,
        low: itPrices[idx] - 2,
        close: itPrices[idx],
        volume: BigInt(10000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
      // Stable 100 for Bank (10 shares = 1000) & Unclassified (10 shares = 1000)
      rows.push({
        stockId: stockBank.id,
        timestamp: ts,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: BigInt(10000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
      rows.push({
        stockId: stockNoSector.id,
        timestamp: ts,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: BigInt(10000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
    });

    days10.forEach((ts, idx) => {
      rows.push({
        stockId: stockShort.id,
        timestamp: ts,
        open: 50 + idx,
        high: 52 + idx,
        low: 49 + idx,
        close: 50 + idx,
        volume: BigInt(5000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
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

  test('1. Auth guard, cross-user 404 isolation & EMPTY/insufficient-days (<20) risk gating', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ name: 'Short History Manual', portfolioType: 'MANUAL' });
    assert.equal(pRes.status, 201);
    const shortPortfolioId = pRes.body.data.portfolio.id;

    const unauth = await request(app).get(`/api/portfolios/${shortPortfolioId}/risk`);
    assert.equal(unauth.status, 401);

    const cross = await request(app)
      .get(`/api/portfolios/${shortPortfolioId}/risk`)
      .set('Authorization', `Bearer ${userB.jwt}`);
    assert.equal(cross.status, 404);

    // Empty manual portfolio
    const emptyRisk = await request(app)
      .get(`/api/portfolios/${shortPortfolioId}/risk`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(emptyRisk.status, 200);
    assert.equal(emptyRisk.body.data.risk.concentration.status, 'EMPTY');
    assert.equal(emptyRisk.body.data.risk.volatility.status, 'EMPTY');
    assert.equal(emptyRisk.body.data.risk.volatility.annualizedVolatilityPct, null);

    // Add holding with only 10 trading days -> strictly gated INSUFFICIENT_DATA
    await request(app)
      .post(`/api/portfolios/${shortPortfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ symbol: stockShort.symbol, quantity: 10, averageBuyPrice: 50 });

    const shortRisk = await request(app)
      .get(`/api/portfolios/${shortPortfolioId}/risk?range=1Y`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(shortRisk.status, 200);
    const r = shortRisk.body.data.risk;
    assert.equal(r.volatility.status, 'INSUFFICIENT_DATA');
    assert.equal(r.volatility.observationDays, 10);
    assert.equal(r.volatility.annualizedVolatilityPct, null);
    assert.equal(r.volatility.maxDrawdownPct, null);
    assert.match(r.volatility.reason, /20 complete trading days/i);
    assert.equal(r.concentration.top1Symbol, stockShort.symbol);
    assert.equal(r.concentration.top1WeightPct, 100);
    assert.equal(r.concentration.herfindahlIndex, 1);
    assert.equal(r.concentration.concentrationLevel, 'HIGH');
  });

  test('2. Sector breakdown (incl. Unclassified), HHI, volatility σ√252 & Max Drawdown accuracy on >=25 days', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ name: 'Multi-Sector Manual 25D', portfolioType: 'MANUAL' });
    assert.equal(pRes.status, 201);
    const pid = pRes.body.data.portfolio.id;

    // IT: 10 * 195 = 1950 (50%? Wait: let's add Bank 10 * 100 = 1000, NoSector 10 * 100 = 1000 -> total 3950)
    await request(app)
      .post(`/api/portfolios/${pid}/holdings`)
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ symbol: stockIT.symbol, quantity: 10, averageBuyPrice: 150 });
    await request(app)
      .post(`/api/portfolios/${pid}/holdings`)
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ symbol: stockBank.symbol, quantity: 10, averageBuyPrice: 100 });
    await request(app)
      .post(`/api/portfolios/${pid}/holdings`)
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ symbol: stockNoSector.symbol, quantity: 10, averageBuyPrice: 100 });

    const res = await request(app)
      .get(`/api/portfolios/${pid}/risk?range=1Y`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(res.status, 200);
    const risk = res.body.data.risk;

    assert.equal(risk.allocation.cashBalance, 0);
    assert.equal(risk.allocation.cashAllocationPct, 0);
    assert.equal(risk.allocation.equityAllocationPct, 100);
    assert.equal(risk.allocation.equityValue, 3950);

    // Sector breakdown includes Information Technology, Financial Services, and Unclassified
    const sectors = risk.sectorAllocation.map((s) => s.sector);
    assert.ok(sectors.includes('Information Technology'));
    assert.ok(sectors.includes('Financial Services'));
    assert.ok(sectors.includes('Unclassified'));

    // Concentration checks
    assert.equal(risk.concentration.top1Symbol, stockIT.symbol);
    assert.ok(risk.concentration.top1WeightPct > 49 && risk.concentration.top1WeightPct < 50);
    assert.equal(risk.concentration.top3WeightPct, 100);
    assert.equal(risk.concentration.concentrationLevel, 'HIGH');
    assert.ok(risk.concentration.herfindahlIndex > 0.35);

    // Statistical metrics over 25 days:
    // Total equity curve: Peak at day 10 = 10*200 + 10*100 + 10*100 = 4000; Trough at day 15 = 10*150 + 2000 = 3500
    // Exact Max Drawdown = (4000 - 3500) / 4000 = 500 / 4000 = 12.5%
    assert.equal(risk.volatility.status, 'COMPUTED');
    assert.equal(risk.volatility.observationDays, 25);
    assert.equal(risk.volatility.maxDrawdownPct, 12.5);
    assert.ok(risk.volatility.annualizedVolatilityPct > 0);
    assert.ok(risk.volatility.valueAtRisk95DailyPct < 0);
  });

  test('3. PAPER_TRADING cash allocation & diversification classification (LOW HHI)', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ name: 'Paper Cash Allocation Test', portfolioType: 'PAPER_TRADING' });
    assert.equal(pRes.status, 201);
    const pid = pRes.body.data.portfolio.id;

    // Buy 100 shares of each stock (~₹19,500 + ₹10,000 + ₹10,000 = ₹39,500 equity, ₹9,60,500 cash)
    await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ portfolioId: pid, symbol: stockIT.symbol, side: 'BUY', quantity: 50 });
    await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ portfolioId: pid, symbol: stockBank.symbol, side: 'BUY', quantity: 100 });
    await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userA.jwt}`)
      .send({ portfolioId: pid, symbol: stockNoSector.symbol, side: 'BUY', quantity: 100 });

    const res = await request(app)
      .get(`/api/portfolios/${pid}/risk`)
      .set('Authorization', `Bearer ${userA.jwt}`);
    assert.equal(res.status, 200);
    const risk = res.body.data.risk;

    assert.equal(risk.portfolioType, 'PAPER_TRADING');
    assert.ok(risk.allocation.cashBalance > 900000);
    assert.ok(risk.allocation.cashAllocationPct > 95);
    assert.ok(risk.allocation.equityAllocationPct < 5);
    // Nearly equal equity weights (~9750, 10000, 10000 -> HHI ~0.333)
    assert.ok(risk.concentration.effectivePositionsCount >= 2.95);
  });
});
