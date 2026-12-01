"""
StockSense AI — ML Service Health, Liveness, Readiness & Lifespan Tests
"""

import types
from unittest.mock import patch
from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def test_root_endpoint():
    response = client.get("/")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert "StockSense AI" in data["service"]


def test_health_endpoint_liveness_fields():
    for path in ("/health", "/api/health"):
        response = client.get(path)
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "UP"
        assert data["service"] == "stocksense-ml-service"
        assert "uptime_seconds" in data
        assert isinstance(data["ready"], bool)
        assert isinstance(data["models_loaded"], bool)
        assert isinstance(data["loaded_models_count"], int)
        assert isinstance(data["active_horizons"], list)


def test_liveness_probe_returns_200():
    for path in ("/health/live", "/api/health/live"):
        response = client.get(path, headers={"X-Correlation-ID": "live-probe-trace-01"})
        assert response.status_code == 200
        assert response.headers.get("X-Correlation-ID") == "live-probe-trace-01"
        data = response.json()
        assert data["status"] == "UP"
        assert data["alive"] is True
        assert data["service"] == "stocksense-ml-service"
        assert "uptime_seconds" in data


def test_readiness_probe_503_when_models_unavailable():
    prev_svc = getattr(app.state, "inference_service", None)
    prev_err = getattr(app.state, "models_load_error", None)
    try:
        app.state.inference_service = None
        app.state.models_load_error = "ArtifactNotFoundError: missing model binaries"

        for path in ("/health/ready", "/api/health/ready"):
            resp = client.get(path, headers={"X-Correlation-ID": "ready-fail-trace-02"})
            assert resp.status_code == 503
            assert resp.headers.get("X-Correlation-ID") == "ready-fail-trace-02"
            data = resp.json()
            assert data["status"] == "NOT_READY"
            assert data["ready"] is False
            assert data["models_loaded"] is False
            assert data["loaded_models_count"] == 0
            assert "ArtifactNotFoundError" in data["reason"]

        # Liveness remains HTTP 200 even while readiness is 503
        live_resp = client.get("/health")
        assert live_resp.status_code == 200
        assert live_resp.json()["status"] == "UP"
        assert live_resp.json()["ready"] is False
    finally:
        app.state.inference_service = prev_svc
        app.state.models_load_error = prev_err


def test_readiness_probe_503_when_partial_horizons_loaded():
    prev_svc = getattr(app.state, "inference_service", None)
    prev_err = getattr(app.state, "models_load_error", None)
    try:
        app.state.inference_service = types.SimpleNamespace(
            _active_models={1: object(), 3: object()},
            _manifest_cache={"active_champions": {"1": {}, "3": {}, "5": {}}},
        )
        app.state.models_load_error = None

        resp = client.get("/api/health/ready")
        assert resp.status_code == 503
        data = resp.json()
        assert data["status"] == "NOT_READY"
        assert data["ready"] is False
        assert data["loaded_models_count"] == 2
        assert data["active_horizons"] == [1, 3]
        assert "[5]" in data["reason"]
    finally:
        app.state.inference_service = prev_svc
        app.state.models_load_error = prev_err


def test_readiness_probe_200_when_all_champions_loaded():
    prev_svc = getattr(app.state, "inference_service", None)
    prev_err = getattr(app.state, "models_load_error", None)
    try:
        app.state.inference_service = types.SimpleNamespace(
            _active_models={1: object(), 3: object(), 5: object()},
            _manifest_cache={"active_champions": {"1": {}, "3": {}, "5": {}}},
        )
        app.state.models_load_error = None

        for path in ("/health/ready", "/api/health/ready"):
            resp = client.get(path)
            assert resp.status_code == 200
            data = resp.json()
            assert data["status"] == "READY"
            assert data["ready"] is True
            assert data["models_loaded"] is True
            assert data["loaded_models_count"] == 3
            assert data["active_horizons"] == [1, 3, 5]

        health_resp = client.get("/api/health")
        assert health_resp.status_code == 200
        assert health_resp.json()["ready"] is True
        assert health_resp.json()["loaded_models_count"] == 3
    finally:
        app.state.inference_service = prev_svc
        app.state.models_load_error = prev_err


def test_lifespan_startup_populates_ready_state_and_handles_load_failure():
    class ReadyInferenceService:
        def __init__(self):
            self._active_models = {}
            self._manifest_cache = {"active_champions": {"1": {}, "3": {}, "5": {}}}

        def load_active_models(self):
            self._active_models = {1: object(), 3: object(), 5: object()}

    with patch("app.services.inference.InferenceService", ReadyInferenceService):
        with TestClient(app) as tc:
            ready_resp = tc.get("/health/ready")
            assert ready_resp.status_code == 200
            assert ready_resp.json()["loaded_models_count"] == 3

    class FailingInferenceService:
        def load_active_models(self):
            raise FileNotFoundError("Missing champion model.joblib")

    with patch("app.services.inference.InferenceService", FailingInferenceService):
        with TestClient(app) as tc:
            assert tc.get("/health").status_code == 200
            not_ready_resp = tc.get("/health/ready")
            assert not_ready_resp.status_code == 503
            assert "FileNotFoundError" in not_ready_resp.json()["reason"]
