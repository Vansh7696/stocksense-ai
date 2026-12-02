import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeEffectivePriceQueryBounds } from '../src/controllers/stock.controller.js';

describe('Backend Stock Controller: MARKET_DATA_SERVE_MAX_DATE Isolation & Clamping Tests', () => {
  describe('1. Unconfigured Environment (Production Default)', () => {
    test('returns exact user dates without modification when ceiling is undefined', () => {
      const from = new Date('2025-01-01T00:00:00.000Z');
      const to = new Date('2026-03-01T00:00:00.000Z');

      const bounds = computeEffectivePriceQueryBounds(from, to, undefined);

      assert.equal(bounds.effectiveFromDate, from);
      assert.equal(bounds.effectiveToDate, to);
      assert.equal(bounds.maxServeDate, null);
    });

    test('returns null effectiveToDate when both to and ceiling are omitted', () => {
      const bounds = computeEffectivePriceQueryBounds(null, null, undefined);

      assert.equal(bounds.effectiveFromDate, null);
      assert.equal(bounds.effectiveToDate, null);
      assert.equal(bounds.maxServeDate, null);
    });

    test('handles empty or whitespace-only ceiling strings as unconfigured', () => {
      const to = new Date('2026-05-01T00:00:00.000Z');

      const boundsEmpty = computeEffectivePriceQueryBounds(null, to, '');
      assert.equal(boundsEmpty.effectiveToDate, to);
      assert.equal(boundsEmpty.maxServeDate, null);

      const boundsSpaces = computeEffectivePriceQueryBounds(null, to, '   ');
      assert.equal(boundsSpaces.effectiveToDate, to);
      assert.equal(boundsSpaces.maxServeDate, null);
    });
  });

  describe('2. Configured Environment Ceiling', () => {
    test('clamps effectiveToDate to ceiling when user provided no to date', () => {
      const ceilingStr = '2026-07-13T15:30:00.000Z';
      const bounds = computeEffectivePriceQueryBounds(null, null, ceilingStr);

      assert.ok(bounds.effectiveToDate instanceof Date);
      assert.equal(bounds.effectiveToDate.toISOString(), ceilingStr);
      assert.equal(bounds.maxServeDate.toISOString(), ceilingStr);
    });

    test('clamps effectiveToDate when user to date exceeds ceiling', () => {
      const userTo = new Date('2026-11-09T00:00:00.000Z');
      const ceilingStr = '2026-07-13T00:00:00.000Z';

      const bounds = computeEffectivePriceQueryBounds(null, userTo, ceilingStr);

      assert.ok(bounds.effectiveToDate instanceof Date);
      assert.equal(bounds.effectiveToDate.toISOString(), ceilingStr);
      assert.ok(bounds.effectiveToDate < userTo);
    });

    test('preserves user to date when user to date is strictly before ceiling', () => {
      const userTo = new Date('2026-05-01T00:00:00.000Z');
      const ceilingStr = '2026-07-13T00:00:00.000Z';

      const bounds = computeEffectivePriceQueryBounds(null, userTo, ceilingStr);

      assert.equal(bounds.effectiveToDate, userTo);
      assert.equal(bounds.maxServeDate.toISOString(), ceilingStr);
    });

    test('handles boundary date equality cleanly', () => {
      const boundaryDate = new Date('2026-07-13T00:00:00.000Z');
      const ceilingStr = '2026-07-13T00:00:00.000Z';

      const bounds = computeEffectivePriceQueryBounds(null, boundaryDate, ceilingStr);

      assert.equal(bounds.effectiveToDate.getTime(), boundaryDate.getTime());
    });
  });

  describe('3. Invalid Configuration Resilience (Fail-Safe)', () => {
    test('fails safe and ignores invalid date string without throwing', () => {
      const userTo = new Date('2026-03-01T00:00:00.000Z');
      const bounds = computeEffectivePriceQueryBounds(null, userTo, 'not-a-valid-date');

      assert.equal(bounds.effectiveToDate, userTo);
      assert.equal(bounds.maxServeDate, null);
    });

    test('fails safe on non-string configuration inputs', () => {
      const userTo = new Date('2026-03-01T00:00:00.000Z');
      const bounds = computeEffectivePriceQueryBounds(null, userTo, null);

      assert.equal(bounds.effectiveToDate, userTo);
      assert.equal(bounds.maxServeDate, null);
    });

    test('trims leading/trailing whitespace around valid ceiling date', () => {
      const bounds = computeEffectivePriceQueryBounds(null, null, '  2026-07-13T00:00:00.000Z  ');

      assert.ok(bounds.effectiveToDate instanceof Date);
      assert.equal(bounds.effectiveToDate.toISOString(), '2026-07-13T00:00:00.000Z');
    });
  });
});
