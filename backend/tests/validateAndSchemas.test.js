/**
 * StockSense AI — Phase 5.2 Wave 2A Validation Middleware & Schema Regression Tests
 * Verifies Zod 3 & Zod 4 error compatibility, HTTP 400 VALIDATION_ERROR envelope,
 * and existing Phase 4 portfolio / paper-trading route validation invariants.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { z as z3 } from 'zod';
import { z as z4 } from 'zod/v4';
import { validate, extractZodIssues } from '../src/middleware/validate.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { config } from '../src/config/index.js';
import app from '../src/app.js';

function createIsolatedValidateApp(schema, source = 'body') {
  const testApp = express();
  testApp.use(express.json());
  testApp.post('/test/:id', validate(schema, source), (req, res) => {
    res.status(200).json({
      success: true,
      parsed: req[source],
    });
  });
  testApp.get('/test/:id', validate(schema, source), (req, res) => {
    res.status(200).json({
      success: true,
      parsed: req[source],
    });
  });
  testApp.use(errorHandler);
  return testApp;
}

describe('Phase 5.2 Wave 2A: Validation Middleware Compatibility', () => {
  test('1. Passes valid body, params, and query and assigns trimmed parsed values', async () => {
    const bodySchema = z3.object({ name: z3.string().trim().min(1).max(120) });
    const paramsSchema = z3.object({ id: z3.string().uuid('Invalid portfolio ID format') });
    const querySchema = z3.object({ range: z3.string().trim().max(12).optional() });

    const bodyRes = await request(createIsolatedValidateApp(bodySchema, 'body'))
      .post('/test/abc')
      .send({ name: '  Trimmed Basket  ', extraIgnored: true });
    assert.equal(bodyRes.status, 200);
    assert.deepEqual(bodyRes.body.parsed, { name: 'Trimmed Basket' });

    const paramsRes = await request(createIsolatedValidateApp(paramsSchema, 'params'))
      .get('/test/11111111-1111-1111-1111-111111111111');
    assert.equal(paramsRes.status, 200);
    assert.deepEqual(paramsRes.body.parsed, { id: '11111111-1111-1111-1111-111111111111' });

    const queryRes = await request(createIsolatedValidateApp(querySchema, 'query'))
      .get('/test/abc?range=%201M%20');
    assert.equal(queryRes.status, 200);
    assert.deepEqual(queryRes.body.parsed, { range: '1M' });
  });

  test('2. Rejects invalid body, params, and query with exact VALIDATION_ERROR envelope', async () => {
    const bodySchema = z3.object({
      nested: z3.object({
        name: z3.string().trim().min(1, 'Name required'),
      }),
      count: z3.number(),
    });
    const bodyRes = await request(createIsolatedValidateApp(bodySchema, 'body'))
      .post('/test/abc')
      .send({ nested: { name: '   ' }, count: 'bad' });

    assert.equal(bodyRes.status, 400);
    assert.equal(bodyRes.body.success, false);
    assert.equal(bodyRes.body.error.code, 'VALIDATION_ERROR');
    assert.equal(bodyRes.body.error.message, 'Request validation failed');
    assert.equal(bodyRes.body.error.details.length, 2);
    assert.deepEqual(bodyRes.body.error.details[0], {
      field: 'nested.name',
      message: 'Name required',
    });
    assert.equal(bodyRes.body.error.details[1].field, 'count');

    const paramsSchema = z3.object({ id: z3.string().uuid('Invalid ID') });
    const paramsRes = await request(createIsolatedValidateApp(paramsSchema, 'params'))
      .get('/test/not-a-uuid');
    assert.equal(paramsRes.status, 400);
    assert.equal(paramsRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(paramsRes.body.error.details, [{ field: 'id', message: 'Invalid ID' }]);

    const querySchema = z3.object({ range: z3.string().trim().max(4, 'Range too long') });
    const queryRes = await request(createIsolatedValidateApp(querySchema, 'query'))
      .get('/test/abc?range=INVALID_LONG');
    assert.equal(queryRes.status, 400);
    assert.equal(queryRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(queryRes.body.error.details, [{ field: 'range', message: 'Range too long' }]);
  });

  test('3. Supports Zod 3 error.errors, Zod 4 error.issues, and prefers issues when both exist', async () => {
    const z4Schema = z4.object({
      portfolio: z4.object({
        name: z4.string().trim().min(1, 'Zod 4 name required'),
      }),
      side: z4.string().min(1, 'Side required'),
    });

    const z4Res = await request(createIsolatedValidateApp(z4Schema, 'body'))
      .post('/test/abc')
      .send({ portfolio: { name: '  ' }, side: '' });

    assert.equal(z4Res.status, 400);
    assert.equal(z4Res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(z4Res.body.error.message, 'Request validation failed');
    assert.deepEqual(z4Res.body.error.details, [
      { field: 'portfolio.name', message: 'Zod 4 name required' },
      { field: 'side', message: 'Side required' },
    ]);

    // Prefer error.issues over error.errors when both properties are present
    const dualErrorDouble = {
      name: 'ZodError',
      issues: [{ path: ['fromIssues'], message: 'Issues preferred' }],
      errors: [{ path: ['fromErrors'], message: 'Legacy errors' }],
    };
    assert.deepEqual(extractZodIssues(dualErrorDouble), [
      { path: ['fromIssues'], message: 'Issues preferred' },
    ]);

    // Fall back to error.errors when issues is absent
    const v3ErrorsOnlyDouble = {
      errors: [{ path: ['legacy', 'field'], message: 'From errors array' }],
    };
    const fallbackSchema = {
      parse() {
        throw v3ErrorsOnlyDouble;
      },
    };
    const fallbackRes = await request(createIsolatedValidateApp(fallbackSchema, 'body'))
      .post('/test/abc')
      .send({});
    assert.equal(fallbackRes.status, 400);
    assert.equal(fallbackRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(fallbackRes.body.error.details, [
      { field: 'legacy.field', message: 'From errors array' },
    ]);
  });

  test('4. Does not mislabel unrelated exceptions as VALIDATION_ERROR', async () => {
    const throwingSchema = {
      parse() {
        throw new AggregateError([new Error('boom')], 'Unexpected runtime failure');
      },
    };
    const res = await request(createIsolatedValidateApp(throwingSchema, 'body'))
      .post('/test/abc')
      .send({});

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'BAD_REQUEST');
    assert.equal(res.body.error.message, 'Invalid request payload');
    assert.equal(res.body.error.details, null);

    // Non-Zod objects carrying empty errors/issues arrays must not be mislabeled as VALIDATION_ERROR
    assert.equal(extractZodIssues({ errors: [] }), null);
    assert.equal(extractZodIssues({ issues: [] }), null);
    // Genuine ZodError with name 'ZodError' and issues array remains recognized
    assert.deepEqual(extractZodIssues({ name: 'ZodError', issues: [] }), []);
  });
});

describe('Phase 5.2 Wave 2A: Existing Phase 4 Route & Schema Behavior', () => {
  const testUserJwt = jwt.sign(
    { id: '00000000-0000-4000-8000-000000000777', role: 'USER' },
    config.jwt.secret,
    { algorithm: 'HS256' }
  );
  const nonExistentSyntheticUuid = '11111111-1111-1111-1111-111111111111';

  test('5. Enforces portfolio name trimming, required check, and 120-character boundary', async () => {
    const whitespaceRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ name: '    ' });
    assert.equal(whitespaceRes.status, 400);
    assert.equal(whitespaceRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(whitespaceRes.body.error.details, [
      { field: 'name', message: 'Portfolio name is required' },
    ]);

    const emptyRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ name: '' });
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyRes.body.error.code, 'VALIDATION_ERROR');

    const tooLongRes = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ name: 'A'.repeat(121) });
    assert.equal(tooLongRes.status, 400);
    assert.equal(tooLongRes.body.error.code, 'VALIDATION_ERROR');
    assert.equal(tooLongRes.body.error.details[0].field, 'name');

    // Exact 120 chars after trim passes PATCH validation (stops at 404 for unknown synthetic ID)
    const exact120Res = await request(app)
      .patch(`/api/portfolios/${nonExistentSyntheticUuid}`)
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ name: `  ${'A'.repeat(120)}  `, description: null });
    assert.equal(exact120Res.status, 404);
    assert.equal(exact120Res.body.error.code, 'PORTFOLIO_NOT_FOUND');
  });

  test('6. Preserves restore undefined/empty body, nullables, refine rules, union types, and permissive UUID validation', async () => {
    // Restore schema preserves undefined and empty-object acceptance
    const restoreUnitSchema = z3.object({
      name: z3.string().trim().min(1).max(120).optional(),
    }).optional();
    let restoreUnitErr = null;
    const reqUndefined = { body: undefined };
    validate(restoreUnitSchema, 'body')(reqUndefined, {}, (err) => {
      restoreUnitErr = err || null;
    });
    assert.equal(restoreUnitErr, null);
    assert.equal(reqUndefined.body, undefined);

    // Restore with omitted body and empty object passes validation (reaches service lockUserRow)
    const restoreOmittedRes = await request(app)
      .post(`/api/portfolios/${nonExistentSyntheticUuid}/restore`)
      .set('Authorization', `Bearer ${testUserJwt}`);
    assert.equal(restoreOmittedRes.status, 401);
    assert.equal(restoreOmittedRes.body.error.code, 'UNAUTHORIZED');
    assert.match(restoreOmittedRes.body.error.message, /Authenticated user record not found/);

    const restoreEmptyRes = await request(app)
      .post(`/api/portfolios/${nonExistentSyntheticUuid}/restore`)
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({});
    assert.equal(restoreEmptyRes.status, 401);
    assert.equal(restoreEmptyRes.body.error.code, 'UNAUTHORIZED');

    // Holding refine: missing both symbol and stockIdentifier fails with VALIDATION_ERROR
    const missingHoldingIdentRes = await request(app)
      .post(`/api/portfolios/${nonExistentSyntheticUuid}/holdings`)
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ quantity: 10, averageBuyPrice: '2500.50' });
    assert.equal(missingHoldingIdentRes.status, 400);
    assert.equal(missingHoldingIdentRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(missingHoldingIdentRes.body.error.details, [
      { field: '', message: 'Either symbol or stockIdentifier is required' },
    ]);

    // Holding nullable exchange + string/number union passes validation (reaches service)
    const validHoldingShapeRes = await request(app)
      .post(`/api/portfolios/${nonExistentSyntheticUuid}/holdings`)
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ symbol: 'RELIANCE', exchange: null, quantity: '10', averageBuyPrice: 2500 });
    assert.equal(validHoldingShapeRes.status, 404);
    assert.ok(['PORTFOLIO_NOT_FOUND', 'STOCK_NOT_FOUND'].includes(validHoldingShapeRes.body.error.code));

    // Cash adjust nullable description + string amount union passes validation (reaches service)
    const validCashShapeRes = await request(app)
      .post(`/api/portfolios/${nonExistentSyntheticUuid}/cash`)
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ action: 'TOPUP', amount: '5000', description: null });
    assert.equal(validCashShapeRes.status, 404);
    assert.equal(validCashShapeRes.body.error.code, 'PORTFOLIO_NOT_FOUND');

    // Paper order refine: missing both symbol and stockIdentifier fails with VALIDATION_ERROR
    const missingOrderIdentRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({ portfolioId: nonExistentSyntheticUuid, side: 'BUY', quantity: 5 });
    assert.equal(missingOrderIdentRes.status, 400);
    assert.equal(missingOrderIdentRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(missingOrderIdentRes.body.error.details, [
      { field: '', message: 'Either symbol or stockIdentifier is required' },
    ]);

    // Paper order nullable exchange/notes + synthetic UUID passes validation (reaches service)
    const validOrderShapeRes = await request(app)
      .post('/api/paper-trading/orders')
      .set('Authorization', `Bearer ${testUserJwt}`)
      .send({
        portfolioId: nonExistentSyntheticUuid,
        symbol: 'TCS',
        exchange: null,
        side: 'BUY',
        quantity: '3',
        notes: null,
      });
    assert.equal(validOrderShapeRes.status, 404);
    assert.ok(['PORTFOLIO_NOT_FOUND', 'STOCK_NOT_FOUND'].includes(validOrderShapeRes.body.error.code));

    // Invalid UUID rejection across params and query
    const invalidParamUuidRes = await request(app)
      .get('/api/portfolios/invalid-uuid-value')
      .set('Authorization', `Bearer ${testUserJwt}`);
    assert.equal(invalidParamUuidRes.status, 400);
    assert.equal(invalidParamUuidRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(invalidParamUuidRes.body.error.details, [
      { field: 'id', message: 'Invalid portfolio ID format' },
    ]);

    const invalidHoldingUuidRes = await request(app)
      .delete(`/api/portfolios/${nonExistentSyntheticUuid}/holdings/not-a-holding-uuid`)
      .set('Authorization', `Bearer ${testUserJwt}`);
    assert.equal(invalidHoldingUuidRes.status, 400);
    assert.equal(invalidHoldingUuidRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(invalidHoldingUuidRes.body.error.details, [
      { field: 'holdingId', message: 'Invalid holding ID format' },
    ]);

    const invalidOrderQueryUuidRes = await request(app)
      .get('/api/paper-trading/orders?portfolioId=bad-id')
      .set('Authorization', `Bearer ${testUserJwt}`);
    assert.equal(invalidOrderQueryUuidRes.status, 400);
    assert.equal(invalidOrderQueryUuidRes.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(invalidOrderQueryUuidRes.body.error.details, [
      { field: 'portfolioId', message: 'Invalid portfolio ID format' },
    ]);

    // Valid synthetic UUID in query passes Zod validation (reaches service 404 lookup)
    const validLedgerQueryUuidRes = await request(app)
      .get(`/api/paper-trading/ledger?portfolioId=${nonExistentSyntheticUuid}`)
      .set('Authorization', `Bearer ${testUserJwt}`);
    assert.equal(validLedgerQueryUuidRes.status, 404);
    assert.equal(validLedgerQueryUuidRes.body.error.code, 'PORTFOLIO_NOT_FOUND');
  });
});
