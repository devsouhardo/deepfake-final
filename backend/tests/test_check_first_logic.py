from __future__ import annotations

from deepfake_backend.check_first_logic import (
    apply_batch_result,
    compute_coverage,
    merge_ranges,
)


def test_merge_ranges_overlapping() -> None:
    existing = [{"start_seconds": 0.0, "end_seconds": 10.0}]
    merged = merge_ranges(existing, {"start_seconds": 8.0, "end_seconds": 20.0})
    assert len(merged) == 1
    assert merged[0]["start_seconds"] == 0.0
    assert merged[0]["end_seconds"] == 20.0


def test_compute_coverage_full_within_tolerance() -> None:
    ranges = [{"start_seconds": 0.0, "end_seconds": 99.5}]
    assert compute_coverage(ranges, 100.0) == "full"


def test_compute_coverage_partial() -> None:
    ranges = [{"start_seconds": 0.0, "end_seconds": 40.0}]
    assert compute_coverage(ranges, 100.0) == "partial"


def test_apply_batch_deepfake() -> None:
    row = {
        "checked_ranges": [],
        "video_length_seconds": 120.0,
        "final_status": None,
        "coverage_status": "none",
        "analysis_status": "pending",
    }
    manifest = {
        "metadata": {"batch_index": 2, "video_total_seconds": 120},
        "frames": [
            {"sequence_id": 41, "timestamp_seconds": 80.0},
            {"sequence_id": 42, "timestamp_seconds": 82.0},
        ],
    }
    agent = {
        "batch_verdict": "deepfake",
        "confidence": 91,
        "suspicious_frame_numbers": [41],
    }
    out = apply_batch_result(row, manifest=manifest, agent_response=agent)
    assert out["final_status"] == "Deepfake"
    assert out["analysis_status"] == "completed"
    assert out["deepfake_found_at_second"] == 80.0


def test_apply_batch_authentic_partial_keeps_final_status_null() -> None:
    row = {
        "checked_ranges": [],
        "video_length_seconds": 100.0,
        "final_status": None,
        "coverage_status": "none",
        "analysis_status": "pending",
    }
    manifest = {
        "metadata": {"batch_index": 0, "video_total_seconds": 100},
        "frames": [
            {"sequence_id": 1, "timestamp_seconds": 0.0},
            {"sequence_id": 2, "timestamp_seconds": 5.0},
        ],
    }
    agent = {"batch_verdict": "authentic", "confidence": 70, "suspicious_frame_numbers": []}
    out = apply_batch_result(row, manifest=manifest, agent_response=agent)
    assert out["coverage_status"] == "partial"
    assert out["final_status"] is None
    assert out["analysis_status"] == "processing"


def test_apply_batch_authentic_after_deepfake_preserves_verdict() -> None:
    row = {
        "checked_ranges": [{"start_seconds": 0.0, "end_seconds": 10.0}],
        "video_length_seconds": 100.0,
        "final_status": "Deepfake",
        "coverage_status": "partial",
        "analysis_status": "completed",
        "deepfake_found_at_second": 42.0,
    }
    manifest = {
        "metadata": {"batch_index": 3, "video_total_seconds": 100},
        "frames": [
            {"sequence_id": 20, "timestamp_seconds": 20.0},
            {"sequence_id": 21, "timestamp_seconds": 25.0},
        ],
    }
    agent = {"batch_verdict": "authentic", "confidence": 70, "suspicious_frame_numbers": []}
    out = apply_batch_result(row, manifest=manifest, agent_response=agent)
    assert out["final_status"] == "Deepfake"
    assert out["analysis_status"] == "completed"
    assert out["deepfake_found_at_second"] == 42.0


def test_apply_batch_authentic_full_after_deepfake_preserves_verdict() -> None:
    row = {
        "checked_ranges": [{"start_seconds": 0.0, "end_seconds": 90.0}],
        "video_length_seconds": 100.0,
        "final_status": "Deepfake",
        "coverage_status": "partial",
        "analysis_status": "completed",
        "deepfake_found_at_second": 42.0,
    }
    manifest = {
        "metadata": {"batch_index": 4, "video_total_seconds": 100, "is_final_batch": True},
        "frames": [
            {"sequence_id": 30, "timestamp_seconds": 90.0},
            {"sequence_id": 31, "timestamp_seconds": 99.0},
        ],
    }
    agent = {"batch_verdict": "authentic", "confidence": 85, "suspicious_frame_numbers": []}
    out = apply_batch_result(row, manifest=manifest, agent_response=agent)
    assert out["final_status"] == "Deepfake"
    assert out["analysis_status"] == "completed"
    assert out["deepfake_found_at_second"] == 42.0


def test_apply_batch_authentic_full_clears_stale_deepfake_fields() -> None:
    row = {
        "checked_ranges": [{"start_seconds": 0.0, "end_seconds": 90.0}],
        "video_length_seconds": 100.0,
        "final_status": None,
        "coverage_status": "partial",
        "analysis_status": "processing",
        "deepfake_found_at_second": 42.0,
        "deepfake_evidence_range": {"batch_index": 1, "start_seconds": 40.0, "end_seconds": 45.0},
    }
    manifest = {
        "metadata": {"batch_index": 2, "video_total_seconds": 100},
        "frames": [
            {"sequence_id": 10, "timestamp_seconds": 90.0},
            {"sequence_id": 11, "timestamp_seconds": 99.0},
        ],
    }
    agent = {"batch_verdict": "authentic", "confidence": 85, "suspicious_frame_numbers": []}
    out = apply_batch_result(row, manifest=manifest, agent_response=agent)
    assert out["final_status"] == "Real"
    assert out["deepfake_found_at_second"] is None
    assert out["deepfake_evidence_range"] is None


def test_apply_batch_authentic_full_sets_real() -> None:
    row = {
        "checked_ranges": [{"start_seconds": 0.0, "end_seconds": 90.0}],
        "video_length_seconds": 100.0,
        "final_status": None,
        "coverage_status": "partial",
        "analysis_status": "processing",
    }
    manifest = {
        "metadata": {"batch_index": 1, "video_total_seconds": 100},
        "frames": [
            {"sequence_id": 10, "timestamp_seconds": 90.0},
            {"sequence_id": 11, "timestamp_seconds": 99.0},
        ],
    }
    agent = {"batch_verdict": "authentic", "confidence": 85, "suspicious_frame_numbers": []}
    out = apply_batch_result(row, manifest=manifest, agent_response=agent)
    assert out["coverage_status"] == "full"
    assert out["final_status"] == "Real"
    assert out["analysis_status"] == "completed"
