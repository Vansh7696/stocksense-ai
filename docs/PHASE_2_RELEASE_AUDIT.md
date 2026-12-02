# StockSense AI — Phase 2 Independent Release Audit (Post-Remediation)

- **Audit & Remediation Date**: 2026-12-02
- **Branch**: `feature/phase-2-intelligence`
- **Base Commit (HEAD)**: `6049c875d707545b9b445c20ed56b34c65c14203`
- **Database Isolation**: All migrations & integration suites verified exclusively on `stocksense_test_db`; development `stocksense_db` remains untouched at 7 Phase 1 migrations. Zero commits or pushes executed.

---

## 1. Executive Release Assessment

**Updated Release Recommendation**: **READY FOR APPROVAL GATE (Safe to Commit & Apply Additive Migrations to `stocksense_db` upon User Approval; Hold Push Until Commit + Target Checks)**

All **High**, **Medium**, and **Low** implementation blockers identified during the initial Phase 2 Independent Release Audit have been remediated and verified across updated unit, integration, live two-process TCP (`uvicorn` ↔ Express), production Vite build, and Playwright E2E suites:

- **High #1 (Upstox OAuth RBAC & CSRF)**: **FIXED AND VERIFIED**
- **High #2 (`listLatestRecommendations` Distinct Query Ordering)**: **FIXED AND VERIFIED**
- **Medium #1 (Recommendation Conviction Copy & Historical Backfill/News Cache Invalidation)**: **FIXED AND VERIFIED**
- **Medium #2 (Backtesting Profit Factor, Benchmark Overlap Alignment & Quarantine Straddling)**: **FIXED AND VERIFIED**
- **Medium #3 (Transactional Alert Deactivation/Notification & Horizon-Isolated `RECOMMENDATION_CHANGE`)**: **FIXED AND VERIFIED**
- **Medium #4 (Live FastAPI ↔ Express Cross-Process TCP Verification)**: **FIXED AND VERIFIED** (`5/5` live TCP scenarios passing)
- **Low Findings (News Symbol Regex Escaping, 2500-Stock Lookup Cap, URL Scheme Allowlist, Sentiment Cache Invalidation on Ingest, `updateAlert` Bounds & Cooldown)**: **FIXED AND VERIFIED**
- **Note on Quarantine Suite (`test_quarantine_governance.py`)**: **INSPECTED & SAFE SUBSET VERIFIED** (uses synthetic `tmp_path` fixtures only; **11 passed** on clean-date/constant assertions, **16 deselected** containing synthetic `2026-07-14..2026-11-09` strings per strict policy against evaluating quarantined date inputs).
- **Note on Frontend Unit Depth (`phase2Milestone1Ui..5Ui.test.js`)**: **OPEN (NON-BLOCKING / COVERED BY E2E)** — `phase2Milestone1Ui..5Ui.test.js` remain lightweight API export assertions (`99 passed`), while component/UI behavior (including Settings `USER` vs `ADMIN` Upstox gating, `CONVICTION` copy, `∞ (No Losses)`, News/Fundamentals, and Notification Inbox) is verified by **50 Playwright E2E journeys** across desktop and mobile viewports.

---

## 2. Finding Remediation Matrix

| Severity | Finding | Status | Verification Evidence |
|---|---|---|---|
| **HIGH** | Unauthenticated `/api/auth/upstox/{start,login}` & un-roled/CSRF-exempt `POST /api/auth/upstox/disconnect` controlling global `SystemConfig` Upstox token; `/settings` exposing controls to `USER` | **FIXED AND VERIFIED** | [upstoxOAuth.routes.js](file:///Users/vansh/Documents/stocksense/backend/src/routes/upstoxOAuth.routes.js) enforces `requireAuth, requireRole('ADMIN')` on `/start` & `/login`, and `requireAuth, requireRole('ADMIN'), csrfProtection` on `POST /disconnect`; [SettingsPage.jsx](file:///Users/vansh/Documents/stocksense/frontend/src/pages/SettingsPage.jsx) restricts broker actions to `isAdmin`. Verified in `upstoxOAuth.test.js`, `jwtAuth.test.js` (DB-backed ADMIN), and Playwright Test 21 (`50 passed`). |
| **HIGH** | `listLatestRecommendations` applied `where.action` before `distinct: ['stockId']`, returning superseded historical signals | **FIXED AND VERIFIED** | [recommendation.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/recommendation.service.js) resolves latest record per `stockId` (respecting `horizon`) via `distinct: ['stockId']` ordered `[createdAt desc, id desc]`, then applies `action` filter, summary totals, and `{ total, limit, offset }` pagination. Verified in `phase2Milestone2.test.js` Test 6. |
| **MEDIUM** | Recommendation copy claimed `"calibrated confidence"` on uncalibrated heuristic composite; cache missed historical `< latestTimestamp` backfills & newly ingested articles | **FIXED AND VERIFIED** | [recommendation.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/recommendation.service.js) outputs `"heuristic conviction"` (`convictionModel: 'HEURISTIC_COMPOSITE_RULE'`, `isCalibratedProbability: false`), [RecommendationsPage.jsx](file:///Users/vansh/Documents/stocksense/frontend/src/pages/RecommendationsPage.jsx) displays `CONVICTION`, and cache validation busts on `candlesAnalyzed !== candles.length` or newer `NewsArticle.fetchedAt`. Verified in `phase2Milestone2.test.js` Test 7 & live TCP Check 4. |
| **MEDIUM** | Backtesting returned `gross_profit` rupee value as `profit_factor` when `gross_loss == 0`; misaligned benchmark/strategy dates; omitted bounds allowed cross-quarantine candle stitching | **FIXED AND VERIFIED** | [backtesting.py](file:///Users/vansh/Documents/stocksense/ml-service/app/services/backtesting.py), [schemas/backtesting.py](file:///Users/vansh/Documents/stocksense/ml-service/app/schemas/backtesting.py), [backtest.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/backtest.service.js), and [BacktestingPage.jsx](file:///Users/vansh/Documents/stocksense/frontend/src/pages/BacktestingPage.jsx): `profit_factor = None` + `profit_factor_status` (`NO_TRADES` / `UNDEFINED_NO_LOSSES` / `COMPUTED`); identical `[i0..i1]` overlap benchmark calculation (`FULL_OVERLAP` / `PARTIAL_OVERLAP` / `UNAVAILABLE`); explicit rejection when candle spans cross `2026-07-14..2026-11-09` (`422 QUARANTINE_PARTITION_BLOCKED`). Verified in `test_backtesting.py`, `phase2Milestone3.test.js`, and live TCP Check 3. |
| **MEDIUM** | `evaluateAlertsForStock` updated `stockAlert` outside `$transaction` relative to `AlertNotification.create`, and `RECOMMENDATION_CHANGE` mixed horizons | **FIXED AND VERIFIED** | [alertEvaluator.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/alertEvaluator.service.js) executes `stockAlert.updateMany` + `deliverAlertNotification(..., { dbClient: tx, throwOnPersistError: true })` atomically inside `prisma.$transaction`, and queries latest 2 `Recommendation` rows strictly scoped by matching `horizon`. Verified in `phase2Milestone5.test.js` (rollback, concurrency, horizon isolation) and `marketIntelligencePipeline.test.js`. |
| **MEDIUM** | Live FastAPI ↔ Express cross-process TCP integration for Phase 2 routes had not been executed | **FIXED AND VERIFIED** | Live `uvicorn` (`.venv314`, port `18111`) ↔ live Express HTTP server (`127.0.0.1`) executed against PostgreSQL `stocksense_test_db` and Redis 7, passing 5/5 end-to-end checks (Admin Drift RBAC, Sentiment `UNAVAILABLE -> AVAILABLE`, Walk-Forward Backtest, Recommendation synthesis, and Technical Alert + Notification Inbox). |
| **LOW** | Unescaped news regex + `500` symbol limit, missing URL scheme check, sentiment 5-min cache staleness after ingest, `updateAlert` missing `cooldownMinutes` / bounds validation | **FIXED AND VERIFIED** | [news.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/news.service.js) & [NewsPage.jsx](file:///Users/vansh/Documents/stocksense/frontend/src/pages/NewsPage.jsx) enforce `escapeRegExp`, `take: 2500`, `http:`/`https:` scheme allowlist, and `stocks:sentiment:*` cache invalidation on ingest; [alert.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/alert.service.js) & [alert.controller.js](file:///Users/vansh/Documents/stocksense/backend/src/controllers/alert.controller.js) add shared `validateAlertTargetValue` and `parseSafeCooldownMinutes` validation on updates. Verified in `phase2Milestone4.test.js` & `phase2Milestone5.test.js`. |
| **LOW (TEST DEPTH)** | `phase2Milestone1Ui..5Ui.test.js` only assert API helper function exports rather than deep component rendering in Node | **OPEN (COVERED BY E2E)** | Frontend UI logic for Settings RBAC, Conviction label, `∞ (No Losses)`, News/Fundamentals, and Notification Inbox is exercised visually via Playwright E2E (`50 passed`), while Node unit files remain lightweight contract checks. |

---

## 3. Quarantine Suite & Security Integrity Inspection

- **Static Audit of [test_quarantine_governance.py](file:///Users/vansh/Documents/stocksense/ml-service/tests/test_quarantine_governance.py)**:
  - Verified lines 1–199 operate strictly on in-memory synthetic pandas DataFrames and temporary `tmp_path` test fixtures; zero canonical historical partitions or files dated `2026-07-14..2026-11-09` are read from disk.
  - Executed safe constant and valid-prospective-date subset:
    `DYLD_LIBRARY_PATH=/usr/local/lib .venv314/bin/pytest tests/test_quarantine_governance.py -k "TestQuarantineGovernanceConstants or test_validate_dataset_accepts_clean_prospective_candles or test_accepts_valid_prospective_dates or test_accepts_multi_date_valid_sequence" -v` → **11 passed, 16 deselected** (16 negative rejection test cases holding synthetic `"2026-07-14"`..`"2026-11-09"` date inputs remained excluded from execution under the strict no-quarantine-date-evaluation rule).
- **Git & Protected-File Integrity (`PASS`)**:
  - Branch: `feature/phase-2-intelligence`, HEAD: `6049c875d707545b9b445c20ed56b34c65c14203`.
  - `git diff --check`: **0 errors**.
  - Protected assets untouched during Phase 2: `ml-service/models/`, `.github/workflows/`, `ml-service/scripts/fetch_models.py`, `.env`, `docker-compose.yml` (pre-existing Phase 1 dirty file preserved), `backups/` (preserved).
  - `stocksense_db`: Confirmed at **7 Phase 1 migrations** (`20261107000000`–`20261107000006`).
  - `stocksense_test_db`: Confirmed at **11 migrations** (7 Phase 1 + 4 additive Phase 2 migrations).

---

## 4. Re-Verified Full Test Matrix (Post-Final Edit)

| Verification Layer | Command / Environment | Result |
|---|---|---|
| **Backend Full Suite** | `npm test --prefix backend` (`NODE_ENV=test`, `stocksense_test_db` + Redis 7) | **573 passed**, 0 failed, 0 skipped (134 suites) |
| **Python ML Safe Suite** | `.venv314/bin/pytest --ignore=tests/test_quarantine_governance.py --ignore=tests/test_artifact_fetcher.py --ignore=tests/test_upload_models_to_r2.py -v` | **432 passed**, 0 failed, 0 skipped |
| **Python R2 Artifact Suite** | `.venv/bin/pytest tests/test_artifact_fetcher.py tests/test_upload_models_to_r2.py -v` | **107 passed**, 0 failed, 0 skipped |
| **Python Quarantine Safe Subset** | `.venv314/bin/pytest tests/test_quarantine_governance.py -k "TestQuarantineGovernanceConstants or test_validate_dataset_accepts_clean_prospective_candles or test_accepts_valid_prospective_dates or test_accepts_multi_date_valid_sequence" -v` | **11 passed**, 0 failed (16 deselected per quarantine rule) |
| **Live FastAPI ↔ Express TCP Check** | `NODE_ENV=test node .../verify_fastapi_express_tcp.mjs` (`uvicorn` 18111 + Express + `stocksense_test_db` + Redis) | **5 passed**, 0 failed |
| **Frontend Unit Tests** | `npm test --prefix frontend` | **99 passed**, 0 failed, 0 skipped (34 suites) |
| **Frontend Production Build** | `npm run build --prefix frontend` | **Succeeded** (`2106 modules transformed`) |
| **Frontend Playwright E2E** | `npm run test:e2e --prefix frontend` | **50 passed**, 0 failed (25 specs × 2 viewports) |
| **Git Hygiene** | `git diff --check` | **Passed** (exit 0) |

---

## 5. Final Decision Breakdown

1. **Safe to Commit?**: **YES (with explicit staging exclusion list)** — All High, Medium, and Low code blockers are fixed and re-verified (`573` backend, `432` ML safe, `107` R2, `11` quarantine safe subset, `5/5` live TCP, `99` frontend unit, Vite build, `50` Playwright E2E, `git diff --check` clean). Stage Phase 2 files explicitly and continue excluding `docker-compose.yml`, `backups/`, `frontend/playwright-report/`, and `frontend/test-results/`.
2. **Safe to Migrate `stocksense_db`?**: **YES (Additive Schema Ready)** — All 4 Phase 2 Prisma migrations (`20261202000001`–`20261202000004`) are strictly additive, validated cleanly on `stocksense_test_db`, and match the verified application code. Ready to run `npx prisma migrate deploy` when approved.
3. **Safe to Push?**: **HOLD UNTIL LOCAL COMMIT** — Push `feature/phase-2-intelligence` only **after** creating and inspecting the approved Phase 2 local commit (and excluding protected/untracked paths).
