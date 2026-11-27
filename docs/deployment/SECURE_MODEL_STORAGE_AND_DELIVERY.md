# StockSense AI — Secure Model Artifact Storage & Delivery Architecture

**Version:** 1.0.0<br>
**Target Release:** v1.1.0<br>
**Classification:** Confidential & Proprietary<br>
**Scope:** GitHub Actions CI, Container Build, and Production Deployment<br>

---

## 1. Executive Summary & Security Policy

The StockSense AI repository (`https://github.com/Vansh7696/stocksense-ai`) is **public**. Under statutory project safeguards and intellectual property policies:
- **Zero Model Binaries in Public Git:** No trained model binaries (`*.joblib`) may be committed, staged, or pushed to public Git history.
- **Strictly Private Storage:** All serialized model artifacts are stored exclusively in private, authenticated cloud object storage.
- **Fail-Closed Cryptographic Verification:** All materialization routines verify SHA-256 digests and byte counts against immutable `metadata.json` descriptors before deserialization (`joblib.load()`).
- **Whitelisted Artifacts Only:** Only the six approved model artifacts are retrievable.

---

## 2. Approved Model Artifacts Inventory

| Model ID | Target Horizon | Algorithm | Expected Size | Approved SHA-256 Checksum |
| :--- | :---: | :--- | :---: | :--- |
| `xgboost_h1_v1.0.0` | h=1 | XGBoost Classifier (Champion) | 55,446 B | `de20b76f50ac3f755be689f9103799153f651b1fe953a3fc5268df9d6898d7fb` |
| `xgboost_h3_v1.0.0` | h=3 | XGBoost Classifier (Champion) | 15,661 B | `cd99702a67888c4cc449a82c58d2ee420d661229323bb883f052dbf839896dbc` |
| `random_forest_h5_v1.0.0` | h=5 | Random Forest (Champion) | 128,072 B | `31f38a811f91cec56135a1ce4d288693e5261a5a1922a317913a15ef32e0c57a` |
| `logistic_regression_h1_v1.0.0` | h=1 | Multinomial Logistic (Baseline) | 2,380 B | `5f35a9d74943747559c653af72eab9095ade4b8d5057e8d0aec778be0ea14f87` |
| `logistic_regression_h3_v1.0.0` | h=3 | Multinomial Logistic (Baseline) | 2,398 B | `022b98bbd3c43963190ecd370199185d2ec1ac04bd425747d2bf00253323bb6f` |
| `logistic_regression_h5_v1.0.0` | h=5 | Multinomial Logistic (Baseline) | 2,394 B | `c88b46e78ee2ea7f5eb0cd2a7c7ee137bb8835e647e49da5169205c622d22a52` |
| **Total Artifact Payload** | — | — | **206,351 B (201.51 KB)** | — |

---

## 3. Storage Architecture Options & Evaluation

### Recommended Option: Cloudflare R2 or AWS S3 (Private Bucket)
- **Object Storage Path Structure:**
  ```
  s3://stocksense-models-private/
    ├── xgboost_h1_v1.0.0/model.joblib
    ├── xgboost_h3_v1.0.0/model.joblib
    ├── random_forest_h5_v1.0.0/model.joblib
    ├── logistic_regression_h1_v1.0.0/model.joblib
    ├── logistic_regression_h3_v1.0.0/model.joblib
    └── logistic_regression_h5_v1.0.0/model.joblib
  ```
- **Access Policy:**
  - Public access block: **Enabled (All public access strictly disabled)**.
  - IAM Policy: Read-only `s3:GetObject` on the bucket.
  - Zero egress fees if using Cloudflare R2; minimal tier on AWS S3 (201 KB payload).

---

## 4. Required Secrets & Configuration

### For GitHub Actions CI (`Settings -> Secrets and variables -> Actions`)

Configure **either** S3 credentials **or** an authenticated HTTPS endpoint:

#### Option A: S3 / Cloudflare R2 Credentials
| Secret Name | Description | Example / Note |
| :--- | :--- | :--- |
| `MODEL_STORAGE_BUCKET` | Name of the private bucket | `stocksense-models-private` |
| `AWS_ACCESS_KEY_ID` | Read-only access key ID | `AKIA...` or R2 Token ID |
| `AWS_SECRET_ACCESS_KEY` | Read-only secret access key | Sensitive |
| `MODEL_STORAGE_ENDPOINT_URL` | Endpoint URL (for Cloudflare R2 or MinIO) | `https://<id>.r2.cloudflarestorage.com` |
| `AWS_REGION` | Storage region | `us-east-1` or `auto` |

#### Option B: Authenticated REST / HTTPS Endpoint
| Secret Name | Description | Example / Note |
| :--- | :--- | :--- |
| `MODEL_STORAGE_URL` | Base HTTPS URL serving artifacts | `https://models.internal.stocksense.ai` |
| `MODEL_STORAGE_TOKEN` | Bearer token for authentication | Sensitive auth token |

---

## 5. Artifact Materialization & Lifecycle

### In GitHub Actions Workflow (`.github/workflows/ci.yml`)
Prior to running the ML service test suite:
```yaml
      - name: Materialize Approved ML Model Artifacts
        env:
          MODEL_STORAGE_BUCKET: ${{ secrets.MODEL_STORAGE_BUCKET }}
          AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
          AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
          MODEL_STORAGE_ENDPOINT_URL: ${{ secrets.MODEL_STORAGE_ENDPOINT_URL }}
          MODEL_STORAGE_URL: ${{ secrets.MODEL_STORAGE_URL }}
          MODEL_STORAGE_TOKEN: ${{ secrets.MODEL_STORAGE_TOKEN }}
        run: |
          python scripts/fetch_models.py
```

### In Production ML Service Deployment
1. **Container Startup Hook:** In production containers or Kubernetes pods, the entrypoint or an init container executes `python scripts/fetch_models.py` before starting `gunicorn`.
2. **Local Development Bypass:** If valid model binaries are already present locally on developer workstations, `fetch_models.py` computes their checksums, validates them against `metadata.json`, and bypasses network downloading entirely.

---

## 6. Security Guarantees & Tamper Resistance

1. **Pre-Deserialization Verification:** Binaries are never loaded by `joblib.load()` without passing SHA-256 matching against `metadata.json`.
2. **Atomic Staging:** Downloads write to `.fetch_<model_id>_<random>.tmp` and publish atomically via `os.replace`. Partial downloads are deleted on failure.
3. **Immutability:** Existing models are not overwritten unless explicitly requested, preventing runtime substitution attacks.
4. **Zero Secret Printing:** Secrets and tokens are read strictly from process environment variables and are excluded from logging or exception outputs.
