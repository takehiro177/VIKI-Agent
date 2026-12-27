"""The background count once the session forgets a process: the dropped driver's events no longer
count, so the session sends the 0 itself; no native provider, transcript or vault access."""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_session import Drivers, gated, setup, watch
from tests.test_driver_background import agent
from viki_agent.events import BackgroundChanged, BackgroundShell, Error

from replay import SID, init_frame, out, user_in

SHELL = {
    "block_id": "toolu_01",
    "description": "npm run dev",
    "started_at": "2026-12-07T09:14:03.120Z",
}


def counts(envelopes: Iterable[dict[str, Any]]) -> list[int]:
    return [e["data"]["agents"] for e in envelopes if e["type"] == "background.changed"]


@pytest.mark.parametrize("drop", ["respawn", "crash", "close"])
async def test_a_dropped_drivers_held_count_reads_0(tmp_path: Path, drop: str) -> None:
    drivers = Drivers()
    actor = gated(tmp_path, drivers).open(SID)
    try:
        await actor.start()
        seen = watch(actor)
        driver, _, _, emit = drivers.made[0]
        emit(BackgroundChanged(agents=1))  # a count this driver never clears
        assert actor.background
        if drop == "respawn":
            assert await actor.set_effort("high")
            await actor.send("synthetic")  # the effort change replaces the process first
            assert len(drivers.made) == 2 and "session.started" in seen.types
        elif drop == "crash":
            driver.alive = False
            emit(Error(code="crashed", message="synthetic", recoverable=True))
            assert seen.types[-2:] == ["background.changed", "error"]
        else:
            await actor.close()
            assert seen.types[-2:] == ["background.changed", "session.closed"]
        assert counts(seen) == [1, 0] and not actor.background
        assert actor.recovery(None, 0)[0]["data"]["state"]["background"] == 0
    finally:
        await actor.close()


async def test_a_crash_sends_one_0_before_its_error(tmp_path: Path) -> None:
    script = [
        user_in(),
        out(init_frame()),
        out(agent("a1", "blk1", is_backgrounded=True)),
        out({"type": "fake.exit", "code": 1}),
    ]
    manager, _ = setup(tmp_path, script)
    actor = manager.create(SID)
    seen = watch(actor)
    try:
        await actor.send("synthetic")
        await seen.until("error")
        # The driver sends its own 0 before its error, so the session's drop adds none.
        kinds = ("background.changed", "turn.done", "error")
        ends = [e["type"] for e in seen if e["type"] in kinds]
        assert ends == ["background.changed", "background.changed", "turn.done", "error"]
        assert counts(seen) == [1, 0]
    finally:
        await actor.close()


@pytest.mark.parametrize("drop", ["respawn", "crash", "close"])
async def test_a_drop_with_shells_only_sends_the_clearing_frame(tmp_path: Path, drop: str) -> None:
    drivers = Drivers()
    actor = gated(tmp_path, drivers).open(SID)
    try:
        await actor.start()
        seen = watch(actor)
        driver, _, _, emit = drivers.made[0]
        emit(
            BackgroundChanged(agents=0, shells=(BackgroundShell(**SHELL),))
        )  # shells only: the count stays 0
        assert actor.recovery(None, 0)[0]["data"]["state"]["shells"] == [SHELL]
        if drop == "respawn":
            assert await actor.set_effort("high")
            await actor.send("synthetic")
        elif drop == "crash":
            driver.alive = False
            emit(Error(code="crashed", message="synthetic", recoverable=True))
        else:
            await actor.close()
        frames = [e for e in seen if e["type"] == "background.changed"]
        assert [(f["data"]["agents"], f["data"].get("shells", [])) for f in frames] == [
            (0, [SHELL]),
            (0, []),
        ]
        assert "shells" not in actor.recovery(None, 0)[0]["data"]["state"]
    finally:
        await actor.close()
