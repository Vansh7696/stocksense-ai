"""
StockSense AI — Feature Engineering Pipeline Test Suite
Validates that engineered ML features are stationary, scale-invariant,
robust against edge cases, and strictly decoupled from model training.
"""

import pytest
import numpy as np
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient

from app.main import app
from app.services.features import FeatureEngineeringPipeline
from tests.test_indicators import generate_synthetic_candles

client = TestClient(app)

EXPECTED_23_FEATURES = [
    "price_to_sma20",
    "price_to_sma50",
    "price_to_sma200",
    "price_to_ema12",
    "price_to_ema26",
    "price_to_ema50",
    "rsi_14",
    "rsi_normalized",
    "rsi_slope_5",
    "macd_hist",
    "macd_hist_normalized",
    "bb_percent_b",
    "bb_zscore",
    "bb_bandwidth",
    "atr_pct",
    "return_1d",
    "return_5d",
    "return_21d",
    "volatility_20d",
    "relative_volume_20",
    "trend_alignment",
    "ma_spread_50_200",
    "ma_spread_20_50",
]


class TestFeatureEngineeringPipeline:
    def test_feature_extraction_structure(self):
        candles = generate_synthetic_candles(100, trend=0.2)
        pipeline = FeatureEngineeringPipeline()
        result = pipeline.extract_features(candles, drop_na=False)

        assert result["total_rows"] == 100
        assert result["feature_count"] == 23
        assert result["feature_names"] == EXPECTED_23_FEATURES

    def test_drop_na_removes_warmup_period(self):
        # 100 candles with drop_na=True should drop warm-up rows (e.g. initial 50 rows for 50-day EMA/SMA)
        candles = generate_synthetic_candles(100, trend=0.2)
        pipeline = FeatureEngineeringPipeline()
        res_full = pipeline.extract_features(candles, drop_na=False)
        res_dropped = pipeline.extract_features(candles, drop_na=True)

        assert res_dropped["total_rows"] < res_full["total_rows"]
        # Verify no None values in dropped dataset for core 50-day indicators
        for row in res_dropped["features"]:
            assert row["price_to_sma20"] is not None
            assert row["rsi_14"] is not None
            assert row["macd_hist_normalized"] is not None
            assert row["bb_percent_b"] is not None

    def test_trend_alignment_logic(self):
        # Strongly upward trending series
        candles_bullish = generate_synthetic_candles(250, trend=1.5)
        pipeline = FeatureEngineeringPipeline()
        res = pipeline.extract_features(candles_bullish, drop_na=False)

        last_row = res["features"][-1]
        # In a long strong uptrend: SMA20 > SMA50 > SMA200 -> alignment = 1.0
        assert last_row["trend_alignment"] == 1.0

        # Strongly downward trending series
        candles_bearish = generate_synthetic_candles(250, trend=-1.5, base_price=500.0)
        res_bear = pipeline.extract_features(candles_bearish, drop_na=False)
        last_row_bear = res_bear["features"][-1]
        # In strong downtrend: SMA20 < SMA50 < SMA200 -> alignment = -1.0
        assert last_row_bear["trend_alignment"] == -1.0

    def test_flat_market_resilience(self):
        # Completely flat prices and volumes using valid calendar dates
        candles = []
        base_time = datetime(2025, 1, 1, 9, 15, tzinfo=timezone.utc)
        for i in range(60):
            candles.append({
                "timestamp": (base_time + timedelta(days=i)).isoformat().replace("+00:00", "Z"),
                "open": 1000.0,
                "high": 1000.0,
                "low": 1000.0,
                "close": 1000.0,
                "volume": 0,
            })

        pipeline = FeatureEngineeringPipeline()
        res = pipeline.extract_features(candles, drop_na=False)
        assert res["total_rows"] == 60

        # Check latest values:
        last = res["features"][-1]
        # On flat price: relative to SMA is 0.0, returns are 0.0, volatility is 0.0
        assert last["price_to_sma20"] == pytest.approx(0.0)
        assert last["return_1d"] == pytest.approx(0.0)
        assert last["volatility_20d"] == pytest.approx(0.0)
        assert last["relative_volume_20"] == pytest.approx(0.0)
        assert last["bb_percent_b"] == pytest.approx(0.5)  # Safe midpoint


# -----------------------------------------------------------------------------
# FastAPI HTTP Endpoints Integration Tests
# -----------------------------------------------------------------------------
class TestAPIEndpoints:
    def test_post_indicators_compute_endpoint(self):
        candles = generate_synthetic_candles(60, trend=0.1)
        payload = {
            "symbol": "RELIANCE",
            "candles": candles,
            "config": {
                "rsi_period": 14,
                "bollinger_period": 20,
            },
        }

        response = client.post("/api/indicators/compute", json=payload)
        assert response.status_code == 200
        data = response.json()

        assert data["symbol"] == "RELIANCE"
        assert data["total_candles"] == 60
        assert data["warmup_status"] in ["READY", "PARTIAL_WARMUP"]
        assert "sma" in data["indicators"]
        assert "rsi" in data["indicators"]
        assert "latest" in data
        assert data["latest"]["close"] > 0

    def test_post_features_engineer_endpoint(self):
        candles = generate_synthetic_candles(60, trend=0.1)
        payload = {
            "symbol": "TCS",
            "candles": candles,
            "drop_na": False,
        }

        response = client.post("/api/features/engineer", json=payload)
        assert response.status_code == 200
        data = response.json()

        assert data["symbol"] == "TCS"
        assert data["total_rows"] == 60
        assert data["feature_count"] > 10
        assert len(data["features"]) == 60

    def test_rejects_empty_candles(self):
        response = client.post("/api/indicators/compute", json={"symbol": "INFY", "candles": []})
        assert response.status_code == 422  # Pydantic validation error min_length=1

    def test_rejects_invalid_ohlc(self):
        invalid_payloads = [
            {
                "timestamp": "2025-01-01T09:15:00Z",
                "open": 100.0,
                "high": 90.0,   # High < Low
                "low": 105.0,
                "close": 95.0,
                "volume": 1000,
            },
            {
                "timestamp": "2025-01-01T09:15:00Z",
                "open": 100.0,
                "high": 101.0,  # High < Close
                "low": 98.0,
                "close": 103.0,
                "volume": 1000,
            },
            {
                "timestamp": "2025-01-01T09:15:00Z",
                "open": 100.0,
                "high": 105.0,
                "low": 102.0,   # Low > Open
                "close": 104.0,
                "volume": 1000,
            },
            {
                "timestamp": "2025-01-01T09:15:00Z",
                "open": 0.0,    # Non-positive price
                "high": 102.0,
                "low": 0.0,
                "close": 101.0,
                "volume": 1000,
            },
            {
                "timestamp": "not-a-timestamp",
                "open": 100.0,
                "high": 102.0,
                "low": 99.0,
                "close": 101.0,
                "volume": 1000,
            },
        ]
        for candle in invalid_payloads:
            payload = {"symbol": "INVALID", "candles": [candle]}
            response = client.post("/api/indicators/compute", json=payload)
            assert response.status_code == 422
            feat_resp = client.post("/api/features/engineer", json=payload)
            assert feat_resp.status_code == 422

    def test_post_indicators_dedup_and_preserves_23_features_order(self):
        candles = generate_synthetic_candles(60, trend=0.1)
        dup_candle = dict(candles[-1])
        dup_candle["timestamp"] = dup_candle["timestamp"].replace("+00:00", "Z")
        with_dups = list(reversed(candles)) + [dup_candle]

        ind_resp = client.post("/api/indicators/compute", json={"symbol": "RELIANCE", "candles": with_dups})
        assert ind_resp.status_code == 200
        ind_data = ind_resp.json()
        assert ind_data["total_candles"] == 60
        assert len(ind_data["indicators"]["timestamps"]) == 60

        feat_resp = client.post("/api/features/engineer", json={"symbol": "RELIANCE", "candles": with_dups, "drop_na": False})
        assert feat_resp.status_code == 200
        feat_data = feat_resp.json()
        assert feat_data["total_rows"] == 60
        assert feat_data["feature_count"] == 23
        assert feat_data["feature_names"] == EXPECTED_23_FEATURES

    def test_feature_causality_and_250_bar_warmup_boundaries(self):
        candles = generate_synthetic_candles(250, trend=0.4, base_price=1000.0)
        mutated = [dict(c) for c in candles]
        for i in range(210, 250):
            mutated[i]["open"] *= 3.0
            mutated[i]["high"] *= 3.0
            mutated[i]["low"] *= 3.0
            mutated[i]["close"] *= 3.0
            mutated[i]["volume"] *= 5

        pipeline = FeatureEngineeringPipeline()
        res_orig = pipeline.extract_features(candles, drop_na=False)
        res_mut = pipeline.extract_features(mutated, drop_na=False)

        assert res_orig["feature_names"] == EXPECTED_23_FEATURES
        assert res_orig["metadata"]["warmup_status"] == "READY"
        assert res_orig["metadata"]["max_period_needed"] == 200

        # Warm-up boundary check: SMA-200 dependent features are None before index 199, non-None from index 199
        assert res_orig["features"][198]["price_to_sma200"] is None
        assert res_orig["features"][198]["trend_alignment"] is None
        assert res_orig["features"][199]["price_to_sma200"] is not None
        assert res_orig["features"][199]["trend_alignment"] is not None

        # Zero look-ahead bias: all 23 features on indices 0..209 must be unaffected by 210..249 mutations
        for idx in range(210):
            for name in EXPECTED_23_FEATURES:
                assert res_orig["features"][idx][name] == res_mut["features"][idx][name]
