import { INTRADAY_INTERVAL_MINUTES } from './intervals.js';

/**
 * StockSense AI — Indian Equity Trading Calendar & Market Holidays
 *
 * Provides official NSE / BSE exchange holiday schedules (2021–2026),
 * weekend detection in Asia/Kolkata timezone (UTC+05:30), expected
 * trading-day calculation, and historical data gap analysis.
 */

export const INDIAN_EXCHANGE_HOLIDAYS = {
  // 2021 Holidays
  '2021-01-26': 'Republic Day',
  '2021-03-11': 'Mahashivratri',
  '2021-03-29': 'Holi',
  '2021-04-02': 'Good Friday',
  '2021-04-14': 'Dr. Ambedkar Jayanti',
  '2021-04-21': 'Ram Navami',
  '2021-04-25': 'Mahavir Jayanti',
  '2021-05-13': 'Id-Ul-Fitr',
  '2021-07-21': 'Bakri Id',
  '2021-08-19': 'Muharram',
  '2021-09-10': 'Ganesh Chaturthi',
  '2021-10-02': 'Mahatma Gandhi Jayanti',
  '2021-10-15': 'Dussehra',
  '2021-11-04': 'Diwali Laxmi Pujan',
  '2021-11-05': 'Diwali Balipratipada',
  '2021-11-19': 'Gurunanak Jayanti',

  // 2022 Holidays
  '2022-01-26': 'Republic Day',
  '2022-03-01': 'Mahashivratri',
  '2022-03-18': 'Holi',
  '2022-04-14': 'Dr. Ambedkar Jayanti / Mahavir Jayanti',
  '2022-04-15': 'Good Friday',
  '2022-05-03': 'Id-Ul-Fitr',
  '2022-08-09': 'Muharram',
  '2022-08-15': 'Independence Day',
  '2022-08-31': 'Ganesh Chaturthi',
  '2022-10-02': 'Mahatma Gandhi Jayanti',
  '2022-10-05': 'Dussehra',
  '2022-10-24': 'Diwali Laxmi Pujan',
  '2022-10-26': 'Diwali Balipratipada',
  '2022-11-08': 'Gurunanak Jayanti',

  // 2023 Holidays
  '2023-01-26': 'Republic Day',
  '2023-03-07': 'Holi',
  '2023-03-30': 'Ram Navami',
  '2023-04-04': 'Mahavir Jayanti',
  '2023-04-07': 'Good Friday',
  '2023-04-14': 'Dr. Ambedkar Jayanti',
  '2023-04-21': 'Id-Ul-Fitr',
  '2023-05-01': 'Maharashtra Day',
  '2023-06-29': 'Bakri Id',
  '2023-08-15': 'Independence Day',
  '2023-09-19': 'Ganesh Chaturthi',
  '2023-10-02': 'Mahatma Gandhi Jayanti',
  '2023-10-24': 'Dussehra',
  '2023-11-14': 'Diwali Balipratipada',
  '2023-11-27': 'Gurunanak Jayanti',
  '2023-12-25': 'Christmas',

  // 2024 Holidays
  '2024-01-22': 'Special Holiday (Ayodhya Pran Pratishtha)',
  '2024-01-26': 'Republic Day',
  '2024-03-08': 'Mahashivratri',
  '2024-03-25': 'Holi',
  '2024-03-29': 'Good Friday',
  '2024-04-11': 'Id-Ul-Fitr',
  '2024-04-17': 'Ram Navami',
  '2024-05-01': 'Maharashtra Day',
  '2024-05-20': 'General Elections (Mumbai Lok Sabha)',
  '2024-06-17': 'Bakri Id',
  '2024-07-17': 'Muharram',
  '2024-08-15': 'Independence Day',
  '2024-10-02': 'Mahatma Gandhi Jayanti',
  '2024-11-01': 'Diwali Laxmi Pujan',
  '2024-11-15': 'Gurunanak Jayanti',
  '2024-11-20': 'Maharashtra Assembly Elections',
  '2024-12-25': 'Christmas',

  // 2025 Holidays
  '2025-01-26': 'Republic Day',
  '2025-02-26': 'Mahashivratri',
  '2025-03-14': 'Holi',
  '2025-03-31': 'Id-Ul-Fitr',
  '2025-04-10': 'Mahavir Jayanti',
  '2025-04-14': 'Dr. Ambedkar Jayanti',
  '2025-04-18': 'Good Friday',
  '2025-05-01': 'Maharashtra Day',
  '2025-06-07': 'Bakri Id',
  '2025-08-15': 'Independence Day',
  '2025-08-27': 'Ganesh Chaturthi',
  '2025-10-02': 'Mahatma Gandhi Jayanti',
  '2025-10-21': 'Diwali Laxmi Pujan',
  '2025-10-22': 'Diwali Balipratipada',
  '2025-11-05': 'Gurunanak Jayanti',
  '2025-12-25': 'Christmas',

  // 2026 Holidays
  '2026-01-15': 'Municipal Corporation Election (Maharashtra)',
  '2026-01-26': 'Republic Day',
  '2026-03-03': 'Holi',
  '2026-03-26': 'Shri Ram Navami',
  '2026-03-31': 'Shri Mahavir Jayanti',
  '2026-04-03': 'Good Friday',
  '2026-04-14': 'Dr. Ambedkar Jayanti',
  '2026-05-01': 'Maharashtra Day',
  '2026-05-28': 'Bakri Id (Id-Ul-Adha)',
  '2026-06-26': 'Muharram',
  '2026-08-15': 'Independence Day',
  '2026-09-14': 'Ganesh Chaturthi',
  '2026-10-02': 'Mahatma Gandhi Jayanti',
  '2026-10-20': 'Dussehra',
  '2026-11-08': 'Diwali Laxmi Pujan',
  '2026-11-10': 'Diwali Balipratipada',
  '2026-11-24': 'Gurunanak Jayanti',
  '2026-12-25': 'Christmas',
};

/**
 * Converts a Date or YYYY-MM-DD string to a canonical YYYY-MM-DD in Asia/Kolkata timezone.
 *
 * @param {Date|string} dateOrStr
 * @returns {string} YYYY-MM-DD
 */
export function toKolkataDateString(dateOrStr) {
  if (typeof dateOrStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrStr)) {
    return dateOrStr;
  }
  const d = dateOrStr instanceof Date ? dateOrStr : new Date(dateOrStr);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/**
 * Checks whether a given calendar date falls on a weekend (Saturday or Sunday)
 * in the Asia/Kolkata timezone.
 *
 * @param {Date|string} dateOrStr
 * @returns {boolean}
 */
export function isWeekend(dateOrStr) {
  let dateObj;
  if (typeof dateOrStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrStr)) {
    const [y, m, d] = dateOrStr.split('-').map(Number);
    // 12:00 UTC corresponds to 17:30 IST on the same calendar day
    dateObj = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  } else {
    dateObj = dateOrStr instanceof Date ? dateOrStr : new Date(dateOrStr);
  }

  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
  }).format(dateObj);

  return weekday === 'Sat' || weekday === 'Sun';
}

/**
 * Checks whether a given date is an official Indian exchange holiday.
 *
 * @param {Date|string} dateOrStr
 * @returns {string|null} Holiday description if holiday, null otherwise
 */
export function getExchangeHoliday(dateOrStr) {
  const dateKey = toKolkataDateString(dateOrStr);
  return INDIAN_EXCHANGE_HOLIDAYS[dateKey] || null;
}

/**
 * Determines whether a date is an official expected trading day on Indian exchanges.
 * A day is a trading day if and only if it is NOT a weekend and NOT an exchange holiday.
 *
 * @param {Date|string} dateOrStr
 * @returns {boolean}
 */
export function isTradingDay(dateOrStr) {
  if (isWeekend(dateOrStr)) {
    return false;
  }
  return !getExchangeHoliday(dateOrStr);
}

/**
 * Computes all expected trading days between fromDate and toDate (inclusive)
 * in chronological order.
 *
 * @param {string} fromDateStr - YYYY-MM-DD
 * @param {string} toDateStr - YYYY-MM-DD
 * @returns {Array<string>} Array of YYYY-MM-DD trading day strings
 */
export function getExpectedTradingDays(fromDateStr, toDateStr) {
  if (!fromDateStr || !toDateStr) return [];

  const [fromY, fromM, fromD] = fromDateStr.split('-').map(Number);
  const [toY, toM, toD] = toDateStr.split('-').map(Number);

  let cur = new Date(Date.UTC(fromY, fromM - 1, fromD, 12, 0, 0));
  const end = new Date(Date.UTC(toY, toM - 1, toD, 12, 0, 0));

  const tradingDays = [];

  while (cur <= end) {
    const dateStr = cur.toISOString().split('T')[0];
    if (isTradingDay(dateStr)) {
      tradingDays.push(dateStr);
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }

  return tradingDays;
}

/**
 * Analyzes market candle coverage against expected Indian trading days.
 *
 * Identifies:
 * - Expected trading days count.
 * - Present candle days count.
 * - Missing trading days (expected trading day with no candle).
 * - Multi-day unexpected gaps (>= 2 consecutive missing trading days).
 * - Coverage percentage.
 *
 * @param {Array<string>} expectedTradingDays - Array of YYYY-MM-DD expected trading days
 * @param {Array<Date|string>} candleTimestamps - Array of actual candle timestamps
 * @returns {{
 *   expectedTradingDaysCount: number,
 *   actualCandlesCount: number,
 *   uniqueTradingDaysCount: number,
 *   missingTradingDaysCount: number,
 *   missingTradingDays: Array<string>,
 *   unexpectedGaps: Array<{ from: string, to: string, daysCount: number }>,
 *   coveragePercentage: number
 * }}
 */
export function analyzeCandleGaps(expectedTradingDays, candleTimestamps) {
  const actualDaySet = new Set();

  for (const ts of candleTimestamps) {
    if (!ts) continue;
    actualDaySet.add(toKolkataDateString(ts));
  }

  const missingTradingDays = [];
  const unexpectedGaps = [];
  let currentGap = [];

  for (const day of expectedTradingDays) {
    if (!actualDaySet.has(day)) {
      missingTradingDays.push(day);
      currentGap.push(day);
    } else {
      if (currentGap.length >= 2) {
        unexpectedGaps.push({
          from: currentGap[0],
          to: currentGap[currentGap.length - 1],
          daysCount: currentGap.length,
        });
      }
      currentGap = [];
    }
  }

  if (currentGap.length >= 2) {
    unexpectedGaps.push({
      from: currentGap[0],
      to: currentGap[currentGap.length - 1],
      daysCount: currentGap.length,
    });
  }

  const expectedCount = expectedTradingDays.length;
  const uniqueActualCount = expectedTradingDays.filter((d) => actualDaySet.has(d)).length;
  const coveragePercentage = expectedCount > 0
    ? Number(((uniqueActualCount / expectedCount) * 100).toFixed(2))
    : 100.0;

  return {
    expectedTradingDaysCount: expectedCount,
    actualCandlesCount: candleTimestamps.length,
    uniqueTradingDaysCount: uniqueActualCount,
    missingTradingDaysCount: missingTradingDays.length,
    missingTradingDays,
    unexpectedGaps,
    coveragePercentage,
  };
}

/**
 * Returns ISO-8601 week key (`YYYY-Www`, Monday start) for a YYYY-MM-DD calendar date.
 */
export function getIsoWeekKey(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1, 12, 0, 0));
  const weekNo = Math.ceil(((utc - yearStart) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Interval-aware coverage & gap analysis supporting daily (`1D`), weekly (`1W`),
 * monthly (`1M`), and intraday (`1m`, `5m`, `15m`, `30m`, `1h`) candles.
 * Preserves the output shape expected by HistoricalIngestionService.
 *
 * @param {{ interval?: string, fromDate: string, toDate: string, candleTimestamps?: Array<Date|string> }} params
 */
export function analyzeIntervalCandleCoverage({
  interval = '1D',
  fromDate,
  toDate,
  candleTimestamps = [],
}) {
  const expectedTradingDays = getExpectedTradingDays(fromDate, toDate);

  if (interval === '1D' || !['1W', '1M', '1m', '5m', '15m', '30m', '1h'].includes(interval)) {
    return {
      periodUnit: 'DAY',
      ...analyzeCandleGaps(expectedTradingDays, candleTimestamps),
    };
  }

  if (interval === '1m' || interval === '5m' || interval === '15m' || interval === '30m' || interval === '1h') {
    return {
      periodUnit: 'SESSION',
      ...analyzeCandleGaps(expectedTradingDays, candleTimestamps),
    };
  }

  const toPeriodKey = interval === '1W'
    ? (dayStr) => getIsoWeekKey(dayStr)
    : (dayStr) => dayStr.slice(0, 7);

  const expectedPeriods = [];
  const seenExpected = new Set();
  for (const dayStr of expectedTradingDays) {
    const key = toPeriodKey(dayStr);
    if (!seenExpected.has(key)) {
      seenExpected.add(key);
      expectedPeriods.push(key);
    }
  }

  const actualPeriodSet = new Set();
  for (const ts of candleTimestamps) {
    if (!ts) continue;
    actualPeriodSet.add(toPeriodKey(toKolkataDateString(ts)));
  }

  const missingPeriods = [];
  const unexpectedGaps = [];
  let currentGap = [];

  for (const periodKey of expectedPeriods) {
    if (!actualPeriodSet.has(periodKey)) {
      missingPeriods.push(periodKey);
      currentGap.push(periodKey);
    } else {
      if (currentGap.length >= 2) {
        unexpectedGaps.push({
          from: currentGap[0],
          to: currentGap[currentGap.length - 1],
          daysCount: currentGap.length,
        });
      }
      currentGap = [];
    }
  }

  if (currentGap.length >= 2) {
    unexpectedGaps.push({
      from: currentGap[0],
      to: currentGap[currentGap.length - 1],
      daysCount: currentGap.length,
    });
  }

  const expectedCount = expectedPeriods.length;
  const uniqueActualCount = expectedPeriods.filter((p) => actualPeriodSet.has(p)).length;
  const coveragePercentage = expectedCount > 0
    ? Number(((uniqueActualCount / expectedCount) * 100).toFixed(2))
    : 100.0;

  return {
    periodUnit: interval === '1W' ? 'WEEK' : 'MONTH',
    expectedTradingDaysCount: expectedCount,
    actualCandlesCount: candleTimestamps.length,
    uniqueTradingDaysCount: uniqueActualCount,
    missingTradingDaysCount: missingPeriods.length,
    missingTradingDays: missingPeriods,
    unexpectedGaps,
    coveragePercentage,
  };
}

const INTERVAL_DURATION_MS = {
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
};

/**
 * Returns { hour, minute, minutesOfDay } in Asia/Kolkata (UTC+05:30).
 */
export function getKolkataTimeParts(dateOrStr = new Date()) {
  const d = dateOrStr instanceof Date ? dateOrStr : new Date(dateOrStr);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return { hour, minute, minutesOfDay: hour * 60 + minute };
}

/**
 * Determines whether a market candle is FINALIZED or IN_PROGRESS.
 * Never classifies a candle as complete based solely on `timestamp <= now`.
 *
 * @param {{ timestamp: Date|string, interval?: string, isFinalized?: boolean, now?: Date }} params
 * @returns {'FINALIZED'|'IN_PROGRESS'|'UNKNOWN'}
 */
export function classifyCandleCompleteness({ timestamp, interval = '1D', isFinalized, now = new Date() }) {
  if (isFinalized === true) return 'FINALIZED';
  if (isFinalized === false) return 'IN_PROGRESS';
  if (!timestamp) return 'UNKNOWN';

  const barStart = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(barStart.getTime())) return 'UNKNOWN';

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const barDayIst = toKolkataDateString(barStart);
  const todayIst = toKolkataDateString(new Date(nowMs));

  if (INTERVAL_DURATION_MS[interval]) {
    const barEndMs = barStart.getTime() + INTERVAL_DURATION_MS[interval];
    return nowMs >= barEndMs ? 'FINALIZED' : 'IN_PROGRESS';
  }

  if (interval === '1D') {
    if (barDayIst < todayIst) return 'FINALIZED';
    if (barDayIst > todayIst) return 'IN_PROGRESS';
    const { minutesOfDay } = getKolkataTimeParts(new Date(nowMs));
    return !isTradingDay(todayIst) || minutesOfDay >= 15 * 60 + 30 ? 'FINALIZED' : 'IN_PROGRESS';
  }

  if (interval === '1W' || interval === '1M') {
    const startParts = barDayIst.split('-').map(Number);
    const todayParts = todayIst.split('-').map(Number);
    if (interval === '1M') {
      if (startParts[0] < todayParts[0] || (startParts[0] === todayParts[0] && startParts[1] < todayParts[1])) {
        return 'FINALIZED';
      }
      return 'IN_PROGRESS';
    }
    const diffDays = (Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2]) - Date.UTC(startParts[0], startParts[1] - 1, startParts[2])) / 86400000;
    return diffDays >= 7 ? 'FINALIZED' : 'IN_PROGRESS';
  }

  return 'UNKNOWN';
}

/**
 * Resolves the latest completed expected Indian equity trading day (YYYY-MM-DD in Asia/Kolkata),
 * accounting for weekends, official exchange holidays, pre-close market hours, and optional
 * quarantine ceilings (MARKET_DATA_SERVE_MAX_DATE).
 *
 * @param {Date|string} [referenceNow=new Date()]
 * @param {{ cutoffMinutes?: number, maxDate?: Date|string|null }} [options]
 * @returns {string} YYYY-MM-DD in Asia/Kolkata
 */
export function getLatestExpectedCompletedTradingDay(
  referenceNow = new Date(),
  { cutoffMinutes = 16 * 60, maxDate = null } = {}
) {
  const nowDate = referenceNow instanceof Date ? referenceNow : new Date(referenceNow);
  const nowTodayIst = toKolkataDateString(nowDate);

  let effectiveDate = nowDate;
  if (maxDate) {
    const parsedMax = maxDate instanceof Date ? maxDate : new Date(maxDate);
    if (!Number.isNaN(parsedMax.getTime()) && parsedMax.getTime() < nowDate.getTime()) {
      effectiveDate = parsedMax;
    }
  }

  let candidateIst = toKolkataDateString(effectiveDate);
  const effectiveTodayIst = candidateIst;

  // On an active un-capped trading day before the post-market EOD cutoff (default 16:00 IST),
  // today's daily EOD candle is not expected to be finalized yet; check starting from yesterday.
  const isUncappedToday = effectiveTodayIst === nowTodayIst;
  if (isUncappedToday && isTradingDay(candidateIst)) {
    const { minutesOfDay } = getKolkataTimeParts(nowDate);
    if (minutesOfDay < cutoffMinutes) {
      const [y, m, d] = candidateIst.split('-').map(Number);
      const prev = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
      prev.setUTCDate(prev.getUTCDate() - 1);
      candidateIst = prev.toISOString().split('T')[0];
    }
  }

  for (let i = 0; i < 14; i++) {
    if (isTradingDay(candidateIst)) {
      return candidateIst;
    }
    const [y, m, d] = candidateIst.split('-').map(Number);
    const prev = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    prev.setUTCDate(prev.getUTCDate() - 1);
    candidateIst = prev.toISOString().split('T')[0];
  }

  return candidateIst;
}

const NSE_SESSION_CLOSE_MINUTES_IST = 15 * 60 + 30; // 15:30 IST (930 minutes)

/**
 * Evaluates whether persisted intraday bars through `latestTimestamp` completely cover
 * `targetDateStr` (defaulting to `now` in Asia/Kolkata), preventing same-day intraday
 * incremental syncs from prematurely skipping afternoon candles after a morning run.
 *
 * @param {{ latestTimestamp: Date|string|null, interval: string, targetDateStr?: string, now?: Date }} params
 * @returns {boolean}
 */
export function isIntradaySessionComplete({
  latestTimestamp,
  interval,
  targetDateStr = null,
  now = new Date(),
}) {
  if (!latestTimestamp) return false;
  const intervalMinutes = INTRADAY_INTERVAL_MINUTES[interval];
  if (!intervalMinutes) return false;

  const latestDateStr = toKolkataDateString(latestTimestamp);
  const todayIst = toKolkataDateString(now);
  const effectiveTarget = targetDateStr || todayIst;

  if (latestDateStr < effectiveTarget) return false;
  if (latestDateStr > effectiveTarget) return true;

  if (!isTradingDay(effectiveTarget)) {
    return true;
  }

  const latestBarEndMinutes = getKolkataTimeParts(latestTimestamp).minutesOfDay + intervalMinutes;
  if (latestBarEndMinutes >= NSE_SESSION_CLOSE_MINUTES_IST) {
    return true;
  }

  // Historical session stopped before 15:30 IST -> incomplete
  if (effectiveTarget < todayIst) {
    return false;
  }

  // Current trading day: wait until the next intraday bar completes before re-fetching
  const nowMinutes = getKolkataTimeParts(now).minutesOfDay;
  return nowMinutes < latestBarEndMinutes + intervalMinutes;
}
