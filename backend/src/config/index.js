import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Prioritize backend/.env regardless of current working directory
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

export const INSECURE_JWT_SECRETS = new Set([
  'dev_super_secret_jwt_key_stocksense',
  'super_secret_jwt_key_change_in_production_stocksense_ai',
  'your_jwt_secret_minimum_32_characters_here',
  'your_jwt_secret_key_minimum_32_characters_here',
  'secret',
  'jwt_secret',
  'changeme',
]);

export const INSECURE_ENCRYPTION_KEYS = new Set([
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  'your_64_character_hex_encryption_key_here',
]);

/**
 * Validates the JWT secret for the specified runtime environment.
 * In production:
 * - Throws a fatal error if JWT_SECRET is missing or empty.
 * - Throws a fatal error if JWT_SECRET matches a known insecure placeholder or fallback.
 * - Throws a fatal error if JWT_SECRET is shorter than 32 characters.
 * In non-production (development / test):
 * - Returns the provided secret, or a safe development fallback if unset.
 *
 * @param {string} [secret]
 * @param {string} [env]
 * @returns {string} Validated secret
 */
export function validateJwtSecret(secret, env) {
  const resolvedEnv = env !== undefined ? env : (process.env.NODE_ENV || 'development');
  const resolvedSecret = arguments.length >= 1 ? secret : process.env.JWT_SECRET;
  const isProduction = resolvedEnv === 'production';

  if (!resolvedSecret || typeof resolvedSecret !== 'string' || resolvedSecret.trim().length === 0) {
    if (isProduction) {
      throw new Error(
        'Fatal configuration error: JWT_SECRET environment variable is mandatory in production.'
      );
    }
    return 'dev_super_secret_jwt_key_stocksense';
  }

  const trimmed = resolvedSecret.trim();

  if (isProduction) {
    if (INSECURE_JWT_SECRETS.has(trimmed)) {
      throw new Error(
        'Fatal configuration error: Insecure or placeholder JWT_SECRET cannot be used in production.'
      );
    }
    if (trimmed.length < 32) {
      throw new Error(
        `Fatal configuration error: JWT_SECRET in production must be at least 32 characters long for cryptographic security (was ${trimmed.length}).`
      );
    }
  }

  return trimmed;
}

/**
 * Validates the AES-256-GCM application encryption key.
 * In non-test environments (production, development):
 * - Throws a fatal configuration error if APP_ENCRYPTION_KEY is missing or empty.
 * - Throws a fatal configuration error if APP_ENCRYPTION_KEY is not a valid 64-hex character string.
 * - In production: throws a fatal error if APP_ENCRYPTION_KEY matches a known sample or placeholder key.
 * In test environment:
 * - Injects an isolated deterministic test key if APP_ENCRYPTION_KEY is unset to preserve test execution.
 *
 * @param {string} [key]
 * @param {string} [env]
 * @returns {string} 64-character hexadecimal key
 */
export function validateAppEncryptionKey(key, env) {
  const resolvedEnv = env !== undefined ? env : (process.env.NODE_ENV || 'development');
  const resolvedKey = arguments.length >= 1 ? key : process.env.APP_ENCRYPTION_KEY;
  const isTest = resolvedEnv === 'test';
  const isProduction = resolvedEnv === 'production';

  if (!resolvedKey || typeof resolvedKey !== 'string' || resolvedKey.trim().length === 0) {
    if (isTest) {
      // In isolated test environments, use deterministic test-only key if none provided
      return '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    }
    throw new Error(
      'Fatal configuration error: APP_ENCRYPTION_KEY environment variable is mandatory in non-test environments. A 64-character hexadecimal key (32 bytes) is required.'
    );
  }

  const trimmed = resolvedKey.trim();
  const hexRegex = /^[0-9a-fA-F]{64}$/;

  if (!hexRegex.test(trimmed)) {
    throw new Error(
      `Fatal configuration error: APP_ENCRYPTION_KEY must be exactly 64 hexadecimal characters (32 bytes), received ${trimmed.length} characters.`
    );
  }

  if (isProduction && INSECURE_ENCRYPTION_KEYS.has(trimmed.toLowerCase())) {
    throw new Error(
      'Fatal configuration error: Known sample or placeholder APP_ENCRYPTION_KEY cannot be used in production.'
    );
  }

  return trimmed;
}

/**
 * Validates the HMAC CSRF secret for the specified runtime environment.
 *
 * @param {string} [secret]
 * @param {string} [env]
 * @returns {string} Validated CSRF secret
 */
export function validateCsrfSecret(secret, env) {
  const resolvedEnv = env !== undefined ? env : (process.env.NODE_ENV || 'development');
  const resolvedSecret = arguments.length >= 1 ? secret : process.env.CSRF_SECRET;
  const isProduction = resolvedEnv === 'production';

  if (!resolvedSecret || typeof resolvedSecret !== 'string' || resolvedSecret.trim().length === 0) {
    if (isProduction) {
      throw new Error(
        'Fatal configuration error: CSRF_SECRET environment variable is mandatory in production.'
      );
    }
    return 'dev_super_secret_csrf_hmac_signing_key_32chars!';
  }

  const trimmed = resolvedSecret.trim();

  if (isProduction) {
    if (trimmed === 'dev_super_secret_csrf_hmac_signing_key_32chars!') {
      throw new Error(
        'Fatal configuration error: Insecure or placeholder CSRF_SECRET cannot be used in production.'
      );
    }
    if (trimmed.length < 32) {
      throw new Error(
        `Fatal configuration error: CSRF_SECRET in production must be at least 32 characters long (was ${trimmed.length}).`
      );
    }
  }

  return trimmed;
}

/**
 * Validates production environment completeness and security postures.
 * Enforces strong secrets, valid database URIs, explicit Redis endpoints, and strict CORS origins.
 *
 * @param {Record<string, string|undefined>} [envVars=process.env]
 * @param {string} [targetEnv]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateProductionEnvironment(envVars = process.env, targetEnv) {
  const env = targetEnv !== undefined ? targetEnv : (envVars.NODE_ENV || 'development');
  const errors = [];

  if (env !== 'production') {
    return { valid: true, errors: [] };
  }

  // 1. JWT Secret Validation
  try {
    validateJwtSecret(envVars.JWT_SECRET, 'production');
  } catch (err) {
    errors.push(err.message);
  }

  // 2. Application Encryption Key Validation
  try {
    validateAppEncryptionKey(envVars.APP_ENCRYPTION_KEY, 'production');
  } catch (err) {
    errors.push(err.message);
  }

  // 3. CSRF Secret Validation
  try {
    validateCsrfSecret(envVars.CSRF_SECRET, 'production');
  } catch (err) {
    errors.push(err.message);
  }

  // 4. Database URL Validation
  const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
  const REQUIRED_DB_SSL_MODES = new Set(['require', 'verify-ca', 'verify-full']);
  const INSECURE_PLACEHOLDER_PASSWORDS = new Set(['postgres', 'root', 'password', 'changeme', 'stocksense_password', 'your_secure_password_here']);

  const dbUrl = envVars.DATABASE_URL;
  if (!dbUrl || typeof dbUrl !== 'string' || dbUrl.trim().length === 0) {
    errors.push('DATABASE_URL environment variable is mandatory in production.');
  } else if (!dbUrl.startsWith('postgresql://') && !dbUrl.startsWith('postgres://')) {
    errors.push('DATABASE_URL must be a valid postgresql:// connection URI.');
  } else if (dbUrl.includes('postgres:postgres@') || dbUrl.includes('root:root@')) {
    errors.push('DATABASE_URL must not use default or trivial credentials (postgres:postgres) in production.');
  } else {
    try {
      const parsedDb = new URL(dbUrl);
      const dbHost = (parsedDb.hostname || '').toLowerCase();
      const dbPass = parsedDb.password ? decodeURIComponent(parsedDb.password) : '';
      const sslMode = (parsedDb.searchParams.get('sslmode') || '').toLowerCase();
      const allowInternalNoSsl = envVars.ALLOW_INSECURE_INTERNAL_DB_SSL === 'true';

      const isSingleLabelInternalHost = Boolean(dbHost) && !LOCALHOST_HOSTS.has(dbHost) && !dbHost.includes('.');

      if (!dbHost || LOCALHOST_HOSTS.has(dbHost)) {
        errors.push('DATABASE_URL must not target a localhost/loopback host in production.');
      }
      if (!dbPass || INSECURE_PLACEHOLDER_PASSWORDS.has(dbPass.toLowerCase())) {
        errors.push('DATABASE_URL must include a non-trivial password in production.');
      }
      if (!REQUIRED_DB_SSL_MODES.has(sslMode) && !(allowInternalNoSsl && isSingleLabelInternalHost)) {
        errors.push(
          'DATABASE_URL must enforce TLS via sslmode=require, verify-ca, or verify-full in production (internal non-TLS opt-out applies only to single-label internal service hostnames).'
        );
      }
    } catch {
      errors.push('DATABASE_URL must be a syntactically valid postgresql:// URI in production.');
    }
  }

  // 5. Redis URL & Authentication Validation
  const redisUrl = envVars.REDIS_URL;
  if (!redisUrl || typeof redisUrl !== 'string' || redisUrl.trim().length === 0) {
    errors.push('REDIS_URL environment variable is mandatory in production.');
  } else if (!redisUrl.startsWith('redis://') && !redisUrl.startsWith('rediss://')) {
    errors.push('REDIS_URL must begin with redis:// or rediss:// protocol.');
  } else {
    try {
      const parsedRedis = new URL(redisUrl);
      const redisHost = (parsedRedis.hostname || '').toLowerCase();
      const redisPassword = parsedRedis.password
        ? decodeURIComponent(parsedRedis.password)
        : (envVars.REDIS_PASSWORD || '');

      if (!redisHost || LOCALHOST_HOSTS.has(redisHost)) {
        errors.push('REDIS_URL must not target a localhost/loopback host in production.');
      }
      if (!redisPassword || redisPassword.trim().length === 0 || INSECURE_PLACEHOLDER_PASSWORDS.has(redisPassword.trim().toLowerCase())) {
        errors.push('REDIS_URL (or REDIS_PASSWORD) must specify a non-trivial Redis authentication password in production.');
      }
    } catch {
      errors.push('REDIS_URL must be a syntactically valid redis:// or rediss:// URI in production.');
    }
  }

  // 6. CORS Origin Security Validation
  const corsOrigin = envVars.CORS_ORIGIN;
  if (!corsOrigin || corsOrigin.trim() === '*' || corsOrigin.includes('*')) {
    errors.push('CORS_ORIGIN cannot be a wildcard (*) in production environments.');
  }

  // 7. Optional Metrics Auth Token Strength Validation (when configured)
  const metricsToken = envVars.METRICS_AUTH_TOKEN;
  if (metricsToken !== undefined && String(metricsToken).trim().length > 0) {
    if (String(metricsToken).trim().length < 32) {
      errors.push('METRICS_AUTH_TOKEN must be at least 32 characters long when configured in production.');
    }
  }

  if (errors.length > 0) {
    const errorMsg = `Production environment configuration validation failed:\n  - ${errors.join('\n  - ')}`;
    const err = new Error(errorMsg);
    err.validationErrors = errors;
    throw err;
  }

  return { valid: true, errors: [] };
}

const currentEnv = process.env.NODE_ENV || 'development';

export const config = {
  env: currentEnv,
  port: parseInt(process.env.PORT || '5001', 10),
  corsOrigin: process.env.CORS_ORIGIN !== undefined
    ? process.env.CORS_ORIGIN
    : (currentEnv === 'production' ? '' : 'http://localhost:5173'),
  jwt: {
    secret: validateJwtSecret(process.env.JWT_SECRET, currentEnv),
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
    algorithm: 'HS256',
    userAuthSecret: validateJwtSecret(
      process.env.JWT_USER_AUTH_SECRET || process.env.JWT_SECRET,
      currentEnv
    ),
    accessTokenExpiresIn: '15m',
    issuer: 'stocksense-api',
    audience: 'stocksense-client',
  },
  auth: {
    csrfSecret: validateCsrfSecret(process.env.CSRF_SECRET, currentEnv),
    idleSessionMs: 7 * 24 * 60 * 60 * 1000, // 7 days
    absoluteSessionMs: 30 * 24 * 60 * 60 * 1000, // 30 days
    cookieDomain: process.env.COOKIE_DOMAIN || undefined,
    cookieSameSite: (process.env.COOKIE_SAMESITE || 'lax').toLowerCase(),
    maxConcurrentHashes: parseInt(process.env.AUTH_MAX_CONCURRENT_HASHES || '4', 10),
    argon2: {
      memoryCost: 32768, // 32 MiB
      timeCost: 3,
      parallelism: 1,
    },
    bcrypt: {
      saltRounds: 12,
      maxBytes: 72,
    },
    passwordPolicy: {
      minCodePoints: 15,
      maxCodePoints: 128,
      maxBytes: 512,
    },
  },
  security: {
    encryptionKey: validateAppEncryptionKey(process.env.APP_ENCRYPTION_KEY, currentEnv),
  },
  database: {
    url: (currentEnv === 'test' && process.env.TEST_DATABASE_URL)
      ? process.env.TEST_DATABASE_URL
      : (process.env.DATABASE_URL || ''),
    testUrl: process.env.TEST_DATABASE_URL || '',
  },
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10)
  },
  mlService: {
    url: (process.env.ML_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, ''),
    timeoutMs: Math.max(100, parseInt(process.env.ML_SERVICE_TIMEOUT_MS || '5000', 10) || 5000),
    healthTimeoutMs: Math.max(100, parseInt(process.env.ML_SERVICE_HEALTH_TIMEOUT_MS || '1500', 10) || 1500),
  },
  upstox: {
    apiKey: process.env.UPSTOX_API_KEY || (process.env.NODE_ENV === 'test' ? 'test_upstox_api_key' : ''),
    apiSecret: process.env.UPSTOX_API_SECRET || (process.env.NODE_ENV === 'test' ? 'test_upstox_api_secret' : ''),
    redirectUri: process.env.UPSTOX_REDIRECT_URI || 'http://localhost:5001/api/auth/upstox/callback',
    accessToken: process.env.NODE_ENV === 'test' ? '' : (process.env.UPSTOX_ACCESS_TOKEN || ''),
    baseUrl: process.env.UPSTOX_BASE_URL || 'https://api.upstox.com/v2',
    instrumentsUrl: process.env.UPSTOX_INSTRUMENTS_URL || 'https://assets.upstox.com/market-quote/instruments/exchange/complete.json.gz',
    historicalRateLimit: parseInt(process.env.UPSTOX_HISTORICAL_RATE_LIMIT || '5', 10),
    quoteRateLimit: parseInt(process.env.UPSTOX_QUOTE_RATE_LIMIT || '8', 10),
    minuteRateLimit: parseInt(process.env.UPSTOX_MINUTE_RATE_LIMIT || '250', 10),
    thirtyMinRateLimit: parseInt(process.env.UPSTOX_30MIN_RATE_LIMIT || '1000', 10),
  },
  marketDataSync: {
    enabled: process.env.MARKET_DATA_SYNC_ENABLED !== undefined
      ? process.env.MARKET_DATA_SYNC_ENABLED === 'true'
      : currentEnv !== 'test',
    cron: process.env.MARKET_DATA_SYNC_CRON || '0 16 * * 1-5',
    timezone: process.env.MARKET_DATA_SYNC_TIMEZONE || 'Asia/Kolkata',
    exchange: (process.env.MARKET_DATA_SYNC_EXCHANGE || 'NSE').trim().toUpperCase(),
    interval: process.env.MARKET_DATA_SYNC_INTERVAL || '1D',
    symbols: (process.env.MARKET_DATA_SYNC_SYMBOLS || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  },
};
