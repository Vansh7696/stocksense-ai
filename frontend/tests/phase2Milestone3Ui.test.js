import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  runBacktestApi,
  getBacktestRunsApi,
  getBacktestRunByIdApi,
} from '../src/services/api.js';

describe('Phase 2 Milestone 3: Strategy Backtesting UI API Contracts', () => {
  test('1. Exports backtest execution, run listing, and detail lookup helpers', () => {
    assert.equal(typeof runBacktestApi, 'function');
    assert.equal(typeof getBacktestRunsApi, 'function');
    assert.equal(typeof getBacktestRunByIdApi, 'function');
  });
});
