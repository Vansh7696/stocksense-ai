/**
 * Phase 4 Milestone 2: Paper Trading Engine Backend Tests
 * Targets stocksense_test_db strictly. Covers:
 * - PAPER_TRADING creation with fixed ₹10,00,000 virtual cash & unique INITIAL_DEPOSIT ledger
 * - Composite ownership FKs ((portfolioId, userId) -> portfolios, (orderId, portfolioId, userId) -> paper_orders)
 * - PostgreSQL CHECK constraints (enums, negative values, EXECUTED vs REJECTED execution fields)
 * - ON DELETE RESTRICT across User, Portfolio, and PaperOrder history
 * - Simulated BUY, weighted-average BUY merge, partial SELL, complete SELL & realized P&L math
 * - Stale/missing 1D price rejections, short-sell/cash rejections & audited REJECTED PaperOrder persistence
 * - Virtual cash TOPUP / WITHDRAW accounting & reconciliation invariant
 * - Idempotency replay/conflict (409), transactional rollback on injected failure, concurrent race safety
 * - CSRF, cross-user isolation, and archived portfolio preservation
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import { generateAccessToken } from '../src/services/auth.service.js';
import { getLatestExpectedCompletedTradingDay } from '../src/utils/tradingCalendar.js';
import * as paperTradingService from '../src/services/paperTrading.service.js';

describe('Phase 4 Milestone 2: Paper Trading Engine Backend', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds = [];
  const createdStockIds = [];

  let userCore;
  let userReject;
  let userCash;
  let userConcur;
  let userOther;

  let stockA;
  let stockB;
  let staleStock;
  let unpricedStock;

  let paperPortfolioId;
  let manualPortfolioId;
  let firstOrderId;

  const createTestUser = async (tag) => {
    const u = await prisma.user.create({
      data: {
        email: `p4m2-${tag}-${suffix}@stocksense.test`,
        passwordHash: 'test-hash-not-used',
        fullName: `P4M2 ${tag}`,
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

  before(async () => {
    const [{ db }] = await prisma.$queryRaw`SELECT current_database() AS db`;
    assert.equal(db, 'stocksense_test_db', 'M2 tests must run strictly on stocksense_test_db');

    let nse = await prisma.exchange.findUnique({ where: { code: 'NSE' } });
    if (!nse) {
      nse = await prisma.exchange.create({
        data: { code: 'NSE', name: 'National Stock Exchange of India', currency: 'INR', timezone: 'Asia/Kolkata' },
      });
    }

    userCore = await createTestUser('core');
    userReject = await createTestUser('reject');
    userCash = await createTestUser('cash');
    userConcur = await createTestUser('concur');
    userOther = await createTestUser('other');

    const freshDay = getLatestExpectedCompletedTradingDay(new Date(), process.env.MARKET_DATA_SERVE_MAX_DATE) || '2026-12-04';
    const freshTs = new Date(`${freshDay}T00:00:00.000Z`);

    stockA = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4M2A${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Paper Trade Alpha Ltd',
        instrumentToken: `NSE_EQ|P4M2A${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Information Technology',
        isActive: true,
      },
    });
    createdStockIds.push(stockA.id);

    stockB = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4M2B${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Paper Trade Beta Ltd',
        instrumentToken: `NSE_EQ|P4M2B${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Financial Services',
        isActive: true,
      },
    });
    createdStockIds.push(stockB.id);

    staleStock = await prisma.stock.create({
      data: {
        exchangeId: nse.id,
        symbol: `P4M2S${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Paper Trade Stale Ltd',
        instrumentToken: `NSE_EQ|P4M2S${suffix}`,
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
        symbol: `P4M2U${suffix.slice(0, 4).toUpperCase()}`,
        companyName: 'Paper Trade Unpriced Ltd',
        instrumentToken: `NSE_EQ|P4M2U${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Healthcare',
        isActive: true,
      },
    });
    createdStockIds.push(unpricedStock.id);

    await prisma.historicalPrice.createMany({
      data: [
        {
          stockId: stockA.id,
          timestamp: freshTs,
          open: 990.0,
          high: 1015.0,
          low: 985.0,
          close: 1000.0,
          volume: BigInt(100000),
          interval: '1D',
          dataSource: 'UPSTOX',
        },
        {
          stockId: stockB.id,
          timestamp: freshTs,
          open: 495.0,
          high: 505.0,
          low: 490.0,
          close: 500.0,
          volume: BigInt(90000),
          interval: '1D',
          dataSource: 'UPSTOX',
        },
        {
          stockId: staleStock.id,
          timestamp: new Date('2024-06-03T00:00:00.000Z'),
          open: 200.0,
          high: 210.0,
          low: 195.0,
          close: 205.0,
          volume: BigInt(50000),
          interval: '1D',
          dataSource: 'UPSTOX',
        },
      ],
    });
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

  test('1. PAPER_TRADING creation initializes fixed ₹10,00,000 cash + single INITIAL_DEPOSIT ledger', async () => {
    const manualRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .send({ name: 'Manual Core Basket', portfolioType: 'MANUAL' });
    assert.equal(manualRes.status, 201);
    manualPortfolioId = manualRes.body.data.portfolio.id;
    assert.equal(manualRes.body.data.portfolio.cashBalance, 0);

    const paperRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .send({ name: 'NSE Paper Simulator', portfolioType: 'PAPER_TRADING', isDefault: true });
    assert.equal(paperRes.status, 201);
    const p = paperRes.body.data.portfolio;
    paperPortfolioId = p.id;

    assert.equal(p.portfolioType, 'PAPER_TRADING');
    assert.equal(p.initialCashBalance, 1000000);
    assert.equal(p.cashBalance, 1000000);
    assert.equal(p.realizedPnl, 0);

    // Duplicate INITIAL_DEPOSIT blocked by partial unique index
    await assert.rejects(
      () =>
        prisma.virtualCashLedger.create({
          data: {
            portfolioId: paperPortfolioId,
            userId: userCore.user.id,
            entryType: 'INITIAL_DEPOSIT',
            amount: '1000000.0000',
            balanceAfter: '2000000.0000',
            description: 'Duplicate initial deposit attempt',
          },
        }),
      (err) => String(err?.code) === 'P2002' || String(err?.message).includes('23505') || String(err?.message).includes('Unique constraint')
    );

    const ledgerRes = await request(app)
      .get(`/api/paper-trading/ledger?portfolioId=${paperPortfolioId}`)
      .set('Authorization', `Bearer ${userCore.jwt}`);
    assert.equal(ledgerRes.status, 200);
    assert.equal(ledgerRes.body.data.entries.length, 1);
    assert.equal(ledgerRes.body.data.entries[0].entryType, 'INITIAL_DEPOSIT');
    assert.equal(ledgerRes.body.data.entries[0].amount, 1000000);
  });

  test('2. Simulated BUY, weighted-average merge, partial SELL & complete SELL accounting', async () => {
    // 1) Initial BUY: 10 shares @ ₹1,000 = ₹10,000
    const buy1Res = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .set('Idempotency-Key', `buy1-${suffix}`)
      .send({
        portfolioId: paperPortfolioId,
        symbol: stockA.symbol,
        side: 'BUY',
        orderType: 'MARKET',
        quantity: 10,
      });
    assert.equal(buy1Res.status, 201);
    firstOrderId = buy1Res.body.data.order.id;
    assert.equal(buy1Res.body.data.order.status, 'EXECUTED');
    assert.equal(buy1Res.body.data.order.executedPrice, 1000);
    assert.equal(buy1Res.body.data.order.totalValue, 10000);
    assert.equal(buy1Res.body.data.order.priceSource, 'UPSTOX');
    assert.ok(buy1Res.body.data.order.priceTimestamp);
    assert.match(buy1Res.body.data.order.disclosure, /end-of-day/i);
    assert.equal(buy1Res.body.data.portfolio.cashBalance, 990000);

    // 2) Move persisted close of stockA to ₹1,300 to test weighted avg BUY + realized P&L on SELL
    await prisma.historicalPrice.updateMany({
      where: { stockId: stockA.id, interval: '1D' },
      data: { close: 1300.0 },
    });

    // 2nd BUY: 10 shares @ ₹1,300 = ₹13,000 -> total 20 shares, invested ₹23,000, avg ₹1,150
    const buy2Res = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .send({
        portfolioId: paperPortfolioId,
        symbol: stockA.symbol,
        side: 'BUY',
        quantity: 10,
      });
    assert.equal(buy2Res.status, 201);
    const holdingAfterBuy2 = buy2Res.body.data.portfolio.holdings.find((h) => h.symbol === stockA.symbol);
    assert.equal(holdingAfterBuy2.quantity, 20);
    assert.equal(holdingAfterBuy2.averageBuyPrice, 1150);
    assert.equal(holdingAfterBuy2.investedAmount, 23000);
    assert.equal(buy2Res.body.data.portfolio.cashBalance, 977000);

    // 3) Partial SELL: sell 5 shares @ ₹1,300 -> proceeds ₹6,500, cost basis relieved = 5 * 1,150 = ₹5,750, realized P&L = +₹750
    const sellPartialRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .send({
        portfolioId: paperPortfolioId,
        symbol: stockA.symbol,
        side: 'SELL',
        quantity: 5,
      });
    assert.equal(sellPartialRes.status, 201);
    assert.equal(sellPartialRes.body.data.order.realizedPnl, 750);
    const holdingAfterPartial = sellPartialRes.body.data.portfolio.holdings.find((h) => h.symbol === stockA.symbol);
    assert.equal(holdingAfterPartial.quantity, 15);
    assert.equal(holdingAfterPartial.averageBuyPrice, 1150); // Preserved on partial sell
    assert.equal(holdingAfterPartial.investedAmount, 17250);
    assert.equal(sellPartialRes.body.data.portfolio.cashBalance, 983500);
    assert.equal(sellPartialRes.body.data.portfolio.realizedPnl, 750);

    // 4) Complete SELL of remaining 15 shares @ ₹1,400
    await prisma.historicalPrice.updateMany({
      where: { stockId: stockA.id, interval: '1D' },
      data: { close: 1400.0 },
    });
    const sellAllRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .send({
        portfolioId: paperPortfolioId,
        symbol: stockA.symbol,
        side: 'SELL',
        quantity: 15,
      });
    assert.equal(sellAllRes.status, 201);
    // Proceeds 15 * 1400 = 21000, cost relieved = 17250, realized = 3750
    assert.equal(sellAllRes.body.data.order.realizedPnl, 3750);
    assert.equal(sellAllRes.body.data.portfolio.holdings.length, 0);
    assert.equal(sellAllRes.body.data.portfolio.cashBalance, 1004500);
    assert.equal(sellAllRes.body.data.portfolio.realizedPnl, 4500);

    // Verify full mathematical reconciliation
    const recon = await paperTradingService.verifyPortfolioReconciliation(paperPortfolioId);
    assert.equal(recon.reconciled, true);
    assert.equal(recon.cashMatchesLedger, true);
    assert.equal(recon.realizedMatchesOrders, true);
    assert.equal(recon.identityHolds, true);
  });

  test('3. Idempotency replay returns original order (200) and mismatched payload returns 409', async () => {
    const replayRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .set('Idempotency-Key', `buy1-${suffix}`)
      .send({
        portfolioId: paperPortfolioId,
        symbol: stockA.symbol,
        side: 'BUY',
        orderType: 'MARKET',
        quantity: 10,
      });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.body.data.idempotentReplay, true);
    assert.equal(replayRes.body.data.order.id, firstOrderId);

    const conflictRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .set('Idempotency-Key', `buy1-${suffix}`)
      .send({
        portfolioId: paperPortfolioId,
        symbol: stockA.symbol,
        side: 'BUY',
        orderType: 'MARKET',
        quantity: 15,
      });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.body.error?.code, 'IDEMPOTENCY_KEY_CONFLICT');
  });

  test('4. Rejections: fractional qty, unsupported orderType, insufficient cash, short-sell, stale/missing prices persist audited REJECTED rows', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userReject.jwt}`)
      .send({ name: 'Reject Audit Portfolio', portfolioType: 'PAPER_TRADING' });
    assert.equal(pRes.status, 201);
    const rejPortfolioId = pRes.body.data.portfolio.id;

    // Fractional share rejected 400
    const fracRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userReject.jwt}`)
      .send({ portfolioId: rejPortfolioId, symbol: stockB.symbol, side: 'BUY', quantity: 1.5 });
    assert.equal(fracRes.status, 400);
    assert.equal(fracRes.body.error?.code, 'INVALID_ORDER_QUANTITY');

    // Unsupported LIMIT order rejected 400
    const limitRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userReject.jwt}`)
      .send({ portfolioId: rejPortfolioId, symbol: stockB.symbol, side: 'BUY', orderType: 'LIMIT', quantity: 1 });
    assert.equal(limitRes.status, 400);
    assert.equal(limitRes.body.error?.code, 'INVALID_ORDER_TYPE');

    // Insufficient cash: 5000 * ₹500 = ₹25,00,000 > ₹10,00,000
    const noCashRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userReject.jwt}`)
      .send({ portfolioId: rejPortfolioId, symbol: stockB.symbol, side: 'BUY', quantity: 5000 });
    assert.equal(noCashRes.status, 422);
    assert.equal(noCashRes.body.error?.code, 'INSUFFICIENT_CASH');

    // Short selling when unheld
    const shortRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userReject.jwt}`)
      .send({ portfolioId: rejPortfolioId, symbol: stockB.symbol, side: 'SELL', quantity: 5 });
    assert.equal(shortRes.status, 422);
    assert.equal(shortRes.body.error?.code, 'INSUFFICIENT_SHARES');

    // Stale 1D price
    const staleRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userReject.jwt}`)
      .send({ portfolioId: rejPortfolioId, symbol: staleStock.symbol, side: 'BUY', quantity: 2 });
    assert.equal(staleRes.status, 422);
    assert.equal(staleRes.body.error?.code, 'MARKET_PRICE_STALE');

    // Unpriced stock (no 1D candle)
    const missingRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userReject.jwt}`)
      .send({ portfolioId: rejPortfolioId, symbol: unpricedStock.symbol, side: 'BUY', quantity: 2 });
    assert.equal(missingRes.status, 422);
    assert.equal(missingRes.body.error?.code, 'MARKET_PRICE_UNAVAILABLE');

    // Verify all 4 business rejections persisted REJECTED audit orders with NULL execution price/total
    const rejectedOrders = await prisma.paperOrder.findMany({
      where: { portfolioId: rejPortfolioId, status: 'REJECTED' },
    });
    assert.equal(rejectedOrders.length, 4);
    for (const row of rejectedOrders) {
      assert.equal(row.executedPrice, null);
      assert.equal(row.totalValue, null);
      assert.equal(row.priceTimestamp, null);
      assert.equal(row.priceSource, null);
      assert.ok(row.rejectionReason && row.rejectionReason.length > 5);
    }

    // Verify cash remained untouched at ₹10,00,000
    const recon = await paperTradingService.verifyPortfolioReconciliation(rejPortfolioId);
    assert.equal(recon.reconciled, true);
    assert.equal(recon.cashBalance, '1000000.0000');

    // Manual portfolio rejects paper orders (using userCore's manualPortfolioId)
    const manualOrderRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .send({ portfolioId: manualPortfolioId, symbol: stockB.symbol, side: 'BUY', quantity: 1 });
    assert.equal(manualOrderRes.status, 422);
    assert.equal(manualOrderRes.body.error?.code, 'INVALID_PORTFOLIO_TYPE_FOR_PAPER_TRADING');
  });

  test('5. Virtual cash TOPUP / WITHDRAW, over-withdraw rejection, and MANUAL portfolio cash block', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userCash.jwt}`)
      .send({ name: 'Cash Management Paper', portfolioType: 'PAPER_TRADING' });
    assert.equal(pRes.status, 201);
    const pid = pRes.body.data.portfolio.id;

    const topupRes = await request(app)
      .post(`/api/portfolios/${pid}/cash`)
      .set('Authorization', `Bearer ${userCash.jwt}`)
      .send({ action: 'TOPUP', amount: 250000, description: 'Extra capital allocation' });
    assert.equal(topupRes.status, 200);
    assert.equal(topupRes.body.data.portfolio.cashBalance, 1250000);

    const withdrawRes = await request(app)
      .post(`/api/portfolios/${pid}/cash`)
      .set('Authorization', `Bearer ${userCash.jwt}`)
      .send({ action: 'WITHDRAW', amount: 150000 });
    assert.equal(withdrawRes.status, 200);
    assert.equal(withdrawRes.body.data.portfolio.cashBalance, 1100000);

    const overWithdraw = await request(app)
      .post(`/api/portfolios/${pid}/cash`)
      .set('Authorization', `Bearer ${userCash.jwt}`)
      .send({ action: 'WITHDRAW', amount: 5000000 });
    assert.equal(overWithdraw.status, 422);
    assert.equal(overWithdraw.body.error?.code, 'INSUFFICIENT_CASH');

    // Manual portfolio rejects virtual cash topup
    const manualCash = await request(app)
      .post(`/api/portfolios/${manualPortfolioId}/cash`)
      .set('Authorization', `Bearer ${userCore.jwt}`)
      .send({ action: 'TOPUP', amount: 1000 });
    assert.equal(manualCash.status, 422);
    assert.equal(manualCash.body.error?.code, 'INVALID_PORTFOLIO_TYPE_FOR_CASH');

    const recon = await paperTradingService.verifyPortfolioReconciliation(pid);
    assert.equal(recon.reconciled, true);
    assert.equal(recon.netDeposits, '1100000.0000');
  });

  test('6. Composite ownership FKs, CHECK constraints & ON DELETE RESTRICT financial protection', async () => {
    const otherPaper = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userOther.jwt}`)
      .send({ name: 'Other User Paper', portfolioType: 'PAPER_TRADING' });
    assert.equal(otherPaper.status, 201);
    const otherPid = otherPaper.body.data.portfolio.id;

    // 1) Cross-user portfolio ownership FK violation on paper_orders
    await assert.rejects(
      () =>
        prisma.$executeRaw`
          INSERT INTO "paper_orders"(
            id, "portfolioId", "userId", "stockId", side, "orderType", quantity,
            "executedPrice", "totalValue", "priceTimestamp", "priceSource", status
          ) VALUES (
            ${crypto.randomUUID()}, ${paperPortfolioId}, ${userOther.user.id}, ${stockB.id}, 'BUY', 'MARKET', 1,
            500, 500, NOW(), 'UPSTOX', 'EXECUTED'
          )
        `,
      (err) => String(err?.message).includes('23503') || String(err?.message).toLowerCase().includes('foreign key')
    );

    // 2) Cross-portfolio order reference FK violation on virtual_cash_ledger (use a fresh REJECTED order without existing ledger row)
    const unlinkedOrder = await prisma.paperOrder.create({
      data: {
        portfolioId: paperPortfolioId,
        userId: userCore.user.id,
        stockId: stockB.id,
        side: 'BUY',
        orderType: 'MARKET',
        quantity: 1,
        status: 'REJECTED',
        rejectionReason: 'Synthetic FK test order',
      },
    });
    await assert.rejects(
      () =>
        prisma.$executeRaw`
          INSERT INTO "virtual_cash_ledger"(
            id, "portfolioId", "userId", "orderId", "entryType", amount, "balanceAfter", description
          ) VALUES (
            ${crypto.randomUUID()}, ${otherPid}, ${userOther.user.id}, ${unlinkedOrder.id}, 'BUY_DEBIT', -500, 999500, 'Spoofed cross-portfolio order'
          )
        `,
      (err) => String(err?.message).includes('23503') || String(err?.message).toLowerCase().includes('foreign key')
    );

    // 3) CHECK constraint checks: EXECUTED with NULL price, REJECTED with non-null price, positive BUY_DEBIT
    const expectCheckFail = async (fn, label) => {
      await assert.rejects(
        fn,
        (err) => String(err?.message).includes('23514') || String(err?.message).toLowerCase().includes('check constraint'),
        `Expected CHECK constraint failure for ${label}`
      );
    };

    await expectCheckFail(
      () =>
        prisma.$executeRaw`
          INSERT INTO "paper_orders"(
            id, "portfolioId", "userId", "stockId", side, "orderType", quantity, status
          ) VALUES (
            ${crypto.randomUUID()}, ${otherPid}, ${userOther.user.id}, ${stockB.id}, 'BUY', 'MARKET', 1, 'EXECUTED'
          )
        `,
      'EXECUTED order with NULL executedPrice'
    );

    await expectCheckFail(
      () =>
        prisma.$executeRaw`
          INSERT INTO "paper_orders"(
            id, "portfolioId", "userId", "stockId", side, "orderType", quantity, "executedPrice", status
          ) VALUES (
            ${crypto.randomUUID()}, ${otherPid}, ${userOther.user.id}, ${stockB.id}, 'BUY', 'MARKET', 1, 500, 'REJECTED'
          )
        `,
      'REJECTED order with non-null executedPrice'
    );

    await expectCheckFail(
      () =>
        prisma.$executeRaw`
          INSERT INTO "virtual_cash_ledger"(
            id, "portfolioId", "userId", "entryType", amount, "balanceAfter", description
          ) VALUES (
            ${crypto.randomUUID()}, ${otherPid}, ${userOther.user.id}, 'BUY_DEBIT', 500, 1000500, 'Positive buy debit'
          )
        `,
      'BUY_DEBIT with positive amount'
    );

    // 4) ON DELETE RESTRICT prevents deleting User or Portfolio with paper orders/ledger
    await assert.rejects(
      () => prisma.user.delete({ where: { id: userCore.user.id } }),
      (err) => String(err?.code) === 'P2003' || String(err?.message).includes('23503') || String(err?.message).toLowerCase().includes('foreign key')
    );
    await assert.rejects(
      () => prisma.portfolio.delete({ where: { id: paperPortfolioId } }),
      (err) => String(err?.code) === 'P2003' || String(err?.message).includes('23503') || String(err?.message).toLowerCase().includes('foreign key')
    );

    // 5) Archiving preserves PaperOrders and blocks new orders on archived portfolio
    const archRes = await request(app)
      .delete(`/api/portfolios/${otherPid}`)
      .set('Authorization', `Bearer ${userOther.jwt}`);
    assert.equal(archRes.status, 200);

    const archivedOrderAttempt = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${userOther.jwt}`)
      .send({ portfolioId: otherPid, symbol: stockB.symbol, side: 'BUY', quantity: 1 });
    assert.equal(archivedOrderAttempt.status, 409);
    assert.equal(archivedOrderAttempt.body.error?.code, 'PORTFOLIO_ARCHIVED');

    // Archived ledger remains readable via API
    const archivedLedger = await request(app)
      .get(`/api/paper-trading/ledger?portfolioId=${otherPid}`)
      .set('Authorization', `Bearer ${userOther.jwt}`);
    assert.equal(archivedLedger.status, 200);
    assert.equal(archivedLedger.body.data.entries.length, 1);

    // Order history endpoint supports filtering & pagination
    const coreOrders = await request(app)
      .get(`/api/paper-trading/orders?portfolioId=${paperPortfolioId}&side=SELL&limit=5&page=1`)
      .set('Authorization', `Bearer ${userCore.jwt}`);
    assert.equal(coreOrders.status, 200);
    assert.equal(coreOrders.body.data.orders.length, 2);
    assert.ok(coreOrders.body.data.disclosure);

    // Cross-user isolation & CSRF enforcement
    const crossList = await request(app)
      .get(`/api/paper-trading/orders?portfolioId=${paperPortfolioId}`)
      .set('Authorization', `Bearer ${userOther.jwt}`);
    assert.equal(crossList.status, 404);

    const cookieNoCsrf = await request(app)
      .post('/api/paper-trading/orders')
      .set('Cookie', [`stocksense_access_token=${userOther.jwt}`])
      .send({ portfolioId: otherPid, symbol: stockB.symbol, side: 'BUY', quantity: 1 });
    assert.equal(cookieNoCsrf.status, 403);
  });

  test('7. Transactional rollback safety on failure before commit & concurrent BUY cash locking', async () => {
    const pRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${userConcur.jwt}`)
      .send({ name: 'Concurrency & Rollback Paper', portfolioType: 'PAPER_TRADING' });
    assert.equal(pRes.status, 201);
    const pid = pRes.body.data.portfolio.id;

    // 1) Injected failure mid-transaction rolls back order, holding, cash & ledger atomically
    await assert.rejects(
      () =>
        paperTradingService.executePaperOrder(
          userConcur.user.id,
          { portfolioId: pid, symbol: stockB.symbol, side: 'BUY', quantity: 10 },
          {
            beforeCommitHook: async () => {
              throw new Error('INJECTED_MID_TX_FAILURE');
            },
          }
        ),
      /INJECTED_MID_TX_FAILURE/
    );

    const afterRollback = await paperTradingService.verifyPortfolioReconciliation(pid);
    assert.equal(afterRollback.reconciled, true);
    assert.equal(afterRollback.cashBalance, '1000000.0000');
    const ordersAfterRollback = await prisma.paperOrder.count({ where: { portfolioId: pid } });
    assert.equal(ordersAfterRollback, 0);

    // 2) Concurrent BUY race: 2 orders each costing 1,500 * ₹500 = ₹7,50,000 against ₹10,00,000 cash.
    // Strict row lock ensures strictly 1 executes and 1 is rejected with INSUFFICIENT_CASH.
    const results = await Promise.allSettled([
      paperTradingService.executePaperOrder(userConcur.user.id, {
        portfolioId: pid,
        symbol: stockB.symbol,
        side: 'BUY',
        quantity: 1500,
      }),
      paperTradingService.executePaperOrder(userConcur.user.id, {
        portfolioId: pid,
        symbol: stockB.symbol,
        side: 'BUY',
        quantity: 1500,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'INSUFFICIENT_CASH');

    const finalRecon = await paperTradingService.verifyPortfolioReconciliation(pid);
    assert.equal(finalRecon.reconciled, true);
    assert.equal(finalRecon.cashBalance, '250000.0000');
    assert.equal(finalRecon.investedTotal, '750000.0000');
  });
});
