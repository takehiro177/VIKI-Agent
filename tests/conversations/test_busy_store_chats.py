"""A new chat opens, and its first message and picks go through, while another commit holds the
store for longer than the event loop may wait (`storage.patiently`)."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import WebSocketTestSession

from tests.conversations.test_codex_sessions import NATIVE_ID, FakeCodex, _client, _mutate, _open
from tests.conversations.test_session import SID, Drivers, gated, watch
from tests.profiles.test_profile_launch_api import Rig, authed, ident
from tests.test_server import NEW, EchoDriver, recv, running
from tests.test_server import authed as authed_window
from viki_agent import session
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError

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


def always_busy(*_args: object, **_kwargs: object) -> Any:
    raise StateError("busy")


def hold(monkeypatch: pytest.MonkeyPatch, owner: object, *names: str) -> None:
    for name in names:
        monkeypatch.setattr(owner, name, busy_on_the_loop(getattr(owner, name)))


def _opened(ws: WebSocketTestSession, **fields: Any) -> list[str]:
    """The types of every frame until the new chat is in the window, or its opening refused."""
    ws.send_json(
        {"type": "session.open", "session_id": NEW, "request_id": str(uuid.uuid4()), **fields}
    )
    types: list[str] = []
    while not types or types[-1] not in ("session.synced", "session.open.refused"):
        types.append(recv(ws, HANG_GUARD_S)["type"])
    return types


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
        types = _opened(ws, **preview)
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

    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(session, "CodexDriver", factory)
    hold(
        monkeypatch,
        rig.state.store,
        "create_codex_session",
        "save_codex_mode",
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
    binding = store.create_codex_session(sid, str(rig.vault), None, "2000-01-01")
    saves: list[Callable[[str], bool | None]] = []

    def stored() -> str | None:
        row = store.codex_session(sid)
        assert row is not None
        return row["thread_id"]

    async def root(_sid: str) -> Path:
        return rig.vault

    def factory(_exe: Path, _cwd: Path, **params: Any) -> FakeCodex:
        saves.append(params["save_thread"])
        return FakeCodex(
            params["model"], params["thread_id"], params["save_thread"], params["emit"]
        )

    monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(session, "CodexDriver", factory)
    actor = manager.open_codex(binding, root=root, home=rig.data / "codex")
    try:
        assert await actor.start()
        [save] = saves
        with monkeypatch.context() as patch:
            hold(patch, store, "bind_codex_thread")
            assert save(NATIVE_ID) is False
        assert actor.codex_history_thread is None and stored() is None
        assert save(NATIVE_ID) is True
        assert actor.codex_history_thread == stored() == NATIVE_ID
    finally:
        await actor.close()
