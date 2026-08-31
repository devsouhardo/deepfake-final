from __future__ import annotations

import time

import jwt
import pytest

import deepfake_backend.agent_auth as agent_auth
from deepfake_backend.config import Settings


def _fake_token(exp_seconds_from_now: float) -> str:
    return jwt.encode({"exp": time.time() + exp_seconds_from_now}, "secret", algorithm="HS256")


@pytest.fixture(autouse=True)
def _reset_cache() -> None:
    agent_auth._cached_audience = None
    agent_auth._cached_token = None
    agent_auth._cached_exp = 0.0
    yield
    agent_auth._cached_audience = None
    agent_auth._cached_token = None
    agent_auth._cached_exp = 0.0


@pytest.mark.asyncio
async def test_get_agent_id_token_caches_across_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    mint_calls: list[str] = []

    def fake_mint(audience: str) -> str:
        mint_calls.append(audience)
        return _fake_token(3600)

    monkeypatch.setattr(agent_auth, "_mint_id_token", fake_mint)

    token1 = await agent_auth.get_agent_id_token("https://agent.example")
    token2 = await agent_auth.get_agent_id_token("https://agent.example")

    assert token1 == token2
    assert mint_calls == ["https://agent.example"]


@pytest.mark.asyncio
async def test_get_agent_id_token_refreshes_when_near_expiry(monkeypatch: pytest.MonkeyPatch) -> None:
    mint_calls: list[str] = []

    def fake_mint(audience: str) -> str:
        mint_calls.append(audience)
        return _fake_token(10)  # inside the refresh margin

    monkeypatch.setattr(agent_auth, "_mint_id_token", fake_mint)

    await agent_auth.get_agent_id_token("https://agent.example")
    await agent_auth.get_agent_id_token("https://agent.example")

    assert len(mint_calls) == 2


@pytest.mark.asyncio
async def test_get_agent_id_token_remints_for_new_audience(monkeypatch: pytest.MonkeyPatch) -> None:
    mint_calls: list[str] = []

    def fake_mint(audience: str) -> str:
        mint_calls.append(audience)
        return _fake_token(3600)

    monkeypatch.setattr(agent_auth, "_mint_id_token", fake_mint)

    await agent_auth.get_agent_id_token("https://a.example")
    await agent_auth.get_agent_id_token("https://b.example")

    assert mint_calls == ["https://a.example", "https://b.example"]


@pytest.mark.asyncio
async def test_agent_auth_headers_disabled_returns_none() -> None:
    settings = Settings(agent_auth_enabled=False)
    assert await agent_auth.agent_auth_headers(settings) is None


@pytest.mark.asyncio
async def test_agent_auth_headers_enabled_returns_bearer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(agent_auth, "_mint_id_token", lambda audience: _fake_token(3600))
    settings = Settings(agent_auth_enabled=True, agent_base_url="http://agent:8002/")

    headers = await agent_auth.agent_auth_headers(settings)

    assert headers is not None
    assert headers["Authorization"].startswith("Bearer ")
