/**
 * StockSense AI — Phase 3 Milestone 1: Empirical Feature Drift Monitoring Service
 *
 * Evaluates current production feature distributions against empirical reference baselines
 * extracted strictly from permitted non-quarantined training dates (<= 2026-03-11),
 * persists historical drift telemetry into FeatureDriftRecord (PostgreSQL), and computes
 * per-stock, per-model, and longitudinal drift trend summaries.
 */

import defaultPrisma from '../../config/prisma.js';
import defaultMlClient from '../mlClient.service.js';
import { computeEffectivePriceQueryBounds } from '../../utils/candleQuery.js';
import { toKolkataDateString } from '../../utils/tradingCalendar.js';
import { isMissingSchemaError } from './prismaSchemaGuard.js';
import logger from '../../utils/logger.js';

export const PERMITTED_TRAINING_MAX_DATE = '2026-03-11';
export const QUARANTINE_START_DATE = '2026-07-14';
export const QUARANTINE_END_DATE = '2026-11-09';
export const OOS_CERTIFICATION_FLOOR_DATE = '2026-11-10';

export const MONITORING_FEATURES_ALLOWLIST = [
  'price_to_sma20',
  'price_to_sma50',
  'price_to_sma200',
  'price_to_ema12',
  'price_to_ema26',
  'price_to_ema50',
  'rsi_14',
  'rsi_normalized',
  'rsi_slope_5',
  'macd_hist',
  'macd_hist_normalized',
  'bb_percent_b',
  'bb_zscore',
  'bb_bandwidth',
  'atr_pct',
  'return_1d',
  'return_5d',
  'return_21d',
  'volatility_20d',
  'relative_volume_20',
  'trend_alignment',
  'ma_spread_50_200',
  'ma_spread_20_50',
];

export function resolveDriftThresholds(overrides = {}) {
  const warningPsi = Number(
    overrides.warningPsi ?? overrides.warning_psi ?? process.env.DRIFT_WARNING_PSI ?? 0.10
  );
  const criticalPsi = Number(
    overrides.criticalPsi ?? overrides.critical_psi ?? process.env.DRIFT_CRITICAL_PSI ?? 0.25
  );
  const ksAlpha = Number(
    overrides.ksAlpha ?? overrides.ks_alpha ?? process.env.DRIFT_KS_ALPHA ?? 0.05
  );
  return {
    warning_psi: Number.isFinite(warningPsi) && warningPsi > 0 ? warningPsi : 0.10,
    critical_psi: Number.isFinite(criticalPsi) && criticalPsi > 0 ? criticalPsi : 0.25,
    ks_alpha: Number.isFinite(ksAlpha) && ksAlpha > 0 && ksAlpha < 1 ? ksAlpha : 0.05,
  };
}

/**
 * Separates raw ascending OHLCV candles into non-overlapping:
 * - Permitted training baseline candles (`<= 2026-03-11` IST)
 * - Evaluation context + current window candles (`>= 2026-11-10` IST, strictly excluding quarantine `2026-07-14..2026-11-09` for baseline)
 */
export function partitionCandlesForDriftEvaluation(candles = [], maxCurrentBars = 60) {
  if (!Array.isArray(candles) || candles.length === 0) {
    return { baselineCandles: [], currentContextCandles: [], currentEvalStartDate: null, currentEvalEndDate: null };
  }

  const sorted = [...candles].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  const baselineCandles = [];
  const oosCandles = [];

  for (const c of sorted) {
    const day = toKolkataDateString(c.timestamp);
    if (day <= PERMITTED_TRAINING_MAX_DATE) {
      baselineCandles.push(c);
    } else if (day >= OOS_CERTIFICATION_FLOOR_DATE) {
      oosCandles.push(c);
    }
  }

  // Strictly require post-quarantine observations (>= 2026-11-10) without falling back to pre-quarantine dates
  const targetCurrent = oosCandles.length >= 20 ? oosCandles.slice(-maxCurrentBars) : [];

  // Supply lookback warmup candles cleanly while slicing strictly to the evaluation dates afterwards
  const firstCurrentTs = targetCurrent.length > 0 ? new Date(targetCurrent[0].timestamp).getTime() : null;
  const warmupStartIdx = firstCurrentTs
    ? Math.max(0, sorted.findIndex((c) => new Date(c.timestamp).getTime() === firstCurrentTs) - 220)
    : 0;
  const currentContextCandles = targetCurrent.length > 0 ? sorted.slice(warmupStartIdx) : [];

  return {
    baselineCandles,
    currentContextCandles,
    oosCandlesCount: oosCandles.length,
    currentEvalStartDate: targetCurrent.length > 0 ? toKolkataDateString(targetCurrent[0].timestamp) : null,
    currentEvalEndDate: targetCurrent.length > 0 ? toKolkataDateString(targetCurrent[targetCurrent.length - 1].timestamp) : null,
  };
}

/**
 * Converts rows returned by ML `/api/features/engineer` into column arrays filtered by eval start date.
 * Preserves sparse/missing columns present in engineered rows when `preserveSparse=true` so downstream
 * drift analysis reports missing/insufficient sample sizes instead of dropping silently.
 */
export function extractFeatureColumns(featureRows = [], minDateIst = null, { preserveSparse = false } = {}) {
  const columns = {};
  for (const name of MONITORING_FEATURES_ALLOWLIST) {
    columns[name] = [];
  }

  for (const row of featureRows) {
    if (!row) continue;
    if (minDateIst && row.timestamp && toKolkataDateString(row.timestamp) < minDateIst) {
      continue;
    }
    for (const name of MONITORING_FEATURES_ALLOWLIST) {
      const val = row[name];
      if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
        columns[name].push(Number(val));
      }
    }
  }

  for (const key of Object.keys(columns)) {
    if (columns[key].length === 0 || (!preserveSparse && columns[key].length < 5)) {
      delete columns[key];
    }
  }

  return columns;
}

export async function evaluateStockFeatureDrift({
  symbol,
  exchange = 'NSE',
  modelId = null,
  horizon = null,
  thresholds: thresholdOverrides = {},
  prismaClient = defaultPrisma,
  mlClient = defaultMlClient,
  correlationId,
} = {}) {
  const cleanSymbol = String(symbol || '').trim().toUpperCase();
  if (!cleanSymbol) {
    throw new Error('Symbol is required for empirical feature drift evaluation.');
  }

  const stock = await prismaClient.stock.findFirst({
    where: {
      symbol: cleanSymbol,
      exchange: { code: String(exchange).toUpperCase() },
      isActive: true,
    },
    select: { id: true, symbol: true, exchange: { select: { code: true } } },
  });

  if (!stock) {
    return { status: 'UNAVAILABLE', reason: `Stock ${cleanSymbol} (${exchange}) not found.`, persisted: false };
  }

  const { effectiveToDate } = computeEffectivePriceQueryBounds(null, null, process.env.MARKET_DATA_SERVE_MAX_DATE);
  const candles = await prismaClient.historicalPrice.findMany({
    where: {
      stockId: stock.id,
      interval: '1D',
      ...(effectiveToDate ? { timestamp: { lte: effectiveToDate } } : {}),
    },
    orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
  });

  if (!candles || candles.length < 240) {
    return {
      status: 'INSUFFICIENT_HISTORY',
      symbol: stock.symbol,
      candlesCount: candles?.length || 0,
      reason: 'At least 240 daily candles are required to separate training baseline and current feature windows.',
      persisted: false,
    };
  }

  const {
    baselineCandles,
    currentContextCandles,
    oosCandlesCount,
    currentEvalStartDate,
    currentEvalEndDate,
  } = partitionCandlesForDriftEvaluation(candles, 60);

  if (oosCandlesCount < 20) {
    return {
      status: 'INSUFFICIENT_POST_QUARANTINE_OBSERVATIONS',
      symbol: stock.symbol,
      baselineCandlesCount: baselineCandles.length,
      oosCandlesCount,
      evaluationFloorDate: OOS_CERTIFICATION_FLOOR_DATE,
      persisted: false,
    };
  }

  if (baselineCandles.length < 220 || currentContextCandles.length < 220 || !currentEvalStartDate) {
    return {
      status: 'INSUFFICIENT_PARTITION_OBSERVATIONS',
      symbol: stock.symbol,
      baselineCandlesCount: baselineCandles.length,
      currentCandlesCount: currentContextCandles.length,
      persisted: false,
    };
  }

  const [baselineEngineered, currentEngineered, activeModels] = await Promise.all([
    mlClient.engineerFeatures(baselineCandles, { dropNa: true, correlationId }),
    mlClient.engineerFeatures(currentContextCandles, { dropNa: true, correlationId }),
    mlClient.getActiveModels({ correlationId }).catch(() => null),
  ]);

  const baselineFeatures = extractFeatureColumns(baselineEngineered?.features || [], null, { preserveSparse: true });
  const currentFeatures = extractFeatureColumns(currentEngineered?.features || [], currentEvalStartDate, { preserveSparse: true });
  const missingFeatures = MONITORING_FEATURES_ALLOWLIST.filter(
    (name) => !currentFeatures[name] && !baselineFeatures[name]
  );

  if (Object.keys(currentFeatures).length === 0) {
    return {
      status: 'UNAVAILABLE',
      symbol: stock.symbol,
      reason: 'Insufficient post-warmup feature observations in current evaluation window.',
      missingFeatures,
      persisted: false,
    };
  }

  const thresholds = resolveDriftThresholds(thresholdOverrides);
  const driftRes = await mlClient.analyzeFeatureDrift(
    {
      features: currentFeatures,
      baseline_features: Object.keys(baselineFeatures).length > 0 ? baselineFeatures : undefined,
      thresholds,
      require_empirical_baseline: true,
    },
    { correlationId }
  );

  const driftData = driftRes?.data || driftRes;
  const details = driftData?.feature_details || {};

  // Map model target: explicit modelId or champion models matching requested horizon
  const champions = activeModels?.active_champions || activeModels?.champions || {};
  let resolvedModelId = modelId;
  let resolvedHorizon = horizon;
  if (!resolvedModelId && champions && typeof champions === 'object') {
    const firstChampion = horizon ? champions[String(horizon)] : (champions['1'] || Object.values(champions)[0]);
    if (firstChampion?.model_id) {
      resolvedModelId = firstChampion.model_id;
      resolvedHorizon = firstChampion.horizon ?? horizon ?? 1;
    }
  }

  const windowStart = new Date(`${currentEvalStartDate}T00:00:00+05:30`);
  const windowEnd = new Date(`${currentEvalEndDate}T23:59:59+05:30`);
  const detectedAt = new Date();

  const insufficientFeatures = [];
  const recordsToInsert = [];

  for (const [featureName, info] of Object.entries(details)) {
    const hasNumericPsi = info.psi !== null && info.psi !== undefined && Number.isFinite(Number(info.psi));
    const hasEmpiricalBaseline =
      info.baseline_source !== 'SYNTHETIC_DEFAULT' && info.baseline_source !== 'UNAVAILABLE';
    if (!hasNumericPsi || info.sample_sufficient === false || !hasEmpiricalBaseline) {
      insufficientFeatures.push({
        featureName,
        status: info.status || 'INSUFFICIENT_SAMPLE_SIZE',
        baselineSource: info.baseline_source || 'UNAVAILABLE',
        reason: info.advisory || null,
      });
      continue;
    }

    recordsToInsert.push({
      stockId: stock.id,
      symbol: stock.symbol,
      modelId: resolvedModelId || null,
      horizon: resolvedHorizon !== null && resolvedHorizon !== undefined ? Number(resolvedHorizon) : null,
      featureName,
      featureType: String(info.feature_type || 'PRICE_RATIO'),
      statisticalMethod: String(info.statistical_method || 'QUANTILE_PSI_AND_KS'),
      psi: Number(info.psi).toFixed(4),
      ksStatistic: info.ks_statistic !== undefined && info.ks_statistic !== null ? Number(info.ks_statistic).toFixed(4) : null,
      ksPValue: info.ks_pvalue !== undefined && info.ks_pvalue !== null ? Number(info.ks_pvalue).toFixed(6) : null,
      wassersteinDist: info.wasserstein_distance !== undefined && info.wasserstein_distance !== null
        ? Number(Math.min(999999, Math.abs(Number(info.wasserstein_distance)))).toFixed(6)
        : null,
      missingRatio: Number(info.quality?.missing_ratio || 0).toFixed(4),
      outOfBoundsRatio: Number(info.quality?.out_of_bounds_ratio || 0).toFixed(4),
      baselineMean: info.baseline_stats?.mean ?? null,
      currentMean: info.current_stats?.mean ?? null,
      baselineStd: info.baseline_stats?.std ?? null,
      currentStd: info.current_stats?.std ?? null,
      baselineCount: Number(info.baseline_stats?.count || baselineFeatures[featureName]?.length || 0),
      currentCount: Number(info.current_stats?.count || currentFeatures[featureName]?.length || 0),
      warningThreshold: thresholds.warning_psi.toFixed(4),
      criticalThreshold: thresholds.critical_psi.toFixed(4),
      severity: String(info.severity || 'NORMAL'),
      driftStatus: String(info.status || 'STABLE'),
      windowStart,
      windowEnd,
      detectedAt,
    });
  }

  let persisted = false;
  let pendingMigration = false;
  if (recordsToInsert.length > 0 && prismaClient?.featureDriftRecord?.createMany) {
    try {
      await prismaClient.featureDriftRecord.createMany({ data: recordsToInsert });
      persisted = true;
    } catch (err) {
      if (isMissingSchemaError(err)) {
        pendingMigration = true;
        logger.warn('[FeatureDrift] feature_drift_records table unavailable pending migration; returning live summary.');
      } else {
        throw err;
      }
    }
  }

  return {
    status: 'SUCCESS',
    symbol: stock.symbol,
    exchange: stock.exchange.code,
    modelId: resolvedModelId,
    horizon: resolvedHorizon,
    baselinePartitionCutoff: PERMITTED_TRAINING_MAX_DATE,
    evaluationWindow: { from: currentEvalStartDate, to: currentEvalEndDate },
    overallSeverity: driftData?.overall_severity || 'NORMAL',
    overallHealthScore: driftData?.overall_health_score ?? 1.0,
    featuresAnalyzed: driftData?.features_analyzed ?? recordsToInsert.length,
    stableCount: driftData?.stable_features_count ?? 0,
    warningCount: driftData?.warning_features_count ?? 0,
    criticalCount: driftData?.critical_features_count ?? 0,
    featureDetails: details,
    insufficientFeatures,
    persisted,
    pendingMigration,
    detectedAt: detectedAt.toISOString(),
  };
}

/**
 * Computes aggregated per-stock, per-model, and trend summaries from stored FeatureDriftRecord rows,
 * degrading cleanly to in-memory ML telemetry if the table hasn't been migrated yet.
 */
export async function getDriftMonitoringReport({
  symbol = null,
  modelId = null,
  limit = 200,
  prismaClient = defaultPrisma,
  mlClient = defaultMlClient,
  correlationId,
} = {}) {
  const safeLimit = Math.max(10, Math.min(1000, Number(limit) || 200));
  const where = {};
  if (symbol) where.symbol = String(symbol).trim().toUpperCase();
  if (modelId) where.modelId = String(modelId).trim();

  let records = [];
  let pendingMigration = false;

  if (prismaClient?.featureDriftRecord?.findMany) {
    try {
      records = await prismaClient.featureDriftRecord.findMany({
        where,
        orderBy: { detectedAt: 'desc' },
        take: safeLimit,
      });
    } catch (err) {
      if (isMissingSchemaError(err)) {
        pendingMigration = true;
      } else {
        throw err;
      }
    }
  }

  const mlLiveStatus = await mlClient.getDriftStatus({ correlationId }).catch(() => null);

  if (records.length === 0) {
    const liveTelemetry = mlLiveStatus?.drift_telemetry || {};
    return {
      status: 'SUCCESS',
      monitoringStatus: Object.keys(liveTelemetry).length > 0 ? 'ACTIVE_IN_MEMORY' : 'NO_OBSERVATIONS',
      pendingMigration,
      totalHistoricalRecords: 0,
      baselineSource: mlLiveStatus?.baseline_source || 'SYNTHETIC_DEFAULT',
      thresholds: mlLiveStatus?.thresholds || resolveDriftThresholds(),
      perStockSummary: [],
      perModelSummary: [],
      trends: [],
      liveFeatureSnapshot: liveTelemetry,
    };
  }

  // Group into latest snapshot per stock & longitudinal trends by (symbol, featureName)
  const stockBuckets = new Map();
  const modelBuckets = new Map();
  const featureHistory = new Map();

  for (const r of records) {
    const psiVal = Number(r.psi);
    const detectedIso = new Date(r.detectedAt).toISOString();

    if (!stockBuckets.has(r.symbol)) {
      stockBuckets.set(r.symbol, {
        symbol: r.symbol,
        latestDetectedAt: detectedIso,
        latestBatchTs: new Date(r.detectedAt).getTime(),
        features: new Map(),
      });
    }
    const sBucket = stockBuckets.get(r.symbol);
    // Keep only the latest observation per feature for the current snapshot
    if (!sBucket.features.has(r.featureName)) {
      sBucket.features.set(r.featureName, {
        feature: r.featureName,
        featureType: r.featureType,
        statisticalMethod: r.statisticalMethod,
        psi: psiVal,
        ksStatistic: r.ksStatistic !== null ? Number(r.ksStatistic) : null,
        ksPValue: r.ksPValue !== null ? Number(r.ksPValue) : null,
        severity: r.severity,
        driftStatus: r.driftStatus,
        missingRatio: Number(r.missingRatio),
        detectedAt: detectedIso,
      });
    }

    if (r.modelId) {
      if (!modelBuckets.has(r.modelId)) {
        modelBuckets.set(r.modelId, {
          modelId: r.modelId,
          horizon: r.horizon,
          latestDetectedAt: detectedIso,
          features: new Map(),
        });
      }
      const mBucket = modelBuckets.get(r.modelId);
      const mKey = `${r.symbol}:${r.featureName}`;
      if (!mBucket.features.has(mKey)) {
        mBucket.features.set(mKey, { psi: psiVal, severity: r.severity });
      }
    }

    const histKey = `${r.symbol}:${r.featureName}`;
    if (!featureHistory.has(histKey)) {
      featureHistory.set(histKey, []);
    }
    featureHistory.get(histKey).push({ psi: psiVal, severity: r.severity, detectedAt: detectedIso });
  }

  const perStockSummary = Array.from(stockBuckets.values()).map((b) => {
    const featureList = Array.from(b.features.values());
    const criticalCount = featureList.filter((f) => f.severity === 'CRITICAL').length;
    const warningCount = featureList.filter((f) => f.severity === 'WARNING').length;
    const normalCount = featureList.filter((f) => f.severity === 'NORMAL').length;
    const maxPsi = featureList.reduce((m, f) => Math.max(m, f.psi), 0);
    const meanPsi = featureList.length > 0
      ? Number((featureList.reduce((acc, f) => acc + f.psi, 0) / featureList.length).toFixed(4))
      : 0;
    return {
      symbol: b.symbol,
      latestDetectedAt: b.latestDetectedAt,
      featuresAnalyzed: featureList.length,
      normalCount,
      warningCount,
      criticalCount,
      overallSeverity: criticalCount > 0 ? 'CRITICAL' : (warningCount > 0 ? 'WARNING' : 'NORMAL'),
      maxPsi: Number(maxPsi.toFixed(4)),
      meanPsi,
      topDriftingFeatures: [...featureList].sort((a, b2) => b2.psi - a.psi).slice(0, 5),
    };
  });

  const perModelSummary = Array.from(modelBuckets.values()).map((m) => {
    const entries = Array.from(m.features.values());
    const criticalCount = entries.filter((f) => f.severity === 'CRITICAL').length;
    const warningCount = entries.filter((f) => f.severity === 'WARNING').length;
    const meanPsi = entries.length > 0
      ? Number((entries.reduce((acc, f) => acc + f.psi, 0) / entries.length).toFixed(4))
      : 0;
    return {
      modelId: m.modelId,
      horizon: m.horizon,
      latestDetectedAt: m.latestDetectedAt,
      evaluatedPairs: entries.length,
      warningCount,
      criticalCount,
      meanPsi,
      overallSeverity: criticalCount > 0 ? 'CRITICAL' : (warningCount > 0 ? 'WARNING' : 'NORMAL'),
    };
  });

  const trends = Array.from(featureHistory.entries())
    .map(([key, series]) => {
      const [sym, feat] = key.split(':');
      const latest = series[0];
      const previous = series[1] || null;
      const psiDelta = previous ? Number((latest.psi - previous.psi).toFixed(4)) : 0;
      const direction = !previous
        ? 'BASELINE'
        : (psiDelta > 0.02 ? 'WORSENING' : (psiDelta < -0.02 ? 'IMPROVING' : 'STABLE'));
      return {
        symbol: sym,
        featureName: feat,
        latestPsi: latest.psi,
        previousPsi: previous ? previous.psi : null,
        psiDelta,
        trendDirection: direction,
        latestSeverity: latest.severity,
        observations: series.length,
      };
    })
    .sort((a, b) => b.latestPsi - a.latestPsi)
    .slice(0, 25);

  return {
    status: 'SUCCESS',
    monitoringStatus: 'ACTIVE_PERSISTED',
    pendingMigration,
    totalHistoricalRecords: records.length,
    baselineSource: mlLiveStatus?.baseline_source || 'EMPIRICAL_PER_REQUEST',
    thresholds: mlLiveStatus?.thresholds || resolveDriftThresholds(),
    perStockSummary,
    perModelSummary,
    trends,
    liveFeatureSnapshot: mlLiveStatus?.drift_telemetry || {},
  };
}

export default {
  resolveDriftThresholds,
  partitionCandlesForDriftEvaluation,
  extractFeatureColumns,
  evaluateStockFeatureDrift,
  getDriftMonitoringReport,
};
