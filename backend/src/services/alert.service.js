import { Prisma } from '@prisma/client';
import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';

export const VALID_ALERT_TYPES = new Set([
  'PRICE_ABOVE',
  'PRICE_BELOW',
  'PCT_CHANGE_UP',
  'PCT_CHANGE_DOWN',
  'RSI_ABOVE',
  'RSI_BELOW',
  'MACD_BULLISH_CROSS',
  'MACD_BEARISH_CROSS',
  'VOLUME_SPIKE',
  'RECOMMENDATION_CHANGE',
]);

const EVENT_ONLY_ALERT_TYPES = new Set([
  'MACD_BULLISH_CROSS',
  'MACD_BEARISH_CROSS',
  'RECOMMENDATION_CHANGE',
]);

/**
 * Formats a stock alert for consistent client response.
 */
function formatAlert(alert) {
  if (!alert) return null;
  return {
    id: alert.id,
    stockId: alert.stockId,
    alertType: alert.alertType,
    targetValue: alert.targetValue ? parseFloat(alert.targetValue.toString()) : null,
    notes: alert.notes || null,
    cooldownMinutes: alert.cooldownMinutes ?? 60,
    isActive: alert.isActive,
    triggeredAt: alert.triggeredAt,
    lastTriggeredAt: alert.lastTriggeredAt || null,
    createdAt: alert.createdAt,
    updatedAt: alert.updatedAt,
    stock: alert.stock
      ? {
          id: alert.stock.id,
          symbol: alert.stock.symbol,
          companyName: alert.stock.companyName,
          exchange: alert.stock.exchange?.code || null,
          segment: alert.stock.segment,
          instrumentType: alert.stock.instrumentType,
        }
      : undefined,
  };
}

/**
 * Retrieve all stock alerts belonging to the authenticated user.
 *
 * @param {string} userId
 * @returns {Promise<Array>}
 */
export async function getUserAlerts(userId) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');

  const alerts = await prisma.stockAlert.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    include: {
      stock: {
        include: {
          exchange: {
            select: { code: true, name: true },
          },
        },
      },
    },
  });

  return alerts.map(formatAlert);
}

/**
 * Retrieve a specific stock alert by ID with strict user ownership enforcement.
 *
 * @param {string} userId
 * @param {string} alertId
 * @returns {Promise<Object>}
 */
export async function getAlertById(userId, alertId) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');
  if (!alertId) throw new AppError('Alert ID is required.', 400, 'INVALID_ALERT_ID');

  const alert = await prisma.stockAlert.findFirst({
    where: { id: alertId, userId },
    include: {
      stock: {
        include: {
          exchange: {
            select: { code: true, name: true },
          },
        },
      },
    },
  });

  if (!alert) {
    throw new AppError('Stock alert not found or access denied.', 404, 'ALERT_NOT_FOUND');
  }

  return formatAlert(alert);
}

/**
 * Create a new stock price alert.
 *
 * @param {string} userId
 * @param {{ stockId: string, alertType: string, targetValue: number|string, notes?: string }} data
 * @returns {Promise<Object>}
 */
function validateAlertTargetValue(normalizedType, rawTarget) {
  const numValue = parseFloat(rawTarget);
  if (isNaN(numValue) || numValue <= 0 || !isFinite(numValue)) {
    throw new AppError(
      'targetValue must be a positive finite number.',
      400,
      'INVALID_TARGET_VALUE'
    );
  }
  if ((normalizedType === 'RSI_ABOVE' || normalizedType === 'RSI_BELOW') && (numValue < 1 || numValue > 99)) {
    throw new AppError('RSI alert threshold must be between 1 and 99.', 400, 'INVALID_TARGET_VALUE');
  }
  if (normalizedType === 'VOLUME_SPIKE' && numValue < 1.1) {
    throw new AppError('VOLUME_SPIKE multiplier must be at least 1.1x.', 400, 'INVALID_TARGET_VALUE');
  }
  return numValue;
}

function parseSafeCooldownMinutes(cooldownMinutes) {
  const parsed = Number(cooldownMinutes);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10080) {
    throw new AppError(
      'cooldownMinutes must be an integer between 0 and 10080.',
      400,
      'INVALID_COOLDOWN_MINUTES'
    );
  }
  return Math.floor(parsed);
}

export async function createAlert(
  userId,
  { stockId, alertType, targetValue, notes, cooldownMinutes = 60 }
) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');

  if (!stockId || typeof stockId !== 'string') {
    throw new AppError('A valid stockId is required.', 400, 'INVALID_STOCK_ID');
  }

  const normalizedType = alertType ? String(alertType).toUpperCase().trim() : '';
  if (!normalizedType || !VALID_ALERT_TYPES.has(normalizedType)) {
    throw new AppError(
      `Invalid alertType. Allowed: ${Array.from(VALID_ALERT_TYPES).join(', ')}`,
      400,
      'INVALID_ALERT_TYPE'
    );
  }

  const rawTarget =
    EVENT_ONLY_ALERT_TYPES.has(normalizedType) &&
    (targetValue === undefined || targetValue === null || targetValue === '')
      ? 1
      : targetValue;

  const numValue = validateAlertTargetValue(normalizedType, rawTarget);
  const safeCooldown = parseSafeCooldownMinutes(cooldownMinutes);

  const cleanNotes = notes && typeof notes === 'string' ? notes.trim().slice(0, 255) : null;

  // Validate stock exists and is active
  const stock = await prisma.stock.findUnique({
    where: { id: stockId },
    include: { exchange: true },
  });

  if (!stock) {
    throw new AppError('Referenced stock not found.', 404, 'STOCK_NOT_FOUND');
  }

  if (!stock.isActive) {
    throw new AppError('Cannot create alert on inactive or delisted stock.', 400, 'STOCK_INACTIVE');
  }

  const alert = await prisma.stockAlert.create({
    data: {
      userId,
      stockId: stock.id,
      alertType: normalizedType,
      targetValue: new Prisma.Decimal(numValue.toFixed(4)),
      notes: cleanNotes,
      cooldownMinutes: safeCooldown,
      isActive: true,
    },
    include: {
      stock: {
        include: {
          exchange: {
            select: { code: true, name: true },
          },
        },
      },
    },
  });

  return formatAlert(alert);
}

/**
 * Update an existing stock alert.
 *
 * @param {string} userId
 * @param {string} alertId
 * @param {{ targetValue?: number|string, notes?: string, isActive?: boolean }} data
 * @returns {Promise<Object>}
 */
export async function updateAlert(userId, alertId, { targetValue, notes, isActive, cooldownMinutes }) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');
  if (!alertId) throw new AppError('Alert ID is required.', 400, 'INVALID_ALERT_ID');

  const existing = await prisma.stockAlert.findFirst({
    where: { id: alertId, userId },
  });

  if (!existing) {
    throw new AppError('Stock alert not found or access denied.', 404, 'ALERT_NOT_FOUND');
  }

  const updateData = {};

  if (targetValue !== undefined) {
    const numValue = validateAlertTargetValue(existing.alertType, targetValue);
    updateData.targetValue = new Prisma.Decimal(numValue.toFixed(4));
  }

  if (notes !== undefined) {
    updateData.notes = typeof notes === 'string' ? notes.trim().slice(0, 255) : null;
  }

  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') {
      throw new AppError('isActive must be a boolean value.', 400, 'INVALID_IS_ACTIVE');
    }
    updateData.isActive = isActive;
  }

  if (cooldownMinutes !== undefined) {
    updateData.cooldownMinutes = parseSafeCooldownMinutes(cooldownMinutes);
  }

  const updated = await prisma.stockAlert.update({
    where: { id: alertId },
    data: updateData,
    include: {
      stock: {
        include: {
          exchange: {
            select: { code: true, name: true },
          },
        },
      },
    },
  });

  return formatAlert(updated);
}

/**
 * Delete a user's stock alert with strict ownership validation.
 *
 * @param {string} userId
 * @param {string} alertId
 * @returns {Promise<{ success: boolean, message: string }>}
 */
export async function deleteAlert(userId, alertId) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');
  if (!alertId) throw new AppError('Alert ID is required.', 400, 'INVALID_ALERT_ID');

  const existing = await prisma.stockAlert.findFirst({
    where: { id: alertId, userId },
  });

  if (!existing) {
    throw new AppError('Stock alert not found or access denied.', 404, 'ALERT_NOT_FOUND');
  }

  await prisma.stockAlert.delete({
    where: { id: alertId },
  });

  return {
    success: true,
    message: 'Stock alert deleted successfully.',
  };
}

export function formatNotification(row) {
  if (!row) return null;
  return {
    id: row.id,
    alertId: row.alertId || null,
    userId: row.userId,
    stockId: row.stockId,
    symbol: row.symbol,
    alertType: row.alertType,
    title: row.title,
    message: row.message,
    triggerPrice: row.triggerPrice !== null ? Number(row.triggerPrice) : null,
    payload: row.payload || {},
    channel: row.channel,
    deliveryStatus: row.deliveryStatus,
    readAt: row.readAt ? new Date(row.readAt).toISOString() : null,
    isRead: Boolean(row.readAt),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function listUserNotifications(userId, { unreadOnly = false, limit = 50 } = {}) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));

  const [rows, unreadCount] = await Promise.all([
    prisma.alertNotification.findMany({
      where: {
        userId,
        ...(unreadOnly ? { readAt: null } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: safeLimit,
    }),
    prisma.alertNotification.count({
      where: { userId, readAt: null },
    }),
  ]);

  const notifications = rows.map(formatNotification);
  return {
    notifications,
    count: notifications.length,
    unreadCount,
  };
}

export async function markNotificationRead(userId, notificationId) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');

  const existing = await prisma.alertNotification.findUnique({
    where: { id: notificationId },
  });

  if (!existing || existing.userId !== userId) {
    throw new AppError('Notification not found or access denied.', 404, 'NOTIFICATION_NOT_FOUND');
  }

  const updated = existing.readAt
    ? existing
    : await prisma.alertNotification.update({
        where: { id: notificationId },
        data: { readAt: new Date() },
      });

  return formatNotification(updated);
}

export async function markAllNotificationsRead(userId) {
  if (!userId) throw new AppError('User ID is required.', 401, 'UNAUTHORIZED');
  const res = await prisma.alertNotification.updateMany({
    where: { userId, readAt: null },
    data: { readAt: new Date() },
  });
  return { markedCount: res.count };
}
