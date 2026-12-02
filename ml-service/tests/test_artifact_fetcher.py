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
    StorageAccessError,
    validate_r2_settings,
    r2_credential_warnings,
    redacted_endpoint_host,
    clean_credential,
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

        with pytest.raises(StorageAccessError, match="404"):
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

        with pytest.raises(StorageAccessError):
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

        assert len(client_kwargs) == 1
        service, kwargs = client_kwargs[0]
        assert service == "s3"
        assert kwargs["endpoint_url"] == FAKE_ENDPOINT
        assert kwargs["region_name"] == "auto"
        assert kwargs["aws_access_key_id"] == "placeholder-access-key-id"
        assert kwargs["aws_secret_access_key"] == "placeholder-secret-access-key"
        assert kwargs["config"].s3 == {"addressing_style": "path"}
        assert kwargs["config"].signature_version == "s3v4"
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
FAKE_R2_ACCESS_KEY_ID = "a1" * 16      # 32 hex chars, R2 Access Key ID shape
FAKE_R2_SECRET_ACCESS_KEY = "b2" * 32  # 64 hex chars, R2 Secret Access Key shape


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
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", FAKE_R2_ACCESS_KEY_ID)
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", FAKE_R2_SECRET_ACCESS_KEY)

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
        assert len(client_kwargs) == 1
        assert client_kwargs[0]["endpoint_url"] == FAKE_R2_ENDPOINT
        assert client_kwargs[0]["region_name"] == "auto"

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
        assert client_kwargs == [{
            "endpoint_url": None,
            "region_name": "us-east-1",
            "aws_access_key_id": "placeholder-access-key-id",
            "aws_secret_access_key": "placeholder-secret-access-key",
        }]


# ---------------------------------------------------------------------------
# Regression: CI run 46247280390 failed for all six models with
#   "An error occurred (400) when calling the HeadObject operation: Bad Request"
# HEAD responses carry no error body, so R2's reason was invisible. R2 answers 400
# for a malformed access key ID (e.g. the 40-char token value), an invalid region,
# or an invalid bucket name. These are now caught before any request, and any 400
# that still occurs is explained via a sanitized ranged-GET probe.
# ---------------------------------------------------------------------------


class FakeClientError(Exception):
    """Mimics botocore ClientError: carries a `.response` dict."""

    def __init__(self, status, code, message):
        super().__init__(f"An error occurred ({code}) : {message}")
        self.response = {
            "Error": {"Code": code, "Message": message},
            "ResponseMetadata": {"HTTPStatusCode": status},
        }


class FakeRejectingR2Client:
    """Fails HEAD (via download_file) with a body-less 400, and answers GET with R2's real reason."""

    def __init__(self, head_error, get_error=None):
        self.head_error = head_error
        self.get_error = get_error
        self.get_calls = []

    def download_file(self, bucket, key, filename):
        raise self.head_error

    def get_object(self, **kwargs):
        self.get_calls.append(kwargs)
        if self.get_error:
            raise self.get_error
        self.body = types.SimpleNamespace(closed=False)
        self.body.close = lambda: setattr(self.body, "closed", True)
        return {"Body": self.body}


class TestR2SettingsValidation:
    """Documented R2 rules (bucket name, region) are fatal; undocumented key shapes only warn."""

    def test_valid_settings_pass(self):
        for region in ("auto", "us-east-1"):
            validate_r2_settings("stocksense-models-private", region)
        assert r2_credential_warnings(FAKE_R2_ACCESS_KEY_ID, FAKE_R2_SECRET_ACCESS_KEY) == []

    @pytest.mark.parametrize(
        "access_key, problem",
        [
            ("c3" * 20, "has 40 chars"),            # Cloudflare API token value pasted as access key
            ("c3" * 15, "has 30 chars"),
            (FAKE_ACCOUNT[:-1] + "z", "normally 32 hexadecimal"),
        ],
        ids=["token-value-40", "too-short", "non-hex"],
    )
    def test_unusual_access_key_id_warns_without_echo(self, access_key, problem):
        warnings = r2_credential_warnings(access_key, FAKE_R2_SECRET_ACCESS_KEY)
        assert len(warnings) == 1 and problem in warnings[0]
        assert access_key not in warnings[0]

    def test_unusual_secret_access_key_warns_without_echo(self):
        bad_secret = "d4" * 20
        warnings = r2_credential_warnings(FAKE_R2_ACCESS_KEY_ID, bad_secret)
        assert len(warnings) == 1 and "has 40 chars" in warnings[0]
        assert bad_secret not in warnings[0]

    @pytest.mark.parametrize("region", ["us-west-2", "eu", "ap-south-1", "AUTO", "wnam"])
    def test_invalid_r2_region_rejected(self, region):
        with pytest.raises(StorageConfigurationError, match="AWS_REGION is not valid for Cloudflare R2"):
            validate_r2_settings("stocksense-models-private", region)

    @pytest.mark.parametrize(
        "bucket",
        ["s3://stocksense-models-private", "Stocksense-Models-Private", "stocksense_models_private",
         "stocksense-models-private/models", "ab", "-stocksense"],
    )
    def test_invalid_r2_bucket_name_rejected(self, bucket):
        with pytest.raises(StorageConfigurationError, match="not a valid R2 bucket name") as excinfo:
            validate_r2_settings(bucket, "auto")
        assert bucket not in str(excinfo.value)

    def test_redacted_endpoint_host_hides_account_id(self):
        shown = redacted_endpoint_host(FAKE_R2_ENDPOINT)
        assert FAKE_ACCOUNT not in shown
        assert shown == "<account-id:32 chars>.r2.cloudflarestorage.com"
        assert redacted_endpoint_host(None) == "(AWS S3 default endpoint)"


class TestR2ClientConfiguration:
    """End-to-end client wiring for Cloudflare R2 through materialize_all_models."""

    def _run(self, tmp_path, monkeypatch, env):
        payloads = _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(m)): p for m, p in payloads.items()})
        calls = []

        def fake_client(service_name, **kwargs):
            calls.append(kwargs)
            return client

        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=fake_client))
        for name, value in env.items():
            monkeypatch.setenv(name, value)
        return materialize_all_models(registry_dir=str(tmp_path)), calls, client

    def test_r2_client_uses_path_style_sigv4_auto_and_stripped_values(self, tmp_path, isolated_storage, monkeypatch, capsys):
        ok, calls, client = self._run(tmp_path, monkeypatch, {
            "MODEL_STORAGE_BUCKET": FAKE_BUCKET + "\n",
            "MODEL_STORAGE_ENDPOINT_URL": FAKE_R2_ENDPOINT,
            "AWS_ACCESS_KEY_ID": " " + FAKE_R2_ACCESS_KEY_ID + "\n",
            "AWS_SECRET_ACCESS_KEY": FAKE_R2_SECRET_ACCESS_KEY + " ",
        })
        assert ok is True
        kwargs = calls[0]
        assert kwargs["endpoint_url"] == FAKE_R2_ENDPOINT
        assert kwargs["region_name"] == "auto"                  # default for R2 when AWS_REGION is unset
        assert kwargs["aws_access_key_id"] == FAKE_R2_ACCESS_KEY_ID
        assert kwargs["aws_secret_access_key"] == FAKE_R2_SECRET_ACCESS_KEY
        assert kwargs["config"].s3 == {"addressing_style": "path"}
        assert kwargs["config"].signature_version == "s3v4"
        assert all(bucket == FAKE_BUCKET for bucket, _ in client.calls)   # whitespace stripped

        out = capsys.readouterr().out
        assert "Storage provider : Cloudflare R2" in out
        assert "Region           : auto" in out
        for secret_like in (FAKE_ACCOUNT, FAKE_R2_ACCESS_KEY_ID, FAKE_R2_SECRET_ACCESS_KEY):
            assert secret_like not in out

    def test_token_value_as_access_key_warns_then_r2_rejection_fails_closed(
        self, tmp_path, isolated_storage, monkeypatch, capsys
    ):
        """Unusual key shape: warn (no value shown), let R2 decide, and fail closed with R2's reason."""
        token_value = "e5" * 20
        _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        client = FakeRejectingR2Client(
            head_error=FakeClientError(400, "400", "Bad Request"),
            get_error=FakeClientError(400, "InvalidArgument", "Credential access key has length 40, should be 32"),
        )
        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=lambda *a, **k: client))
        for name, value in {
            "MODEL_STORAGE_BUCKET": FAKE_BUCKET,
            "MODEL_STORAGE_ENDPOINT_URL": FAKE_R2_ENDPOINT,
            "AWS_REGION": "auto",
            "AWS_ACCESS_KEY_ID": token_value,
            "AWS_SECRET_ACCESS_KEY": FAKE_R2_SECRET_ACCESS_KEY,
        }.items():
            monkeypatch.setenv(name, value)

        assert materialize_all_models(registry_dir=str(tmp_path)) is False

        out = capsys.readouterr().out
        assert "[WARN] AWS_ACCESS_KEY_ID has 40 chars" in out
        assert "code=InvalidArgument" in out
        assert "0/6 models verified" in out
        for secret_like in (token_value, FAKE_ACCOUNT, FAKE_R2_SECRET_ACCESS_KEY):
            assert secret_like not in out
        for model_id in APPROVED_MODEL_IDS:
            assert not (tmp_path / model_id / "model.joblib").exists()

    def test_whitespace_only_bucket_is_fatal_and_never_falls_back(
        self, tmp_path, isolated_storage, monkeypatch, capsys
    ):
        """A bucket secret of only spaces must not silently switch to the HTTPS download path."""
        ok, calls, _ = self._run(tmp_path, monkeypatch, {
            "MODEL_STORAGE_BUCKET": "   ",
            "AWS_ACCESS_KEY_ID": "placeholder-access-key-id",
            "AWS_SECRET_ACCESS_KEY": "placeholder-secret-access-key",
            "MODEL_STORAGE_URL": "https://synthetic-https.invalid",
        })
        assert ok is False
        assert calls == []
        assert "MODEL_STORAGE_BUCKET is empty" in capsys.readouterr().out

    def test_invalid_region_fails_before_any_request(self, tmp_path, isolated_storage, monkeypatch, capsys):
        ok, calls, _ = self._run(tmp_path, monkeypatch, {
            "MODEL_STORAGE_BUCKET": FAKE_BUCKET,
            "MODEL_STORAGE_ENDPOINT_URL": FAKE_R2_ENDPOINT,
            "AWS_REGION": "us-west-2",
            "AWS_ACCESS_KEY_ID": FAKE_R2_ACCESS_KEY_ID,
            "AWS_SECRET_ACCESS_KEY": FAKE_R2_SECRET_ACCESS_KEY,
        })
        assert ok is False
        assert calls == []
        assert "AWS_REGION is not valid for Cloudflare R2" in capsys.readouterr().out


class TestStorageErrorDiagnostics:
    """A rejected request is reported with R2's real reason, sanitized, and fails closed."""

    MODEL_ID = "xgboost_h1_v1.0.0"

    def _download(self, tmp_path, client):
        payloads = _write_synthetic_registry(tmp_path, [self.MODEL_ID])
        return materialize_model(
            registry_dir=str(tmp_path), model_id=self.MODEL_ID, s3_client=client, s3_bucket=FAKE_BUCKET,
        )

    def test_head_400_is_explained_by_ranged_get_and_sanitized(self, tmp_path, isolated_storage, monkeypatch):
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", FAKE_R2_ENDPOINT)
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", FAKE_R2_ACCESS_KEY_ID)
        client = FakeRejectingR2Client(
            head_error=FakeClientError(400, "400", "Bad Request"),
            get_error=FakeClientError(
                400, "InvalidArgument",
                f"Credential access key has length 40, should be 32 (account {FAKE_ACCOUNT}, "
                f"bucket {FAKE_BUCKET}, key {FAKE_R2_ACCESS_KEY_ID})",
            ),
        )
        with pytest.raises(StorageAccessError) as excinfo:
            self._download(tmp_path, client)

        message = str(excinfo.value)
        assert "HTTP 400" in message
        assert "code=InvalidArgument" in message
        assert "should be 32" in message
        assert _r2_key(self.MODEL_ID) in message
        for secret_like in (FAKE_ACCOUNT, FAKE_BUCKET, FAKE_R2_ACCESS_KEY_ID):
            assert secret_like not in message
        assert client.get_calls == [{"Bucket": FAKE_BUCKET, "Key": _r2_key(self.MODEL_ID), "Range": "bytes=0-0"}]

        model_dir = tmp_path / self.MODEL_ID
        assert not (model_dir / "model.joblib").exists()
        assert _staging_leftovers(model_dir) == []

    def test_non_400_errors_are_reported_without_probe(self, tmp_path, isolated_storage):
        client = FakeRejectingR2Client(head_error=FakeClientError(403, "403", "Forbidden"))
        with pytest.raises(StorageAccessError, match="HTTP 403"):
            self._download(tmp_path, client)
        assert client.get_calls == []

    def test_probe_that_unexpectedly_succeeds_still_fails_closed(self, tmp_path, isolated_storage):
        client = FakeRejectingR2Client(head_error=FakeClientError(400, "400", "Bad Request"), get_error=None)
        with pytest.raises(StorageAccessError, match="HTTP 400"):
            self._download(tmp_path, client)
        assert not (tmp_path / self.MODEL_ID / "model.joblib").exists()
        assert client.body.closed is True

    def test_real_botocore_client_error_is_handled(self, tmp_path, isolated_storage):
        botocore_exceptions = pytest.importorskip("botocore.exceptions")
        head_error = botocore_exceptions.ClientError(
            {"Error": {"Code": "400", "Message": "Bad Request"}, "ResponseMetadata": {"HTTPStatusCode": 400}},
            "HeadObject",
        )
        get_error = botocore_exceptions.ClientError(
            {"Error": {"Code": "InvalidArgument", "Message": "Credential access key has length 40, should be 32"},
             "ResponseMetadata": {"HTTPStatusCode": 400}},
            "GetObject",
        )
        client = FakeRejectingR2Client(head_error=head_error, get_error=get_error)
        with pytest.raises(StorageAccessError, match="code=InvalidArgument"):
            self._download(tmp_path, client)


class TestNetworkErrorRedaction:
    """Network/botocore errors embed the request URL; they must be reported with values redacted."""

    MODEL_ID = "xgboost_h1_v1.0.0"

    def test_connection_error_text_is_redacted_and_fails_closed(self, tmp_path, isolated_storage, monkeypatch):
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", FAKE_R2_ENDPOINT)
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", FAKE_R2_ACCESS_KEY_ID)
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", FAKE_R2_SECRET_ACCESS_KEY)
        _write_synthetic_registry(tmp_path, [self.MODEL_ID])
        url = f"{FAKE_R2_ENDPOINT}/{FAKE_BUCKET}/{_r2_key(self.MODEL_ID)}"

        class SSLError(Exception):
            pass

        class FailingClient:
            def download_file(self, bucket, key, filename):
                raise SSLError(f"SSL validation failed for {url} [handshake failure]")

        with pytest.raises(StorageAccessError) as excinfo:
            materialize_model(
                registry_dir=str(tmp_path), model_id=self.MODEL_ID,
                s3_client=FailingClient(), s3_bucket=FAKE_BUCKET,
            )
        message = str(excinfo.value)
        assert "SSLError" in message
        for secret_like in (FAKE_ACCOUNT, FAKE_BUCKET, FAKE_R2_ENDPOINT):
            assert secret_like not in message
        model_dir = tmp_path / self.MODEL_ID
        assert not (model_dir / "model.joblib").exists()
        assert _staging_leftovers(model_dir) == []


class TestCredentialNormalization:
    """Validates downloader credential quote/whitespace normalization consistent with uploader."""

    @pytest.mark.parametrize(
        "raw, expected",
        [
            (f"'{FAKE_R2_ACCESS_KEY_ID}'", FAKE_R2_ACCESS_KEY_ID),
            (f"  '{FAKE_R2_ACCESS_KEY_ID}' \n", FAKE_R2_ACCESS_KEY_ID),
            (f'"{FAKE_R2_ACCESS_KEY_ID}"', FAKE_R2_ACCESS_KEY_ID),
            (f'  "{FAKE_R2_ACCESS_KEY_ID}" \n', FAKE_R2_ACCESS_KEY_ID),
            (FAKE_R2_ACCESS_KEY_ID, FAKE_R2_ACCESS_KEY_ID),
            (f"  {FAKE_R2_ACCESS_KEY_ID}\t", FAKE_R2_ACCESS_KEY_ID),
            (f'"{FAKE_R2_ACCESS_KEY_ID}\'', f'"{FAKE_R2_ACCESS_KEY_ID}\''),
            (f'\'{FAKE_R2_ACCESS_KEY_ID}"', f'\'{FAKE_R2_ACCESS_KEY_ID}"'),
            ("", ""),
            ("   \n ", ""),
            ('""', ""),
            ("''", ""),
            ('"   "', ""),
            (None, ""),
            ('abc"def', 'abc"def'),
            ("abc'def", "abc'def"),
            ('"abc"def"', 'abc"def'),
            ("'abc'def'", "abc'def"),
            ('""abc""', '"abc"'),
        ],
        ids=[
            "matching-single-quotes",
            "matching-single-quotes-with-whitespace",
            "matching-double-quotes",
            "matching-double-quotes-with-whitespace",
            "unquoted",
            "unquoted-with-whitespace",
            "mismatched-double-then-single",
            "mismatched-single-then-double",
            "empty-string",
            "whitespace-only",
            "empty-double-quotes",
            "empty-single-quotes",
            "double-quotes-whitespace-only",
            "none",
            "internal-double-quote",
            "internal-single-quote",
            "outer-double-with-internal-double",
            "outer-single-with-internal-single",
            "nested-double-quotes-single-strip",
        ],
    )
    def test_clean_credential_cases(self, raw, expected):
        assert clean_credential(raw) == expected

    def test_quoted_r2_credentials_are_normalized_and_accepted(
        self, tmp_path, isolated_storage, monkeypatch, capsys
    ):
        payloads = _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        client = FakeS3Client({(FAKE_BUCKET, _r2_key(m)): p for m, p in payloads.items()})
        calls = []

        def fake_client(service_name, **kwargs):
            calls.append(kwargs)
            return client

        monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=fake_client))
        monkeypatch.setenv("MODEL_STORAGE_BUCKET", FAKE_BUCKET)
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", FAKE_R2_ENDPOINT)
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", f'"{FAKE_R2_ACCESS_KEY_ID}"')
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", f"'{FAKE_R2_SECRET_ACCESS_KEY}'")

        assert materialize_all_models(registry_dir=str(tmp_path)) is True
        assert calls[0]["aws_access_key_id"] == FAKE_R2_ACCESS_KEY_ID
        assert calls[0]["aws_secret_access_key"] == FAKE_R2_SECRET_ACCESS_KEY
        out = capsys.readouterr().out
        assert "[WARN]" not in out

    @pytest.mark.parametrize("bad_value", ['""', "''", "   ", '"   "'])
    def test_empty_r2_credentials_fail_closed_without_fallback(
        self, tmp_path, isolated_storage, monkeypatch, capsys, bad_value
    ):
        _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        created = []
        monkeypatch.setitem(
            sys.modules, "boto3", types.SimpleNamespace(client=lambda *a, **k: created.append(k))
        )
        monkeypatch.setenv("MODEL_STORAGE_BUCKET", FAKE_BUCKET)
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", FAKE_R2_ENDPOINT)
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", bad_value)
        monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", FAKE_R2_SECRET_ACCESS_KEY)
        monkeypatch.setenv("MODEL_STORAGE_URL", "https://synthetic-https.invalid")

        assert materialize_all_models(registry_dir=str(tmp_path)) is False
        assert created == []
        out = capsys.readouterr().out
        assert "AWS_ACCESS_KEY_ID is empty" in out
        assert "0/6 models verified" in out

    def test_missing_r2_secret_fails_closed_without_fallback(
        self, tmp_path, isolated_storage, monkeypatch, capsys
    ):
        _write_synthetic_registry(tmp_path, APPROVED_MODEL_IDS)
        created = []
        monkeypatch.setitem(
            sys.modules, "boto3", types.SimpleNamespace(client=lambda *a, **k: created.append(k))
        )
        monkeypatch.setenv("MODEL_STORAGE_BUCKET", FAKE_BUCKET)
        monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", FAKE_R2_ENDPOINT)
        monkeypatch.setenv("AWS_ACCESS_KEY_ID", FAKE_R2_ACCESS_KEY_ID)
        monkeypatch.setenv("MODEL_STORAGE_URL", "https://synthetic-https.invalid")

        assert materialize_all_models(registry_dir=str(tmp_path)) is False
        assert created == []
        out = capsys.readouterr().out
        assert "Cloudflare R2 requires non-empty" in out
        assert "0/6 models verified" in out
