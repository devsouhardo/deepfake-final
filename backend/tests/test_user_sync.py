from __future__ import annotations

from deepfake_backend.user_sync import _result_from_check_first


def test_result_from_check_first_prefers_terminal_final_status() -> None:
    row = {
        "final_status": "Real",
        "coverage_status": "partial",
    }
    assert _result_from_check_first(row) == "Real"


def test_result_from_check_first_partial_when_no_terminal_status() -> None:
    row = {
        "final_status": None,
        "coverage_status": "partial",
    }
    assert _result_from_check_first(row) == "Partial Clean"
