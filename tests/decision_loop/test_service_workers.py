"""Decision reaches VIKI's worker chats (the `workers` port, `WorkerStops`), over `test_service`'s
rig: Stop all ends every worker after the engine has counted the Stop all, and even when an
earlier stop failed; the user's Stop of one worker answers the missions block, or `unknown_item`
when no such worker runs; the missions block and the page list the running workers, and a read
that fails lists none without breaking either; the launcher's `started` keeps a share for the
workers beside the missions' chats and the decision sessions; and the worker Stop route has the
same admission as the module's other POST routes."""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import uuid
from collections.abc import AsyncIterator, Sequence
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.test_api import (
    FORBIDDEN,
    FOREIGN,
    UNAUTHORIZED,
    answered,
    call,
    opened,
    refusal,
    refused_with,
)
from tests.decision_loop.test_service import HANG_GUARD_S, Rig, seat_host
from viki_agent.decision_loop import service, wire
from viki_agent.decision_loop.contracts import (
    DecisionLoopError,
    DecisionSettings,
    SeatTeam,
    WorkerChat,
)
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.decision_loop.service import DecisionLoopService

FIRST = WorkerChat(
    session_id="00000000-0000-4000-8000-00000000a001",
    worktree="trip-budget",
    project="Trip planner",
    started_at="2026-10-21T13:00:00.000Z",
)
SECOND = WorkerChat(
    session_id="00000000-0000-4000-8000-00000000a002",
    worktree="seed-shelf",
    project=None,  # a worktree outside any project
    started_at="2026-10-21T13:30:00.000Z",
)
MISSING = "00000000-0000-4000-8000-00000000a0ff"
SECRET = "secret detail the log must not hold"


class FakeWorkers:
    """A `WorkerStops` over a list of running workers. `stop_all` notes the engine's Stop-all
    count as it is called; a set `failure` makes both reads raise it."""

    def __init__(
        self,
        engine: DecisionLoopEngine,
        *running: WorkerChat,
        started: Sequence[str] = (),
    ) -> None:
        self.engine = engine
        self.live = list(running)
        self.started = list(started)
        self.failure: Exception | None = None
        self.calls: list[tuple[str, object]] = []

    def running(self) -> list[WorkerChat]:
        if self.failure is not None:
            raise self.failure
        return list(self.live)

    def started_since(self, since: datetime) -> list[str]:
        self.calls.append(("started_since", since))
        if self.failure is not None:
            raise self.failure
        return list(self.started)

    async def stop_owner(self, session_id: str) -> bool:
        self.calls.append(("stop_owner", session_id))
        kept = [worker for worker in self.live if worker.session_id != session_id]
        stopped = len(kept) != len(self.live)
        self.live = kept
        return stopped

    async def stop_all(self) -> int:
        self.calls.append(("stop_all", self.engine.stop_alls()))
        stopped = len(self.live)
        self.live.clear()
        return stopped


@contextlib.asynccontextmanager
async def working(
    tmp_path: Path, *running: WorkerChat, **kwargs: Any
) -> AsyncIterator[tuple[Rig, FakeWorkers]]:
    """A rig whose service has a `workers` port running `running`."""
    rig = Rig(tmp_path, **kwargs)
    workers = FakeWorkers(rig.engine, *running)
    rig.service._workers = workers
    try:
        yield rig, workers
    finally:
        await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


def listed(*workers: WorkerChat) -> list[dict[str, object]]:
    return [
        {
            "session_id": worker.session_id,
            "worktree": worker.worktree,
            "project": worker.project or "",
            "started_at": worker.started_at,
        }
        for worker in workers
    ]


def test_the_service_takes_an_optional_workers_port() -> None:
    parameter = inspect.signature(DecisionLoopService).parameters["workers"]
    assert parameter.kind is inspect.Parameter.KEYWORD_ONLY and parameter.default is None


# ---- Stop all ------------------------------------------------------------------------------------


async def test_stop_all_ends_the_workers_after_the_engine_counted_it(tmp_path: Path) -> None:
    """B4: a worker's send admitted before Stop all rechecks the count before it sends, so the
    count must move before any worker is ended."""
    async with working(tmp_path, FIRST, SECOND) as (rig, workers):
        assert rig.engine.stop_alls() == 0
        block = await rig.service.stop_missions()
        assert workers.calls == [("stop_all", 1)]
        assert block["workers"] == [] and rig.engine.wakes == ["mission"]


async def test_a_failing_mission_stop_still_ends_the_workers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with working(tmp_path, FIRST) as (rig, workers):
        failure = DecisionLoopError("unavailable")

        async def broken() -> int:
            raise failure

        monkeypatch.setattr(rig.missions, "stop_all", broken)
        with pytest.raises(DecisionLoopError) as failed:
            await rig.service.stop_missions()
        assert failed.value is failure and workers.calls == [("stop_all", 1)]


async def test_stop_all_without_a_workers_port_stops_what_it_always_did(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    try:
        assert rig.service._workers is None
        block = await rig.service.stop_missions()
        assert block["workers"] == [] and rig.engine.wakes == ["mission"]
    finally:
        await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


# ---- the user's Stop of one worker -------------------------------------------------------------


async def test_stopping_one_worker_answers_the_missions_block_without_it(tmp_path: Path) -> None:
    async with working(tmp_path, FIRST, SECOND) as (rig, workers):
        block = await rig.service.stop_worker(FIRST.session_id)
        assert workers.calls == [("stop_owner", FIRST.session_id)]
        assert block["workers"] == listed(SECOND)
        assert set(block) == set(await rig.service.missions())
        assert rig.engine.wakes == ["mission"]


async def test_stopping_a_worker_that_is_not_running_is_unknown(tmp_path: Path) -> None:
    async with working(tmp_path, FIRST) as (rig, workers):
        with pytest.raises(DecisionLoopError) as refused:
            await rig.service.stop_worker(MISSING)
        assert refused.value.code == "unknown_item"
        assert workers.calls == [("stop_owner", MISSING)] and rig.engine.wakes == []


async def test_stopping_a_worker_without_the_port_is_unavailable(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    try:
        with pytest.raises(DecisionLoopError) as refused:
            await rig.service.stop_worker(FIRST.session_id)
        assert refused.value.code == "unavailable" and rig.engine.wakes == []
    finally:
        await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


# ---- the views list the running workers ----------------------------------------------------------


async def test_the_missions_block_and_the_page_list_the_running_workers(tmp_path: Path) -> None:
    async with working(tmp_path, FIRST, SECOND) as (rig, _workers):
        assert (await rig.service.missions())["workers"] == listed(FIRST, SECOND)
        assert (await rig.service.page())["missions"]["workers"] == listed(FIRST, SECOND)


async def test_a_failing_worker_read_lists_none_and_logs_one_line(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    async with working(tmp_path, FIRST) as (rig, workers):
        workers.failure = RuntimeError(SECRET)
        with caplog.at_level("WARNING", logger=service.__name__):
            block = await rig.service.missions()
            page = await rig.service.page()
        assert block["workers"] == [] and page["missions"]["workers"] == []
        assert block["running"] == [] and page["enabled"] is True  # the rest still answers
        lines = [r.getMessage() for r in caplog.records if r.name == service.__name__]
        assert len(lines) == 2 and all(SECRET not in line for line in lines)


async def test_without_a_workers_port_the_views_list_no_workers(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    try:
        assert (await rig.service.missions())["workers"] == []
        assert (await rig.service.page())["missions"]["workers"] == []
    finally:
        await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


def test_the_view_caps_the_workers_and_fits_their_names_to_the_client() -> None:
    long = WorkerChat(str(uuid.uuid4()), "w" * 500, "p\x07" + "q" * 500, FIRST.started_at)
    block = wire.missions_view(
        [], DecisionSettings(), prepare_today=0, run_today=0, workers=[long] * 30
    )
    assert len(block["workers"]) == wire.MAX_WORKERS
    shown = block["workers"][0]
    assert len(shown["worktree"]) == wire.MAX_TEXT and shown["worktree"].endswith("…")
    assert "\x07" not in shown["project"] and len(shown["project"]) == wire.MAX_TEXT


# ---- the launcher's `started` --------------------------------------------------------------------


def ids(count: int) -> list[str]:
    return [str(uuid.uuid4()) for _ in range(count)]


@pytest.mark.parametrize(
    ("missions", "sessions", "workers", "kept"),
    [
        (60, 60, 60, (17, 17, 16)),  # a busy month of all three: a third each
        (60, 0, 60, (25, 0, 25)),  # an unused share goes to the others
        (0, 0, 60, (0, 0, 50)),
        (1, 60, 60, (1, 25, 24)),
        (60, 60, 0, (25, 25, 0)),  # without workers, the share the two always had
        (3, 2, 1, (3, 2, 1)),
    ],
)
async def test_the_launcher_keeps_a_share_of_started_for_the_workers(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    missions: int,
    sessions: int,
    workers: int,
    kept: tuple[int, int, int],
) -> None:
    chats, runs, started = ids(missions), ids(sessions), ids(workers)
    # Each source answers at most `MAX_STARTED`, newest first.
    monkeypatch.setattr(service.MissionService, "started_since", lambda _self, _since: chats[:50])
    host = seat_host(team=SeatTeam(0, 0, tuple(runs[:50])))
    async with working(tmp_path, seats=host) as (rig, port):
        port.started = started[:50]
        answer = (await rig.service.launcher())["started"]
        since = rig.clock.wall().astimezone() - timedelta(days=service.STARTED_DAYS)
        assert port.calls == [("started_since", since)]
    assert len(answer) <= wire.MAX_STARTED
    assert answer == [*chats[: kept[0]], *runs[: kept[1]], *started[: kept[2]]]


async def test_a_failing_started_read_leaves_the_workers_off_the_launcher(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    chats = ids(3)
    monkeypatch.setattr(service.MissionService, "started_since", lambda _self, _since: chats)
    async with working(tmp_path) as (rig, port):
        port.started = ids(2)
        port.failure = RuntimeError(SECRET)
        with caplog.at_level("WARNING", logger=service.__name__):
            assert (await rig.service.launcher())["started"] == chats
        lines = [r.getMessage() for r in caplog.records if r.name == service.__name__]
        assert len(lines) == 1 and SECRET not in lines[0]


# ---- the route ---------------------------------------------------------------------------------


async def test_the_worker_stop_route_has_the_post_routes_admission(tmp_path: Path) -> None:
    async with working(tmp_path, FIRST, SECOND) as (rig, workers), opened(rig.service) as client:
        path = f"workers/{FIRST.session_id}/stop"
        anonymous = await call(client, "POST", path, headers={"Authorization": None})
        refused_with(anonymous, 401, UNAUTHORIZED)
        refused_with(await call(client, "POST", path, headers={"Origin": FOREIGN}), 403, FORBIDDEN)
        refused_with(await call(client, "POST", path, headers={"Origin": None}), 403, FORBIDDEN)
        upper = f"workers/{FIRST.session_id.upper()}/stop"
        refused_with(await call(client, "POST", upper), 404, refusal("unknown_item"))
        refused_with(await call(client, "POST", f"{path}?x=1"), 400, refusal("invalid_request"))
        refused_with(await call(client, "POST", path, {}), 415, refusal("invalid_representation"))
        assert (await call(client, "GET", path)).status_code == 405  # a POST route only
        assert workers.calls == []  # nothing refused reached the port

        block = answered(await call(client, "POST", path))
        assert block["workers"] == listed(SECOND)
        assert workers.calls == [("stop_owner", FIRST.session_id)]
        missing = await call(client, "POST", f"workers/{MISSING}/stop")
        refused_with(missing, 404, refusal("unknown_item"))
