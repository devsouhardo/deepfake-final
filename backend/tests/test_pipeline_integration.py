from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings
from deepfake_backend.redis_store import JobStore, run_worker_loop
from fakes import bearer
from test_app import _frames_payload
from test_redis_store import _make_lua_eval_stub


@pytest.fixture
def pipeline_settings() -> Settings:
    return Settings(
        supabase_jwt_secret="test-secret",
        check_first_enabled=True,
        redis_url="redis://fake",
        redis_socket_connect_timeout=1.0,
        redis_socket_timeout=1.0,
        job_result_ttl_seconds=3600,
        supabase_s3_endpoint="http://localhost",
        supabase_s3_region="us-east-1",
        supabase_s3_bucket="frames",
        supabase_s3_access_key_id="",
        supabase_s3_secret_access_key="",
        agent_base_url="http://127.0.0.1:8002",
        worker_concurrency=1,
        worker_poll_interval_ms=20,
        gemini_rpm_limit=100,
        gemini_tpm_limit=1_000_000,
        gemini_rpd_limit=10_000,
        gemini_estimated_tokens_per_job=100,
    )


def _test_lifespan(store: JobStore):
    @asynccontextmanager
    async def _lifespan(app):
        app.state.job_store = store
        app.state.worker_stop = asyncio.Event()
        app.state.worker_tasks = []
        app.state.check_first_store = None
        app.state.user_accounts_store = None
        app.state.user_video_checks_store = None
        app.state.stripe_service = None
        yield
        await store.close()

    return _lifespan


@pytest.mark.asyncio
async def test_frames_upload_worker_syncs_check_first(
    monkeypatch: pytest.MonkeyPatch,
    pipeline_settings: Settings,
) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, pipeline_settings)
    upsert_calls: list[dict] = []

    class TrackingCheckFirstStore:
        async def upsert_from_batch(self, **kwargs: object) -> dict:
            upsert_calls.append(dict(kwargs))
            return {
                "video_uuid": "youtube:video-1",
                "final_status": "Real",
                "coverage_status": "full",
                "analysis_status": "completed",
            }

    monkeypatch.setattr(
        "deepfake_backend.check_first_store.CheckFirstStore.from_settings",
        lambda settings=None: TrackingCheckFirstStore(),
    )
    monkeypatch.setattr("deepfake_backend.main.init_pool", AsyncMock())
    monkeypatch.setattr("deepfake_backend.main.close_pool", AsyncMock())
    monkeypatch.setattr(
        "deepfake_backend.storage.upload_frame_bytes",
        lambda **_kwargs: "users/user/videos/video-1/scans/scan-1/frames/000001.jpg",
    )
    monkeypatch.setattr(
        "deepfake_backend.user_sync.sync_user_tables_after_job",
        AsyncMock(),
    )

    agent_body = {"batch_verdict": "real", "confidence": 88, "status": "ok"}

    async def fake_post(self, path: str, json: dict | None = None) -> MagicMock:
        response = MagicMock()
        response.status_code = 200
        response.text = json_module_dumps(agent_body)
        return response

    def json_module_dumps(obj: object) -> str:
        return json.dumps(obj)

    app = create_app(pipeline_settings)
    app.router.lifespan_context = _test_lifespan(store)
    app.dependency_overrides[get_settings] = lambda: pipeline_settings

    with patch.object(r, "eval", _make_lua_eval_stub(r)), patch.object(
        httpx.AsyncClient,
        "post",
        fake_post,
    ):
        with TestClient(app) as client:
            response = client.post(
                "/v1/videos/video-1/frames",
                headers=bearer("test-secret"),
                json=_frames_payload(batch_index=1),
            )
            assert response.status_code == 200
            job_id = response.json()["job_id"]

            stop = asyncio.Event()
            worker = asyncio.create_task(
                run_worker_loop(
                    store,
                    agent_base_url=pipeline_settings.agent_base_url,
                    stop_event=stop,
                )
            )
            for _ in range(100):
                data = await store.get_job(job_id)
                if data and data.get("status") == "completed":
                    break
                await asyncio.sleep(0.05)
            stop.set()
            worker.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker

    assert upsert_calls, "expected upsert_from_batch after agent success"
    call = upsert_calls[0]
    assert call["video_id"] == "video-1"
    assert call["uid"] == "youtube:video-1"
    assert call["agent_response"] == agent_body
    assert call["manifest"]["metadata"]["batch_index"] == 1


@pytest.mark.asyncio
async def test_job_stream_emits_done_when_completed(pipeline_settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, pipeline_settings)
    job_id = "job-stream-1"
    await r.hset(
        f"df:job:{job_id}",
        mapping={
            "job_id": job_id,
            "status": "completed",
            "user_id": "user-1",
            "video_id": "video-1",
            "scan_id": "scan-1",
            "batch_index": "1",
            "error": "",
            "agent_response": json.dumps({"status": "ok", "confidence": 90}),
        },
    )

    app = create_app(pipeline_settings)
    app.router.lifespan_context = _test_lifespan(store)

    with TestClient(app) as client:
        with client.stream("GET", f"/v1/jobs/{job_id}/stream") as response:
            assert response.status_code == 200
            body = response.read().decode()

    assert "event: done" in body
    assert '"status": "completed"' in body or '"status":"completed"' in body
