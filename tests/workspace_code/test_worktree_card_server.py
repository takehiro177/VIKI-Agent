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

The check's commit is recorded once, before the claim's answer. A successful turn without a
verdict cannot move the branch, including through the window's older automatic draft endpoint.

Why a Bot can't start, through the same app: `create_app` binds the profile's launch check to the
card line and the Bots list, so a Bot pinning a model the observed menu lacks is refused
`model_unlisted` by Start with no run, the dry run answers the same code, and its Bots-list row
carries `launch` with the model and the closest listed one; a launchable Bot reads `launch: null`
and starts. The give-back of the owner's Start whose chat never opened deletes its run.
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

from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch_api import AUTH, WRITE
from tests.test_server import BEARER
from tests.workspace_code.test_bot_code_server import Stack
from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_roots_server import (
    Folders,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    needs_git,
    running,
)
from tests.workspace_code.test_worktree_ready_server import App, _build
from viki_agent import server
from viki_agent.automation.card_runner import FIRST_CARD
from viki_agent.code.card_line import CardLine
from viki_agent.code.card_publish import CardPublish
from viki_agent.code.pr_actions import Created, PullActions
from viki_agent.code.projects import slug_candidates
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.profiles.profile_capabilities import (
    ADAPTER_VERSION,
    FIXTURE_VERSION,
    baseline,
    evidence_version,
)
from viki_agent.profiles.provider_catalogs import ProviderCatalogService
from viki_agent.profiles.service import ProfileService
from viki_agent.session import now_iso
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError

HANG_GUARD_S = 30.0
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


AUTO_REF = "kanban/Fix login.md"
SECOND_REF = "kanban/Fix logout.md"
READING = {"status": "allowed", "windows": {"five_hour": {"utilization": 0.0}}}


def auto_card(title: str) -> bytes:
    return (
        f"---\nstatus: todo\ntags: [owner/engineer, project/demo]\n---\n\n# {title}\n"
        "## Request\nFix the redirect.\n## Done when\n- [ ] The redirect works.\n"
    ).encode()


@dataclass
class Wired:
    """The app's one card line as `create_app` built it: the interrupt it was given and every
    hold bound to it, in order."""

    line: CardLine
    interrupt: Callable[[str], Awaitable[bool]]
    holds: list[Callable[..., bool]]


class FakeActor:
    """A session actor as far as the card line's interrupt reaches it."""

    def __init__(self, *, busy: bool, background: bool = False, fail: bool = False) -> None:
        self.busy = busy
        self.background = background
        self.fail = fail
        self.interrupts = 0

    async def interrupt(self) -> None:
        self.interrupts += 1
        if self.fail:
            raise RuntimeError("synthetic interrupt failure")


class Noted(CardPublish):
    """The app's card publisher, recording each check it was told of ."""

    made: list[Noted]  # set by the fixture: every one `create_app` built

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.gate = kwargs.get("auto_gate")
        self.noted: list[tuple[str, str, str, str]] = []
        Noted.made.append(self)

    def note_check(self, vault_id: str, ref: str, run_id: str, session_id: str) -> None:
        self.noted.append((vault_id, ref, run_id, session_id))
        super().note_check(vault_id, ref, run_id, session_id)


class AutoStack:
    """`Stack`'s whole app with the card line and the card publisher recorded, project `demo` on
    its trusted folder and two todo code cards of it in the vault."""

    def __init__(self, stack: Stack, wired: list[Wired], publishers: list[Noted]) -> None:
        self.stack = stack
        self.wired = wired
        self.publishers = publishers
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

    def origin(self) -> Path:
        """A bare `origin` holding the folder's `main`, which the push also tracks."""
        bare = self.stack.repo.parent / "bare.git"
        bare.mkdir()
        _git(bare, "init", "-q", "--bare", "-b", "main")
        _git(self.stack.repo, "remote", "add", "origin", str(bare))
        _git(self.stack.repo, "push", "-q", "origin", "main")
        return bare

    def turn(self, session_id: str) -> None:
        """One whole turn of `session_id`'s chat through the manager's one observer."""
        observe = self.stack.manager._observer  # pyright: ignore[reportPrivateUsage]
        assert observe is not None
        for seq, kind in enumerate(("turn.started", "turn.done"), 1):
            # Only a turn that finished successfully counts as the check having run.
            data = {"status": "success"} if kind == "turn.done" else {}
            envelope = {"v": 2, "type": kind, "session_id": session_id, "seq": seq,
                        "generation": "", "data": data}  # fmt: skip
            observe(SimpleNamespace(session_id=session_id, closed=False), envelope)  # type: ignore[arg-type]

    def state(self, session_id: str) -> str:
        with self.stack.store._connection() as connection:  # pyright: ignore[reportPrivateUsage]
            [state] = connection.execute(
                "SELECT state FROM card_runs WHERE session_id=?", (session_id,)
            ).fetchone()
        return state

    async def ended(self, session_id: str) -> None:
        """Wait for the card-run watch to write the end of `session_id`'s run. A busy store is
        not ended yet."""
        async with asyncio.timeout(HANG_GUARD_S):
            while True:
                try:
                    if self.state(session_id) == "ended":
                        return
                except StateError as error:
                    if error.code != "busy":
                        raise
                await asyncio.sleep(0.01)

    async def reviewed(self, bot: dict[str, Any]) -> dict[str, str]:
        """The owner's Start of the card, a commit in its copy, the task's turn and end, and
        the card moved to review: the copy's worktree id, branch and head."""
        session_id = str(uuid.uuid4())
        response = await self.start(bot, session_id, auto=False)
        assert response.status_code == 201, response.text
        copy = response.json()
        row = await asyncio.to_thread(self.stack.store.get_worktree, copy["worktree_id"])
        assert row is not None
        path = Path(row["path"])
        (path / "fix.txt").write_text("fixed\n", encoding="utf-8")
        _commit(path, "fix the login")
        self.turn(session_id)
        await self.ended(session_id)
        card = self.stack.vault / AUTO_REF
        card.write_bytes(card.read_bytes().replace(b"status: todo", b"status: review"))
        head = _git(path, "rev-parse", "HEAD").strip()
        return {"worktree_id": copy["worktree_id"], "branch": copy["branch"], "head_oid": head}

    async def verifier(self) -> dict[str, Any]:
        profile = str(uuid.uuid4())
        data = document()
        data["identity"]["name"] = "Verifier"
        ProfileService(self.stack.store).create(profile, str(uuid.uuid4()), data)
        self.stack.profiles.append(profile)
        return await self.stack.bot(profile=len(self.stack.profiles) - 1)

    async def claim(self, bot: dict[str, Any], session_id: str, review_key: str) -> Any:
        return await self.stack.client.post(
            f"/api/v2/bots/{bot['bot_id']}/card-run",
            headers=WRITE,
            json={"ref": AUTO_REF, "kind": "check", "session_id": session_id,
                  "thread_id": None, "review_key": review_key},
        )  # fmt: skip

    async def publish(self, copy: dict[str, str], *, auto: bool = True) -> Any:
        body: dict[str, Any] = {
            "ref": AUTO_REF,
            **copy,
            **await self.stack.folder_body(),
            "base": "main",
            "title": "Fix login",
        }
        if auto:
            body["auto"] = True
        return await self.stack.client.post(
            f"/api/v2/kanban/{self.stack.workspace_id}/publish", headers=WRITE, json=body
        )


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

        def bind_hold(
            self,
            held: Callable[..., bool],
            stops: Callable[[], int],
            landing_held: Callable[[], bool] | None = None,
        ) -> None:
            wired[-1].holds.append(held)
            super().bind_hold(held, stops, landing_held)

    publishers: list[Noted] = []
    monkeypatch.setattr(Noted, "made", publishers, raising=False)
    monkeypatch.setattr(server, "CardLine", Recorded)
    monkeypatch.setattr(server, "CardPublish", Noted)
    built = Stack(tmp_path)
    try:
        async with built.app.router.lifespan_context(built.app), built.client:
            yield AutoStack(built, wired, publishers)
    finally:
        for driver in built.drivers:
            driver.close_gate.set()


@needs_git
async def test_the_hold_is_decisions_and_bound_before_any_route_serves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    holds: list[tuple[Callable[..., bool], Callable[[], int]]] = []
    calls: list[tuple[DecisionLoopEngine, bool]] = []
    starts_held = DecisionLoopEngine.starts_held

    def record(engine: DecisionLoopEngine, *account: Any, probe: bool = False) -> bool:
        calls.append((engine, probe))
        return starts_held(engine, *account, probe=probe)

    monkeypatch.setattr(DecisionLoopEngine, "starts_held", record)

    class Recorded(CardLine):
        def bind_hold(
            self,
            held: Callable[..., bool],
            stops: Callable[[], int],
            landing_held: Callable[[], bool] | None = None,
        ) -> None:
            holds.append((held, stops))
            super().bind_hold(held, stops, landing_held)

    monkeypatch.setattr(server, "CardLine", Recorded)
    Stack(tmp_path)  # `create_app` returned; nothing serves yet
    assert len(holds) == 1
    [(held, stops)] = holds
    assert getattr(stops, "__func__", None) is DecisionLoopEngine.stop_alls
    engine: DecisionLoopEngine = stops.__self__  # type: ignore[attr-defined]
    calls.clear()
    assert held(None, None) is True  # an ordinary start has no reading
    with FIRST_CARD.set(frozenset()):
        assert held(None, None) is False  # only the runner can try a first card
        before = stops()
        engine.note_stop_all()
        assert stops() == before + 1
        assert held(None, None) is True  # Stop all also blocks the probe
    assert calls == [(engine, False), (engine, True), (engine, True)]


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
@pytest.mark.parametrize("kind", ["task", "check"])
async def test_a_stop_all_before_the_cards_first_turn_interrupts_that_turn(
    auto_stack: AutoStack, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """Stop all lands after the 201 (the Start's, or the card's check claim's) while that thread
    has no process yet, so nothing is interrupted then; the session's first `turn.started`,
    reaching the manager's observer, is."""
    auto_stack.switch_on()
    auto_stack.reading()
    bot = await auto_stack.stack.bot()
    session_id = str(uuid.uuid4())
    assert (await auto_stack.start(bot, session_id)).status_code == 201
    if kind == "check":
        auto_stack.turn(session_id)
        await auto_stack.ended(session_id)
        session_id = str(uuid.uuid4())
        verifier = await auto_stack.verifier()
        claimed = await auto_stack.claim(verifier, session_id, "a" * 64)
        assert claimed.status_code == 201, claimed.text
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
    assert actor.interrupts == 0
    present[0] = True
    observe = manager._observer  # pyright: ignore[reportPrivateUsage]
    assert observe is not None
    envelope = {"v": 2, "type": "turn.started", "session_id": session_id, "seq": 1,
                "generation": "", "data": {"turn_id": str(uuid.uuid4())}}  # fmt: skip
    observe(SimpleNamespace(session_id=session_id, closed=False), envelope)  # type: ignore[arg-type]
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
    stopped = [await wired.interrupt(sid) for sid in ("missing", "idle", "busy", "failing")]
    assert stopped == [False, False, True, False]
    assert (busy.interrupts, idle.interrupts, failing.interrupts) == (1, 0, 1)
    warnings = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert any("RuntimeError" in message for message in warnings)


@needs_git
@pytest.mark.parametrize("close_fails", [False, True])
async def test_the_interrupt_closes_a_chat_whose_background_work_goes_on(
    auto_stack: AutoStack, monkeypatch: pytest.MonkeyPatch, close_fails: bool
) -> None:
    """An agent or a background command outlives an interrupt and can wake the chat again, so
    only the close stops it, whether or not a turn runs too."""
    [wired] = auto_stack.wired
    manager = auto_stack.stack.manager
    resting = FakeActor(busy=False, background=True)
    turning = FakeActor(busy=True, background=True)
    actors = {"resting": resting, "turning": turning}
    closed: list[str] = []

    async def close(session_id: str) -> None:
        closed.append(session_id)
        if close_fails:
            raise RuntimeError("synthetic close failure")

    with monkeypatch.context() as patch:
        patch.setattr(manager, "get", actors.get)
        patch.setattr(manager, "close", close)
        stopped = [await wired.interrupt(session_id) for session_id in actors]
    assert stopped == [not close_fails] * 2
    assert closed == ["resting", "turning"]
    assert (resting.interrupts, turning.interrupts) == (0, 1)


@needs_git
async def test_the_owners_start_is_unchanged_and_unmarked(auto_stack: AutoStack) -> None:
    bot = await auto_stack.stack.bot()  # no switch, no plan reading
    response = await auto_stack.start(bot, str(uuid.uuid4()), auto=False)
    assert response.status_code == 201, response.text
    [run] = await auto_stack.runs(bot)
    assert (run["ref"], run["state"], "auto" in run) == (AUTO_REF, "live", False)


def pin_unlisted(stack: Stack, bot: dict[str, Any]) -> None:
    """Claude Code's menu, as an ordinary chat's start records it under the stack's version,
    lists `opus` and `sonnet`; the Bot's profile then pins `opus[1m]`, which it lacks."""
    ProviderCatalogService(stack.store).observe(
        "claude",
        ADAPTER_VERSION,
        evidence_version(FIXTURE_VERSION),
        baseline(FIXTURE_VERSION, models_observed=True),
        [{"value": value, "label": value, "description": ""} for value in ("opus", "sonnet")],
    )
    raw = document()
    raw["runtime"]["model"] = "opus[1m]"
    ProfileService(stack.store).revise(bot["profile_id"], str(uuid.uuid4()), 1, raw)


@needs_git
async def test_a_bot_pinning_an_unlisted_model_is_refused_flagged_and_dry_run_alike(
    auto_stack: AutoStack,
) -> None:
    stack = auto_stack.stack
    pinned, ready = await stack.bot(0), await stack.bot(1)
    pin_unlisted(stack, pinned)
    cards = [{"ref": AUTO_REF, "bot_id": bot["bot_id"], "auto": False} for bot in (pinned, ready)]
    checked = await stack.client.post(
        f"/api/v2/kanban/{stack.workspace_id}/check", headers=WRITE, json={"cards": cards}
    )
    assert checked.status_code == 200, checked.text
    assert checked.json() == {"codes": ["model_unlisted", None]}
    listed = await stack.client.get("/api/v2/bots", headers=AUTH)
    assert listed.status_code == 200, listed.text
    launch = {row["bot_id"]: row["launch"] for row in listed.json()["bots"]}
    assert launch == {
        pinned["bot_id"]: {
            "code": "model_unlisted",
            "field": "runtime.model",
            "reason": "model_unobserved",
            "model": "opus[1m]",
            "closest": "opus",
        },
        ready["bot_id"]: None,
    }
    refused(await auto_stack.start(pinned, str(uuid.uuid4()), auto=False), "model_unlisted")
    auto_stack.reading()  # a check claim waits out Decision's hold, held until a plan reading
    claim = await auto_stack.claim(pinned, str(uuid.uuid4()), "a" * 64)
    assert (claim.status_code, claim.json()["error"]["code"]) == (409, "model_unlisted")
    assert await auto_stack.runs(pinned) == []
    started = await auto_stack.start(ready, str(uuid.uuid4()), auto=False)
    assert started.status_code == 201, started.text


@needs_git
async def test_unclaim_gives_back_the_owners_start_of_a_chat_that_never_opened(
    auto_stack: AutoStack,
) -> None:
    stack = auto_stack.stack
    bot = await stack.bot()
    session_id = str(uuid.uuid4())
    started = await auto_stack.start(bot, session_id, auto=False)
    assert started.status_code == 201, started.text
    assert [run["state"] for run in await auto_stack.runs(bot)] == ["live"]
    unclaimed = await stack.client.post(
        f"/api/v2/kanban/{stack.workspace_id}/unclaim",
        headers=WRITE,
        json={"ref": AUTO_REF, "session_id": session_id},
    )
    assert unclaimed.status_code == 200, unclaimed.text
    assert unclaimed.json() == {"unclaimed": True}
    assert await auto_stack.runs(bot) == []


class FakePulls:
    """`PullActions`' reads and writes of the pull request, so no `gh` runs: no pull request is
    on the branch, open or not, and the draft is number 12."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.refused: list[tuple[str, str, str]] = []
        self.created: list[tuple[str, str, str]] = []
        pulls = self

        async def refuse_open_pull(
            _self: PullActions, workspace_id: str, worktree_id: str, head_oid: str
        ) -> None:
            pulls.refused.append((workspace_id, worktree_id, head_oid))

        async def create_card(
            _self: PullActions, worktree_id: str, _revision: int, _physical: str, head_oid: str,
            title: str, base: str, *, before_create: Callable[[], None] | None = None,
        ) -> Created:  # fmt: skip
            if before_create is not None:
                await asyncio.to_thread(before_create)
            pulls.created.append((worktree_id, head_oid, f"{title} -> {base}"))
            return Created(12, "https://github.com/octo/repo/pull/12")

        monkeypatch.setattr(PullActions, "refuse_open_pull", refuse_open_pull)
        monkeypatch.setattr(PullActions, "refuse_any_pull", refuse_open_pull)
        monkeypatch.setattr(PullActions, "create_card", create_card)


@needs_git
async def test_the_window_cannot_auto_publish_even_if_the_project_is_enabled(
    auto_stack: AutoStack,
) -> None:
    """The server now owns automatic landing, regardless of the legacy draft gate."""
    [publisher], [wired] = auto_stack.publishers, auto_stack.wired
    assert publisher.gate == wired.line.require_auto
    auto_stack.origin()
    bot = await auto_stack.stack.bot()
    copy = await auto_stack.reviewed(bot)
    refused(await auto_stack.publish(copy), "auto_off")
    auto_stack.switch_on()
    refused(await auto_stack.publish(copy), "auto_off")


@needs_git
async def test_a_check_claim_notes_the_head_but_a_turn_alone_cannot_publish(
    auto_stack: AutoStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    pulls = FakePulls(monkeypatch)
    bare = auto_stack.origin()
    auto_stack.switch_on()
    auto_stack.reading()
    bot = await auto_stack.stack.bot()
    copy = await auto_stack.reviewed(bot)
    [publisher] = auto_stack.publishers
    check, review_key = str(uuid.uuid4()), "c" * 64
    verifier = await auto_stack.verifier()
    claimed = await auto_stack.claim(verifier, check, review_key)
    assert claimed.status_code == 201, claimed.text
    run_id = claimed.json()["run_id"]
    # Noted before the claim's answer: the head the Verifier's thread starts from.
    assert publisher.noted == [(auto_stack.stack.workspace_id, AUTO_REF, run_id, check)]
    card = auto_stack.stack.vault / AUTO_REF
    card.write_bytes(card.read_bytes() + b"\n## Check\nVerdict: PASS\n")
    auto_stack.turn(check)
    await auto_stack.ended(check)
    with auto_stack.stack.store._connection() as db:
        row = db.execute(
            "SELECT check_worktree_id,head_oid,verdict FROM card_runs WHERE run_id=?", (run_id,)
        ).fetchone()
    assert tuple(row) == (copy["worktree_id"], copy["head_oid"], "NOT PROVEN")
    assert all("auto_published" not in run for run in await auto_stack.runs(bot))
    refused(await auto_stack.publish(copy), "auto_off")
    refused(await auto_stack.publish(copy, auto=False), "not_proven")
    assert pulls.created == []
    remote = _git(bare, "for-each-ref", "--format=%(objectname)", f"refs/heads/{copy['branch']}")
    assert not remote.strip()


@needs_git
async def test_a_check_that_ran_no_turn_does_not_publish_by_itself(
    auto_stack: AutoStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    pulls = FakePulls(monkeypatch)
    auto_stack.origin()
    auto_stack.switch_on()
    auto_stack.reading()
    bot = await auto_stack.stack.bot()
    copy = await auto_stack.reviewed(bot)
    check = str(uuid.uuid4())
    verifier = await auto_stack.verifier()
    assert (await auto_stack.claim(verifier, check, "d" * 64)).status_code == 201
    auto_stack.stack.sql(
        "UPDATE card_runs SET state='ended',ended_at=? WHERE session_id=?", now_iso(), check
    )
    refused(await auto_stack.publish(copy), "auto_off")
    assert pulls.refused == pulls.created == []


@needs_git
async def test_a_replayed_check_claim_notes_nothing(auto_stack: AutoStack) -> None:
    auto_stack.origin()
    auto_stack.reading()  # a check claim waits out Decision's hold, held until a plan reading
    bot = await auto_stack.stack.bot()
    await auto_stack.reviewed(bot)
    [publisher] = auto_stack.publishers
    check, review_key = str(uuid.uuid4()), "e" * 64
    verifier = await auto_stack.verifier()
    first = await auto_stack.claim(verifier, check, review_key)
    again = await auto_stack.claim(verifier, check, review_key)
    assert (first.status_code, again.status_code) == (201, 200), again.text
    assert again.json() == {"run_id": first.json()["run_id"], "replayed": True}
    assert [noted[3] for noted in publisher.noted] == [check]
