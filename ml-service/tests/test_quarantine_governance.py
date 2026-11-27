"""
StockSense AI — Phase 6 Quarantine & OOS Governance Tests
Verifies that independent prospective certification enforces a strict out-of-sample
floor date (>= 2026-11-10), preventing contamination from historically exposed
or quarantined partitions.
"""

import pytest
from app.services.splitting import (
    MAX_TRAINING_DATE,
    MAX_VALIDATION_DATE,
    QUARANTINED_TEST_START_DATE,
    QUARANTINED_TEST_END_DATE,
    CERTIFICATION_OOS_FLOOR_DATE,
    HistoricalDataContaminationError,
    enforce_certification_data_purity,
)


class TestQuarantineGovernanceConstants:
    """Verifies temporal ordering and boundary values of all lifecycle splits."""

    def test_canonical_boundary_values(self):
        assert MAX_TRAINING_DATE == "2026-03-11"
        assert MAX_VALIDATION_DATE == "2026-07-13"
        assert QUARANTINED_TEST_START_DATE == "2026-07-14"
        assert QUARANTINED_TEST_END_DATE == "2026-11-09"
        assert CERTIFICATION_OOS_FLOOR_DATE == "2026-11-10"

    def test_chronological_ordering(self):
        assert MAX_TRAINING_DATE < MAX_VALIDATION_DATE
        assert MAX_VALIDATION_DATE < QUARANTINED_TEST_START_DATE
        assert QUARANTINED_TEST_START_DATE <= QUARANTINED_TEST_END_DATE
        assert QUARANTINED_TEST_END_DATE < CERTIFICATION_OOS_FLOOR_DATE


class TestCertificationDataPurityEnforcement:
    """Verifies fail-closed rejection of historical observation dates in prospective evaluation."""

    def test_rejects_empty_date_sequence(self):
        with pytest.raises(ValueError, match="observation_dates sequence cannot be empty"):
            enforce_certification_data_purity([])

    @pytest.mark.parametrize(
        "historical_date",
        [
            "2026-11-09",  # Last date of retired quarantined test partition
            "2026-11-08",
            "2026-07-14",  # Start of retired quarantined test partition
            "2026-07-13",  # Last date of validation partition
            "2026-03-12",  # Start of validation partition
            "2026-03-11",  # Last date of nominal training
            "2024-09-02",  # First date of clean feature calendar
            "2023-11-12",  # Start of raw dataset
        ],
    )
    def test_rejects_historical_date_strings(self, historical_date):
        with pytest.raises(HistoricalDataContaminationError) as exc_info:
            enforce_certification_data_purity([historical_date])
        assert "Certification evaluation rejected" in str(exc_info.value)
        assert historical_date in str(exc_info.value)
        assert CERTIFICATION_OOS_FLOOR_DATE in str(exc_info.value)

    def test_rejects_historical_iso_timestamps(self):
        historical_iso = "2026-11-09T09:15:00.000Z"
        with pytest.raises(HistoricalDataContaminationError) as exc_info:
            enforce_certification_data_purity([historical_iso])
        assert "Certification evaluation rejected" in str(exc_info.value)
        assert "2026-11-09" in str(exc_info.value)

    def test_rejects_batch_containing_any_historical_date(self):
        batch = [
            "2026-11-10",  # Valid
            "2026-11-11",  # Valid
            "2026-11-09",  # CONTAMINATED!
            "2026-11-12",  # Valid
        ]
        with pytest.raises(HistoricalDataContaminationError) as exc_info:
            enforce_certification_data_purity(batch)
        assert "2026-11-09" in str(exc_info.value)

    @pytest.mark.parametrize(
        "valid_date",
        [
            "2026-11-10",  # Exactly on the floor boundary
            "2026-11-11",
            "2026-11-15",
            "2026-12-01",
            "2027-01-15",
            "2026-11-10T09:15:00.000Z",  # ISO format on boundary
            "2026-12-01T15:30:00+05:30",  # ISO with IST offset
        ],
    )
    def test_accepts_valid_prospective_dates(self, valid_date):
        # Should not raise any exception
        enforce_certification_data_purity([valid_date])

    def test_accepts_multi_date_valid_sequence(self):
        valid_sequence = [
            "2026-11-10",
            "2026-11-11",
            "2026-11-12",
            "2026-11-13",
            "2026-11-16",
        ]
        enforce_certification_data_purity(valid_sequence)


class TestProspectiveEvaluationPathIntegration:
    """Verifies that the OOS data-purity guard is integrated into the actual evaluation execution path."""

    def test_validate_dataset_rejects_empty_or_malformed(self):
        from app.services.evaluation import validate_prospective_certification_dataset

        with pytest.raises(ValueError, match="must be a non-empty dictionary"):
            validate_prospective_certification_dataset({})

        with pytest.raises(ValueError, match="must be a non-empty list"):
            validate_prospective_certification_dataset({"RELIANCE": []})

        with pytest.raises(ValueError, match="missing 'timestamp'"):
            validate_prospective_certification_dataset({"RELIANCE": [{"close": 2500}]})

    def test_validate_dataset_rejects_contaminated_historical_candles(self):
        from app.services.evaluation import validate_prospective_certification_dataset

        contaminated_data = {
            "RELIANCE": [
                {"timestamp": "2026-11-10T09:15:00.000Z", "close": 2500},
                {"timestamp": "2026-11-09T09:15:00.000Z", "close": 2490},  # LEAK!
            ]
        }
        with pytest.raises(HistoricalDataContaminationError) as exc_info:
            validate_prospective_certification_dataset(contaminated_data)
        assert "2026-11-09" in str(exc_info.value)
        assert "Certification evaluation rejected" in str(exc_info.value)

    def test_validate_dataset_accepts_clean_prospective_candles(self):
        from app.services.evaluation import validate_prospective_certification_dataset

        clean_data = {
            "RELIANCE": [
                {"timestamp": "2026-11-10T09:15:00.000Z", "close": 2500},
                {"timestamp": "2026-11-11T09:15:00.000Z", "close": 2510},
            ],
            "TCS": [
                {"timestamp": "2026-11-10T09:15:00.000Z", "close": 4100},
                {"timestamp": "2026-11-12T09:15:00.000Z", "close": 4120},
            ],
        }
        dates = validate_prospective_certification_dataset(clean_data)
        assert dates == ["2026-11-10", "2026-11-11", "2026-11-12"]

    def test_execute_evaluation_rejects_retired_historical_experiment_id(self, tmp_path):
        from app.services.evaluation import execute_prospective_certification_evaluation, EvaluationError

        with pytest.raises(EvaluationError, match="RETIRED_HISTORICALLY_EXPOSED"):
            execute_prospective_certification_evaluation(
                dataset_path=str(tmp_path / "dummy.json"),
                dataset_sha256="dummy",
                experiment_id="eval_phase_5c3_final_test_20261116",
            )

    def test_execute_evaluation_rejects_tampered_dataset_hash(self, tmp_path):
        import json
        from app.services.evaluation import execute_prospective_certification_evaluation, EvaluationPreGateFailedError

        ds_file = tmp_path / "prospective_data.json"
        clean_data = {
            "RELIANCE": [{"timestamp": "2026-11-10T09:15:00.000Z", "close": 2500}]
        }
        ds_file.write_text(json.dumps(clean_data))

        with pytest.raises(EvaluationPreGateFailedError, match="Dataset SHA-256 mismatch"):
            execute_prospective_certification_evaluation(
                dataset_path=str(ds_file),
                dataset_sha256="wrong_expected_sha256",
                experiment_id="eval_phase_6_test",
            )

    def test_execute_evaluation_rejects_contaminated_dataset_file(self, tmp_path):
        import json
        import hashlib
        from app.services.evaluation import execute_prospective_certification_evaluation

        ds_file = tmp_path / "contaminated_data.json"
        contaminated_data = {
            "RELIANCE": [{"timestamp": "2026-11-09T09:15:00.000Z", "close": 2500}]
        }
        content = json.dumps(contaminated_data)
        ds_file.write_text(content)
        actual_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()

        with pytest.raises(HistoricalDataContaminationError):
            execute_prospective_certification_evaluation(
                dataset_path=str(ds_file),
                dataset_sha256=actual_hash,
                experiment_id="eval_phase_6_test",
            )
