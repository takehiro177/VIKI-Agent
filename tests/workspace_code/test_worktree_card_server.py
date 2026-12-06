"""A worktree linked to a Kanban card, through `server.create_app`: a chat's `worktree new --card`
in the active vault makes a tree whose row carries the card both on the agent surface and on the
window's worktree list, one `worktree_cards` row exists, and the card file is not touched. A refused
card makes no folder and no row.

Real pieces: a real repository registered and trusted, the vault registered as the active
workspace with a card note in its `kanban/` folder, and the app's own store.

A card's automatic first start (E1b) through the same app: `create_app` binds the card line's
hold to Decision's `starts_held` before any route serves, so with no plan reading an automatic
Start is `auto_held`, and with a reading it starts a never-started todo card of a switched-on
trusted project, which the Bots list marks `auto`; Stop all reaches the card line and interrupts
that card's running turn through the session manager; the owner's Start is unchanged.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from starlette.testclient import TestClient

from tests.profiles.test_profile_launch_api import AUTH, WRITE
from tests.test_server import BEARER
from tests.workspace_code.test_bot_code_server import Stack
from tests.workspace_code.test_roots_server import (
    Folders,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    needs_git,
    running,
)
from tests.workspace_code.test_worktree_ready_server import App, _build
from viki_agent import server
from viki_agent.code.card_line import CardLine
from viki_agent.code.projects import slug_candidates
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.session import now_iso
from viki_agent.state import AppState, Prefs

HANG_GUARD_S = 15.0
REF = "kanban/Fix login loop.md"
CARD = b"---\nstatus: todo\ntags: [owner/research]\n---\n\n# Fix login loop\n"


def _card_file(folders: Folders) -> Path:
    path = folders.vault / REF
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(CARD)
    return path


def _vault_active(folders: Folders) -> str:
    """Select the registered vault as the next launch's active workspace; its id."""
    spaces = folders.spaces(AppState(folders.tmp_path / "data" / "state.json", Prefs()))
    [vault] = spaces.list()
    spaces.select(str(uuid.uuid4()), vault.workspace_id)
    return vault.workspace_id


def _get(client: TestClient, url: str, headers: dict[str, str]) -> Any:
    """A read, asked again while the app answers 503 (starting, or busy with its own writes)."""
    deadline = time.monotonic() + HANG_GUARD_S
    while True:
        response = client.get(url, headers=headers)
        if response.status_code != 503:
            assert response.status_code == 200, response.text
            return response.json()
        assert time.monotonic() < deadline, f"{url} stayed busy"
        time.sleep(0.05)  # the app answers 503 while it starts


def _chat_new(client: TestClient, app: App, folders: Folders, card: str | None) -> Any:
    grants = app.manager._agent_grants  # pyright: ignore[reportPrivateUsage]
    grant = grants.issue(str(uuid.uuid4()))  # pyright: ignore[reportOptionalMemberAccess]
    assert grant is not None
    workspace = app.built.spaces.get(folders.code_id, kind="code")
    body = {
        "project": slug_candidates(workspace.name)[0],
        "name": "card-work",
        "from": None,
        "branch": None,
        "purpose": None,
        "card": card,
    }
    headers = {"authorization": f"Bearer {grant.token}"}
    response = client.post(f"/api/agent/{grant.id}/worktrees", headers=headers, json=body)
    return response, grant.id, headers


def _snapshot(folders: Folders) -> set[Path]:
    """Every path beside the vault (the code folder's `.git` aside), for a no-folder check."""
    return {
        path
        for path in folders.vault.parent.rglob("*")
        if ".git" not in path.relative_to(folders.vault.parent).parts
    }


@needs_git
def test_a_chat_s_card_reaches_the_agent_row_and_the_window_list(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    card = _card_file(folders)
    before = (card.read_bytes(), card.stat().st_mtime_ns)
    vault_id = _vault_active(folders)
    app = _build(folders)
    with running(app.built) as client:
        response, grant_id, headers = _chat_new(client, app, folders, REF)
        assert response.status_code == 201, response.text
        worktree_id = response.json()["worktree"]["worktree_id"]
        agent_rows = _get(client, f"/api/agent/{grant_id}/worktrees", headers)["worktrees"]
        window_rows = _get(client, "/api/v2/worktrees", BEARER)["worktrees"]
        store = app.manager.app_state.store
        links = store.worktree_cards([worktree_id])
        with store._connection() as connection:  # pyright: ignore[reportPrivateUsage]
            [count] = connection.execute("SELECT count(*) FROM worktree_cards").fetchone()
    assert count == 1
    expected = {"vault_id": vault_id, "ref": REF}
    assert [row["card"] for row in agent_rows] == [expected]
    assert [(row["worktree_id"], row["card"]) for row in window_rows] == [(worktree_id, expected)]
    assert [link["card_ref"] for link in links.values()] == [REF]
    assert (card.read_bytes(), card.stat().st_mtime_ns) == before


@needs_git
def test_a_window_row_of_a_tree_without_a_card_says_none(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _vault_active(folders)
    app = _build(folders)
    with running(app.built) as client:
        response, _grant_id, _headers = _chat_new(client, app, folders, None)
        assert response.status_code == 201, response.text
        rows = _get(client, "/api/v2/worktrees", BEARER)["worktrees"]
    assert [row["card"] for row in rows] == [None]


@needs_git
def test_a_refused_card_makes_no_folder_and_no_row(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _card_file(folders)
    _vault_active(folders)
    app = _build(folders)
    with running(app.built) as client:
        _get(client, "/api/v2/worktrees", BEARER)
        before = _snapshot(folders)
        response, _grant_id, _headers = _chat_new(client, app, folders, "kanban/Missing.md")
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "card_not_found"
        assert _get(client, "/api/v2/worktrees", BEARER)["worktrees"] == []
    assert _snapshot(folders) == before


# --- a card's automatic first start (E1b) --------------------------------------------------------

AUTO_REF = "kanban/Fix login.md"
SECOND_REF = "kanban/Fix logout.md"
READING = {"status": "allowed", "windows": {"five_hour": {"utilization": 0.0}}}


def auto_card(title: str) -> bytes:
    return f"---\nstatus: todo\ntags: [owner/engineer, project/demo]\n---\n\n# {title}\n".encode()


@dataclass
class Wired:
    """The app's one card line as `create_app` built it: the interrupt it was given and every
    hold bound to it, in order."""

    line: CardLine
    interrupt: Callable[[str], Awaitable[None]]
    holds: list[Callable[[], bool]]


class FakeActor:
    """A session actor as far as the card line's interrupt reaches it."""

    def __init__(self, *, busy: bool, fail: bool = False) -> None:
        self.busy = busy
        self.fail = fail
        self.interrupts = 0

    async def interrupt(self) -> None:
        self.interrupts += 1
        if self.fail:
            raise RuntimeError("synthetic interrupt failure")


class AutoStack:
    """`Stack`'s whole app with the card line recorded, project `demo` on its trusted folder and
    two todo code cards of it in the vault."""

    def __init__(self, stack: Stack, wired: list[Wired]) -> None:
        self.stack = stack
        self.wired = wired
        assert stack.store.ensure_project(stack.folder, ["demo"], now_iso()) == "demo"
        for ref, title in ((AUTO_REF, "Fix login"), (SECOND_REF, "Fix logout")):
            path = stack.vault / ref
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(auto_card(title))

    def switch_on(self) -> None:
        settings = self.stack.settings
        revision = settings.read().document.revision
        settings.patch(
            str(uuid.uuid4()), revision, {"bots.auto_projects": json.dumps([self.stack.folder])}
        )

    def reading(self) -> None:
        observe = self.stack.manager._config.observe_limits  # pyright: ignore[reportPrivateUsage]
        assert observe is not None
        observe(READING)

    async def start(
        self, bot: dict[str, Any], session_id: str, *, ref: str = AUTO_REF, auto: bool = True
    ) -> Any:
        body: dict[str, Any] = {"ref": ref, "bot_id": bot["bot_id"], "session_id": session_id}
        if auto:
            body["auto"] = True
        return await self.stack.client.post(
            f"/api/v2/kanban/{self.stack.workspace_id}/start", headers=WRITE, json=body
        )

    async def runs(self, bot: dict[str, Any]) -> list[dict[str, Any]]:
        response = await self.stack.client.get("/api/v2/bots", headers=AUTH)
        assert response.status_code == 200, response.text
        [row] = [row for row in response.json()["bots"] if row["bot_id"] == bot["bot_id"]]
        return row["card_runs"]


def refused(response: Any, code: str) -> None:
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == code


@pytest.fixture
async def auto_stack(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[AutoStack]:
    wired: list[Wired] = []

    class Recorded(CardLine):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            wired.append(Wired(self, kwargs["interrupt"], []))

        def bind_hold(self, held: Callable[[], bool], stops: Callable[[], int]) -> None:
            wired[-1].holds.append(held)
            super().bind_hold(held, stops)

    monkeypatch.setattr(server, "CardLine", Recorded)
    built = Stack(tmp_path)
    try:
        async with built.app.router.lifespan_context(built.app), built.client:
            yield AutoStack(built, wired)
    finally:
        for driver in built.drivers:
            driver.close_gate.set()


@needs_git
async def test_the_hold_is_decisions_and_bound_before_any_route_serves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    holds: list[tuple[Callable[[], bool], Callable[[], int]]] = []

    class Recorded(CardLine):
        def bind_hold(self, held: Callable[[], bool], stops: Callable[[], int]) -> None:
            holds.append((held, stops))
            super().bind_hold(held, stops)

    monkeypatch.setattr(server, "CardLine", Recorded)
    Stack(tmp_path)  # `create_app` returned; nothing serves yet
    assert len(holds) == 1
    [(held, stops)] = holds
    assert getattr(held, "__func__", None) is DecisionLoopEngine.starts_held
    assert getattr(stops, "__func__", None) is DecisionLoopEngine.stop_alls
    assert held.__self__ is stops.__self__  # type: ignore[attr-defined]
    assert held() is True  # no plan reading yet: held


@needs_git
async def test_an_automatic_start_before_any_plan_reading_is_auto_held(
    auto_stack: AutoStack,
) -> None:
    auto_stack.switch_on()
    bot = await auto_stack.stack.bot()
    refused(await auto_stack.start(bot, str(uuid.uuid4())), "auto_held")
    assert await auto_stack.runs(bot) == []


@needs_git
async def test_a_bound_automatic_start_starts_the_card_and_the_bots_list_marks_it(
    auto_stack: AutoStack,
) -> None:
    auto_stack.switch_on()
    auto_stack.reading()
    bot = await auto_stack.stack.bot()
    response = await auto_stack.start(bot, str(uuid.uuid4()))
    assert response.status_code == 201, response.text
    [run] = await auto_stack.runs(bot)
    assert (run["ref"], run["kind"], run["state"], run.get("auto")) == (
        AUTO_REF,
        "task",
        "live",
        True,
    )


@needs_git
async def test_stop_all_interrupts_the_automatic_cards_session_and_holds_the_next(
    auto_stack: AutoStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    auto_stack.switch_on()
    auto_stack.reading()
    bot = await auto_stack.stack.bot()
    session_id = str(uuid.uuid4())
    assert (await auto_stack.start(bot, session_id)).status_code == 201
    manager = auto_stack.stack.manager
    actor, own = FakeActor(busy=True), manager.get
    monkeypatch.setattr(manager, "get", lambda sid: actor if sid == session_id else own(sid))
    stopped = await auto_stack.stack.client.post("/api/v2/decision/missions/stop", headers=WRITE)
    assert stopped.status_code == 200, stopped.text
    assert actor.interrupts == 1
    other = await auto_stack.start(bot, str(uuid.uuid4()), ref=SECOND_REF)
    refused(other, "auto_held")  # within a cadence of Stop all


@needs_git
async def test_a_stop_all_before_the_cards_first_turn_interrupts_that_turn(
    auto_stack: AutoStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Stop all lands after the 201 while the card's thread has no process yet, so nothing is
    interrupted then; the session's first `turn.started`, reaching the manager's observer, is."""
    auto_stack.switch_on()
    auto_stack.reading()
    bot = await auto_stack.stack.bot()
    session_id = str(uuid.uuid4())
    assert (await auto_stack.start(bot, session_id)).status_code == 201
    manager = auto_stack.stack.manager
    actor, own = FakeActor(busy=True), manager.get
    present = [False]
    monkeypatch.setattr(
        manager,
        "get",
        lambda sid: (actor if present[0] else None) if sid == session_id else own(sid),
    )
    stopped = await auto_stack.stack.client.post("/api/v2/decision/missions/stop", headers=WRITE)
    assert stopped.status_code == 200, stopped.text
    assert actor.interrupts == 0  # no process yet
    present[0] = True
    observe = manager._observer  # pyright: ignore[reportPrivateUsage]
    assert observe is not None
    envelope = {"v": 2, "type": "turn.started", "session_id": session_id, "seq": 1,
                "generation": "", "data": {"turn_id": str(uuid.uuid4())}}  # fmt: skip
    observe(SimpleNamespace(session_id=session_id), envelope)  # type: ignore[arg-type]
    async with asyncio.timeout(HANG_GUARD_S):
        while actor.interrupts == 0:
            await asyncio.sleep(0.01)
    assert actor.interrupts == 1


@needs_git
async def test_the_interrupt_reaches_only_a_busy_live_session_and_never_raises(
    auto_stack: AutoStack, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    [wired] = auto_stack.wired
    busy, idle = FakeActor(busy=True), FakeActor(busy=False)
    failing = FakeActor(busy=True, fail=True)
    actors = {"busy": busy, "idle": idle, "failing": failing}
    monkeypatch.setattr(auto_stack.stack.manager, "get", actors.get)
    for session_id in ("missing", "idle", "busy", "failing"):
        await wired.interrupt(session_id)
    assert (busy.interrupts, idle.interrupts, failing.interrupts) == (1, 0, 1)
    warnings = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert any("RuntimeError" in message for message in warnings)


@needs_git
async def test_the_owners_start_is_unchanged_and_unmarked(auto_stack: AutoStack) -> None:
    bot = await auto_stack.stack.bot()  # no switch, no plan reading
    response = await auto_stack.start(bot, str(uuid.uuid4()), auto=False)
    assert response.status_code == 201, response.text
    [run] = await auto_stack.runs(bot)
    assert (run["ref"], run["state"], "auto" in run) == (AUTO_REF, "live", False)
