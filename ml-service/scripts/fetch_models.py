"""
StockSense AI — Secure Model Artifact Materialization Engine
Downloads, verifies, and atomically materializes the six approved model artifacts
for ML inference and CI validation from secure, private storage.

Security Properties:
1. Whitelist-enforced: Only downloads the 6 approved models (3 champions + 3 baselines).
2. Cryptographic verification: Validates SHA-256 and byte-count against metadata.json before materialization.
3. Fail-closed: Corrupted or tampered binaries are immediately rejected and purged.
4. Safe staging: Downloads into temporary staging files on the same volume; atomic publication via os.replace.
5. Zero-leakage: Secrets are read strictly from environment variables; never logged or serialized.
6. Local bypass: Skips download if authentic, verified binary is already present locally.
"""

import os
import sys
import re
import json
import hashlib
import tempfile
import argparse
import urllib.parse
import urllib.request
import urllib.error
from typing import Dict, List, Optional, Tuple, Any

# Canonical list of approved model identifiers
APPROVED_MODEL_IDS = [
    "xgboost_h1_v1.0.0",
    "xgboost_h3_v1.0.0",
    "random_forest_h5_v1.0.0",
    "logistic_regression_h1_v1.0.0",
    "logistic_regression_h3_v1.0.0",
    "logistic_regression_h5_v1.0.0",
]

DEFAULT_REGISTRY_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "models", "registry")
)


class ArtifactSecurityError(Exception):
    """Raised when an artifact fails security, integrity, or authorization checks."""
    pass


class StorageConfigurationError(ArtifactSecurityError):
    """Raised when the selected storage provider is misconfigured. Messages never contain secret values."""
    pass


_HOSTNAME_LABEL = re.compile(r"^(?!-)[A-Za-z0-9-]{1,63}(?<!-)$")
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def normalize_storage_endpoint(raw: Optional[str]) -> Optional[str]:
    """
    Validates an S3-compatible endpoint URL (e.g. Cloudflare R2) and returns it in
    canonical form 'https://<host>[:port]'. Returns None when no endpoint is set
    (plain AWS S3). Only surrounding whitespace (a common copy-paste artifact) is
    removed; anything else that is malformed raises StorageConfigurationError with a
    description of the problem that never echoes the value itself.
    """
    if raw is None:
        return None
    value = raw.strip()
    if not value:
        return None

    hint = "Expected format: https://<ACCOUNT_ID>.r2.cloudflarestorage.com"
    if value[0] in "\"'" or value[-1] in "\"'":
        raise StorageConfigurationError(
            f"MODEL_STORAGE_ENDPOINT_URL is wrapped in quotes; remove the quotes. {hint}"
        )
    if any(ch.isspace() for ch in value):
        raise StorageConfigurationError(
            f"MODEL_STORAGE_ENDPOINT_URL contains spaces or line breaks inside it. {hint}"
        )
    if "://" not in value:
        raise StorageConfigurationError(
            f"MODEL_STORAGE_ENDPOINT_URL is missing the 'https://' prefix. {hint}"
        )

    parts = urllib.parse.urlsplit(value)
    try:
        hostname = parts.hostname
        port = parts.port
    except ValueError:
        hostname, port = None, None

    if parts.username is not None or parts.password is not None:
        raise StorageConfigurationError(
            "MODEL_STORAGE_ENDPOINT_URL must not embed credentials; use AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY."
        )
    if not hostname or not all(_HOSTNAME_LABEL.match(label) for label in hostname.rstrip(".").split(".")):
        if hostname not in _LOOPBACK_HOSTS:
            raise StorageConfigurationError(
                f"MODEL_STORAGE_ENDPOINT_URL does not contain a valid host name "
                f"(placeholders such as <ACCOUNT_ID> must be replaced). {hint}"
            )
    scheme = parts.scheme.lower()
    if scheme != "https" and not (scheme == "http" and hostname in _LOOPBACK_HOSTS):
        raise StorageConfigurationError(
            f"MODEL_STORAGE_ENDPOINT_URL must use https:// (http:// is only allowed for localhost). {hint}"
        )
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise StorageConfigurationError(
            "MODEL_STORAGE_ENDPOINT_URL must be the account endpoint only, without a bucket name or path; "
            f"the bucket belongs in MODEL_STORAGE_BUCKET. {hint}"
        )

    host = f"[{hostname}]" if ":" in hostname else hostname
    return f"{scheme}://{host}" + (f":{port}" if port else "")


def compute_file_sha256(file_path: str) -> str:
    """Computes SHA-256 hexadecimal digest of a file in 64KB chunks."""
    hasher = hashlib.sha256()
    with open(file_path, "rb") as f:
        while chunk := f.read(65536):
            hasher.update(chunk)
    return hasher.hexdigest()


def get_model_metadata(registry_dir: str, model_id: str) -> Dict[str, Any]:
    """Reads and parses metadata.json for an approved model."""
    if model_id not in APPROVED_MODEL_IDS:
        raise ArtifactSecurityError(
            f"Unauthorized model ID '{model_id}'. Only approved release candidate models may be fetched."
        )

    meta_path = os.path.join(registry_dir, model_id, "metadata.json")
    if not os.path.exists(meta_path):
        raise FileNotFoundError(f"Required metadata sidecar missing at: {meta_path}")

    with open(meta_path, "r", encoding="utf-8") as f:
        return json.load(f)


def verify_local_binary(registry_dir: str, model_id: str) -> Tuple[bool, str]:
    """
    Checks if a local binary is present and cryptographically authentic.
    Returns (is_valid, reason).
    """
    try:
        metadata = get_model_metadata(registry_dir, model_id)
    except Exception as exc:
        return False, f"Metadata error: {exc}"

    expected_sha256 = metadata.get("artifact_sha256")
    expected_size = metadata.get("artifact_size_bytes")
    binary_path = os.path.join(registry_dir, model_id, "model.joblib")

    if not os.path.exists(binary_path):
        return False, "Binary file does not exist on disk"

    actual_size = os.path.getsize(binary_path)
    if actual_size != expected_size:
        return False, f"Size mismatch: expected {expected_size} B, got {actual_size} B"

    actual_sha256 = compute_file_sha256(binary_path)
    if actual_sha256 != expected_sha256:
        return False, f"SHA-256 mismatch: expected {expected_sha256}, got {actual_sha256}"

    return True, "Valid"


def download_artifact(
    model_id: str,
    target_dir: str,
    expected_sha256: str,
    expected_size: int,
    auth_token: Optional[str] = None,
    base_url: Optional[str] = None,
    custom_url: Optional[str] = None,
    s3_client: Optional[Any] = None,
    s3_bucket: Optional[str] = None,
) -> str:
    """
    Downloads an artifact into a temporary file in target_dir, validates checksum,
    and returns the staging file path.
    """
    os.makedirs(target_dir, exist_ok=True)
    staging_fd, staging_path = tempfile.mkstemp(
        prefix=f".fetch_{model_id}_", suffix=".tmp", dir=target_dir
    )
    os.close(staging_fd)

    try:
        # Strategy A: AWS / S3 / R2 Boto3 client
        if s3_client and s3_bucket:
            s3_key = f"models/registry/{model_id}/model.joblib"
            s3_client.download_file(s3_bucket, s3_key, staging_path)

        # Strategy B: Explicit Custom URL (e.g. presigned URL)
        elif custom_url:
            req = urllib.request.Request(custom_url)
            if auth_token:
                req.add_header("Authorization", f"Bearer {auth_token}")
            with urllib.request.urlopen(req, timeout=30) as resp, open(staging_path, "wb") as out_f:
                while chunk := resp.read(65536):
                    out_f.write(chunk)

        # Strategy C: Base URL + Model Path
        elif base_url:
            clean_base = base_url.rstrip("/")
            url = f"{clean_base}/{model_id}/model.joblib"
            req = urllib.request.Request(url)
            if auth_token:
                req.add_header("Authorization", f"Bearer {auth_token}")
            with urllib.request.urlopen(req, timeout=30) as resp, open(staging_path, "wb") as out_f:
                while chunk := resp.read(65536):
                    out_f.write(chunk)

        else:
            raise ArtifactSecurityError(
                f"No secure storage backend configured for downloading model '{model_id}'. "
                f"Set MODEL_STORAGE_URL, MODEL_STORAGE_BUCKET, or presigned URL environment variables."
            )

        # Integrity check: byte count
        downloaded_size = os.path.getsize(staging_path)
        if downloaded_size != expected_size:
            raise ArtifactSecurityError(
                f"Artifact size mismatch for model '{model_id}': expected {expected_size} bytes, "
                f"downloaded {downloaded_size} bytes."
            )

        # Integrity check: SHA-256
        downloaded_sha256 = compute_file_sha256(staging_path)
        if downloaded_sha256 != expected_sha256:
            raise ArtifactSecurityError(
                f"Artifact SHA-256 verification failed for model '{model_id}'!\n"
                f"  Expected: {expected_sha256}\n"
                f"  Received: {downloaded_sha256}\n"
                f"Downloaded binary fails cryptographic integrity; purged immediately."
            )

        return staging_path

    except Exception:
        if os.path.exists(staging_path):
            os.remove(staging_path)
        raise


def materialize_model(
    registry_dir: str,
    model_id: str,
    force: bool = False,
    auth_token: Optional[str] = None,
    base_url: Optional[str] = None,
    s3_client: Optional[Any] = None,
    s3_bucket: Optional[str] = None,
) -> bool:
    """
    Ensures model_id is present and cryptographically authentic in registry_dir.
    Downloads if missing or force=True.
    """
    model_dir = os.path.join(registry_dir, model_id)
    final_path = os.path.join(model_dir, "model.joblib")
    metadata = get_model_metadata(registry_dir, model_id)
    expected_sha256 = metadata["artifact_sha256"]
    expected_size = metadata["artifact_size_bytes"]

    if not force:
        is_valid, reason = verify_local_binary(registry_dir, model_id)
        if is_valid:
            print(f"  [OK] {model_id}: verified local binary ({expected_size} B, SHA-256: {expected_sha256[:12]}...)")
            return True
        else:
            print(f"  [FETCH NEEDED] {model_id}: {reason}")

    # Check for per-model presigned URL override: e.g. MODEL_DOWNLOAD_URL_XGBOOST_H1_V1_0_0
    env_var_name = f"MODEL_DOWNLOAD_URL_{model_id.upper().replace('.', '_').replace('-', '_')}"
    custom_url = os.environ.get(env_var_name)

    print(f"  [DOWNLOADING] {model_id}...")
    staging_file = download_artifact(
        model_id=model_id,
        target_dir=model_dir,
        expected_sha256=expected_sha256,
        expected_size=expected_size,
        auth_token=auth_token,
        base_url=base_url,
        custom_url=custom_url,
        s3_client=s3_client,
        s3_bucket=s3_bucket,
    )

    # Atomic publication into final destination
    os.replace(staging_file, final_path)
    print(f"  [VERIFIED & MATERIALIZED] {model_id}: SHA-256 match -> {final_path}")
    return True


def materialize_all_models(
    registry_dir: Optional[str] = None,
    verify_only: bool = False,
    force: bool = False,
) -> bool:
    """
    Validates or materializes all six approved release candidate models.
    """
    reg_dir = os.path.abspath(registry_dir or DEFAULT_REGISTRY_DIR)
    print(f"StockSense AI — Model Artifact Materialization Engine")
    print(f"Registry Directory: {reg_dir}")
    print(f"Target Models: {len(APPROVED_MODEL_IDS)} approved artifacts")
    print("-" * 75)

    if verify_only:
        all_ok = True
        for m in APPROVED_MODEL_IDS:
            valid, reason = verify_local_binary(reg_dir, m)
            status = "VERIFIED" if valid else f"INVALID ({reason})"
            print(f"  {m:<32} : {status}")
            if not valid:
                all_ok = False
        return all_ok

    # Resolve environment configuration
    base_url = os.environ.get("MODEL_STORAGE_URL") or os.environ.get("MODEL_STORAGE_BASE_URL")
    auth_token = os.environ.get("MODEL_STORAGE_TOKEN") or os.environ.get("MODEL_STORAGE_AUTH_TOKEN")
    s3_bucket = os.environ.get("MODEL_STORAGE_BUCKET")

    s3_client = None
    if s3_bucket:
        # Object storage is the selected provider: any setup failure is fatal (fail-closed).
        # Never degrade to another provider, and never echo configuration values.
        try:
            endpoint_url = normalize_storage_endpoint(os.environ.get("MODEL_STORAGE_ENDPOINT_URL"))
            region_name = (
                (os.environ.get("AWS_REGION") or "").strip()
                or (os.environ.get("MODEL_STORAGE_REGION") or "").strip()
                or "us-east-1"
            )
            try:
                import boto3
            except ImportError as exc:
                raise StorageConfigurationError(
                    "boto3 is not installed; S3/R2 bucket access requires the boto3 package."
                ) from exc
            try:
                s3_client = boto3.client(
                    "s3",
                    endpoint_url=endpoint_url,
                    region_name=region_name,
                )
            except Exception as exc:
                raise StorageConfigurationError(
                    f"Failed to initialize the S3/R2 client ({type(exc).__name__}). "
                    "Check MODEL_STORAGE_ENDPOINT_URL and AWS_REGION."
                ) from None
        except StorageConfigurationError as exc:
            print(f"  [ERROR] Storage configuration error: {exc}")
            print("-" * 75)
            print(f"Materialization Summary: 0/{len(APPROVED_MODEL_IDS)} models verified and ready.")
            return False

    success_count = 0
    for m in APPROVED_MODEL_IDS:
        try:
            if materialize_model(
                registry_dir=reg_dir,
                model_id=m,
                force=force,
                auth_token=auth_token,
                base_url=base_url,
                s3_client=s3_client,
                s3_bucket=s3_bucket,
            ):
                success_count += 1
        except Exception as exc:
            print(f"  [ERROR] Failed to materialize {m}: {exc}")

    print("-" * 75)
    print(f"Materialization Summary: {success_count}/{len(APPROVED_MODEL_IDS)} models verified and ready.")
    return success_count == len(APPROVED_MODEL_IDS)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Securely materialize and verify approved model artifacts."
    )
    parser.add_argument(
        "--registry-dir",
        type=str,
        default=DEFAULT_REGISTRY_DIR,
        help="Path to models registry directory",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Only verify existing local artifacts without attempting downloads",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Force re-download even if a valid local artifact is present",
    )
    args = parser.parse_args()

    success = materialize_all_models(
        registry_dir=args.registry_dir,
        verify_only=args.verify_only,
        force=args.force,
    )
    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
