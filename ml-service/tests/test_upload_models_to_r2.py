"""
Unit tests for upload_models_to_r2.py
Tests run completely offline using mocked S3 clients.
Verifies:
1. Endpoint URL validation and normalization.
2. Cryptographic hash calculation.
3. Secret redaction in diagnostics.
4. Local artifact validation (fail-closed on corrupt or missing files).
5. S3 client configuration (SigV4, path-style addressing).
6. Overwrite safeguards (detecting existing keys, blocking unauthorized overwrites).
7. Upload and post-upload verification lifecycle (head_object, temp download, sha256 check, temp cleanup).
8. Credential cleaning (whitespace and quote stripping, preserving arbitrary valid lengths).
9. Ranged GET diagnostic fallback for HTTP 400 HEAD errors.
10. Bucket-level connectivity probe and error categorization.
"""

import os
import sys
import tempfile
import pytest
from unittest.mock import MagicMock, patch

# Add repository root to path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

import upload_models_to_r2 as uploader


def test_clean_credential():
    # Whitespace stripping
    assert uploader.clean_credential("  mykey  \n") == "mykey"
    # Double quote stripping (common copy-paste artifact)
    assert uploader.clean_credential('"0123456789abcdef0123456789abcdef"') == "0123456789abcdef0123456789abcdef"
    # Single quote stripping
    assert uploader.clean_credential("'0123456789abcdef0123456789abcdef'") == "0123456789abcdef0123456789abcdef"
    # 34-char string wrapped in quotes becomes 32 chars
    assert len(uploader.clean_credential('"0123456789abcdef0123456789abcdef"')) == 32
    # 34-char string without quotes is preserved verbatim
    assert len(uploader.clean_credential("0123456789abcdef0123456789abcdef12")) == 34
    # Empty / None
    assert uploader.clean_credential(None) == ""
    assert uploader.clean_credential("   ") == ""


def test_normalize_storage_endpoint_valid():
    endpoint = "https://1234567890abcdef.r2.cloudflarestorage.com"
    normalized = uploader.normalize_storage_endpoint(endpoint)
    assert normalized == endpoint

    # Strip whitespace
    normalized_ws = uploader.normalize_storage_endpoint(f"  {endpoint}  \n")
    assert normalized_ws == endpoint

    # Strip surrounding quotes
    normalized_quotes = uploader.normalize_storage_endpoint(f'"{endpoint}"')
    assert normalized_quotes == endpoint


def test_normalize_storage_endpoint_invalid():
    # Missing scheme
    with pytest.raises(uploader.StorageConfigurationError, match="missing the 'https://' prefix"):
        uploader.normalize_storage_endpoint("1234567890abcdef.r2.cloudflarestorage.com")

    # Insecure HTTP on non-loopback
    with pytest.raises(uploader.StorageConfigurationError, match="must use https://"):
        uploader.normalize_storage_endpoint("http://mybucket.r2.cloudflarestorage.com")

    # Embedded credentials
    with pytest.raises(uploader.StorageConfigurationError, match="must not embed credentials"):
        uploader.normalize_storage_endpoint("https://user:pass@12345.r2.cloudflarestorage.com")

    # Path or query embedded
    with pytest.raises(uploader.StorageConfigurationError, match="without a bucket name or path"):
        uploader.normalize_storage_endpoint("https://12345.r2.cloudflarestorage.com/mybucket")


def test_redact_text():
    secret_key = "SuperSecretAccessKey1234"
    access_key = "AccessKeyID98765"
    account = "acc123456789"
    msg = f"Error connecting with {secret_key} and {access_key} to account {account}"
    redacted = uploader.redact_text(msg, [secret_key, access_key, account])
    assert secret_key not in redacted
    assert access_key not in redacted
    assert account not in redacted
    assert "<redacted>" in redacted


def test_verify_local_artifacts_live():
    registry_dir = uploader.resolve_registry_dir()
    verified = uploader.verify_local_artifacts(registry_dir)
    assert len(verified) == 6
    for m in uploader.APPROVED_MODELS:
        assert m in verified
        assert os.path.isfile(verified[m])


def test_verify_local_artifacts_fail_on_tamper():
    with tempfile.TemporaryDirectory() as tmpdir:
        # Create empty fake model directory
        m_id = "xgboost_h1_v1.0.0"
        m_dir = os.path.join(tmpdir, m_id)
        os.makedirs(m_dir)
        bin_path = os.path.join(m_dir, "model.joblib")
        with open(bin_path, "wb") as f:
            f.write(b"tampered content")

        with pytest.raises(uploader.ArtifactSecurityError, match="Local size mismatch"):
            uploader.verify_local_artifacts(tmpdir)


def test_create_s3_client_config():
    endpoint = "https://1234567890abcdef.r2.cloudflarestorage.com"
    client = uploader.create_s3_client(
        endpoint_url=endpoint,
        access_key_id="test_key_id",
        secret_access_key="test_secret",
        region_name="auto",
    )
    # Check client config
    assert client.meta.config.signature_version == "s3v4"
    assert client.meta.config.s3["addressing_style"] == "path"
    assert client.meta.region_name == "auto"


def test_check_remote_object():
    mock_s3 = MagicMock()
    mock_s3.head_object.return_value = {"ContentLength": 55446}
    size = uploader.check_remote_object(mock_s3, "test-bucket", "test-key", [])
    assert size == 55446

    # 404 handling
    from botocore.exceptions import ClientError
    error_response = {"Error": {"Code": "404", "Message": "Not Found"}, "ResponseMetadata": {"HTTPStatusCode": 404}}
    mock_s3.head_object.side_effect = ClientError(error_response, "head_object")
    assert uploader.check_remote_object(mock_s3, "test-bucket", "missing-key", []) is None

    # Other error handling with ranged GET diagnostic probe
    err_400 = {"Error": {"Code": "BadRequest", "Message": "Bad Request"}, "ResponseMetadata": {"HTTPStatusCode": 400}}
    mock_s3.head_object.side_effect = ClientError(err_400, "head_object")
    # Probe ranged GET reports InvalidAccessKeyId
    probe_err = {"Error": {"Code": "InvalidAccessKeyId", "Message": "Invalid access key"}, "ResponseMetadata": {"HTTPStatusCode": 403}}
    mock_s3.get_object.side_effect = ClientError(probe_err, "get_object")
    with pytest.raises(uploader.StorageAccessError, match="InvalidAccessKeyId"):
        uploader.check_remote_object(mock_s3, "test-bucket", "error-key", [])


def test_describe_storage_error_ranged_get_probe():
    from botocore.exceptions import ClientError
    mock_s3 = MagicMock()

    # Initial head error 400 Bad Request
    head_err = ClientError(
        {"Error": {"Code": "BadRequest", "Message": "Bad Request"}, "ResponseMetadata": {"HTTPStatusCode": 400}},
        "head_object",
    )
    # Ranged GET reveals specific XML error
    probe_err = ClientError(
        {"Error": {"Code": "SignatureDoesNotMatch", "Message": "The request signature we calculated does not match"}, "ResponseMetadata": {"HTTPStatusCode": 403}},
        "get_object",
    )
    mock_s3.get_object.side_effect = probe_err

    desc = uploader.describe_storage_error(head_err, mock_s3, "my-bucket", "my-key", ["my-bucket"])
    assert "SignatureDoesNotMatch" in desc
    assert "my-bucket" not in desc


def test_probe_bucket_connectivity():
    from botocore.exceptions import ClientError
    mock_s3 = MagicMock()

    # Success case
    mock_s3.list_objects_v2.return_value = {"KeyCount": 2}
    ok, msg = uploader.probe_bucket_connectivity(mock_s3, "stocksense-models-private", [])
    assert ok is True
    assert "Bucket reachable and authenticated" in msg

    # Authentication failure
    auth_err = ClientError(
        {"Error": {"Code": "InvalidAccessKeyId", "Message": "The AWS Access Key Id does not exist"}, "ResponseMetadata": {"HTTPStatusCode": 403}},
        "list_objects_v2",
    )
    mock_s3.list_objects_v2.side_effect = auth_err
    ok, msg = uploader.probe_bucket_connectivity(mock_s3, "stocksense-models-private", [])
    assert ok is False
    assert "Authentication Error" in msg
    assert "InvalidAccessKeyId" in msg

    # Permission boundary (AccessDenied)
    perm_err = ClientError(
        {"Error": {"Code": "AccessDenied", "Message": "Access Denied"}, "ResponseMetadata": {"HTTPStatusCode": 403}},
        "list_objects_v2",
    )
    mock_s3.list_objects_v2.side_effect = perm_err
    ok, msg = uploader.probe_bucket_connectivity(mock_s3, "stocksense-models-private", [])
    assert ok is False
    assert "Permission Boundary" in msg


def test_upload_and_verify_model_lifecycle():
    mock_s3 = MagicMock()

    # 1. head_object for overwrite check -> return None (key does not exist yet)
    # 2. head_object for post-upload size check -> return ContentLength
    from botocore.exceptions import ClientError
    not_found = ClientError(
        {"Error": {"Code": "404", "Message": "Not Found"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
        "head_object"
    )
    mock_s3.head_object.side_effect = [
        not_found,
        {"ContentLength": 55446},
    ]

    # Create dummy local file
    with tempfile.NamedTemporaryFile(delete=False) as f:
        f.write(b"mock model payload")
        temp_local = f.name

    expected_size = len(b"mock model payload")
    expected_sha = uploader.compute_file_sha256(temp_local)
    mock_s3.head_object.side_effect = [
        not_found,
        {"ContentLength": expected_size},
    ]

    # Mock download_file to write the same content into destination
    def fake_download(bucket, key, dest):
        with open(dest, "wb") as out:
            out.write(b"mock model payload")

    mock_s3.download_file.side_effect = fake_download

    try:
        uploader.upload_and_verify_model(
            s3_client=mock_s3,
            bucket="stocksense-models-private",
            model_id="xgboost_h1_v1.0.0",
            local_path=temp_local,
            expected_size=expected_size,
            expected_sha256=expected_sha,
            allow_overwrite=False,
            interactive=False,
        )
        assert mock_s3.upload_file.call_count == 1
        assert mock_s3.download_file.call_count == 1
    finally:
        if os.path.exists(temp_local):
            os.remove(temp_local)


def test_upload_overwrite_safeguard():
    mock_s3 = MagicMock()
    mock_s3.head_object.return_value = {"ContentLength": 12345}

    # Deny overwrite in non-interactive mode without allow_overwrite flag
    with pytest.raises(uploader.ArtifactSecurityError, match="key '.*' already exists and overwrite flag was not provided"):
        uploader.upload_and_verify_model(
            s3_client=mock_s3,
            bucket="stocksense-models-private",
            model_id="xgboost_h1_v1.0.0",
            local_path="/fake/path",
            expected_size=12345,
            expected_sha256="fake_sha",
            allow_overwrite=False,
            interactive=False,
        )

    # Deny overwrite interactively when user says 'n'
    with patch("builtins.input", return_value="n"):
        with pytest.raises(uploader.ArtifactSecurityError, match="overwrite declined"):
            uploader.upload_and_verify_model(
                s3_client=mock_s3,
                bucket="stocksense-models-private",
                model_id="xgboost_h1_v1.0.0",
                local_path="/fake/path",
                expected_size=12345,
                expected_sha256="fake_sha",
                allow_overwrite=False,
                interactive=True,
            )


def test_upload_post_verification_sha_mismatch():
    mock_s3 = MagicMock()
    from botocore.exceptions import ClientError
    not_found = ClientError(
        {"Error": {"Code": "404", "Message": "Not Found"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
        "head_object"
    )

    with tempfile.NamedTemporaryFile(delete=False) as f:
        f.write(b"correct local binary")
        temp_local = f.name

    expected_size = len(b"correct local binary")
    expected_sha = uploader.compute_file_sha256(temp_local)

    mock_s3.head_object.side_effect = [
        not_found,
        {"ContentLength": expected_size},
    ]

    # Mock download_file returning corrupted binary with same size
    def fake_corrupt_download(bucket, key, dest):
        with open(dest, "wb") as out:
            out.write(b"corrupt model binary")

    mock_s3.download_file.side_effect = fake_corrupt_download

    try:
        with pytest.raises(uploader.ArtifactSecurityError, match="Verification download SHA-256 mismatch"):
            uploader.upload_and_verify_model(
                s3_client=mock_s3,
                bucket="stocksense-models-private",
                model_id="xgboost_h1_v1.0.0",
                local_path=temp_local,
                expected_size=expected_size,
                expected_sha256=expected_sha,
                allow_overwrite=False,
                interactive=False,
            )
    finally:
        if os.path.exists(temp_local):
            os.remove(temp_local)


def test_redact_text_headers_and_signed_urls():
    account_id = "abcdef0123456789abcdef0123456789"
    endpoint = f"https://{account_id}.r2.cloudflarestorage.com"
    secret_key = "s3cr3tK3yValue0123456789abcdef"
    access_key = "accK3yValue0123456789abcdef"
    bucket = "stocksense-models-private"
    raw = (
        f"Request failed for {endpoint}/{bucket}/models/registry/xgboost_h1_v1.0.0/model.joblib"
        f"?X-Amz-Credential={access_key}%2F20261201&X-Amz-Signature=deadbeef1234 "
        f"Authorization: AWS4-HMAC-SHA256 Credential={access_key}/20261201/auto/s3/aws4_request, "
        f"Signature=cafebabe5678 secret={secret_key}"
    )
    sanitized = uploader.redact_text(raw, [bucket, access_key, secret_key, endpoint, account_id])
    for sensitive in (account_id, endpoint, secret_key, access_key, bucket, "deadbeef1234", "cafebabe5678"):
        assert sensitive not in sanitized
    assert "<redacted>" in sanitized


def test_main_unexpected_error_redaction(monkeypatch, capsys):
    account_id = "11223344556677889900aabbccddeeff"
    endpoint = f"https://{account_id}.r2.cloudflarestorage.com"
    access_key = "a1" * 16
    secret_key = "b2" * 32

    monkeypatch.setenv("MODEL_STORAGE_ENDPOINT_URL", endpoint)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", access_key)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", secret_key)

    def exploding_upload(*args, **kwargs):
        raise RuntimeError(
            f"Unexpected transport crash on {endpoint}/{uploader.TARGET_BUCKET} "
            f"Authorization: AWS4-HMAC-SHA256 Credential={access_key}/20261201, "
            f"Signature=badc0ffee with secret {secret_key}"
        )

    mock_s3 = MagicMock()
    monkeypatch.setattr(uploader, "create_s3_client", lambda **kw: mock_s3)
    monkeypatch.setattr(uploader, "probe_bucket_connectivity", lambda *a, **kw: (True, "ok"))
    monkeypatch.setattr(uploader, "upload_and_verify_model", exploding_upload)
    monkeypatch.setattr(sys, "argv", ["upload_models_to_r2.py", "--non-interactive"])

    exit_code = uploader.main()
    captured = capsys.readouterr()

    assert exit_code == 1
    assert "[UNEXPECTED ERROR] RuntimeError:" in captured.err
    assert uploader.TARGET_BUCKET not in captured.err
    for sensitive in (account_id, endpoint, access_key, secret_key, "badc0ffee"):
        assert sensitive not in captured.err
        assert sensitive not in captured.out
    assert "<redacted>" in captured.err


def test_describe_storage_error_preserves_network_exception_sanitized():
    account_id = "fedcba9876543210fedcba9876543210"
    endpoint = f"https://{account_id}.r2.cloudflarestorage.com"
    bucket = "stocksense-models-private"

    class EndpointConnectionError(Exception):
        pass

    exc = EndpointConnectionError(f"Could not connect to the endpoint URL: \"{endpoint}/{bucket}/key\"")
    desc = uploader.describe_storage_error(exc, MagicMock(), bucket, "models/registry/m/model.joblib", [endpoint, account_id])
    assert "EndpointConnectionError:" in desc
    assert account_id not in desc
    assert endpoint not in desc
    assert bucket not in desc
    assert "<redacted>" in desc
