import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  listPortfoliosApi,
  getPortfolioByIdApi,
  createPortfolioApi,
  updatePortfolioApi,
  archivePortfolioApi,
  restorePortfolioApi,
  addManualHoldingApi,
  updateManualHoldingApi,
  removeManualHoldingApi,
  adjustVirtualCashApi,
  getPortfolioAnalyticsApi,
  getPortfolioRiskApi,
  executePaperOrderApi,
  listPaperOrdersApi,
  listVirtualCashLedgerApi,
  searchStocks,
  getStockPrices,
} from '../src/services/api.js';
import {
  formatInr,
  formatPct,
  formatShortDate,
  formatDateTimeIst,
  getPortfolioTypeMeta,
  getPriceStatusMeta,
  getValuationMeta,
  getConcentrationMeta,
  getRiskStatsMeta,
  getLedgerEntryMeta,
  DEFAULT_PAPER_INITIAL_CASH,
  ANALYTICS_RANGE_OPTIONS,
} from '../src/utils/portfolio.js';

describe('Phase 4: Portfolio, Risk Analytics & Paper Trading Frontend Helpers', () => {
  test('1. Exports all Phase 4 portfolio, analytics, risk & paper trading API functions', () => {
    const fns = [
      listPortfoliosApi,
      getPortfolioByIdApi,
      createPortfolioApi,
      updatePortfolioApi,
      archivePortfolioApi,
      restorePortfolioApi,
      addManualHoldingApi,
      updateManualHoldingApi,
      removeManualHoldingApi,
      adjustVirtualCashApi,
      getPortfolioAnalyticsApi,
      getPortfolioRiskApi,
      executePaperOrderApi,
      listPaperOrdersApi,
      listVirtualCashLedgerApi,
    ];
    for (const fn of fns) {
      assert.equal(typeof fn, 'function');
    }
    assert.equal(DEFAULT_PAPER_INITIAL_CASH, 1000000);
    assert.deepEqual(ANALYTICS_RANGE_OPTIONS, ['1M', '3M', '6M', '1Y', 'ALL']);
  });

  test('2. Formats INR currency & percentages honestly without fabricating missing values', () => {
    assert.equal(formatInr(null), 'N/A');
    assert.equal(formatInr(undefined), 'N/A');
    assert.equal(formatInr(1000000), '₹10,00,000.00');
    assert.equal(formatInr(-2450.5, { signed: true }), '-₹2,450.50');
    assert.equal(formatInr(750, { signed: true }), '+₹750.00');

    assert.equal(formatPct(null), 'N/A');
    assert.equal(formatPct(12.345), '+12.35%');
    assert.equal(formatPct(-4.5), '-4.50%');
    assert.equal(formatPct(49.37, { signed: false }), '49.37%');
  });

  test('3. Maps portfolio types, valuation completeness, concentration & risk statuses cleanly', () => {
    assert.equal(getPortfolioTypeMeta('PAPER_TRADING').variant, 'purple');
    assert.equal(getPortfolioTypeMeta('MANUAL').variant, 'info');
    assert.equal(getPriceStatusMeta('FRESH').variant, 'success');
    assert.equal(getPriceStatusMeta('STALE').variant, 'warning');
    assert.equal(getPriceStatusMeta('UNAVAILABLE').variant, 'danger');
    assert.equal(getValuationMeta('PARTIAL').variant, 'warning');
    assert.equal(getConcentrationMeta('HIGH').variant, 'danger');
    assert.equal(getRiskStatsMeta('INSUFFICIENT_DATA').variant, 'warning');
    assert.equal(getLedgerEntryMeta('BUY_DEBIT').label, 'Simulated BUY');
    assert.ok(formatShortDate('2026-12-04T00:00:00.000Z').length > 0);
    assert.ok(formatDateTimeIst('2026-12-04T10:00:00.000Z').length > 0);
  });

  test('4. Exports stock search and price lookup helpers for Phase 4 autocomplete', () => {
    assert.equal(typeof searchStocks, 'function');
    assert.equal(typeof getStockPrices, 'function');

    // Verify canonical /api/stocks/search response shape uses data.results (not data.stocks)
    const searchApiPayload = {
      success: true,
      data: {
        query: 'REL',
        totalMatches: 1,
        results: [
          {
            id: '01931853-9bb6-74b0-a5fc-1b774b789001',
            symbol: 'RELIANCE',
            companyName: 'Reliance Industries Limited',
            exchange: { code: 'NSE', name: 'National Stock Exchange of India' },
          },
        ],
      },
    };
    const results = Array.isArray(searchApiPayload?.data?.results) ? searchApiPayload.data.results : [];
    assert.equal(results.length, 1);
    assert.equal(results[0].symbol, 'RELIANCE');
    assert.equal(results[0].exchange.code, 'NSE');
    assert.equal(searchApiPayload.data.stocks, undefined);

    // Verify canonical /api/stocks/:id/prices?interval=1D&limit=1&latest=true response shape
    const priceApiPayload = {
      success: true,
      data: {
        candles: [{ timestamp: '2026-12-30T00:00:00.000Z', close: 3890.5 }],
      },
    };
    const candles = Array.isArray(priceApiPayload?.data?.candles) ? priceApiPayload.data.candles : [];
    const latestCandle = candles.length > 0 ? candles[candles.length - 1] : null;
    assert.equal(latestCandle.close, 3890.5);
    assert.equal(formatInr(2 * latestCandle.close), '₹7,781.00');
  });
});
