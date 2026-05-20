"""Pure helpers for check_first range merging and status computation."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

COVERAGE_FULL_TOLERANCE_SECONDS = 1.0
RANGE_MERGE_GAP_SECONDS = 0.5


def merge_ranges(
    existing: list[dict[str, float]],
    new_range: dict[str, float],
) -> list[dict[str, float]]:
    """Merge overlapping/adjacent clean intervals."""
    ranges = [dict(r) for r in existing]
    start = float(new_range["start_seconds"])
    end = float(new_range["end_seconds"])
    if end < start:
        start, end = end, start
    ranges.append({"start_seconds": start, "end_seconds": end})
    ranges.sort(key=lambda r: r["start_seconds"])

    merged: list[dict[str, float]] = []
    for r in ranges:
        if not merged:
            merged.append(r)
            continue
        prev = merged[-1]
        if r["start_seconds"] <= prev["end_seconds"] + RANGE_MERGE_GAP_SECONDS:
            prev["end_seconds"] = max(prev["end_seconds"], r["end_seconds"])
        else:
            merged.append(r)
    return merged


def total_covered_seconds(ranges: list[dict[str, float]]) -> float:
    return sum(max(0.0, r["end_seconds"] - r["start_seconds"]) for r in ranges)


def compute_coverage(
    checked_ranges: list[dict[str, float]],
    video_length_seconds: float,
) -> str:
    """Return none, partial, or full."""
    if not checked_ranges or video_length_seconds <= 0:
        return "none"
    covered = total_covered_seconds(checked_ranges)
    if covered >= max(0.0, video_length_seconds - COVERAGE_FULL_TOLERANCE_SECONDS):
        return "full"
    return "partial"


def batch_time_range_from_manifest(manifest: dict[str, Any]) -> dict[str, float]:
    frames = manifest.get("frames") or []
    if not frames:
        meta = manifest.get("metadata") or {}
        return {"start_seconds": 0.0, "end_seconds": float(meta.get("video_total_seconds") or 0)}
    timestamps = [float(f.get("timestamp_seconds", 0)) for f in frames]
    return {"start_seconds": min(timestamps), "end_seconds": max(timestamps)}


def deepfake_timestamp_from_manifest(
    manifest: dict[str, Any],
    agent_response: dict[str, Any],
) -> float | None:
    suspicious = agent_response.get("suspicious_frame_numbers") or []
    seq_to_ts: dict[int, float] = {}
    for f in manifest.get("frames") or []:
        seq = f.get("sequence_id")
        if isinstance(seq, int):
            seq_to_ts[seq] = float(f.get("timestamp_seconds", 0))

    if suspicious:
        ts_values = [seq_to_ts[s] for s in suspicious if isinstance(s, int) and s in seq_to_ts]
        if ts_values:
            return min(ts_values)

    batch_range = batch_time_range_from_manifest(manifest)
    return batch_range["start_seconds"]


def apply_batch_result(
    row: dict[str, Any],
    *,
    manifest: dict[str, Any],
    agent_response: dict[str, Any] | None,
    failed: bool = False,
    error_message: str | None = None,
) -> dict[str, Any]:
    """Apply batch outcome to a check_first row dict (mutates copy)."""
    out = deepcopy(row)
    meta = manifest.get("metadata") or {}
    video_length = float(
        out.get("video_length_seconds") or meta.get("video_total_seconds") or 0
    )
    if video_length > 0:
        out["video_length_seconds"] = video_length

    if meta.get("url"):
        out["url"] = meta["url"]

    if failed:
        out["analysis_status"] = "failed"
        if error_message:
            out["error_message"] = error_message[:4000]
        return out

    if not agent_response:
        return out

    out["analysis_status"] = "processing"
    batch_index = int(meta.get("batch_index", 0))
    batch_range = batch_time_range_from_manifest(manifest)
    conf = agent_response.get("confidence")
    if conf is not None:
        out["confidence_score"] = float(conf)

    if agent_response.get("batch_verdict") == "deepfake":
        out["final_status"] = "Deepfake"
        out["analysis_status"] = "completed"
        out["coverage_status"] = compute_coverage(
            out.get("checked_ranges") or [],
            video_length,
        )
        ts = deepfake_timestamp_from_manifest(manifest, agent_response)
        if ts is not None:
            out["deepfake_found_at_second"] = ts
        out["deepfake_evidence_range"] = {
            "batch_index": batch_index,
            "start_seconds": batch_range["start_seconds"],
            "end_seconds": batch_range["end_seconds"],
        }
        return out

    if agent_response.get("batch_verdict") == "authentic":
        existing = out.get("checked_ranges") or []
        out["checked_ranges"] = merge_ranges(existing, batch_range)
        coverage = compute_coverage(out["checked_ranges"], video_length)
        out["coverage_status"] = coverage
        if coverage == "full" and out.get("final_status") != "Deepfake":
            out["final_status"] = "Real"
            out["analysis_status"] = "completed"
        else:
            out["final_status"] = None
            out["coverage_status"] = "partial" if coverage != "none" else "none"
            if out["analysis_status"] != "completed":
                out["analysis_status"] = "processing"

    return out


def video_uuid_from_job(*, video_id: str, uid: str | None) -> str:
    if uid and uid.strip():
        return uid.strip()
    return f"youtube:{video_id}"
