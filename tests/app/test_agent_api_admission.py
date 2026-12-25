"""A chat test waits for the owner's last Stop or Pause, including during a slow store read."""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from starlette.applications import Starlette

from tests.app.test_agent_api import BASE, SESSION, VERSION, StubScheduler, ident
from tests.automation.test_tasks import HANG_GUARD_S, Stack, _enabled, _ended, _made
from viki_agent.app.agent_api import agent_routes
from viki_agent.app.agent_changes import AgentChanges
from viki_agent.app.agent_grants import AgentGrants
from viki_agent.automation.routines import RoutineError
from viki_agent.automation.scheduler import Scheduler
from viki_agent.automation.tasks import Attempt


@pytest.mark.parametrize("decision", ["continue", "stop", "pause", "read_failed"])
async def test_chat_run_waits_for_the_post_claim_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, decision: str
) -> None:
    stack = Stack(tmp_path)
    async with stack.app.router.lifespan_context(stack.app), stack.client:
        lock = asyncio.Lock()
        runner, routine_id = _made(stack, admission_lock=lock)
        if decision == "pause":
            _enabled(runner, routine_id)
        grants = AgentGrants(tmp_path / "viki-agent")
        changes = AgentChanges(grants.live)
        grant = grants.issue(SESSION)
        assert grant is not None
        changes.record(grant.id, SESSION, "routines.add", routine_id)
        notice = changes.notice(SESSION, {"routine_id": routine_id})
        routes = agent_routes(
            grants,
            changes,
            settings=stack.rig.settings,
            routines=runner.routines,
            runner=runner,
            scheduler=cast(Scheduler, StubScheduler()),
            bots=None,
            profiles=runner.profiles,
            workspaces=stack.rig.workspaces,
            admission_lock=lock,
            app_version=VERSION,
            workers=set(),
        )
        transport = httpx.ASGITransport(app=Starlette(routes=routes))
        path = f"/api/agent/{grant.id}/routines/{routine_id}/run"
        headers = {"authorization": f"Bearer {grant.token}"}
        body = {"command_id": ident(), "expected_revision": 1}
        get = runner.routines.get
        run_now = runner.run_now
        gates: list[asyncio.Future[bool]] = []
        entered, release = asyncio.Event(), threading.Event()
        loop = asyncio.get_running_loop()

        async def observe(*args: Any, **kwargs: Any) -> tuple[Attempt, bool]:
            attempt, created = await run_now(*args, **kwargs)
            if created and "start_allowed" in kwargs:
                gates.append(kwargs["start_allowed"])
            return attempt, created

        reads = 0

        def slow_read(key: str) -> dict[str, Any]:
            nonlocal reads
            reads += 1
            if reads == 2:
                loop.call_soon_threadsafe(entered.set)
                assert release.wait(HANG_GUARD_S)
                if decision == "read_failed":
                    raise RoutineError("unavailable")
            return get(key)

        monkeypatch.setattr(runner, "run_now", observe)
        monkeypatch.setattr(runner.routines, "get", slow_read)
        async with httpx.AsyncClient(transport=transport, base_url=BASE) as client:
            pending = asyncio.create_task(client.post(path, json=body, headers=headers))
            try:
                await asyncio.wait_for(entered.wait(), HANG_GUARD_S)
                if decision == "stop":
                    assert changes._on_notice(notice, "stop") is None
                elif decision == "pause":
                    runner.routines.pause(routine_id, ident(), get(routine_id)["state_revision"])
                assert len(runner._runs) == 1
                assert len(gates) == 1 and not gates[0].done()
                assert stack.texts == []
            finally:
                release.set()
                response = await asyncio.wait_for(pending, HANG_GUARD_S)
            attempt = runner.store.lookup_manual(routine_id, str(body["command_id"]), 1)
            assert attempt is not None
            row = await _ended(runner, attempt)
            assert gates[0].result() is (decision == "continue")
            if decision == "continue":
                assert response.status_code == 202
                replay = await client.post(path, json=body, headers=headers)
                assert replay.status_code == 200 and replay.json() == response.json()
                assert len(stack.texts) == 1 and row["outcome"] == "succeeded"
            else:
                if decision == "read_failed":
                    assert response.status_code >= 400
                else:
                    assert response.status_code == 409
                    assert response.json()["error"]["code"] == "routine_paused"
                assert not stack.texts
                assert (row["outcome"], row["reason"]) == ("cancelled", "stopped")
