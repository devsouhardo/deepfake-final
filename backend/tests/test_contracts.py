from deepfake_backend.contracts import JobStatusResponse


def test_job_status_response_accepts_agent_response() -> None:
    response = JobStatusResponse(
        job_id="job-1",
        status="completed",
        agent_response={"status": "ok", "confidence": 99},
    )

    assert response.agent_response == {"status": "ok", "confidence": 99}
