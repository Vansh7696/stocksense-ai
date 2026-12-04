"""
StockSense AI — Model Monitoring & Feature Drift API Endpoints
"""

from typing import Dict, List, Any, Optional
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.services.drift_monitoring import drift_monitor
from app.services.telemetry import ml_telemetry

router = APIRouter(prefix="/api/monitoring", tags=["Model Monitoring & Drift Detection"])


class DriftThresholds(BaseModel):
    warning_psi: float = Field(default=0.10, ge=0.01, le=2.0)
    critical_psi: float = Field(default=0.25, ge=0.05, le=5.0)
    ks_alpha: float = Field(default=0.05, gt=0.0, lt=1.0)
    warning_missing_ratio: float = Field(default=0.05, ge=0.0, le=1.0)
    critical_missing_ratio: float = Field(default=0.20, ge=0.0, le=1.0)


class DriftAnalysisRequest(BaseModel):
    features: Dict[str, List[float]] = Field(
        ...,
        description="Dictionary mapping feature names to arrays of current observation values.",
        json_schema_extra={
            "example": {
                "rsi_14": [48.5, 51.2, 53.0, 49.8],
                "price_to_sma20": [0.012, 0.015, -0.005, 0.008],
            }
        },
    )
    baseline_features: Optional[Dict[str, List[float]]] = Field(
        default=None,
        description="Optional empirical reference feature arrays from permitted training partitions.",
    )
    thresholds: Optional[DriftThresholds] = Field(
        default=None,
        description="Optional configurable warning/critical thresholds for PSI, KS, and missingness.",
    )
    require_empirical_baseline: bool = Field(
        default=False,
        description="When true, rejects synthetic default baselines and requires empirical training data.",
    )


class DriftCalibrationRequest(BaseModel):
    features: Dict[str, List[float]] = Field(
        ...,
        description="Empirical permitted training feature arrays (min 10 finite values per feature).",
    )
    source: str = Field(default="EMPIRICAL_TRAINING", max_length=64)


@router.post("/drift/analyze", summary="Analyze Batch Feature Drift & Data Quality")
async def analyze_feature_drift(payload: DriftAnalysisRequest) -> Dict[str, Any]:
    """
    Computes statistical drift metrics (quantile/categorical PSI, KS/Chi-Square tests,
    Wasserstein distance, missingness & out-of-bounds checks) against empirical or default baselines.
    """
    if not payload.features:
        raise HTTPException(status_code=400, detail="Features dictionary cannot be empty.")

    try:
        results = drift_monitor.analyze_batch(
            payload.features,
            baseline_features=payload.baseline_features,
            thresholds=payload.thresholds.model_dump() if payload.thresholds else None,
            require_empirical_baseline=payload.require_empirical_baseline,
        )
        return {"status": "success", "data": results}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to analyze feature drift: {str(e)}")


@router.post("/drift/calibrate", summary="Calibrate Empirical Feature Reference Baselines")
async def calibrate_drift_baselines(payload: DriftCalibrationRequest) -> Dict[str, Any]:
    """Updates reference feature distributions using verified non-quarantined training observations."""
    if not payload.features:
        raise HTTPException(status_code=400, detail="Calibration features dictionary cannot be empty.")
    result = drift_monitor.calibrate_from_features(payload.features, source=payload.source)
    if result["calibrated_count"] == 0:
        raise HTTPException(status_code=400, detail="No valid features with >= 10 finite observations were calibrated.")
    return {"status": "success", "data": result}


@router.get("/drift/status", summary="Get Current Feature Drift Telemetry Snapshot")
async def get_drift_status() -> Dict[str, Any]:
    """
    Returns the latest recorded feature drift metrics across all monitored features
    along with active baseline source provenance and thresholds.
    """
    return {
        "status": "success",
        "baseline_source": drift_monitor.baseline_source,
        "calibrated_at_utc": drift_monitor.calibrated_at_utc,
        "thresholds": {
            "warning_psi": drift_monitor.warning_psi,
            "critical_psi": drift_monitor.critical_psi,
            "ks_alpha": drift_monitor.ks_alpha,
        },
        "drift_telemetry": ml_telemetry.drift_metrics,
    }
