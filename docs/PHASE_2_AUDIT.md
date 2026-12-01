# StockSense AI — Phase 2 Repository & Architecture Audit

- **Audit Date**: December 2, 2026
- **Baseline Commit**: `6049c875d707545b9b445c20ed56b34c65c14203`
- **Active Branch**: `feature/phase-5c-ml-training`
- **CI Verification Run**: GitHub Actions `#46679565301` — All 5 jobs passed (`backend-test`, `frontend-test`, `ml-service-test`, `playwright-e2e`, `docker-build-verification`)
- **Audit Mode**: Strict Read-Only Codebase & Documentation Inventory (Zero Application Code Modified)

---

## 1. Executive Summary

Phase 1 (Milestones 1–6) is complete and verified across local integration tests and GitHub Actions CI. However, because `Phase 5C` (ML training/inference/explainability/sentiment/patterns) and `Phase 6` (security hardening, observability, BullMQ workers, SSE streaming, screener, Playwright E2E) were developed directly inside the monorepo prior to closing the high-level `README.md` roadmap, **large portions of backend/ML intelligence already exist under the hood while several user-facing routes and domain workflows remain stubbed or unbuilt**.

This audit traces the full stack across **PostgreSQL/Prisma → FastAPI ML Service → Express Gateway → React Frontend** to separate what already works from what is partial, synthetic, missing, or deferred to Phases 3–4.

---

## 2. Git & Environment Baseline

- **Branch / HEAD**: `feature/phase-5c-ml-training` at `6049c875d707545b9b445c20ed56b34c65c14203`.
- **Pre-Existing Local State (Protected & Preserved)**:
  - `M docker-compose.yml` *(unrelated local modification — do not overwrite)*
  - `?? backups/`, `?? frontend/playwright-report/`, `?? frontend/test-results/`
  - Ignored/protected paths: `.env`, `ml-service/models/`, `.github/workflows/ci.yml`, `ml-service/scripts/fetch_models.py`, canonical/quarantined Phase 5C.3 test partition (`2026-07-14`..`2026-11-09`).
- **Database Schema (`backend/prisma/schema.prisma`, 7 applied migrations)**:
  - Active models (`10` tables): `User`, `UserSession`, `UserSessionToken`, `Exchange`, `Stock`, `HistoricalPrice`, `Watchlist`, `WatchlistStock`, `DataSourceLog`, `SystemConfig`, `StockAlert`.
  - No schema models currently exist for `Recommendation`, `BacktestRun`, `CompanyFundamental`, `CorporateAction`, `NewsArticle`, `AlertNotification`, `Portfolio`, or `PaperOrder`.

---

## 3. Existing Architecture Inventory (Full-Stack Trace)

| Subsystem / Capability | Database (`Prisma`) | ML Service (`FastAPI`) | Backend (`Express`) | Frontend (`React / Vite`) | Current Classification |
|---|---|---|---|---|---|
| **Auth, Sessions, CSRF, Rate Limits** | `users`, `user_sessions`, `user_session_tokens` (has `role` col) | N/A | `/api/auth/*`, `authRateLimiter`, `analyticsRateLimiter`, `predictionRateLimiter` | `LoginPage`, `RegisterPage`, `ProtectedRoute`, `AuthContext` | **COMPLETE** *(except RBAC enforcement & `/settings` UI)* |
| **Upstox OAuth & Instrument/Candle Ingestion** | `exchanges`, `stocks`, `historical_prices`, `data_source_logs`, `system_configs` | N/A | `/api/auth/upstox/*`, CLI scripts (`ingest:instruments`, `ingest:historical`), `MarketDataWorker`; `/api/admin/*` returns `503 ADMIN_API_DISABLED` | Status badges in `Header`/`DashboardPage`; `/settings` is `PlaceholderPage` | **BACKEND COMPLETE** (`/settings` UI & RBAC missing) |
| **Market Overview, Explorer, Screener, Streaming** | `stocks`, `historical_prices` | N/A | `/api/market/*`, `/api/market/stream` (SSE), `/api/stocks/*`, `candleQuery.js` | `DashboardPage`, `StockExplorerPage`, `MarketScreener`, `marketStream.js` | **COMPLETE** (Phase 1 verified) |
| **10 Technical Indicators & 23 ML Features** | Read from `historical_prices` | `/api/indicators/compute`, `/api/features/engineer` | `/api/stocks/:id/indicators`, `/api/stocks/:id/features` | `CandlestickChart` overlays + `TechnicalIndicatorsCard` | **COMPLETE** (Phase 1 verified) |
| **Candlestick Patterns & S/R Detection** | Read from `historical_prices` | `POST /api/patterns/analyze` (9 patterns, extrema S/R, breakouts, `technical_score`) | `GET /api/stocks/:id/patterns` | `TechnicalPatternsCard` (inside `StockDetailPage`) | **COMPLETE** (UI live on detail page) |
| **Multi-Horizon ML Inference & TreeSHAP** | Read from `historical_prices` | `/api/predict`, `/api/predict/multi-horizon`, `/api/models/active` (3 champions: `h=1,3,5`) | `GET /api/stocks/:id/predictions`, `GET /api/stocks/predictions/models` | `StockPredictionDashboard`, `HorizonPredictionCard`, `FeatureAttributionCard`, `ChampionModelManifestCard` | **COMPLETE** (for directional forecast $h \in \{1,3,5\}$ on Stock Detail) |
| **Drift Monitoring** | None | `POST /api/monitoring/drift/analyze`, `GET /api/monitoring/drift/status` | None (not proxied via Express) | None | **PARTIAL** (ML-only, no gateway/UI surface) |
| **Sentiment & Multi-Factor Bayesian Fusion** | None (`NewsArticle` absent) | `ml-service/app/services/sentiment.py` (`/api/sentiment/analyze`, `/summary`, `/fuse`) | `GET /api/stocks/:id/sentiment` | `SentimentIntelligenceCard` (inside `StockDetailPage`); `/news` is `PlaceholderPage` | **PARTIAL / DEMO BACKED** *(uses static `DEFAULT_SAMPLE_NEWS`, synthetic fallback text & hardcoded `defaultProbabilities`)* |
| **Unified Recommendations (`BUY`/`HOLD`/`SELL`) & History** | None (`Recommendation` absent) | None | None | `/recommendations` route is `PlaceholderPage` | **MISSING** |
| **Strategy Backtesting Engine** | None (`BacktestRun` absent) | Offline ML split/eval (`splitting.py`, `evaluation.py`) only — no trading simulator | None | `/backtesting` route is `PlaceholderPage` | **MISSING** |
| **Fundamentals & Corporate Actions** | None (`CompanyFundamental`, `CorporateAction` absent) | None | None | None | **MISSING** *(documented Phase 5A cash-dividend gap)* |
| **Watchlists & Price Alerts** | `watchlists`, `watchlist_stocks`, `stock_alerts` (`PRICE_ABOVE/BELOW`, `PCT_CHANGE_UP/DOWN`) | N/A | `/api/watchlists/*`, `/api/alerts/*`, `AlertWorker`, `alertEvaluator.service.js` | `WatchlistPage`, `AlertsPage` | **PARTIAL** *(price/% alerts done; technical/indicator alerts & persistent notification inbox missing)* |
| **Portfolio Analytics & Paper Trading** | None | N/A | None | `/portfolio`, `/paper-trading` are `PlaceholderPage`s | **MISSING (Phase 4)** |
| **AI Research Assistant (Chat/RAG)** | None | None | None | `/assistant` is `PlaceholderPage` | **MISSING (Phase 3/4)** |

---

## 4. Official Phase 2 Scope vs. Proposed Scope Clarification

### Official Sources in Repository
1. **`README.md` Line 224**: Lists Phase 2 as **`Phase 2: Technical & Fundamental Intelligence Engine`**.
2. **`docs/ARCHITECTURE.md` Section 3B & Section 6**: Documents future `GET /api/stocks/:id/recommendation` pipeline combining ML inference with fundamental health checks, and notes `/api/admin/*` disabled pending Role-Based Access Control (RBAC).
3. **`docs/phase-5a-combined-dataset-audit.md` / `docs/PHASE_PROGRESS.md` Line 390**: Documents unmodeled cash dividends / corporate actions (`CorporateAction` table missing).
4. **Master Phase 2 Execution Framework (Workstreams A–F)**: Proposes Recommendation Engine (A), Backtesting Engine (B), Fundamentals & Real Sentiment (C), Portfolio/Watchlist Intelligence (D), Intelligent Alerts (E), and Frontend Integration (F).

### Scope Boundary Recommendation (Requires User Approval)
To prevent silent scope creep into Phase 3/4 while completing genuine Phase 2 requirements and resolving known audit debt:

- **In Scope for Phase 2 (Recommended Milestones 1–5)**:
  1. **Phase 2 Milestone 1 — Data Authenticity Remediation, RBAC & Settings Activation**:
     - Remove remaining hardcoded demo defaults in `sentiment.controller.js` (`defaultProbabilities`) and `sentiment.py` (`DEFAULT_SAMPLE_NEWS` / synthetic fallback headline).
     - Enforce Role-Based Access Control (`requireRole('ADMIN')`) leveraging `User.role`, re-enable protected admin diagnostics / drift monitoring summary routes safely, and activate `/settings` UI (Upstox OAuth status/connect/disconnect, profile, active sessions).
  2. **Phase 2 Milestone 2 — Unified Explainable Recommendation Engine (`/recommendations`)**:
     - Combine verified technical indicators (10), technical pattern signals (`stance`, `technical_score`, S/R levels), calibrated ML directional probabilities (`h=1,3,5`), and risk/freshness gating into deterministic, explainable `BUY` / `HOLD` / `SELL` / `NO_SIGNAL` outputs with factor attribution, contradiction resolution, stale-data rejection, and explicit statutory disclaimer.
     - Add Prisma `Recommendation` ledger table + migration for historical recommendation snapshots & auditability.
     - Activate `/api/stocks/:id/recommendation`, `/api/recommendations`, and `/recommendations` page.
  3. **Phase 2 Milestone 3 — Walk-Forward Strategy Backtesting Engine (`/backtesting`)**:
     - Implement deterministic historical strategy simulation over PostgreSQL `HistoricalPrice` bars (strictly non-quarantined ranges unless explicitly bounded, zero look-ahead bias, entry on $O[t+1]$ / close conventions matching ML target definitions).
     - Support configurable rules (indicator crossovers, RSI thresholds, breakout triggers, stop-loss/take-profit), NSE/BSE transaction costs & slippage, position sizing, equity curve, max drawdown, Sharpe ratio, win rate, profit factor, and benchmark comparison (`NIFTY 50`).
     - Add Prisma `BacktestRun` model + `/api/backtesting/*` routes + `/backtesting` React page.
  4. **Phase 2 Milestone 4 — Fundamentals, Corporate Actions & Live Financial News Feed (`/news`)**:
     - Add Prisma models (`CompanyFundamental`, `CorporateAction`, `NewsArticle`) with explicit `source`, `reportedAt`, and `fetchedAt` provenance fields (zero fabricated ratios; graceful `UNAVAILABLE` UI when unpopulated).
     - Implement RSS / exchange announcement & fundamental ingestion pipeline (rate-limited, fail-closed, deduplicated) feeding real headlines into `FinancialSentimentAnalyzer` and exposing `/api/stocks/:id/fundamentals`, `/api/stocks/:id/corporate-actions`, `/api/news`, and activating `/news` page.
  5. **Phase 2 Milestone 5 — Intelligent Alerts & Persistent Notification Center**:
     - Extend `StockAlert` & `AlertEvaluatorService` beyond `PRICE_*` / `PCT_CHANGE_*` to support technical/signal alerts (`RSI_ABOVE`, `RSI_BELOW`, `MACD_CROSS`, `VOLUME_SPIKE`, `RECOMMENDATION_CHANGE`) with cooldown anti-storm guards.
     - Replace volatile in-memory `notificationHistory` with PostgreSQL `AlertNotification` table + mark-as-read APIs + in-app notification inbox UI cleanly integrated into `AlertsPage` and `Header`.

- **Deferred to Phase 3 / Phase 4 (Preserve as Honest `PlaceholderPage`s unless explicitly moved into Phase 2)**:
  - `/portfolio` (**Portfolio Holdings, Realized/Unrealized P&L & Risk Allocation**) — Workstream D (`Phase 4`)
  - `/paper-trading` (**Virtual Paper Trading Simulation**) — `Phase 4`
  - `/assistant` (**AI Conversational Research Assistant**) — `Phase 3/4`
  - Downloaded FinBERT Transformer weights (`ml-service` optional model download — `Phase 3`)

---

## 5. Dependencies, Reuse & Technical Risks

### Reusable Infrastructure Already Built
- **Auth & Security**: `requireAuth`, `csrfProtection`, Argon2id + refresh token rotation, `redactString`, `encryptionKey`, per-user/IP Redis Lua rate limiters (`predictionRateLimiter`, `analyticsRateLimiter`).
- **Market Data & Integrity**: `candleQuery.js` (`fetchLatestChronologicalCandles`, `MARKET_DATA_SERVE_MAX_DATE`, `rethrowSafeDatabaseError`), `tradingCalendar.js` (NSE/BSE holidays 2021–2026 + `classifyCandleCompleteness`), `MarketDataValidatorService`, `DECIMAL(14,4)` & `BigInt` precision utilities.
- **ML & Queues**: `mlClient.service.js` (`X-Correlation-ID` propagation + Prometheus metrics), FastAPI `TechnicalAnalysisEngine`, `TechnicalPatternAnalyzer`, `InferenceService` (TreeSHAP/Path), `FinancialSentimentAnalyzer`, BullMQ `AlertWorker` & `MarketDataWorker`, `workerRunner.js`.
- **Frontend Design System**: `ui/` primitives (`Card`, `Badge`, `Button`, `Skeleton`, `EmptyState`, `ErrorState`), `CandlestickChart` + Lightweight Charts, `StockPredictionDashboard`, Watchlist context.

### Technical Risks & Mitigations

| Risk | Impact | Mitigation Strategy |
|---|---|---|
| **Data Leakage / Quarantine Violation in Backtesting** | Look-ahead bias or accidental evaluation over retired Phase 5C.3 test partition (`2026-07-14`..`2026-11-09`) | Enforce strict causal bar stepping ($t$ executes on $O[t+1]$ / $t$), validate `MARKET_DATA_SERVE_MAX_DATE` and explicit quarantine guardrails inside backtest simulator before running any simulation. |
| **Modifying Approved ML Artifacts or Features** | Invalidates Phase 5C SHA-256 manifests and CI verification | Keep existing `ml-service/models/`, `APPROVED_FEATURE_ALLOWLIST` (23 features), and 10 indicators completely untouched. Add recommendation aggregation, backtesting, and drift proxying cleanly in dedicated modules/endpoints. |
| **External Fundamental / News Feed Availability & Rate Limits** | Live RSS or public exchange endpoints failing in CI or rate-limited offline | Separate ingestion providers cleanly with mockable adapters; persist source timestamps; fail closed / display explicit `UNAVAILABLE` badges without fabricating fundamentals or headlines. |
| **Prisma Migration Safety** | Risk of breaking existing 7 migrations or colliding with `stocksense_db` | Create additive, reversible migrations strictly validated first against `stocksense_test_db`; never edit existing migration files or run `prisma migrate reset` on `stocksense_db`. |
| **Pre-Existing Local Dirty State (`docker-compose.yml`, etc.)** | Risk of accidental overwrite or staging into Phase 2 commits | Keep `docker-compose.yml`, `backups/`, `frontend/playwright-report/`, `frontend/test-results/`, `ml-service/models/`, `.github/workflows/ci.yml`, and `.env` completely untouched and excluded. |

---

## 6. Recommended Phase 2 Milestone Execution Order & Acceptance Criteria

1. **Milestone 1 (Data Authenticity Remediation, RBAC & `/settings`)**
   - *Acceptance Criteria*: Zero hardcoded fallback probabilities in `sentiment.controller.js`; zero fabricated headlines in `sentiment.py` production flow; RBAC middleware protects `/api/admin/*` and returns `403` for non-`ADMIN` users; `/settings` renders live Upstox OAuth status/actions + active sessions; unit & integration tests pass cleanly.
2. **Milestone 2 (Unified Explainable Recommendation Engine & `/recommendations`)**
   - *Acceptance Criteria*: `Recommendation` Prisma migration passes; `GET /api/stocks/:id/recommendation` & `GET /api/recommendations` return explainable `BUY`/`HOLD`/`SELL`/`NO_SIGNAL` with non-stale checks, factor breakdown, and explicit distinction between model confidence and return uncertainty; `/recommendations` page wired with E2E test; Phase 1 `predictionApi.test.js` untouched & passing.
3. **Milestone 3 (Walk-Forward Strategy Backtesting Engine & `/backtesting`)**
   - *Acceptance Criteria*: Causal simulator handles slippage, brokerage/taxes, stop-loss/take-profit, cash/position sizing, equity curve, max drawdown, Sharpe ratio, profit factor, win rate, and benchmark comparison; `BacktestRun` persisted per-user; unit tests prove zero look-ahead bias (mutating future bars $t > k$ produces bit-identical fills up to bar $k$); `/backtesting` page + Playwright coverage passing.
4. **Milestone 4 (Fundamentals, Corporate Actions & Live Financial News `/news`)**
   - *Acceptance Criteria*: Schema migration adds `CompanyFundamental`, `CorporateAction`, `NewsArticle`; real news ingestion updates sentiment cleanly with explicit `publishedAt`/`source` provenance; missing fundamentals return honest unavailable state; `/news` page & stock fundamentals panel verified.
5. **Milestone 5 (Intelligent Technical Alerts & Notification Center)**
   - *Acceptance Criteria*: `StockAlert` evaluates indicator/volume/signal triggers idempotently with cooldown suppression; `AlertNotification` persists notifications in PostgreSQL; notification inbox integrated into UI with mark-read controls and worker tests passing.

---

## 7. Phase 1 Regression Requirements (Mandatory Quality Gate After Every Milestone)

Every Phase 2 milestone must preserve **100%** of Phase 1 verification baselines without weakening assertions or modifying protected models:
- Backend full integration suite against `stocksense_test_db` & Redis (`cd backend && NODE_ENV=test npm test`) — baseline: **546/546 passing**.
- Python ML safe test suites (excluding `test_quarantine_governance.py`) & R2 tests — baseline: **206 + 107 passing**.
- Frontend unit tests & Vite production bundle (`npm test --prefix frontend && npm run build --prefix frontend`) — baseline: **93/93 + clean build**.
- Playwright E2E (`chromium` & `Mobile Chrome`) — baseline: **40/40 passing**.
- `git diff --check` clean; protected files and model SHA-256 manifests verified identical.

---

**Audit Status**: Complete (`AUDIT MODE`). Implementation has NOT started. Awaiting explicit user approval of **Milestone Sequence 1–5** (and confirmation that Workstream D Portfolio / Paper Trading / Assistant remain deferred to Phase 3–4).
