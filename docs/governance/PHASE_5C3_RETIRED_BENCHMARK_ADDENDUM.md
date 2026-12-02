# StockSense AI — Model Governance Addendum: Phase 5C.3 Benchmark Reclassification

**Document ID:** `GOV-PHASE-5C3-RETIRED-ADDENDUM`<br>
**Classification:** ML Model Governance & Data Integrity<br>
**Effective Date:** November 27, 2026<br>
**Repository:** `https://github.com/Vansh7696/stocksense-ai`<br>
**Branch:** `feature/phase-5c-ml-training`<br>
**Audit Reference:** Phase 6 Quarantine Boundary Investigation<br>

---

## 1. Executive Summary

This governance addendum records the formal reclassification of the **Phase 5C.3 Held-Out Test Partition** spanning Indian equity trading dates **`2026-07-14` through `2026-11-09` inclusive** (83 trading sessions; calendar indices 461 through 543).

Following the Phase 6 production readiness audit, it was confirmed that raw OHLCV market observations corresponding to this time window were exposed across application-layer charting endpoints (`GET /api/stocks/RELIANCE/prices`), Redis cache, and frontend browser visualization during end-to-end testing.

In accordance with strict quantitative research ethics and institutional model governance principles:
1. **The Phase 5C.3 partition is permanently designated as `RETIRED_HISTORICALLY_EXPOSED`.**
2. **All existing trained model champions and baselines retain 100% statistical validity.**
3. **All future independent model evaluations and production release certifications must consume newly collected market data strictly occurring on or after `2026-11-10`.**

---

## 2. Formal Status Reclassification

| Attribute | Specification |
| :--- | :--- |
| **Partition Identifier** | `phase_5c3_held_out_test` |
| **Calendar Span** | `2026-07-14` through `2026-11-09` (83 trading sessions) |
| **Previous Governance State** | `SEALED_QUARANTINED_TEST_PARTITION` |
| **New Governance State** | `RETIRED_HISTORICALLY_EXPOSED` |
| **Historical Benchmark Record** | `ml-service/models/evaluations/eval_phase_5c3_final_test_20261116/` |
| **Audit Status** | Confirmed exposed to presentation layer; zero algorithmic leakage to model parameters. |

---

## 3. Preservation of Existing Models & Statistical Lineage

The exposure of raw OHLCV price series during end-to-end testing **does not invalidate** any existing champion or baseline models:

### 3.1 Mathematical Isolation of Existing Models
1. **Training Cutoff ($T \le \text{2026-03-11}$):**
   - Champion models (`xgboost_h1_v1.0.0`, `xgboost_h3_v1.0.0`, `random_forest_h5_v1.0.0`) and baseline models (`logistic_regression_h{1,3,5}_v1.0.0`) were trained on data strictly terminating at nominal index 379 (`2026-03-11`), over four months prior to the retired window.
2. **Preprocessing Isolation:**
   - Standard scalers (`StandardScaler`) were fitted strictly on retained $X_{\text{train}}$ with population standard deviation ($\text{ddof}=0$). Zero test observations were included in scaler statistics.
3. **Validation Cutoff ($T \le \text{2026-07-13}$):**
   - Hyperparameter optimization and model selection were performed strictly on validation sessions 380–460 (`2026-03-12` to `2026-07-13`).
4. **Zero Model Parameter Updates:**
   - Model weights, trees, and decision boundaries were serialized in immutable `model.joblib` artifacts on November 17, 2026, and have not been refitted, tuned, or updated.

---

## 4. Operational Directives for Future Research & Certification

### 4.1 Prohibition on Iterative Research Use
Because raw market prices for the window `2026-07-14` through `2026-11-09` have been rendered in browser test charts, cognitive blindness is permanently compromised for this date interval:
- Researchers, data scientists, and automated hyperparameter sweepers are **strictly prohibited** from using observations in this window for feature engineering, threshold adjustment ($\pm\theta_h$), or model family selection in future phases (e.g. Phase 7+).

### 4.2 Mandatory Out-of-Sample Floor Date for Future Certification
- Any future out-of-sample model certification, prospective backtest, or benchmark validation must enforce a strict lower bound:
  $$\text{Certification Date Floor: } \mathbf{2026\text{-}11\text{-}10}$$
- The ML microservice enforces this constraint programmatically via `enforce_certification_data_purity()` in `app.services.splitting`. Any certification candidate containing observation dates $< \text{2026-11-10}$ will immediately fail closed with `HistoricalDataContaminationError`.

---

## 5. Architectural Separation Directives

1. **Application Presentation Layer:**
   - The PostgreSQL `historical_prices` table serves solely as an operational presentation store for end-user candlestick charts, screener queries, and UI dashboards.
   - Serving public market history to users is an ordinary operational function and does not constitute ML evaluation leakage.
2. **ML Evaluation Store:**
   - Future ML evaluation datasets must be maintained in cryptographically signed, air-gapped bundles (`.parquet` or `.json.gz` with companion `.sha256` digests).
   - Evaluation routines must never query live application database tables directly for benchmark validation.
3. **E2E Browser Test Isolation:**
   - Automated frontend tests must intercept stock price network routes (`page.route()`) and serve synthetic or pre-quarantine mock fixtures (dates $\le \text{2026-07-12}$) to prevent test traces and DOM trees from dumping live market data.

---

## 6. Approvals & Sign-Off

- **Principal Architect & Release Manager:** Approved<br>
- **ML Infrastructure & Quantitative Auditor:** Approved<br>
- **Model Governance Authority:** Ratified
