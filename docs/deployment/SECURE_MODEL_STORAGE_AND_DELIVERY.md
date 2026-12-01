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
  Canonical object key: `models/registry/{model_id}/model.joblib`
  ```
  s3://stocksense-models-private/
    └── models/
        └── registry/
            ├── xgboost_h1_v1.0.0/model.joblib
            ├── xgboost_h3_v1.0.0/model.joblib
            ├── random_forest_h5_v1.0.0/model.joblib
            ├── logistic_regression_h1_v1.0.0/model.joblib
            ├── logistic_regression_h3_v1.0.0/model.joblib
            └── logistic_regression_h5_v1.0.0/model.joblib
  ```
- **Access Policy (both providers):**
  - Public access: **Disabled** (no public bucket, no public `r2.dev` URL, no public ACLs).
  - Credentials are **read-only** and scoped to this one bucket. They must never grant write, delete or list access to other buckets.
  - Zero egress fees if using Cloudflare R2; minimal tier on AWS S3 (201 KB payload).

#### AWS S3: IAM Permissions
Attach a policy like this to a dedicated IAM user (or role) used only for model delivery:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadApprovedModelArtifacts",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::stocksense-models-private/models/registry/*"
    }
  ]
}
```
- `s3:GetObject` is sufficient. The download also issues a `HEAD` request, which is authorized by `s3:GetObject`.
- Keep S3 Block Public Access enabled on the bucket.

#### Cloudflare R2: API Token Permissions
R2 does not use AWS IAM policies or ARNs. Create an **R2 API token** (R2 → Manage R2 API Tokens) with:
- Permission: **Object Read only**.
- Scope: **Apply to specific buckets only** → `stocksense-models-private`.
- The token's **Access Key ID** and **Secret Access Key** become `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. The account's S3 API endpoint (`https://<account_id>.r2.cloudflarestorage.com`) becomes `MODEL_STORAGE_ENDPOINT_URL`.
- Do not use an "Admin Read & Write" token, an account-wide token, or a Cloudflare global API key.

**`MODEL_STORAGE_ENDPOINT_URL` must be exactly** `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`. Use the 32-character account ID from the Cloudflare dashboard, and `https://<ACCOUNT_ID>.eu.r2.cloudflarestorage.com` for EU-jurisdiction buckets. `fetch_models.py` validates this before connecting and stops with a specific error (never showing the value) if the endpoint:
- is missing the `https://` prefix, or is only the account ID
- is wrapped in quotes, or contains spaces inside it
- still contains a placeholder such as `<ACCOUNT_ID>`
- ends with the bucket name or any other path. The bucket-details page in Cloudflare shows a URL ending in `/stocksense-models-private`; remove that part, because the bucket goes in `MODEL_STORAGE_BUCKET`.

Leading or trailing spaces and line breaks from copy-paste are trimmed automatically.

**R2 credential formats.** A failed `HEAD` request carries no explanation, so a wrong value here shows up only as `400 Bad Request`. `fetch_models.py` checks these before connecting:

| Secret | Must contain | Common mistake | Check |
| :--- | :--- | :--- | :--- |
| `AWS_ACCESS_KEY_ID` | The token's **Access Key ID** (the token's `id`, normally 32 hexadecimal characters) | Pasting the **token value** (about 40 characters) or the account ID | Warning |
| `AWS_SECRET_ACCESS_KEY` | The token's **Secret Access Key** (SHA-256 of the token value, normally 64 hexadecimal characters) | Pasting the token value | Warning |
| `AWS_REGION` | `auto` (empty and `us-east-1` are aliases) | A region such as `us-west-2`, `eu` or `wnam` | Stops the run |
| `MODEL_STORAGE_BUCKET` | Only the bucket name, e.g. `stocksense-models-private` | `s3://…`, a URL, uppercase letters or a trailing path | Stops the run |

The bucket and region rules are Cloudflare's documented rules, so a violation stops the run. Cloudflare does not document the key lengths, so an unusual key only produces a warning. R2's own response then decides, and any rejection still fails the run.

The Access Key ID and Secret Access Key are shown **only once**, when the R2 API token is created. If they weren't saved, create a new token (Object Read, scoped to this bucket) and update both secrets.

If R2 still rejects a request, the log shows R2's own error code and message (obtained with a 1-byte ranged `GET`), with the bucket, keys and account ID redacted. The log also prints the selected provider, endpoint host with the account ID hidden, region, bucket-name length and addressing style.

---

## 4. Required Secrets & Configuration

### For GitHub Actions CI (`Settings -> Secrets and variables -> Actions`)

CI picks **exactly one** provider, in this order of precedence:

| Precedence | Provider | Required secrets | Optional secrets |
| :--- | :--- | :--- | :--- |
| 1 | **Cloudflare R2** | `MODEL_STORAGE_BUCKET`, `MODEL_STORAGE_ENDPOINT_URL`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | `AWS_REGION` (use `auto`) |
| 2 | **AWS S3** | `MODEL_STORAGE_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and **no** `MODEL_STORAGE_ENDPOINT_URL` | `AWS_REGION` (defaults to `us-east-1`) |
| 3 | **HTTPS** | `MODEL_STORAGE_URL` | `MODEL_STORAGE_TOKEN` |
| — | none | — | — |

Selection rules:
- **R2 and AWS S3 are told apart by `MODEL_STORAGE_ENDPOINT_URL`.** If it is set, the setup is treated as R2 and needs all four R2 secrets. Incomplete R2 credentials are never reinterpreted as AWS S3.
- **Incomplete object-storage credentials are ignored, never partially used.** CI emits a warning that names the missing secrets (never their values). It then falls back to HTTPS if `MODEL_STORAGE_URL` is set, and otherwise selects none.
- **None selected:** materialization and the model-dependent integration suites are skipped, and the job prints an explicit "SKIPPED (not verified)" notice.
- **Fail-closed:** once a provider is selected, every one of the six artifacts must download from it and pass byte-count and SHA-256 verification, or the job fails. CI never falls back to another provider after a failed download.
- **Least privilege:** the materialization step only receives the variables the selected provider uses. For example, the HTTPS path never receives AWS/R2 keys, and the object-storage path never receives the HTTPS token. Variables left empty are unset before `fetch_models.py` runs.

#### Secret reference
| Secret Name | Used by | Description | Example / Note |
| :--- | :--- | :--- | :--- |
| `MODEL_STORAGE_BUCKET` | R2, S3 | Name of the private bucket | `stocksense-models-private` |
| `AWS_ACCESS_KEY_ID` | R2, S3 | Read-only access key ID | IAM access key ID, or R2 token Access Key ID |
| `AWS_SECRET_ACCESS_KEY` | R2, S3 | Read-only secret access key | Sensitive |
| `MODEL_STORAGE_ENDPOINT_URL` | R2 only | S3 API endpoint. **Leave unset for AWS S3.** | `https://<account_id>.r2.cloudflarestorage.com` |
| `AWS_REGION` | R2, S3 (optional) | Storage region | `auto` for R2; bucket region for S3 |
| `MODEL_STORAGE_URL` | HTTPS | Base HTTPS URL serving `{model_id}/model.joblib` | `https://models.internal.stocksense.ai` |
| `MODEL_STORAGE_TOKEN` | HTTPS (optional) | Bearer token for authentication | Sensitive auth token |

---

## 5. Artifact Materialization & Lifecycle

### In GitHub Actions Workflow (`.github/workflows/ci.yml`)
The `ml-service-test` job runs two steps before the model-dependent test suites. This is an abridged excerpt; `.github/workflows/ci.yml` is authoritative.
```yaml
      - name: Check Model Storage Secret Configuration
        id: check-secrets
        env:
          MODEL_STORAGE_URL: ${{ secrets.MODEL_STORAGE_URL }}
          MODEL_STORAGE_BUCKET: ${{ secrets.MODEL_STORAGE_BUCKET }}
          MODEL_STORAGE_ENDPOINT_URL: ${{ secrets.MODEL_STORAGE_ENDPOINT_URL }}
          AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
          AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
        run: |
          # Emits provider=r2|s3|https|none and configured=true|false
          # using the precedence rules above. Prints names and booleans only.

      - name: Materialize Approved ML Model Artifacts
        if: steps.check-secrets.outputs.configured == 'true'
        env:
          STORAGE_PROVIDER: ${{ steps.check-secrets.outputs.provider }}
          MODEL_STORAGE_BUCKET: ${{ (steps.check-secrets.outputs.provider == 'r2' || steps.check-secrets.outputs.provider == 's3') && secrets.MODEL_STORAGE_BUCKET || '' }}
          AWS_ACCESS_KEY_ID: ${{ (steps.check-secrets.outputs.provider == 'r2' || steps.check-secrets.outputs.provider == 's3') && secrets.AWS_ACCESS_KEY_ID || '' }}
          AWS_SECRET_ACCESS_KEY: ${{ (steps.check-secrets.outputs.provider == 'r2' || steps.check-secrets.outputs.provider == 's3') && secrets.AWS_SECRET_ACCESS_KEY || '' }}
          AWS_REGION: ${{ (steps.check-secrets.outputs.provider == 'r2' || steps.check-secrets.outputs.provider == 's3') && secrets.AWS_REGION || '' }}
          MODEL_STORAGE_ENDPOINT_URL: ${{ steps.check-secrets.outputs.provider == 'r2' && secrets.MODEL_STORAGE_ENDPOINT_URL || '' }}
          MODEL_STORAGE_URL: ${{ steps.check-secrets.outputs.provider == 'https' && secrets.MODEL_STORAGE_URL || '' }}
          MODEL_STORAGE_TOKEN: ${{ steps.check-secrets.outputs.provider == 'https' && secrets.MODEL_STORAGE_TOKEN || '' }}
        run: |
          # Unsets empty variables (boto3 rejects an empty endpoint URL), then:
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
