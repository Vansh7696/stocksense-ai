#!/usr/bin/env python3
"""
StockSense AI — Secure Cloudflare R2 Model Artifact Uploader
Uploads, cryptographically verifies, and locks the six approved model artifacts
into private Cloudflare R2 object storage.

Security and Integrity Constraints:
1. Manifest-Locked: Only the 6 canonical approved release candidate models are processed.
2. Pre-upload Verification: Validates exact local file size and SHA-256 against manifest before network calls.
3. Zero-Leakage: Credentials obtained securely via getpass or environment variables; never logged or serialized.
4. SigV4 & Path-Style: Enforces AWS SigV4 with path-style addressing and region 'auto'.
5. Overwrite Protection: Probes remote existence via head_object; forbids overwriting unless explicitly confirmed.
6. Safe Diagnostics: For HTTP 400 on HeadObject, issues a 1-byte ranged GET to retrieve the actual XML error code.
7. Post-upload Verification: Performs remote head_object size check and downloads object to a temporary file
   to independently compute and verify its SHA-256 before declaring success.
8. Safe Temp Cleanup: Temporary verification files are always purged in finally blocks.
9. Fail-Closed: Any integrity failure, size mismatch, or API error immediately halts execution.
"""

import os
import sys
import re
import json
import getpass
import hashlib
import tempfile
import argparse
import urllib.parse
from typing import Dict, List, Optional, Tuple, Any

# Canonical manifest of the 6 approved model artifacts
APPROVED_MODELS: Dict[str, Dict[str, Any]] = {
    "xgboost_h1_v1.0.0": {
        "size_bytes": 55446,
        "sha256": "de20b76f50ac3f755be689f9103799153f651b1fe953a3fc5268df9d6898d7fb",
    },
    "xgboost_h3_v1.0.0": {
        "size_bytes": 15661,
        "sha256": "cd99702a67888c4cc449a82c58d2ee420d661229323bb883f052dbf839896dbc",
    },
    "random_forest_h5_v1.0.0": {
        "size_bytes": 128072,
        "sha256": "31f38a811f91cec56135a1ce4d288693e5261a5a1922a317913a15ef32e0c57a",
    },
    "logistic_regression_h1_v1.0.0": {
        "size_bytes": 2380,
        "sha256": "5f35a9d74943747559c653af72eab9095ade4b8d5057e8d0aec778be0ea14f87",
    },
    "logistic_regression_h3_v1.0.0": {
        "size_bytes": 2398,
        "sha256": "022b98bbd3c43963190ecd370199185d2ec1ac04bd425747d2bf00253323bb6f",
    },
    "logistic_regression_h5_v1.0.0": {
        "size_bytes": 2394,
        "sha256": "c88b46e78ee2ea7f5eb0cd2a7c7ee137bb8835e647e49da5169205c622d22a52",
    },
}

TARGET_BUCKET = "stocksense-models-private"
TARGET_REGION = "auto"
R2_HOST_SUFFIX = ".r2.cloudflarestorage.com"
_HEX = re.compile(r"^[0-9a-fA-F]+$")
_R2_BUCKET_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$")
_HOSTNAME_LABEL = re.compile(r"^(?!-)[A-Za-z0-9-]{1,63}(?<!-)$")
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


class ArtifactSecurityError(Exception):
    """Raised when an artifact fails security, integrity, or validation checks."""
    pass


class StorageConfigurationError(ArtifactSecurityError):
    """Raised when storage configuration is invalid. Messages never contain secret values."""
    pass


class StorageAccessError(ArtifactSecurityError):
    """Raised when remote storage operations fail."""
    pass


def compute_file_sha256(file_path: str) -> str:
    """Computes SHA-256 hexadecimal digest of a file in 64KB chunks."""
    hasher = hashlib.sha256()
    with open(file_path, "rb") as f:
        while chunk := f.read(65536):
            hasher.update(chunk)
    return hasher.hexdigest()


def clean_credential(raw: Optional[str]) -> str:
    """
    Cleans a credential string:
    - Strips leading and trailing whitespace.
    - Strips matching surrounding single or double quotes (a common copy-paste artifact).
    - Preserves all interior characters verbatim.
    - Never rejects or truncates based on length.
    """
    if not raw:
        return ""
    val = raw.strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        val = val[1:-1].strip()
    return val


def normalize_storage_endpoint(raw: Optional[str]) -> str:
    """
    Validates an S3-compatible endpoint URL and returns canonical 'https://<host>[:port]'.
    """
    if raw is None:
        raise StorageConfigurationError("Endpoint URL cannot be None.")
    value = raw.strip()
    if not value:
        raise StorageConfigurationError("Endpoint URL is empty.")

    # Clean surrounding quotes if present
    if (value[0] == '"' and value[-1] == '"') or (value[0] == "'" and value[-1] == "'"):
        value = value[1:-1].strip()

    hint = "Expected format: https://<ACCOUNT_ID>.r2.cloudflarestorage.com"
    if any(ch.isspace() for ch in value):
        raise StorageConfigurationError(
            f"Endpoint URL contains spaces or line breaks inside it. {hint}"
        )
    if "://" not in value:
        raise StorageConfigurationError(
            f"Endpoint URL is missing the 'https://' prefix. {hint}"
        )

    parts = urllib.parse.urlsplit(value)
    try:
        hostname = parts.hostname
        port = parts.port
    except ValueError:
        hostname, port = None, None

    if parts.username is not None or parts.password is not None:
        raise StorageConfigurationError(
            "Endpoint URL must not embed credentials; supply access keys separately."
        )
    if not hostname or not all(_HOSTNAME_LABEL.match(label) for label in hostname.rstrip(".").split(".")):
        if hostname not in _LOOPBACK_HOSTS:
            raise StorageConfigurationError(
                f"Endpoint URL does not contain a valid host name. {hint}"
            )

    scheme = parts.scheme.lower()
    if scheme != "https" and not (scheme == "http" and hostname in _LOOPBACK_HOSTS):
        raise StorageConfigurationError(
            f"Endpoint URL must use https:// (http:// is only allowed for localhost testing). {hint}"
        )
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise StorageConfigurationError(
            f"Endpoint URL must be the account endpoint only, without a bucket name or path. {hint}"
        )

    host = f"[{hostname}]" if ":" in hostname else hostname
    return f"{scheme}://{host}" + (f":{port}" if port else "")


def redact_text(text: str, secrets: List[str]) -> str:
    """
    Replaces occurrences of secrets, account IDs, bucket names, authorization headers,
    and signed URL query parameters in text with <redacted>.
    """
    for s in sorted((x for x in secrets if x and len(x) >= 4), key=len, reverse=True):
        text = text.replace(s, "<redacted>")
    text = re.sub(r"(?i)(Authorization\s*:\s*)[^\r\n]+", r"\1<redacted>", text)
    text = re.sub(r"(?i)(Credential=)[^,\s\"']+", r"\1<redacted>", text)
    text = re.sub(r"(?i)(Signature=)[^,\s\"']+", r"\1<redacted>", text)
    text = re.sub(r"(?i)([?&]X-Amz-(?:Credential|Signature|Security-Token)=)[^&\s\"']+", r"\1<redacted>", text)
    text = re.sub(r"(?i)([a-z0-9-]+)(\.(?:[a-z0-9-]+\.)?r2\.cloudflarestorage\.com)", r"<redacted>\2", text)
    return text[:500]


def resolve_registry_dir(custom_path: Optional[str] = None) -> str:
    """Locates the models/registry directory."""
    if custom_path:
        resolved = os.path.abspath(custom_path)
        if os.path.isdir(resolved):
            return resolved
        raise FileNotFoundError(f"Specified registry directory does not exist: {resolved}")

    candidates = [
        os.path.abspath(os.path.join(os.path.dirname(__file__), "ml-service", "models", "registry")),
        os.path.abspath(os.path.join(os.path.dirname(__file__), "models", "registry")),
        os.path.abspath("ml-service/models/registry"),
    ]
    for c in candidates:
        if os.path.isdir(c):
            return c
    raise FileNotFoundError(
        f"Could not locate models/registry directory. Looked in: {candidates}"
    )


def verify_local_artifacts(registry_dir: str) -> Dict[str, str]:
    """
    Independently verifies local file sizes and SHA-256 digests against the approved manifest.
    Returns a dict mapping model_id to verified local file path.
    Fail-closed: raises ArtifactSecurityError immediately on any mismatch.
    """
    verified_paths: Dict[str, str] = {}
    print(f"\n--- [1/4] Pre-upload Local Artifact Verification ---")
    print(f"Registry Directory: {registry_dir}")
    print(f"Verifying {len(APPROVED_MODELS)} approved model binaries...")

    for model_id, expected in APPROVED_MODELS.items():
        model_dir = os.path.join(registry_dir, model_id)
        binary_path = os.path.join(model_dir, "model.joblib")
        meta_path = os.path.join(model_dir, "metadata.json")

        if not os.path.isfile(binary_path):
            raise ArtifactSecurityError(
                f"Missing binary artifact for '{model_id}' at: {binary_path}"
            )

        # Verify sidecar metadata.json if present
        if os.path.isfile(meta_path):
            try:
                with open(meta_path, "r", encoding="utf-8") as f:
                    meta = json.load(f)
                if meta.get("artifact_size_bytes") != expected["size_bytes"]:
                    raise ArtifactSecurityError(
                        f"Metadata size mismatch for '{model_id}': metadata.json={meta.get('artifact_size_bytes')}, "
                        f"manifest={expected['size_bytes']}"
                    )
                if meta.get("artifact_sha256") != expected["sha256"]:
                    raise ArtifactSecurityError(
                        f"Metadata SHA-256 mismatch for '{model_id}': metadata.json={meta.get('artifact_sha256')}, "
                        f"manifest={expected['sha256']}"
                    )
            except json.JSONDecodeError as exc:
                raise ArtifactSecurityError(f"Corrupt metadata.json for '{model_id}': {exc}") from exc

        # Verify binary size
        actual_size = os.path.getsize(binary_path)
        if actual_size != expected["size_bytes"]:
            raise ArtifactSecurityError(
                f"Local size mismatch for '{model_id}': expected {expected['size_bytes']} B, got {actual_size} B"
            )

        # Verify binary SHA-256
        actual_sha256 = compute_file_sha256(binary_path)
        if actual_sha256 != expected["sha256"]:
            raise ArtifactSecurityError(
                f"Local SHA-256 mismatch for '{model_id}'!\n"
                f"  Expected: {expected['sha256']}\n"
                f"  Actual:   {actual_sha256}"
            )

        verified_paths[model_id] = binary_path
        print(f"  [PASS] {model_id:<30} ({actual_size:>6} B) SHA-256: {actual_sha256[:16]}...")

    print("All 6 local model artifacts match approved canonical manifest exactly.\n")
    return verified_paths


def get_r2_credentials(
    interactive: bool = True,
    endpoint_override: Optional[str] = None,
) -> Tuple[str, str, str]:
    """
    Safely acquires credentials for Cloudflare R2:
    - Endpoint URL from argument, env var, or interactive input.
    - Access Key ID from env var or secure interactive prompt (getpass).
    - Secret Access Key from env var or secure interactive prompt (getpass).
    Never prints or saves credentials.
    Cleans surrounding quotes and whitespace. Never rejects based on length.
    """
    raw_endpoint = (
        endpoint_override
        or os.environ.get("MODEL_STORAGE_ENDPOINT_URL")
        or ""
    ).strip()

    if not raw_endpoint:
        if not interactive:
            raise StorageConfigurationError(
                "MODEL_STORAGE_ENDPOINT_URL not set in non-interactive mode."
            )
        print("Cloudflare R2 Endpoint URL configuration:")
        print("  Example: https://<ACCOUNT_ID>.r2.cloudflarestorage.com")
        raw_endpoint = input("Enter R2 Endpoint URL: ").strip()

    normalized_endpoint = normalize_storage_endpoint(raw_endpoint)

    raw_access_key = os.environ.get("AWS_ACCESS_KEY_ID") or ""
    if not raw_access_key.strip():
        if not interactive:
            raise StorageConfigurationError(
                "AWS_ACCESS_KEY_ID not set in non-interactive mode."
            )
        print("\nEnter Cloudflare R2 S3 API credentials (inputs are hidden):")
        raw_access_key = getpass.getpass("Enter R2 Access Key ID: ")

    access_key_id = clean_credential(raw_access_key)
    if not access_key_id:
        raise StorageConfigurationError("R2 Access Key ID cannot be empty.")

    raw_secret_key = os.environ.get("AWS_SECRET_ACCESS_KEY") or ""
    if not raw_secret_key.strip():
        if not interactive:
            raise StorageConfigurationError(
                "AWS_SECRET_ACCESS_KEY not set in non-interactive mode."
            )
        raw_secret_key = getpass.getpass("Enter R2 Secret Access Key: ")

    secret_access_key = clean_credential(raw_secret_key)
    if not secret_access_key:
        raise StorageConfigurationError("R2 Secret Access Key cannot be empty.")

    # Informational warnings only — never rejects based on length
    if len(access_key_id) != 32:
        print(f"  [NOTICE] Access Key ID has {len(access_key_id)} characters (R2 API token IDs are typically 32 chars).")
    if len(secret_access_key) != 64:
        print(f"  [NOTICE] Secret Access Key has {len(secret_access_key)} characters (R2 Secret Keys are typically 64 chars).")

    return normalized_endpoint, access_key_id, secret_access_key


def create_s3_client(
    endpoint_url: str,
    access_key_id: str,
    secret_access_key: str,
    region_name: str = TARGET_REGION,
) -> Any:
    """
    Initializes a Boto3 S3 client configured with SigV4 and path-style addressing.
    """
    try:
        import boto3
        from botocore.config import Config
    except ImportError as exc:
        raise StorageConfigurationError(
            "boto3 package not found. Please run within ml-service/.venv environment:\n"
            "  ./ml-service/.venv/bin/python upload_models_to_r2.py"
        ) from exc

    client_kwargs: Dict[str, Any] = {
        "service_name": "s3",
        "endpoint_url": endpoint_url,
        "aws_access_key_id": access_key_id,
        "aws_secret_access_key": secret_access_key,
        "region_name": region_name,
        "config": Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
        ),
    }

    try:
        return boto3.client(**client_kwargs)
    except Exception as exc:
        raise StorageConfigurationError(f"Failed to create S3 client: {type(exc).__name__}") from None


def describe_storage_error(
    exc: Exception,
    s3_client: Any,
    bucket: str,
    key: str,
    redact: List[str],
) -> str:
    """
    Builds a sanitized description of an S3/R2 error.
    A failed HEAD request carries no response body, so for HTTP 400 a 1-byte ranged GET
    of the same object is issued to obtain the service's XML error code and message.
    Any configured secret or sensitive value is redacted from the text.
    """
    redact_values = list(redact) + ([bucket] if bucket else [])
    response = getattr(exc, "response", None)
    if not isinstance(response, dict) or not response:
        return redact_text(f"{type(exc).__name__}: {exc}", redact_values)

    status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    error = response.get("Error", {}) or {}
    code, message = error.get("Code"), error.get("Message")

    if status == 400 and (not message or code in (None, "400", "BadRequest")):
        body = None
        try:
            probe_response = s3_client.get_object(Bucket=bucket, Key=key, Range="bytes=0-0")
            body = probe_response.get("Body") if isinstance(probe_response, dict) else None
            code = "ObjectExists (HEAD 400)"
            message = "Ranged GET probe succeeded; object exists on remote"
        except Exception as probe_exc:
            probe = (getattr(probe_exc, "response", {}) or {}).get("Error", {}) or {}
            code = probe.get("Code") or code
            message = probe.get("Message") or message or f"{type(probe_exc).__name__}: {probe_exc}"
        finally:
            if hasattr(body, "close"):
                body.close()

    raw_desc = f"HTTP {status or 'unknown'}, code={code or 'unknown'}, message={message or 'n/a'}"
    return redact_text(raw_desc, redact_values)


def probe_bucket_connectivity(
    s3_client: Any,
    bucket: str,
    redact: List[str],
) -> Tuple[bool, str]:
    """
    Tests bucket-level accessibility using a safe, read-only list_objects_v2 probe
    with MaxKeys=1 and Prefix='models/registry/'.
    Permissions required:
      - s3:ListBucket on arn:aws:s3:::stocksense-models-private
    Distinguishes:
      - Authentication error (InvalidAccessKeyId, SignatureDoesNotMatch)
      - Missing bucket (NoSuchBucket)
      - Permission boundary (AccessDenied — token lacks ListBucket, but object ops may still work)
      - Endpoint / Header error (AuthorizationHeaderMalformed, BadRequest)
    """
    redact_values = list(redact) + ([bucket] if bucket else [])
    try:
        resp = s3_client.list_objects_v2(Bucket=bucket, Prefix="models/registry/", MaxKeys=1)
        count = resp.get("KeyCount", 0)
        return True, f"Bucket reachable and authenticated ({count} existing objects found under prefix)"
    except Exception as exc:
        response = getattr(exc, "response", None)
        if not isinstance(response, dict) or not response:
            detail = redact_text(f"[Connection / Client Error] {type(exc).__name__}: {exc}", redact_values)
            return False, detail

        status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        error = response.get("Error", {}) or {}
        code = error.get("Code") or "Unknown"
        message = error.get("Message") or "n/a"

        category = "Unknown Error"
        if code in ("InvalidAccessKeyId", "SignatureDoesNotMatch"):
            category = "Authentication Error (verify Access Key ID and Secret Access Key)"
        elif code in ("NoSuchBucket",):
            category = "Bucket Not Found (check bucket name and account ID)"
        elif code in ("AccessDenied", "Forbidden") or status == 403:
            category = "Permission Boundary (token lacks ListBucket; object-level Read/Write may still function)"
        elif code in ("AuthorizationHeaderMalformed", "400", "BadRequest") or status == 400:
            category = "Request / Header Error (check endpoint URL, region 'auto', and credential formatting)"

        detail = redact_text(f"[{category}] HTTP {status}, code={code}, message={message}", redact_values)
        return False, detail


def check_remote_object(
    s3_client: Any,
    bucket: str,
    key: str,
    redact: List[str],
) -> Optional[int]:
    """
    Probes remote object existence via head_object.
    Returns object size in bytes if it exists, or None if 404/NotFound.
    Uses ranged GET diagnostic probe if head_object returns HTTP 400.
    Raises StorageAccessError if any other failure occurs.
    """
    try:
        resp = s3_client.head_object(Bucket=bucket, Key=key)
        return resp.get("ContentLength")
    except Exception as exc:
        resp = getattr(exc, "response", {}) or {}
        code = str((resp.get("Error", {}) or {}).get("Code", ""))
        status = (resp.get("ResponseMetadata", {}) or {}).get("HTTPStatusCode")
        if status == 404 or code in ("404", "NoSuchKey", "NotFound"):
            return None

        detail = describe_storage_error(exc, s3_client, bucket, key, redact)
        raise StorageAccessError(f"head_object failed for key '{key}': {detail}") from None


def upload_and_verify_model(
    s3_client: Any,
    bucket: str,
    model_id: str,
    local_path: str,
    expected_size: int,
    expected_sha256: str,
    allow_overwrite: bool = False,
    interactive: bool = True,
    redact: Optional[List[str]] = None,
) -> None:
    """
    Uploads a verified local model binary to R2 and confirms remote integrity:
    1. Overwrite check via head_object.
    2. Upload file via Boto3 upload_file.
    3. Post-upload remote head_object size verification.
    4. Post-upload download to temporary file and SHA-256 verification.
    5. Immediate deletion of temporary verification file.
    """
    s3_key = f"models/registry/{model_id}/model.joblib"
    redact_list = redact or []

    # Step 1: Overwrite Protection Check
    existing_size = check_remote_object(s3_client, bucket, s3_key, redact_list)
    if existing_size is not None:
        if allow_overwrite:
            print(f"  [OVERWRITE] Key '{s3_key}' already exists ({existing_size} B). Overwrite permitted.")
        elif interactive:
            print(f"  [WARNING] Key '{s3_key}' already exists in '{bucket}' ({existing_size} B).")
            confirm = input(f"    Confirm overwrite for {model_id}? [y/N]: ").strip().lower()
            if confirm not in ("y", "yes"):
                raise ArtifactSecurityError(
                    f"Upload aborted: overwrite declined for key '{s3_key}'."
                )
        else:
            raise ArtifactSecurityError(
                f"Upload rejected: key '{s3_key}' already exists and overwrite flag was not provided."
            )

    # Step 2: Upload File
    print(f"  [UPLOADING] {model_id} -> s3://{bucket}/{s3_key} ({expected_size} B)...")
    try:
        s3_client.upload_file(
            Filename=local_path,
            Bucket=bucket,
            Key=s3_key,
            ExtraArgs={"ContentType": "application/octet-stream"},
        )
    except Exception as exc:
        detail = describe_storage_error(exc, s3_client, bucket, s3_key, redact_list)
        raise StorageAccessError(f"Failed to upload '{model_id}' to key '{s3_key}': {detail}") from None

    # Step 3: Remote HeadObject Size Check
    print(f"  [VERIFYING] Probing remote head_object...")
    remote_size = check_remote_object(s3_client, bucket, s3_key, redact_list)
    if remote_size is None:
        raise StorageAccessError(f"Uploaded object '{s3_key}' could not be located via head_object.")
    if remote_size != expected_size:
        raise ArtifactSecurityError(
            f"Remote size mismatch for '{s3_key}': expected {expected_size} B, got {remote_size} B"
        )

    # Step 4: Remote Download & SHA-256 Verification
    print(f"  [VERIFYING] Downloading remote object to temporary storage for SHA-256 validation...")
    temp_fd, temp_path = tempfile.mkstemp(prefix=f".r2_verify_{model_id}_", suffix=".tmp")
    os.close(temp_fd)

    try:
        try:
            s3_client.download_file(bucket, s3_key, temp_path)
        except Exception as exc:
            detail = describe_storage_error(exc, s3_client, bucket, s3_key, redact_list)
            raise StorageAccessError(f"Verification download failed for '{s3_key}': {detail}") from None

        downloaded_size = os.path.getsize(temp_path)
        if downloaded_size != expected_size:
            raise ArtifactSecurityError(
                f"Verification download size mismatch for '{s3_key}': expected {expected_size} B, got {downloaded_size} B"
            )

        downloaded_sha256 = compute_file_sha256(temp_path)
        if downloaded_sha256 != expected_sha256:
            raise ArtifactSecurityError(
                f"Verification download SHA-256 mismatch for '{s3_key}'!\n"
                f"  Expected: {expected_sha256}\n"
                f"  Received: {downloaded_sha256}"
            )
        print(f"  [SUCCESS] {model_id} verified remotely: SHA-256 match ({downloaded_sha256[:16]}...)")
    finally:
        # Step 5: Always purge temporary file
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Secure Cloudflare R2 Model Artifact Uploader for StockSense AI."
    )
    parser.add_argument(
        "--registry-dir",
        type=str,
        default=None,
        help="Path to ml-service/models/registry directory.",
    )
    parser.add_argument(
        "--endpoint-url",
        type=str,
        default=None,
        help="R2 S3 API endpoint URL (e.g. https://<ACCOUNT_ID>.r2.cloudflarestorage.com).",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Allow overwriting existing remote objects without interactive confirmation.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Verify local artifacts and show upload plan without making any network calls.",
    )
    parser.add_argument(
        "--non-interactive",
        action="store_true",
        help="Run without interactive prompts (credentials must be present in environment).",
    )

    args = parser.parse_args()

    print("=" * 75)
    print("StockSense AI — Secure Cloudflare R2 Model Artifact Uploader")
    print(f"Target Bucket : {TARGET_BUCKET}")
    print(f"Target Region : {TARGET_REGION}")
    print(f"Approved Models: {len(APPROVED_MODELS)}")
    print("=" * 75)

    # Initialize redaction list early so unexpected errors at any stage never leak secrets
    raw_env_endpoint = (args.endpoint_url or os.environ.get("MODEL_STORAGE_ENDPOINT_URL") or "").strip()
    raw_env_key = os.environ.get("AWS_ACCESS_KEY_ID") or ""
    raw_env_secret = os.environ.get("AWS_SECRET_ACCESS_KEY") or ""
    redact_list: List[str] = [
        TARGET_BUCKET,
        raw_env_endpoint,
        raw_env_key.strip(),
        clean_credential(raw_env_key),
        raw_env_secret.strip(),
        clean_credential(raw_env_secret),
    ]

    try:
        # Step 1: Resolve registry and perform pre-upload local validation
        registry_dir = resolve_registry_dir(args.registry_dir)
        verified_binaries = verify_local_artifacts(registry_dir)

        if args.dry_run:
            print("--- Dry-Run Mode Active ---")
            print("Local artifacts are 100% verified against approved canonical manifest.")
            print(f"Target Bucket: {TARGET_BUCKET}")
            print("Target Keys to be populated:")
            for m in APPROVED_MODELS:
                print(f"  - models/registry/{m}/model.joblib")
            print("\nDry-run complete. No network connections were made.")
            return 0

        # Step 2: Acquire credentials securely
        print("--- [2/4] Storage Credentials Configuration ---")
        endpoint_url, access_key_id, secret_access_key = get_r2_credentials(
            interactive=not args.non_interactive,
            endpoint_override=args.endpoint_url,
        )

        # Extend redaction list with acquired credentials and normalized endpoint details
        account_id = ""
        host = urllib.parse.urlsplit(endpoint_url).hostname or ""
        if host.endswith(R2_HOST_SUFFIX):
            account_id = host.split(".")[0]

        redact_list.extend([
            access_key_id,
            secret_access_key,
            endpoint_url,
            host,
            account_id,
        ])

        masked_host = f"<account-id:{len(account_id)} chars>{R2_HOST_SUFFIX}" if account_id else host
        print(f"  Storage Provider : Cloudflare R2 (S3 API)")
        print(f"  Endpoint Host    : {masked_host}")
        print(f"  Access Key ID    : [{len(access_key_id)} characters provided]")
        print(f"  Secret Access Key: [{len(secret_access_key)} characters provided]")
        print(f"  Addressing       : SigV4, Path-style addressing enforced\n")

        # Step 3: Initialize S3 Client
        print("--- [3/4] Initializing Cloudflare R2 Client ---")
        s3_client = create_s3_client(
            endpoint_url=endpoint_url,
            access_key_id=access_key_id,
            secret_access_key=secret_access_key,
            region_name=TARGET_REGION,
        )
        print("  Client initialized successfully.")

        # Connectivity / bucket probe
        probe_ok, probe_msg = probe_bucket_connectivity(s3_client, TARGET_BUCKET, redact_list)
        if probe_ok:
            print(f"  [PROBE] {probe_msg}\n")
        else:
            print(f"  [PROBE ADVISORY] {probe_msg}")
            print("  Continuing to object-level operations...\n")

        # Step 4: Upload and verify each model artifact
        print(f"--- [4/4] Uploading & Verifying Models into '{TARGET_BUCKET}' ---")
        for idx, (model_id, meta) in enumerate(APPROVED_MODELS.items(), 1):
            print(f"\n[{idx}/{len(APPROVED_MODELS)}] Processing {model_id}...")
            upload_and_verify_model(
                s3_client=s3_client,
                bucket=TARGET_BUCKET,
                model_id=model_id,
                local_path=verified_binaries[model_id],
                expected_size=meta["size_bytes"],
                expected_sha256=meta["sha256"],
                allow_overwrite=args.overwrite,
                interactive=not args.non_interactive,
                redact=redact_list,
            )

        print("\n" + "=" * 75)
        print(f"SUCCESS: All {len(APPROVED_MODELS)} approved model artifacts uploaded and verified!")
        print(f"Remote Bucket: {TARGET_BUCKET}")
        print("Canonical Object Structure:")
        for m in APPROVED_MODELS:
            print(f"  s3://{TARGET_BUCKET}/models/registry/{m}/model.joblib")
        print("=" * 75)
        return 0

    except ArtifactSecurityError as exc:
        safe_msg = redact_text(str(exc), redact_list)
        print(f"\n[SECURITY / INTEGRITY ERROR] {safe_msg}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\n[ABORTED] Operation cancelled by user.", file=sys.stderr)
        return 130
    except Exception as exc:
        safe_msg = redact_text(f"{type(exc).__name__}: {exc}", redact_list)
        print(f"\n[UNEXPECTED ERROR] {safe_msg}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
