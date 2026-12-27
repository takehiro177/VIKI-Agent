"""The Bot learning routes: window token and Origin first, exact bodies, refusals as codes."""

from __future__ import annotations

import asyncio
import uuid
from typing import Any, cast

import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.testclient import TestClient

from viki_agent.api_json import json_response
from viki_agent.messaging import dream_reply
from viki_agent.messaging.bot_learning import LearningError
from viki_agent.messaging.bot_learning_api import BASE, bot_learning_routes
from viki_agent.messaging.bot_proposals import Stored, summary

BOT = str(uuid.uuid4())
PROPOSAL = str(uuid.uuid4())


class _Learning:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.refuses = ""
        self.rows: list[dict[str, Any]] = [{"bot_id": BOT}]

    def open_proposals(self) -> dict[str, Any]:
        return {"workspace_id": "active", "proposals": self.rows}

    def overview(self, bot_id: str) -> dict[str, Any]:
        if bot_id != BOT:
            raise LearningError("not_found")
        return {"bot_id": bot_id, "proposals": []}

    async def apply(self, proposal_id: str) -> str:
        self.calls.append(("apply", proposal_id))
        return "applied"

    async def reject(self, proposal_id: str) -> None:
        self.calls.append(("reject", proposal_id))
        if self.refuses:
            raise LearningError(self.refuses)

    async def undo(self, proposal_id: str) -> None:
        raise LearningError("not_undoable")

    def untaint(self, session_id: str) -> bool:
        self.calls.append(("untaint", session_id))
        return True

    def import_legacy(self, bot_id: str) -> Any:
        raise LearningError("nothing_to_import")


WORKING = "99999999-9999-4999-8999-999999999999"


class _Runner:
    running = None

    async def start(self, bot_id: str, mode: str) -> Any:
        raise LearningError("run_running")


def _client(learning: _Learning) -> TestClient:
    def authorized(request: Request) -> bool:
        return request.headers.get("authorization") == "Bearer window"

    app = Starlette(
        routes=bot_learning_routes(
            cast(Any, learning),
            cast(Any, _Runner()),
            busy=lambda session_id: session_id == WORKING,
            authorized=authorized,
            origins=frozenset({"http://127.0.0.1:8765"}),
            workers=set[asyncio.Task[Any]](),
        )
    )
    return TestClient(app)


AUTH = {"authorization": "Bearer window"}


def test_open_is_not_read_as_a_bot_id() -> None:
    client = _client(_Learning())
    path = f"{BASE}/open"
    assert client.get(path).status_code == 401
    assert client.get(path, headers={**AUTH, "origin": "https://example.com"}).status_code == 403
    assert client.get(path + "?workspace_id=other", headers=AUTH).status_code == 400
    response = client.get(path, headers=AUTH)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == {"workspace_id": "active", "proposals": [{"bot_id": BOT}]}


@pytest.mark.parametrize("claim_chars", [150, 300, 500, 700, dream_reply.MAX_CLAIM])
def test_open_returns_the_longest_prefix_that_fits_the_encoded_body(claim_chars: int) -> None:
    learning = _Learning()
    char = "\u5ead"
    quote = char * min(claim_chars // 2, dream_reply.MAX_QUOTE)
    stored = Stored(
        proposal_id=PROPOSAL,
        run_id=BOT,
        workspace_id=BOT,
        bot_id=BOT,
        op="record_supersede",
        target_id=BOT,
        target_sha256="0" * 64,
        state="open",
        result_id=None,
        created_at="2026-12-19T00:00:00.000Z",
        decided_at=None,
        body={
            "claim": char * claim_chars,
            "target_claim": char * claim_chars,
            "why": char * dream_reply.MAX_WHY,
            "evidence": [{"session_id": BOT, "quote": quote}] * dream_reply.MAX_EVIDENCE,
        },
    )
    row = {**summary(stored), "bot_id": BOT}
    for item in row["evidence"]:
        item["card"] = None
    rows = [{**row, "proposal_id": f"00000000-0000-4000-8000-{n:012d}"} for n in range(200)]
    learning.rows = rows
    response = _client(learning).get(f"{BASE}/open", headers=AUTH)
    limit = 1536 * 1024
    assert response.status_code == 200
    assert len(response.content) <= limit
    count = len(response.json()["proposals"])
    assert count > 0
    assert response.json() == {"workspace_id": "active", "proposals": rows[:count]}
    if count < len(rows):
        more = json_response({"workspace_id": "active", "proposals": rows[: count + 1]})
        assert len(more.body) > limit


def test_requests_without_the_window_token_or_from_another_origin_are_refused() -> None:
    learning = _Learning()
    client = _client(learning)
    assert client.get(f"{BASE}/{BOT}").status_code == 401
    other = {**AUTH, "origin": "https://example.com"}
    response = client.post(f"{BASE}/proposals/{PROPOSAL}", json={"action": "apply"}, headers=other)
    assert response.status_code == 403
    assert learning.calls == []


def test_a_vault_with_too_many_memory_files_says_what_to_do() -> None:
    learning = _Learning()
    learning.refuses = "listing_incomplete"
    answer = _client(learning).post(
        f"{BASE}/proposals/{PROPOSAL}", json={"action": "reject"}, headers=AUTH
    )
    assert (answer.status_code, answer.json()["error"]["code"]) == (409, "listing_incomplete")
    assert "Move old memories out of the memory folder" in answer.json()["error"]["message"]


def test_bodies_are_exact_and_refusals_carry_codes() -> None:
    learning = _Learning()
    client = _client(learning)
    assert client.get(f"{BASE}/{BOT}", headers=AUTH).json() == {
        "bot_id": BOT,
        "proposals": [],
        "running": None,
    }
    assert client.get(f"{BASE}/{uuid.uuid4()}", headers=AUTH).status_code == 404
    assert client.get(f"{BASE}/not-a-uuid", headers=AUTH).status_code == 404
    bad = client.post(
        f"{BASE}/proposals/{PROPOSAL}", json={"action": "apply", "extra": 1}, headers=AUTH
    )
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "invalid_input"
    ok = client.post(f"{BASE}/proposals/{PROPOSAL}", json={"action": "apply"}, headers=AUTH)
    assert ok.json() == {"proposal_id": PROPOSAL, "state": "applied"}
    assert ok.headers["cache-control"] == "no-store"
    undo = client.post(f"{BASE}/proposals/{PROPOSAL}", json={"action": "undo"}, headers=AUTH)
    assert undo.status_code == 409 and undo.json()["error"]["code"] == "not_undoable"
    busy = client.post(f"{BASE}/{BOT}/runs", json={"mode": "dream"}, headers=AUTH)
    assert busy.status_code == 409 and busy.json()["error"]["code"] == "run_running"
    assert client.post(f"{BASE}/{BOT}/runs", json={"mode": "all"}, headers=AUTH).status_code == 400
    session = str(uuid.uuid4())
    cleared = client.post(f"{BASE}/sessions/{session}/untaint", json={}, headers=AUTH)
    assert cleared.json() == {"session_id": session, "cleared": True}
    working = client.post(f"{BASE}/sessions/{WORKING}/untaint", json={}, headers=AUTH)
    assert working.status_code == 409 and working.json()["error"]["code"] == "busy"
    assert learning.calls == [("apply", PROPOSAL), ("untaint", session)]
    assert client.get(f"{BASE}/{BOT}?x=1", headers=AUTH).status_code == 400
