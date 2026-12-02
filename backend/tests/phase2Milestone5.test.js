/**
 * Phase 2 Milestone 5 Integration Tests
 * Covers Technical Indicator Alerts (RSI, MACD, Volume Spike, Recommendation Change),
 * Cooldown Storm Prevention, Persistent AlertNotification DB Table, & Notification Center APIs.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import crypto from 'node:crypto';
import app from '../src/app.js';
import prisma from '../src/config/prisma.js';
import { generateAccessToken } from '../src/services/auth.service.js';
import { evaluateAlertsForStock } from '../src/services/alertEvaluator.service.js';

describe('Phase 2 Milestone 5: Technical Alerts & Persistent Notification Center', () => {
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
        email: `p2m5-u1-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'Alert User 1',
        role: 'USER',
      },
    });
    user2 = await prisma.user.create({
      data: {
        email: `p2m5-u2-${runSuffix}@stocksense.test`,
        passwordHash: 'hash',
        fullName: 'Alert User 2',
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

  test('1. Validates technical alert types and bounds on POST /api/alerts', async (t) => {
    if (!relianceStock) {
      t.skip('RELIANCE stock missing');
      return;
    }

    const badRsi = await request(app)
      .post('/api/alerts')
      .set('Authorization', `Bearer ${jwt1}`)
      .send({ stockId: relianceStock.id, alertType: 'RSI_ABOVE', targetValue: 120 });
    assert.equal(badRsi.status, 400);

    const goodMacd = await request(app)
      .post('/api/alerts')
      .set('Authorization', `Bearer ${jwt1}`)
      .send({ stockId: relianceStock.id, alertType: 'MACD_BULLISH_CROSS', cooldownMinutes: 30 });
    assert.equal(goodMacd.status, 201);
    assert.equal(goodMacd.body.data.alert.alertType, 'MACD_BULLISH_CROSS');
    assert.equal(goodMacd.body.data.alert.cooldownMinutes, 30);

    // Clean up alert from test 1 before test 2
    await prisma.stockAlert.delete({ where: { id: goodMacd.body.data.alert.id } });
  });

  test('2. Evaluates RSI, MACD crossover, Volume Spike, and Recommendation Change & persists AlertNotification rows', async (t) => {
    if (!relianceStock) {
      t.skip('RELIANCE stock missing');
      return;
    }

    const [rsiAlert, macdAlert, volAlert, recAlert] = await Promise.all([
      prisma.stockAlert.create({
        data: {
          userId: user1.id,
          stockId: relianceStock.id,
          alertType: 'RSI_ABOVE',
          targetValue: 70,
          cooldownMinutes: 60,
        },
      }),
      prisma.stockAlert.create({
        data: {
          userId: user1.id,
          stockId: relianceStock.id,
          alertType: 'MACD_BULLISH_CROSS',
          targetValue: 1,
          cooldownMinutes: 60,
        },
      }),
      prisma.stockAlert.create({
        data: {
          userId: user1.id,
          stockId: relianceStock.id,
          alertType: 'VOLUME_SPIKE',
          targetValue: 2.0,
          cooldownMinutes: 60,
        },
      }),
      prisma.stockAlert.create({
        data: {
          userId: user1.id,
          stockId: relianceStock.id,
          alertType: 'RECOMMENDATION_CHANGE',
          targetValue: 1,
          cooldownMinutes: 60,
        },
      }),
    ]);

    const triggered = await evaluateAlertsForStock({
      stockId: relianceStock.id,
      symbol: relianceStock.symbol,
      currentPrice: 2580.0,
      candleTimestamp: new Date('2026-07-12T09:15:00.000Z'),
      indicators: {
        indicators: {
          macd: { histogram: [-0.45, 0.32] },
        },
        latest: {
          rsi: 74.2,
          macd_histogram: 0.32,
          relative_volume: 2.65,
        },
      },
      recommendationTransition: {
        previousAction: 'HOLD',
        newAction: 'BUY',
        horizon: 1,
      },
    });

    const triggeredIds = new Set(triggered.map((x) => x.id));
    assert.ok(triggeredIds.has(rsiAlert.id));
    assert.ok(triggeredIds.has(macdAlert.id));
    assert.ok(triggeredIds.has(volAlert.id));
    assert.ok(triggeredIds.has(recAlert.id));

    // Cooldown protection: if RSI alert is manually reactivated inside cooldown window, it must NOT refire immediately
    await prisma.stockAlert.update({
      where: { id: rsiAlert.id },
      data: { isActive: true },
    });

    const suppressed = await evaluateAlertsForStock({
      stockId: relianceStock.id,
      symbol: relianceStock.symbol,
      currentPrice: 2590.0,
      candleTimestamp: new Date('2026-07-12T09:20:00.000Z'),
      indicators: {
        latest: { rsi: 76.0 },
      },
    });
    assert.equal(suppressed.length, 0);

    // Notification Center API verifies persistence, unreadCount, ownership, and read state transitions
    const listRes = await request(app)
      .get('/api/alerts/notifications')
      .set('Authorization', `Bearer ${jwt1}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.unreadCount, 4);
    assert.equal(listRes.body.data.count, 4);

    const firstId = listRes.body.data.notifications[0].id;

    // Cross-user isolation
    const foreignRead = await request(app)
      .patch(`/api/alerts/notifications/${firstId}/read`)
      .set('Authorization', `Bearer ${jwt2}`);
    assert.equal(foreignRead.status, 404);
    assert.equal(foreignRead.body.error.code, 'NOTIFICATION_NOT_FOUND');

    // Mark one read
    const readOne = await request(app)
      .patch(`/api/alerts/notifications/${firstId}/read`)
      .set('Authorization', `Bearer ${jwt1}`);
    assert.equal(readOne.status, 200);
    assert.equal(readOne.body.data.notification.isRead, true);

    // Mark remaining unread as read
    const readAll = await request(app)
      .post('/api/alerts/notifications/read-all')
      .set('Authorization', `Bearer ${jwt1}`);
    assert.equal(readAll.status, 200);
    assert.equal(readAll.body.data.markedCount, 3);

    const finalList = await request(app)
      .get('/api/alerts/notifications?unreadOnly=true')
      .set('Authorization', `Bearer ${jwt1}`);
    assert.equal(finalList.status, 200);
    assert.equal(finalList.body.data.unreadCount, 0);
    assert.equal(finalList.body.data.notifications.length, 0);
  });

  test('3. Enforces atomic rollback on notification failure, concurrent once-only evaluation, horizon-isolated RECOMMENDATION_CHANGE, and updateAlert bounds', async (t) => {
    if (!relianceStock) {
      t.skip('RELIANCE stock missing');
      return;
    }

    await prisma.stockAlert.deleteMany({
      where: { stockId: relianceStock.id, userId: { in: [user1.id, user2.id] } },
    });

    // 3a. updateAlert validates cooldownMinutes and RSI bounds
    const rsiAlertRes = await request(app)
      .post('/api/alerts')
      .set('Authorization', `Bearer ${jwt1}`)
      .send({ stockId: relianceStock.id, alertType: 'RSI_ABOVE', targetValue: 72, cooldownMinutes: 60 });
    assert.equal(rsiAlertRes.status, 201);
    const alertId = rsiAlertRes.body.data.alert.id;

    const badRsiEdit = await request(app)
      .patch(`/api/alerts/${alertId}`)
      .set('Authorization', `Bearer ${jwt1}`)
      .send({ targetValue: 150 });
    assert.equal(badRsiEdit.status, 400);

    const goodEdit = await request(app)
      .patch(`/api/alerts/${alertId}`)
      .set('Authorization', `Bearer ${jwt1}`)
      .send({ targetValue: 75, cooldownMinutes: 15 });
    assert.equal(goodEdit.status, 200);
    assert.equal(goodEdit.body.data.alert.targetValue, 75);
    assert.equal(goodEdit.body.data.alert.cooldownMinutes, 15);

    // 3b. Atomic rollback: if notification persistence throws inside transaction, StockAlert MUST stay active
    const origTx = prisma.$transaction;
    prisma.$transaction = async (fn) => {
      return origTx.call(prisma, async (tx) => {
        const fakeTx = {
          stockAlert: tx.stockAlert,
          alertNotification: {
            create: async () => {
              throw new Error('SIMULATED_NOTIFICATION_WRITE_FAILURE');
            },
          },
        };
        return fn(fakeTx);
      });
    };

    try {
      await assert.rejects(
        () =>
          evaluateAlertsForStock({
            stockId: relianceStock.id,
            symbol: relianceStock.symbol,
            currentPrice: 2600,
            indicators: { latest: { rsi: 80 } },
          }),
        /SIMULATED_NOTIFICATION_WRITE_FAILURE/
      );

      const stillActive = await prisma.stockAlert.findUnique({ where: { id: alertId } });
      assert.equal(stillActive.isActive, true);
      assert.equal(stillActive.triggeredAt, null);
    } finally {
      prisma.$transaction = origTx;
    }

    // 3c. Concurrent evaluations fire exactly once and persist exactly 1 notification
    const notifsBefore = await prisma.alertNotification.count({ where: { alertId } });
    assert.equal(notifsBefore, 0);

    const [c1, c2] = await Promise.all([
      evaluateAlertsForStock({
        stockId: relianceStock.id,
        symbol: relianceStock.symbol,
        currentPrice: 2600,
        indicators: { latest: { rsi: 80 } },
      }),
      evaluateAlertsForStock({
        stockId: relianceStock.id,
        symbol: relianceStock.symbol,
        currentPrice: 2600,
        indicators: { latest: { rsi: 80 } },
      }),
    ]);
    assert.equal(c1.length + c2.length, 1);
    const notifsAfter = await prisma.alertNotification.count({ where: { alertId } });
    assert.equal(notifsAfter, 1);

    // 3d. Horizon isolation on RECOMMENDATION_CHANGE:
    // Interleaved BUY (h=1) and SELL (h=3) for the SAME stock MUST NOT falsely trigger h=1 alert!
    await prisma.recommendation.deleteMany({ where: { stockId: relianceStock.id } });
    const recAlertH1 = await prisma.stockAlert.create({
      data: {
        userId: user1.id,
        stockId: relianceStock.id,
        alertType: 'RECOMMENDATION_CHANGE',
        targetValue: 1, // h=1
        cooldownMinutes: 0,
      },
    });
    const exp = new Date(Date.now() + 86400 * 1000);
    await prisma.recommendation.create({
      data: {
        stockId: relianceStock.id,
        horizon: 1,
        action: 'BUY',
        confidence: 0.7,
        compositeScore: 0.3,
        factorsSnapshot: {},
        contradictions: [],
        dataFreshness: 'FRESH',
        rationale: 'H1 initial BUY',
        expiresAt: exp,
        createdAt: new Date(Date.now() - 2000),
      },
    });
    await prisma.recommendation.create({
      data: {
        stockId: relianceStock.id,
        horizon: 3,
        action: 'SELL',
        confidence: 0.7,
        compositeScore: -0.3,
        factorsSnapshot: {},
        contradictions: [],
        dataFreshness: 'FRESH',
        rationale: 'H3 SELL should not cross-trigger H1',
        expiresAt: exp,
        createdAt: new Date(Date.now() - 1000),
      },
    });

    const noFalseTrigger = await evaluateAlertsForStock({
      stockId: relianceStock.id,
      symbol: relianceStock.symbol,
      currentPrice: 2600,
    });
    assert.ok(!noFalseTrigger.some((x) => x.id === recAlertH1.id));

    // Actual H1 change (BUY -> SELL) triggers recAlertH1
    await prisma.recommendation.create({
      data: {
        stockId: relianceStock.id,
        horizon: 1,
        action: 'SELL',
        confidence: 0.75,
        compositeScore: -0.35,
        factorsSnapshot: {},
        contradictions: [],
        dataFreshness: 'FRESH',
        rationale: 'H1 changed to SELL',
        expiresAt: exp,
        createdAt: new Date(),
      },
    });

    const realTrigger = await evaluateAlertsForStock({
      stockId: relianceStock.id,
      symbol: relianceStock.symbol,
      currentPrice: 2600,
    });
    assert.ok(realTrigger.some((x) => x.id === recAlertH1.id));
    await prisma.recommendation.deleteMany({ where: { stockId: relianceStock.id } });
  });
});
