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
    materialize_all_models,
    normalize_storage_endpoint,
    StorageConfigurationError,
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

    def test_verify_local_binary_authenticity(self, tmp_path):
        """
        Verifies local binary authenticity validation using an isolated synthetic fixture.
        Tests:
        1. Valid binary matching metadata passes verification.
        2. Tampered binary with matching size fails SHA-256 verification.
        3. Size mismatch fails validation.
        4. Missing binary fails safely.
        5. Missing metadata sidecar fails safely.
        """
        import hashlib
        fake_reg = tmp_path / "synthetic_registry"
        model_id = "xgboost_h1_v1.0.0"
        model_dir = fake_reg / model_id
        model_dir.mkdir(parents=True)

        payload = b"Synthetic StockSense AI Champion Model Test Binary Payload v1.0"
        actual_hash = hashlib.sha256(payload).hexdigest()
        actual_size = len(payload)

        meta = {
            "registry_schema_version": "1.0",
            "model_id": model_id,
            "artifact_filename": "model.joblib",
            "artifact_sha256": actual_hash,
            "artifact_size_bytes": actual_size,
        }
        meta_file = model_dir / "metadata.json"
        binary_file = model_dir / "model.joblib"

        meta_file.write_text(json.dumps(meta))
        binary_file.write_bytes(payload)

        # 1. Valid synthetic binary passes verification
        is_valid, reason = verify_local_binary(str(fake_reg), model_id)
        assert is_valid is True, f"Expected valid binary to pass: {reason}"
        assert reason == "Valid"

        # 2. Tampered payload with identical byte length fails SHA-256 check
        tampered_same_length = b"X" * actual_size
        binary_file.write_bytes(tampered_same_length)
        is_valid, reason = verify_local_binary(str(fake_reg), model_id)
        assert is_valid is False
        assert "SHA-256 mismatch" in reason

        # 3. Size mismatch fails validation
        binary_file.write_bytes(b"truncated")
        is_valid, reason = verify_local_binary(str(fake_reg), model_id)
        assert is_valid is False
        assert "Size mismatch" in reason

        # 4. Missing binary fails safely
        binary_file.unlink()
        is_valid, reason = verify_local_binary(str(fake_reg), model_id)
        assert is_valid is False
        assert "Binary file does not exist on disk" in reason

        # 5. Missing metadata sidecar fails safely
        meta_file.unlink()
        is_valid, reason = verify_local_binary(str(fake_reg), model_id)
        assert is_valid is False
        assert "Metadata error" in reason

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


# ---------------------------------------------------------------------------
# Mocked Cloudflare R2 / S3-compatible delivery tests
#
# These tests never touch real storage: the S3 client is an in-memory fake,
# every credential is an obvious placeholder, all storage-related environment
# variables are scrubbed, and outbound socket connections are blocked.
# ---------------------------------------------------------------------------

import hashlib
import socket
import sys
import types
import urllib.request

STORAGE_ENV_VARS = [
    "MODEL_STORAGE_URL",
    "MODEL_STORAGE_BASE_URL",
    "MODEL_STORAGE_TOKEN",
    "MODEL_STORAGE_AUTH_TOKEN",
    "MODEL_STORAGE_BUCKET",
    "MODEL_STORAGE_ENDPOINT_URL",
    "MODEL_STORAGE_REGION",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "AWS_PROFILE",
]

FAKE_BUCKET = "synthetic-test-bucket"
FAKE_ENDPOINT = "https://synthetic-account.r2.invalid"


class FakeObjectMissingError(Exception):
    """Stands in for botocore's ClientError (404 / NoSuchKey) without importing botocore."""


class FakeS3Client:
    """In-memory S3/R2 client exposing only the download_file call the fetcher uses."""

    def __init__(self, objects):
        self.objects = dict(objects)
        self.calls = []

    def download_file(self, bucket, key, filename):
        self.calls.append((bucket, key))
        if (bucket, key) not in self.objects:
            raise FakeObjectMissingError(
                "An error occurred (404) when calling the HeadObject operation: Not Found"
            )
        with open(filename, "wb") as f:
            f.write(self.objects[(bucket, key)])


def _synthetic_payload(model_id):
    return f"Synthetic R2 test payload for {model_id} (not a real model)".encode()


def _write_synthetic_registry(root, model_ids):
    """Creates synthetic metadata sidecars (no binaries) and returns the payloads by model id."""
    payloads = {}
    for model_id in model_ids:
        payload = _synthetic_payload(model_id)
        model_dir = root / model_id
        model_dir.mkdir(parents=True)
        (model_dir / "metadata.json").write_text(json.dumps({
            "model_id": model_id,
            "artifact_filename": "model.joblib",
            "artifact_sha256": hashlib.sha256(payload).hexdigest(),
            "artifact_size_bytes": len(payload),
        }))
        payloads[model_id] = payload
    return payloads


def _r2_key(model_id):
    return f"models/registry/{model_id}/model.joblib"


def _staging_leftovers(model_dir):
    return [p.name for p in model_dir.iterdir() if p.name.startswith(".fetch_")]


@pytest.fixture
def isolated_storage(monkeypatch):
    """Scrubs storage credentials from the environment and blocks all network access."""
    for name in STORAGE_ENV_VARS:
        monkeypatch.delenv(name, raising=False)

    def _blocked(*args, **kwargs):
        raise AssertionError("Network access attempted during an isolated storage test")

    monkeypatch.setattr(socket.socket, "connect", _blocked)
    monkeypatch.setattr(socket, "create_connection", _blocked)
    monkeypatch.setattr(urllib.request, "urlopen", _blocked)


class TestMockedR2Delivery:
    """Validates the S3/R2 delivery path with a fake client and placeholder credentials."""

    MODEL_ID = "xgboost_h1_v1.0.0"

    def test_r2_download_success(self, tmp_path, isolated_storage):
        """A matching object is downloaded from the canonical key, verified and published."""
        payloads = _write_synthetic_registry(tmp_path, [self.MODEL_ID])
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(self.MODEL_ID)): payloads[self.MODEL_ID]})

        assert materialize_model(
            registry_dir=str(tmp_path),
            model_id=self.MODEL_ID,
            s3_client=client,
            s3_bucket=FAKE_BUCKET,
        ) is True

        assert client.calls == [(FAKE_BUCKET, _r2_key(self.MODEL_ID))]
        published = tmp_path / self.MODEL_ID / "model.joblib"
        assert published.read_bytes() == payloads[self.MODEL_ID]
        assert verify_local_binary(str(tmp_path), self.MODEL_ID) == (True, "Valid")
        assert _staging_leftovers(tmp_path / self.MODEL_ID) == []

    def test_r2_missing_object_fails_closed(self, tmp_path, isolated_storage):
        """A missing object raises, publishes nothing and leaves no staging file."""
        _write_synthetic_registry(tmp_path, [self.MODEL_ID])
        client = FakeS3Client({})

        with pytest.raises(FakeObjectMissingError, match="404"):
            materialize_model(
                registry_dir=str(tmp_path),
                model_id=self.MODEL_ID,
                s3_client=client,
                s3_bucket=FAKE_BUCKET,
            )

        model_dir = tmp_path / self.MODEL_ID
        assert not (model_dir / "model.joblib").exists()
        assert _staging_leftovers(model_dir) == []

    def test_r2_failed_download_preserves_existing_verified_binary(self, tmp_path, isolated_storage):
        """A failed forced re-download never clobbers an already-verified local binary."""
        payloads = _write_synthetic_registry(tmp_path, [self.MODEL_ID])
        published = tmp_path / self.MODEL_ID / "model.joblib"
        published.write_bytes(payloads[self.MODEL_ID])

        with pytest.raises(FakeObjectMissingError):
            materialize_model(
                registry_dir=str(tmp_path),
                model_id=self.MODEL_ID,
                force=True,
                s3_client=FakeS3Client({}),
                s3_bucket=FAKE_BUCKET,
            )

        assert published.read_bytes() == payloads[self.MODEL_ID]
        assert _staging_leftovers(tmp_path / self.MODEL_ID) == []

    @pytest.mark.parametrize(
        "tamper, expected_error",
        [
            (lambda p: b"X" * len(p), "SHA-256 verification failed"),
            (lambda p: p[:-1], "size mismatch"),
        ],
        ids=["same-length-tampered", "truncated"],
    )
    def test_r2_tampered_object_rejected(self, tmp_path, isolated_storage, tamper, expected_error):
        """An object that fails byte-count or SHA-256 verification is rejected and purged."""
        payloads = _write_synthetic_registry(tmp_path, [self.MODEL_ID])
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(self.MODEL_ID)): tamper(payloads[self.MODEL_ID])})

        with pytest.raises(ArtifactSecurityError, match=expected_error):
            materialize_model(
                registry_dir=str(tmp_path),
                model_id=self.MODEL_ID,
                s3_client=client,
                s3_bucket=FAKE_BUCKET,
            )

        model_dir = tmp_path / self.MODEL_ID
        assert not (model_dir / "model.joblib").exists()
        assert _staging_leftovers(model_dir) == []

    def test_r2_takes_precedence_over_https(self, tmp_path, isolated_storage):
        """When both an S3/R2 client and an HTTPS base URL are given, only R2 is used."""
        payloads = _write_synthetic_registry(tmp_path, [self.MODEL_ID])
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(self.MODEL_ID)): payloads[self.MODEL_ID]})

        # urlopen is blocked by the fixture, so any HTTPS attempt would fail the test.
        assert materialize_model(
            registry_dir=str(tmp_path),
            model_id=self.MODEL_ID,
            base_url="https://synthetic-https.invalid",
            auth_token="placeholder-token",
            s3_client=client,
            s3_bucket=FAKE_BUCKET,
        ) is True
        assert client.calls == [(FAKE_BUCKET, _r2_key(self.MODEL_ID))]

    def test_materialize_all_models_uses_r2_env_without_real_credentials(
        self, tmp_path, isolated_storage, monkeypatch
    ):
        """
        End-to-end env wiring with a fake boto3 module: placeholder R2 env vars produce
        a client pointed at the configured endpoint, and all six artifacts are verified.
        """
        payloads = _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(m)): p for m, p in payloads.items()})
        client_kwargs = []

        def fake_client(service_name, **kwargs):
            client_kwargs.append((service_name, kwargs))
            return client

        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=fake_client))
        monkeypatch.setenv("MODEL_STORAGE_BUCKET", FAKE_BUCKET)
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", FAKE_ENDPOINT)
        monkeypatch.setenv("AWS_REGION", "auto")
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", "placeholder-access-key-id")
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "placeholder-secret-access-key")

        assert materialize_all_models(registry_dir=str(tmp_path)) is True

        assert client_kwargs == [("s3", {"endpoint_url": FAKE_ENDPOINT, "region_name": "auto"})]
        assert sorted(client.calls) == sorted((FAKE_BUCKET, _r2_key(m)) for m in APPROVED_MODEL_IDS)
        for model_id in APPROVED_MODEL_IDS:
            assert verify_local_binary(str(tmp_path), model_id) == (True, "Valid")

    def test_materialize_all_models_reports_failure_when_r2_object_missing(
        self, tmp_path, isolated_storage, monkeypatch
    ):
        """If any one artifact is missing from R2, the overall run reports failure (CI exits non-zero)."""
        payloads = _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        missing = APPROVED_MODEL_IDS[-1]
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(m)): p for m, p in payloads.items() if m != missing})

        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=lambda *a, **k: client))
        monkeypatch.setenv("MODEL_STORAGE_BUCKET", FAKE_BUCKET)
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", FAKE_ENDPOINT)
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", "placeholder-access-key-id")
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "placeholder-secret-access-key")

        assert materialize_all_models(registry_dir=str(tmp_path)) is False
        assert not (tmp_path / missing / "model.joblib").exists()
        assert _staging_leftovers(tmp_path / missing) == []


# ---------------------------------------------------------------------------
# Regression: CI run 46160622183 failed with
#   "[WARN] Failed to initialize S3 client: Invalid endpoint: ***"
# followed by a misleading "No secure storage backend configured".
# A malformed MODEL_STORAGE_ENDPOINT_URL must be diagnosed precisely, without
# echoing its value, and must stop materialization immediately (fail-closed).
# ---------------------------------------------------------------------------

FAKE_ACCOUNT = "0123456789abcdef0123456789abcdef"
FAKE_R2_ENDPOINT = f"https://{FAKE_ACCOUNT}.r2.cloudflarestorage.com"


class TestStorageEndpointValidation:
    """Validates normalization and diagnostics for MODEL_STORAGE_ENDPOINT_URL."""

    @pytest.mark.parametrize(
        "raw, expected",
        [
            (None, None),
            ("", None),
            ("   ", None),
            (FAKE_R2_ENDPOINT, FAKE_R2_ENDPOINT),
            (FAKE_R2_ENDPOINT + "/", FAKE_R2_ENDPOINT),
            (FAKE_R2_ENDPOINT + "\n", FAKE_R2_ENDPOINT),
            ("  " + FAKE_R2_ENDPOINT + "  ", FAKE_R2_ENDPOINT),
            (f"HTTPS://{FAKE_ACCOUNT}.r2.cloudflarestorage.com", FAKE_R2_ENDPOINT),
            (f"https://{FAKE_ACCOUNT}.eu.r2.cloudflarestorage.com", f"https://{FAKE_ACCOUNT}.eu.r2.cloudflarestorage.com"),
            ("http://localhost:9000", "http://localhost:9000"),
        ],
        ids=[
            "unset", "empty", "whitespace-only", "canonical", "trailing-slash", "trailing-newline",
            "surrounding-spaces", "uppercase-scheme", "eu-jurisdiction", "local-minio",
        ],
    )
    def test_valid_endpoints_are_normalized(self, raw, expected):
        assert normalize_storage_endpoint(raw) == expected

    @pytest.mark.parametrize(
        "raw, expected_problem",
        [
            (f"{FAKE_ACCOUNT}.r2.cloudflarestorage.com", "missing the 'https://' prefix"),
            (FAKE_ACCOUNT, "missing the 'https://' prefix"),
            (f'"{FAKE_R2_ENDPOINT}"', "wrapped in quotes"),
            (f"'{FAKE_R2_ENDPOINT}'", "wrapped in quotes"),
            (f"https://{FAKE_ACCOUNT}. r2.cloudflarestorage.com", "spaces or line breaks"),
            ("https://<ACCOUNT_ID>.r2.cloudflarestorage.com", "valid host name"),
            (f"http://{FAKE_ACCOUNT}.r2.cloudflarestorage.com", "must use https://"),
            (f"{FAKE_R2_ENDPOINT}/stocksense-models-private", "without a bucket name or path"),
            (f"{FAKE_R2_ENDPOINT}?x=1", "without a bucket name or path"),
            (f"https://user:pass@{FAKE_ACCOUNT}.r2.cloudflarestorage.com", "must not embed credentials"),
        ],
        ids=[
            "no-scheme", "account-id-only", "double-quoted", "single-quoted", "inner-space",
            "unreplaced-placeholder", "plain-http", "bucket-in-path", "query-string", "embedded-credentials",
        ],
    )
    def test_malformed_endpoints_are_rejected_without_echoing_value(self, raw, expected_problem):
        with pytest.raises(StorageConfigurationError, match=expected_problem) as excinfo:
            normalize_storage_endpoint(raw)
        message = str(excinfo.value)
        assert FAKE_ACCOUNT not in message
        assert "user:pass" not in message

    def test_storage_configuration_error_is_a_security_error(self):
        """Callers that catch ArtifactSecurityError still catch configuration failures."""
        assert issubclass(StorageConfigurationError, ArtifactSecurityError)


class TestSelectedProviderFailsClosed:
    """A misconfigured object-storage provider stops materialization immediately."""

    def _configure_r2_env(self, monkeypatch, endpoint):
        monkeypatch.setenv("MODEL_STORAGE_BUCKET", FAKE_BUCKET)
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", endpoint)
        monkeypatch.setenv("AWS_REGION", "auto")
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", "placeholder-access-key-id")
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "placeholder-secret-access-key")

    def test_malformed_endpoint_aborts_before_client_creation(
        self, tmp_path, isolated_storage, monkeypatch, capsys
    ):
        """Reproduces the CI failure: endpoint without https:// is rejected up front, clearly."""
        _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        created = []
        monkeypatch.setitem(
            sys.modules, "boto3", types.SimpleNamespace(client=lambda *a, **k: created.append(k))
        )
        self._configure_r2_env(monkeypatch, f"{FAKE_ACCOUNT}.r2.cloudflarestorage.com")
        # An HTTPS URL is also present; it must NOT be used as a fallback.
        monkeypatch.setenv("MODEL_STORAGE_URL", "https://synthetic-https.invalid")

        assert materialize_all_models(registry_dir=str(tmp_path)) is False

        out = capsys.readouterr().out
        assert created == []
        assert "missing the 'https://' prefix" in out
        assert "0/6 models verified" in out
        assert "No secure storage backend configured" not in out
        assert FAKE_ACCOUNT not in out
        for model_id in APPROVED_MODEL_IDS:
            assert not (tmp_path / model_id / "model.joblib").exists()

    def test_client_initialization_failure_is_fatal_and_redacted(
        self, tmp_path, isolated_storage, monkeypatch, capsys
    ):
        """If boto3 itself rejects the configuration, fail closed and never print its message."""
        _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)

        def exploding_client(*args, **kwargs):
            raise ValueError(f"Invalid endpoint: {kwargs.get('endpoint_url')}")

        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=exploding_client))
        self._configure_r2_env(monkeypatch, FAKE_R2_ENDPOINT)
        monkeypatch.setenv("MODEL_STORAGE_URL", "https://synthetic-https.invalid")

        assert materialize_all_models(registry_dir=str(tmp_path)) is False

        out = capsys.readouterr().out
        assert "Failed to initialize the S3/R2 client (ValueError)" in out
        assert FAKE_ACCOUNT not in out
        assert "No secure storage backend configured" not in out

    def test_missing_boto3_is_fatal(self, tmp_path, isolated_storage, monkeypatch, capsys):
        """A configured bucket without boto3 installed is an error, not a silent degrade."""
        _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        monkeypatch.setitem(sys.modules, "boto3", None)  # makes `import boto3` raise ImportError
        self._configure_r2_env(monkeypatch, FAKE_R2_ENDPOINT)

        assert materialize_all_models(registry_dir=str(tmp_path)) is False
        assert "boto3 is not installed" in capsys.readouterr().out

    def test_trailing_newline_in_endpoint_secret_is_tolerated(
        self, tmp_path, isolated_storage, monkeypatch
    ):
        """A secret pasted with a trailing newline/space reaches boto3 in canonical form and succeeds."""
        payloads = _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(m)): p for m, p in payloads.items()})
        client_kwargs = []

        def fake_client(service_name, **kwargs):
            client_kwargs.append(kwargs)
            return client

        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=fake_client))
        self._configure_r2_env(monkeypatch, FAKE_R2_ENDPOINT + " \n")
        monkeypatch.setenv("AWS_REGION", "auto\n")

        assert materialize_all_models(registry_dir=str(tmp_path)) is True
        assert client_kwargs == [{"endpoint_url": FAKE_R2_ENDPOINT, "region_name": "auto"}]

    def test_plain_aws_s3_still_uses_default_endpoint(self, tmp_path, isolated_storage, monkeypatch):
        """AWS S3 (no endpoint configured) still builds a client with endpoint_url=None."""
        payloads = _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(m)): p for m, p in payloads.items()})
        client_kwargs = []

        def fake_client(service_name, **kwargs):
            client_kwargs.append(kwargs)
            return client

        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=fake_client))
        monkeypatch.setenv("MODEL_STORAGE_BUCKET", FAKE_BUCKET)
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", "placeholder-access-key-id")
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "placeholder-secret-access-key")

        assert materialize_all_models(registry_dir=str(tmp_path)) is True
        assert client_kwargs == [{"endpoint_url": None, "region_name": "us-east-1"}]
