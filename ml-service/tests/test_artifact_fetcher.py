"""
Tests for Secure Model Artifact Materialization Engine
Validates checksum verification, fail-closed security, unauthorized model rejection,
and staging isolation.
"""

import os
import json
import pytest
import tempfile
import shutil

from scripts.fetch_models import (
    APPROVED_MODEL_IDS,
    ArtifactSecurityError,
    compute_file_sha256,
    get_model_metadata,
    verify_local_binary,
    download_artifact,
    materialize_model,
)


class TestArtifactFetcherSecurity:
    """Validates security boundaries and cryptographic guarantees of the fetcher."""

    def test_approved_model_ids_whitelist(self):
        """Ensures exactly the 6 approved model IDs are whitelisted."""
        assert len(APPROVED_MODEL_IDS) == 6
        expected = {
            "xgboost_h1_v1.0.0",
            "xgboost_h3_v1.0.0",
            "random_forest_h5_v1.0.0",
            "logistic_regression_h1_v1.0.0",
            "logistic_regression_h3_v1.0.0",
            "logistic_regression_h5_v1.0.0",
        }
        assert set(APPROVED_MODEL_IDS) == expected

    def test_unauthorized_model_rejection(self):
        """Rejects any unapproved model ID before attempting access."""
        with pytest.raises(ArtifactSecurityError, match="Unauthorized model ID"):
            get_model_metadata("/tmp", "unauthorized_model_v9.9.9")

    def test_compute_sha256_accuracy(self, tmp_path):
        """Validates exact SHA-256 computation on test payload."""
        test_file = tmp_path / "test.bin"
        test_file.write_bytes(b"StockSense AI Secure Binary Test Payload")
        import hashlib
        expected_hash = hashlib.sha256(b"StockSense AI Secure Binary Test Payload").hexdigest()
        assert compute_file_sha256(str(test_file)) == expected_hash

    def test_verify_local_binary_authenticity(self):
        """Verifies that all 6 local models currently pass SHA-256 verification."""
        registry_dir = os.path.abspath(
            os.path.join(os.path.dirname(__file__), "..", "models", "registry")
        )
        for m in APPROVED_MODEL_IDS:
            is_valid, reason = verify_local_binary(registry_dir, m)
            assert is_valid is True, f"Model {m} failed verification: {reason}"

    def test_corrupted_binary_detection(self, tmp_path):
        """Detects tampered binary and reports failure."""
        fake_reg = tmp_path / "registry"
        model_dir = fake_reg / "xgboost_h1_v1.0.0"
        model_dir.mkdir(parents=True)

        meta = {
            "model_id": "xgboost_h1_v1.0.0",
            "artifact_filename": "model.joblib",
            "artifact_sha256": "de20b76f50ac3f755be689f9103799153f651b1fe953a3fc5268df9d6898d7fb",
            "artifact_size_bytes": 55446,
        }
        (model_dir / "metadata.json").write_text(json.dumps(meta))
        # Write corrupted binary
        (model_dir / "model.joblib").write_bytes(b"corrupted payload")

        is_valid, reason = verify_local_binary(str(fake_reg), "xgboost_h1_v1.0.0")
        assert is_valid is False
        assert "Size mismatch" in reason or "SHA-256 mismatch" in reason

    def test_fail_closed_when_no_backend_configured(self, tmp_path):
        """Fails closed safely when no backend credentials or URLs are set."""
        fake_reg = tmp_path / "registry"
        model_dir = fake_reg / "xgboost_h1_v1.0.0"
        model_dir.mkdir(parents=True)

        meta = {
            "model_id": "xgboost_h1_v1.0.0",
            "artifact_filename": "model.joblib",
            "artifact_sha256": "de20b76f50ac3f755be689f9103799153f651b1fe953a3fc5268df9d6898d7fb",
            "artifact_size_bytes": 55446,
        }
        (model_dir / "metadata.json").write_text(json.dumps(meta))

        with pytest.raises(ArtifactSecurityError, match="No secure storage backend configured"):
            download_artifact(
                model_id="xgboost_h1_v1.0.0",
                target_dir=str(model_dir),
                expected_sha256="de20b76f50ac3f755be689f9103799153f651b1fe953a3fc5268df9d6898d7fb",
                expected_size=55446,
            )
