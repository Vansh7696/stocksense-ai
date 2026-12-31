/**
 * Phase 4 Independent Financial Correctness Audit Tests
 * Targets stocksense_test_db strictly. Verifies exact reference formulas without mocking:
 * - Non-divisible weighted-average BUY -> partial SELL -> final SELL zero-penny-drift reconciliation
 * - Exact closed-form verification of HHI, effective positions, sample σ, σ√252, VaR95, Max Drawdown
 * - Exact boundary enforcement between 19 (<20 INSUFFICIENT_DATA) and 20 (>=20 COMPUTED) trading days
 * - Multi-day PAPER_TRADING equity replay across deposit, top-up, buy, partial sell, and withdrawal
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import prisma from '../src/config/prisma.js';
import * as portfolioService from '../src/services/portfolio.service.js';
import * as paperTradingService from '../src/services/paperTrading.service.js';
import { getPortfolioAnalytics } from '../src/services/portfolioAnalytics.service.js';
import { getPortfolioRiskAnalytics } from '../src/services/portfolioRisk.service.js';
import { getLatestExpectedCompletedTradingDay } from '../src/utils/tradingCalendar.js';

describe('Phase 4 Independent Financial Correctness Audit', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds = [];
  const createdStockIds = [];

  let user;
  let stockOdd;
  let stockRiskA;
  let stockRiskB;
  let stockBoundary;
  let days20 = [];

  before(async () => {
    const [{ db }] = await prisma.$queryRaw`SELECT current_database() AS db`;
    assert.equal(db, 'stocksense_test_db');

    let nse = await prisma.exchange.findUnique({ where: { code: 'NSE' } });
    if (!nse) {
      nse = await prisma.exchange.create({
        data: { code: 'NSE', name: 'National Stock Exchange of India', currency: 'INR', timezone: 'Asia/Kolkata' },
      });
    }

    user = await prisma.user.create({
      data: {
        email: `p4-fin-audit-${suffix}@stocksense.test`,
        passwordHash: 'audit-hash-unused',
        fullName: 'Financial Audit User',
        role: 'USER',
        isActive: true,
      },
    });
    createdUserIds.push(user.id);

    const latestDay = getLatestExpectedCompletedTradingDay(new Date(), process.env.MARKET_DATA_SERVE_MAX_DATE) || '2026-12-04';
    const baseMs = new Date(`${latestDay}T00:00:00.000Z`).getTime();
    let offset = 0;
    const collected = [];
    while (collected.length < 20) {
      const d = new Date(baseMs - offset * 86_400_000);
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
        collected.unshift(d);
      }
      offset += 1;
    }
    days20 = collected;

    const makeStock = async (tag, sector) => {
      const s = await prisma.stock.create({
        data: {
          exchangeId: nse.id,
          symbol: `FIN${tag}${suffix.slice(0, 4).toUpperCase()}`,
          companyName: `Financial Audit ${tag}`,
          instrumentToken: `NSE_EQ|FIN${tag}${suffix}`,
          segment: 'NSE_EQ',
          instrumentType: 'EQUITY',
          sector,
          isActive: true,
        },
      });
      createdStockIds.push(s.id);
      return s;
    };

    stockOdd = await makeStock('ODD', 'Industrials');
    stockRiskA = await makeStock('RA', 'Information Technology');
    stockRiskB = await makeStock('RB', 'Financial Services');
    stockBoundary = await makeStock('BND', 'Utilities');

    await prisma.historicalPrice.create({
      data: {
        stockId: stockOdd.id,
        timestamp: days20[days20.length - 1],
        open: 100,
        high: 102,
        low: 99,
        close: 100,
        volume: BigInt(1000),
        interval: '1D',
        dataSource: 'UPSTOX',
      },
    });

    // Deterministic 20-day series for RiskA & RiskB
    const pricesA = [
      100, 102, 101, 105, 104, 108, 110, 107, 103, 99,
      95, 97, 100, 102, 106, 109, 108, 112, 111, 115,
    ];
    const rows = [];
    days20.forEach((ts, idx) => {
      rows.push({
        stockId: stockRiskA.id,
        timestamp: ts,
        open: pricesA[idx],
        high: pricesA[idx] + 1,
        low: pricesA[idx] - 1,
        close: pricesA[idx],
        volume: BigInt(5000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
      rows.push({
        stockId: stockRiskB.id,
        timestamp: ts,
        open: 200,
        high: 201,
        low: 199,
        close: 200,
        volume: BigInt(5000),
        interval: '1D',
        dataSource: 'UPSTOX',
      });
      if (idx >= 1) {
        // 19 trading days initially (idx 1..19)
        rows.push({
          stockId: stockBoundary.id,
          timestamp: ts,
          open: 50 + idx,
          high: 51 + idx,
          low: 49 + idx,
          close: 50 + idx,
          volume: BigInt(2000),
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

  test('1. Non-divisible BUY + partial SELL + final SELL reconciles to zero penny drift', async () => {
    const port = await portfolioService.createPortfolio(user.id, {
      name: 'Odd Lot Paper Audit',
      portfolioType: 'PAPER_TRADING',
    });

    // BUY 1 @ ₹100.00 = ₹100.00
    await paperTradingService.executePaperOrder(user.id, {
      portfolioId: port.id,
      symbol: stockOdd.symbol,
      side: 'BUY',
      quantity: 1,
    });

    // Price rises to ₹101.00; BUY 2 @ ₹101.00 = ₹202.00
    // Combined: 3 shares, exact invested = ₹302.0000, weighted avg = ₹100.6667 (non-terminating 302/3)
    await prisma.historicalPrice.updateMany({
      where: { stockId: stockOdd.id, interval: '1D' },
      data: { close: 101.0 },
    });
    const buy2 = await paperTradingService.executePaperOrder(user.id, {
      portfolioId: port.id,
      symbol: stockOdd.symbol,
      side: 'BUY',
      quantity: 2,
    });
    const hAfterBuy2 = buy2.portfolio.holdings.find((h) => h.symbol === stockOdd.symbol);
    assert.equal(hAfterBuy2.quantity, 3);
    assert.equal(hAfterBuy2.investedAmount, 302);
    assert.equal(hAfterBuy2.averageBuyPrice, 100.6667);

    // Partial SELL 1 @ ₹110.00: proceeds = ₹110.0000, relieved = ₹100.6667, remaining invested = ₹201.3333
    await prisma.historicalPrice.updateMany({
      where: { stockId: stockOdd.id, interval: '1D' },
      data: { close: 110.0 },
    });
    const sell1 = await paperTradingService.executePaperOrder(user.id, {
      portfolioId: port.id,
      symbol: stockOdd.symbol,
      side: 'SELL',
      quantity: 1,
    });
    assert.equal(sell1.order.realizedPnl, 9.3333);
    const hAfterSell1 = sell1.portfolio.holdings.find((h) => h.symbol === stockOdd.symbol);
    assert.equal(hAfterSell1.quantity, 2);
    assert.equal(hAfterSell1.investedAmount, 201.3333);
    assert.equal(hAfterSell1.averageBuyPrice, 100.6667);

    // Final SELL 2 @ ₹110.00: proceeds = ₹220.0000, relieved = ₹201.3333, realized = ₹18.6667
    const sell2 = await paperTradingService.executePaperOrder(user.id, {
      portfolioId: port.id,
      symbol: stockOdd.symbol,
      side: 'SELL',
      quantity: 2,
    });
    assert.equal(sell2.order.realizedPnl, 18.6667);
    // Combined total realized P&L = 9.3333 + 18.6667 = 28.0000 = (3 * 110) - 302 (EXACT!)
    assert.equal(sell2.portfolio.realizedPnl, 28);
    assert.equal(sell2.portfolio.cashBalance, 1000028);

    const recon = await paperTradingService.verifyPortfolioReconciliation(port.id);
    assert.equal(recon.reconciled, true);
    assert.equal(recon.investedTotal, '0.0000');
    assert.equal(recon.realizedPnl, '28.0000');
    assert.equal(recon.cashBalance, '1000028.0000');
  });

  test('2. Exact closed-form verification of HHI, effective positions, σ√252, VaR95, Max Drawdown & 19 vs 20 day boundary', async () => {
    // Part A: 19 trading days vs 20 trading days exact boundary
    const boundaryPort = await portfolioService.createPortfolio(user.id, {
      name: 'Boundary 19 vs 20 Audit',
      portfolioType: 'MANUAL',
    });
    await portfolioService.addOrMergeManualHolding(user.id, boundaryPort.id, {
      symbol: stockBoundary.symbol,
      quantity: 10,
      averageBuyPrice: 55,
    });

    const risk19 = await getPortfolioRiskAnalytics(user.id, boundaryPort.id, { range: '1Y' });
    assert.equal(risk19.volatility.observationDays, 19);
    assert.equal(risk19.volatility.status, 'INSUFFICIENT_DATA');
    assert.equal(risk19.volatility.annualizedVolatilityPct, null);
    assert.equal(risk19.volatility.maxDrawdownPct, null);

    // Insert the 20th trading day (days20[0])
    await prisma.historicalPrice.create({
      data: {
        stockId: stockBoundary.id,
        timestamp: days20[0],
        open: 50,
        high: 51,
        low: 49,
        close: 50,
        volume: BigInt(2000),
        interval: '1D',
        dataSource: 'UPSTOX',
      },
    });
    const risk20 = await getPortfolioRiskAnalytics(user.id, boundaryPort.id, { range: '1Y' });
    assert.equal(risk20.volatility.observationDays, 20);
    assert.equal(risk20.volatility.status, 'COMPUTED');
    assert.ok(risk20.volatility.annualizedVolatilityPct > 0);

    // Part B: Closed-form manual verification on 20-day RiskA (10 shares) + RiskB (5 shares)
    const manualRiskPort = await portfolioService.createPortfolio(user.id, {
      name: 'Closed Form Risk Verification',
      portfolioType: 'MANUAL',
    });
    await portfolioService.addOrMergeManualHolding(user.id, manualRiskPort.id, {
      symbol: stockRiskA.symbol,
      quantity: 10,
      averageBuyPrice: 100,
    });
    await portfolioService.addOrMergeManualHolding(user.id, manualRiskPort.id, {
      symbol: stockRiskB.symbol,
      quantity: 5,
      averageBuyPrice: 200,
    });

    const analytics = await getPortfolioAnalytics(user.id, manualRiskPort.id, { range: '1Y' });
    const risk = await getPortfolioRiskAnalytics(user.id, manualRiskPort.id, { range: '1Y' });

    // Independent math from actual prices:
    // Latest prices: RiskA = 115 * 10 = 1150, RiskB = 200 * 5 = 1000, Total = 2150
    const wA = 1150 / 2150;
    const wB = 1000 / 2150;
    const expectedHhi = Number((wA * wA + wB * wB).toFixed(4));
    const expectedEff = Number((1 / (wA * wA + wB * wB)).toFixed(2));
    assert.equal(risk.concentration.herfindahlIndex, expectedHhi);
    assert.equal(risk.concentration.effectivePositionsCount, expectedEff);

    // Daily total equity: E_t = 10 * P_A[t] + 1000
    const eq = [
      100, 102, 101, 105, 104, 108, 110, 107, 103, 99,
      95, 97, 100, 102, 106, 109, 108, 112, 111, 115,
    ].map((p) => 10 * p + 1000);
    const rets = [];
    for (let i = 1; i < eq.length; i += 1) {
      rets.push((eq[i] - eq[i - 1]) / eq[i - 1]);
    }
    const meanR = rets.reduce((a, b) => a + b, 0) / rets.length;
    const varR = rets.reduce((a, b) => a + (b - meanR) ** 2, 0) / (rets.length - 1);
    const stdR = Math.sqrt(varR);
    const expectedDailyVolPct = Number((stdR * 100).toFixed(4));
    const expectedAnnVolPct = Number((stdR * Math.sqrt(252) * 100).toFixed(4));
    const expectedVar95Pct = Number(((meanR - 1.645 * stdR) * 100).toFixed(4));

    // Peak at day 6 = 10*110+1000 = 2100; Trough at day 10 = 10*95+1000 = 1950 -> DD = 150/2100 = 7.1429%
    const expectedMaxDdPct = Number((((2100 - 1950) / 2100) * 100).toFixed(4));

    assert.equal(analytics.equityCurve.length, 20);
    assert.equal(risk.volatility.dailyVolatilityPct, expectedDailyVolPct);
    assert.equal(risk.volatility.annualizedVolatilityPct, expectedAnnVolPct);
    assert.equal(risk.volatility.valueAtRisk95DailyPct, expectedVar95Pct);
    assert.equal(risk.volatility.maxDrawdownPct, expectedMaxDdPct);
  });

  test('3. Consistent execution-date replay handles trading day, weekend, holiday & same-day trades cleanly', async () => {
    const tStock = await prisma.stock.create({
      data: {
        exchangeId: (await prisma.exchange.findUnique({ where: { code: 'NSE' } })).id,
        symbol: `REPLAY${suffix.slice(0, 3).toUpperCase()}`,
        companyName: 'Replay Chronology Corp',
        instrumentToken: `NSE_EQ|RPL${suffix}`,
        segment: 'NSE_EQ',
        instrumentType: 'EQUITY',
        sector: 'Energy',
        isActive: true,
      },
    });
    createdStockIds.push(tStock.id);

    // Dates around Republic Day 2026 holiday (Jan 26 Mon) & Weekend (Jan 24 Sat, Jan 25 Sun):
    // Fri Jan 23 (close 100) -> Sat Jan 24 (weekend) -> Mon Jan 26 (Republic Day holiday) -> Tue Jan 27 (close 110) -> Wed Jan 28 (close 120)
    const friJan23 = new Date('2026-01-23T00:00:00.000Z');
    const satJan24 = new Date('2026-01-24T10:00:00.000Z');
    const monHolidayJan26 = new Date('2026-01-26T11:00:00.000Z');
    const tueJan27 = new Date('2026-01-27T00:00:00.000Z');
    const wedJan28 = new Date('2026-01-28T00:00:00.000Z');

    // Phase A: Only Fri Jan 23 candle exists initially
    await prisma.historicalPrice.create({
      data: {
        stockId: tStock.id,
        timestamp: friJan23,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: BigInt(10000),
        interval: '1D',
        dataSource: 'UPSTOX',
      },
    });

    // Helper creates portfolio, aligns INITIAL_DEPOSIT to testCreatedAt, executes same-day BUY (using Fri Jan 23 price @ now=friJan23+1d) & sets executedAt=testExecAt
    const createScenarioPortfolio = async (name, createdAt, buyExecAt) => {
      const p = await portfolioService.createPortfolio(user.id, {
        name,
        portfolioType: 'PAPER_TRADING',
      });
      await prisma.portfolio.update({ where: { id: p.id }, data: { createdAt } });
      await prisma.virtualCashLedger.updateMany({
        where: { portfolioId: p.id, entryType: 'INITIAL_DEPOSIT' },
        data: { createdAt },
      });
      const buyRes = await paperTradingService.executePaperOrder(
        user.id,
        { portfolioId: p.id, symbol: tStock.symbol, side: 'BUY', quantity: 10 },
        { now: new Date('2026-01-24T00:00:00.000Z') }
      );
      await prisma.paperOrder.update({
        where: { id: buyRes.order.id },
        data: { executedAt: buyExecAt },
      });
      await prisma.virtualCashLedger.updateMany({
        where: { orderId: buyRes.order.id },
        data: { createdAt: buyExecAt },
      });
      return p.id;
    };

    // Case 1: Weekend (Sat Jan 24) creation + same-day trade referencing Fri Jan 23 close
    const weekendPid = await createScenarioPortfolio('Weekend Replay Test', satJan24, new Date('2026-01-24T10:05:00.000Z'));
    // Case 2: Official Holiday (Mon Jan 26) creation + same-day trade referencing Fri Jan 23 close
    const holidayPid = await createScenarioPortfolio('Holiday Replay Test', monHolidayJan26, new Date('2026-01-26T11:05:00.000Z'));
    // Case 3: Trading day (Fri Jan 23) creation + same-day BUY + TOPUP + partial SELL
    const tradingPid = await createScenarioPortfolio('Trading Day Same-Day', friJan23, new Date('2026-01-23T10:00:00.000Z'));
    await paperTradingService.adjustVirtualCash(user.id, tradingPid, { action: 'TOPUP', amount: 50000 });
    await prisma.virtualCashLedger.updateMany({
      where: { portfolioId: tradingPid, entryType: 'CASH_TOPUP' },
      data: { createdAt: new Date('2026-01-23T11:00:00.000Z') },
    });
    const partSell = await paperTradingService.executePaperOrder(
      user.id,
      { portfolioId: tradingPid, symbol: tStock.symbol, side: 'SELL', quantity: 4 },
      { now: new Date('2026-01-24T00:00:00.000Z') }
    );
    await prisma.paperOrder.update({
      where: { id: partSell.order.id },
      data: { executedAt: new Date('2026-01-23T14:00:00.000Z') },
    });
    await prisma.virtualCashLedger.updateMany({
      where: { orderId: partSell.order.id },
      data: { createdAt: new Date('2026-01-23T14:00:00.000Z') },
    });

    // Check BEFORE Tue/Wed candles exist (as of Jan 26 afternoon):
    // - Weekend & Holiday portfolios MUST NOT show Fri Jan 23 negative cash or pre-inception points!
    const asOfMon = new Date('2026-01-26T18:00:00.000Z');
    const wkndBefore = await getPortfolioAnalytics(user.id, weekendPid, { range: 'ALL' }, { now: asOfMon });
    const holBefore = await getPortfolioAnalytics(user.id, holidayPid, { range: 'ALL' }, { now: asOfMon });
    assert.equal(wkndBefore.equityCurve.length, 0);
    assert.equal(wkndBefore.overview.cashBalance, 999000);
    assert.equal(wkndBefore.overview.currentValue, 1000000);
    assert.ok(wkndBefore.disclosures.some((d) => /2026-01-24/.test(d)));
    assert.equal(holBefore.equityCurve.length, 0);
    assert.equal(holBefore.overview.currentValue, 1000000);

    // - Trading-day portfolio has Fri Jan 23 exact same-day consolidated state:
    //   cash = 10,00,000 - 1,000 + 50,000 + 400 = 10,49,400; holdings = 6 shares @ 100 = 600; total = 10,50,000
    const trdBefore = await getPortfolioAnalytics(user.id, tradingPid, { range: 'ALL' }, { now: asOfMon });
    assert.equal(trdBefore.equityCurve.length, 1);
    assert.equal(trdBefore.equityCurve[0].date, '2026-01-23');
    assert.equal(trdBefore.equityCurve[0].cashValue, 1049400);
    assert.equal(trdBefore.equityCurve[0].valuedHoldingsValue, 600);
    assert.equal(trdBefore.equityCurve[0].totalValue, 1050000);

    // Phase B: Tue Jan 27 (close 110) and Wed Jan 28 (close 120) EOD candles arrive
    await prisma.historicalPrice.createMany({
      data: [
        { stockId: tStock.id, timestamp: tueJan27, open: 108, high: 112, low: 107, close: 110, volume: BigInt(12000), interval: '1D', dataSource: 'UPSTOX' },
        { stockId: tStock.id, timestamp: wedJan28, open: 118, high: 122, low: 117, close: 120, volume: BigInt(14000), interval: '1D', dataSource: 'UPSTOX' },
      ],
    });

    const asOfWed = new Date('2026-01-29T00:00:00.000Z');
    const wkndAfter = await getPortfolioAnalytics(user.id, weekendPid, { range: 'ALL' }, { now: asOfWed });
    const holAfter = await getPortfolioAnalytics(user.id, holidayPid, { range: 'ALL' }, { now: asOfWed });
    const trdAfter = await getPortfolioAnalytics(user.id, tradingPid, { range: 'ALL' }, { now: asOfWed });

    // Weekend & Holiday portfolios start cleanly on Tue Jan 27 (initial cash ₹9,99,000 + 10 shares * 110 = ₹10,00,100)
    for (const curve of [wkndAfter.equityCurve, holAfter.equityCurve]) {
      assert.equal(curve.length, 2);
      assert.equal(curve[0].date, '2026-01-27');
      assert.equal(curve[0].cashValue, 999000);
      assert.equal(curve[0].valuedHoldingsValue, 1100);
      assert.equal(curve[0].totalValue, 1000100);
      assert.equal(curve[1].date, '2026-01-28');
      assert.equal(curve[1].valuedHoldingsValue, 1200);
      assert.equal(curve[1].totalValue, 1000200);
    }

    // Trading-day portfolio spans Fri 23, Tue 27, Wed 28 cleanly
    assert.equal(trdAfter.equityCurve.length, 3);
    assert.equal(trdAfter.equityCurve[1].totalValue, 1049400 + 6 * 110);
    assert.equal(trdAfter.equityCurve[2].totalValue, 1049400 + 6 * 120);

    // Reconciliation invariant intact on all 3 portfolios
    for (const pid of [weekendPid, holidayPid, tradingPid]) {
      const recon = await paperTradingService.verifyPortfolioReconciliation(pid);
      assert.equal(recon.reconciled, true);
    }
  });
});
