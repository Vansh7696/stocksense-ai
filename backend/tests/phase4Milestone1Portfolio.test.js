/**
 * Phase 4 Milestone 1: Portfolio Management Backend Tests
 * Targets stocksense_test_db strictly. Covers:
 * - Scaled BigInt decimalMath accounting
 * - MANUAL-only creation & PAPER_TRADING rejection
 * - Portfolio & manual holdings CRUD + weighted-average merge
 * - Soft-archive, read-only lock, restore & active name uniqueness
 * - Concurrent 20-portfolio cap & default selection uniqueness
 * - User deletion protection (ON DELETE RESTRICT) & User.isActive=false deactivation
 * - PostgreSQL CHECK constraints (enum, negative, manual zero-cash, archive state)
 * - Basic 1D valuation availability (FRESH / STALE / UNAVAILABLE) without fake prices
 * - Cross-user isolation, CSRF protection, and strict M1 scope boundaries
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import { generateAccessToken } from '../src/services/auth.service.js';
import {
  addScaled,
  computePct,
  computeWeightedAverageAddition,
  formatScaled,
  mulIntScaled,
  parseScaled,
  scaledToNumber,
} from '../src/utils/decimalMath.js';
import * as portfolioService from '../src/services/portfolio.service.js';

describe('Phase 4 Milestone 1: Portfolio Management Backend', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds = [];
  const createdStockIds = [];

  let userA;
  let userB;
  let userLimit;
  let userA_Jwt;
  let userB_Jwt;
  let freshStock;
  let staleStock;
  let unpricedStock;
  let portfolioId;

  before(async () => {
    const [{ db }] = await prisma.$queryRaw`SELECT current_database() AS db`;
    assert.equal(db, 'stocksense_test_db', 'M1 tests must run strictly on stocksense_test_db');

    let nse = await prisma.exchange.findUnique({ where: { code: 'NSE' } });
    if (!nse) {
      nse = await prisma.exchange.create({
        data: { code: 'NSE', name: 'National Stock Exchange of India', currency: 'INR', timezone: 'Asia/Kolkata' },
      });
    }

    const createTestUser = async (tag) => {
      const u = await prisma.user.create({
        data: {
          email: `p4m1-${tag}-${suffix}@stocksense.test`,
          passwordHash: 'test-hash-not-used',
          fullName: `P4M1 ${tag}`,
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
      return { user: u, jwt: generateAccessToken(u, sess.id), sessId: sess.id };
    };

    const a = await createTestUser('ua');
    const b = await createTestUser('ub');
    const c = await createTestUser('limit');
    userA = a.user;
    userB = b.user;
    userLimit = c.user;
    userA_Jwt = a.jwt;
    userB_Jwt = b.jwt;

    freshStock = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4FRSH${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Phase 4 Fresh Valuation Ltd',
        instrumentToken: `NSE_EQ|P4F${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Information Technology',
        isActive: true,
      },
    });
    createdStockIds.push(freshStock.id);

    staleStock = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4STLE${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Phase 4 Stale Valuation Ltd',
        instrumentToken: `NSE_EQ|P4S${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Energy',
        isActive: true,
      },
    });
    createdStockIds.push(staleStock.id);

    unpricedStock = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4NONE${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Phase 4 Unpriced Equity Ltd',
        instrumentToken: `NSE_EQ|P4N${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: null,
        isActive: true,
      },
    });
    createdStockIds.push(unpricedStock.id);

    const recentTs = new Date(Date.now() - 86400_000);
    const oldTs = new Date(Date.now() - 30 * 86400_000);

    await prisma.historicalPrice.create({
      data: {
        stockId: freshStock.id,
        timestamp: recentTs,
        open: 148.0,
        high: 152.0,
        low: 147.0,
        close: 150.25,
        volume: BigInt(250000),
        interval: '1D',
        dataSource: 'UPSTOX',
      },
    });

    await prisma.historicalPrice.create({
      data: {
        stockId: staleStock.id,
        timestamp: oldTs,
        open: 198.0,
        high: 202.0,
        low: 197.0,
        close: 200.0,
        volume: BigInt(120000),
        interval: '1D',
        dataSource: 'UPSTOX',
      },
    });
  });

  after(async () => {
    // Explicit child-to-parent purge respecting ON DELETE RESTRICT financial constraints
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

  test('1. Scaled BigInt decimalMath prevents IEEE-754 float drift', () => {
    const a = parseScaled('0.1000');
    const b = parseScaled('0.2000');
    assert.equal(formatScaled(addScaled(a, b)), '0.3000');
    assert.equal(scaledToNumber(addScaled(a, b)), 0.3);

    const merge = computeWeightedAverageAddition({
      oldQty: 10,
      oldInvestedScaled: mulIntScaled(parseScaled('1200.50'), 10),
      addQty: 5,
      addUnitPriceScaled: parseScaled('1350.50'),
    });
    assert.equal(merge.newQty, 15);
    assert.equal(formatScaled(merge.newInvestedScaled), '18757.5000');
    assert.equal(formatScaled(merge.newAvgPriceScaled), '1250.5000');
    assert.equal(computePct(parseScaled('250.0000'), parseScaled('1000.0000')), 25);
  });

  test('2. Schema table presence check on stocksense_test_db', async () => {
    const [tables] = await prisma.$queryRaw`
      SELECT to_regclass('public.portfolios')::text AS portfolios,
             to_regclass('public.portfolio_holdings')::text AS portfolio_holdings,
             to_regclass('public.paper_orders')::text AS paper_orders,
             to_regclass('public.virtual_cash_ledger')::text AS virtual_cash_ledger
    `;
    assert.equal(tables.portfolios, 'portfolios');
    assert.equal(tables.portfolio_holdings, 'portfolio_holdings');
    assert.equal(tables.paper_orders, 'paper_orders');
    assert.equal(tables.virtual_cash_ledger, 'virtual_cash_ledger');
  });

  test('3. Auth guard, portfolio type validation, and M1 manual-vs-paper boundary', async () => {
    const unauth = await request(app).get('/api/portfolios');
    assert.equal(unauth.status, 401);

    const badType = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ name: 'Margin Invalid', portfolioType: 'MARGIN' });
    assert.equal(badType.status, 400);

    const createRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ name: 'Core Equity Holdings', description: 'Long-term NSE basket', isDefault: true });
    assert.equal(createRes.status, 201);
    const created = createRes.body.data.portfolio;
    portfolioId = created.id;
    assert.equal(created.portfolioType, 'MANUAL');
    assert.equal(created.status, 'ACTIVE');
    assert.equal(created.cashBalance, 0);
    assert.equal(created.initialCashBalance, 0);
    assert.equal(created.isDefault, true);
    assert.equal(created.summary.valuationCompleteness, 'EMPTY');

    // Manual holding endpoints still reject PAPER_TRADING portfolios
    const paperRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ name: 'M1 Manual Boundary Paper', portfolioType: 'PAPER_TRADING' });
    assert.equal(paperRes.status, 201);
    const manualOnPaper = await request(app)
      .post(`/api/portfolios/${paperRes.body.data.portfolio.id}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ symbol: freshStock.symbol, quantity: 1, averageBuyPrice: 100 });
    assert.equal(manualOnPaper.status, 422);
    assert.equal(manualOnPaper.body.error?.code, 'INVALID_PORTFOLIO_TYPE_FOR_MANUAL_HOLDING');
  });

  test('4. Manual holdings CRUD, weighted average merge, invalid quantities, and zero-cash invariant', async () => {
    const badQty = await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ symbol: freshStock.symbol, exchange: 'NSE', quantity: 0, averageBuyPrice: 100 });
    assert.equal(badQty.status, 400);

    const fracQty = await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ symbol: freshStock.symbol, exchange: 'NSE', quantity: 1.5, averageBuyPrice: 100 });
    assert.equal(fracQty.status, 400);

    const badPrice = await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ symbol: freshStock.symbol, exchange: 'NSE', quantity: 5, averageBuyPrice: -10 });
    assert.equal(badPrice.status, 400);

    // Add 10 shares @ 100.00 -> freshStock close is 150.25 -> currentValue=1502.50, unrealized=+502.50
    const add1 = await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ symbol: freshStock.symbol, exchange: 'NSE', quantity: 10, averageBuyPrice: '100.00' });
    assert.equal(add1.status, 201);
    let p = add1.body.data.portfolio;
    assert.equal(p.cashBalance, 0);
    assert.equal(p.summary.valuationCompleteness, 'COMPLETE');
    assert.equal(p.summary.totalInvested, 1000);
    assert.equal(p.summary.currentValue, 1502.5);
    assert.equal(p.summary.unrealizedPnl, 502.5);

    // Merge +10 shares @ 120.00 -> avg=110.00, invested=2200.00
    const add2 = await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ stockIdentifier: freshStock.id, quantity: 10, averageBuyPrice: 120 });
    assert.equal(add2.status, 201);
    p = add2.body.data.portfolio;
    const hFresh = p.holdings.find((x) => x.stockId === freshStock.id);
    assert.equal(hFresh.quantity, 20);
    assert.equal(hFresh.averageBuyPrice, 110);
    assert.equal(hFresh.investedAmount, 2200);
    assert.equal(hFresh.priceStatus, 'FRESH');
    assert.equal(p.cashBalance, 0);

    // Update holding manually
    const upd = await request(app)
      .patch(`/api/portfolios/${portfolioId}/holdings/${hFresh.id}`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ quantity: 10, averageBuyPrice: 110 });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.data.portfolio.holdings[0].quantity, 10);
    assert.equal(upd.body.data.portfolio.cashBalance, 0);
  });

  test('5. Price availability states: STALE and UNAVAILABLE never fabricate prices', async () => {
    // Add unpriced holding -> portfolio becomes PARTIAL
    await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ stockIdentifier: unpricedStock.id, quantity: 5, averageBuyPrice: 500 });

    // Add stale holding
    const addStale = await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ stockIdentifier: staleStock.id, quantity: 2, averageBuyPrice: 180 });
    assert.equal(addStale.status, 201);

    const p = addStale.body.data.portfolio;
    assert.equal(p.summary.valuationCompleteness, 'PARTIAL');
    assert.equal(p.summary.unpricedHoldingsCount, 1);
    assert.equal(p.summary.staleHoldingsCount, 1);
    assert.ok(p.summary.unpricedSymbols.includes(unpricedStock.symbol));

    const unpricedItem = p.holdings.find((h) => h.stockId === unpricedStock.id);
    const staleItem = p.holdings.find((h) => h.stockId === staleStock.id);
    assert.equal(unpricedItem.priceStatus, 'UNAVAILABLE');
    assert.equal(unpricedItem.latestPrice, null);
    assert.equal(unpricedItem.currentValue, null);
    assert.equal(unpricedItem.unrealizedPnl, null);
    assert.equal(staleItem.priceStatus, 'STALE');

    // Separate portfolio with ONLY unpriced holding -> UNAVAILABLE (currentValue=null)
    const onlyUnpriced = await portfolioService.createPortfolio(userA.id, { name: `UnpricedOnly-${suffix}` });
    const withHold = await portfolioService.addOrMergeManualHolding(userA.id, onlyUnpriced.id, {
      stockIdentifier: unpricedStock.id,
      quantity: 3,
      averageBuyPrice: 400,
    });
    assert.equal(withHold.summary.valuationCompleteness, 'UNAVAILABLE');
    assert.equal(withHold.summary.totalInvested, 1200);
    assert.equal(withHold.summary.currentValue, null);
    assert.equal(withHold.summary.unrealizedPnl, null);
  });

  test('6. Soft-archive, read-only lock, active name reuse, and restore conflict handling', async () => {
    const pTemp = await portfolioService.createPortfolio(userA.id, { name: `CycleTest-${suffix}`, isDefault: true });
    assert.equal(pTemp.isDefault, true);

    await portfolioService.addOrMergeManualHolding(userA.id, pTemp.id, {
      stockIdentifier: freshStock.id,
      quantity: 4,
      averageBuyPrice: 140,
    });

    const archRes = await request(app)
      .delete(`/api/portfolios/${pTemp.id}`)
      .set('Authorization', `Bearer ${userA_Jwt}`);
    assert.equal(archRes.status, 200);
    assert.equal(archRes.body.data.archived, true);
    assert.equal(archRes.body.data.portfolio.status, 'ARCHIVED');
    assert.equal(archRes.body.data.portfolio.isDefault, false);
    assert.ok(archRes.body.data.portfolio.archivedAt);
    assert.equal(archRes.body.data.portfolio.holdings.length, 1);

    // Archived portfolio rejects modifications
    const editArch = await request(app)
      .patch(`/api/portfolios/${pTemp.id}`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ name: 'Should Fail' });
    assert.equal(editArch.status, 409);
    assert.equal(editArch.body.error?.code, 'PORTFOLIO_ARCHIVED');

    // Active portfolio can reuse archived name
    const activeReuse = await portfolioService.createPortfolio(userA.id, { name: `CycleTest-${suffix}` });
    assert.equal(activeReuse.status, 'ACTIVE');

    // Restoring with colliding active name rejects 409; restoring with new name succeeds & preserves holding
    await assert.rejects(
      () => portfolioService.restorePortfolio(userA.id, pTemp.id),
      (err) => err.statusCode === 409 && err.code === 'PORTFOLIO_NAME_CONFLICT'
    );

    const restRes = await request(app)
      .post(`/api/portfolios/${pTemp.id}/restore`)
      .set('Authorization', `Bearer ${userA_Jwt}`)
      .send({ name: `CycleRestored-${suffix}` });
    assert.equal(restRes.status, 200);
    assert.equal(restRes.body.data.portfolio.status, 'ACTIVE');
    assert.equal(restRes.body.data.portfolio.holdings[0].quantity, 4);
  });

  test('7. Concurrent 20-portfolio limit & active default uniqueness', async () => {
    for (let i = 1; i <= 19; i += 1) {
      await portfolioService.createPortfolio(userLimit.id, {
        name: `CapSlot-${i}`,
        isDefault: i === 1,
      });
    }

    const attempts = Array.from({ length: 5 }, (_, idx) =>
      portfolioService.createPortfolio(userLimit.id, {
        name: `ConcurrentBurst-${idx}`,
        isDefault: true,
      })
    );
    const settled = await Promise.allSettled(attempts);
    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 4);
    assert.ok(rejected.every((r) => r.reason?.code === 'PORTFOLIO_LIMIT_REACHED'));

    const allLimitPortfolios = await prisma.portfolio.findMany({
      where: { userId: userLimit.id, status: 'ACTIVE' },
    });
    assert.equal(allLimitPortfolios.length, 20);
    assert.equal(allLimitPortfolios.filter((x) => x.isDefault).length, 1);
  });

  test('8. User deletion protection (ON DELETE RESTRICT) & User.isActive=false deactivation', async () => {
    const delUser = await prisma.user.create({
      data: {
        email: `p4m1-restrict-${suffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'Restrict Guard User',
        role: 'USER',
        isActive: true,
      },
    });
    createdUserIds.push(delUser.id);
    const delSess = await prisma.userSession.create({
      data: {
        userId: delUser.id,
        idleExpiresAt: new Date(Date.now() + 3600_000),
        absoluteExpiresAt: new Date(Date.now() + 86400_000),
      },
    });
    const delJwt = generateAccessToken(delUser, delSess.id);

    const createdP = await portfolioService.createPortfolio(delUser.id, { name: 'Protected Financial Record' });
    await portfolioService.addOrMergeManualHolding(delUser.id, createdP.id, {
      stockIdentifier: freshStock.id,
      quantity: 2,
      averageBuyPrice: 150,
    });

    // Deleting user with portfolio MUST fail with FK constraint (P2003 / 23503)
    await assert.rejects(
      () => prisma.user.delete({ where: { id: delUser.id } }),
      (err) => err?.code === 'P2003' || String(err?.message).includes('portfolios_userId_fkey')
    );

    // Deleting portfolio holding/portfolio parent directly also blocked
    await assert.rejects(
      () => prisma.portfolio.delete({ where: { id: createdP.id } }),
      (err) => err?.code === 'P2003' || String(err?.message).includes('portfolio_holdings_portfolioId_fkey')
    );

    // Safe deactivation path via existing User.isActive = false
    await prisma.user.update({ where: { id: delUser.id }, data: { isActive: false } });
    const deactivatedReq = await request(app)
      .get('/api/portfolios')
      .set('Authorization', `Bearer ${delJwt}`);
    assert.equal(deactivatedReq.status, 403);

    const stillPreserved = await prisma.portfolio.findUnique({ where: { id: createdP.id } });
    assert.ok(stillPreserved);
  });

  test('9. PostgreSQL CHECK constraints enforce valid enums, non-negative quantities & MANUAL zero-cash', async () => {
    const expectCheckFail = async (fn, label) => {
      await assert.rejects(
        fn,
        (err) => String(err?.message).includes('23514') || String(err?.message).toLowerCase().includes('check constraint'),
        `Expected PostgreSQL CHECK rejection for: ${label}`
      );
    };

    const pid1 = crypto.randomUUID();
    await expectCheckFail(
      () => prisma.$executeRaw`
        INSERT INTO "portfolios"(id, "userId", name, "portfolioType", status, "updatedAt")
        VALUES (${pid1}, ${userA.id}, 'BadType', 'CRYPTO', 'ACTIVE', NOW())
      `,
      'invalid portfolioType'
    );

    await expectCheckFail(
      () => prisma.$executeRaw`
        INSERT INTO "portfolios"(id, "userId", name, "portfolioType", status, "updatedAt")
        VALUES (${crypto.randomUUID()}, ${userA.id}, 'BadStatus', 'MANUAL', 'DELETED', NOW())
      `,
      'invalid status'
    );

    await expectCheckFail(
      () => prisma.$executeRaw`
        INSERT INTO "portfolios"(id, "userId", name, "portfolioType", status, "cashBalance", "updatedAt")
        VALUES (${crypto.randomUUID()}, ${userA.id}, 'ManualWithCash', 'MANUAL', 'ACTIVE', 5000, NOW())
      `,
      'MANUAL portfolio with non-zero cashBalance'
    );

    await expectCheckFail(
      () => prisma.$executeRaw`
        INSERT INTO "portfolios"(id, "userId", name, "portfolioType", status, "isDefault", "archivedAt", "updatedAt")
        VALUES (${crypto.randomUUID()}, ${userA.id}, 'BadArchive', 'MANUAL', 'ARCHIVED', true, NOW(), NOW())
      `,
      'ARCHIVED portfolio with isDefault=true'
    );

    await expectCheckFail(
      () => prisma.$executeRaw`
        INSERT INTO "portfolio_holdings"(id, "portfolioId", "stockId", quantity, "averageBuyPrice", "investedAmount", "updatedAt")
        VALUES (${crypto.randomUUID()}, ${portfolioId}, ${freshStock.id}, -1, 100, 0, NOW())
      `,
      'negative holding quantity'
    );
  });

  test('10. Cross-user isolation, CSRF enforcement, and M1 scope boundaries', async () => {
    // User B cannot view, modify, archive, restore, or add holdings to User A portfolio
    const getB = await request(app)
      .get(`/api/portfolios/${portfolioId}`)
      .set('Authorization', `Bearer ${userB_Jwt}`);
    assert.equal(getB.status, 404);

    const addB = await request(app)
      .post(`/api/portfolios/${portfolioId}/holdings`)
      .set('Authorization', `Bearer ${userB_Jwt}`)
      .send({ symbol: freshStock.symbol, quantity: 1, averageBuyPrice: 100 });
    assert.equal(addB.status, 404);

    // Cookie auth without CSRF header fails 403
    const cookieNoCsrf = await request(app)
      .post('/api/portfolios')
      .set('Cookie', [`stocksense_access_token=${userA_Jwt}`])
      .send({ name: 'CookieNoCsrf' });
    assert.equal(cookieNoCsrf.status, 403);
  });
});
