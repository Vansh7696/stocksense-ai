import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  getMonitoringSummaryApi,
  getDriftReportApi,
  getDataQualityReportApi,
  getMonitoringIngestionApi,
  runDriftEvaluationApi,
  runDataQualityAuditApi,
  getAdminIngestionTelemetryApi,
  syncFundamentalsApi,
} from '../src/services/api.js';

describe('Phase 3 Milestone 1: Monitoring, Data Quality & Drift Frontend API Contracts', () => {
  test('Exports all Milestone 1 authenticated monitoring and admin telemetry helpers', () => {
    assert.equal(typeof getMonitoringSummaryApi, 'function');
    assert.equal(typeof getDriftReportApi, 'function');
    assert.equal(typeof getDataQualityReportApi, 'function');
    assert.equal(typeof getMonitoringIngestionApi, 'function');
    assert.equal(typeof runDriftEvaluationApi, 'function');
    assert.equal(typeof runDataQualityAuditApi, 'function');
    assert.equal(typeof getAdminIngestionTelemetryApi, 'function');
    assert.equal(typeof syncFundamentalsApi, 'function');
  });
});
