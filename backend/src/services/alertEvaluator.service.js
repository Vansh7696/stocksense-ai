import prisma from '../config/prisma.js';
import logger from '../utils/logger.js';
import mlClientService from './mlClient.service.js';
import { fetchLatestChronologicalCandles } from '../utils/candleQuery.js';

/**
 * Legacy in-memory ring buffer preserved alongside persistent AlertNotification DB table.
 */
export const notificationHistory = [];

const TECHNICAL_ALERT_TYPES = new Set([
  'RSI_ABOVE',
  'RSI_BELOW',
  'MACD_BULLISH_CROSS',
  'MACD_BEARISH_CROSS',
  'VOLUME_SPIKE',
]);

function buildNotificationCopy(alert, symbol, price, triggerMeta = {}) {
  const target = parseFloat(alert.targetValue.toString());
  switch (alert.alertType) {
    case 'RSI_ABOVE':
      return {
        title: `${symbol} RSI Overbought Alert`,
        message: `${symbol} RSI(14) reached ${Number(triggerMeta.rsi).toFixed(1)} (above ${target}) at ₹${price.toFixed(2)}.`,
      };
    case 'RSI_BELOW':
      return {
        title: `${symbol} RSI Oversold Alert`,
        message: `${symbol} RSI(14) dropped to ${Number(triggerMeta.rsi).toFixed(1)} (below ${target}) at ₹${price.toFixed(2)}.`,
      };
    case 'MACD_BULLISH_CROSS':
      return {
        title: `${symbol} MACD Bullish Crossover`,
        message: `${symbol} MACD histogram crossed positive (${Number(triggerMeta.macdHistogram).toFixed(3)}) at ₹${price.toFixed(2)}.`,
      };
    case 'MACD_BEARISH_CROSS':
      return {
        title: `${symbol} MACD Bearish Crossover`,
        message: `${symbol} MACD histogram crossed negative (${Number(triggerMeta.macdHistogram).toFixed(3)}) at ₹${price.toFixed(2)}.`,
      };
    case 'VOLUME_SPIKE':
      return {
        title: `${symbol} Volume Spike Detected`,
        message: `${symbol} relative volume spiked to ${Number(triggerMeta.relativeVolume).toFixed(2)}x (>= ${target}x 20D avg) at ₹${price.toFixed(2)}.`,
      };
    case 'RECOMMENDATION_CHANGE':
      return {
        title: `${symbol} AI Recommendation Changed`,
        message: `${symbol} recommendation shifted from ${triggerMeta.previousAction || 'PRIOR'} to ${triggerMeta.newAction || 'UPDATED'}.`,
      };
    default:
      return {
        title: `${symbol} ${alert.alertType.replaceAll('_', ' ')} Triggered`,
        message: `${symbol} met ${alert.alertType} target ${target} at ₹${price.toFixed(2)}.`,
      };
  }
}

/**
 * Persists triggered alert notification to PostgreSQL AlertNotification table
 * and pushes to the bounded in-memory audit ring buffer.
 */
export async function deliverAlertNotification(
  alert,
  { currentPrice, triggerTime, channel = 'IN_APP', triggerMeta = {}, dbClient = prisma, throwOnPersistError = false }
) {
  const resolvedSymbol = alert.stock?.symbol || 'UNKNOWN';
  const resolvedTime = triggerTime || new Date();
  const numericPrice = parseFloat(currentPrice);
  const { title, message } = buildNotificationCopy(alert, resolvedSymbol, numericPrice, triggerMeta);

  const payload = {
    alertId: alert.id,
    userId: alert.userId,
    stockId: alert.stockId,
    symbol: resolvedSymbol,
    alertType: alert.alertType,
    targetValue: parseFloat(alert.targetValue.toString()),
    currentPrice: numericPrice,
    triggerTime: resolvedTime,
    channel,
    ...triggerMeta,
  };

  let persistedNotification = null;
  try {
    persistedNotification = await dbClient.alertNotification.create({
      data: {
        alertId: alert.id,
        userId: alert.userId,
        stockId: alert.stockId,
        symbol: resolvedSymbol,
        alertType: alert.alertType,
        title,
        message,
        triggerPrice: Number.isFinite(numericPrice) ? numericPrice : null,
        payload,
        channel,
        deliveryStatus: 'DELIVERED',
      },
    });
  } catch (err) {
    if (throwOnPersistError) {
      throw err;
    }
    logger.warn('Persistent AlertNotification write skipped/failed:', {
      alertId: alert.id,
      error: err.message,
    });
  }

  notificationHistory.push(payload);
  if (notificationHistory.length > 500) {
    notificationHistory.shift();
  }

  logger.info(
    `[Alert Triggered] ${resolvedSymbol}: ${alert.alertType} condition met at ${numericPrice}`,
    {
      alertId: alert.id,
      userId: alert.userId,
      notificationId: persistedNotification?.id || null,
      channel,
    }
  );

  return { delivered: true, payload, notification: persistedNotification };
}

/**
 * Evaluates all active price, percentage, technical indicator (RSI, MACD, Volume Spike),
 * and recommendation-change alerts for a stock with cooldown storm protection and atomic race safety.
 */
export async function evaluateAlertsForStock({
  stockId,
  symbol,
  currentPrice,
  previousClose,
  candleTimestamp,
  indicators: providedIndicators = null,
  recommendationTransition = null,
}) {
  if (!stockId || currentPrice === undefined || currentPrice === null) {
    throw new Error('stockId and currentPrice are required to evaluate alerts.');
  }

  const price = parseFloat(currentPrice);
  if (Number.isNaN(price) || !Number.isFinite(price) || price <= 0) {
    throw new Error('currentPrice must be a valid positive number.');
  }

  const activeAlerts = await prisma.stockAlert.findMany({
    where: {
      stockId,
      isActive: true,
    },
    include: {
      stock: {
        select: { id: true, symbol: true, companyName: true },
      },
    },
  });

  if (!activeAlerts || activeAlerts.length === 0) {
    return [];
  }

  const resolvedSymbol = symbol || activeAlerts[0]?.stock?.symbol || 'UNKNOWN';

  // Resolve previous close for percentage change alerts
  let resolvedPrevClose =
    previousClose !== undefined &&
    previousClose !== null &&
    Number.isFinite(Number(previousClose)) &&
    Number(previousClose) > 0
      ? Number(previousClose)
      : null;

  const hasPctAlert = activeAlerts.some(
    (a) => a.alertType === 'PCT_CHANGE_UP' || a.alertType === 'PCT_CHANGE_DOWN'
  );
  if (hasPctAlert && resolvedPrevClose === null) {
    const recentBars = await prisma.historicalPrice.findMany({
      where: { stockId, interval: '1D' },
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
      take: 2,
      select: { close: true },
    });
    if (recentBars.length >= 2) {
      const candidate = parseFloat(recentBars[1].close.toString());
      if (Number.isFinite(candidate) && candidate > 0) {
        resolvedPrevClose = candidate;
      }
    }
  }

  // Resolve technical indicators if any active technical indicator alert exists
  let indicatorSnapshot = providedIndicators;
  const hasTechnicalAlert = activeAlerts.some((a) => TECHNICAL_ALERT_TYPES.has(a.alertType));
  if (hasTechnicalAlert && !indicatorSnapshot) {
    try {
      const { candles } = await fetchLatestChronologicalCandles({
        stockId,
        interval: '1D',
        limit: 100,
      });
      if (Array.isArray(candles) && candles.length >= 35) {
        indicatorSnapshot = await mlClientService.computeIndicators(resolvedSymbol, candles);
      }
    } catch (err) {
      logger.warn('Technical alert indicator computation skipped:', {
        stockId,
        error: err.message,
      });
    }
  }

  // Resolve recommendation transitions strictly per horizon when RECOMMENDATION_CHANGE alerts exist
  const recTransitionsByHorizon = new Map();
  const recAlerts = activeAlerts.filter((a) => a.alertType === 'RECOMMENDATION_CHANGE');
  if (recAlerts.length > 0 && !recommendationTransition) {
    const distinctHorizons = Array.from(
      new Set(
        recAlerts.map((a) => {
          const val = Number(a.targetValue);
          return [1, 3, 5].includes(val) ? val : 1;
        })
      )
    );
    await Promise.all(
      distinctHorizons.map(async (horizonVal) => {
        try {
          const latestRecs = await prisma.recommendation.findMany({
            where: { stockId, horizon: horizonVal },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 2,
            select: { action: true, horizon: true },
          });
          if (latestRecs.length >= 2 && latestRecs[0].action !== latestRecs[1].action) {
            recTransitionsByHorizon.set(horizonVal, {
              previousAction: latestRecs[1].action,
              newAction: latestRecs[0].action,
              horizon: horizonVal,
            });
          }
        } catch {
          // Non-fatal
        }
      })
    );
  }

  const triggeredAlerts = [];
  const triggerDate = candleTimestamp ? new Date(candleTimestamp) : new Date();

  const histArr = indicatorSnapshot?.indicators?.macd?.histogram;
  const prevHistogram =
    Array.isArray(histArr) && histArr.length >= 2 ? histArr[histArr.length - 2] : null;
  const currHistogram =
    Array.isArray(histArr) && histArr.length >= 1
      ? histArr[histArr.length - 1]
      : indicatorSnapshot?.latest?.macd_histogram ?? null;

  const latestRsi = indicatorSnapshot?.latest?.rsi ?? null;
  const latestRelVol = indicatorSnapshot?.latest?.relative_volume ?? null;

  for (const alert of activeAlerts) {
    // Cooldown storm prevention guard
    const cooldownMs = Math.max(0, Number(alert.cooldownMinutes ?? 0)) * 60 * 1000;
    if (
      cooldownMs > 0 &&
      alert.lastTriggeredAt &&
      triggerDate.getTime() - new Date(alert.lastTriggeredAt).getTime() < cooldownMs
    ) {
      continue;
    }

    const target = parseFloat(alert.targetValue.toString());
    let isTriggered = false;
    let triggerMeta = {};

    if (alert.alertType === 'PRICE_ABOVE' && price >= target) {
      isTriggered = true;
    } else if (alert.alertType === 'PRICE_BELOW' && price <= target) {
      isTriggered = true;
    } else if (resolvedPrevClose !== null && resolvedPrevClose > 0 && hasPctAlert) {
      const pctChange = ((price - resolvedPrevClose) / resolvedPrevClose) * 100.0;
      if (alert.alertType === 'PCT_CHANGE_UP' && pctChange >= target) {
        isTriggered = true;
        triggerMeta = { pctChange };
      } else if (alert.alertType === 'PCT_CHANGE_DOWN' && -pctChange >= target) {
        isTriggered = true;
        triggerMeta = { pctChange };
      }
    }

    if (!isTriggered && TECHNICAL_ALERT_TYPES.has(alert.alertType)) {
      if (alert.alertType === 'RSI_ABOVE' && typeof latestRsi === 'number' && latestRsi >= target) {
        isTriggered = true;
        triggerMeta = { rsi: latestRsi };
      } else if (alert.alertType === 'RSI_BELOW' && typeof latestRsi === 'number' && latestRsi <= target) {
        isTriggered = true;
        triggerMeta = { rsi: latestRsi };
      } else if (
        alert.alertType === 'MACD_BULLISH_CROSS' &&
        typeof prevHistogram === 'number' &&
        typeof currHistogram === 'number' &&
        prevHistogram <= 0 &&
        currHistogram > 0
      ) {
        isTriggered = true;
        triggerMeta = { macdHistogram: currHistogram, previousHistogram: prevHistogram };
      } else if (
        alert.alertType === 'MACD_BEARISH_CROSS' &&
        typeof prevHistogram === 'number' &&
        typeof currHistogram === 'number' &&
        prevHistogram >= 0 &&
        currHistogram < 0
      ) {
        isTriggered = true;
        triggerMeta = { macdHistogram: currHistogram, previousHistogram: prevHistogram };
      } else if (
        alert.alertType === 'VOLUME_SPIKE' &&
        typeof latestRelVol === 'number' &&
        latestRelVol >= target
      ) {
        isTriggered = true;
        triggerMeta = { relativeVolume: latestRelVol };
      }
    }

    if (!isTriggered && alert.alertType === 'RECOMMENDATION_CHANGE') {
      const alertHorizon = [1, 3, 5].includes(Number(target)) ? Number(target) : 1;
      const matchedTransition = recommendationTransition
        ? (recommendationTransition.horizon === undefined || recommendationTransition.horizon === alertHorizon
            ? recommendationTransition
            : null)
        : recTransitionsByHorizon.get(alertHorizon) || null;
      if (matchedTransition) {
        isTriggered = true;
        triggerMeta = matchedTransition;
      }
    }

    if (isTriggered) {
      const delivery = await prisma.$transaction(async (tx) => {
        const updateResult = await tx.stockAlert.updateMany({
          where: {
            id: alert.id,
            isActive: true,
          },
          data: {
            isActive: false,
            triggeredAt: triggerDate,
            lastTriggeredAt: triggerDate,
          },
        });

        if (updateResult.count !== 1) {
          return null;
        }

        return deliverAlertNotification(alert, {
          currentPrice: price,
          triggerTime: triggerDate,
          triggerMeta,
          dbClient: tx,
          throwOnPersistError: true,
        });
      });

      if (delivery) {
        triggeredAlerts.push({
          ...alert,
          isActive: false,
          triggeredAt: triggerDate,
          lastTriggeredAt: triggerDate,
          executionPrice: price,
          notificationId: delivery.notification?.id || null,
        });
      }
    }
  }

  return triggeredAlerts;
}
