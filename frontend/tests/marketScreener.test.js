/**
 * StockSense AI — Milestone 6: Real-Data Quantitative Market Screener Tests
 * Tests authentic filtering and ranking over persisted EOD OHLCV (`latestCandle`)
 * without fabricated prices or deterministic char-code scores.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  derivePriceStance,
  filterAndSortScreenerStocks,
} from '../src/utils/screener.js';

describe('Milestone 6: Authentic Market Screener Unit Tests', () => {
  const sampleStocks = [
    {
      id: 's1',
      symbol: 'RELIANCE',
      companyName: 'Reliance Industries Limited',
      exchange: { code: 'NSE' },
      instrumentType: 'EQUITY',
      latestCandle: {
        close: 2450.0,
        previousClose: 2380.0,
        change: 70.0,
        changePct: 2.94,
        volume: '4200000',
        timestamp: '2026-07-12T09:15:00.000Z',
        dataFreshness: 'HISTORICAL_CLOSE',
        candleCompleteness: 'FINALIZED',
      },
    },
    {
      id: 's2',
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services',
      exchange: { code: 'NSE' },
      instrumentType: 'EQUITY',
      latestCandle: {
        close: 3890.0,
        previousClose: 3890.0,
        change: 0.0,
        changePct: 0.0,
        volume: '1200000',
        timestamp: '2026-07-12T09:15:00.000Z',
        dataFreshness: 'HISTORICAL_CLOSE',
        candleCompleteness: 'FINALIZED',
      },
    },
    {
      id: 's3',
      symbol: 'INFY',
      companyName: 'Infosys Limited',
      exchange: { code: 'BSE' },
      instrumentType: 'EQUITY',
      latestCandle: {
        close: 1620.0,
        previousClose: 1665.0,
        change: -45.0,
        changePct: -2.7,
        volume: '3100000',
        timestamp: '2026-07-12T09:15:00.000Z',
        dataFreshness: 'HISTORICAL_CLOSE',
        candleCompleteness: 'FINALIZED',
      },
    },
    {
      id: 's4',
      symbol: 'UNINGESTED',
      companyName: 'Pending Ingestion Corp',
      exchange: { code: 'NSE' },
      instrumentType: 'EQUITY',
      latestCandle: null,
    },
  ];

  test('1. Derives authentic price stance strictly from persisted latestCandle', () => {
    assert.equal(derivePriceStance(sampleStocks[0]), 'ADVANCING');
    assert.equal(derivePriceStance(sampleStocks[1]), 'UNCHANGED');
    assert.equal(derivePriceStance(sampleStocks[2]), 'DECLINING');
    assert.equal(derivePriceStance(sampleStocks[3]), 'NO_DATA');
  });

  test('2. Filters advancing stocks and strong gainers (>= +2%)', () => {
    const gainers = filterAndSortScreenerStocks(sampleStocks, { moveFilter: 'GAINERS' });
    assert.equal(gainers.length, 1);
    assert.equal(gainers[0].symbol, 'RELIANCE');

    const strongGainers = filterAndSortScreenerStocks(sampleStocks, { moveFilter: 'STRONG_GAINERS' });
    assert.equal(strongGainers.length, 1);
    assert.equal(strongGainers[0].symbol, 'RELIANCE');
  });

  test('3. Filters declining stocks and sharp decliners (<= -2%)', () => {
    const decliners = filterAndSortScreenerStocks(sampleStocks, { moveFilter: 'STRONG_DECLINERS' });
    assert.equal(decliners.length, 1);
    assert.equal(decliners[0].symbol, 'INFY');
  });

  test('4. Separates verified EOD coverage from missing/un-ingested instruments', () => {
    const withEod = filterAndSortScreenerStocks(sampleStocks, { dataStatus: 'WITH_EOD' });
    assert.equal(withEod.length, 3);
    assert.ok(withEod.every((s) => s.latestCandle !== null));

    const missingEod = filterAndSortScreenerStocks(sampleStocks, { dataStatus: 'MISSING_EOD' });
    assert.equal(missingEod.length, 1);
    assert.equal(missingEod[0].symbol, 'UNINGESTED');
  });

  test('5. Filters by exchange and price bounds without fabricating missing prices', () => {
    const bseOnly = filterAndSortScreenerStocks(sampleStocks, { exchange: 'BSE' });
    assert.equal(bseOnly.length, 1);
    assert.equal(bseOnly[0].symbol, 'INFY');

    const highPrice = filterAndSortScreenerStocks(sampleStocks, { minPrice: 2000, maxPrice: 4000 });
    assert.deepEqual(
      highPrice.map((s) => s.symbol).sort(),
      ['RELIANCE', 'TCS']
    );
  });

  test('6. Sorts nulls last when ranking by 1D change or volume', () => {
    const byGainers = filterAndSortScreenerStocks(sampleStocks, { sortBy: 'changePct_desc' });
    assert.deepEqual(
      byGainers.map((s) => s.symbol),
      ['RELIANCE', 'TCS', 'INFY', 'UNINGESTED']
    );

    const byVolume = filterAndSortScreenerStocks(sampleStocks, { sortBy: 'volume_desc' });
    assert.deepEqual(
      byVolume.map((s) => s.symbol),
      ['RELIANCE', 'INFY', 'TCS', 'UNINGESTED']
    );
  });

  test('7. Filters by symbol/company query and returns empty array on no match', () => {
    const tcs = filterAndSortScreenerStocks(sampleStocks, { search: 'Consultancy' });
    assert.equal(tcs.length, 1);
    assert.equal(tcs[0].symbol, 'TCS');

    const empty = filterAndSortScreenerStocks(sampleStocks, {
      exchange: 'BSE',
      moveFilter: 'GAINERS',
    });
    assert.equal(empty.length, 0);
  });
});
