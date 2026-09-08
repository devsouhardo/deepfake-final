from deepfake_backend.contracts import JobStatusResponse
from deepfake_backend.job_helpers import job_status_from_redis_hash


def test_job_status_response_accepts_agent_response() -> None:
    response = JobStatusResponse(
        job_id="job-1",
        status="completed",
        agent_response={"status": "ok", "confidence": 99},
    )

    assert response.agent_response == {"status": "ok", "confidence": 99}


def test_job_status_response_total_gemini_call_count_defaults_to_zero() -> None:
    response = JobStatusResponse(job_id="job-1", status="queued")

    assert response.total_gemini_call_count == 0


def test_job_status_from_redis_hash_parses_total_gemini_call_count() -> None:
    """#111: distinct from agent_response.gemini_call_count (last attempt only) --
    this is the lifetime sum job_runner.py accumulates across every attempt."""
    response = job_status_from_redis_hash(
        {
            "job_id": "job-1",
            "status": "completed",
            "total_gemini_call_count": "3",
            "agent_response": '{"gemini_call_count": 1}',
        }
    )

    assert response.total_gemini_call_count == 3
    assert response.agent_response["gemini_call_count"] == 1


def test_job_status_from_redis_hash_missing_total_gemini_call_count_defaults_to_zero() -> None:
    """A job hash written before #111 shipped has no total_gemini_call_count field
    at all -- must default to 0, not raise."""
    response = job_status_from_redis_hash({"job_id": "job-1", "status": "completed"})

    assert response.total_gemini_call_count == 0
