/**
 * StockSense AI — ML Service Client
 * Node.js HTTP client interface to the Python FastAPI Machine Learning microservice.
 * Handles health probes, technical indicator computation, feature extraction,
 * directional inference, sentiment analysis, and pattern recognition RPCs.
 */

import axios from 'axios';
import { config } from '../config/index.js';
import { AppError } from '../middleware/errorHandler.js';
import metricsRegistry from './metrics.service.js';

export class MLServiceClient {
  /**
   * @param {Object} [options]
   * @param {string} [options.baseUrl] Base URL of the ML microservice
   * @param {Object} [options.httpClient] Injected axios instance or mock
   * @param {number} [options.timeout] Request timeout in milliseconds
   * @param {number} [options.healthTimeout] Health probe timeout in milliseconds
   */
  constructor(options = {}) {
    const rawBaseUrl = options.baseUrl || config.mlService.url || 'http://localhost:8000';
    this.baseUrl = String(rawBaseUrl).replace(/\/+$/, '');
    this.httpClient = options.httpClient || axios;
    this.timeout = options.timeout || config.mlService.timeoutMs || 5000;
    this.healthTimeout = options.healthTimeout || config.mlService.healthTimeoutMs || 1500;
  }

  /**
   * Formats database candle records into the schema required by the ML service.
   *
   * @param {Array<Object>} candles
   * @returns {Array<Object>}
   */
  formatCandlesForML(candles) {
    if (!Array.isArray(candles)) return [];
    return candles.map((c) => ({
      timestamp: c.timestamp instanceof Date ? c.timestamp.toISOString() : String(c.timestamp),
      open: parseFloat(c.open),
      high: parseFloat(c.high),
      low: parseFloat(c.low),
      close: parseFloat(c.close),
      volume: parseFloat(c.volume.toString()),
    }));
  }

  /**
   * Shared transport wrapper handling correlation ID forwarding, metrics recording,
   * timeout mapping (504), service-unavailable mapping (503), and HTTP error propagation.
   *
   * @private
   */
  async _request({
    method = 'POST',
    path,
    metricEndpoint = path,
    data = undefined,
    timeout = this.timeout,
    correlationId = undefined,
    extraHeaders = {},
    httpErrorPrefix = 'ML service error',
    httpErrorCode = 'ML_SERVICE_ERROR',
    unavailableMessage = undefined,
    communicationLabel = 'ML service',
  }) {
    const url = `${this.baseUrl}${path}`;
    const headers = {
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      ...(correlationId ? { 'X-Correlation-ID': correlationId } : {}),
      ...extraHeaders,
    };
    const requestConfig = { timeout, headers };
    const startTime = process.hrtime.bigint();

    try {
      const response = method === 'GET'
        ? await this.httpClient.get(url, requestConfig)
        : await this.httpClient.post(url, data, requestConfig);

      const durationSeconds = Number(process.hrtime.bigint() - startTime) / 1e9;
      metricsRegistry.recordMlCall(metricEndpoint, 'success', durationSeconds);
      return response;
    } catch (err) {
      const durationSeconds = Number(process.hrtime.bigint() - startTime) / 1e9;
      const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT' || Boolean(err.message?.includes('timeout'));
      const isUnavailable = err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND';
      const metricStatus = isTimeout ? 'timeout' : (isUnavailable ? 'unavailable' : 'error');
      metricsRegistry.recordMlCall(metricEndpoint, metricStatus, durationSeconds);

      if (err.response) {
        const detail = err.response.data?.detail || err.message;
        const formattedDetail = typeof detail === 'object' ? JSON.stringify(detail) : detail;
        throw new AppError(`${httpErrorPrefix}: ${formattedDetail}`, err.response.status || 500, httpErrorCode);
      }
      if (isUnavailable) {
        throw new AppError(
          unavailableMessage || `Machine learning microservice is unavailable at ${this.baseUrl}.`,
          503,
          'ML_SERVICE_UNAVAILABLE'
        );
      }
      if (isTimeout) {
        throw new AppError(
          `Machine learning microservice timed out after ${timeout}ms.`,
          504,
          'ML_SERVICE_TIMEOUT'
        );
      }
      throw new AppError(
        `Failed to communicate with ${communicationLabel}: ${err.message}`,
        502,
        'ML_SERVICE_COMMUNICATION_ERROR'
      );
    }
  }

  /**
   * Probes Python FastAPI GET /api/health with a short bounded timeout.
   *
   * @param {Object} [options]
   * @param {string} [options.correlationId]
   * @param {number} [options.timeout]
   * @returns {Promise<{reachable: boolean, status: string|null, ready: boolean, data: Object|null, error: string|null}>}
   */
  async checkHealth(options = {}) {
    const effectiveTimeout = options.timeout || this.healthTimeout;
    try {
      const response = await this._request({
        method: 'GET',
        path: '/api/health',
        timeout: effectiveTimeout,
        correlationId: options.correlationId,
        extraHeaders: { Connection: 'close' },
        httpErrorPrefix: 'ML health probe error',
        httpErrorCode: 'ML_HEALTH_ERROR',
      });
      const payload = response.data || null;
      const reachable = response.status === 200 && payload?.status === 'UP';
      return {
        reachable,
        status: payload?.status || null,
        ready: Boolean(payload?.ready),
        data: payload,
        error: reachable ? null : `Unexpected ML health response (status=${response.status})`,
      };
    } catch (err) {
      return {
        reachable: false,
        status: null,
        ready: false,
        data: null,
        error: err.message,
      };
    }
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/indicators/compute
   */
  async computeIndicators(symbol, candles, indicatorConfig = {}, options = {}) {
    if (!candles || candles.length === 0) {
      throw new AppError('Candles array cannot be empty for indicator calculation.', 400, 'EMPTY_CANDLES');
    }

    const response = await this._request({
      method: 'POST',
      path: '/api/indicators/compute',
      data: {
        symbol: symbol || 'UNKNOWN',
        candles: this.formatCandlesForML(candles),
        config: indicatorConfig,
      },
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML service calculation error',
      httpErrorCode: 'ML_CALCULATION_ERROR',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/features/engineer
   */
  async engineerFeatures(symbol, candles, dropNa = false, indicatorConfig = {}, options = {}) {
    if (!candles || candles.length === 0) {
      throw new AppError('Candles array cannot be empty for feature extraction.', 400, 'EMPTY_CANDLES');
    }

    const response = await this._request({
      method: 'POST',
      path: '/api/features/engineer',
      data: {
        symbol: symbol || 'UNKNOWN',
        candles: this.formatCandlesForML(candles),
        drop_na: dropNa,
        config: indicatorConfig,
      },
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML feature extraction error',
      httpErrorCode: 'ML_FEATURE_ERROR',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/predict
   */
  async predict(symbol, options = {}) {
    const horizon = options.horizon || 1;
    if (![1, 3, 5].includes(horizon)) {
      throw new AppError('Horizon must be 1, 3, or 5 trading days.', 400, 'INVALID_HORIZON');
    }

    const payload = {
      symbol: symbol || 'UNKNOWN',
      horizon,
    };

    if (options.candles && options.candles.length > 0) {
      payload.candles = this.formatCandlesForML(options.candles);
    } else if (options.features && Object.keys(options.features).length > 0) {
      payload.features = options.features;
    } else {
      throw new AppError('Either candles (>= 200) or precomputed features must be provided for inference.', 400, 'MISSING_INFERENCE_INPUT');
    }

    if (options.modelOverrideId) {
      payload.model_override_id = options.modelOverrideId;
    }

    const response = await this._request({
      method: 'POST',
      path: '/api/predict',
      data: payload,
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML prediction error',
      httpErrorCode: 'ML_PREDICTION_ERROR',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/predict/multi-horizon
   */
  async predictMultiHorizon(symbol, options = {}) {
    const payload = {
      symbol: symbol || 'UNKNOWN',
    };

    if (options.candles && options.candles.length > 0) {
      payload.candles = this.formatCandlesForML(options.candles);
    } else if (options.features && Object.keys(options.features).length > 0) {
      payload.features = options.features;
    } else {
      throw new AppError('Either candles (>= 200) or precomputed features must be provided for multi-horizon inference.', 400, 'MISSING_INFERENCE_INPUT');
    }

    const response = await this._request({
      method: 'POST',
      path: '/api/predict/multi-horizon',
      data: payload,
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML multi-horizon prediction error',
      httpErrorCode: 'ML_PREDICTION_ERROR',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint GET /api/models/active
   */
  async getActiveModels(options = {}) {
    const response = await this._request({
      method: 'GET',
      path: '/api/models/active',
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML model registry error',
      httpErrorCode: 'ML_REGISTRY_ERROR',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint GET /api/sentiment/summary/{symbol}
   */
  async getSentimentSummary(symbol, options = {}) {
    const encoded = encodeURIComponent(symbol.toUpperCase());
    const response = await this._request({
      method: 'GET',
      path: `/api/sentiment/summary/${encoded}`,
      metricEndpoint: '/api/sentiment/summary/:symbol',
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML sentiment service error',
      httpErrorCode: 'ML_SENTIMENT_ERROR',
      unavailableMessage: `ML sentiment service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML sentiment service',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/sentiment/fuse
   */
  async fusePredictionWithSentiment(payload, options = {}) {
    const response = await this._request({
      method: 'POST',
      path: '/api/sentiment/fuse',
      data: payload,
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML fusion error',
      httpErrorCode: 'ML_FUSION_ERROR',
      unavailableMessage: `ML service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML fusion service',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/sentiment/analyze
   */
  async analyzeSentiment(symbol, headlines = [], options = {}) {
    const response = await this._request({
      method: 'POST',
      path: '/api/sentiment/analyze',
      data: {
        symbol: String(symbol || 'UNKNOWN').toUpperCase(),
        headlines,
      },
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML sentiment analysis error',
      httpErrorCode: 'ML_SENTIMENT_ERROR',
      unavailableMessage: `ML sentiment service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML sentiment service',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint GET /api/monitoring/drift/status
   */
  async getDriftStatus(options = {}) {
    const response = await this._request({
      method: 'GET',
      path: '/api/monitoring/drift/status',
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML monitoring error',
      httpErrorCode: 'ML_MONITORING_ERROR',
      unavailableMessage: `ML monitoring service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML monitoring service',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/monitoring/drift/analyze
   */
  async analyzeFeatureDrift(payload, options = {}) {
    const response = await this._request({
      method: 'POST',
      path: '/api/monitoring/drift/analyze',
      data: payload,
      timeout: options.timeout || Math.max(this.timeout, 10000),
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML drift analysis error',
      httpErrorCode: 'ML_DRIFT_ANALYSIS_ERROR',
      unavailableMessage: `ML monitoring service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML monitoring service',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/monitoring/drift/calibrate
   */
  async calibrateDriftBaselines(payload, options = {}) {
    const response = await this._request({
      method: 'POST',
      path: '/api/monitoring/drift/calibrate',
      data: payload,
      timeout: options.timeout || Math.max(this.timeout, 10000),
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML drift calibration error',
      httpErrorCode: 'ML_DRIFT_CALIBRATION_ERROR',
      unavailableMessage: `ML monitoring service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML monitoring service',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/patterns/analyze
   */
  async analyzeTechnicalPatterns(candles, symbol = 'UNKNOWN', options = {}) {
    const response = await this._request({
      method: 'POST',
      path: '/api/patterns/analyze',
      data: {
        candles: this.formatCandlesForML(candles),
        symbol,
      },
      timeout: options.timeout || this.timeout,
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML technical pattern analysis error',
      httpErrorCode: 'ML_PATTERN_ERROR',
      unavailableMessage: `ML pattern service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML pattern service',
    });
    return response.data;
  }

  /**
   * Invokes Python FastAPI endpoint POST /api/backtesting/run
   */
  async runBacktest(payload, options = {}) {
    const response = await this._request({
      method: 'POST',
      path: '/api/backtesting/run',
      data: {
        symbol: payload.symbol,
        strategy: payload.strategy,
        candles: this.formatCandlesForML(payload.candles),
        benchmark_candles:
          Array.isArray(payload.benchmarkCandles) && payload.benchmarkCandles.length > 0
            ? this.formatCandlesForML(payload.benchmarkCandles)
            : null,
        benchmark_symbol: payload.benchmarkSymbol || 'NIFTY 50',
        initial_capital: payload.initialCapital,
        position_size_pct: payload.positionSizePct,
        slippage_bps: payload.slippageBps,
        brokerage_bps: payload.brokerageBps,
        stt_bps: payload.sttBps,
        stop_loss_pct: payload.stopLossPct,
        take_profit_pct: payload.takeProfitPct,
        params: payload.params || {},
      },
      timeout: options.timeout || Math.max(this.timeout, 15000),
      correlationId: options.correlationId,
      httpErrorPrefix: 'ML backtesting error',
      httpErrorCode: 'ML_BACKTESTING_ERROR',
      unavailableMessage: `ML backtesting service is unavailable at ${this.baseUrl}.`,
      communicationLabel: 'ML backtesting service',
    });
    return response.data;
  }
}

export default new MLServiceClient();
