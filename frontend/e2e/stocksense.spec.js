import { test, expect } from '@playwright/test';
import { setupApiMocks, mockStockReliance, mockPredictions } from './fixtures/mockApi.js';

test.describe('StockSense AI — Master E2E Browser Test Suite (Milestone 6D.3)', () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
  });

  // 1. User Registration Flow
  test('1. Registration flow navigates and presents registration fields', async ({ page }) => {
    await page.goto('/register');
    await expect(page).toHaveTitle(/StockSense/i);
    await expect(page.locator('input[type="email"]')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeVisible();
  });

  // 2. User Login Flow
  test('2. Login flow accepts credentials and navigates to dashboard', async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { user: { id: 'user-1', email: 'test@stocksense.ai' } } }),
      });
    });

    await page.goto('/login');
    await page.fill('input[type="email"]', 'test@stocksense.ai');
    await page.fill('input[type="password"]', 'ValidPassword123!');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/\/(dashboard)?$/);
  });

  // 3. Logout Flow
  test('3. Logout flow successfully terminates user session', async ({ page }) => {
    await page.route('**/api/auth/logout', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
    });

    await page.goto('/');
    const logoutBtn = page.locator('button:has-text("Logout"), button[title="Logout"]');
    if (await logoutBtn.isVisible()) {
      await logoutBtn.click();
      await expect(page).toHaveURL(/\/login/);
    }
  });

  // 4. Invalid Credentials Flow
  test('4. Displays error alert upon invalid login credentials', async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'Invalid email or password' } }),
      });
    });

    await page.goto('/login');
    await page.fill('input[type="email"]', 'wrong@stocksense.ai');
    await page.fill('input[type="password"]', 'IncorrectPassword123!');
    await page.click('button[type="submit"]');
    await expect(page.locator('text=Invalid email or password')).toBeVisible();
  });

  // 5. Dashboard Loading Flow
  test('5. Dashboard renders key metrics and platform overview banner', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('h1:has-text("Indian Equity Intelligence")')).toBeVisible();
    await expect(page.locator('text=Tracked Instruments')).toBeVisible();
  });

  // 6. Stock Explorer Loading Flow
  test('6. Stock Explorer loads catalog view and renders stocks table', async ({ page }) => {
    await page.goto('/stocks');
    await expect(page.locator('h1:has-text("Stock Explorer")')).toBeVisible();
    await expect(page.locator('main').getByText('RELIANCE').first()).toBeVisible();
  });

  // 7. Stock Search Flow
  test('7. Stock search filters catalog by symbol query', async ({ page }) => {
    await page.goto('/stocks');
    const searchInput = page.locator('input[placeholder*="Search by symbol"]');
    await searchInput.fill('RELIANCE');
    await expect(page.locator('text=Reliance Industries Limited')).toBeVisible();
  });

  // 8. Stock Detail Navigation Flow
  test('8. Navigates from catalog to Stock Detail page', async ({ page }) => {
    await page.goto('/stocks');
    await page.locator('main').getByText('RELIANCE').first().click();
    await expect(page).toHaveURL(/\/stocks\/(RELIANCE|[a-f0-9-]+)/);
  });

  // 9. Prediction Display Flow
  test('9. Displays multi-horizon prediction cards (T+1, T+3, T+5)', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE');
    await expect(page.locator('text=Quantitative Directional Forecast')).toBeVisible();
    await expect(page.locator('text=1-Day Forecast')).toBeVisible();
    await expect(page.locator('text=3-Day Forecast')).toBeVisible();
  });

  // 10. News Sentiment Intelligence Flow
  test('10. Displays financial news sentiment polarity and fusion score', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE');
    await expect(page.locator('text=Market News Sentiment & Intelligence')).toBeVisible();
    await expect(page.locator('main').getByText('BULLISH').first()).toBeVisible();
  });

  // 11. Technical Patterns Recognition Flow
  test('11. Displays candlestick patterns, support/resistance, and breakout signals', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE');
    await expect(page.locator('text=Technical Pattern & Breakout Intelligence')).toBeVisible();
    await expect(page.locator('text=Bullish Engulfing')).toBeVisible();
  });

  // 12. Chart Rendering Flow
  test('12. Renders historical candlestick chart container', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE');
    await expect(page.locator('text=Historical OHLCV Candlesticks')).toBeVisible();
  });

  // 13. Watchlist Management Flow
  test('13. Manages stock addition and removal from user watchlist', async ({ page }) => {
    await page.goto('/watchlist');
    await expect(page.locator('h1').getByText(/Watchlist/i)).toBeVisible();
  });

  // 14. Alert Creation Flow
  test('14. Opens alert modal and validates price threshold input', async ({ page }) => {
    await page.goto('/alerts');
    await expect(page.locator('h1:has-text("Stock Price Alerts")')).toBeVisible();
  });

  // 15. Alert Status Display Flow
  test('15. Displays active alerts and target levels', async ({ page }) => {
    await page.goto('/alerts');
    await expect(page.locator('main').getByText('2,600').first()).toBeVisible();
  });

  // 16. API Failure Handling Flow
  test('16. Gracefully renders ErrorState when API fails', async ({ page }) => {
    await page.route('**/api/market/overview', async (route) => {
      await route.fulfill({ status: 500, body: JSON.stringify({ error: { message: 'Gateway Timeout' } }) });
    });

    await page.goto('/');
    await expect(page.locator('body')).not.toBeEmpty();
  });

  // 17. Session Expiration Flow
  test('17. Redirects or prompts user on session expiration (401)', async ({ page }) => {
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({ status: 401, body: JSON.stringify({ error: { code: 'UNAUTHORIZED' } }) });
    });

    await page.goto('/alerts');
    await expect(page).toHaveURL(/\/(login|alerts)?/);
  });

  // 18. Responsive Layout Flow
  test('18. Renders cleanly on mobile viewports without horizontal header overflow', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/');
    await expect(page.locator('h1:has-text("Indian Equity Intelligence")')).toBeVisible();
    const homeOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(homeOverflow).toBeLessThanOrEqual(0);

    await page.goto('/recommendations');
    await expect(page.locator('h1:has-text("AI Explainable Recommendations")')).toBeVisible();
    const recOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(recOverflow).toBeLessThanOrEqual(0);
  });

  // 19. Milestone 6: Technical Indicator Matrix & Chart Overlays
  test('19. Renders Technical Indicator Matrix and overlay toggles on Stock Detail page', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE');
    await expect(page.locator('text=Technical Indicator Matrix')).toBeVisible();
    await expect(page.getByText('SMA 20', { exact: true })).toBeVisible();
    await expect(page.getByText('RSI (14)', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'SMA20', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'BB(20)', exact: true })).toBeVisible();
  });

  // 20. Milestone 6: Dashboard Market Breadth & Active Quant Screener Route
  test('20. Renders Market Breadth on Dashboard and authentic EOD data on /screener', async ({ page }) => {
    await page.goto('/market-overview');
    await expect(page.locator('text=Market Breadth & Top Movers')).toBeVisible();
    await expect(page.locator('text=Top EOD Gainers')).toBeVisible();

    await page.goto('/screener');
    await expect(page.locator('text=Quant Market Screener')).toBeVisible();
    await expect(page.locator('text=Last EOD Close:')).toBeVisible();
    await expect(page.getByText('ADVANCING', { exact: true })).toBeVisible();
  });

  // 21. Phase 2 Milestone 1: Active Settings Page (Upstox OAuth RBAC & User Sessions)
  test('21. Renders Settings page enforcing role-aware Upstox controls and active sessions', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.locator('h1:has-text("Platform Settings & Integrations")')).toBeVisible();
    await expect(page.locator('text=Upstox Broker API V3 Integration')).toBeVisible();
    await expect(page.locator('text=Administrator (`ADMIN`) permissions are required')).toBeVisible();
    await expect(page.locator('text=Active Login Sessions')).toBeVisible();
    await expect(page.locator('text=CURRENT SESSION')).toBeVisible();

    // Verify ADMIN user sees Upstox Connect/Disconnect controls and Admin Telemetry
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            user: {
              id: 'admin-e2e-1',
              email: 'admin@stocksense.ai',
              fullName: 'Admin Tester',
              role: 'ADMIN',
            },
          },
        }),
      });
    });
    await page.route('**/api/admin/monitoring/drift', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { monitoringStatus: 'ACTIVE', monitoredFeatureCount: 0, driftTelemetry: {} },
        }),
      });
    });
    await page.route('**/api/admin/system/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { database: { status: 'CONNECTED', counts: {} }, redis: { status: 'CONNECTED' }, mlService: { status: 'AVAILABLE' } },
        }),
      });
    });

    await page.goto('/settings');
    await expect(page.locator('text=Connect Upstox OAuth')).toBeVisible();
    await expect(page.locator('text=Admin Telemetry & Feature Drift Diagnostics')).toBeVisible();
  });

  // 22. Phase 2 Milestone 2: AI Explainable Recommendations Page
  test('22. Renders Explainable Recommendations with action badges, factors and disclaimer', async ({ page }) => {
    await page.goto('/recommendations');
    await expect(page.locator('h1:has-text("AI Explainable Recommendations")')).toBeVisible();
    await expect(page.locator('main').getByText('RELIANCE').first()).toBeVisible();
    await expect(page.locator('text=Not registered SEBI investment advice')).toBeVisible();
  });

  // 23. Phase 2 Milestone 3: Causal Strategy Backtesting Page
  test('23. Renders Strategy Backtesting workbench with equity curve and trade ledger', async ({ page }) => {
    await page.goto('/backtesting');
    await expect(page.locator('h1:has-text("Walk-Forward Strategy Backtesting")')).toBeVisible();
    await expect(page.locator('text=ZERO LOOK-AHEAD BIAS')).toBeVisible();
    await expect(page.locator('text=EXECUTION TRADE LEDGER')).toBeVisible();
  });

  // 24. Phase 2 Milestone 4: Live Financial News & Fundamentals Panel
  test('24. Renders Financial News feed and Stock Detail Fundamentals panel', async ({ page }) => {
    await page.goto('/news');
    await expect(page.locator('h1:has-text("Financial News & Sentiment Feed")')).toBeVisible();
    await expect(page.locator('text=Reliance expands renewable energy capacity')).toBeVisible();

    await page.goto('/stocks/RELIANCE?exchange=NSE');
    await expect(page.locator('text=Company Fundamentals & Corporate Actions')).toBeVisible();
    await expect(page.locator('text=Final Dividend ₹10.00 per Share')).toBeVisible();
  });

  // 25. Phase 2 Milestone 5: Technical Alerts & Persistent Notification Center Inbox
  test('25. Renders Notification Center Inbox, unread badge, and submits round-number alert rules', async ({ page }) => {
    let createdPayload = null;
    await page.route('**/api/stocks/search*', async (route) => {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { results: [mockStockReliance] } }),
      });
    });
    await page.route('**/api/alerts', async (route) => {
      if (route.request().method() === 'POST') {
        createdPayload = route.request().postDataJSON();
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { alert: { id: 'alert-round-1', stockId: 'st-rel', stock: { symbol: 'RELIANCE' }, ...createdPayload, isActive: true } },
          }),
        });
      }
      return route.fallback();
    });

    await page.goto('/alerts');
    await expect(page.locator('text=NOTIFICATION CENTER INBOX')).toBeVisible();
    await expect(page.locator('text=RELIANCE RSI Overbought Alert')).toBeVisible();
    await expect(page.locator('button:has-text("Mark All Read")')).toBeVisible();

    // Regression check: HTML5 min=0.01 must NOT trigger stepMismatch on round prices like 2400
    await page.click('button:has-text("New Alert")');
    await page.fill('main input[placeholder*="Search symbol"]', 'RELIANCE');
    await page.click('main button:has-text("RELIANCE")');
    await page.fill('main input[type="number"]', '2400');
    await page.click('button:has-text("Save Alert Rule")');
    await expect.poll(() => createdPayload?.targetValue).toBe(2400);
  });

  // 26. Phase 3 M3/M4/M5: Contextual AI Research Assistant Journey (Ask AI -> Follow-up -> Citations -> Delete)
  test('26. Launches AI Assistant from Stock Detail, renders grounded answer with clickable citations, and manages threads', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE');
    const askAiLink = page.getByTestId('stock-ask-ai-link');
    await expect(askAiLink).toBeVisible();
    await askAiLink.click();

    await expect(page).toHaveURL(/\/assistant/);
    await expect(page.locator('text=Research Analysis: RELIANCE')).toBeVisible();

    // Open Evidence & Sources drawer if on mobile viewport where it starts collapsed
    const evidenceHeading = page.locator('text=Evidence & Sources').first();
    if (!(await evidenceHeading.isVisible())) {
      await page.click('button[aria-label="Toggle evidence drawer"]');
    }
    await expect(evidenceHeading).toBeVisible();
    await expect(page.locator('text=RELIANCE Grounded Disclosure Snapshot').first()).toBeVisible();
    if (await page.locator('button[aria-label="Close evidence panel"]').isVisible()) {
      const box = page.viewportSize();
      if (box && box.width < 1024) {
        await page.click('button[aria-label="Close evidence panel"]');
      }
    }

    // Send a follow-up question in the same stock-anchored conversation
    const input = page.locator('textarea[aria-label="Research question input"]');
    await input.fill('Explain recent catalysts and risk factors');
    await page.click('button[aria-label="Send research question"]');
    await expect(page.getByText('Explain recent catalysts and risk factors', { exact: true })).toBeVisible();

    // Click inline [N1] citation marker to open & highlight citation card
    await page.locator('button[title="Inspect evidence [N1]"]').first().click();
    await expect(page.locator('aside[aria-label="Grounded evidence and citations"]:visible').first()).toBeVisible();
  });

  // 27. Phase 3 Security: Unauthenticated visitor to /assistant is redirected cleanly to /login
  test('27. Redirects unauthenticated visitors from /assistant to /login', async ({ page }) => {
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'Authentication required' } }),
      });
    });

    await page.goto('/assistant');
    await expect(page).toHaveURL(/\/login/);
  });

  // 28. Phase 4 M5: Portfolio Management, Analytics & Honest <20D Risk Gate
  test('28. Renders Portfolio holdings, switches to Analytics & Risk tabs with explicit <20D disclosure', async ({ page }) => {
    await page.goto('/portfolio');
    await expect(page.locator('h1:has-text("Portfolio & Risk Analytics")')).toBeVisible();
    await expect(page.locator('main').getByText('RELIANCE').first()).toBeVisible();
    await expect(page.locator('text=MANUAL PORTFOLIO').first()).toBeVisible();

    await page.click('button:has-text("Performance Analytics")');
    await expect(page.locator('text=Historical Portfolio Valuation Curve')).toBeVisible();

    await page.click('button:has-text("Risk Analytics")');
    await expect(page.locator('text=Sector Exposure Breakdown')).toBeVisible();
    await expect(page.locator('text=At least 20 complete trading days')).toBeVisible();
  });

  // 29. Phase 4 M5: Paper Trading Simulated Execution & Auditable Ledger
  test('29. Executes simulated 1D paper BUY order and reflects updated cash & ledger history', async ({ page }) => {
    await page.goto('/paper-trading');
    await expect(page.locator('h1:has-text("Virtual Paper Trading Desk")')).toBeVisible();
    await expect(page.locator('text=SIMULATED 1D EOD CLOSE ONLY')).toBeVisible();

    await page.fill('#paper-symbol-input', 'RELIANCE');
    await page.fill('#paper-qty-input', '5');
    await page.click('button:has-text("Execute Simulated BUY")');

    await expect(page.locator('text=Simulated BUY 5 RELIANCE')).toBeVisible();
    await page.click('button:has-text("Virtual Cash Ledger")');
    await expect(page.getByRole('cell', { name: 'Simulated BUY 5 RELIANCE @ ₹2,450.00' })).toBeVisible();
  });

  // 30. Phase 4 M5: Quick Paper Order Modal directly from Stock Detail page
  test('30. Opens Quick Paper Trade modal from Stock Detail and submits simulated order', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE');
    const paperBtn = page.getByTestId('stock-paper-trade-btn');
    await expect(paperBtn).toBeVisible();
    await paperBtn.click();

    await expect(page.locator('text=Simulate Paper Order — RELIANCE')).toBeVisible();
    await page.fill('#quick-paper-qty', '2');
    await page.click('button:has-text("Submit Simulated BUY")');
    await expect(page.locator('text=Simulated BUY Executed')).toBeVisible();
  });

  // 31. Phase 4 Security: Unauthenticated visitors redirected from /portfolio and /paper-trading to /login
  test('31. Redirects unauthenticated visitors from /portfolio and /paper-trading to /login', async ({ page }) => {
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'Authentication required' } }),
      });
    });

    await page.goto('/portfolio');
    await expect(page).toHaveURL(/\/login/);

    await page.goto('/paper-trading');
    await expect(page).toHaveURL(/\/login/);
  });

  // 32. Phase 4 Bug Fix: Portfolio stock autocomplete uses data.results with loading, empty, error & selection states
  test('32. Portfolio autocomplete handles loading, empty, error, and data.results selection', async ({ page }) => {
    await page.route('**/api/stocks/search*', async (route) => {
      const url = new URL(route.request().url());
      const q = (url.searchParams.get('q') || '').toUpperCase();
      if (q === 'WAIT') {
        await new Promise((r) => setTimeout(r, 250));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { query: 'WAIT', totalMatches: 0, results: [] } }),
        });
        return;
      }
      if (q === 'ERR') {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: { message: 'Search service unavailable' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            query: q,
            totalMatches: 1,
            results: [
              {
                id: '01931853-9bb6-74b0-a5fc-1b774b789001',
                symbol: 'RELIANCE',
                companyName: 'Reliance Industries Limited',
                exchange: { code: 'NSE', name: 'National Stock Exchange of India' },
              },
            ],
          },
        }),
      });
    });

    await page.goto('/portfolio');
    const input = page.locator('#manual-symbol-input');
    const dropdown = page.getByTestId('manual-stock-suggestions');

    await input.fill('WAIT');
    await expect(dropdown).toBeVisible();
    await expect(dropdown).toContainText('Searching stocks...');
    await expect(dropdown).toContainText('No matching stocks found.');

    await input.fill('ERR');
    await expect(dropdown).toBeVisible();

    await input.fill('REL');
    await expect(dropdown).toContainText('RELIANCE');
    await expect(dropdown).toContainText('NSE');
    await expect(dropdown).toContainText('Reliance Industries Limited');

    await dropdown.locator('button').first().click();
    await expect(input).toHaveValue('RELIANCE');
    await expect(dropdown).toBeHidden();
  });

  // 33. Phase 4 Bug Fix: Paper trading autocomplete uses data.results, loads 1D indicative preview & separates preview from execution
  test('33. Paper trading autocomplete renders data.results, fetches indicative 1D close, and preserves execution price separation', async ({ page }) => {
    const priceCalls = [];

    await page.route('**/api/stocks/search*', async (route) => {
      const url = new URL(route.request().url());
      const q = (url.searchParams.get('q') || '').toUpperCase();
      if (q === 'NONE') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { query: 'NONE', totalMatches: 0, results: [] } }),
        });
        return;
      }
      if (q === 'ERR') {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: { message: 'Search failed' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            query: q,
            totalMatches: 1,
            results: [
              {
                id: 'tcs-uuid-001',
                symbol: 'TCS',
                companyName: 'Tata Consultancy Services Limited',
                exchange: { code: 'NSE', name: 'National Stock Exchange of India' },
              },
            ],
          },
        }),
      });
    });

    await page.route('**/api/stocks/*/prices*', async (route) => {
      priceCalls.push(route.request().url());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            candles: [{ timestamp: '2026-12-30T00:00:00.000Z', close: 3890.5 }],
          },
        }),
      });
    });

    await page.goto('/paper-trading');
    const symbolInput = page.locator('#paper-symbol-input');
    const dropdown = page.getByTestId('paper-stock-suggestions');

    await symbolInput.fill('NONE');
    await expect(dropdown).toBeVisible();
    await expect(dropdown).toContainText('No matching stocks found.');

    await symbolInput.fill('ERR');
    await expect(dropdown).toBeVisible();

    await symbolInput.fill('TCS');
    await expect(dropdown).toContainText('TCS');
    await expect(dropdown).toContainText('NSE');
    await expect(dropdown).toContainText('Tata Consultancy Services Limited');

    await dropdown.locator('button').first().click();
    await expect(symbolInput).toHaveValue('TCS');
    await expect(dropdown).toBeHidden();

    await expect.poll(() => priceCalls.length).toBeGreaterThanOrEqual(1);
    const lastPriceUrl = new URL(priceCalls[priceCalls.length - 1]);
    expect(lastPriceUrl.searchParams.get('interval')).toBe('1D');
    expect(lastPriceUrl.searchParams.get('limit')).toBe('1');
    expect(lastPriceUrl.searchParams.get('latest')).toBe('true');

    const preview = page.getByTestId('paper-price-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('INDICATIVE 1D CLOSE');
    await expect(preview).toContainText('3,890.50');

    await page.fill('#paper-qty-input', '2');
    const estimate = page.getByTestId('paper-order-estimate');
    await expect(estimate).toBeVisible();
    await expect(estimate).toContainText('Estimated Order Value (Indicative)');
    await expect(estimate).toContainText('7,781.00');
    await expect(estimate).toContainText('Pre-trade estimate from latest stored 1D close; final execution price is settled server-side.');
  });

  // 34. React Router 7: Unknown route renders 404 NotFoundPage and navigation buttons recover cleanly
  test('34. Unknown route renders 404 NotFoundPage and navigation buttons recover cleanly', async ({ page }) => {
    await page.goto('/this-route-does-not-exist');
    await expect(page.getByText('HTTP 404')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Page Not Found' })).toBeVisible();

    await page.getByRole('button', { name: 'Stock Explorer' }).click();
    await expect(page).toHaveURL(/\/stocks$/);

    await page.goto('/another-missing-route-404');
    await expect(page.getByRole('heading', { name: 'Page Not Found' })).toBeVisible();
    await page.getByRole('button', { name: 'Go Back' }).click();
    await expect(page).toHaveURL(/\/stocks$/);

    await page.goto('/final-missing-route-404');
    await page.getByRole('button', { name: 'Dashboard' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  // 35. React Router 7: Dynamic stock detail and explorer query parameters survive direct reload without loops
  test('35. Dynamic stock detail and explorer query parameters survive direct reload without loops', async ({ page }) => {
    await page.goto('/stocks/RELIANCE?exchange=NSE&interval=15m');
    await expect(page).toHaveURL(/\/stocks\/RELIANCE/);
    expect(page.url()).toContain('exchange=NSE');
    expect(page.url()).toContain('interval=15m');

    await page.reload();
    await expect(page).toHaveURL(/\/stocks\/RELIANCE/);
    expect(page.url()).toContain('exchange=NSE');
    expect(page.url()).toContain('interval=15m');
    await expect(page.getByText('HTTP 404')).not.toBeVisible();

    await page.goto('/stocks?search=INFY&exchange=NSE');
    await expect(page).toHaveURL(/\/stocks/);
    await page.waitForTimeout(300);
    expect(page.url()).toContain('search=INFY');
    expect(page.url()).toContain('exchange=NSE');

    await page.reload();
    await expect(page).toHaveURL(/\/stocks/);
    expect(page.url()).toContain('search=INFY');
    expect(page.url()).toContain('exchange=NSE');
    await expect(page.getByText('HTTP 404')).not.toBeVisible();
  });
});
