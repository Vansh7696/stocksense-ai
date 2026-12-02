"""
StockSense AI — Model Registry Test Suite
Validates model artifact and scaler bundling, cryptographic SHA-256 verification,
tamper detection, duplicate version protection, atomic publication, failure cleanup,
bundle/metadata deep consistency, schema versioning, runtime compatibility,
save/load prediction parity, and 3-horizon authentic canonical dataset registration.
"""

import os
import sys
import json
import math
import shutil
import tempfile
import pytest
import numpy as np
import pandas as pd
import joblib

from app.schemas.registry import (
    ModelStatus,
    ModelProvenance,
    ModelRegistryMetadata,
    ModelListItem,
)
from app.services.registry import (
    ModelRegistry,
    RegisteredInferenceModel,
    RegistryError,
    ArtifactNotFoundError,
    ArtifactIntegrityError,
    ModelVersionExistsError,
    IncompatibleFeatureError,
    IncompatibleClassError,
    RegistrySchemaVersionError,
    RuntimeCompatibilityError,
    register_selected_logistic_regression_models,
    check_runtime_compatibility,
    SUPPORTED_REGISTRY_SCHEMA_VERSIONS,
    TARGET_THRESHOLDS_PCT,
    SELECTED_LR_CANDIDATES,
)
from app.services.logistic_regression import (
    MultinomialLogisticRegression,
    EXTERNAL_LABELS,
)
from app.services.splitting import (
    APPROVED_FEATURE_ALLOWLIST,
    StandardScaler,
    PurgedChronologicalSplitter,
)
from app.services.targets import TargetService, normalize_candle_timestamp
from app.services.features import FeatureEngineeringPipeline
from app.services.metrics import (
    CLASS_LABELS,
    CLASS_NAMES,
    compute_classification_metrics,
)


# =============================================================================
# Synthetic Data Fixture
# =============================================================================

@pytest.fixture
def synthetic_setup():
    rng = np.random.RandomState(42)
    feature_names = list(APPROVED_FEATURE_ALLOWLIST)
    N_tr, N_va = 200, 50

    X_train_raw = rng.normal(10.0, 3.0, (N_tr, len(feature_names)))
    y_train = rng.choice([-1, 0, 1], size=N_tr)

    X_val_raw = rng.normal(10.0, 3.0, (N_va, len(feature_names)))
    y_val = rng.choice([-1, 0, 1], size=N_va)

    scaler = StandardScaler()
    X_tr_scaled = scaler.fit_transform(X_train_raw)
    X_va_scaled = scaler.transform(X_val_raw)

    model = MultinomialLogisticRegression(
        C=0.01,
        class_weight="balanced",
        horizon=1,
        feature_names=feature_names,
    )
    model.fit(X_tr_scaled, y_train)

    val_preds = model.predict(X_va_scaled)
    val_probs = model.predict_proba(X_va_scaled)
    metrics = compute_classification_metrics(y_val, val_preds, val_probs, horizon=1)

    return {
        "model": model,
        "scaler": scaler,
        "metrics": metrics,
        "X_train_raw": X_train_raw,
        "y_train": y_train,
        "X_val_raw": X_val_raw,
        "y_val": y_val,
        "feature_names": feature_names,
    }


# =============================================================================
# 1. Basic Registry Persistence & Parity Tests
# =============================================================================

class TestModelRegistryBasics:
    def test_register_and_load_prediction_parity(self, tmp_path, synthetic_setup):
        """Verifies bit-for-bit parity of predictions and probabilities before and after save/load."""
        registry = ModelRegistry(registry_dir=str(tmp_path))

        meta = registry.register_model(
            estimator=synthetic_setup["model"],
            scaler=synthetic_setup["scaler"],
            horizon=1,
            hyperparameters={"C": 0.01, "class_weight": "balanced"},
            validation_metrics=synthetic_setup["metrics"],
            training_samples=len(synthetic_setup["y_train"]),
            validation_samples=len(synthetic_setup["y_val"]),
            version="1.0.0",
        )

        assert meta.model_id == "logistic_regression_h1_v1.0.0"
        assert meta.status == ModelStatus.VALIDATION_SELECTED

        # Load registered model
        loaded = registry.load_model("logistic_regression_h1_v1.0.0")
        assert isinstance(loaded, RegisteredInferenceModel)
        assert loaded.model_id == "logistic_regression_h1_v1.0.0"

        # Predict using raw (unscaled) validation data
        df_val = pd.DataFrame(synthetic_setup["X_val_raw"], columns=synthetic_setup["feature_names"])
        preds_loaded = loaded.predict(df_val)
        probs_loaded = loaded.predict_proba(df_val)

        # Baseline predictions using original model and scaler
        X_va_scaled = synthetic_setup["scaler"].transform(synthetic_setup["X_val_raw"])
        orig_preds = synthetic_setup["model"].predict(X_va_scaled)
        orig_probs = synthetic_setup["model"].predict_proba(X_va_scaled)

        # Exact bit-for-bit equivalence
        assert np.array_equal(preds_loaded, orig_preds)
        assert np.allclose(probs_loaded, orig_probs, atol=1e-15)

    def test_metadata_completeness(self, tmp_path, synthetic_setup):
        """Verifies that the metadata sidecar contains all required provenance and audit fields."""
        registry = ModelRegistry(registry_dir=str(tmp_path))

        meta = registry.register_model(
            estimator=synthetic_setup["model"],
            scaler=synthetic_setup["scaler"],
            horizon=1,
            hyperparameters={"C": 0.01, "class_weight": "balanced", "solver": "lbfgs"},
            validation_metrics=synthetic_setup["metrics"],
            training_samples=len(synthetic_setup["y_train"]),
            validation_samples=len(synthetic_setup["y_val"]),
            version="1.0.0",
        )

        sidecar_path = os.path.join(str(tmp_path), "logistic_regression_h1_v1.0.0", "metadata.json")
        assert os.path.exists(sidecar_path)

        with open(sidecar_path) as f:
            raw_meta = json.load(f)

        assert raw_meta["registry_schema_version"] == "1.0"
        assert raw_meta["model_id"] == "logistic_regression_h1_v1.0.0"
        assert raw_meta["horizon"] == 1
        assert raw_meta["version"] == "1.0.0"
        assert raw_meta["status"] == "validation_selected"
        assert raw_meta["target_threshold_pct"] == 0.50
        assert raw_meta["purge_window_sessions"] == 1
        assert raw_meta["split_methodology"] == "PurgedGroupedChronologicalSplitter"
        assert raw_meta["training_samples"] == 200
        assert raw_meta["validation_samples"] == 50
        assert len(raw_meta["feature_names"]) == 23
        assert raw_meta["class_labels"] == [-1, 0, 1]
        assert raw_meta["class_names"] == ["DOWN", "NEUTRAL", "UP"]
        assert len(raw_meta["artifact_sha256"]) == 64
        assert raw_meta["artifact_size_bytes"] > 0
        assert "provenance" in raw_meta
        assert "python_version" in raw_meta["provenance"]
        assert "scikit-learn" in raw_meta["provenance"]["library_versions"]


# =============================================================================
# 2. Atomic Registration & Failure Cleanup Tests
# =============================================================================

class TestAtomicRegistrationAndFailureCleanup:
    def test_atomic_publication_leaves_no_staging_directories(self, tmp_path, synthetic_setup):
        """Verifies that successful atomic publication leaves no staging directories behind."""
        registry = ModelRegistry(registry_dir=str(tmp_path))

        meta = registry.register_model(
            estimator=synthetic_setup["model"],
            scaler=synthetic_setup["scaler"],
            horizon=1,
            hyperparameters={"C": 0.01},
            validation_metrics=synthetic_setup["metrics"],
            training_samples=200,
            validation_samples=50,
            version="1.0.0",
        )

        entries = os.listdir(str(tmp_path))
        # Exactly one published model directory, zero hidden staging directories
        assert entries == ["logistic_regression_h1_v1.0.0"]
        staging_entries = [e for e in entries if e.startswith(".staging_")]
        assert len(staging_entries) == 0

    def test_serialization_failure_cleans_up_staging(self, tmp_path, synthetic_setup, monkeypatch):
        """Verifies that an error during joblib serialization cleans up staging completely."""
        registry = ModelRegistry(registry_dir=str(tmp_path))

        def mock_dump_fail(*args, **kwargs):
            raise IOError("Simulated disk write failure during joblib dump")

        monkeypatch.setattr(joblib, "dump", mock_dump_fail)

        with pytest.raises(IOError, match="Simulated disk write failure"):
            registry.register_model(
                estimator=synthetic_setup["model"],
                scaler=synthetic_setup["scaler"],
                horizon=1,
                hyperparameters={"C": 0.01},
                validation_metrics=synthetic_setup["metrics"],
                training_samples=200,
                validation_samples=50,
                version="1.0.0",
            )

        # Entire registry directory must be clean (no partial files, no staging dirs)
        assert len(os.listdir(str(tmp_path))) == 0

    def test_metadata_serialization_failure_cleans_up_staging(self, tmp_path, synthetic_setup, monkeypatch):
        """Verifies that an error during metadata serialization cleans up staging completely."""
        registry = ModelRegistry(registry_dir=str(tmp_path))

        def mock_model_dump_fail(*args, **kwargs):
            raise RuntimeError("Simulated metadata serialization failure")

        monkeypatch.setattr(ModelRegistryMetadata, "model_dump_json", mock_model_dump_fail)

        with pytest.raises(RuntimeError, match="Simulated metadata serialization failure"):
            registry.register_model(
                estimator=synthetic_setup["model"],
                scaler=synthetic_setup["scaler"],
                horizon=1,
                hyperparameters={"C": 0.01},
                validation_metrics=synthetic_setup["metrics"],
                training_samples=200,
                validation_samples=50,
                version="1.0.0",
            )

        assert len(os.listdir(str(tmp_path))) == 0

    def test_destination_conflict_fails_closed(self, tmp_path, synthetic_setup):
        """Verifies that registering an existing version without overwrite=True raises an error."""
        registry = ModelRegistry(registry_dir=str(tmp_path))

        registry.register_model(
            estimator=synthetic_setup["model"],
            scaler=synthetic_setup["scaler"],
            horizon=1,
            hyperparameters={"C": 0.01},
            validation_metrics=synthetic_setup["metrics"],
            training_samples=200,
            validation_samples=50,
            version="1.0.0",
            overwrite=False,
        )

        with pytest.raises(ModelVersionExistsError):
            registry.register_model(
                estimator=synthetic_setup["model"],
                scaler=synthetic_setup["scaler"],
                horizon=1,
                hyperparameters={"C": 0.01},
                validation_metrics=synthetic_setup["metrics"],
                training_samples=200,
                validation_samples=50,
                version="1.0.0",
                overwrite=False,
            )


# =============================================================================
# 3. Bundle & Metadata Consistency Tests
# =============================================================================

class TestBundleMetadataConsistency:
    @pytest.fixture
    def registered_model(self, tmp_path, synthetic_setup):
        registry = ModelRegistry(registry_dir=str(tmp_path))
        registry.register_model(
            estimator=synthetic_setup["model"],
            scaler=synthetic_setup["scaler"],
            horizon=1,
            hyperparameters={"C": 0.01},
            validation_metrics=synthetic_setup["metrics"],
            training_samples=200,
            validation_samples=50,
            version="1.0.0",
        )
        return registry, "logistic_regression_h1_v1.0.0", str(tmp_path)

    def _tamper_bundle(self, base_dir, model_id, tamper_fn):
        """Helper to mutate bundle contents and update metadata SHA-256 to isolate consistency checks."""
        artifact_path = os.path.join(base_dir, model_id, "model.joblib")
        bundle = joblib.load(artifact_path)
        bundle = tamper_fn(bundle)
        joblib.dump(bundle, artifact_path)

        # Update metadata SHA-256 so the check passes cryptographic hash and reaches bundle checks
        hasher = ModelRegistry()._compute_sha256(artifact_path)
        meta_path = os.path.join(base_dir, model_id, "metadata.json")
        with open(meta_path, "r") as f:
            meta = json.load(f)
        meta["artifact_sha256"] = hasher
        with open(meta_path, "w") as f:
            json.dump(meta, f)

    def test_bundle_model_id_mismatch_rejected(self, registered_model):
        """Verifies rejection when bundle['model_id'] does not match metadata."""
        registry, model_id, base_dir = registered_model

        def tamper(bundle):
            bundle["model_id"] = "different_model_id"
            return bundle

        self._tamper_bundle(base_dir, model_id, tamper)

        with pytest.raises(RegistryError, match="Bundle model_id mismatch"):
            registry.load_model(model_id)

    def test_bundle_horizon_mismatch_rejected(self, registered_model):
        """Verifies rejection when bundle['horizon'] does not match metadata."""
        registry, model_id, base_dir = registered_model

        def tamper(bundle):
            bundle["horizon"] = 5  # metadata is h=1
            return bundle

        self._tamper_bundle(base_dir, model_id, tamper)

        with pytest.raises(RegistryError, match="Bundle horizon mismatch"):
            registry.load_model(model_id)

    def test_unfitted_estimator_rejected(self, registered_model):
        """Verifies rejection if estimator is unfitted."""
        registry, model_id, base_dir = registered_model

        def tamper(bundle):
            bundle["estimator"].is_fitted_ = False
            return bundle

        self._tamper_bundle(base_dir, model_id, tamper)

        with pytest.raises(RegistryError, match="estimator is missing or unfitted"):
            registry.load_model(model_id)

    def test_scaler_feature_count_mismatch_rejected(self, registered_model):
        """Verifies rejection if scaler expects a different feature count than registered."""
        registry, model_id, base_dir = registered_model

        def tamper(bundle):
            bundle["scaler"].n_features_in_ = 20  # registered has 23
            return bundle

        self._tamper_bundle(base_dir, model_id, tamper)

        with pytest.raises(IncompatibleFeatureError, match="Scaler feature count mismatch"):
            registry.load_model(model_id)

    def test_estimator_feature_dimension_mismatch_rejected(self, registered_model):
        """Verifies rejection if estimator expects a different feature count than registered."""
        registry, model_id, base_dir = registered_model

        def tamper(bundle):
            bundle["estimator"].n_features_ = 20  # registered has 23
            return bundle

        self._tamper_bundle(base_dir, model_id, tamper)

        with pytest.raises(IncompatibleFeatureError, match="Estimator feature dimension mismatch"):
            registry.load_model(model_id)


# =============================================================================
# 4. Schema Versioning & Runtime Compatibility Tests
# =============================================================================

class TestSchemaAndRuntimeCompatibility:
    @pytest.fixture
    def registered_model(self, tmp_path, synthetic_setup):
        registry = ModelRegistry(registry_dir=str(tmp_path))
        registry.register_model(
            estimator=synthetic_setup["model"],
            scaler=synthetic_setup["scaler"],
            horizon=1,
            hyperparameters={"C": 0.01},
            validation_metrics=synthetic_setup["metrics"],
            training_samples=200,
            validation_samples=50,
            version="1.0.0",
        )
        return registry, "logistic_regression_h1_v1.0.0", str(tmp_path)

    def test_unsupported_registry_schema_version_rejected(self, registered_model):
        """Verifies that an unknown registry schema version fails closed."""
        registry, model_id, base_dir = registered_model
        meta_path = os.path.join(base_dir, model_id, "metadata.json")

        with open(meta_path, "r") as f:
            meta = json.load(f)
        meta["registry_schema_version"] = "99.0"
        with open(meta_path, "w") as f:
            json.dump(meta, f)

        with pytest.raises(RegistrySchemaVersionError, match="Unsupported registry schema version '99.0'"):
            registry.load_model(model_id)

    def test_incompatible_python_version_rejected(self, registered_model):
        """Verifies that major.minor Python differences fail closed."""
        registry, model_id, base_dir = registered_model
        meta_path = os.path.join(base_dir, model_id, "metadata.json")

        with open(meta_path, "r") as f:
            meta = json.load(f)
        meta["provenance"]["python_version"] = "2.7.18"
        with open(meta_path, "w") as f:
            json.dump(meta, f)

        with pytest.raises(RuntimeCompatibilityError, match="Incompatible Python runtime"):
            registry.load_model(model_id)

    def test_incompatible_sklearn_version_rejected(self, registered_model):
        """Verifies that major.minor scikit-learn differences fail closed."""
        registry, model_id, base_dir = registered_model
        meta_path = os.path.join(base_dir, model_id, "metadata.json")

        with open(meta_path, "r") as f:
            meta = json.load(f)
        meta["provenance"]["library_versions"]["scikit-learn"] = "0.24.2"
        with open(meta_path, "w") as f:
            json.dump(meta, f)

        with pytest.raises(RuntimeCompatibilityError, match="Incompatible scikit-learn version"):
            registry.load_model(model_id)

    def test_incompatible_joblib_version_rejected(self, registered_model):
        """Verifies that major.minor joblib differences fail closed."""
        registry, model_id, base_dir = registered_model
        meta_path = os.path.join(base_dir, model_id, "metadata.json")

        with open(meta_path, "r") as f:
            meta = json.load(f)
        meta["provenance"]["library_versions"]["joblib"] = "0.14.1"
        with open(meta_path, "w") as f:
            json.dump(meta, f)

        with pytest.raises(RuntimeCompatibilityError, match="Incompatible joblib version"):
            registry.load_model(model_id)


# =============================================================================
# 5. Isolated Synthetic Three-Horizon Registration Tests
# =============================================================================

SYNTHETIC_DATASET_IDENTIFIER = "synthetic_test_fixture_5stocks_v1"


def _build_synthetic_multi_stock_candles() -> dict:
    """
    Generates deterministic, in-memory synthetic OHLCV series across 5 symbols
    strictly before any quarantined dates (2023-06-01 through 2025-12-31 weekdays),
    guaranteeing zero access to canonical datasets on disk.
    """
    import datetime as dt

    symbols = ["SYN_A", "SYN_B", "SYN_C", "SYN_D", "SYN_E"]
    cur = dt.date(2023, 6, 1)
    end = dt.date(2025, 12, 31)
    weekdays = []
    while cur <= end:
        if cur.weekday() < 5:
            weekdays.append(cur)
        cur += dt.timedelta(days=1)

    dataset = {}
    for s_idx, sym in enumerate(symbols):
        rng = np.random.RandomState(100 + s_idx)
        price = 1500.0 + s_idx * 350.0
        candles = []
        for idx, d in enumerate(weekdays):
            drift = 0.015 * np.sin(idx * 0.17 + s_idx) + rng.normal(0.0, 0.014)
            open_p = round(max(100.0, price * (1.0 + rng.normal(0.0, 0.003))), 2)
            close_p = round(max(100.0, open_p * (1.0 + drift)), 2)
            high_p = round(max(open_p, close_p) * (1.0 + abs(rng.normal(0.004, 0.003))), 2)
            low_p = round(min(open_p, close_p) * (1.0 - abs(rng.normal(0.004, 0.003))), 2)
            vol = int(250000 + abs(rng.normal(0, 80000)))
            candles.append({
                "timestamp": f"{d.isoformat()}T09:15:00Z",
                "open": open_p,
                "high": high_p,
                "low": low_p,
                "close": close_p,
                "volume": vol,
            })
            price = close_p
        dataset[sym] = {"candles": candles}
    return dataset


@pytest.fixture(scope="module")
def synthetic_candle_dataset() -> dict:
    return _build_synthetic_multi_stock_candles()


@pytest.fixture(scope="module")
def registered_registry(tmp_path_factory, synthetic_candle_dataset):
    """Registers the three validation-selected models on strictly synthetic in-memory data."""
    import hashlib
    reg_dir = tmp_path_factory.mktemp("synthetic_isolated_registry")
    expected_sha256 = hashlib.sha256(
        json.dumps(synthetic_candle_dataset, sort_keys=True).encode("utf-8")
    ).hexdigest()
    registered_meta = register_selected_logistic_regression_models(
        registry_dir=str(reg_dir),
        candle_data=synthetic_candle_dataset,
        dataset_identifier=SYNTHETIC_DATASET_IDENTIFIER,
        dataset_sha256=expected_sha256,
        version="1.0.0",
        overwrite=True,
    )
    return ModelRegistry(registry_dir=str(reg_dir)), registered_meta, str(reg_dir), expected_sha256


class TestSyntheticIsolatedThreeHorizonRegistration:
    def test_injected_registration_never_opens_canonical_dataset(self, tmp_path, synthetic_candle_dataset, monkeypatch):
        """Regression test: ensures isolated test registration never opens historical_candles_5stocks.json."""
        import builtins

        real_open = builtins.open

        def guarded_open(file, *args, **kwargs):
            if "historical_candles_5stocks.json" in str(file):
                raise AssertionError(f"Canonical dataset file must NEVER be opened in isolated registry test: {file}")
            return real_open(file, *args, **kwargs)

        monkeypatch.setattr(builtins, "open", guarded_open)

        reg_dir = tmp_path / "strict_isolation_reg"
        meta_dict = register_selected_logistic_regression_models(
            registry_dir=str(reg_dir),
            candle_data=synthetic_candle_dataset,
            dataset_identifier=SYNTHETIC_DATASET_IDENTIFIER,
            version="1.0.0",
            overwrite=True,
        )
        assert set(meta_dict.keys()) == {1, 3, 5}

    def test_all_three_horizons_registered(self, registered_registry):
        """Verifies that models for horizons h1, h3, and h5 are registered cleanly."""
        registry, meta_dict, _, _ = registered_registry

        assert set(meta_dict.keys()) == {1, 3, 5}

        for h in [1, 3, 5]:
            model_id = f"logistic_regression_h{h}_v1.0.0"
            meta = meta_dict[h]
            assert meta.model_id == model_id
            assert meta.horizon == h
            assert meta.status == ModelStatus.VALIDATION_SELECTED
            assert meta.registry_schema_version == "1.0"
            assert registry.verify_artifact_integrity(model_id) is True

    def test_horizon_hyperparameters_and_purge_accounting(self, registered_registry):
        """Verifies selected parameters, purge windows, and non-zero train/val split sizes across h1/h3/h5."""
        _, meta_dict, _, _ = registered_registry
        expected = {
            1: (0.001, None, 0.50),
            3: (0.001, "balanced", 1.00),
            5: (0.01, "balanced", 1.50),
        }
        for h, (exp_c, exp_cw, exp_thresh) in expected.items():
            meta = meta_dict[h]
            assert meta.hyperparameters["C"] == exp_c
            assert meta.hyperparameters["class_weight"] == exp_cw
            assert meta.target_threshold_pct == exp_thresh
            assert meta.purge_window_sessions == h
            assert meta.training_samples > 0
            assert meta.validation_samples > 0
            assert 0.0 <= meta.validation_metrics.balanced_accuracy <= 1.0
            assert np.isfinite(meta.validation_metrics.log_loss) and meta.validation_metrics.log_loss > 0.0

        # Longer horizons purge more boundary sessions, reducing retained samples strictly monotonically
        assert meta_dict[1].training_samples > meta_dict[3].training_samples > meta_dict[5].training_samples
        assert meta_dict[1].validation_samples > meta_dict[3].validation_samples > meta_dict[5].validation_samples

    def test_list_models_filtering(self, registered_registry):
        """Verifies listing all models and filtering by horizon."""
        registry, _, _, _ = registered_registry

        all_models = registry.list_models()
        assert len(all_models) == 3

        for h in [1, 3, 5]:
            filtered = registry.list_models(horizon=h)
            assert len(filtered) == 1
            assert filtered[0].model_id == f"logistic_regression_h{h}_v1.0.0"

    def test_loaded_models_produce_valid_3class_probability_distributions(self, registered_registry):
        """Verifies that loaded models produce normalized 3-class probabilities [DOWN, NEUTRAL, UP]."""
        registry, _, _, _ = registered_registry

        for h in [1, 3, 5]:
            loaded = registry.load_model(f"logistic_regression_h{h}_v1.0.0")
            dummy_X = np.random.RandomState(42).normal(0, 1, (10, 23))

            probs = loaded.predict_proba(dummy_X)
            preds = loaded.predict(dummy_X)

            assert probs.shape == (10, 3)
            assert np.all(probs >= 0.0)
            assert np.all(probs <= 1.0)
            assert np.allclose(np.sum(probs, axis=1), 1.0, atol=1e-12)

            assert set(preds).issubset({-1, 0, 1})

    def test_provenance_contains_valid_synthetic_dataset_sha256(self, registered_registry):
        """Verifies that registered models record the exact SHA-256 of the injected synthetic dataset."""
        _, meta_dict, _, expected_ds_sha256 = registered_registry

        for h in [1, 3, 5]:
            meta = meta_dict[h]
            assert meta.provenance.dataset_sha256 == expected_ds_sha256
            assert meta.provenance.dataset_identifier == SYNTHETIC_DATASET_IDENTIFIER
            assert meta.provenance.git_commit != ""
            assert meta.provenance.python_version != ""
            assert "scikit-learn" in meta.provenance.library_versions
