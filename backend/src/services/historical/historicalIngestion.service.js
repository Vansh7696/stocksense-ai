import crypto from 'node:crypto';
import defaultPersistence from './historicalPersistence.js';
import { marketDataProvider } from '../../providers/index.js';
import marketDataValidatorService from '../marketDataValidator.service.js';
import defaultCacheService from '../cache.service.js';
import tokenService from '../token.service.js';
import defaultPrisma from '../../config/prisma.js';
import defaultRedisClient, { isRedisReady } from '../../config/redis.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  resolveCanonicalIntervalOrThrow,
  isIntradayInterval,
  getDefaultLookbackDaysForInterval,
} from '../../utils/intervals.js';
import {
  analyzeIntervalCandleCoverage,
  isIntradaySessionComplete,
  toKolkataDateString,
} from '../../utils/tradingCalendar.js';

export const HISTORICAL_INGESTION_LOCK_KEY = 'stocksense:lock:historical_ingestion';
export const HISTORICAL_INGESTION_LOCK_TTL_SECONDS = 900; // 15 minutes
export const DEFAULT_HISTORICAL_YEARS = 3; // Target 3-5 years of daily history
export const ALLOWED_INGESTION_EXCHANGES = new Set(['NSE', 'BSE']);

export const INITIAL_NSE_EQUITIES = [
  'RELIANCE',
  'TCS',
  'INFY',
  'HDFCBANK',
  'ICICIBANK',
];

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns a YYYY-MM-DD date string formatted in the Asia/Kolkata timezone (UTC+05:30).
 *
 * @param {Date} [date=new Date()]
 * @returns {string} YYYY-MM-DD in Asia/Kolkata
 */
export function getKolkataDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export class HistoricalIngestionService {
  /**
   * @param {Object} [options]
   * @param {Object} [options.provider] Market data provider (defaults to UpstoxProvider)
   * @param {Object} [options.validator] Market data validator service
   * @param {Object} [options.persistence] Historical candle persistence layer
   * @param {Object} [options.cacheService] Cache service
   * @param {Object} [options.tokenManager] Token manager
   * @param {Object} [options.prisma] Prisma client
   * @param {Object} [options.redisClient] Redis client
   * @param {number} [options.lockTtlSeconds] Custom lock TTL
   */
  constructor(options = {}) {
    this.provider = options.provider || marketDataProvider;
    this.validator = options.validator || marketDataValidatorService;
    this.persistence = options.persistence || defaultPersistence;
    this.cacheService = options.cacheService || defaultCacheService;
    this.tokenManager = options.tokenManager || tokenService;
    this.prisma = options.prisma || defaultPrisma;
    this.redisClient = options.redisClient !== undefined ? options.redisClient : defaultRedisClient;
    this.lockTtlSeconds = options.lockTtlSeconds || HISTORICAL_INGESTION_LOCK_TTL_SECONDS;
    this._legacyLockCtx = this._createLockContext();
  }

  _createLockContext() {
    return {
      token: null,
      heartbeatInterval: null,
      lockLost: false,
      lockLostError: null,
    };
  }

  get _currentLockToken() {
    return this._legacyLockCtx.token;
  }

  set _currentLockToken(val) {
    this._legacyLockCtx.token = val;
  }

  get _heartbeatInterval() {
    return this._legacyLockCtx.heartbeatInterval;
  }

  set _heartbeatInterval(val) {
    this._legacyLockCtx.heartbeatInterval = val;
  }

  get _lockLost() {
    return this._legacyLockCtx.lockLost;
  }

  set _lockLost(val) {
    this._legacyLockCtx.lockLost = val;
  }

  get _lockLostError() {
    return this._legacyLockCtx.lockLostError;
  }

  set _lockLostError(val) {
    this._legacyLockCtx.lockLostError = val;
  }

  /**
   * Acquires a distributed lock with a cryptographically unique ownership token
   * using atomic SET NX EX to prevent overlapping ingestion runs.
   *
   * Fail-Closed Policy:
   * Redis is mandatory. If Redis is down or unavailable, ingestion fails immediately
   * with HTTP 503 (INGESTION_LOCK_UNAVAILABLE) before querying broker APIs or database.
   *
   * @param {number} [ttlSeconds]
   * @param {Object} [lockCtx] Isolated per-execution lock context
   * @returns {Promise<boolean>}
   */
  async _acquireLock(ttlSeconds, lockCtx = this._legacyLockCtx) {
    const ttl = ttlSeconds || this.lockTtlSeconds;
    const token = crypto.randomUUID();

    if (this.redisClient && !isRedisReady() && (this.redisClient.status === 'connecting' || this.redisClient.status === 'wait')) {
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 800);
        this.redisClient.once('connect', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }

    const isReady = Boolean(
      this.redisClient &&
      (this.redisClient === defaultRedisClient
        ? isRedisReady()
        : (this.redisClient.status === undefined || this.redisClient.status === 'ready'))
    );

    if (!isReady) {
      throw new AppError(
        'Distributed historical ingestion lock is unavailable. Redis is mandatory for historical ingestion.',
        503,
        'INGESTION_LOCK_UNAVAILABLE'
      );
    }

    try {
      const acquired = await this.redisClient.set(
        HISTORICAL_INGESTION_LOCK_KEY,
        token,
        'EX',
        ttl,
        'NX'
      );
      if (acquired === 'OK') {
        lockCtx.token = token;
        lockCtx.lockLost = false;
        lockCtx.lockLostError = null;
        return true;
      }
      return false;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        `Failed to acquire distributed lock: ${err.message}`,
        503,
        'INGESTION_LOCK_UNAVAILABLE'
      );
    }
  }

  /**
   * Safely renews the distributed lock TTL using atomic Lua script.
   * Only extends the lock if the key still exists and is currently owned
   * by this execution's unique token. Prevents renewing or touching another execution's lock.
   *
   * @param {number} [ttlSeconds]
   * @param {Object} [lockCtx]
   * @returns {Promise<boolean>} True if successfully renewed, false if expired or owned by another worker
   */
  async _renewLock(ttlSeconds, lockCtx = this._legacyLockCtx) {
    const ttl = ttlSeconds || this.lockTtlSeconds;
    const token = lockCtx.token;

    if (!token || !this.redisClient) {
      return false;
    }

    try {
      const luaScript = `
if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("expire", KEYS[1], ARGV[2])
else
    return 0
end`;
      const res = await this.redisClient.eval(
        luaScript,
        1,
        HISTORICAL_INGESTION_LOCK_KEY,
        token,
        ttl
      );
      if (res === 1) {
        return true;
      }
      lockCtx.lockLost = true;
      lockCtx.lockLostError = new AppError(
        'Distributed lock renewal failed. Ingestion lock was lost or acquired by another process.',
        500,
        'INGESTION_LOCK_LOST'
      );
      this._stopHeartbeat(lockCtx);
      return false;
    } catch (err) {
      lockCtx.lockLost = true;
      lockCtx.lockLostError = new AppError(
        `Distributed lock renewal failed due to Redis error: ${err.message}`,
        503,
        'INGESTION_LOCK_LOST'
      );
      this._stopHeartbeat(lockCtx);
      return false;
    }
  }

  /**
   * Starts a background heartbeat interval to safely renew the distributed lock
   * during long-running ingestion jobs before the TTL window expires.
   *
   * @param {number} [ttlSeconds]
   * @param {Object} [lockCtx]
   */
  _startHeartbeat(ttlSeconds, lockCtx = this._legacyLockCtx) {
    this._stopHeartbeat(lockCtx);
    const ttl = ttlSeconds || this.lockTtlSeconds;
    // Renew every 1/3 of the TTL window (minimum 1 second)
    const intervalMs = Math.max(1000, Math.floor(ttl / 3) * 1000);

    lockCtx.heartbeatInterval = setInterval(async () => {
      try {
        const renewed = await this._renewLock(ttl, lockCtx);
        if (!renewed) {
          this._stopHeartbeat(lockCtx);
        }
      } catch {
        this._stopHeartbeat(lockCtx);
      }
    }, intervalMs);

    if (lockCtx.heartbeatInterval.unref) {
      lockCtx.heartbeatInterval.unref();
    }
  }

  /**
   * Stops the background lock heartbeat for the given execution context.
   * @param {Object} [lockCtx]
   */
  _stopHeartbeat(lockCtx = this._legacyLockCtx) {
    if (lockCtx.heartbeatInterval) {
      clearInterval(lockCtx.heartbeatInterval);
      lockCtx.heartbeatInterval = null;
    }
  }

  /**
   * Asserts that this execution still holds the distributed ingestion lock.
   * Fails closed immediately by throwing INGESTION_LOCK_LOST if the lock
   * was lost, expired, or acquired by another process.
   *
   * @param {Object} [lockCtx]
   * @throws {AppError} INGESTION_LOCK_LOST (500 or 503)
   */
  async _assertLockHeld(lockCtx = this._legacyLockCtx) {
    if (lockCtx.lockLost) {
      throw (
        lockCtx.lockLostError ||
        new AppError(
          'Distributed ingestion lock has been lost. Aborting processing.',
          500,
          'INGESTION_LOCK_LOST'
        )
      );
    }

    if (!lockCtx.token) {
      throw new AppError(
        'No active distributed ingestion lock is held by this worker.',
        500,
        'INGESTION_LOCK_LOST'
      );
    }

    if (this.redisClient) {
      try {
        const currentOwner = await this.redisClient.get(HISTORICAL_INGESTION_LOCK_KEY);
        if (currentOwner !== lockCtx.token) {
          lockCtx.lockLost = true;
          this._stopHeartbeat(lockCtx);
          lockCtx.lockLostError = new AppError(
            'Distributed lock ownership check failed. Lock was lost or acquired by another process.',
            500,
            'INGESTION_LOCK_LOST'
          );
          throw lockCtx.lockLostError;
        }
      } catch (err) {
        if (err.code === 'INGESTION_LOCK_LOST') throw err;
        lockCtx.lockLost = true;
        this._stopHeartbeat(lockCtx);
        lockCtx.lockLostError = new AppError(
          `Distributed lock check failed due to Redis error: ${err.message}`,
          503,
          'INGESTION_LOCK_LOST'
        );
        throw lockCtx.lockLostError;
      }
    }
  }

  /**
   * Releases the distributed lock using atomic Lua compare-and-delete.
   *
   * @param {string} [tokenToRelease]
   * @param {Object} [lockCtx]
   * @returns {Promise<boolean>}
   */
  async _releaseLock(tokenToRelease, lockCtx = this._legacyLockCtx) {
    this._stopHeartbeat(lockCtx);
    const token = tokenToRelease || lockCtx.token;
    lockCtx.token = null;
    lockCtx.lockLost = false;
    lockCtx.lockLostError = null;

    if (!token) {
      return false;
    }

    if (this.redisClient) {
      try {
        const luaScript = `
if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
else
    return 0
end`;
        const res = await this.redisClient.eval(luaScript, 1, HISTORICAL_INGESTION_LOCK_KEY, token);
        return res === 1;
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * Normalizes and validates symbol list input.
   *
   * @param {string|Array<string>} [symbolsInput]
   * @param {boolean} [allSymbols=false]
   * @returns {Array<string>} Array of uppercase symbol strings
   */
  _normalizeSymbols(symbolsInput, allSymbols = false) {
    if (allSymbols || !symbolsInput) {
      return [...INITIAL_NSE_EQUITIES];
    }

    let list = [];
    if (Array.isArray(symbolsInput)) {
      list = symbolsInput;
    } else if (typeof symbolsInput === 'string') {
      list = symbolsInput.split(',').map((s) => s.trim());
    }

    const cleaned = list.map((s) => s.trim().toUpperCase()).filter((s) => s.length > 0);
    if (cleaned.length === 0) {
      return [...INITIAL_NSE_EQUITIES];
    }

    return Array.from(new Set(cleaned));
  }

  /**
   * Validates date parameters (YYYY-MM-DD) and chronological ordering in Asia/Kolkata timezone.
   * Rejects future trading dates and uses interval-aware default lookbacks when `from` & `years`
   * are omitted.
   *
   * @param {string} [from]
   * @param {string} [to]
   * @param {number|null} [years]
   * @param {string} [interval='1D']
   * @returns {{ fromDate: string, toDate: string }}
   */
  _validateDateRange(from, to, years = null, interval = '1D') {
    const todayKolkata = getKolkataDateString(new Date());
    const toDate = to || todayKolkata;
    const lookbackDays = getDefaultLookbackDaysForInterval(interval, years);

    let fromDate = from;
    if (!fromDate) {
      if (!DATE_REGEX.test(toDate)) {
        throw new AppError(
          `Invalid "to" date format: "${toDate}". Expected YYYY-MM-DD.`,
          400,
          'INVALID_DATE_TO'
        );
      }
      const anchor = new Date(toDate);
      if (Number.isNaN(anchor.getTime())) {
        throw new AppError('Unable to parse date values for historical ingestion.', 400, 'INVALID_DATE');
      }
      anchor.setUTCDate(anchor.getUTCDate() - lookbackDays);
      fromDate = anchor.toISOString().split('T')[0];
    }

    if (!DATE_REGEX.test(fromDate)) {
      throw new AppError(
        `Invalid "from" date format: "${fromDate}". Expected YYYY-MM-DD.`,
        400,
        'INVALID_DATE_FROM'
      );
    }
    if (!DATE_REGEX.test(toDate)) {
      throw new AppError(
        `Invalid "to" date format: "${toDate}". Expected YYYY-MM-DD.`,
        400,
        'INVALID_DATE_TO'
      );
    }

    const start = new Date(fromDate);
    const end = new Date(toDate);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new AppError('Unable to parse date values for historical ingestion.', 400, 'INVALID_DATE');
    }

    if (start > end) {
      throw new AppError(
        `"from" date (${fromDate}) cannot be after "to" date (${toDate}).`,
        400,
        'INVALID_DATE_RANGE'
      );
    }

    if (toDate > todayKolkata) {
      throw new AppError(
        `"to" date (${toDate}) cannot be in the future. Current date in Asia/Kolkata is ${todayKolkata}.`,
        400,
        'INVALID_DATE_FUTURE'
      );
    }

    return { fromDate, toDate };
  }

  /**
   * Main entry point for historical candle ingestion.
   *
   * @param {Object} [options]
   * @param {string|Array<string>} [options.symbols] Symbol(s) to ingest
   * @param {string|Array<string>} [options.symbol] Single symbol alias
   * @param {boolean} [options.all=false] Ingest all initial NSE equities
   * @param {string} [options.from] Start date (YYYY-MM-DD)
   * @param {string} [options.to] End date (YYYY-MM-DD)
   * @param {string} [options.interval='1D'] Bar interval
   * @param {number} [options.years=DEFAULT_HISTORICAL_YEARS] Number of historical years (defaults to 3)
   * @param {boolean} [options.incremental=false] When true, only ingests missing days since latest stored candle
   * @param {boolean} [options.dryRun=false] When true, simulates persistence
   * @param {Function} [options.onProgress] Optional progress callback
   * @returns {Promise<Object>} Comprehensive ingestion summary
   */
  async ingest(options = {}) {
    const startTime = Date.now();
    const {
      symbols: rawSymbols,
      symbol: singleSymbol,
      exchange = 'NSE',
      all = false,
      from,
      to,
      years = null,
      interval = '1D',
      incremental = false,
      dryRun = false,
      now = new Date(),
      onProgress,
    } = options;

    const canonicalInterval = resolveCanonicalIntervalOrThrow(interval);

    const normalizedExchange = typeof exchange === 'string' ? exchange.trim().toUpperCase() : '';
    if (!ALLOWED_INGESTION_EXCHANGES.has(normalizedExchange)) {
      throw new AppError(
        `Unsupported exchange "${exchange}". Allowed exchanges: ${Array.from(ALLOWED_INGESTION_EXCHANGES).join(', ')}.`,
        400,
        'INVALID_EXCHANGE'
      );
    }

    const symbols = this._normalizeSymbols(rawSymbols || singleSymbol, all);
    const { fromDate, toDate } = this._validateDateRange(from, to, years, canonicalInterval);
    const lockCtx = this._createLockContext();

    // 1. Acquire distributed lock (fail-closed) scoped to this execution
    const lockAcquired = await this._acquireLock(this.lockTtlSeconds, lockCtx);
    if (!lockAcquired) {
      throw new AppError(
        'Historical market data ingestion is already running. Concurrent jobs are blocked.',
        409,
        'INGESTION_ALREADY_IN_PROGRESS'
      );
    }
    this._startHeartbeat(this.lockTtlSeconds, lockCtx);

    try {
      const perStockResults = [];
      let totalFetched = 0;
      let totalInserted = 0;
      let totalUpdated = 0;
      let totalRejected = 0;
      let totalDuplicates = 0;
      let hasFailures = false;

      // 2. Iterate through each target stock
      for (let sIdx = 0; sIdx < symbols.length; sIdx++) {
        await this._assertLockHeld(lockCtx);
        const symbol = symbols[sIdx];
        const stockStartTime = Date.now();

        // 2a. Resolve stock record from database for the requested exchange
        const stock = await this.prisma.stock.findFirst({
          where: {
            symbol,
            exchange: { code: normalizedExchange },
            isActive: true,
          },
          include: { exchange: true },
        });

        if (!stock) {
          perStockResults.push({
            symbol,
            exchange: normalizedExchange,
            status: 'FAILED',
            error: `Stock not found on ${normalizedExchange} in database: "${symbol}"`,
            code: 'STOCK_NOT_FOUND',
            fetched: 0,
            inserted: 0,
            updated: 0,
            rejected: 0,
            duplicatesWithinBatch: 0,
            expectedTradingDaysCount: 0,
            missingTradingDaysCount: 0,
            missingTradingDays: [],
            unexpectedGaps: [],
            coveragePercentage: 0,
            failedChunksCount: 0,
            failedChunks: [],
          });
          hasFailures = true;
          continue;
        }

        // 2b. Resolve exact Upstox instrument key
        let instrumentKey = stock.instrumentToken;
        if (!instrumentKey) {
          instrumentKey = this.provider.resolveInstrumentKey(stock, normalizedExchange);
        }

        if (!instrumentKey) {
          perStockResults.push({
            symbol,
            exchange: normalizedExchange,
            instrumentKey: null,
            status: 'FAILED',
            error: `Unable to resolve verified Upstox instrument key for stock "${symbol}"`,
            code: 'UNRESOLVED_INSTRUMENT_KEY',
            fetched: 0,
            inserted: 0,
            updated: 0,
            rejected: 0,
            duplicatesWithinBatch: 0,
            expectedTradingDaysCount: 0,
            missingTradingDaysCount: 0,
            missingTradingDays: [],
            unexpectedGaps: [],
            coveragePercentage: 0,
            failedChunksCount: 0,
            failedChunks: [],
          });
          hasFailures = true;
          continue;
        }

        // 2c. Handle incremental mode: detect latest stored candle date
        let stockFromDate = fromDate;
        const stockToDate = toDate;

        if (incremental) {
          const latestCandle = await this.prisma.historicalPrice.findFirst({
            where: {
              stockId: stock.id,
              interval: canonicalInterval,
            },
            orderBy: { timestamp: 'desc' },
            select: { timestamp: true },
          });

          if (latestCandle) {
            const latestDateStr = toKolkataDateString(latestCandle.timestamp);
            const alreadyCurrent = isIntradayInterval(canonicalInterval)
              ? isIntradaySessionComplete({
                  latestTimestamp: latestCandle.timestamp,
                  interval: canonicalInterval,
                  targetDateStr: stockToDate,
                  now,
                })
              : latestDateStr >= stockToDate;

            if (alreadyCurrent) {
              // Already fresh up to target window
              perStockResults.push({
                symbol,
                instrumentKey,
                status: 'SUCCESS',
                alreadyUpToDate: true,
                message: `Already up-to-date through ${latestDateStr}`,
                requestedRange: { from: stockFromDate, to: stockToDate },
                fetched: 0,
                valid: 0,
                rejected: 0,
                inserted: 0,
                updated: 0,
                duplicatesWithinBatch: 0,
                expectedTradingDaysCount: 0,
                missingTradingDaysCount: 0,
                missingTradingDays: [],
                unexpectedGaps: [],
                coveragePercentage: 100.0,
                dataFreshness: latestDateStr,
                failedChunksCount: 0,
                failedChunks: [],
                source: 'UPSTOX_V3',
                durationMs: Date.now() - stockStartTime,
              });
              continue;
            }
            // Start from the latest existing date to refresh close / fetch remainder of session & subsequent days
            stockFromDate = latestDateStr;
          }
        }

        // 2d. Fetch and validate historical candles via Upstox Provider
        let fetchResult = null;
        let stockError = null;

        try {
          fetchResult = await this.provider.getHistoricalCandles(
            instrumentKey,
            canonicalInterval,
            stockFromDate,
            stockToDate,
            {
              continueOnError: true,
              beforeChunk: async () => {
                await this._assertLockHeld(lockCtx);
              },
              onChunk: async () => {
                await this._assertLockHeld(lockCtx);
              },
            }
          );
        } catch (fetchErr) {
          if (fetchErr.code === 'INGESTION_LOCK_LOST') {
            throw fetchErr;
          }
          stockError = fetchErr;
        }

        if (stockError || !fetchResult) {
          const errMsg = stockError?.message || 'Failed to retrieve historical candles from provider';
          perStockResults.push({
            symbol,
            exchange: normalizedExchange,
            instrumentKey,
            status: 'FAILED',
            error: errMsg,
            code: stockError?.code || 'PROVIDER_FETCH_ERROR',
            fetched: 0,
            inserted: 0,
            updated: 0,
            rejected: 0,
            duplicatesWithinBatch: 0,
            expectedTradingDaysCount: 0,
            missingTradingDaysCount: 0,
            missingTradingDays: [],
            unexpectedGaps: [],
            coveragePercentage: 0,
            failedChunksCount: 0,
            failedChunks: [],
          });
          hasFailures = true;

          // Log failed attempt in DataSourceLog
          await this.prisma.dataSourceLog.create({
            data: {
              provider: 'UPSTOX',
              operation: 'SYNC_OHLCV',
              status: 'FAILED',
              recordsProcessed: 0,
              errorMessage: `[${symbol}] ${errMsg}`,
              executionTimeMs: Date.now() - stockStartTime,
            },
          });
          continue;
        }

        const validCandles = fetchResult.data || [];
        const rejectedCandles = fetchResult.rejected || [];
        const failedChunks = fetchResult.failedChunks || [];

        totalFetched += validCandles.length + rejectedCandles.length;
        totalRejected += rejectedCandles.length;

        // 2e. Persist valid candles to PostgreSQL
        let persistResult = { inserted: 0, updated: 0, skipped: 0, errors: [] };
        if (validCandles.length > 0) {
          await this._assertLockHeld(lockCtx);
          persistResult = await this.persistence.persistBatch(
            stock.id,
            canonicalInterval,
            validCandles,
            {
              dryRun,
              beforeBatch: async () => {
                await this._assertLockHeld(lockCtx);
              },
              onProgress: (current, total) => {
                if (onProgress) {
                  onProgress({
                    symbol,
                    stockIndex: sIdx + 1,
                    totalStocks: symbols.length,
                    currentRecords: current,
                    totalRecords: total,
                  });
                }
              },
            }
          );
        }

        totalInserted += persistResult.inserted;
        totalUpdated += persistResult.updated;
        totalDuplicates += persistResult.skipped;

        // 2f. Invalidate affected stock prices cache in Redis
        if (!dryRun && (persistResult.inserted > 0 || persistResult.updated > 0)) {
          await this._assertLockHeld(lockCtx);
          await this.cacheService.invalidateStockPricesCache(stock.id);
        }

        const stockDurationMs = Date.now() - stockStartTime;
        const usefulCandlesCount = persistResult.inserted + persistResult.updated;

        let stockStatus;
        if (usefulCandlesCount > 0 && (failedChunks.length > 0 || persistResult.errors.length > 0)) {
          stockStatus = 'PARTIAL';
          hasFailures = true;
        } else if (usefulCandlesCount === 0 && (failedChunks.length > 0 || persistResult.errors.length > 0)) {
          stockStatus = 'FAILED';
          hasFailures = true;
        } else {
          stockStatus = 'SUCCESS';
        }

        // 2g. Interval-Aware Trading Calendar & Gap Analysis
        const gapAnalysis = analyzeIntervalCandleCoverage({
          interval: canonicalInterval,
          fromDate: stockFromDate,
          toDate: stockToDate,
          candleTimestamps: validCandles.map((c) => c.timestamp),
        });

        const latestCandleDate = validCandles.length > 0
          ? toKolkataDateString(validCandles[validCandles.length - 1].timestamp)
          : null;

        perStockResults.push({
          symbol,
          exchange: normalizedExchange,
          instrumentKey,
          status: stockStatus,
          requestedRange: { from: stockFromDate, to: stockToDate },
          fetched: validCandles.length + rejectedCandles.length,
          valid: validCandles.length,
          rejected: rejectedCandles.length,
          inserted: persistResult.inserted,
          updated: persistResult.updated,
          duplicatesWithinBatch: persistResult.skipped,
          expectedTradingDaysCount: gapAnalysis.expectedTradingDaysCount,
          missingTradingDaysCount: gapAnalysis.missingTradingDaysCount,
          missingTradingDays: gapAnalysis.missingTradingDays.slice(0, 10),
          unexpectedGaps: gapAnalysis.unexpectedGaps,
          coveragePercentage: gapAnalysis.coveragePercentage,
          dataFreshness: latestCandleDate,
          failedChunksCount: failedChunks.length,
          failedChunks,
          source: 'UPSTOX_V3',
          durationMs: stockDurationMs,
        });

        // 2h. Log individual stock execution in DataSourceLog
        await this.prisma.dataSourceLog.create({
          data: {
            provider: 'UPSTOX',
            operation: 'SYNC_OHLCV',
            status: stockStatus,
            recordsProcessed: usefulCandlesCount,
            errorMessage: JSON.stringify({
              symbol,
              range: { from: stockFromDate, to: stockToDate },
              fetched: validCandles.length + rejectedCandles.length,
              inserted: persistResult.inserted,
              updated: persistResult.updated,
              duplicates: persistResult.skipped,
              rejected: rejectedCandles.length,
              expectedDays: gapAnalysis.expectedTradingDaysCount,
              missingDays: gapAnalysis.missingTradingDaysCount,
              coveragePct: gapAnalysis.coveragePercentage,
              failedChunks: failedChunks.map((fc) => ({ chunk: fc.chunk, error: fc.error, code: fc.code })),
              batchErrors: persistResult.errors,
            }),
            executionTimeMs: stockDurationMs,
          },
        });
      }

      const totalDurationMs = Date.now() - startTime;
      const totalUsefulRecords = totalInserted + totalUpdated;
      const anyStockSucceeded = perStockResults.some((r) => r.status === 'SUCCESS');
      const anyStockPartial = perStockResults.some((r) => r.status === 'PARTIAL');

      let overallStatus;
      if (!hasFailures) {
        overallStatus = 'SUCCESS';
      } else if (totalUsefulRecords > 0 || anyStockSucceeded || anyStockPartial) {
        overallStatus = 'PARTIAL';
      } else {
        overallStatus = 'FAILED';
      }

      const totalExpectedDays = perStockResults.reduce((acc, r) => acc + (r.expectedTradingDaysCount || 0), 0);
      const totalMissingDays = perStockResults.reduce((acc, r) => acc + (r.missingTradingDaysCount || 0), 0);
      const overallCoverage = totalExpectedDays > 0
        ? Number((((totalExpectedDays - totalMissingDays) / totalExpectedDays) * 100).toFixed(2))
        : 100.0;

      const summaryPayload = {
        status: overallStatus,
        mode: dryRun ? 'DRY_RUN' : 'LIVE',
        exchange: normalizedExchange,
        interval: canonicalInterval,
        dateRange: { from: fromDate, to: toDate },
        totalStocks: symbols.length,
        stocksProcessed: perStockResults.length,
        totalFetched,
        totalInserted,
        totalUpdated,
        totalRejected,
        totalDuplicates,
        totalExpectedTradingDays: totalExpectedDays,
        totalMissingTradingDays: totalMissingDays,
        overallCoveragePercentage: overallCoverage,
        durationMs: totalDurationMs,
        timestamp: new Date().toISOString(),
        details: perStockResults,
      };

      // 3. Persist latest ingestion summary in SystemConfig
      if (!dryRun) {
        try {
          await this.prisma.systemConfig.upsert({
            where: { key: 'UPSTOX_HISTORICAL_INGESTION_SUMMARY' },
            update: { value: JSON.stringify(summaryPayload) },
            create: { key: 'UPSTOX_HISTORICAL_INGESTION_SUMMARY', value: JSON.stringify(summaryPayload) },
          });
        } catch {
          // Non-critical configuration write error
        }
      }

      return summaryPayload;
    } catch (err) {
      if (err.code === 'INGESTION_LOCK_LOST') {
        try {
          await this.prisma.dataSourceLog.create({
            data: {
              provider: 'UPSTOX',
              operation: 'SYNC_OHLCV',
              status: 'FAILED',
              recordsProcessed: 0,
              errorMessage: `[FATAL_LOCK_LOST] ${err.message}`,
              executionTimeMs: Date.now() - startTime,
            },
          });
        } catch {
          // Ignore secondary logging failure
        }
      }
      throw err;
    } finally {
      // 4. Always stop heartbeat and release distributed lock scoped to this execution
      this._stopHeartbeat(lockCtx);
      if (lockCtx.token) {
        await this._releaseLock(lockCtx.token, lockCtx);
      }
    }
  }

  /**
   * Retrieves the latest historical ingestion summary from SystemConfig.
   *
   * @returns {Promise<Object|null>}
   */
  async getLatestStatus() {
    const configRow = await this.prisma.systemConfig.findUnique({
      where: { key: 'UPSTOX_HISTORICAL_INGESTION_SUMMARY' },
    });

    if (!configRow) return null;

    try {
      return JSON.parse(configRow.value);
    } catch {
      return null;
    }
  }
}

export default new HistoricalIngestionService();
