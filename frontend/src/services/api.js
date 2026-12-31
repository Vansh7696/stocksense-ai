import axios from 'axios';

let inMemoryCsrfToken = null;
let refreshPromise = null;
const authFailureListeners = new Set();

export function setCsrfToken(token) {
  inMemoryCsrfToken = token;
}

export function getCsrfToken() {
  return inMemoryCsrfToken;
}

export function onAuthFailure(callback) {
  authFailureListeners.add(callback);
  return () => authFailureListeners.delete(callback);
}

function notifyAuthFailure(error) {
  authFailureListeners.forEach((cb) => {
    try {
      cb(error);
    } catch (e) {
      console.error('Error in auth failure listener:', e);
    }
  });
}

const api = axios.create({
  baseURL: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '/api',
  timeout: 15000,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor: attach in-memory CSRF token and client correlation ID
api.interceptors.request.use((config) => {
  const method = config.method?.toLowerCase();
  if (['post', 'put', 'patch', 'delete'].includes(method) && inMemoryCsrfToken) {
    config.headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }
  // Attach unique correlation ID to every outgoing request for distributed tracing
  if (!config.headers['X-Correlation-ID']) {
    const correlationId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `req_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    config.headers['X-Correlation-ID'] = correlationId;
  }
  return config;
});

// Response interceptor: single-flight refresh mutex and error normalization
api.interceptors.response.use(
  (response) => response.data,
  async (error) => {
    const originalRequest = error.config;
    const status = error.response?.status;
    const url = originalRequest?.url || '';

    // Bypass refresh logic for auth-specific endpoints to prevent recursion loops
    const isAuthEndpoint =
      url.includes('/auth/login') ||
      url.includes('/auth/register') ||
      url.includes('/auth/refresh') ||
      url.includes('/auth/csrf');

    if (status === 401 && !originalRequest?._retry && !isAuthEndpoint) {
      originalRequest._retry = true;

      try {
        if (!refreshPromise) {
          // Single-flight refresh invocation
          refreshPromise = api.post('/auth/refresh').finally(() => {
            refreshPromise = null;
          });
        }
        await refreshPromise;
        return api(originalRequest);
      } catch (refreshErr) {
        notifyAuthFailure(refreshErr);
        const formatted = {
          message: error.response?.data?.error?.message || 'Session expired. Please log in again.',
          code: error.response?.data?.error?.code || 'UNAUTHORIZED',
          status: 401,
          details: error.response?.data?.error?.details || null,
        };
        return Promise.reject(formatted);
      }
    }

    if (axios.isCancel(error) || error.code === 'ERR_CANCELED' || error.name === 'CanceledError') {
      const formattedCanceled = {
        message: 'Request canceled',
        code: 'ERR_CANCELED',
        status: 0,
        isCanceled: true,
      };
      return Promise.reject(formattedCanceled);
    }

    const formattedError = {
      message: error.response?.data?.error?.message || error.message || 'An unexpected error occurred',
      code: error.response?.data?.error?.code || 'NETWORK_ERROR',
      status: error.response?.status || 500,
      details: error.response?.data?.error?.details || null,
    };
    return Promise.reject(formattedError);
  }
);

// -------------------------------------------------------------
// Authentication Endpoints
// -------------------------------------------------------------

export async function getCsrfTokenApi() {
  return api.get('/auth/csrf');
}

export async function loginApi(credentials) {
  return api.post('/auth/login', credentials);
}

export async function registerApi(data) {
  return api.post('/auth/register', data);
}

export async function logoutApi() {
  return api.post('/auth/logout');
}

export async function getMeApi() {
  return api.get('/auth/me');
}

export async function refreshApi() {
  return api.post('/auth/refresh');
}

// -------------------------------------------------------------
// Watchlist Endpoints (Phase 4B API)
// -------------------------------------------------------------

export async function getWatchlistsApi() {
  return api.get('/watchlists');
}

export async function getWatchlistByIdApi(id) {
  return api.get(`/watchlists/${encodeURIComponent(id)}`);
}

export async function createWatchlistApi(data) {
  return api.post('/watchlists', data);
}

export async function renameWatchlistApi(id, data) {
  return api.put(`/watchlists/${encodeURIComponent(id)}`, data);
}

export async function deleteWatchlistApi(id) {
  return api.delete(`/watchlists/${encodeURIComponent(id)}`);
}

export async function addStockToWatchlistApi(watchlistId, data) {
  return api.post(`/watchlists/${encodeURIComponent(watchlistId)}/items`, data);
}

export async function removeStockFromWatchlistApi(watchlistId, stockId) {
  return api.delete(`/watchlists/${encodeURIComponent(watchlistId)}/items/${encodeURIComponent(stockId)}`);
}

export async function syncWatchlistApi(items) {
  return api.post('/watchlists/sync', { items });
}

// -------------------------------------------------------------
// Stock Alerts Endpoints (Phase 4B API)
// -------------------------------------------------------------

export async function getAlertsApi() {
  return api.get('/alerts');
}

export async function getAlertByIdApi(id) {
  return api.get(`/alerts/${encodeURIComponent(id)}`);
}

export async function createAlertApi(data) {
  return api.post('/alerts', data);
}

export async function updateAlertApi(id, data) {
  return api.patch(`/alerts/${encodeURIComponent(id)}`, data);
}

export async function deleteAlertApi(id) {
  return api.delete(`/alerts/${encodeURIComponent(id)}`);
}

// -------------------------------------------------------------
// Market Data & Stock Catalogue Endpoints
// -------------------------------------------------------------

/**
 * Fetch paginated stock catalogue with optional filters and sorting.
 */
export async function getStocks(params = {}) {
  return api.get('/stocks', { params });
}

/**
 * Fast typeahead search for stock symbols and company names.
 */
export async function searchStocks(query, limit = 10) {
  return api.get('/stocks/search', { params: { q: query, limit } });
}

/**
 * Retrieve comprehensive stock detail by UUID, instrumentToken, or symbol.
 */
export async function getStockById(id, params = {}) {
  return api.get(`/stocks/${encodeURIComponent(id)}`, { params });
}

/**
 * Shared stock-scoped subresource request helper to prevent duplicated endpoint logic.
 *
 * @param {string} id Stock UUID, instrumentToken, or symbol.
 * @param {string} subresource Sub-route path (e.g. "prices", "indicators", "features").
 * @param {Object} [params] Query parameters.
 * @param {Object} [options] Axios request options (e.g. AbortController signal).
 */
async function fetchStockSubresource(id, subresource, params = {}, options = {}) {
  return api.get(`/stocks/${encodeURIComponent(id)}/${subresource}`, {
    params,
    ...options,
  });
}

/**
 * Retrieve historical OHLCV candlestick data for a stock.
 */
export async function getStockPrices(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'prices', params, options);
}

/**
 * Retrieve computed technical indicators (SMA, EMA, RSI, MACD, BB, ATR, Returns, Volatility, RVOL).
 *
 * @param {string} id Stock UUID, instrumentToken, or symbol.
 * @param {Object} [params] Query parameters (exchange, interval, limit).
 * @param {Object} [options] Request options (e.g. signal for AbortController).
 */
export async function getStockIndicators(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'indicators', params, options);
}

/**
 * Retrieve engineered ML feature matrix derived from historical OHLCV candles.
 *
 * @param {string} id Stock UUID, instrumentToken, or symbol.
 * @param {Object} [params] Query parameters (exchange, interval, limit, dropNa).
 * @param {Object} [options] Request options (e.g. signal for AbortController).
 */
export async function getStockFeatures(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'features', params, options);
}

/**
 * Fetch platform market overview aggregate with verified statistics and Upstox provider status.
 */
export async function getMarketOverview() {
  return api.get('/market/overview');
}

/**
 * Fetch list of verified indices in the database (e.g. NIFTY 50, SENSEX).
 */
export async function getMarketIndices() {
  return api.get('/market/indices');
}

// -------------------------------------------------------------
// Quantitative Model Prediction Endpoints (Milestone 5C.6.1 / 5C.6.2)
// -------------------------------------------------------------

/**
 * Retrieve multi-horizon quantitative ML predictions for a stock.
 *
 * @param {string} id Stock UUID, instrumentToken, or symbol.
 * @param {Object} [params] Query parameters (exchange, horizon).
 * @param {Object} [options] Request options (e.g. signal for AbortController).
 */
export async function getStockPredictions(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'predictions', params, options);
}

/**
 * Retrieve active champion prediction models manifest from the ML registry.
 *
 * @param {Object} [options] Request options (e.g. signal for AbortController).
 */
export async function getActiveModelChampions(options = {}) {
  return api.get('/stocks/predictions/models', options);
}

// -------------------------------------------------------------
// Market Sentiment & Multi-Factor Intelligence (Phase 5C.9)
// -------------------------------------------------------------

/**
 * Retrieve market news sentiment intelligence and multi-factor fusion metrics for a stock.
 *
 * @param {string} id Stock UUID, instrumentToken, or symbol.
 * @param {Object} [params] Query parameters (exchange, horizon).
 * @param {Object} [options] Request options (e.g. signal for AbortController).
 */
export async function getStockSentiment(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'sentiment', params, options);
}

// -------------------------------------------------------------
// Technical Analysis & Pattern Recognition (Phase 5C.10)
// -------------------------------------------------------------

/**
 * Retrieve candlestick patterns, S/R zones, and breakout momentum signals for a stock.
 *
 * @param {string} id Stock UUID, instrumentToken, or symbol.
 * @param {Object} [params] Query parameters (exchange, interval).
 * @param {Object} [options] Request options (e.g. signal for AbortController).
 */
export async function getStockPatterns(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'patterns', params, options);
}

// -------------------------------------------------------------
// Phase 2 Milestone 1: Settings, Upstox OAuth, Sessions & Admin Telemetry
// -------------------------------------------------------------

/**
 * Returns the browser navigation URL to start Upstox OAuth V3 authorization.
 */
export function getUpstoxStartUrl() {
  const base = String(api.defaults.baseURL || '/api').replace(/\/+$/, '');
  return `${base}/auth/upstox/start`;
}

export async function getUpstoxStatusApi() {
  return api.get('/auth/upstox/status');
}

export async function disconnectUpstoxApi() {
  return api.post('/auth/upstox/disconnect');
}

export async function getUserSessionsApi() {
  return api.get('/auth/sessions');
}

export async function revokeUserSessionApi(sessionId) {
  return api.delete(`/auth/sessions/${encodeURIComponent(sessionId)}`);
}

export async function getAdminDriftTelemetryApi() {
  return api.get('/admin/monitoring/drift');
}

export async function getAdminSystemSummaryApi() {
  return api.get('/admin/system/summary');
}

// -------------------------------------------------------------
// Phase 2 Milestone 2: Unified Explainable Recommendations
// -------------------------------------------------------------

export async function getRecommendationsApi(params = {}, options = {}) {
  return api.get('/recommendations', { params, ...options });
}

export async function getStockRecommendationApi(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'recommendation', params, options);
}

export async function generateStockRecommendationApi(stockId, payload = {}) {
  return api.post(`/recommendations/${encodeURIComponent(stockId)}/generate`, payload);
}

// -------------------------------------------------------------
// Phase 2 Milestone 3: Causal Strategy Backtesting Engine
// -------------------------------------------------------------

export async function runBacktestApi(payload) {
  return api.post('/backtesting/run', payload);
}

export async function getBacktestRunsApi(limit = 25) {
  return api.get('/backtesting/runs', { params: { limit } });
}

export async function getBacktestRunByIdApi(runId) {
  return api.get(`/backtesting/runs/${encodeURIComponent(runId)}`);
}

// -------------------------------------------------------------
// Phase 2 Milestone 4: Fundamentals, Corporate Actions & Live News
// -------------------------------------------------------------

export async function getNewsFeedApi(params = {}, options = {}) {
  return api.get('/news', { params, ...options });
}

export async function syncNewsFeedsApi(force = false) {
  return api.post('/news/sync', { force });
}

export async function getStockFundamentalsApi(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'fundamentals', params, options);
}

export async function getStockCorporateActionsApi(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'corporate-actions', params, options);
}

// -------------------------------------------------------------
// Phase 2 Milestone 5: Alert Notification Center
// -------------------------------------------------------------

export async function getAlertNotificationsApi(params = {}) {
  return api.get('/alerts/notifications', { params });
}

export async function markNotificationReadApi(notificationId) {
  return api.patch(`/alerts/notifications/${encodeURIComponent(notificationId)}/read`);
}

export async function markAllNotificationsReadApi() {
  return api.post('/alerts/notifications/read-all');
}

// -------------------------------------------------------------
// Phase 3 Milestone 1: Data Intelligence, Quality & Drift Monitoring
// -------------------------------------------------------------

export async function getMonitoringSummaryApi() {
  return api.get('/monitoring/summary');
}

export async function getDriftReportApi(params = {}) {
  return api.get('/monitoring/drift', { params });
}

export async function getDataQualityReportApi(params = {}) {
  return api.get('/monitoring/quality', { params });
}

export async function getMonitoringIngestionApi(params = {}) {
  return api.get('/monitoring/ingestion', { params });
}

export async function runDriftEvaluationApi(payload = {}) {
  return api.post('/admin/monitoring/drift/evaluate', payload);
}

export async function runDataQualityAuditApi(payload = {}) {
  return api.post('/admin/monitoring/quality/run', payload);
}

export async function getAdminIngestionTelemetryApi(params = {}) {
  return api.get('/admin/monitoring/ingestion', { params });
}

export async function syncFundamentalsApi(force = false) {
  return api.post('/admin/fundamentals/sync', { force });
}

// -------------------------------------------------------------
// Phase 3 Milestone 2: Contextual Sentiment & Grounded Retrieval
// -------------------------------------------------------------

export async function searchNewsApi(params = {}, options = {}) {
  return api.get('/news/search', { params, ...options });
}

export async function getStockEvidenceApi(id, params = {}, options = {}) {
  return fetchStockSubresource(id, 'evidence', params, options);
}

export async function getRetrievalTelemetryApi() {
  return api.get('/monitoring/retrieval');
}

export async function recomputeContextualSentimentApi(payload = {}) {
  return api.post('/admin/news/recompute-sentiment', payload);
}

// -------------------------------------------------------------
// Phase 3 Milestone 3 & 4: AI Financial Research Assistant
// -------------------------------------------------------------

export async function createAssistantConversationApi(payload = {}) {
  return api.post('/assistant/conversations', payload);
}

export async function listAssistantConversationsApi(params = {}, options = {}) {
  return api.get('/assistant/conversations', { params, ...options });
}

export async function getAssistantConversationByIdApi(id, params = {}, options = {}) {
  return api.get(`/assistant/conversations/${encodeURIComponent(id)}`, { params, ...options });
}

export async function updateAssistantConversationApi(id, payload = {}) {
  return api.patch(`/assistant/conversations/${encodeURIComponent(id)}`, payload);
}

export async function deleteAssistantConversationApi(id) {
  return api.delete(`/assistant/conversations/${encodeURIComponent(id)}`);
}

export async function sendAssistantMessageApi(id, payload = {}, options = {}) {
  return api.post(`/assistant/conversations/${encodeURIComponent(id)}/messages`, payload, {
    timeout: 30000,
    ...options,
  });
}

export async function getAssistantMonitoringApi() {
  return api.get('/monitoring/assistant');
}

// -------------------------------------------------------------
// Phase 4: Portfolio Management, Analytics, Risk & Paper Trading
// -------------------------------------------------------------

export async function listPortfoliosApi(includeArchived = false) {
  return api.get('/portfolios', {
    params: includeArchived ? { includeArchived: 'true' } : {},
  });
}

export async function getPortfolioByIdApi(id) {
  return api.get(`/portfolios/${encodeURIComponent(id)}`);
}

export async function createPortfolioApi(payload) {
  return api.post('/portfolios', payload);
}

export async function updatePortfolioApi(id, payload) {
  return api.patch(`/portfolios/${encodeURIComponent(id)}`, payload);
}

export async function archivePortfolioApi(id) {
  return api.delete(`/portfolios/${encodeURIComponent(id)}`);
}

export async function restorePortfolioApi(id, payload = {}) {
  return api.post(`/portfolios/${encodeURIComponent(id)}/restore`, payload);
}

export async function addManualHoldingApi(portfolioId, payload) {
  return api.post(`/portfolios/${encodeURIComponent(portfolioId)}/holdings`, payload);
}

export async function updateManualHoldingApi(portfolioId, holdingId, payload) {
  return api.patch(
    `/portfolios/${encodeURIComponent(portfolioId)}/holdings/${encodeURIComponent(holdingId)}`,
    payload
  );
}

export async function removeManualHoldingApi(portfolioId, holdingId) {
  return api.delete(
    `/portfolios/${encodeURIComponent(portfolioId)}/holdings/${encodeURIComponent(holdingId)}`
  );
}

export async function adjustVirtualCashApi(portfolioId, payload) {
  return api.post(`/portfolios/${encodeURIComponent(portfolioId)}/cash`, payload);
}

export async function getPortfolioAnalyticsApi(portfolioId, range = '3M') {
  return api.get(`/portfolios/${encodeURIComponent(portfolioId)}/analytics`, {
    params: { range },
  });
}

export async function getPortfolioRiskApi(portfolioId, range = '1Y') {
  return api.get(`/portfolios/${encodeURIComponent(portfolioId)}/risk`, {
    params: { range },
  });
}

export async function executePaperOrderApi(payload, idempotencyKey = null) {
  const headers = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {};
  return api.post('/paper-trading/orders', payload, { headers });
}

export async function listPaperOrdersApi(params = {}) {
  return api.get('/paper-trading/orders', { params });
}

export async function listVirtualCashLedgerApi(params = {}) {
  return api.get('/paper-trading/ledger', { params });
}

export default api;
