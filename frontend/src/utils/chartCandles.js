/**
 * Pure candlestick query, chronological sanitization, and Asia/Kolkata formatting helpers.
 * Keeps daily Indian market bars (e.g. 18:30Z -> 00:00 IST next day) aligned strictly to IST
 * without accidental UTC day-shifting on axis labels or legends.
 */

export const IST_TIMEZONE = 'Asia/Kolkata';

export const SUPPORTED_CHART_INTERVALS = Object.freeze([
  '1D',
  '1W',
  '1M',
  '1h',
  '30m',
  '15m',
  '5m',
  '1m',
]);

const CASE_INSENSITIVE_CHART_INTERVAL_ALIASES = Object.freeze({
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
 * Normalizes a UI or URL timeframe interval into its canonical backend API token while
 * keeping `"1m"` (1 minute) and `"1M"` (1 month) strictly distinct.
 *
 * @param {string|null|undefined} rawInterval
 * @param {string} [fallback='1D']
 * @returns {string}
 */
export function normalizeChartInterval(rawInterval, fallback = '1D') {
  if (typeof rawInterval !== 'string') return fallback;
  const trimmed = rawInterval.trim();
  if (!trimmed) return fallback;
  if (trimmed === '1m') return '1m';
  if (trimmed === '1M') return '1M';
  return CASE_INSENSITIVE_CHART_INTERVAL_ALIASES[trimmed.toLowerCase()] || fallback;
}

const INTRADAY_INTERVAL_CHECK = (interval) => {
  const canonical = normalizeChartInterval(interval, '');
  return Boolean(canonical && !['1D', '1W', '1M'].includes(canonical));
};

export const isIntradayChartInterval = INTRADAY_INTERVAL_CHECK;

/**
 * Constructs canonical query parameters for chart OHLCV candle retrieval.
 * Always sets `latest: 'true'` by default so charts receive the newest window
 * rather than truncating at the oldest records when total rows exceed `limit`.
 *
 * @param {string} interval
 * @param {{ exchange?: string, limit?: number, latest?: boolean }} [options]
 * @returns {Object}
 */
export function buildStockPriceQueryParams(
  interval,
  { exchange, limit = 1000, latest = true } = {}
) {
  const params = {
    interval: normalizeChartInterval(interval, '1D'),
    limit,
    latest: latest ? 'true' : 'false',
  };

  if (exchange) {
    params.exchange = exchange;
  }

  return params;
}

/**
 * Sorts raw API candles chronologically ascending, deduplicates identical timestamps,
 * and constructs Lightweight Charts candlestick, volume, and latest-candle metadata.
 *
 * @param {Array<Object>} candles
 * @returns {{ sanitizedCandles: Array<Object>, sanitizedVolume: Array<Object>, latestCandle: Object|null }}
 */
export function processCandleSeriesData(candles = []) {
  if (!Array.isArray(candles) || candles.length === 0) {
    return { sanitizedCandles: [], sanitizedVolume: [], latestCandle: null };
  }

  const formattedC = [];
  const formattedV = [];
  let prevTime = null;

  const sorted = [...candles].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  for (const c of sorted) {
    const timeInSec = Math.floor(new Date(c.timestamp).getTime() / 1000);
    if (Number.isNaN(timeInSec)) continue;

    // Skip duplicate or out-of-order timestamps for lightweight-charts monotonic assertion safety
    if (prevTime !== null && timeInSec <= prevTime) {
      continue;
    }
    prevTime = timeInSec;

    const open = parseFloat(c.open);
    const high = parseFloat(c.high);
    const low = parseFloat(c.low);
    const close = parseFloat(c.close);
    const volume = parseFloat(c.volume || 0);

    if (Number.isNaN(open) || Number.isNaN(high) || Number.isNaN(low) || Number.isNaN(close)) continue;

    formattedC.push({
      time: timeInSec,
      open,
      high,
      low,
      close,
    });

    formattedV.push({
      time: timeInSec,
      value: volume,
      color: close >= open ? 'rgba(16, 185, 129, 0.45)' : 'rgba(239, 68, 68, 0.45)',
    });
  }

  const latest = formattedC.length > 0 ? formattedC[formattedC.length - 1] : null;
  const latestVol = formattedV.length > 0 ? formattedV[formattedV.length - 1] : null;

  return {
    sanitizedCandles: formattedC,
    sanitizedVolume: formattedV,
    latestCandle: latest
      ? {
          ...latest,
          volume: latestVol?.value || 0,
          change: latest.close - latest.open,
          changePercent: ((latest.close - latest.open) / (latest.open || 1)) * 100,
        }
      : null,
  };
}

function resolveDateFromChartTime(time) {
  if (time === null || time === undefined) return null;
  if (typeof time === 'number') {
    return new Date(time * 1000);
  }
  if (typeof time === 'object' && time.year && time.month && time.day) {
    return new Date(Date.UTC(time.year, time.month - 1, time.day, 0, 0, 0));
  }
  const d = new Date(time);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Formats a Unix seconds chart timestamp into an explicit Asia/Kolkata label
 * for legends and crosshair tooltips without UTC day shift.
 *
 * @param {number|string|Object} time
 * @param {string} [interval='1D']
 * @returns {string}
 */
export function formatCandleTimeIst(time, interval = '1D') {
  const d = resolveDateFromChartTime(time);
  if (!d) return '—';

  if (INTRADAY_INTERVAL_CHECK(interval)) {
    return (
      d.toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: IST_TIMEZONE,
      }) + ' IST'
    );
  }

  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: IST_TIMEZONE,
  });
}

/**
 * Formats Lightweight Charts x-axis tick marks explicitly in Asia/Kolkata timezone
 * so midnight IST candles (18:30 UTC previous day) render on the correct IST date.
 *
 * TickMarkType enum values from lightweight-charts:
 *   0 = Year, 1 = Month, 2 = DayOfMonth, 3 = Time, 4 = TimeWithSeconds
 *
 * @param {number|Object} time
 * @param {number} tickMarkType
 * @param {string} [_locale]
 * @param {string} [interval='1D']
 * @returns {string}
 */
export function formatChartTickMarkIst(time, tickMarkType, _locale, interval = '1D') {
  const d = resolveDateFromChartTime(time);
  if (!d) return '';

  if (tickMarkType === 0) {
    return new Intl.DateTimeFormat('en-IN', {
      year: 'numeric',
      timeZone: IST_TIMEZONE,
    }).format(d);
  }

  if (tickMarkType === 1) {
    return new Intl.DateTimeFormat('en-IN', {
      month: 'short',
      year: '2-digit',
      timeZone: IST_TIMEZONE,
    }).format(d);
  }

  if (INTRADAY_INTERVAL_CHECK(interval) && (tickMarkType === 3 || tickMarkType === 4)) {
    return new Intl.DateTimeFormat('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: IST_TIMEZONE,
    }).format(d);
  }

  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    timeZone: IST_TIMEZONE,
  }).format(d);
}
