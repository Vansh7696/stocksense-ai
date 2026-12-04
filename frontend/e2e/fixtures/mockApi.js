/**
 * StockSense AI — E2E Controlled API Fixtures & Route Handlers
 * Simulates backend responses for deterministic browser automation testing.
 */

export const mockUser = {
  id: 'e2e-test-user-uuid',
  email: 'playwright.tester@stocksense.ai',
  fullName: 'Playwright E2E Tester',
  role: 'USER',
};

export const mockStockReliance = {
  id: '01931853-9bb6-74b0-a5fc-1b774b789001',
  symbol: 'RELIANCE',
  companyName: 'Reliance Industries Limited',
  exchange: { code: 'NSE', name: 'National Stock Exchange of India' },
  segment: 'EQUITY',
  instrumentType: 'EQUITY',
  isin: 'INE002A01018',
  isActive: true,
  latestCandle: {
    close: 2450.0,
    previousClose: 2435.0,
    change: 15.0,
    changePct: 0.62,
    volume: '220000',
    timestamp: '2026-07-12T09:15:00.000Z',
    dataFreshness: 'HISTORICAL_CLOSE',
    candleCompleteness: 'FINALIZED',
  },
};

export const mockIndicators = {
  stockId: '01931853-9bb6-74b0-a5fc-1b774b789001',
  symbol: 'RELIANCE',
  interval: '1D',
  hasData: true,
  totalCandles: 3,
  warmupStatus: 'INSUFFICIENT_OBSERVATIONS',
  indicators: {
    timestamps: [
      '2026-07-10T09:15:00.000Z',
      '2026-07-11T09:15:00.000Z',
      '2026-07-12T09:15:00.000Z',
    ],
    close: [2420.0, 2435.0, 2450.0],
    sma: {
      sma_20: [null, null, 2435.0],
      sma_50: [null, null, null],
      sma_200: [null, null, null],
    },
    ema: {
      ema_12: [2420.0, 2427.5, 2438.2],
      ema_26: [null, null, null],
      ema_50: [null, null, null],
    },
    rsi: [null, null, 61.4],
    macd: {
      macd_line: [null, null, 4.15],
      signal_line: [null, null, 3.2],
      histogram: [null, null, 0.95],
    },
    bollinger_bands: {
      upper: [null, null, 2465.0],
      middle: [null, null, 2435.0],
      lower: [null, null, 2405.0],
      bandwidth: [null, null, 0.0246],
    },
    atr: [null, null, 31.25],
    daily_returns_pct: [null, 0.62, 0.62],
    rolling_volatility_pct: [null, null, 14.8],
    volume_sma: [null, null, 183333],
    relative_volume: [null, null, 1.2],
  },
  latest: {
    timestamp: '2026-07-12T09:15:00.000Z',
    close: 2450.0,
    sma_20: 2435.0,
    sma_50: null,
    sma_200: null,
    ema_12: 2438.2,
    ema_26: null,
    ema_50: null,
    rsi: 61.4,
    macd_histogram: 0.95,
    atr: 31.25,
    daily_return_pct: 0.62,
    rolling_volatility_pct: 14.8,
    relative_volume: 1.2,
  },
  metadata: {
    calculation_time_ms: 4.2,
    warmup_status: 'INSUFFICIENT_OBSERVATIONS',
  },
};

export const mockPredictions = {
  symbol: 'RELIANCE',
  stockId: '01931853-9bb6-74b0-a5fc-1b774b789001',
  exchange: 'NSE',
  asOfDate: '2026-07-13',
  latestCandleTimestamp: '2026-07-12T09:15:00.000Z',
  candlesUsed: 250,
  disclaimer: 'Statutory Disclaimer: Quantitative forecasts are strictly for educational purposes.',
  totalExecutionTimeMs: 12.5,
  predictions: {
    '1': {
      horizon: 1,
      horizonLabel: '1 Trading Day (Next Session Close)',
      entryTiming: 'Next Session Open (O[t+1])',
      exitTiming: 'Target Session Close (C[t+1])',
      targetThresholdPct: 0.5,
      predictedClass: 1,
      predictedLabel: 'UP',
      confidence: 0.72,
      probabilities: { DOWN: 0.15, NEUTRAL: 0.13, UP: 0.72 },
      model: {
        modelId: 'champion-xgb-h1',
        algorithm: 'XGBoostClassifier',
        artifactSha256: 'a1b2c3d4e5f6',
        featureSchemaVersion: '1.0',
      },
      executionTimeMs: 6.2,
      attributions: [
        { feature: 'rsi_14', value: 48.5, contribution: 0.18, direction: 'UP', displayName: 'Relative Strength Index (RSI 14)', description: 'Momentum oscillator' },
        { feature: 'price_to_sma20', value: 0.015, contribution: 0.12, direction: 'UP', displayName: 'Price to 20-day SMA', description: 'Trend distance' },
      ],
    },
    '3': {
      horizon: 3,
      horizonLabel: '3 Trading Days (Multi-Session Trend)',
      entryTiming: 'Next Session Open (O[t+1])',
      exitTiming: 'Target Session Close (C[t+3])',
      targetThresholdPct: 1.0,
      predictedClass: 1,
      predictedLabel: 'UP',
      confidence: 0.68,
      probabilities: { DOWN: 0.18, NEUTRAL: 0.14, UP: 0.68 },
      model: {
        modelId: 'champion-xgb-h3',
        algorithm: 'XGBoostClassifier',
        artifactSha256: 'b2c3d4e5f6a1',
        featureSchemaVersion: '1.0',
      },
      executionTimeMs: 6.1,
      attributions: [
        { feature: 'macd_signal_ratio', value: 1.02, contribution: 0.15, direction: 'UP', displayName: 'MACD Signal Ratio', description: 'Trend momentum' },
      ],
    },
    '5': {
      horizon: 5,
      horizonLabel: '5 Trading Days (1 Calendar Week)',
      entryTiming: 'Next Session Open (O[t+1])',
      exitTiming: 'Target Session Close (C[t+5])',
      targetThresholdPct: 1.5,
      predictedClass: 0,
      predictedLabel: 'NEUTRAL',
      confidence: 0.54,
      probabilities: { DOWN: 0.23, NEUTRAL: 0.54, UP: 0.23 },
      model: {
        modelId: 'champion-rf-h5',
        algorithm: 'RandomForestClassifier',
        artifactSha256: 'c3d4e5f6a1b2',
        featureSchemaVersion: '1.0',
      },
      executionTimeMs: 5.8,
      attributions: [
        { feature: 'atr_pct', value: 0.021, contribution: 0.11, direction: 'NEUTRAL', displayName: 'ATR Volatility %', description: 'Price volatility' },
      ],
    },
  },
};

export const mockSentiment = {
  symbol: 'RELIANCE',
  overallPolarity: 0.38,
  overall_polarity: 0.38,
  overallLabel: 'BULLISH',
  overall_label: 'BULLISH',
  confidence: 0.76,
  sampleCount: 8,
  sample_count: 8,
  ratios: { bullish: 0.65, bearish: 0.10, neutral: 0.25 },
  headlines: [
    { title: 'Reliance announces strategic energy expansion', polarity: 0.65, label: 'BULLISH' },
  ],
  analyzedAtUtc: new Date().toISOString(),
  analyzed_at_utc: new Date().toISOString(),
  fusion: {
    alignment: 'CONFIRMING',
    alignmentDescription: 'Financial news sentiment confirms technical bullish stance.',
    alignment_description: 'Financial news sentiment confirms technical bullish stance.',
    fusedLabel: 'UP',
    fused_label: 'UP',
    confidence: 0.74,
  },
};

export const mockPatterns = {
  stance: 'BULLISH',
  technical_score: 0.45,
  summary: 'Constructive candlestick reversal near key support.',
  patterns: [
    { name: 'Bullish Engulfing', significance: 'HIGH', type: 'REVERSAL', detected_at: new Date().toISOString() },
  ],
  support_resistance: [
    { level_type: 'SUPPORT', level: 2420.0, strength: 3 },
    { level_type: 'RESISTANCE', level: 2510.0, strength: 2 },
  ],
  signals: [
    { type: 'BREAKOUT', direction: 'BULLISH', description: 'Breakout above 20-day moving average' },
  ],
};

export const mockCandles = [
  { timestamp: '2026-07-10T09:15:00.000Z', open: 2400.0, high: 2430.0, low: 2390.0, close: 2420.0, volume: '150000' },
  { timestamp: '2026-07-11T09:15:00.000Z', open: 2420.0, high: 2445.0, low: 2410.0, close: 2435.0, volume: '180000' },
  { timestamp: '2026-07-12T09:15:00.000Z', open: 2435.0, high: 2460.0, low: 2425.0, close: 2450.0, volume: '220000' },
];

/**
 * Sets up global API route mocks for a Playwright Page.
 */
export async function setupApiMocks(page) {
  // CSRF handshake
  await page.route('**/api/auth/csrf', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { csrfToken: 'mock-e2e-csrf-token-1234567890' } }),
    });
  });

  // Auth refresh fallback (only reached when a route intentionally mocks 401, e.g. Session Expiration test)
  await page.route('**/api/auth/refresh*', async (route) => {
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Mock session refresh expired' },
      }),
    });
  });

  // User auth me
  await page.route('**/api/auth/me', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { user: mockUser } }),
    });
  });

  // Market overview & indices
  await page.route('**/api/market/overview', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          summary: { totalActiveInstruments: 150, exchanges: { NSE: 100, BSE: 50 }, instrumentTypes: { EQUITY: 150 } },
          provider: { active: true, configured: true, authStatus: 'CONNECTED', status: 'ACTIVE', name: 'UPSTOX' },
          dataFreshness: {
            status: 'CURRENT',
            latestCandleTimestamp: '2026-07-12T09:15:00.000Z',
            latestCandleDate: '2026-07-12',
            expectedTradingDay: '2026-07-12',
            lastSyncedAt: '2026-07-12T10:30:00.000Z',
            lastSyncStatus: 'SUCCESS',
            dataSource: 'UPSTOX',
            isSynchronizing: false,
          },
          marketSnapshot: {
            breadth: { advances: 1, declines: 0, unchanged: 0, evaluatedCount: 1 },
            topGainers: [
              {
                id: mockStockReliance.id,
                symbol: 'RELIANCE',
                companyName: 'Reliance Industries Limited',
                exchange: 'NSE',
                close: 2450.0,
                change: 15.0,
                changePct: 0.62,
                timestamp: '2026-07-12T09:15:00.000Z',
                dataFreshness: 'HISTORICAL_CLOSE',
              },
            ],
            topLosers: [],
            asOfDate: '2026-07-12',
            dataFreshness: 'HISTORICAL_CLOSE',
          },
        },
      }),
    });
  });

  await page.route('**/api/market/indices', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { indices: [] } }),
    });
  });

  // Stocks catalogue
  await page.route('**/api/stocks?*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          stocks: [mockStockReliance],
          pagination: { page: 1, limit: 20, totalRecords: 1, totalPages: 1 },
        },
      }),
    });
  });

  // Stock detail (matches both UUID and symbol)
  await page.route(/\/api\/stocks\/(RELIANCE|01931853-9bb6-74b0-a5fc-1b774b789001)(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: mockStockReliance }),
    });
  });

  // Stock prices (candles) — universally intercept all stock identifiers to prevent unquarantined data leakage
  await page.route(/\/api\/stocks\/[^/]+\/prices(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { candles: mockCandles } }),
    });
  });

  // Technical indicators matrix (Milestone 5/6)
  await page.route(/\/api\/stocks\/[^/]+\/indicators(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: mockIndicators }),
    });
  });

  // Active prediction champion models manifest
  await page.route(/\/api\/stocks\/predictions\/models(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          status: 'AVAILABLE',
          models: {
            '1': mockPredictions.predictions['1'].model,
            '3': mockPredictions.predictions['3'].model,
            '5': mockPredictions.predictions['5'].model,
          },
        },
      }),
    });
  });

  // Stock predictions
  await page.route(/\/api\/stocks\/(RELIANCE|01931853-9bb6-74b0-a5fc-1b774b789001)\/predictions(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: mockPredictions }),
    });
  });

  // Stock sentiment
  await page.route(/\/api\/stocks\/(RELIANCE|01931853-9bb6-74b0-a5fc-1b774b789001)\/sentiment(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: mockSentiment }),
    });
  });

  // Stock patterns
  await page.route(/\/api\/stocks\/(RELIANCE|01931853-9bb6-74b0-a5fc-1b774b789001)\/patterns(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: mockPatterns }),
    });
  });

  // Watchlists (including POST /api/watchlists/sync and /api/watchlists/:id/items)
  await page.route(/\/api\/watchlists(\/.*)?(\?.*)?$/, async (route) => {
    const url = route.request().url();
    if (url.includes('/watchlists/sync')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            addedCount: 0,
            skippedCount: 0,
            invalidCount: 0,
            watchlist: { id: 'wl-1', name: 'My Favorites', items: [{ stock: mockStockReliance }] },
          },
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          watchlists: [{ id: 'wl-1', name: 'My Favorites', items: [{ stock: mockStockReliance }] }],
        },
      }),
    });
  });

  // Company Fundamentals & Corporate Actions & News (Phase 2 Milestone 4)
  await page.route(/\/api\/stocks\/[^/]+\/fundamentals(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          status: 'AVAILABLE',
          hasData: true,
          latest: {
            fiscalPeriod: 'FY2026',
            peRatio: 26.4,
            pbRatio: 2.35,
            roePct: 14.8,
            debtToEquity: 0.42,
            dividendYieldPct: 0.38,
            marketCapCr: 1925000.5,
            eps: 108.5,
            source: 'EXCHANGE_FILING',
          },
          history: [],
        },
      }),
    });
  });

  await page.route(/\/api\/stocks\/[^/]+\/corporate-actions(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          status: 'AVAILABLE',
          hasData: true,
          actions: [
            {
              id: 'ca-1',
              actionType: 'DIVIDEND',
              title: 'Final Dividend ₹10.00 per Share',
              exDate: '2026-07-05T00:00:00.000Z',
              source: 'NSE_FILING',
            },
          ],
        },
      }),
    });
  });

  await page.route('**/api/news*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          status: 'AVAILABLE',
          hasData: true,
          count: 1,
          articles: [
            {
              id: 'news-e2e-1',
              symbol: 'RELIANCE',
              title: 'Reliance expands renewable energy capacity ahead of FY27 targets',
              summary: 'Solar manufacturing commissioning accelerates across Jamnagar complex.',
              source: 'Economic Times',
              url: 'https://economictimes.indiatimes.com/example-reliance-energy',
              publishedAt: '2026-07-12T08:00:00.000Z',
              sentimentPolarity: 0.62,
              sentimentLabel: 'BULLISH',
            },
          ],
        },
      }),
    });
  });

  // Causal Strategy Backtesting (Phase 2 Milestone 3)
  const sampleBacktestRun = {
    id: 'bt-e2e-1',
    userId: mockUser.id,
    stockId: mockStockReliance.id,
    symbol: 'RELIANCE',
    exchange: 'NSE',
    strategy: 'SMA_CROSSOVER',
    startDate: '2024-01-01T00:00:00.000Z',
    endDate: '2026-07-12T00:00:00.000Z',
    initialCapital: 100000,
    finalEquity: 114200,
    totalReturnPct: 14.2,
    maxDrawdownPct: 4.15,
    sharpeRatio: 1.62,
    winRatePct: 66.67,
    profitFactor: 2.1,
    totalTrades: 3,
    totalTransactionCosts: 380.4,
    benchmarkSymbol: 'NIFTY 50',
    benchmarkReturnPct: null,
    trades: [
      {
        trade_number: 1,
        entry_timestamp: '2025-02-01T03:45:00Z',
        exit_timestamp: '2025-04-15T03:45:00Z',
        quantity: 30,
        entry_price: 2420.0,
        exit_price: 2610.0,
        transaction_costs: 145.5,
        net_pnl: 5554.5,
        return_pct: 7.85,
        exit_reason: 'SIGNAL_EXIT',
      },
    ],
    equityCurve: [
      { timestamp: '2025-01-02T03:45:00Z', equity: 100000, benchmark_equity: null, drawdown_pct: 0 },
      { timestamp: '2025-04-15T03:45:00Z', equity: 114200, benchmark_equity: null, drawdown_pct: 1.2 },
    ],
    createdAt: '2026-07-12T10:00:00.000Z',
  };

  await page.route('**/api/backtesting/runs*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { runs: [sampleBacktestRun], count: 1 } }),
    });
  });

  await page.route('**/api/backtesting/run', async (route) => {
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { run: sampleBacktestRun } }),
    });
  });

  // Unified Explainable Recommendations (Phase 2 Milestone 2)
  await page.route('**/api/recommendations*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          horizon: 1,
          summary: { total: 1, BUY: 1, HOLD: 0, SELL: 0, NO_SIGNAL: 0 },
          disclaimer: 'Quantitative research output only. Not registered SEBI investment advice.',
          recommendations: [
            {
              id: 'rec-e2e-1',
              stockId: mockStockReliance.id,
              symbol: 'RELIANCE',
              companyName: 'Reliance Industries Limited',
              exchange: 'NSE',
              horizon: 1,
              action: 'BUY',
              confidence: 0.76,
              compositeScore: 0.44,
              technicalScore: 55,
              sentimentPolarity: null,
              dataFreshness: 'FRESH',
              modelManifestVersion: 'lightgbm_h1:abc12345',
              contradictions: [],
              factors: {
                ml: {
                  predictedLabel: 'UP',
                  directionalEdge: 0.58,
                  topAttributions: [{ feature: 'rsi_14', contribution: 0.21 }],
                },
                technical: { stance: 'BULLISH', rawScore: 55 },
                sentiment: { status: 'UNAVAILABLE', sampleCount: 0 },
              },
              rationale: 'BUY (1D): Aligned bullish ML forecast and breakout technical structure for RELIANCE.',
              expiresAt: '2026-07-13T10:00:00.000Z',
              createdAt: '2026-07-12T10:00:00.000Z',
            },
          ],
        },
      }),
    });
  });

  // Upstox status & disconnect (Phase 2 Milestone 1)
  await page.route('**/api/auth/upstox/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          configured: false,
          active: false,
          status: 'REAUTHORIZATION_REQUIRED',
          expiresAt: null,
          reauthorizationRequired: true,
          source: 'NONE',
          reason: 'OAuth token not configured in local sandbox.',
        },
      }),
    });
  });

  // User active sessions list & revoke
  await page.route('**/api/auth/sessions*', async (route) => {
    if (route.request().method() === 'DELETE') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { id: 'sess-2', revoked: true } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          count: 2,
          sessions: [
            {
              id: 'sess-1',
              userAgent: 'Chromium/Playwright E2E',
              ipAddress: '127.0.0.1',
              createdAt: '2026-07-12T08:00:00.000Z',
              idleExpiresAt: '2026-07-13T08:00:00.000Z',
              isCurrent: true,
            },
            {
              id: 'sess-2',
              userAgent: 'MobileSafari/18.0',
              ipAddress: '10.0.0.15',
              createdAt: '2026-07-11T14:00:00.000Z',
              idleExpiresAt: '2026-07-12T14:00:00.000Z',
              isCurrent: false,
            },
          ],
        },
      }),
    });
  });

  // Alerts
  await page.route('**/api/alerts', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          alerts: [
            {
              id: 'alert-1',
              stockId: mockStockReliance.id,
              alertType: 'PRICE_ABOVE',
              targetValue: 2600.0,
              isActive: true,
              stock: mockStockReliance,
            },
          ],
        },
      }),
    });
  });

  // Alert Notifications Inbox (Phase 2 Milestone 5)
  await page.route('**/api/alerts/notifications*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          count: 1,
          unreadCount: 1,
          notifications: [
            {
              id: 'notif-e2e-1',
              symbol: 'RELIANCE',
              alertType: 'RSI_ABOVE',
              title: 'RELIANCE RSI Overbought Alert',
              message: 'RELIANCE RSI(14) reached 74.2 (above 70) at ₹2580.00.',
              isRead: false,
              createdAt: '2026-07-12T09:15:00.000Z',
            },
          ],
        },
      }),
    });
  });

  // AI Research Assistant (Phase 3 Milestone 3, 4 & 5)
  const assistantStore = {
    conversations: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        userId: mockUser.id,
        title: 'RELIANCE Initial Brief',
        activeStockId: mockStockReliance.id,
        activeSymbol: 'RELIANCE',
        activeStock: mockStockReliance,
        messageCount: 2,
        lastMessageAt: '2026-12-01T10:00:00.000Z',
        createdAt: '2026-12-01T09:55:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        messages: [
          {
            id: 'msg-seed-u1',
            conversationId: '11111111-1111-4111-8111-111111111111',
            role: 'USER',
            content: 'Summarize RELIANCE price trend and sentiment',
            symbol: 'RELIANCE',
            createdAt: '2026-12-01T09:59:00.000Z',
          },
          {
            id: 'msg-seed-a1',
            conversationId: '11111111-1111-4111-8111-111111111111',
            role: 'ASSISTANT',
            content:
              '### Research Analysis: RELIANCE (NSE)\n\n**Price & OHLCV History [P1]:** Latest verified close is **₹2450.00**.\n\n**News & Sentiment:** Bullish coverage on renewables [N1].\n---\n_Research Note: Educational only; does not constitute investment advice._',
            intent: 'GENERAL_STOCK_BRIEF',
            stockId: mockStockReliance.id,
            symbol: 'RELIANCE',
            status: 'COMPLETED',
            modelMode: 'DETERMINISTIC_GROUNDED',
            latencyMs: 14,
            citations: [
              {
                citationId: 'P1',
                sourceType: 'OHLCV_MARKET_DATA',
                sourceId: `${mockStockReliance.id}:1D`,
                symbol: 'RELIANCE',
                title: 'RELIANCE Verified Daily OHLCV',
                timestamp: '2026-07-12T09:15:00.000Z',
                excerpt: 'Close ₹2450.00, 1D +0.62%',
                citedInText: true,
              },
              {
                citationId: 'N1',
                sourceType: 'NEWS_EVIDENCE',
                sourceId: 'news-rel-1',
                symbol: 'RELIANCE',
                title: 'Reliance expands renewable energy capacity',
                sourceName: 'Reuters',
                url: 'https://example.test/reliance-green',
                timestamp: '2026-07-12T08:00:00.000Z',
                excerpt: 'Verified corporate disclosure on green energy expansion.',
                citedInText: true,
              },
            ],
            contextSummary: {
              intent: 'GENERAL_STOCK_BRIEF',
              availableSources: ['OHLCV_MARKET_DATA', 'NEWS_EVIDENCE'],
              unavailableSources: [],
              staleWarnings: [],
            },
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        ],
      },
    ],
    seq: 2,
  };

  await page.route(/\/api\/assistant\/conversations(\/[^/]+(\/messages)?)?(\?.*)?$/, async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();
    const pathname = new URL(url).pathname;

    // POST /api/assistant/conversations/:id/messages
    const msgMatch = pathname.match(/\/api\/assistant\/conversations\/([^/]+)\/messages$/);
    if (msgMatch && method === 'POST') {
      const conv = assistantStore.conversations.find((c) => c.id === msgMatch[1]);
      if (!conv) {
        await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ success: false, error: { message: 'Conversation not found' } }) });
        return;
      }
      const body = req.postDataJSON() || {};
      const qText = body.content || body.message || '';
      const userMsg = {
        id: `msg-u-${assistantStore.seq++}`,
        conversationId: conv.id,
        role: 'USER',
        content: qText,
        symbol: conv.activeSymbol || body.symbol || 'RELIANCE',
        createdAt: new Date().toISOString(),
      };
      const assistantMsg = {
        id: `msg-a-${assistantStore.seq++}`,
        conversationId: conv.id,
        role: 'ASSISTANT',
        content: `### Research Analysis: ${userMsg.symbol} (NSE)\n\n**Grounded Follow-Up [N1]:** Verified evidence confirms active technical & news tracking for "${qText.slice(0, 60)}".\n\n---\n_Research Note: Educational only; does not constitute investment advice._`,
        intent: 'NEWS_AND_SENTIMENT',
        stockId: conv.activeStockId || mockStockReliance.id,
        symbol: userMsg.symbol,
        status: 'COMPLETED',
        modelMode: 'DETERMINISTIC_GROUNDED',
        latencyMs: 18,
        citations: [
          {
            citationId: 'N1',
            sourceType: 'NEWS_EVIDENCE',
            sourceId: 'news-e2e-followup',
            symbol: userMsg.symbol,
            title: `${userMsg.symbol} Grounded Disclosure Snapshot`,
            sourceName: 'Reuters',
            url: 'https://example.test/reliance-followup',
            timestamp: '2026-07-12T08:00:00.000Z',
            excerpt: 'Verified corporate catalyst tracked in local news archive.',
            citedInText: true,
          },
        ],
        contextSummary: {
          intent: 'NEWS_AND_SENTIMENT',
          inheritedFromConversation: true,
          availableSources: ['NEWS_EVIDENCE'],
          unavailableSources: [],
          staleWarnings: [],
        },
        createdAt: new Date().toISOString(),
      };
      conv.messages.push(userMsg, assistantMsg);
      conv.messageCount = conv.messages.length;
      conv.lastMessageAt = assistantMsg.createdAt;
      if (conv.title === 'New Research Chat' || conv.title.endsWith('Research Thread')) {
        conv.title = `${userMsg.symbol}: ${qText.slice(0, 42)}`;
      }
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { conversation: conv, userMessage: userMsg, assistantMessage: assistantMsg },
        }),
      });
      return;
    }

    // GET / PATCH / DELETE /api/assistant/conversations/:id
    const idMatch = pathname.match(/\/api\/assistant\/conversations\/([^/]+)$/);
    if (idMatch) {
      const convIdx = assistantStore.conversations.findIndex((c) => c.id === idMatch[1]);
      if (convIdx === -1) {
        await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ success: false, error: { message: 'Conversation not found' } }) });
        return;
      }
      const conv = assistantStore.conversations[convIdx];
      if (method === 'GET') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { conversation: conv } }) });
        return;
      }
      if (method === 'PATCH') {
        const body = req.postDataJSON() || {};
        if (body.title) conv.title = body.title;
        if (Object.prototype.hasOwnProperty.call(body, 'stockId')) {
          conv.activeStockId = body.stockId;
          conv.activeSymbol = body.stockId ? 'RELIANCE' : null;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { conversation: conv } }) });
        return;
      }
      if (method === 'DELETE') {
        assistantStore.conversations.splice(convIdx, 1);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { deleted: true, conversationId: idMatch[1] } }) });
        return;
      }
    }

    // GET / POST /api/assistant/conversations
    if (method === 'POST') {
      const body = req.postDataJSON() || {};
      const id = `22222222-2222-4222-8222-${String(assistantStore.seq++).padStart(12, '0')}`;
      const sym = body.symbol ? String(body.symbol).toUpperCase() : null;
      const created = {
        id,
        userId: mockUser.id,
        title: body.title || (sym ? `${sym} Research Thread` : 'New Research Chat'),
        activeStockId: sym ? mockStockReliance.id : null,
        activeSymbol: sym,
        activeStock: sym ? mockStockReliance : null,
        messageCount: 0,
        lastMessageAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [],
      };
      assistantStore.conversations.unshift(created);
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { conversation: created } }) });
      return;
    }

    const search = (new URL(url).searchParams.get('search') || '').trim().toLowerCase();
    const filtered = search
      ? assistantStore.conversations.filter(
          (c) => c.title.toLowerCase().includes(search) || (c.activeSymbol || '').toLowerCase().includes(search)
        )
      : assistantStore.conversations;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          conversations: filtered,
          pagination: { total: filtered.length, limit: 40, offset: 0, hasMore: false },
        },
      }),
    });
  });

  await page.route('**/api/monitoring/assistant*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          status: 'OPERATIONAL',
          llmAdapter: { provider: 'DETERMINISTIC_ONLY', configured: false, active: false, mode: 'DETERMINISTIC_EVIDENCE_ONLY' },
          telemetry: { totalRequests: 2, completedRequests: 2, degradedRequests: 0, failedRequests: 0, avgLatencyMs: 16, injectionAttemptsDetected: 0 },
          storage: { conversationsCount: assistantStore.conversations.length, messagesCount: 2, pendingMigration: false },
        },
      }),
    });
  });

  // Phase 3 Milestone 1 & 2 Monitoring Summary / Quality / Drift / Retrieval
  await page.route('**/api/monitoring/summary*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          drift: { monitoringStatus: 'ACTIVE', baselineSource: 'PRE_QUARANTINE_TRAINING', pendingMigration: false, perStockCount: 1, perModelCount: 1, perStockSummary: [], perModelSummary: [] },
          dataQuality: { overallStatus: 'HEALTHY', source: 'DB_AUDIT', pendingMigration: false, stocksAudited: 1, healthyCount: 1, warningCount: 0, criticalCount: 0, checkedAt: '2026-07-12T10:00:00.000Z' },
          freshness: { fundamentals: { status: 'CURRENT' }, news: { status: 'CURRENT' } },
          ingestion: { recentLogsCount: 1, failedJobsCount: 0, recentLogs: [] },
          intelligence: { scoringVersion: 'contextual-v2', retrieval: { totalQueries: 3, errorCount: 0 }, llmAdapter: { mode: 'DETERMINISTIC_EVIDENCE_ONLY' } },
          assistant: {
            status: 'OPERATIONAL',
            llmAdapter: { mode: 'DETERMINISTIC_EVIDENCE_ONLY' },
            telemetry: { totalRequests: 2, avgLatencyMs: 16 },
            storage: { conversationsCount: assistantStore.conversations.length },
          },
        },
      }),
    });
  });

  await page.route('**/api/monitoring/quality*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { overallStatus: 'HEALTHY', pendingMigration: false, stocksAudited: 1, healthyCount: 1, warningCount: 0, criticalCount: 0, reports: [] },
      }),
    });
  });

  await page.route('**/api/monitoring/drift*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { monitoringStatus: 'ACTIVE', baselineSource: 'PRE_QUARANTINE_TRAINING', pendingMigration: false, perStockSummary: [], perModelSummary: [] },
      }),
    });
  });

  await page.route('**/api/monitoring/ingestion*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { ingestionLogs: [], failedJobsCount: 0 } }),
    });
  });

  await page.route('**/api/admin/monitoring/ingestion*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { totalLogsReturned: 0, ingestionLogs: [], failedJobsCount: 0 } }),
    });
  });

  await page.route('**/api/monitoring/retrieval*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { retrieval: { totalQueries: 3, errorCount: 0 } } }),
    });
  });
}

/**
 * Safely mocks the stock prices endpoint to serve deterministic, pre-quarantine candle fixtures.
 */
export async function mockStockPriceRoute(page, customCandles = mockCandles) {
  await page.route(/\/api\/stocks\/[^/]+\/prices(\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { candles: customCandles } }),
    });
  });
}
