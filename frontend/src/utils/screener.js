/**
 * Authentic Market Screener Filtering & Ranking Utilities
 *
 * Operates strictly on verified catalog and persisted EOD OHLCV fields
 * (`latestCandle`) attached by GET /api/stocks. Never fabricates prices,
 * confidence scores, patterns, or sentiment metrics.
 */

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Classifies an instrument's authentic price action state from `latestCandle`.
 * @param {Object} stock
 * @returns {'ADVANCING'|'DECLINING'|'UNCHANGED'|'NO_DATA'}
 */
export function derivePriceStance(stock) {
  const close = toFiniteNumber(stock?.latestCandle?.close);
  if (close === null) return 'NO_DATA';
  const changePct = toFiniteNumber(stock?.latestCandle?.changePct);
  if (changePct === null) return 'UNCHANGED';
  if (changePct > 0) return 'ADVANCING';
  if (changePct < 0) return 'DECLINING';
  return 'UNCHANGED';
}

/**
 * Filters and sorts catalog stocks using real EOD candle telemetry and metadata.
 *
 * @param {Array<Object>} stocks
 * @param {Object} [filters]
 * @returns {Array<Object>}
 */
export function filterAndSortScreenerStocks(stocks = [], filters = {}) {
  if (!Array.isArray(stocks)) return [];

  const {
    search = '',
    exchange = 'ALL',
    instrumentType = 'ALL',
    moveFilter = 'ALL',
    dataStatus = 'ALL',
    minPrice = '',
    maxPrice = '',
    sortBy = 'changePct_desc',
  } = filters;

  const query = String(search || '').trim().toLowerCase();
  const minP = toFiniteNumber(minPrice);
  const maxP = toFiniteNumber(maxPrice);

  const filtered = stocks.filter((item) => {
    if (!item) return false;

    if (query) {
      const sym = String(item.symbol || '').toLowerCase();
      const name = String(item.companyName || '').toLowerCase();
      if (!sym.includes(query) && !name.includes(query)) return false;
    }

    if (exchange && exchange !== 'ALL') {
      const exCode = String(item.exchange?.code || '').toUpperCase();
      if (exCode !== exchange.toUpperCase()) return false;
    }

    if (instrumentType && instrumentType !== 'ALL') {
      const instType = String(item.instrumentType || '').toUpperCase();
      if (instType !== instrumentType.toUpperCase()) return false;
    }

    const close = toFiniteNumber(item.latestCandle?.close);
    const changePct = toFiniteNumber(item.latestCandle?.changePct);
    const hasEod = close !== null;

    if (dataStatus === 'WITH_EOD' && !hasEod) return false;
    if (dataStatus === 'MISSING_EOD' && hasEod) return false;

    if (moveFilter && moveFilter !== 'ALL') {
      if (moveFilter === 'NO_DATA') {
        if (hasEod) return false;
      } else {
        if (!hasEod || changePct === null) return false;
        if (moveFilter === 'GAINERS' && !(changePct > 0)) return false;
        if (moveFilter === 'LOSERS' && !(changePct < 0)) return false;
        if (moveFilter === 'STRONG_GAINERS' && !(changePct >= 2)) return false;
        if (moveFilter === 'STRONG_DECLINERS' && !(changePct <= -2)) return false;
      }
    }

    if (minP !== null) {
      if (close === null || close < minP) return false;
    }

    if (maxP !== null) {
      if (close === null || close > maxP) return false;
    }

    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const aClose = toFiniteNumber(a.latestCandle?.close);
    const bClose = toFiniteNumber(b.latestCandle?.close);
    const aChg = toFiniteNumber(a.latestCandle?.changePct);
    const bChg = toFiniteNumber(b.latestCandle?.changePct);
    const aVol = toFiniteNumber(a.latestCandle?.volume);
    const bVol = toFiniteNumber(b.latestCandle?.volume);

    const compareDescNullable = (va, vb) => {
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      return vb - va;
    };

    const compareAscNullable = (va, vb) => {
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      return va - vb;
    };

    switch (sortBy) {
      case 'changePct_desc': {
        const diff = compareDescNullable(aChg, bChg);
        if (diff !== 0) return diff;
        break;
      }
      case 'changePct_asc': {
        const diff = compareAscNullable(aChg, bChg);
        if (diff !== 0) return diff;
        break;
      }
      case 'close_desc': {
        const diff = compareDescNullable(aClose, bClose);
        if (diff !== 0) return diff;
        break;
      }
      case 'volume_desc': {
        const diff = compareDescNullable(aVol, bVol);
        if (diff !== 0) return diff;
        break;
      }
      case 'symbol_asc':
      default:
        break;
    }

    return String(a.symbol || '').localeCompare(String(b.symbol || ''));
  });

  return sorted;
}
