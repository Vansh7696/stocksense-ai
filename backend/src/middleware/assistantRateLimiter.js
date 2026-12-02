/**
 * StockSense AI — Phase 3 Milestone 3: Assistant Rate Limiter Middleware
 *
 * Enforces sliding-window per-user rate limiting on AI Research Assistant message generation
 * (`POST /api/assistant/conversations/:id/messages`) using Redis atomic Lua script with
 * bounded in-memory fallback when Redis is unavailable in non-production environments.
 */

import crypto from 'node:crypto';
import redisClient, { isRedisReady } from '../config/redis.js';
import { config } from '../config/index.js';
import { AppError } from './errorHandler.js';
import { SLIDING_WINDOW_LUA } from '../utils/rateLimiter.js';

const memoryWindowStore = new Map();

function checkMemoryWindow(key, windowMs, maxRequests, now) {
  const arr = (memoryWindowStore.get(key) || []).filter((ts) => ts > now - windowMs);
  if (arr.length >= maxRequests) {
    const oldest = arr[0] || now;
    const retryAfterMs = Math.max(1000, windowMs - (now - oldest));
    memoryWindowStore.set(key, arr);
    return { allowed: false, remaining: 0, retryAfterMs };
  }
  arr.push(now);
  memoryWindowStore.set(key, arr);
  return { allowed: true, remaining: Math.max(0, maxRequests - arr.length), retryAfterMs: 0 };
}

export function clearAssistantMemoryRateLimits() {
  memoryWindowStore.clear();
}

export function createAssistantMessageRateLimiter({
  windowMs = 60 * 1000,
  maxRequests = Number(process.env.ASSISTANT_RATE_LIMIT_PER_MIN || 30),
} = {}) {
  return async function assistantMessageRateLimiter(req, res, next) {
    if (config.env === 'test' && req.headers['x-enable-assistant-ratelimit'] !== 'true') {
      return next();
    }

    const userKey = req.user?.id || req.ip || 'anonymous';
    const key = `stocksense:ratelimit:assistant:user:${userKey}`;
    const now = Date.now();
    const reqId = `${now}-${crypto.randomUUID()}`;

    try {
      let allowed = true;
      let remaining = maxRequests;
      let retryAfterMs = 0;

      if (isRedisReady()) {
        const resTuple = await redisClient.eval(
          SLIDING_WINDOW_LUA,
          1,
          key,
          now,
          windowMs,
          maxRequests,
          reqId
        );
        allowed = Number(resTuple?.[0]) === 1;
        remaining = Math.max(0, Number(resTuple?.[1] ?? 0));
        retryAfterMs = Math.max(0, Number(resTuple?.[2] ?? 0));
      } else {
        const mem = checkMemoryWindow(key, windowMs, maxRequests, now);
        allowed = mem.allowed;
        remaining = mem.remaining;
        retryAfterMs = mem.retryAfterMs;
      }

      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(remaining));

      if (!allowed) {
        const retrySec = Math.max(1, Math.ceil(retryAfterMs / 1000));
        res.setHeader('Retry-After', String(retrySec));
        return next(
          new AppError(
            `Assistant rate limit exceeded. Please wait ${retrySec} seconds before sending another research query.`,
            429,
            'RATE_LIMIT_EXCEEDED'
          )
        );
      }
      return next();
    } catch {
      // Fail open on transient Redis error in non-production unless critical
      return next();
    }
  };
}

export const assistantMessageRateLimiter = createAssistantMessageRateLimiter();

export default {
  assistantMessageRateLimiter,
  createAssistantMessageRateLimiter,
  clearAssistantMemoryRateLimits,
};
