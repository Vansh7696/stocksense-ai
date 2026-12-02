"""
StockSense AI — ML Service Health, Liveness, and Readiness Endpoints
Provides separate liveness (/health, /health/live) and readiness (/health/ready)
probes so container orchestrators and the Express gateway can distinguish
process aliveness from active champion model readiness.
"""

import time
from typing import Any, Dict, List
from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from app.config import settings, target_settings
from app.services.telemetry import START_TIME

router = APIRouter(tags=["Health"])


def _get_readiness_state(request: Request) -> Dict[str, Any]:
    """
    Inspects application state to determine whether active champion models
    are loaded into memory and ready to serve directional inference.
    """
    inference_service = getattr(request.app.state, "inference_service", None)
    load_error = getattr(request.app.state, "models_load_error", None)

    active_models: Dict[int, Any] = {}
    expected_horizons: List[int] = list(target_settings.default_horizons)

    if inference_service is not None:
        active_models = getattr(inference_service, "_active_models", {}) or {}
        manifest_cache = getattr(inference_service, "_manifest_cache", None)
        if isinstance(manifest_cache, dict):
            manifest_champs = manifest_cache.get("active_champions")
            if isinstance(manifest_champs, dict) and manifest_champs:
                expected_horizons = sorted(int(h) for h in manifest_champs.keys())

    active_horizons = sorted(int(h) for h in active_models.keys())
    loaded_count = len(active_horizons)
    ready = (
        inference_service is not None
        and loaded_count > 0
        and all(h in active_models for h in expected_horizons)
    )

    reason = None
    if not ready:
        if load_error:
            reason = str(load_error)
        elif inference_service is None:
            reason = "Inference service has not initialized active models"
        else:
            missing = [h for h in expected_horizons if h not in active_models]
            reason = f"Missing active champion models for horizons: {missing}"

    return {
        "ready": ready,
        "models_loaded": ready,
        "loaded_models_count": loaded_count,
        "active_horizons": active_horizons,
        "expected_horizons": expected_horizons,
        "reason": reason,
    }


@router.get("/health", summary="Service Liveness & Readiness Summary")
async def health_check(request: Request):
    """
    Liveness-first health check returning HTTP 200 whenever the FastAPI process is alive,
    enriched with non-breaking model readiness telemetry.
    """
    readiness = _get_readiness_state(request)
    return {
        "status": "UP",
        "service": "stocksense-ml-service",
        "version": settings.version,
        "environment": settings.env,
        "uptime_seconds": round(time.time() - START_TIME, 2),
        "engine": "FastAPI / Python",
        "ready": readiness["ready"],
        "models_loaded": readiness["models_loaded"],
        "loaded_models_count": readiness["loaded_models_count"],
        "active_horizons": readiness["active_horizons"],
    }


@router.get("/health/live", summary="Container Liveness Probe")
async def liveness_check():
    """Lightweight liveness probe confirming the ASGI worker event loop responds."""
    return {
        "status": "UP",
        "alive": True,
        "service": "stocksense-ml-service",
        "version": settings.version,
        "uptime_seconds": round(time.time() - START_TIME, 2),
    }


@router.get("/health/ready", summary="Inference Readiness Probe")
async def readiness_check(request: Request):
    """
    Fail-closed readiness probe returning HTTP 200 only when active champion models
    are verified and loaded in memory; otherwise returns HTTP 503.
    """
    readiness = _get_readiness_state(request)
    payload: Dict[str, Any] = {
        "status": "READY" if readiness["ready"] else "NOT_READY",
        "ready": readiness["ready"],
        "service": "stocksense-ml-service",
        "version": settings.version,
        "environment": settings.env,
        "uptime_seconds": round(time.time() - START_TIME, 2),
        "models_loaded": readiness["models_loaded"],
        "loaded_models_count": readiness["loaded_models_count"],
        "active_horizons": readiness["active_horizons"],
    }
    if not readiness["ready"]:
        payload["reason"] = readiness["reason"]
        return JSONResponse(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, content=payload)

    return payload
