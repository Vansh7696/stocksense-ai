"""
StockSense AI — Milestone 6C.3 & Phase 3 Milestone 1: Feature Drift & Data Quality Monitoring Engine

Statistical methodology by feature type:
1. BOUNDED_OSCILLATOR (rsi_14, rsi_normalized, rsi_slope_5, bb_percent_b):
   Quantile-binned Population Stability Index (PSI) + two-sample Kolmogorov-Smirnov (KS)
   + 1D Wasserstein distance. Assumes stationarity within bounded oscillator limits.
2. PRICE_RATIO / RETURN (price_to_sma*, price_to_ema*, ma_spread_*, bb_zscore, macd_hist*, return_*):
   Quantile-binned PSI + two-sample KS + 1D Wasserstein distance. Captures regime mean/scale shifts
   relative to calibrated training distributions (<= MAX_TRAINING_DATE).
3. VOLATILITY / VOLUME_RATIO (atr_pct, volatility_20d, bb_bandwidth, relative_volume_20):
   Quantile-binned PSI + two-sample KS + 1D Wasserstein distance on non-negative right-skewed inputs.
   Event-driven right-tail spikes should be evaluated alongside model calibration before retraining.
4. DISCRETE_ORDINAL (trend_alignment):
   Discrete category-mass PSI + Pearson Chi-Square proportion comparison (+ KS diagnostic), avoiding
   quantile bin collapse when observations share repeated discrete values.

Important note: Feature distribution shift indicates input regime or pipeline changes; it does not by
itself prove predictive model failure and must be interpreted alongside realized performance & data quality.
"""

import datetime
import os
from typing import Dict, List, Tuple, Any, Optional, Sequence
import numpy as np
from scipy import stats

from app.services.splitting import APPROVED_FEATURE_ALLOWLIST
from app.services.telemetry import ml_telemetry

DEFAULT_WARNING_PSI = 0.10
DEFAULT_CRITICAL_PSI = 0.25
DEFAULT_KS_ALPHA = 0.05
DEFAULT_WARNING_MISSING_RATIO = 0.05
DEFAULT_CRITICAL_MISSING_RATIO = 0.20
MIN_DRIFT_SAMPLE_SIZE = 10

FEATURE_TYPE_MAP: Dict[str, str] = {
    "price_to_sma20": "PRICE_RATIO",
    "price_to_sma50": "PRICE_RATIO",
    "price_to_sma200": "PRICE_RATIO",
    "price_to_ema12": "PRICE_RATIO",
    "price_to_ema26": "PRICE_RATIO",
    "price_to_ema50": "PRICE_RATIO",
    "ma_spread_50_200": "PRICE_RATIO",
    "ma_spread_20_50": "PRICE_RATIO",
    "macd_hist": "PRICE_RATIO",
    "macd_hist_normalized": "PRICE_RATIO",
    "bb_zscore": "PRICE_RATIO",
    "rsi_14": "BOUNDED_OSCILLATOR",
    "rsi_normalized": "BOUNDED_OSCILLATOR",
    "rsi_slope_5": "BOUNDED_OSCILLATOR",
    "bb_percent_b": "BOUNDED_OSCILLATOR",
    "atr_pct": "VOLATILITY",
    "volatility_20d": "VOLATILITY",
    "bb_bandwidth": "VOLATILITY",
    "relative_volume_20": "VOLUME_RATIO",
    "return_1d": "RETURN",
    "return_5d": "RETURN",
    "return_21d": "RETURN",
    "trend_alignment": "DISCRETE_ORDINAL",
}


def classify_feature_type(feature_name: str) -> str:
    """Returns canonical statistical feature type for method selection."""
    if feature_name in FEATURE_TYPE_MAP:
        return FEATURE_TYPE_MAP[feature_name]
    lower = feature_name.lower()
    if "trend" in lower or "regime" in lower or "signal" in lower:
        return "DISCRETE_ORDINAL"
    if "rsi" in lower or "percent_b" in lower:
        return "BOUNDED_OSCILLATOR"
    if "atr" in lower or "volatil" in lower or "bandwidth" in lower:
        return "VOLATILITY"
    if "volume" in lower:
        return "VOLUME_RATIO"
    if "return" in lower:
        return "RETURN"
    return "PRICE_RATIO"


def calculate_psi(
    baseline: np.ndarray,
    current: np.ndarray,
    num_bins: int = 10,
    epsilon: float = 1e-4,
) -> float:
    """
    Computes the Population Stability Index (PSI) between a baseline feature distribution
    and an incoming production feature distribution.
    Handles duplicate quantile bin edges safely for low-cardinality continuous inputs.
    """
    clean_base = baseline[np.isfinite(baseline)]
    clean_curr = current[np.isfinite(current)]

    if len(clean_base) == 0 or len(clean_curr) == 0:
        return 0.0

    quantiles = np.linspace(0, 100, num_bins + 1)
    raw_edges = np.percentile(clean_base, quantiles)
    unique_interior = np.unique(raw_edges[1:-1])

    if len(unique_interior) == 0:
        return calculate_categorical_psi(clean_base, clean_curr, epsilon=epsilon)

    bin_edges = np.concatenate(([-np.inf], unique_interior, [np.inf]))
    base_counts, _ = np.histogram(clean_base, bins=bin_edges)
    curr_counts, _ = np.histogram(clean_curr, bins=bin_edges)

    base_pct = np.where(base_counts / len(clean_base) == 0, epsilon, base_counts / len(clean_base))
    curr_pct = np.where(curr_counts / len(clean_curr) == 0, epsilon, curr_counts / len(clean_curr))

    base_pct = base_pct / np.sum(base_pct)
    curr_pct = curr_pct / np.sum(curr_pct)

    psi_value = np.sum((curr_pct - base_pct) * np.log(curr_pct / base_pct))
    return float(max(0.0, psi_value))


def calculate_categorical_psi(
    baseline: np.ndarray,
    current: np.ndarray,
    epsilon: float = 1e-4,
) -> float:
    """Computes PSI across discrete category proportions for ordinal/discrete features."""
    clean_base = baseline[np.isfinite(baseline)]
    clean_curr = current[np.isfinite(current)]

    if len(clean_base) == 0 or len(clean_curr) == 0:
        return 0.0

    categories = np.union1d(np.unique(clean_base), np.unique(clean_curr))
    base_probs = np.array(
        [max(epsilon, float(np.sum(clean_base == cat)) / len(clean_base)) for cat in categories],
        dtype=np.float64,
    )
    curr_probs = np.array(
        [max(epsilon, float(np.sum(clean_curr == cat)) / len(clean_curr)) for cat in categories],
        dtype=np.float64,
    )
    base_probs /= np.sum(base_probs)
    curr_probs /= np.sum(curr_probs)

    psi_value = np.sum((curr_probs - base_probs) * np.log(curr_probs / base_probs))
    return float(max(0.0, psi_value))


def calculate_chi2_test(baseline: np.ndarray, current: np.ndarray) -> Tuple[float, float]:
    """Two-sample contingency Chi-Square test for discrete/ordinal feature distributions."""
    clean_base = baseline[np.isfinite(baseline)]
    clean_curr = current[np.isfinite(current)]

    if len(clean_base) == 0 or len(clean_curr) == 0:
        return 0.0, 1.0

    categories = np.union1d(np.unique(clean_base), np.unique(clean_curr))
    if len(categories) <= 1:
        return 0.0, 1.0

    base_counts = np.array([int(np.sum(clean_base == cat)) for cat in categories])
    curr_counts = np.array([int(np.sum(clean_curr == cat)) for cat in categories])
    table = np.vstack([base_counts, curr_counts])
    # Filter empty columns defensively
    valid_cols = np.sum(table, axis=0) > 0
    table = table[:, valid_cols]
    if table.shape[1] <= 1:
        return 0.0, 1.0

    chi2, pval, _, _ = stats.chi2_contingency(table)
    return float(chi2), float(pval)


def calculate_ks_test(
    baseline: np.ndarray,
    current: np.ndarray,
) -> Tuple[float, float]:
    """Performs two-sample Kolmogorov-Smirnov test returning (statistic, p_value)."""
    clean_base = baseline[np.isfinite(baseline)]
    clean_curr = current[np.isfinite(current)]

    if len(clean_base) == 0 or len(clean_curr) == 0:
        return 0.0, 1.0

    res = stats.ks_2samp(clean_base, clean_curr)
    return float(res.statistic), float(res.pvalue)


def calculate_wasserstein(baseline: np.ndarray, current: np.ndarray) -> float:
    """Computes 1D Earth Mover's (Wasserstein) distance between clean finite arrays."""
    clean_base = baseline[np.isfinite(baseline)]
    clean_curr = current[np.isfinite(current)]
    if len(clean_base) == 0 or len(clean_curr) == 0:
        return 0.0
    return float(stats.wasserstein_distance(clean_base, clean_curr))


def summarize_array_stats(arr: np.ndarray) -> Dict[str, Any]:
    """Computes summary moments & quantiles for finite entries."""
    clean = arr[np.isfinite(arr)]
    if len(clean) == 0:
        return {"count": 0, "mean": None, "std": None, "median": None, "iqr": None}
    q25, q75 = np.percentile(clean, [25, 75])
    return {
        "count": int(len(clean)),
        "mean": round(float(np.mean(clean)), 6),
        "std": round(float(np.std(clean)), 6),
        "median": round(float(np.median(clean)), 6),
        "iqr": round(float(q75 - q25), 6),
    }


def calculate_data_quality(
    raw_array: np.ndarray,
    min_bound: Optional[float] = None,
    max_bound: Optional[float] = None,
) -> Dict[str, Any]:
    """Evaluates missingness, infinities, and range constraint violation ratios."""
    total = len(raw_array)
    if total == 0:
        return {
            "total_count": 0,
            "missing_count": 0,
            "missing_ratio": 0.0,
            "nan_count": 0,
            "inf_count": 0,
            "out_of_bounds_ratio": 0.0,
        }

    nan_count = int(np.isnan(raw_array).sum())
    inf_count = int(np.isinf(raw_array).sum())
    missing_count = nan_count + inf_count
    missing_ratio = float(missing_count / total)

    out_of_bounds_count = 0
    clean = raw_array[np.isfinite(raw_array)]
    if len(clean) > 0:
        if min_bound is not None:
            out_of_bounds_count += int((clean < min_bound).sum())
        if max_bound is not None:
            out_of_bounds_count += int((clean > max_bound).sum())

    out_of_bounds_ratio = float(out_of_bounds_count / total)

    return {
        "total_count": total,
        "missing_count": missing_count,
        "missing_ratio": round(missing_ratio, 4),
        "nan_count": nan_count,
        "inf_count": inf_count,
        "out_of_bounds_ratio": round(out_of_bounds_ratio, 4),
    }


class FeatureDriftMonitor:
    """
    Manages reference baselines (both empirical training-calibrated and default startup bounds)
    and executes statistically typed multi-feature drift and data-quality analysis.
    """

    def __init__(self):
        self.baselines: Dict[str, np.ndarray] = {}
        self.feature_bounds: Dict[str, Tuple[float, float]] = {}
        self.baseline_source: str = "SYNTHETIC_DEFAULT"
        self.calibrated_at_utc: Optional[str] = None
        self.warning_psi: float = DEFAULT_WARNING_PSI
        self.critical_psi: float = DEFAULT_CRITICAL_PSI
        self.ks_alpha: float = DEFAULT_KS_ALPHA
        self._initialize_default_baselines()

    def _initialize_default_baselines(self):
        """
        Fallback calibration distributions across the 23 approved features when empirical
        baseline samples have not yet been supplied from permitted training partitions.
        """
        np.random.seed(42)
        sample_size = 500

        for feat in APPROVED_FEATURE_ALLOWLIST:
            if feat == "trend_alignment":
                base = np.random.choice([-1.0, 0.0, 1.0], size=sample_size, p=[0.25, 0.40, 0.35]).astype(np.float64)
                bounds = (-1.0, 1.0)
            elif "rsi_14" == feat:
                base = np.clip(np.random.normal(loc=50.0, scale=12.0, size=sample_size), 0.0, 100.0)
                bounds = (0.0, 100.0)
            elif "rsi_normalized" == feat:
                base = np.clip(np.random.normal(loc=0.0, scale=0.24, size=sample_size), -1.0, 1.0)
                bounds = (-1.0, 1.0)
            elif "bb_percent_b" in feat:
                base = np.random.normal(loc=0.5, scale=0.25, size=sample_size)
                bounds = (-0.5, 1.5)
            elif "atr_pct" in feat:
                base = np.abs(np.random.normal(loc=1.5, scale=0.8, size=sample_size))
                bounds = (0.0, 15.0)
            elif "relative_volume" in feat:
                base = np.abs(np.random.normal(loc=1.0, scale=0.45, size=sample_size))
                bounds = (0.0, 20.0)
            elif "sma" in feat or "ema" in feat or "ma_spread" in feat:
                base = np.random.normal(loc=0.005, scale=0.03, size=sample_size)
                bounds = (-0.35, 0.35)
            else:
                base = np.random.normal(loc=0.0, scale=0.02, size=sample_size)
                bounds = (-0.50, 0.50)

            self.baselines[feat] = base
            self.feature_bounds[feat] = bounds

    def set_feature_baseline(self, feature_name: str, baseline_values: Sequence[float]):
        """Sets or updates empirical baseline reference observations for a single feature."""
        arr = np.asarray(baseline_values, dtype=np.float64)
        clean = arr[np.isfinite(arr)]
        if len(clean) < 10:
            raise ValueError(f"Baseline sample for '{feature_name}' must contain at least 10 finite observations.")
        self.baselines[feature_name] = clean
        self.feature_bounds[feature_name] = (float(np.min(clean)), float(np.max(clean)))
        self.baseline_source = "EMPIRICAL_TRAINING"
        self.calibrated_at_utc = datetime.datetime.now(datetime.timezone.utc).isoformat()

    def calibrate_from_features(
        self,
        features_dict: Dict[str, Sequence[float]],
        source: str = "EMPIRICAL_TRAINING",
    ) -> Dict[str, Any]:
        """Calibrates baselines across multiple features from permitted historical training data."""
        calibrated = []
        skipped = {}
        for feat, vals in features_dict.items():
            if feat not in APPROVED_FEATURE_ALLOWLIST and feat not in self.baselines:
                skipped[feat] = "UNAPPROVED_FEATURE"
                continue
            arr = np.asarray(vals, dtype=np.float64)
            clean = arr[np.isfinite(arr)]
            if len(clean) < 10:
                skipped[feat] = f"INSUFFICIENT_OBSERVATIONS ({len(clean)} < 10)"
                continue
            self.baselines[feat] = clean
            self.feature_bounds[feat] = (float(np.min(clean)), float(np.max(clean)))
            calibrated.append(feat)

        if calibrated:
            self.baseline_source = source
            self.calibrated_at_utc = datetime.datetime.now(datetime.timezone.utc).isoformat()

        return {
            "calibrated_count": len(calibrated),
            "calibrated_features": calibrated,
            "skipped": skipped,
            "baseline_source": self.baseline_source,
            "calibrated_at_utc": self.calibrated_at_utc,
        }

    def analyze_feature(
        self,
        feature_name: str,
        current_values: Sequence[float],
        baseline_override: Optional[Sequence[float]] = None,
        thresholds: Optional[Dict[str, float]] = None,
        record_telemetry: bool = True,
        require_empirical_baseline: bool = False,
    ) -> Dict[str, Any]:
        """Analyzes a current observation array against empirical or calibrated baseline."""
        curr = np.asarray(current_values, dtype=np.float64)
        curr_clean = curr[np.isfinite(curr)]
        feat_type = classify_feature_type(feature_name)

        th = thresholds or {}
        warning_psi = float(th.get("warning_psi", self.warning_psi))
        critical_psi = float(th.get("critical_psi", self.critical_psi))
        ks_alpha = float(th.get("ks_alpha", self.ks_alpha))
        warning_missing = float(th.get("warning_missing_ratio", DEFAULT_WARNING_MISSING_RATIO))
        critical_missing = float(th.get("critical_missing_ratio", DEFAULT_CRITICAL_MISSING_RATIO))

        is_prod = os.getenv("ENV", "").lower() == "production" or os.getenv("APP_ENV", "").lower() == "production"

        if baseline_override is not None:
            base_raw = np.asarray(baseline_override, dtype=np.float64)
            base = base_raw[np.isfinite(base_raw)]
            bounds = (float(np.min(base)), float(np.max(base))) if len(base) > 0 else (None, None)
            baseline_origin = "EMPIRICAL_PER_REQUEST"
        elif (require_empirical_baseline or is_prod) and self.baseline_source == "SYNTHETIC_DEFAULT":
            base = np.array([], dtype=np.float64)
            bounds = (None, None)
            baseline_origin = "UNAVAILABLE"
        else:
            base = self.baselines.get(feature_name)
            bounds = self.feature_bounds.get(feature_name, (None, None))
            baseline_origin = self.baseline_source

        quality = calculate_data_quality(curr, bounds[0], bounds[1])
        if len(curr) == 0:
            quality["missing_ratio"] = 1.0
        curr_stats = summarize_array_stats(curr)
        base_stats = summarize_array_stats(base) if base is not None else {"count": 0, "mean": None, "std": None, "median": None, "iqr": None}

        if len(curr_clean) == 0:
            if record_telemetry:
                ml_telemetry.record_feature_drift(
                    feature=feature_name,
                    psi=None,
                    status="MISSING_FEATURE",
                    missing_ratio=quality["missing_ratio"],
                    severity="CRITICAL",
                )
            return {
                "feature": feature_name,
                "feature_type": feat_type,
                "statistical_method": "NONE",
                "baseline_source": baseline_origin,
                "psi": None,
                "status": "MISSING_FEATURE",
                "severity": "CRITICAL",
                "sample_sufficient": False,
                "ks_statistic": None,
                "ks_pvalue": None,
                "wasserstein_distance": None,
                "baseline_stats": base_stats,
                "current_stats": curr_stats,
                "thresholds": {"warning_psi": warning_psi, "critical_psi": critical_psi, "ks_alpha": ks_alpha},
                "quality": quality,
                "advisory": "No finite current observations available for this feature; cannot compute drift.",
            }

        if base is None or len(base) == 0:
            fail_status = "UNAVAILABLE_EMPIRICAL_BASELINE" if baseline_origin == "UNAVAILABLE" else "UNKNOWN_BASELINE"
            if record_telemetry:
                ml_telemetry.record_feature_drift(
                    feature=feature_name,
                    psi=None,
                    status=fail_status,
                    missing_ratio=quality["missing_ratio"],
                    severity="WARNING",
                )
            return {
                "feature": feature_name,
                "feature_type": feat_type,
                "statistical_method": "NONE",
                "baseline_source": "UNAVAILABLE",
                "psi": None,
                "status": fail_status,
                "severity": "WARNING",
                "sample_sufficient": False,
                "ks_statistic": None,
                "ks_pvalue": None,
                "wasserstein_distance": None,
                "baseline_stats": base_stats,
                "current_stats": curr_stats,
                "thresholds": {"warning_psi": warning_psi, "critical_psi": critical_psi, "ks_alpha": ks_alpha},
                "quality": quality,
                "advisory": "No empirical non-quarantined reference baseline available for this feature.",
            }

        if len(curr_clean) < MIN_DRIFT_SAMPLE_SIZE or len(base) < MIN_DRIFT_SAMPLE_SIZE:
            if record_telemetry:
                ml_telemetry.record_feature_drift(
                    feature=feature_name,
                    psi=None,
                    status="INSUFFICIENT_SAMPLE_SIZE",
                    missing_ratio=quality["missing_ratio"],
                    severity="WARNING",
                )
            return {
                "feature": feature_name,
                "feature_type": feat_type,
                "statistical_method": "NONE",
                "baseline_source": baseline_origin,
                "psi": None,
                "status": "INSUFFICIENT_SAMPLE_SIZE",
                "severity": "WARNING",
                "sample_sufficient": False,
                "ks_statistic": None,
                "ks_pvalue": None,
                "wasserstein_distance": None,
                "baseline_stats": base_stats,
                "current_stats": curr_stats,
                "thresholds": {"warning_psi": warning_psi, "critical_psi": critical_psi, "ks_alpha": ks_alpha},
                "quality": quality,
                "advisory": (
                    f"Insufficient sample size for statistical drift test "
                    f"(baseline={len(base)}, current={len(curr_clean)}, required>={MIN_DRIFT_SAMPLE_SIZE})."
                ),
            }

        if feat_type == "DISCRETE_ORDINAL":
            psi = calculate_categorical_psi(base, curr)
            stat_val, p_val = calculate_chi2_test(base, curr)
            ks_stat, ks_pval = calculate_ks_test(base, curr)
            method = "CATEGORICAL_PSI_AND_CHI2"
            primary_stat = stat_val
            primary_pval = p_val
        else:
            psi = calculate_psi(base, curr)
            ks_stat, ks_pval = calculate_ks_test(base, curr)
            method = "QUANTILE_PSI_AND_KS"
            primary_stat = ks_stat
            primary_pval = ks_pval

        wasserstein_dist = calculate_wasserstein(base, curr)

        if psi < warning_psi:
            status = "STABLE"
        elif psi < critical_psi:
            status = "MODERATE_DRIFT"
        else:
            status = "SIGNIFICANT_DRIFT"

        if psi >= critical_psi or quality["missing_ratio"] >= critical_missing:
            severity = "CRITICAL"
            advisory = (
                "Distribution shift or missingness exceeded critical threshold; inspect market regime, "
                "corporate actions, or upstream indicator warm-up before treating forecasts as degraded."
            )
        elif psi >= warning_psi or quality["missing_ratio"] >= warning_missing:
            severity = "WARNING"
            advisory = "Moderate feature shift detected; continue monitoring alongside realized accuracy."
        else:
            severity = "NORMAL"
            advisory = "Feature distribution remains consistent with reference baseline."

        if record_telemetry:
            ml_telemetry.record_feature_drift(
                feature=feature_name,
                psi=psi,
                status=status,
                missing_ratio=quality["missing_ratio"],
                severity=severity,
            )

        return {
            "feature": feature_name,
            "feature_type": feat_type,
            "statistical_method": method,
            "baseline_source": baseline_origin,
            "psi": round(psi, 4),
            "status": status,
            "severity": severity,
            "sample_sufficient": True,
            "ks_statistic": round(ks_stat, 4),
            "ks_pvalue": round(ks_pval, 6),
            "primary_test_statistic": round(primary_stat, 4),
            "primary_test_pvalue": round(primary_pval, 6),
            "wasserstein_distance": round(wasserstein_dist, 6),
            "distribution_shifted": bool(primary_pval < ks_alpha),
            "baseline_stats": base_stats,
            "current_stats": curr_stats,
            "thresholds": {"warning_psi": warning_psi, "critical_psi": critical_psi, "ks_alpha": ks_alpha},
            "quality": quality,
            "advisory": advisory,
        }

    def analyze_batch(
        self,
        features_dict: Dict[str, Sequence[float]],
        baseline_features: Optional[Dict[str, Sequence[float]]] = None,
        thresholds: Optional[Dict[str, float]] = None,
        require_empirical_baseline: bool = False,
    ) -> Dict[str, Any]:
        """Analyzes a multi-feature observation dictionary with optional per-request baselines."""
        results = {}
        stable_count = 0
        warning_count = 0
        critical_count = 0
        insufficient_count = 0

        for feat, values in features_dict.items():
            override = baseline_features.get(feat) if isinstance(baseline_features, dict) else None
            if feat in APPROVED_FEATURE_ALLOWLIST or feat in self.baselines or override is not None:
                res = self.analyze_feature(
                    feat,
                    values,
                    baseline_override=override,
                    thresholds=thresholds,
                    require_empirical_baseline=require_empirical_baseline,
                )
                results[feat] = res
                if res.get("sample_sufficient") is False:
                    insufficient_count += 1
                if res["severity"] == "NORMAL":
                    stable_count += 1
                elif res["severity"] == "WARNING":
                    warning_count += 1
                else:
                    critical_count += 1

        total_analyzed = len(results)
        health_score = round(stable_count / total_analyzed, 4) if total_analyzed > 0 else 1.0
        overall_severity = (
            "CRITICAL" if critical_count > 0 else ("WARNING" if warning_count > 0 else "NORMAL")
        )
        effective_baseline_source = (
            "EMPIRICAL_PER_REQUEST"
            if baseline_features
            else ("UNAVAILABLE" if (require_empirical_baseline and self.baseline_source == "SYNTHETIC_DEFAULT") else self.baseline_source)
        )

        return {
            "features_analyzed": total_analyzed,
            "stable_features_count": stable_count,
            "warning_features_count": warning_count,
            "critical_features_count": critical_count,
            "insufficient_or_missing_count": insufficient_count,
            "drifting_features_count": warning_count + critical_count,
            "overall_severity": overall_severity,
            "overall_health_score": health_score,
            "baseline_source": effective_baseline_source,
            "calibrated_at_utc": self.calibrated_at_utc,
            "feature_details": results,
        }


# Global drift monitor singleton
drift_monitor = FeatureDriftMonitor()
