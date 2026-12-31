import { config } from '../config/index.js';
import { createRedisRetryStrategy } from '../config/redis.js';

/**
 * Returns standardized connection options for BullMQ queues and workers.
 * Requires maxRetriesPerRequest: null per BullMQ architectural constraints.
 */
export function getQueueConnectionOptions() {
  const redisUrl = config.redis.url || 'redis://localhost:6379';
  const retryStrategy = createRedisRetryStrategy();
  try {
    const parsed = new URL(redisUrl);
    return {
      host: parsed.hostname || 'localhost',
      port: parseInt(parsed.port || '6379', 10),
      username: parsed.username || undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : (process.env.REDIS_PASSWORD || undefined),
      tls: parsed.protocol === 'rediss:' ? {} : undefined,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      retryStrategy,
    };
  } catch {
    return {
      host: config.redis.host || 'localhost',
      port: config.redis.port || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      retryStrategy,
    };
  }
}
