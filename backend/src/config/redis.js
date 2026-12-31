import Redis from 'ioredis';
import { config } from './index.js';

let redisClient = null;
let isConnected = false;
let lastErrorLogAt = 0;

const ERROR_LOG_THROTTLE_MS = 30_000;

/**
 * Creates an ioredis retryStrategy with bounded exponential backoff and jitter.
 * In `test` mode, retries terminate after `maxTestRetries` so offline unit tests never hang.
 * In `development` and `production`, retries continue indefinitely with capped delays.
 *
 * @param {Object} [options]
 * @param {string} [options.env]
 * @param {number} [options.baseDelayMs]
 * @param {number} [options.maxDelayMs]
 * @param {number} [options.maxTestRetries]
 * @param {() => number} [options.randomFn]
 * @returns {(times: number) => number|null}
 */
export function createRedisRetryStrategy({
  env = config.env,
  baseDelayMs = 200,
  maxDelayMs = 30_000,
  maxTestRetries = 3,
  randomFn = Math.random,
} = {}) {
  return (times) => {
    const attempt = Math.max(1, Number(times) || 1);
    if (env === 'test') {
      if (attempt > maxTestRetries) {
        return null;
      }
      return Math.min(attempt * 100, 1000);
    }

    const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
    const maxJitter = Math.min(250, Math.floor(expDelay * 0.2));
    const jitter = maxJitter > 0 ? Math.floor(randomFn() * (maxJitter + 1)) : 0;
    return Math.min(maxDelayMs, expDelay + jitter);
  };
}

/**
 * Builds normalized ioredis client options, supporting REDIS_PASSWORD fallback
 * when credentials are omitted from REDIS_URL.
 *
 * @param {string} [redisUrl=config.redis.url]
 * @param {string} [redisPassword=process.env.REDIS_PASSWORD]
 * @param {string} [env=config.env]
 * @returns {import('ioredis').RedisOptions}
 */
export function buildRedisClientOptions(
  redisUrl = config.redis.url,
  redisPassword = process.env.REDIS_PASSWORD,
  env = config.env
) {
  const options = {
    maxRetriesPerRequest: 1,
    retryStrategy: createRedisRetryStrategy({ env }),
    lazyConnect: true,
  };

  let hasEmbeddedPassword = false;
  if (redisUrl && typeof redisUrl === 'string') {
    try {
      const parsed = new URL(redisUrl);
      hasEmbeddedPassword = Boolean(parsed.password && parsed.password.length > 0);
    } catch {
      // Let ioredis handle malformed URL connection failures gracefully
    }
  }

  if (!hasEmbeddedPassword && typeof redisPassword === 'string' && redisPassword.trim().length > 0) {
    options.password = redisPassword;
  }

  return options;
}

/**
 * Attaches connection lifecycle listeners so isConnected becomes true only
 * after Redis completes authentication and reaches 'ready'.
 */
export function attachRedisLifecycleHandlers(client, onStateChange, env = config.env) {
  client.on('connect', () => {
    // Wait for 'ready' before marking usable so AUTH failures do not report ready
  });

  client.on('ready', () => {
    onStateChange(true);
    console.log('[Redis] Connection established successfully');
  });

  client.on('close', () => {
    onStateChange(false);
  });

  client.on('end', () => {
    onStateChange(false);
  });

  client.on('error', (err) => {
    onStateChange(false);
    if (env === 'production') {
      const now = Date.now();
      if (now - lastErrorLogAt >= ERROR_LOG_THROTTLE_MS) {
        lastErrorLogAt = now;
        console.warn(`[Redis] Connection error (retrying with backoff): ${err.message}`);
      }
    }
  });
}

try {
  redisClient = new Redis(config.redis.url, buildRedisClientOptions());
  attachRedisLifecycleHandlers(redisClient, (ready) => {
    isConnected = ready;
  });

  // Attempt non-blocking connection
  redisClient.connect().catch((err) => {
    console.warn(`[Redis] Notice: Redis service not connected (${err.message}). Application running with in-memory caching fallback.`);
  });
} catch (error) {
  console.warn(`[Redis] Notice: Redis client initialization skipped: ${error.message}`);
}

export const isRedisReady = () => isConnected;
export default redisClient;
