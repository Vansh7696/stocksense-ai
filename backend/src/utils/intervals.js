import { AppError } from '../middleware/errorHandler.js';

export const CANONICAL_INTERVALS = Object.freeze([
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '1D',
  '1W',
  '1M',
]);

export const ALLOWED_PRICE_INTERVALS = new Set(CANONICAL_INTERVALS);

export const INTRADAY_INTERVALS = new Set(['1m', '5m', '15m', '30m', '1h']);

export const INTRADAY_INTERVAL_MINUTES = Object.freeze({
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
});

/**
 * Interval-aware default historical backfill spans (in calendar days) used when
 * callers omit `from` / explicit `years`. Sized to saturate the 1,000-candle chart
 * window and 500-candle technical indicator window without excessive Upstox chunking.
 */
export const INTERVAL_DEFAULT_LOOKBACK_DAYS = Object.freeze({
  '1M': 1825, // ~5 years (~60 monthly candles, 1 Upstox V3 chunk)
  '1W': 1095, // ~3 years (~156 weekly candles, 2 Upstox V3 chunks)
  '1D': 1095, // ~3 years (~750 daily candles, 3 Upstox V3 chunks)
  '1h': 270, // ~9 months (~1,300+ hourly candles, 3 Upstox V3 chunks)
  '30m': 180, // ~6 months (~1,600+ 30m candles, 2 Upstox V3 chunks)
  '15m': 60, // ~2 months (~1,000+ 15m candles, 2 Upstox V3 chunks)
  '5m': 30, // ~1 month (~1,500+ 5m candles, 1 Upstox V3 chunk)
  '1m': 14, // ~2 weeks (~3,750+ 1m candles, 1 Upstox V3 chunk)
});

const CASE_INSENSITIVE_INTERVAL_ALIASES = Object.freeze({
  '1min': '1m',
  minute: '1m',
  '1minute': '1m',
  '5m': '5m',
  '5min': '5m',
  '15m': '15m',
  '15min': '15m',
  '30m': '30m',
  '30min': '30m',
  '1h': '1h',
  '60m': '1h',
  '1hr': '1h',
  hour: '1h',
  '1hour': '1h',
  '1d': '1D',
  day: '1D',
  daily: '1D',
  '1w': '1W',
  week: '1W',
  weekly: '1W',
  '1mo': '1M',
  month: '1M',
  monthly: '1M',
});

/**
 * Normalizes a candle interval string into its canonical platform symbol while strictly
 * preserving the semantic distinction between `"1m"` (1 minute) and `"1M"` (1 month).
 * Returns `null` when the input cannot be mapped to a supported interval.
 *
 * @param {string|null|undefined} rawInterval
 * @returns {string|null}
 */
export function normalizeCanonicalInterval(rawInterval) {
  if (typeof rawInterval !== 'string') {
    return null;
  }

  const trimmed = rawInterval.trim();
  if (!trimmed) {
    return null;
  }

  // Exact case-sensitive guard first so "1m" (1 minute) and "1M" (1 month) never collide
  if (trimmed === '1m') return '1m';
  if (trimmed === '1M') return '1M';

  return CASE_INSENSITIVE_INTERVAL_ALIASES[trimmed.toLowerCase()] || null;
}

/**
 * Normalizes an interval string (defaulting omitted/blank input to `'1D'`) or throws a
 * standardized HTTP 400 `INVALID_INTERVAL` AppError.
 *
 * @param {string|null|undefined} [rawInterval='1D']
 * @returns {string}
 */
export function resolveCanonicalIntervalOrThrow(rawInterval = '1D') {
  if (rawInterval === undefined || rawInterval === null) {
    return '1D';
  }
  if (typeof rawInterval === 'string' && rawInterval.trim() === '') {
    return '1D';
  }

  const canonical = normalizeCanonicalInterval(rawInterval);
  if (!canonical) {
    throw new AppError(
      `Invalid interval "${rawInterval}". Allowed intervals: ${CANONICAL_INTERVALS.join(', ')}`,
      400,
      'INVALID_INTERVAL'
    );
  }
  return canonical;
}

/**
 * Returns true if the canonical (or alias) interval represents an intraday bar (< 1D).
 *
 * @param {string} interval
 * @returns {boolean}
 */
export function isIntradayInterval(interval) {
  const canonical = normalizeCanonicalInterval(interval);
  return Boolean(canonical && INTRADAY_INTERVALS.has(canonical));
}

/**
 * Resolves the default historical lookback window in calendar days for an interval
 * when `from` and explicit `years` are omitted.
 *
 * @param {string} [interval='1D']
 * @param {number|null|undefined} [explicitYears]
 * @returns {number}
 */
export function getDefaultLookbackDaysForInterval(interval = '1D', explicitYears = null) {
  if (typeof explicitYears === 'number' && Number.isFinite(explicitYears) && explicitYears > 0) {
    return Math.round(explicitYears * 365);
  }

  const canonical = resolveCanonicalIntervalOrThrow(interval);
  return INTERVAL_DEFAULT_LOOKBACK_DAYS[canonical] ?? 1095;
}

/**
 * Parses a single interval, comma-separated interval string, array of intervals, or
 * `allTimeframes` flag into an ordered deduplicated array of canonical intervals.
 *
 * @param {string|string[]|null|undefined} rawInput
 * @param {{ allTimeframes?: boolean }} [options]
 * @returns {string[]}
 */
export function parseCanonicalIntervalList(rawInput, { allTimeframes = false } = {}) {
  if (allTimeframes) {
    return [...CANONICAL_INTERVALS];
  }

  if (rawInput === undefined || rawInput === null || (typeof rawInput === 'string' && rawInput.trim() === '')) {
    return ['1D'];
  }

  const items = Array.isArray(rawInput)
    ? rawInput
    : String(rawInput).split(',');

  const cleaned = [];
  const seen = new Set();

  for (const item of items) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed) continue;
    const canonical = resolveCanonicalIntervalOrThrow(trimmed);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      cleaned.push(canonical);
    }
  }

  return cleaned.length > 0 ? cleaned : ['1D'];
}
