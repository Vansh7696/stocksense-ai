"""
StockSense AI — Milestone 6C.3: Feature Drift & Data Quality Monitoring Tests
Validates PSI computation, two-sample Kolmogorov-Smirnov statistical tests,
missing-value tracking, Prometheus metric exposure, and monitoring API endpoints.
"""

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.drift_monitoring import (
    calculate_psi,
    calculate_ks_test,
    calculate_data_quality,
    FeatureDriftMonitor,
)
from app.services.telemetry import ml_telemetry


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(app)


# =============================================================================
# 1. PSI & KS Statistical Calculations
# =============================================================================
class TestStatisticalCalculations:
    def test_psi_identical_distributions(self):
        np.random.seed(42)
        baseline = np.random.normal(loc=0.0, scale=1.0, size=1000)
        current = np.random.normal(loc=0.0, scale=1.0, size=1000)

        psi = calculate_psi(baseline, current, num_bins=10)
        assert psi < 0.05, f"Expected negligible PSI for identical distributions, got {psi}"

    def test_psi_moderate_drift(self):
        np.random.seed(42)
        baseline = np.random.normal(loc=0.0, scale=1.0, size=1000)
        # Shift mean slightly by 0.35 sigma
        current = np.random.normal(loc=0.35, scale=1.0, size=1000)

        psi = calculate_psi(baseline, current, num_bins=10)
        assert 0.08 <= psi < 0.25, f"Expected moderate PSI (0.08-0.25), got {psi}"

    def test_psi_significant_drift(self):
        np.random.seed(42)
        baseline = np.random.normal(loc=0.0, scale=1.0, size=1000)
        # Shift mean significantly by 1.5 sigma
        current = np.random.normal(loc=1.5, scale=1.0, size=1000)

        psi = calculate_psi(baseline, current, num_bins=10)
        assert psi >= 0.25, f"Expected significant PSI >= 0.25, got {psi}"

    def test_ks_test_detection(self):
        np.random.seed(42)
        baseline = np.random.normal(loc=50.0, scale=10.0, size=500)
        shifted = np.random.normal(loc=65.0, scale=10.0, size=500)

        stat, pval = calculate_ks_test(baseline, shifted)
        assert stat > 0.3
        assert pval < 0.001, "Expected statistical significance for shifted distribution"


# =============================================================================
# 2. Data Quality & Constraint Violations
# =============================================================================
class TestDataQualityEvaluation:
    def test_data_quality_metrics(self):
        # Array with clean values, NaN, Inf, and out-of-bounds
        arr = np.array([10.0, 20.0, np.nan, np.inf, 5.0, 100.0, 30.0, 40.0])
        quality = calculate_data_quality(arr, min_bound=8.0, max_bound=50.0)

        assert quality["total_count"] == 8
        assert quality["nan_count"] == 1
        assert quality["inf_count"] == 1
        assert quality["missing_count"] == 2
        assert quality["missing_ratio"] == 0.25  # 2 / 8
        # Out of bounds: 5.0 (<8.0) and 100.0 (>50.0) = 2
        assert quality["out_of_bounds_ratio"] == 0.25


# =============================================================================
# 3. FeatureDriftMonitor & Telemetry Integration
# =============================================================================
class TestFeatureDriftMonitor:
    def test_batch_drift_analysis(self):
        monitor = FeatureDriftMonitor()
        np.random.seed(101)

        # Create batch with 1 stable feature and 1 heavily shifted feature
        stable_rsi = np.random.normal(loc=50.0, scale=12.0, size=200)
        shifted_sma = np.random.normal(loc=0.25, scale=0.03, size=200)  # Heavily shifted from baseline ~0.005

        batch = {
            "rsi_14": stable_rsi.tolist(),
            "price_to_sma20": shifted_sma.tolist(),
        }

        report = monitor.analyze_batch(batch)
        assert report["features_analyzed"] == 2
        assert "rsi_14" in report["feature_details"]
        assert "price_to_sma20" in report["feature_details"]

        assert report["feature_details"]["rsi_14"]["status"] in ("STABLE", "MODERATE_DRIFT")
        assert report["feature_details"]["price_to_sma20"]["status"] == "SIGNIFICANT_DRIFT"

        # Check telemetry recorded
        assert "rsi_14" in ml_telemetry.drift_metrics
        assert "price_to_sma20" in ml_telemetry.drift_metrics


# =============================================================================
# 4. Monitoring API Endpoints & Prometheus Scrape
# =============================================================================
class TestMonitoringEndpoints:
    def test_drift_analyze_endpoint(self, client: TestClient):
        payload = {
            "features": {
                "rsi_14": [49.0, 52.0, 48.5, 51.0, 50.5],
                "price_to_sma20": [0.005, 0.008, -0.002, 0.004, 0.006],
            }
        }
        res = client.post("/api/monitoring/drift/analyze", json=payload)
        assert res.status_code == 200
        data = res.json()
        assert data["status"] == "success"
        assert data["data"]["features_analyzed"] == 2
        assert "overall_health_score" in data["data"]

    def test_drift_status_endpoint(self, client: TestClient):
        res = client.get("/api/monitoring/drift/status")
        assert res.status_code == 200
        assert res.json()["status"] == "success"

    def test_prometheus_metrics_include_drift(self, client: TestClient):
        res = client.get("/metrics")
        assert res.status_code == 200
        content = res.text
        assert "ml_feature_drift_psi" in content
        assert "ml_feature_drift_status" in content
        assert "ml_feature_missing_ratio" in content

    def test_empirical_baseline_calibration_discrete_ordinal_and_custom_thresholds(self, client: TestClient):
        np.random.seed(7)
        train_rsi = np.random.normal(52.0, 8.0, 60).tolist()
        train_trend = ([0.0] * 30 + [1.0] * 20 + [-1.0] * 10)
        cal_res = client.post(
            "/api/monitoring/drift/calibrate",
            json={
                "source": "EMPIRICAL_TEST_TRAIN",
                "features": {"rsi_14": train_rsi, "trend_alignment": train_trend},
            },
        )
        assert cal_res.status_code == 200
        cal_data = cal_res.json()["data"]
        assert cal_data["calibrated_count"] == 2
        assert cal_data["baseline_source"] == "EMPIRICAL_TEST_TRAIN"

        # Per-request empirical baseline + custom thresholds + discrete ordinal feature test
        eval_res = client.post(
            "/api/monitoring/drift/analyze",
            json={
                "baseline_features": {
                    "rsi_14": train_rsi,
                    "trend_alignment": train_trend,
                },
                "features": {
                    "rsi_14": np.random.normal(68.0, 9.0, 40).tolist(),
                    "trend_alignment": ([-1.0] * 25 + [0.0] * 10 + [1.0] * 5),
                },
                "thresholds": {
                    "warning_psi": 0.08,
                    "critical_psi": 0.20,
                    "ks_alpha": 0.05,
                },
            },
        )
        assert eval_res.status_code == 200
        body = eval_res.json()["data"]
        assert body["baseline_source"] == "EMPIRICAL_PER_REQUEST"
        assert body["overall_severity"] in ("WARNING", "CRITICAL")
        rsi_detail = body["feature_details"]["rsi_14"]
        assert rsi_detail["statistical_method"] == "QUANTILE_PSI_AND_KS"
        assert rsi_detail["feature_type"] == "BOUNDED_OSCILLATOR"
        assert rsi_detail["wasserstein_distance"] > 5.0
        trend_detail = body["feature_details"]["trend_alignment"]
        assert trend_detail["statistical_method"] == "CATEGORICAL_PSI_AND_CHI2"
        assert trend_detail["feature_type"] == "DISCRETE_ORDINAL"
        assert "advisory" in trend_detail

        status_res = client.get("/api/monitoring/drift/status")
        assert status_res.status_code == 200
        assert status_res.json()["baseline_source"] == "EMPIRICAL_TEST_TRAIN"

    def test_missing_features_insufficient_samples_and_synthetic_baseline_guard(self, client: TestClient):
        fresh_monitor = FeatureDriftMonitor()
        guarded = fresh_monitor.analyze_batch(
            {
                "rsi_14": [],
                "atr_pct": [np.nan, np.nan, np.nan],
                "return_1d": [0.01, -0.02, 0.005],
                "volatility_20d": [0.01 + i * 0.001 for i in range(15)],
            },
            require_empirical_baseline=True,
        )
        details = guarded["feature_details"]
        assert details["rsi_14"]["status"] == "MISSING_FEATURE"
        assert details["rsi_14"]["psi"] is None
        assert details["rsi_14"]["severity"] == "CRITICAL"
        assert details["atr_pct"]["status"] == "MISSING_FEATURE"
        assert details["atr_pct"]["psi"] is None
        assert details["return_1d"]["status"] == "UNAVAILABLE_EMPIRICAL_BASELINE"
        assert details["return_1d"]["psi"] is None
        assert details["volatility_20d"]["status"] == "UNAVAILABLE_EMPIRICAL_BASELINE"
        assert details["volatility_20d"]["psi"] is None

        # Insufficient sample (<10) with explicit empirical baseline must report INSUFFICIENT_SAMPLE_SIZE & psi=None
        small_res = fresh_monitor.analyze_feature(
            "rsi_14",
            [50.0, 52.0, 51.0],
            baseline_override=[48.0 + i for i in range(25)],
            require_empirical_baseline=True,
        )
        assert small_res["status"] == "INSUFFICIENT_SAMPLE_SIZE"
        assert small_res["psi"] is None
        assert small_res["sample_sufficient"] is False

        # Prometheus metrics must still serialize cleanly when psi=None is recorded
        metrics_res = client.get("/metrics")
        assert metrics_res.status_code == 200
        assert "ml_feature_drift_status" in metrics_res.text
