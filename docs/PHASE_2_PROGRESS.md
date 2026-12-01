# StockSense AI — Phase 2 Execution Progress Ledger

- **Feature Branch**: `feature/phase-2-intelligence`
- **Verified Phase 1 Baseline Commit**: `6049c875d707545b9b445c20ed56b34c65c14203`
- **Scope Authority**: [docs/PHASE_2_AUDIT.md](file:///Users/vansh/Documents/stocksense/docs/PHASE_2_AUDIT.md)
- **Post-Remediation Audit**: [docs/PHASE_2_RELEASE_AUDIT.md](file:///Users/vansh/Documents/stocksense/docs/PHASE_2_RELEASE_AUDIT.md)

---

## Milestone Status Overview

| Milestone | Scope | Status |
|---|---|---|
| **Milestone 1** | Data Authenticity, RBAC, Drift Monitoring & `/settings` | `VERIFIED (REMEDIATED)` |
| **Milestone 2** | Unified Explainable Recommendation Engine (`/recommendations`) | `VERIFIED (REMEDIATED)` |
| **Milestone 3** | Walk-Forward Strategy Backtesting Engine (`/backtesting`) | `VERIFIED (REMEDIATED)` |
| **Milestone 4** | Company Fundamentals, Corporate Actions & Live Financial News (`/news`) | `VERIFIED (REMEDIATED)` |
| **Milestone 5** | Intelligent Technical Alerts & Persistent Notification Center | `VERIFIED (REMEDIATED)` |

---

## Milestone 1: Data Authenticity, RBAC, Monitoring & Settings
- **Status**: `VERIFIED (REMEDIATED)`
- **Requirements**:
  - Eliminate hardcoded sentiment probability defaults and static synthetic news fallbacks from production flows.
  - Implement server-side `requireRole` RBAC middleware enforcing authoritative DB roles, protecting admin diagnostic/drift endpoints (`401`/`403`) without breaking disabled legacy instrument triggers (`503 ADMIN_API_DISABLED`).
  - Protect platform-wide `SystemConfig` Upstox OAuth initiate (`/start`, `/login`) and disconnect (`POST /disconnect`) endpoints with `requireAuth` + `requireRole('ADMIN')` (+ `csrfProtection` on `POST /disconnect`), and restrict `/settings` broker connect/disconnect actions to `ADMIN`.
  - Expose read-only ML drift telemetry via authenticated ADMIN gateway route and activate `/settings` React route.
- **Files Changed**:
  - `ml-service/app/schemas/sentiment.py`, `ml-service/app/services/sentiment.py`, `ml-service/tests/test_sentiment.py`
  - `backend/src/middleware/auth.js`, `backend/src/routes/upstoxOAuth.routes.js`, `backend/src/services/mlClient.service.js`, `backend/src/routes/admin.routes.js`, `backend/src/services/auth.service.js`, `backend/src/controllers/auth.controller.js`, `backend/src/routes/auth.routes.js`, `backend/src/controllers/sentiment.controller.js`, `backend/tests/sentimentApi.test.js`, `backend/tests/upstoxOAuth.test.js`, `backend/tests/jwtAuth.test.js`, `backend/tests/phase2Milestone1.test.js`
  - `frontend/src/services/api.js`, `frontend/src/components/sentiment/SentimentIntelligenceCard.jsx`, `frontend/src/pages/SettingsPage.jsx`, `frontend/src/App.jsx`, `frontend/tests/phase2Milestone1Ui.test.js`, `frontend/e2e/fixtures/mockApi.js`, `frontend/e2e/stocksense.spec.js`
- **Database Changes**: None required (reuses `users.role`, `user_sessions`, `system_configs`).
- **Tests / Acceptance**: Covered inside `npm test --prefix backend` (573 passed), `.venv314` safe ML tests (432 passed), Playwright `test:e2e` Test 21 (USER read-only notice & ADMIN connect/disconnect), and live TCP Check 1 (`GET /api/admin/monitoring/drift`).

---

## Milestone 2: Unified Explainable Recommendation Engine
- **Status**: `VERIFIED (REMEDIATED)`
- **Remediation Updates**:
  - Fixed `listLatestRecommendations` to resolve `distinct: ['stockId']` per latest row before filtering by `action`, preserving horizon isolation, summary counts, and pagination metadata (`{ total, limit, offset }`).
  - Updated rationale & metadata to `"heuristic conviction"` (`convictionModel: 'HEURISTIC_COMPOSITE_RULE'`, `isCalibratedProbability: false`) and updated `RecommendationsPage.jsx` label to `CONVICTION`.
  - Invalidated cached `Recommendation` records whenever historical backfill changes `candlesAnalyzed` or newer `NewsArticle.fetchedAt` exists.
- **Files Changed**:
  - `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261202000001_phase2_recommendations/migration.sql`
  - `backend/src/services/recommendation.service.js`, `backend/src/controllers/recommendation.controller.js`, `backend/src/routes/recommendation.routes.js`, `backend/src/routes/stock.routes.js`, `backend/src/app.js`, `backend/tests/phase2Milestone2.test.js`
  - `frontend/src/services/api.js`, `frontend/src/pages/RecommendationsPage.jsx`, `frontend/src/App.jsx`, `frontend/tests/phase2Milestone2Ui.test.js`, `frontend/e2e/fixtures/mockApi.js`, `frontend/e2e/stocksense.spec.js`
- **Database Changes**: Added `recommendations` table and applied migration `20261202000001_phase2_recommendations` on isolated `stocksense_test_db`.
- **Tests / Acceptance**: `phase2Milestone2.test.js` (7 passed incl. Tests 6 & 7 inside 573-test full backend suite), Playwright `test:e2e` Test 22, and live TCP Check 4 (`GET /api/stocks/:id/recommendation`).

---

## Milestone 3: Walk-Forward Strategy Backtesting Engine
- **Status**: `VERIFIED (REMEDIATED)`
- **Remediation Updates**:
  - Updated `profit_factor` to `null` + explicit `profit_factor_status` (`NO_TRADES`, `UNDEFINED_NO_LOSSES`, `COMPUTED`) and rendered `∞ (No Losses)` in `BacktestingPage.jsx`.
  - Restricted NIFTY 50 benchmark return/alpha calculations strictly to identical overlapping `[i0..i1]` trading dates (`FULL_OVERLAP` / `PARTIAL_OVERLAP` / `UNAVAILABLE`).
  - Added cross-quarantine straddling rejection in both `ml-service/app/services/backtesting.py` and `backend/src/services/backtest.service.js` (`422 QUARANTINE_PARTITION_BLOCKED`).
- **Files Changed**:
  - `ml-service/app/schemas/backtesting.py`, `ml-service/app/services/backtesting.py`, `ml-service/app/api/backtesting.py`, `ml-service/app/main.py`, `ml-service/tests/test_backtesting.py`
  - `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261202000002_phase2_backtest_runs/migration.sql`, `backend/src/services/mlClient.service.js`, `backend/src/services/backtest.service.js`, `backend/src/controllers/backtest.controller.js`, `backend/src/routes/backtest.routes.js`, `backend/src/app.js`, `backend/tests/phase2Milestone3.test.js`
  - `frontend/src/services/api.js`, `frontend/src/pages/BacktestingPage.jsx`, `frontend/src/App.jsx`, `frontend/tests/phase2Milestone3Ui.test.js`, `frontend/e2e/fixtures/mockApi.js`, `frontend/e2e/stocksense.spec.js`
- **Database Changes**: Added `backtest_runs` table and applied migration `20261202000002_phase2_backtest_runs` on isolated `stocksense_test_db`.
- **Tests / Acceptance**: `pytest tests/test_backtesting.py` (within 432 passed ML safe tests), `phase2Milestone3.test.js` (3 passed inside 573-test full backend suite), Playwright `test:e2e` Test 23, and live TCP Check 3 (`POST /api/backtesting/run`).

---

## Milestone 4: Fundamentals, Corporate Actions & Live News
- **Status**: `VERIFIED (REMEDIATED)`
- **Remediation Updates**:
  - Escaped stock symbols before regex matching in `news.service.js` and raised symbol lookup limit (`take: 2500`).
  - Enforced `http:`/`https:` URL allowlist on XML ingestion, API payloads, and `NewsPage.jsx` links.
  - Invalidated `stocks:sentiment:*` Redis cache keys immediately upon new article ingestion.
- **Files Changed**:
  - `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261202000003_phase2_fundamentals_and_news/migration.sql`
  - `backend/src/services/fundamentals.service.js`, `backend/src/services/news.service.js`, `backend/src/controllers/fundamentals.controller.js`, `backend/src/controllers/news.controller.js`, `backend/src/routes/news.routes.js`, `backend/src/routes/stock.routes.js`, `backend/src/app.js`, `backend/src/controllers/sentiment.controller.js`, `backend/src/services/recommendation.service.js`, `backend/tests/phase2Milestone4.test.js`
  - `frontend/src/services/api.js`, `frontend/src/pages/NewsPage.jsx`, `frontend/src/components/stocks/CompanyFundamentalsPanel.jsx`, `frontend/src/pages/StockDetailPage.jsx`, `frontend/src/App.jsx`, `frontend/tests/phase2Milestone4Ui.test.js`, `frontend/e2e/fixtures/mockApi.js`, `frontend/e2e/stocksense.spec.js`
- **Database Changes**: Added `company_fundamentals`, `corporate_actions`, and `news_articles` tables cleanly on `stocksense_test_db`.
- **Tests / Acceptance**: `phase2Milestone4.test.js` (5 passed inside 573-test backend suite), live TCP Check 2 (`Sentiment UNAVAILABLE -> AVAILABLE` after `ingestArticles`), and Playwright `test:e2e` Test 24.

---

## Milestone 5: Intelligent Alerts & Notification Center
- **Status**: `VERIFIED (REMEDIATED)`
- **Remediation Updates**:
  - Wrapped `stockAlert.updateMany` and `deliverAlertNotification` (`throwOnPersistError: true`) atomically inside `prisma.$transaction`.
  - Isolated `RECOMMENDATION_CHANGE` comparisons strictly within matching `horizon`.
  - Added shared domain bounds validation (`RSI_*` `1..99`, `VOLUME_SPIKE >= 1.1`) and `cooldownMinutes` (`0..10080`) support to `updateAlert`.
- **Files Changed**:
  - `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261202000004_phase2_alert_notifications/migration.sql`
  - `backend/src/services/alert.service.js`, `backend/src/services/alertEvaluator.service.js`, `backend/src/controllers/alert.controller.js`, `backend/src/routes/alert.routes.js`, `backend/tests/phase2Milestone5.test.js`, `backend/tests/marketIntelligencePipeline.test.js`
  - `frontend/src/services/api.js`, `frontend/src/pages/AlertsPage.jsx`, `frontend/src/components/common/Header.jsx`, `frontend/tests/phase2Milestone5Ui.test.js`, `frontend/e2e/fixtures/mockApi.js`, `frontend/e2e/stocksense.spec.js`
- **Database Changes**: Added `cooldownMinutes` / `lastTriggeredAt` to `stock_alerts` and created `alert_notifications` table cleanly on `stocksense_test_db`.
- **Tests / Acceptance**:
  - Backend full suite (`NODE_ENV=test npm test`): **573 passed**, 0 failed (134 suites)
  - Python ML safe suite (`.venv314`): **432 passed**, 0 failed + Python R2 suite (`.venv`): **107 passed**, 0 failed + Quarantine safe subset: **11 passed, 16 deselected**
  - Live FastAPI ↔ Express TCP verification: **5/5 passed**
  - Frontend unit tests: **99 passed**, 0 failed + Vite production build: **succeeded** + Playwright E2E: **50 passed**, 0 failed
