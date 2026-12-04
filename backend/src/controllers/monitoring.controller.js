/**
 * StockSense AI — Phase 3 Milestone 1: Monitoring & Data Intelligence Controller
 */

import featureDriftService from '../services/monitoring/featureDrift.service.js';
import dataQualityService from '../services/monitoring/dataQuality.service.js';
import ingestionMonitorService from '../services/monitoring/ingestionMonitor.service.js';
import fundamentalsService from '../services/fundamentals.service.js';
import newsService from '../services/news.service.js';
import { getIntelligenceTelemetrySnapshot } from '../services/retrieval/groundedRetrieval.service.js';
import { createLlmAdapter } from '../services/retrieval/llmAdapter.js';
import { getAssistantTelemetrySnapshot } from '../services/assistant/assistant.service.js';
import prisma from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';

export async function getMonitoringSummary(req, res, next) {
  try {
    const [drift, quality, fundamentalsFreshness, newsFreshness, ingestion, assistant] = await Promise.all([
      featureDriftService.getDriftMonitoringReport({
        limit: 200,
        correlationId: req.correlationId,
      }),
      dataQualityService.getLatestDataQualityStatus({}),
      fundamentalsService.getFundamentalsFreshnessSummary(),
      newsService.getNewsFreshnessSummary(),
      ingestionMonitorService.getIngestionHistoryAndFailedJobs({ limit: 15 }),
      getAssistantTelemetrySnapshot(),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        drift: {
          monitoringStatus: drift.monitoringStatus,
          baselineSource: drift.baselineSource,
          pendingMigration: drift.pendingMigration,
          perStockCount: drift.perStockSummary.length,
          perModelCount: drift.perModelSummary.length,
          perStockSummary: drift.perStockSummary,
          perModelSummary: drift.perModelSummary,
        },
        dataQuality: {
          overallStatus: quality.overallStatus,
          source: quality.source,
          pendingMigration: quality.pendingMigration,
          stocksAudited: quality.stocksAudited,
          healthyCount: quality.healthyCount,
          warningCount: quality.warningCount,
          criticalCount: quality.criticalCount,
          checkedAt: quality.checkedAt,
        },
        freshness: {
          fundamentals: fundamentalsFreshness,
          news: newsFreshness,
        },
        ingestion: {
          recentLogsCount: ingestion.totalLogsReturned,
          failedJobsCount: ingestion.failedJobsCount,
          recentLogs: ingestion.ingestionLogs.slice(0, 5),
        },
        intelligence: {
          ...getIntelligenceTelemetrySnapshot(),
          llmAdapter: createLlmAdapter().getStatus(),
        },
        assistant,
      },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getDriftReport(req, res, next) {
  try {
    const { symbol, modelId, limit } = req.query;
    const report = await featureDriftService.getDriftMonitoringReport({
      symbol: symbol || null,
      modelId: modelId || null,
      limit: limit ? Number(limit) : 200,
      correlationId: req.correlationId,
    });

    return res.status(200).json({
      success: true,
      data: report,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function evaluateDrift(req, res, next) {
  try {
    const {
      symbol,
      symbols,
      exchange = 'NSE',
      modelId = null,
      horizon = null,
      thresholds = {},
    } = req.body || {};

    let targetSymbols = [];
    if (symbol) {
      targetSymbols = [String(symbol).trim().toUpperCase()];
    } else if (Array.isArray(symbols) && symbols.length > 0) {
      targetSymbols = symbols.slice(0, 10).map((s) => String(s).trim().toUpperCase());
    } else {
      const defaults = await prisma.stock.findMany({
        where: {
          isActive: true,
          instrumentType: 'EQUITY',
          exchange: { code: String(exchange).toUpperCase() },
        },
        orderBy: { symbol: 'asc' },
        take: 5,
        select: { symbol: true },
      });
      targetSymbols = defaults.map((s) => s.symbol);
    }

    if (targetSymbols.length === 0) {
      throw new AppError('No active stocks found for drift evaluation.', 404, 'NO_STOCKS_FOUND');
    }

    const evaluations = [];
    for (const sym of targetSymbols) {
      const result = await featureDriftService.evaluateStockFeatureDrift({
        symbol: sym,
        exchange,
        modelId,
        horizon,
        thresholds,
        correlationId: req.correlationId,
      });
      evaluations.push(result);
    }

    return res.status(200).json({
      success: true,
      data: targetSymbols.length === 1 && symbol ? evaluations[0] : {
        evaluatedCount: evaluations.length,
        evaluations,
      },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getDataQualityReport(req, res, next) {
  try {
    const { symbol, interval = '1D' } = req.query;
    const report = await dataQualityService.getLatestDataQualityStatus({
      symbol: symbol || null,
      interval: String(interval || '1D'),
    });

    return res.status(200).json({
      success: true,
      data: report,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function runDataQualityAuditHandler(req, res, next) {
  try {
    const { symbols = null, exchange = 'NSE', interval = '1D', persist = true } = req.body || {};
    const result = await dataQualityService.runDataQualityAudit({
      symbols: Array.isArray(symbols) && symbols.length > 0 ? symbols.slice(0, 25) : null,
      exchange: String(exchange || 'NSE').toUpperCase(),
      interval: String(interval || '1D'),
      persist: persist !== false,
    });

    return res.status(200).json({
      success: true,
      data: result,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getIngestionTelemetry(req, res, next) {
  try {
    const { operation, status, limit } = req.query;
    const telemetry = await ingestionMonitorService.getIngestionHistoryAndFailedJobs({
      operation: operation || null,
      status: status || null,
      limit: limit ? Number(limit) : 50,
    });

    return res.status(200).json({
      success: true,
      data: telemetry,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function syncFundamentalsHandler(req, res, next) {
  try {
    const force = req.body?.force === true || req.query.force === 'true';
    const result = await fundamentalsService.syncConfiguredFundamentals({
      force,
      correlationId: req.correlationId,
    });

    return res.status(200).json({
      success: true,
      data: result,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getRetrievalTelemetry(req, res, next) {
  try {
    return res.status(200).json({
      success: true,
      data: {
        ...getIntelligenceTelemetrySnapshot(),
        llmAdapter: createLlmAdapter().getStatus(),
        checkedAt: new Date().toISOString(),
      },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function recomputeSentimentHandler(req, res, next) {
  try {
    const force = req.body?.force === true || req.query.force === 'true';
    const batchSize = req.body?.batchSize ? Number(req.body.batchSize) : 50;
    const result = await newsService.recomputeStaleArticleSentiments({ batchSize, force });

    return res.status(200).json({
      success: true,
      data: result,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getAssistantTelemetry(req, res, next) {
  try {
    const snapshot = await getAssistantTelemetrySnapshot();
    return res.status(200).json({
      success: true,
      data: {
        ...snapshot,
        checkedAt: new Date().toISOString(),
      },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export default {
  getMonitoringSummary,
  getDriftReport,
  evaluateDrift,
  getDataQualityReport,
  runDataQualityAuditHandler,
  getIngestionTelemetry,
  syncFundamentalsHandler,
  getRetrievalTelemetry,
  recomputeSentimentHandler,
  getAssistantTelemetry,
};
