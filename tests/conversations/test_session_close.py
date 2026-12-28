"""Closing a chat retires its process and lets another window open it afresh."""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_session import (
    HANG_GUARD_S,
    Drivers,
    gated,
    interrupt_in,
    sent_responses,
    setup,
    watch,
)
from tests.test_codex_driver import (
    THREAD,
    TURN,
    _call,
    _notify,
    _reply,
    _setup,
    _spawn,
    _start_result,
)
from viki_agent import session
from viki_agent.conversations import stream_state
from viki_agent.conversations.drafts import draft_scope
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.codex import chats
from viki_agent.events import Error, TurnDone, Usage
from viki_agent.session import CommandDispatchRejected

from replay import (
    SID,
    expect,
    init_frame,
    out,
    permission_request,
    permission_response_in,
    result_frame,
    text_delta,
    user_in,
)


async def test_a_close_whose_process_dies_during_the_stop_leaves_a_usable_chat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    seen = watch(actor)
    assert await actor.send("long task", expected_generation=actor.generation)
    driver, _, _, emit = drivers.made[0]
    driver.busy = True

    async def interrupt() -> None:
        driver.busy = driver.alive = False
        emit(TurnDone(status="cancelled", usage=Usage()))
        emit(Error(code="forced_stop", message="stopped", recoverable=True))

    monkeypatch.setattr(driver, "interrupt", interrupt)
    with pytest.raises(CommandDispatchRejected) as rejected:
        await manager.close(
            SID, expected_generation=actor.generation, current=lambda: manager.get(SID) is actor
        )
    assert rejected.value.code == "stale_generation"
    reopened = manager.get(SID) or manager.open(SID, profile=False)
    assert reopened is not actor
    assert seen.types.count("session.closed") == 1
    assert await reopened.send("are you there?", expected_generation=reopened.generation)
    await manager.close(SID)


async def test_a_driver_close_that_raises_leaves_a_usable_chat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    assert await actor.start()

    async def fail() -> None:
        raise RuntimeError("pipe already gone")

    monkeypatch.setattr(drivers.made[0][0], "close", fail)
    with pytest.raises(RuntimeError, match="pipe already gone"):
        await manager.close(
            SID, expected_generation=actor.generation, current=lambda: manager.get(SID) is actor
        )
    reopened = manager.get(SID) or manager.open(SID, profile=False)
    assert reopened is not actor
    assert await reopened.send("still here?", expected_generation=reopened.generation)
    await manager.close(SID)


@pytest.mark.parametrize("ending", ["no_ack", "exit_on_interrupt"])
async def test_real_driver_process_ends_during_close(tmp_path: Path, ending: str) -> None:
    """The fake CLI ignores the interrupt or exits as soon as it reads the interrupt."""
    script = [user_in(), out(init_frame()), out(text_delta("x")), interrupt_in()]
    if ending == "exit_on_interrupt":
        script.append(out({"type": "fake.stderr", "text": "segfault\n"}))
        script.append(out({"type": "fake.exit", "code": 3}))
    stuck = 0
    for i in range(20):
        manager, _ = setup(tmp_path / f"r{i}", script)
        actor = manager.create(SID)
        seen = watch(actor)
        await actor.send("hello")
        await seen.until("text.delta", timeout=HANG_GUARD_S)
        try:
            await manager.close(SID, expected_generation=actor.generation)
        except CommandDispatchRejected as exc:
            assert exc.code == "stale_generation"
        if manager.get(SID) is actor:
            stuck += 1
    assert stuck == 0


@pytest.mark.parametrize("hang", [False, True], ids=["refused", "timed_out"])
async def test_close_after_a_failed_codex_stop_still_reports_session_closed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, hang: bool
) -> None:
    manager, _ = setup(tmp_path, [])
    binding = manager._state.store.create_provider_session(
        "codex", SID, draft_scope(tmp_path), None, "2000-01-01", mode="full_access"
    )
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    script = [
        *_setup(tmp_path),
        _call(4, "thread/start"),
        _reply(4, _start_result(tmp_path)),
        _call(5, "turn/start"),
        _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
        _reply(5, {"turn": {"id": TURN}}),
        expect({"id": 6, "method": "turn/interrupt"}),
    ]
    if hang:
        # The window deadline falls before the driver's own interrupt deadline.
        monkeypatch.setattr(session, "CLOSE_TIMEOUT_S", 0.3)
    else:
        script.append(out({"id": 6, "error": {"code": -32600, "message": "no active turn"}}))
    spawner = _spawn(monkeypatch, script, tmp_path)

    async def root(_sid: str) -> Path:
        return tmp_path

    actor = chats.open_codex(
        manager, binding, root=root, home=tmp_path / "data" / "codex", mode="full_access"
    )
    events = watch(actor)
    assert await actor.send("long task")
    assert actor.busy
    child = spawner.children[0]
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            await manager.close_all()
            assert not actor.live and not actor.busy
            assert events.types.count("session.closed") == 1
            assert events[-1]["data"]["reason"] == "browser_gone"
            await child.process.wait()
            await asyncio.gather(*manager._abandoned)
            assert manager.get(SID) is None
    finally:
        if actor.live:
            await actor.close()


async def test_gone_window_closes_all_three_processes_at_once(tmp_path: Path) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    for _ in range(3):
        assert await manager.create(str(uuid.uuid4())).start()
    processes = [driver for driver, *_ in drivers.made]
    for driver in processes:
        driver.close_gate.clear()
    async with asyncio.timeout(HANG_GUARD_S):
        closing = asyncio.create_task(manager.close_all())
        try:
            await processes[0].closing.wait()
            assert sum(driver.closing.is_set() for driver in processes) == 3
        finally:
            for driver in processes:
                driver.close_gate.set()
            await closing
    assert manager.live() == []


async def test_window_deadline_keeps_ownership_until_driver_close_finishes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(session, "CLOSE_TIMEOUT_S", 0.1)
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    events = watch(actor)
    assert await actor.start()
    driver = drivers.made[0][0]
    driver.pid = 4321
    driver.close_gate.clear()
    async with asyncio.timeout(HANG_GUARD_S):
        try:
            await manager.close_all()
            # Reserved while the process runs: a window that came back must not resume beside it.
            assert driver.closing.is_set() and manager.open(SID) is actor
            assert manager.own_pids() == {4321}
            assert events.types.count("session.closed") == 1
        finally:
            driver.close_gate.set()
        await asyncio.gather(*manager._abandoned)
    assert driver.calls.count("close") == 1
    assert not driver.alive
    assert manager.own_pids() == set() and manager.get(SID) is None


async def test_window_deadline_during_a_requested_stop_closes_the_process_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(session, "CLOSE_TIMEOUT_S", 0.1)
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    events = watch(actor)
    assert await actor.start()
    driver = drivers.made[0][0]
    driver.busy = True
    interrupting, resume = asyncio.Event(), asyncio.Event()

    async def interrupt() -> None:
        interrupting.set()
        await resume.wait()

    monkeypatch.setattr(driver, "interrupt", interrupt)
    async with asyncio.timeout(HANG_GUARD_S):
        requested = asyncio.create_task(manager.close(SID, expected_generation=actor.generation))
        await interrupting.wait()
        await manager.close_all()
        resume.set()
        with pytest.raises(CommandDispatchRejected, match="stale_generation"):
            await requested
        await asyncio.gather(*manager._abandoned)
    assert manager.get(SID) is None and not driver.alive
    assert driver.calls.count("close") == 1
    assert events.types.count("session.closed") == 1


async def test_no_await_between_root_check_and_going_live(tmp_path: Path) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    loop = asyncio.get_running_loop()
    live_at_removal = loop.create_future()

    async def root(_sid: str) -> Path:
        # The first removal check after SessionRoots.resolve must see this process.
        loop.call_soon(lambda: live_at_removal.set_result(actor.live))
        return tmp_path

    async def account(_sid: str, _launch: Launch, _account: str | None) -> str | None:
        ready = asyncio.Event()
        loop.call_soon(ready.set)
        await ready.wait()
        return None

    manager.bind_accounts((), account)
    actor = manager.create(SID, root_resolver=root)
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            assert await actor.start()
            assert await live_at_removal
        assert drivers.made[0][1].cwd == tmp_path
    finally:
        await manager.close(SID)


async def test_full_card_table_explains_the_automatic_refusal(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(stream_state, "MAX_CARDS", 0)
    manager, spawner = setup(
        tmp_path,
        [
            user_in(),
            out(init_frame()),
            out(permission_request("tool")),
            permission_response_in("tool"),
            out(result_frame()),
        ],
    )
    actor = manager.create(SID)
    seen = watch(actor)
    try:
        assert await actor.send("fetch")
        await seen.until("turn.done", timeout=HANG_GUARD_S)
        assert "permission.requested" not in seen.types
        assert sent_responses(spawner)[0]["response"] == {
            "behavior": "deny",
            "message": (
                "This request was refused without asking the owner: too many approval cards "
                "are already waiting. Try again after the owner answers them."
            ),
        }
    finally:
        await manager.close(SID)


async def test_cancelled_close_retires_the_process_during_interrupt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    events = watch(actor)
    assert await actor.start()
    driver = drivers.made[0][0]
    driver.busy = True
    entered = asyncio.Event()

    async def interrupt() -> None:
        entered.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(driver, "interrupt", interrupt)
    async with asyncio.timeout(HANG_GUARD_S):
        closing = asyncio.create_task(manager.close(SID, expected_generation=actor.generation))
        await entered.wait()
        closing.cancel()
        with pytest.raises(asyncio.CancelledError):
            await closing
    assert not driver.alive
    assert manager.get(SID) is None
    assert events.types.count("session.closed") == 1


@pytest.mark.parametrize("manual", [False, True])
async def test_overlapping_window_deadlines_announce_close_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, manual: bool
) -> None:
    monkeypatch.setattr(session, "CLOSE_TIMEOUT_S", 0.1)
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    events = watch(actor)
    assert await actor.start()
    driver = drivers.made[0][0]
    driver.busy = True
    entered, release = asyncio.Event(), asyncio.Event()

    async def interrupt() -> None:
        entered.set()
        await release.wait()

    monkeypatch.setattr(driver, "interrupt", interrupt)
    driver.close_gate.clear()
    async with asyncio.timeout(HANG_GUARD_S):
        first = asyncio.create_task(manager.close(SID) if manual else manager.close_all())
        await entered.wait()
        second = asyncio.create_task(manager.close_all())
        try:
            if manual:
                asyncio.get_running_loop().call_soon(release.set)
            await driver.closing.wait()
            await second
        finally:
            driver.close_gate.set()
        await first
        await asyncio.gather(*manager._abandoned)
    assert driver.calls.count("close") == 1
    assert events.types.count("session.closed") == 1


async def test_last_window_closes_a_process_that_spawns_after_the_deadline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(session, "CLOSE_TIMEOUT_S", 0.1)
    manager, spawner = setup(tmp_path, [])
    entered, release = asyncio.Event(), asyncio.Event()

    async def spawn(*args: Any, **kwargs: Any) -> Any:
        entered.set()
        await release.wait()
        return await spawner(*args, **kwargs)

    manager._config = replace(manager._config, spawner=spawn)
    actor = manager.create(SID)
    events = watch(actor)
    async with asyncio.timeout(HANG_GUARD_S):
        opening = asyncio.create_task(actor.start())
        await entered.wait()
        try:
            await manager.close_all()
        finally:
            release.set()
        assert not await opening
        await asyncio.gather(*manager._abandoned)
        assert spawner.children[0].process.returncode is not None
    assert not actor.live and manager.get(SID) is None
    assert events.types.count("session.closed") == 1
    assert "session.started" not in events.types
