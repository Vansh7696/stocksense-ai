/**
 * Phase 2 Milestone 3 Integration Tests
 * Covers Walk-Forward Strategy Backtesting API, Quarantine Protection,
 * BacktestRun persistence, and user ownership isolation.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import crypto from 'node:crypto';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import mlClientService from '../src/services/mlClient.service.js';
import { generateAccessToken } from '../src/services/auth.service.js';

function makePreQuarantineCandles(count = 100) {
  const arr = [];
  const baseMs = Date.UTC(2025, 0, 2, 3, 45, 0);
  for (let i = 0; i < count; i += 1) {
    arr.push({
      timestamp: new Date(baseMs + i * 24 * 60 * 60 * 1000),
      open: 2400 + i * 1.2,
      high: 2415 + i * 1.2,
      low: 2390 + i * 1.2,
      close: 2405 + i * 1.2,
      volume: 1000000n,
    });
  }
  return arr;
}

describe('Phase 2 Milestone 3: Causal Strategy Backtesting API', () => {
  const runSuffix = crypto.randomBytes(4).toString('hex');
  let user1;
  let user2;
  let session1;
  let session2;
  let jwt1;
  let jwt2;
  let relianceStock;

  before(async () => {
    user1 = await prisma.user.create({
      data: {
        email: `p2m3-u1-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'Backtest User 1',
        role: 'USER',
      },
    });
    user2 = await prisma.user.create({
      data: {
        email: `p2m3-u2-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'Backtest User 2',
        role: 'USER',
      },
    });

    const idleExpiresAt = new Date(Date.now() + 3600 * 1000);
    const absoluteExpiresAt = new Date(Date.now() + 86400 * 1000);

    session1 = await prisma.userSession.create({
      data: { userId: user1.id, idleExpiresAt, absoluteExpiresAt },
    });
    session2 = await prisma.userSession.create({
      data: { userId: user2.id, idleExpiresAt, absoluteExpiresAt },
    });

    jwt1 = generateAccessToken(user1, session1.id);
    jwt2 = generateAccessToken(user2, session2.id);

    relianceStock = await prisma.stock.findFirst({
      where: { symbol: 'RELIANCE' },
      include: { exchange: true },
    });
  });

  after(async () => {
    await prisma.user.deleteMany({
      where: { id: { in: [user1?.id, user2?.id].filter(Boolean) } },
    });
  });

  test('1. Rejects unauthenticated access to backtesting routes with 401', async () => {
    const r1 = await request(app).get('/api/backtesting/runs');
    assert.equal(r1.status, 401);

    const r2 = await request(app).post('/api/backtesting/run').send({ symbol: 'RELIANCE' });
    assert.equal(r2.status, 401);
  });

  test('2. Strictly rejects quarantined Phase 5C.3 dates and invalid strategies', async () => {
    const resStrat = await request(app)
      .post('/api/backtesting/run')
      .set('Authorization', `Bearer ${jwt1}`)
      .send({ symbol: 'RELIANCE', strategy: 'MAGIC_FUTURE_ORACLE' });
    assert.equal(resStrat.status, 400);
    assert.equal(resStrat.body.error.code, 'INVALID_STRATEGY');

    const resQuarantine = await request(app)
      .post('/api/backtesting/run')
      .set('Authorization', `Bearer ${jwt1}`)
      .send({
        symbol: 'RELIANCE',
        strategy: 'SMA_CROSSOVER',
        startDate: '2026-07-01T00:00:00Z',
        endDate: '2026-08-15T00:00:00Z',
      });
    assert.equal(resQuarantine.status, 422);
    assert.equal(resQuarantine.body.error.code, 'QUARANTINE_PARTITION_BLOCKED');
  });

  test('3. Persists BacktestRun to PostgreSQL and enforces strict user ownership isolation', async (t) => {
    if (!relianceStock) {
      t.skip('Seeded RELIANCE stock missing');
      return;
    }

    const origFindMany = prisma.historicalPrice.findMany;
    const origRunBacktest = mlClientService.runBacktest;

    const candlesDesc = makePreQuarantineCandles(90).reverse();
    prisma.historicalPrice.findMany = async (args) => {
      if (args?.where?.stockId === relianceStock.id) return candlesDesc;
      return [];
    };

    mlClientService.runBacktest = async (payload) => ({
      symbol: payload.symbol,
      strategy: payload.strategy,
      causality_mode: 'STRICT_T_PLUS_1_OPEN',
      bars_analyzed: payload.candles.length,
      warmup_bars: 50,
      metrics: {
        initial_capital: payload.initialCapital,
        final_equity: 112450.5,
        total_return_pct: 12.4505,
        cagr_pct: 38.2,
        max_drawdown_pct: 3.12,
        sharpe_ratio: 1.84,
        win_rate_pct: 66.67,
        profit_factor: 2.35,
        total_trades: 3,
        winning_trades: 2,
        losing_trades: 1,
        total_transaction_costs: 412.25,
        benchmark_symbol: 'NIFTY 50',
        benchmark_return_pct: null,
        alpha_pct: null,
      },
      trades: [
        {
          trade_number: 1,
          side: 'LONG',
          entry_timestamp: payload.candles[55].timestamp,
          exit_timestamp: payload.candles[75].timestamp,
          entry_price: 2470.0,
          exit_price: 2510.0,
          quantity: 35,
          gross_pnl: 1400.0,
          transaction_costs: 135.0,
          net_pnl: 1265.0,
          return_pct: 1.62,
          exit_reason: 'SIGNAL_EXIT',
        },
      ],
      equity_curve: payload.candles.map((c, idx) => ({
        timestamp: c.timestamp,
        equity: 100000 + idx * 140,
        benchmark_equity: null,
        drawdown_pct: 0.5,
      })),
    });

    try {
      const runRes = await request(app)
        .post('/api/backtesting/run')
        .set('Authorization', `Bearer ${jwt1}`)
        .send({
          stockId: relianceStock.id,
          strategy: 'SMA_CROSSOVER',
          startDate: '2025-01-01T00:00:00Z',
          endDate: '2025-06-30T00:00:00Z',
          initialCapital: 100000,
          slippageBps: 5,
          brokerageBps: 5,
          sttBps: 10,
        });

      assert.equal(runRes.status, 201);
      assert.equal(runRes.body.success, true);
      const createdRun = runRes.body.data.run;
      assert.equal(createdRun.strategy, 'SMA_CROSSOVER');
      assert.equal(createdRun.totalTrades, 3);
      assert.equal(createdRun.finalEquity, 112450.5);

      const listRes = await request(app)
        .get('/api/backtesting/runs')
        .set('Authorization', `Bearer ${jwt1}`);
      assert.equal(listRes.status, 200);
      assert.equal(listRes.body.data.count, 1);

      const getOwnRes = await request(app)
        .get(`/api/backtesting/runs/${createdRun.id}`)
        .set('Authorization', `Bearer ${jwt1}`);
      assert.equal(getOwnRes.status, 200);
      assert.equal(getOwnRes.body.data.run.id, createdRun.id);

      // User 2 cannot view User 1's backtest run
      const getForeignRes = await request(app)
        .get(`/api/backtesting/runs/${createdRun.id}`)
        .set('Authorization', `Bearer ${jwt2}`);
      assert.equal(getForeignRes.status, 404);
      assert.equal(getForeignRes.body.error.code, 'BACKTEST_NOT_FOUND');

      // Omitted date bounds returning candles straddling before & after quarantine must reject 422
      const postQ = new Date('2026-11-15T03:45:00Z');
      prisma.historicalPrice.findMany = async (args) => {
        if (args?.where?.stockId !== relianceStock.id) return [];
        const list = [...candlesDesc];
        list.unshift({
          timestamp: postQ,
          open: 2800,
          high: 2810,
          low: 2790,
          close: 2805,
          volume: 1000000n,
        });
        return list;
      };
      const straddleRes = await request(app)
        .post('/api/backtesting/run')
        .set('Authorization', `Bearer ${jwt1}`)
        .send({ stockId: relianceStock.id, strategy: 'SMA_CROSSOVER' });
      assert.equal(straddleRes.status, 422);
      assert.equal(straddleRes.body.error.code, 'QUARANTINE_PARTITION_BLOCKED');
    } finally {
      prisma.historicalPrice.findMany = origFindMany;
      mlClientService.runBacktest = origRunBacktest;
    }
  });
});
