"""A new chat opens, and its first message and picks go through, while another commit holds the
store for longer than the event loop may wait (`storage.patiently`)."""

from __future__ import annotations

import asyncio
import threading
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient, WebSocketTestSession

from tests.conversations.test_codex_sessions import NATIVE_ID, FakeCodex, _client, _mutate, _open
from tests.conversations.test_session import SID, Drivers, gated, watch
from tests.profiles.test_profile_launch_api import Rig, authed, ident
from tests.test_server import BASE, NEW, EchoDriver, recv, running
from tests.test_server import authed as authed_window
from viki_agent.drivers.codex import chats
from viki_agent.events import Status
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore, StateError

HANG_GUARD_S = 30


def busy_on_the_loop[**P, T](call: Callable[P, T]) -> Callable[P, T]:
    """*call* while a commit outlasts the event loop's short wait but not a thread's."""

    def answer(*args: P.args, **kwargs: P.kwargs) -> T:
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return call(*args, **kwargs)
        raise StateError("busy")

    return answer


class Held:
    """*call* behind another commit: busy on the event loop, and in a thread it goes on only once
    the test sets `release`. `waiting` says that a thread is there."""

    def __init__(self, call: Callable[..., Any]) -> None:
        self._call = call
        self.waiting, self.release = threading.Event(), threading.Event()
        self.entered = 0

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            self.entered += 1
            self.waiting.set()
            assert self.release.wait(HANG_GUARD_S)
            return self._call(*args, **kwargs)
        raise StateError("busy")

    async def waits(self) -> None:
        assert await asyncio.to_thread(self.waiting.wait, HANG_GUARD_S)


class Commit:
    """Another commit of the app: from its first read on, the event loop finds the store busy, until
    a thread has waited for it. Threads read as ever."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, store: SessionStore) -> None:
        self.met = self.over = False
        connection = store._connection

        def held(**options: Any) -> Any:
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                self.over = self.over or self.met
            else:
                if not self.over:
                    self.met = True
                    raise StateError("busy")
            return connection(**options)

        monkeypatch.setattr(store, "_connection", held)


async def some_steps() -> None:
    """Let the other tasks of the loop go as far as they can without the store."""
    for _ in range(20):
        await asyncio.sleep(0)


def always_busy(*_args: object, **_kwargs: object) -> Any:
    raise StateError("busy")


def hold(monkeypatch: pytest.MonkeyPatch, owner: object, *names: str) -> None:
    for name in names:
        monkeypatch.setattr(owner, name, busy_on_the_loop(getattr(owner, name)))


def _ask(ws: WebSocketTestSession, session_id: str = NEW, **fields: Any) -> None:
    ws.send_json(
        {
            "type": "session.open",
            "session_id": session_id,
            "request_id": str(uuid.uuid4()),
            **fields,
        }
    )


def _answered(ws: WebSocketTestSession) -> list[dict[str, Any]]:
    """Every frame until the asked chat is in the window, or its opening refused."""
    frames: list[dict[str, Any]] = []
    while not frames or frames[-1]["type"] not in ("session.synced", "session.open.refused"):
        frames.append(recv(ws, HANG_GUARD_S))
    return frames


@pytest.mark.parametrize("preview", [{}, {"expected_model": None}])
def test_a_new_chat_opens_while_the_app_saves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, preview: dict[str, Any]
) -> None:
    made: list[EchoDriver] = []

    def make_driver(launch, prefs, emit):
        made.append(EchoDriver(launch, emit))
        return made[-1]

    with running(tmp_path, make_driver=make_driver) as app, authed_window(app.client) as ws:
        hold(monkeypatch, app.manager.app_state, "remember", "launch_prefs")
        _ask(ws, **preview)
        types = [frame["type"] for frame in _answered(ws)]
        assert types[-1] == "session.synced" and "error" not in types
        assert len(made) == 1 and made[0].alive
        assert app.manager.app_state.ours(NEW)


def test_a_store_that_stays_busy_still_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with running(tmp_path) as app, authed_window(app.client) as ws:
        monkeypatch.setattr(app.manager.app_state, "remember", always_busy)
        ws.send_json({"type": "session.open", "session_id": NEW, "request_id": str(uuid.uuid4())})
        snapshot, synced = recv(ws, HANG_GUARD_S), recv(ws, HANG_GUARD_S)
        assert (snapshot["type"], synced["type"]) == ("session.snapshot", "session.synced")
        assert StateError("busy").message in str(snapshot)
        actor = app.manager.get(NEW)
        assert actor is not None and not actor.live


async def test_a_first_message_and_the_picks_wait_for_the_store(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    with monkeypatch.context() as patch:
        patch.setattr(AppState, "remember", always_busy)
        with pytest.raises(StateError):
            manager.create(SID)
    actor = manager.get(SID)
    assert actor is not None
    hold(monkeypatch, manager.app_state, "remember", "launch_prefs")
    seen = watch(actor)
    await actor.set_mode("plan")
    await actor.set_model("sonnet")
    assert await actor.set_effort("max")
    assert await actor.send("first")
    driver, launch, prefs, _emit = drivers.made[0]
    assert driver.calls == ["open", "opened", "send first"]
    assert prefs == Prefs(mode="plan", effort="max", model="sonnet") and not launch.resume
    assert "error" not in seen.types
    await actor.close()


def test_a_codex_chat_opens_and_takes_picks_while_the_app_saves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)

    def factory(_exe: Path, _cwd: Path, **params: Any) -> FakeCodex:
        return FakeCodex(
            params["model"], params["thread_id"], params["save_thread"], params["emit"]
        )

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    hold(
        monkeypatch,
        rig.state.store,
        "create_provider_session",
        "save_provider_mode",
    )
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        assert opened["type"] == "session.synced"
        changed = _mutate(ws, opened, "session.set_mode", mode="ask")
        assert changed[-1]["data"]["status"] == "applied", changed


async def test_a_busy_store_keeps_no_thread_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What the driver is told: False saved nothing and is asked again; the next try saves."""
    rig = Rig(tmp_path)
    manager = rig.manager()
    sid = ident()
    store = rig.state.store
    binding = store.create_provider_session(
        "codex", sid, str(rig.vault), None, "2000-01-01", mode="full_access"
    )
    saves: list[Callable[[str], bool | None]] = []

    def stored() -> str | None:
        row = store.provider_session(sid, "codex")
        assert row is not None
        return row["thread_id"]

    async def root(_sid: str) -> Path:
        return rig.vault

    def factory(_exe: Path, _cwd: Path, **params: Any) -> FakeCodex:
        saves.append(params["save_thread"])
        return FakeCodex(
            params["model"], params["thread_id"], params["save_thread"], params["emit"]
        )

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    actor = chats.open_codex(manager, binding, root=root, home=rig.data / "codex")
    try:
        assert await actor.start()
        [save] = saves
        with monkeypatch.context() as patch:
            hold(patch, store, "bind_provider_thread")
            assert save(NATIVE_ID) is False
        assert actor.native_id is None and stored() is None
        assert save(NATIVE_ID) is True
        assert actor.native_id == stored() == NATIVE_ID
    finally:
        await actor.close()


@pytest.mark.parametrize("end", ["busy", "model_preview_changed"])
def test_a_second_window_keeps_the_new_chat_the_first_was_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, end: str
) -> None:
    def refuse(*_args: object, **_kwargs: object) -> object:
        raise StateError(end)

    with (
        running(tmp_path) as app,
        authed_window(app.client) as first,
        authed_window(app.client) as second,
    ):
        held = Held(refuse)
        monkeypatch.setattr(app.manager.app_state, "remember", held)
        _ask(first, expected_model=None)
        assert held.waiting.wait(HANG_GUARD_S)
        _ask(second)
        assert _answered(second)[-1]["type"] == "session.synced"
        held.release.set()
        assert _answered(first)[-1]["data"] == {"reason": "model_review_required"}
        assert app.manager.get(NEW) is not None


async def test_a_message_waits_until_its_new_chat_is_saved_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    held = Held(manager.app_state.remember)
    monkeypatch.setattr(manager.app_state, "remember", held)
    creating = asyncio.create_task(manager.create_patiently(SID))
    await held.waits()
    actor = manager.get(SID)
    assert actor is not None
    sending = asyncio.create_task(actor.send("first"))
    await some_steps()
    assert not drivers.made
    held.release.set()
    assert await asyncio.wait_for(creating, HANG_GUARD_S) is actor
    assert await asyncio.wait_for(sending, HANG_GUARD_S)
    assert [made[0].calls[-1] for made in drivers.made] == ["send first"]
    assert held.entered == 1
    await actor.close()


async def test_a_window_that_opens_a_new_chat_again_waits_for_the_first_save(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager = gated(tmp_path, Drivers())
    held = Held(manager.app_state.remember)
    monkeypatch.setattr(manager.app_state, "remember", held)
    creating = asyncio.create_task(manager.create_patiently(SID, expected_model=None))
    await held.waits()
    actor = manager.get(SID)
    assert actor is not None
    again = asyncio.create_task(actor.register_preview(None))
    await some_steps()
    assert not again.done()  # neither refused as busy nor let in unsaved
    held.release.set()
    await asyncio.wait_for(asyncio.gather(creating, again), HANG_GUARD_S)
    assert manager.app_state.ours(SID) and held.entered == 1


@pytest.mark.parametrize("typed", [False, True])
async def test_a_message_goes_out_with_the_effort_picked_before_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, typed: bool
) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    held = Held(manager.app_state.remember)
    monkeypatch.setattr(manager.app_state, "remember", held)
    picking = asyncio.create_task(actor.set_effort("max"))
    await held.waits()

    async def accept() -> str:
        return "hello"

    async def intent() -> None:
        pass

    async def send() -> object:
        if not typed:
            return await actor.send("hello")
        result = await actor.send_command(
            expected_generation=actor.generation, accept=accept, dispatch_intent=intent
        )
        return result.status != "not_dispatched"

    sending = asyncio.create_task(send())
    await some_steps()
    held.release.set()
    assert await asyncio.wait_for(picking, HANG_GUARD_S)
    assert await asyncio.wait_for(sending, HANG_GUARD_S)
    [(driver, _launch, prefs, _emit)] = drivers.made
    assert prefs.effort == "max" and driver.calls[-1] == "send hello"
    await actor.close()


async def test_the_last_of_two_quick_effort_picks_wins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager = gated(tmp_path, Drivers())
    actor = manager.create(SID)
    state = manager.app_state
    remember = state.remember
    held = Held(remember)

    def busy_for_the_first(*args: Any, **changes: Any) -> object:
        return (held if changes.get("effort") == "low" else remember)(*args, **changes)

    monkeypatch.setattr(state, "remember", busy_for_the_first)
    first = asyncio.create_task(actor.set_effort("low"))
    await held.waits()
    second = asyncio.create_task(actor.set_effort("max"))
    await some_steps()
    held.release.set()
    assert await asyncio.wait_for(asyncio.gather(first, second), HANG_GUARD_S) == [True, True]
    assert state.prefs(SID).effort == "max"


async def test_every_other_mode_claude_code_reports_is_saved(tmp_path: Path) -> None:
    drivers = Drivers()
    manager = gated(tmp_path, drivers)
    actor = manager.create(SID)
    assert await actor.start()
    emit = drivers.made[0][3]
    for mode in ("auto", "plan", "auto", "manual", "plan", "auto"):
        emit(Status(mode=mode))
        assert manager.app_state.prefs(SID).mode == mode
    await actor.close()


def test_two_windows_open_one_new_codex_chat_while_the_app_saves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)

    def factory(_exe: Path, _cwd: Path, **params: Any) -> FakeCodex:
        return FakeCodex(
            params["model"], params["thread_id"], params["save_thread"], params["emit"]
        )

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", factory)
    held = Held(rig.state.store.create_provider_session)
    monkeypatch.setattr(rig.state.store, "create_provider_session", held)
    sid = ident()
    with _client(rig) as client, authed(client) as first, authed(client) as second:
        for window in (first, second):
            held.waiting.clear()
            _ask(window, sid, provider="codex")
            assert held.waiting.wait(HANG_GUARD_S)
        held.release.set()
        [one, other] = [_answered(window)[-1] for window in (first, second)]
        assert one["type"] == other["type"] == "session.synced"
        assert one["generation"] == other["generation"]  # both have the same chat


@pytest.mark.parametrize("held", [True, False], ids=["after a reload", "after a restart"])
def test_a_codex_chat_comes_back_while_the_app_saves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, held: bool
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    sid = ident()

    def comes_back(client: TestClient) -> None:
        with authed(client) as ws:
            commit = Commit(monkeypatch, rig.state.store)
            _ask(ws, sid, provider="codex", existing_only=True)
            assert _answered(ws)[-1]["type"] == "session.synced"
            assert commit.met and commit.over

    with _client(rig) as client:
        with authed(client) as ws:
            assert _open(ws, sid, provider="codex", expected_effort="high")
        if held:
            comes_back(client)
    if not held:
        with _client(rig) as client:
            comes_back(client)


def test_a_profile_chat_is_prepared_and_comes_back_while_the_app_saves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    with (
        TestClient(rig.app(rig.manager()), base_url=BASE) as client,
        monkeypatch.context() as patch,
    ):
        commit = Commit(patch, rig.state.store)
        assert rig.preview(client, sid, ident())["session_id"] == sid
        assert commit.met and commit.over
    for existing_only in (False, True):  # each after a restart
        with (
            TestClient(rig.app(rig.manager()), base_url=BASE) as client,
            authed(client) as ws,
            monkeypatch.context() as patch,
        ):
            commit = Commit(patch, rig.state.store)
            _ask(ws, sid, existing_only=existing_only)
            assert _answered(ws)[-1]["type"] == "session.synced"
            assert commit.met and commit.over


def test_a_new_codex_chat_keeps_the_owners_default_mode_while_the_app_saves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    assert rig.settings.chat_mode("codex") == "full_access"
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        Commit(monkeypatch, rig.state.store)
        assert _open(ws, sid, provider="codex")["data"]["mode"] == "full_access"
