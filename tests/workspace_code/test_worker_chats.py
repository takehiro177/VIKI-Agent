"""The WorkerChats service (E3): a chat holding the agent CLI key starts, reads, sends to and stops
worker chats in ready worktrees it made, at most 3 live across every chat, one per tree and 12 in
all per chat; the mode comes from Settings › Chat › Worker chats and the asking chat's own mode;
Stop and Stop all reach workers; and the spawn check names every worker row, ended or not, so every
spawn of a worker is guarded. A real store (schema 49); fakes for the manager, roots,
worktrees, vaults and settings."""

from __future__ import annotations

import asyncio
import contextlib
import sqlite3
import threading
from collections.abc import Callable, Iterator
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import pytest

from viki_agent.code import worker_chats as module
from viki_agent.code.review_folders import ReviewFolders
from viki_agent.code.session_roots import NamedFolder, RootError
from viki_agent.code.worker_chats import (
    MAX_LIVE_WORKERS,
    MAX_WORKERS_PER_CHAT,
    WORKER_PREFACE,
    WorkerChatRow,
    WorkerChats,
    WorkerError,
    WorkerStart,
)
from viki_agent.code.worker_read import row_view
from viki_agent.code.worktrees import WorktreeView
from viki_agent.domain import (
    ActiveWorkspace,
    CanonicalRoot,
    EffectiveSettings,
    RootIdentity,
    SettingsDocument,
    Workspace,
)
from viki_agent.drivers.base import StartError
from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.session import WorkerLaunch
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionRootRow, SessionStore, StateError
from viki_agent.turn_input import MAX_TEXT_BYTES
from viki_agent.workspaces import WorkspaceError

STAMP = "2026-12-07T10:00:00.000Z"
HANG_S = 30.0  # bounds every wait on a gate


def uid(n: int) -> str:
    return f"00000000-0000-4000-8000-{n:012d}"


CALLER = uid(1)
OTHER = uid(2)
VAULT = uid(3)
PROJECT = uid(4)


def tree_id(n: int) -> str:
    return uid(100 + n)


class FakeSession:
    """`SessionActor` as the service reaches it: `send` records and answers `send_result` (a
    truthy answer starts a turn), `interrupt` counts and raises `interrupt_error` when set. As the
    real one, it has a process (`live`) only from its first send on; while `gate` is set, that
    send waits on it before the process is there."""

    def __init__(self, session_id: str, send_result: bool | None = True) -> None:
        self.session_id = session_id
        self.send_result = send_result
        self.live = False
        self.busy = False
        self.waiting = False
        self.agents = 0
        self.shells = 0
        self.gate: asyncio.Event | None = None
        self.sent: list[str] = []
        self.interrupts = 0
        self.interrupt_error: Exception | None = None

    @property
    def background(self) -> bool:
        return self.agents > 0 or self.shells > 0

    async def send(self, text: str) -> bool | None:
        self.sent.append(text)
        if self.gate is not None:
            async with asyncio.timeout(HANG_S):
                await self.gate.wait()
        self.live = True
        if self.send_result:
            self.live = self.busy = True
        return self.send_result

    async def interrupt(self) -> None:
        self.interrupts += 1
        if self.interrupt_error is not None:
            raise self.interrupt_error


class FakeHost:
    """`SessionManager`: `calls` holds every create, open and close in order."""

    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.actors: dict[str, FakeSession] = {}
        self.send_result: bool | None = True
        self.create_error: Exception | None = None
        self.gate: asyncio.Event | None = None  # every new actor's first send waits on it
        self.close_hangs = False
        self.before_close: Callable[[FakeSession], None] = lambda _actor: None

    def get(self, session_id: str) -> FakeSession | None:
        return self.actors.get(session_id)

    async def create_patiently(self, session_id: str, *, agent_cli: bool = False) -> FakeSession:
        self.calls.append(("create", session_id, agent_cli))
        if self.create_error is not None:
            raise self.create_error
        actor = self.actors[session_id] = FakeSession(session_id, self.send_result)
        actor.gate = self.gate
        return actor

    def open(
        self, session_id: str, *, profile: bool | None = None, agent_cli: bool = False
    ) -> FakeSession:
        self.calls.append(("open", session_id, profile, agent_cli))
        actor = self.actors[session_id] = FakeSession(session_id, self.send_result)
        return actor

    def choose_account(self, session_id: str, account: str | None) -> None:
        self.calls.append(("account", session_id, account))

    async def close(self, session_id: str, *, idle_only: bool = False) -> None:
        self.calls.append(("close", session_id))
        if self.close_hangs:
            await asyncio.Event().wait()
        if (actor := self.actors.get(session_id)) is not None:
            self.before_close(actor)
            if not (idle_only and actor.busy):
                del self.actors[session_id]


class FakeState:
    def __init__(self, order: list[tuple[Any, ...]]) -> None:
        self.order = order
        self.modes: dict[str, str] = {}

    def remember(self, session_id: str, **changes: Any) -> object:
        self.order.append(("remember", session_id, changes))
        if "mode" in changes:
            self.modes[session_id] = changes["mode"]
        return None

    def prefs(self, session_id: str) -> Prefs:
        return Prefs(mode=self.modes.get(session_id, "manual"))


class FakeRoots:
    """`SessionRoots.prepare`: takes `delay` seconds first (it yields to the loop at least once),
    so concurrent starts interleave."""

    def __init__(self, order: list[tuple[Any, ...]]) -> None:
        self.order = order
        self.error: Exception | None = None
        self.delay = 0.0
        self.others: tuple[Path, ...] = ()  # what every asking chat may change besides the vault
        self.folders: dict[str, NamedFolder | None] = {}  # those a chat may name for its work

    async def prepare(self, session_id: str, workspace_id: str, worktree_id: str | None) -> object:
        await asyncio.sleep(self.delay)
        self.order.append(("prepare", session_id, workspace_id, worktree_id))
        if self.error is not None:
            raise self.error
        return None

    async def continue_in(self, source_id: str, target_id: str) -> object:
        self.order.append(("continue_in", source_id, target_id))
        return None

    def beside(self, session_id: str) -> tuple[Path, ...]:
        return self.others

    def named(self, session_id: str, folder: str) -> NamedFolder | None:
        if folder not in self.folders:
            raise RootError("unknown_folder")
        return self.folders[folder]

    def reaches(self, session_id: str, root: SessionRootRow) -> bool:
        wanted = (root["workspace_id"], root["worktree_id"])
        known = [folder for folder in self.folders.values() if folder is not None]
        return wanted in [(folder.workspace_id, folder.worktree_id) for folder in known]

    async def resolve(self, session_id: str) -> Path | None:
        return None  # every asking chat of these fakes runs in the vault


class FakeTrees:
    def __init__(self, base: Path) -> None:
        self.base = base
        self.views: dict[str, WorktreeView] = {}
        self.error: Exception | None = None
        self.reads = 0

    def add(self, n: int, **changes: Any) -> str:
        wid = tree_id(n)
        view = WorktreeView(
            worktree_id=wid,
            workspace_id=PROJECT,
            project="demo",
            name=f"tree-{n}",
            path=str(self.base / f"tree-{n}"),
            scratch=None,
            branch=f"viki/tree-{n}",
            base_oid="a" * 40,
            state="ready",
            origin="cli",
            owner_session=CALLER,
            purpose="",
            pinned=False,
            created_at=STAMP,
            updated_at=STAMP,
        )
        self.views[wid] = replace(view, **changes)
        return wid

    def view(self, worktree_id: str) -> WorktreeView | None:
        self.reads += 1
        if self.error is not None:
            raise self.error
        return self.views.get(worktree_id)


def workspace(root: Path, workspace_id: str = VAULT, **changes: Any) -> Workspace:
    made = Workspace(
        workspace_id=workspace_id,
        kind="vault",
        root=CanonicalRoot(
            key=str(root).lower(), display=str(root), physical_id="1:2", aliased=False
        ),
        name="Vault",
        policy="ordinary",
        policy_revision=1,
        revision=1,
        source="opened",
        layout="legacy_para",
        portable_id=None,
        identity=RootIdentity((), None, {}, False, None, STAMP),
        face_dir=None,
        bootstrap="complete",
        persistent=True,
        created_at=STAMP,
        updated_at=STAMP,
    )
    return replace(made, **changes)


class FakeVaults:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.active = workspace(root)
        self.error: Exception | None = None
        self.reads = 0

    def resolve_active(self) -> ActiveWorkspace:
        if self.error is not None:
            raise self.error
        return ActiveWorkspace(
            workspace=self.active,
            cwd=Path(self.active.root.display),
            selected_id=self.active.workspace_id,
            selected_by="registration",
            chat_only=False,
        )

    def get(self, workspace_id: str) -> Workspace:
        self.reads += 1
        if self.error is not None or workspace_id != VAULT:
            raise WorkspaceError("unknown_workspace")
        return workspace(self.root)


class FakeSettings:
    def __init__(self) -> None:
        self.values: dict[str, object] = {}
        self.worker_agent = "claude"
        self.worker_mode = "auto"
        self.default_mode = "manual"
        self.read_only = False
        self.error: Exception | None = None
        self.reads = 0

    def read(self) -> EffectiveSettings:
        self.reads += 1
        if self.error is not None:
            raise self.error
        return EffectiveSettings(
            document=SettingsDocument(1, 1, self.values, self.read_only, None),
            effective={
                "chat.worker_agent": self.worker_agent,
                "chat.worker_mode": self.worker_mode,
                "chat.default_mode": self.default_mode,
            },
            sources={},
            keys={},
        )


class Rig:
    """A service over a real store and the fakes above; its hold is bound (not held, no Stop
    all yet) unless `bound=False`. `order` holds every prepare and remember in order."""

    copies: ReviewFolders | None = None

    def __init__(self, store: SessionStore, tmp_path: Path, *, bound: bool = True) -> None:
        self.store = store
        self.tmp_path = tmp_path
        self.order: list[tuple[Any, ...]] = []
        self.host = FakeHost()
        self.state = FakeState(self.order)
        self.state.modes.update(dict.fromkeys((CALLER, OTHER), "auto"))  # the asking chats
        self.roots = FakeRoots(self.order)
        self.trees = FakeTrees(tmp_path / "trees")
        self.vaults = FakeVaults(tmp_path / "vault")
        self.settings = FakeSettings()
        self.missing: set[str] = set()
        self.held_asked: list[tuple[str | None, str | None]] = []
        self.held = False
        self.plan_held = False
        self.stops = 0
        self.gate: threading.Event | None = None  # when set, the hold waits on it once
        self.entered = threading.Event()
        self.service = self.make()
        if bound:
            self.service.bind_hold(self.hold, lambda: self.stops)
        for n in range(1, 6):
            self.trees.add(n)

    def make(self, *accounts: module.AgentWorkers) -> WorkerChats:
        return WorkerChats(
            self.store, self.vaults, self.roots, self.host, self.state, self.trees,
            self.settings, self.tmp_path / "data",
            exists=lambda session_id: session_id not in self.missing,
            agents={"claude": None, **{a.agent: a for a in accounts}},
            account_of="account of {}".format,
            copies=self.copies,
        )  # fmt: skip

    def hold(
        self,
        workspace_id: str | None = None,
        bot_id: str | None = None,
        *,
        plan: bool = True,
        reading: Callable[[], object] | None = None,
    ) -> bool:
        if reading is None:
            self.held_asked.append((workspace_id, bot_id))
        else:
            reading()
        gate, self.gate = self.gate, None
        if gate is not None:
            self.entered.set()
            assert gate.wait(HANG_S)
        return self.held or (plan and self.plan_held)

    async def start(self, n: int = 1, message: str = "Fix the login bug.", caller: str = CALLER):
        return await self.service.start(caller, tree_id(n), message)

    async def refused(self, attempt: Any) -> WorkerError:
        with pytest.raises(WorkerError) as caught:
            await attempt
        return caught.value

    def actor(self, session_id: str) -> FakeSession:
        return self.host.actors[session_id]

    def created(self) -> list[str]:
        return [call[1] for call in self.host.calls if call[0] == "create"]


def rows(store: SessionStore) -> list[WorkerChatRow]:
    with store._connection() as connection:
        found = connection.execute(
            "SELECT session_id,parent_session,worktree_id,vault_id,created_at,ended_at,ended_by,"
            "role FROM worker_chats ORDER BY created_at,session_id"
        ).fetchall()
    return [WorkerChatRow(*row) for row in found]


def insert(
    store: SessionStore,
    n: int,
    *,
    parent: str = CALLER,
    ended_by: str | None = None,
    created_at: str = STAMP,
    session_id: str | None = None,
) -> str:
    """A worker row as an earlier start left it, in tree `n`."""
    sid = session_id or uid(5000 + n)
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO worker_chats (session_id,parent_session,worktree_id,vault_id,created_at,"
            "ended_at,ended_by) VALUES (?,?,?,?,?,?,?)",
            (sid, parent, tree_id(n), VAULT, created_at, STAMP if ended_by else None, ended_by),
        )
    return sid


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


@pytest.fixture
def rig(store: SessionStore, tmp_path: Path) -> Rig:
    return Rig(store, tmp_path)


async def test_start_in_own_tree(rig: Rig) -> None:
    started = await rig.start(1, "Fix the login bug.")

    assert isinstance(started, WorkerStart)
    assert (started.worktree_id, started.delivery) == (tree_id(1), "sent")
    sid = started.session_id
    assert rig.order == [
        ("prepare", sid, PROJECT, tree_id(1)),
        ("remember", sid, {"new_session": True, "mode": "auto"}),
    ]
    assert rig.host.calls == [("create", sid, False)]  # never a CLI key
    assert rig.actor(sid).sent == [WORKER_PREFACE + "Fix the login bug."]
    [row] = rows(rig.store)
    assert row[:4] == (sid, CALLER, tree_id(1), VAULT)
    assert len(row.created_at) == 24 and (row.ended_at, row.ended_by) == (None, None)
    assert rig.service.row(CALLER, sid) == row
    assert rig.service.session(sid) is rig.actor(sid)
    assert row_view(row, rig.actor(sid), rig.trees.views[tree_id(1)])["state"] == "working"


@pytest.mark.parametrize("reopen", [False, True])
@pytest.mark.parametrize("change", ["off", "held", "agent", "mode"])
async def test_worker_rechecks_permissions_after_waiting_for_the_lock(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, reopen: bool, change: str
) -> None:
    async def ready() -> bool:
        return True

    rig.settings.worker_agent = "codex"
    rig.service = rig.make(
        module.AgentWorkers(
            "codex",
            "scope",
            ready,
            lambda sid: rig.host.open(sid, profile=False, agent_cli=False),
        )
    )
    rig.service.bind_hold(rig.hold, lambda: rig.stops)
    sid = insert(rig.store, 1) if reopen else ""
    if reopen:
        rig.store.create_provider_session("codex", sid, "scope", None, STAMP, mode="auto_review")
        rig.store.bind_provider_thread("codex", sid, uid(800))

    async def full(_but: str = "") -> bool:
        # The last capacity check runs under the lock, after the account and admission checks.
        if change == "off":
            rig.settings.worker_mode = "off"
        elif change == "held":
            rig.held = True
        elif change == "agent":
            rig.settings.worker_agent = "claude"
        else:
            rig.settings.worker_mode = "ask"
        return False

    monkeypatch.setattr(rig.service, "_full", full)
    attempt = rig.service.send(CALLER, sid, "More") if reopen else rig.start()
    if reopen and change == "agent":
        assert await attempt == "sent"
        assert rig.host.calls == [("open", sid, False, False)]
        return
    expected = {"off": "workers_off", "held": "workers_held"}
    assert (await rig.refused(attempt)).code == expected.get(change, "worker_mode_changed")
    assert not rig.host.calls and not rig.order
    assert len(rows(rig.store)) == int(reopen)


async def test_worker_without_a_launch_branch_is_refused(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent: Any = "unlisted"
    record = replace(CLAUDE, id=agent)
    monkeypatch.setattr(module, "PROVIDERS", (*module.PROVIDERS, record))
    monkeypatch.setattr(module, "provider", lambda agent: record)
    rig.settings.worker_agent = agent
    assert (await rig.refused(rig.start())).code == "worker_unsupported"
    assert not rows(rig.store) and not rig.host.calls


async def test_an_unavailable_agent_does_not_claim_a_tree_or_fall_back_to_claude(rig: Rig) -> None:
    rig.settings.worker_agent = "codex"
    assert (await rig.refused(rig.start())).code == "agent_unavailable"
    assert not rows(rig.store) and not rig.host.calls
    rig.settings.worker_agent = "claude"
    started = await rig.start()
    rig.settings.worker_agent = "codex"
    await rig.host.close(started.session_id)
    assert await rig.service.send(CALLER, started.session_id, "Continue") == "sent"
    assert rig.host.calls[-1] == ("open", started.session_id, False, False)


@pytest.mark.parametrize("changed", ["agent", "off", "stop"])
async def test_codex_probe_rechecks_admission_before_claiming(rig: Rig, changed: str) -> None:
    async def ready() -> bool:
        if changed == "agent":
            rig.settings.worker_agent = "claude"
        elif changed == "off":
            rig.settings.worker_mode = "off"
        else:
            rig.stops += 1
        return True

    rig.settings.worker_agent = "codex"
    rig.service = rig.make(module.AgentWorkers("codex", "scope", ready, lambda _: pytest.fail()))
    rig.service.bind_hold(rig.hold, lambda: rig.stops)
    expected = {"agent": "worker_mode_changed", "off": "workers_off", "stop": "workers_held"}
    assert (await rig.refused(rig.start())).code == expected[changed]
    assert not rows(rig.store) and not rig.host.calls and not rig.order


def _runs_on(rig: Rig, agent: str) -> Callable[[str], str]:
    """Workers run on `agent`; reads a worker's stored mode."""

    async def ready() -> bool:
        return True

    def attach(sid: str) -> FakeSession:
        rig.store.bind_provider_thread(cast(AgentProvider, agent), sid, uid(800))
        return rig.host.open(sid, profile=False, agent_cli=False)

    def mode(sid: str) -> str:
        stored = rig.store.get(sid)
        return rig.state.modes[sid] if stored is None else stored["mode"]

    rig.settings.worker_agent = agent
    record = provider(cast(AgentProvider, agent))
    if record.own_account:
        rig.service = rig.make(module.AgentWorkers(record.id, "scope", ready, attach))
        rig.service.bind_hold(rig.hold, lambda: rig.stops)
    return mode


@pytest.mark.parametrize("agent", ["claude", "codex"])
@pytest.mark.parametrize("asking", ["manual", "acceptEdits", "auto"])
async def test_a_worker_starts_in_auto_only_for_a_chat_in_auto(
    rig: Rig, agent: str, asking: str
) -> None:
    mode = _runs_on(rig, agent)
    rig.state.modes[CALLER] = asking
    started = await rig.start()
    modes = provider(cast(AgentProvider, agent)).worker_modes
    assert modes is not None
    assert mode(started.session_id) == modes["auto" if asking == "auto" else "ask"]


@pytest.mark.parametrize("agent", ["claude", "codex"])
async def test_a_start_in_auto_ends_when_its_chat_leaves_auto_meanwhile(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, agent: str
) -> None:
    _runs_on(rig, agent)

    async def full(_but: str = "") -> bool:
        rig.state.modes[CALLER] = "manual"
        return False

    monkeypatch.setattr(rig.service, "_full", full)
    assert (await rig.refused(rig.start())).code == "worker_mode_changed"
    assert not rig.host.calls and not rows(rig.store)


@pytest.mark.parametrize("agent", ["claude", "codex"])
@pytest.mark.parametrize("reopen", [False, True])
@pytest.mark.parametrize("default_mode", ["manual", "auto"])
async def test_a_worker_in_auto_takes_no_turn_once_its_chat_left_auto(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, agent: str, reopen: bool, default_mode: str
) -> None:
    mode = _runs_on(rig, agent)
    monkeypatch.setattr(rig.service, "_own_tree", lambda _worker: True)  # the fakes' tree
    rig.settings.default_mode = default_mode
    sid = await _idle(rig)
    actor = rig.actor(sid)
    if reopen:
        await rig.host.close(sid)
    before = list(rig.host.calls)
    rig.state.modes[CALLER] = "manual"
    assert (await rig.refused(rig.service.send(CALLER, sid, "x"))).code == "worker_mode_changed"
    assert rig.host.calls == before and len(actor.sent) == 1
    # A message from the window asks these two.
    if agent == "claude":
        launch = rig.service.spawn_guard(sid)
        assert isinstance(launch, WorkerLaunch) and not launch.auto_allowed
    else:
        with pytest.raises(StartError, match="no longer in Auto"):
            rig.service.check_worker("codex", rig.service.row(CALLER, sid), mode(sid))
    rig.state.modes[CALLER] = "auto"
    assert await rig.service.send(CALLER, sid, "y") == "sent"


@pytest.mark.parametrize("agent", ["claude", "codex"])
async def test_a_worker_that_asks_goes_on_whatever_its_chats_mode(rig: Rig, agent: str) -> None:
    _runs_on(rig, agent)
    rig.state.modes[CALLER] = "manual"
    sid = await _idle(rig)
    assert await rig.service.send(CALLER, sid, "x") == "sent"


async def test_a_worker_in_auto_is_not_reopened_when_its_chat_leaves_auto_at_the_lock(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sid = await _idle(rig)
    await rig.host.close(sid)
    before = list(rig.host.calls)

    async def full(_but: str = "") -> bool:
        rig.state.modes[CALLER] = "manual"
        return False

    monkeypatch.setattr(rig.service, "_full", full)
    assert (await rig.refused(rig.service.send(CALLER, sid, "x"))).code == "worker_mode_changed"
    assert rig.host.calls == before


async def test_ask_maps_to_manual(rig: Rig) -> None:
    rig.settings.worker_mode = "ask"
    started = await rig.start()
    assert rig.state.modes[started.session_id] == "manual"


async def test_a_send_that_cannot_be_known_still_starts(rig: Rig) -> None:
    rig.host.send_result = None
    started = await rig.start()
    assert started.delivery == "unknown"
    assert rows(rig.store)[0].ended_at is None


def _profile(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(rig.store, "session_origin", lambda session_id: "profile")


def _codex_caller(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.store.create_provider_session("codex", CALLER, "scope", None, STAMP, mode="ask")


def _worker_caller(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    insert(rig.store, 9, parent=OTHER, ended_by="chat", session_id=CALLER)


def _setting(**changes: Any) -> Callable[[Rig, pytest.MonkeyPatch], None]:
    def apply(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
        for name, value in changes.items():
            setattr(rig.settings, name, value)

    return apply


def _no_worker_modes(_rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "provider", lambda agent: replace(CLAUDE, worker_modes=None))


def _held(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.held = True


def _unbound(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    rig.service = rig.make()


def _hold_raises(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*_: object) -> bool:
        raise RuntimeError("settings")

    rig.service.bind_hold(broken, lambda: 0)


def _stops_raise(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
    def broken() -> int:
        raise RuntimeError("engine")

    rig.service.bind_hold(lambda *_: False, broken)


def _tree(**changes: Any) -> Callable[[Rig, pytest.MonkeyPatch], None]:
    def apply(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
        if changes:
            rig.trees.add(1, **changes)
        else:
            del rig.trees.views[tree_id(1)]

    return apply


def _vault(**changes: Any) -> Callable[[Rig, pytest.MonkeyPatch], None]:
    def apply(rig: Rig, _monkeypatch: pytest.MonkeyPatch) -> None:
        if changes:
            rig.vaults.active = replace(rig.vaults.active, **changes)
        else:
            rig.vaults.error = WorkspaceError("unavailable")

    return apply


@pytest.mark.parametrize(
    ("code", "arrange"),
    [
        ("not_allowed", _worker_caller),
        ("not_allowed", _codex_caller),
        ("not_allowed", _profile),
        ("workers_off", _setting(worker_mode="off")),
        ("workers_off", _setting(values={"chat.worker_agent": "unknown"})),
        ("workers_off", _setting(values={"chat.worker_agent": None})),
        ("workers_off", _setting(error=StateError("busy"))),
        ("workers_off", _setting(read_only=True)),
        ("workers_off", _no_worker_modes),
        ("workers_held", _held),
        ("workers_held", _unbound),
        ("workers_held", _hold_raises),
        ("workers_held", _stops_raise),
        ("not_your_worktree", _tree()),
        ("not_your_worktree", _tree(owner_session=OTHER)),
        ("not_your_worktree", _tree(origin="ui", owner_session=None)),
        ("not_your_worktree", _tree(origin="bot", owner_session=None)),
        ("worktree_not_ready", _tree(state="creating")),
        ("vault_unavailable", _vault(kind="scratch")),
        ("vault_unavailable", _vault(persistent=False)),
        ("vault_unavailable", _vault()),
    ],
)
async def test_start_refusals_leave_nothing(
    rig: Rig,
    monkeypatch: pytest.MonkeyPatch,
    code: str,
    arrange: Callable[[Rig, pytest.MonkeyPatch], None],
) -> None:
    arrange(rig, monkeypatch)
    before = rows(rig.store)
    refusal = await rig.refused(rig.start())
    assert refusal.code == code and str(refusal) == code
    assert rows(rig.store) == before and rig.host.calls == [] and rig.order == []


@pytest.mark.parametrize(
    "message",
    ["", "   \n", "x" * (MAX_TEXT_BYTES + 1), 7],
    ids=["empty", "blank", "too_long", "not_text"],
)
async def test_start_refuses_a_message_that_is_no_turn(rig: Rig, message: Any) -> None:
    assert (await rig.refused(rig.start(message=message))).code == "invalid_input"
    assert rows(rig.store) == [] and rig.host.calls == []


async def test_a_refused_root_passes_its_code_and_deletes_the_row(rig: Rig) -> None:
    rig.roots.error = RootError("bot_copy_root")
    assert (await rig.refused(rig.start())).code == "bot_copy_root"
    assert rows(rig.store) == [] and rig.created() == []
    rig.roots.error = RuntimeError("disk")
    assert (await rig.refused(rig.start())).code == "not_sent"
    assert rows(rig.store) == [] and rig.created() == []
    rig.roots.error = None
    await rig.start()


async def test_a_failed_create_ends_the_row_rather_than_deleting_it(rig: Rig) -> None:
    rig.host.create_error = RuntimeError("register")
    assert (await rig.refused(rig.start())).code == "not_sent"
    [row] = rows(rig.store)
    assert row.ended_by == "failed" and row.ended_at is not None
    assert isinstance(rig.service.spawn_guard(row.session_id), WorkerLaunch)


async def test_a_store_failure_is_unavailable(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(session_id: str) -> str:
        raise StateError("unavailable")

    monkeypatch.setattr(rig.store, "session_origin", broken)
    assert (await rig.refused(rig.start())).code == "unavailable"


async def test_live_cap_race(rig: Rig) -> None:
    # Each root takes long enough that every other start reaches its live count meanwhile: only
    # a lock held until the chat exists keeps the count true.
    rig.roots.delay = 0.5
    results = await asyncio.gather(*(rig.start(n) for n in range(1, 6)), return_exceptions=True)
    started = [result for result in results if isinstance(result, WorkerStart)]
    refused = [result.code for result in results if isinstance(result, WorkerError)]
    assert len(started) == MAX_LIVE_WORKERS == 3
    assert refused == ["workers_full"] * 2
    assert len(rows(rig.store)) == 3 and len(rig.created()) == 3


async def test_a_fourth_live_worker_is_full_until_one_stops(rig: Rig) -> None:
    first = await rig.start(1)
    await rig.start(2)
    await rig.start(3)
    assert (await rig.refused(rig.start(4))).code == "workers_full"
    # The 3 are in total, across chats: another chat can't start a fourth either.
    rig.trees.add(5, owner_session=OTHER)
    assert (await rig.refused(rig.start(5, caller=OTHER))).code == "workers_full"
    await rig.service.stop(CALLER, first.session_id)
    await rig.start(4)


async def test_two_chats_together_never_run_a_fourth_live_worker(rig: Rig) -> None:
    rig.roots.delay = 0.5
    for n in (6, 7, 8):
        rig.trees.add(n, owner_session=OTHER)
    attempts = [rig.start(n) for n in (1, 2, 3)] + [rig.start(n, caller=OTHER) for n in (6, 7, 8)]
    results = await asyncio.gather(*attempts, return_exceptions=True)
    started = [result for result in results if isinstance(result, WorkerStart)]
    refused = [result.code for result in results if isinstance(result, WorkerError)]
    assert len(started) == MAX_LIVE_WORKERS and refused == ["workers_full"] * 3
    # A worker the app closed frees its place for either chat.
    rig.host.actors.pop(started[0].session_id)
    rig.roots.delay = 0.0
    taken = {start.worktree_id for start in started}
    free = next(n for n in (1, 2, 3, 6, 7, 8) if tree_id(n) not in taken)
    await rig.start(free, caller=OTHER if free > 3 else CALLER)


async def test_a_closed_worker_takes_no_live_place(rig: Rig) -> None:
    for n in (1, 2, 3):
        rig.host.actors.pop((await rig.start(n)).session_id)  # the app closed them
    await rig.start(4)


async def test_a_worker_whose_process_ended_takes_no_live_place(rig: Rig) -> None:
    crashed = await _idle(rig, 1)
    rig.actor(crashed).live = False  # the manager still holds the actor
    await rig.start(2)
    await rig.start(3)
    assert crashed not in [row.session_id for row in rig.service.running()]
    await rig.start(4)
    # Its next message starts a process again, so it needs a place like any other.
    refusal = await rig.refused(rig.service.send(CALLER, crashed, "x"))
    assert refusal.code == "workers_full"


async def test_a_worker_whose_process_is_starting_holds_its_place(rig: Rig) -> None:
    rig.host.gate = asyncio.Event()
    starts = [asyncio.ensure_future(rig.start(n)) for n in range(1, 6)]
    async with asyncio.timeout(HANG_S):
        while sum(start.done() for start in starts) < 2:
            await asyncio.sleep(0)
    # Three have an actor and no process yet: the others are refused all the same.
    refused = [start for start in starts if start.done()]
    assert [actor.live for actor in rig.host.actors.values()] == [False] * 3
    for late in refused:
        assert (await rig.refused(late)).code == "workers_full"
    assert len(rig.service.running()) == 3
    assert all(rig.service.sending(sid) for sid in rig.host.actors)
    rig.host.gate.set()
    await asyncio.gather(*(start for start in starts if start not in refused))
    assert not any(rig.service.sending(sid) for sid in rig.host.actors)


async def test_one_worker_per_worktree(rig: Rig) -> None:
    first = await rig.start(1)
    assert (await rig.refused(rig.start(1))).code == "worktree_taken"
    await rig.service.stop(CALLER, first.session_id)
    assert (await rig.refused(rig.start(1))).code == "worktree_taken"  # ever


async def test_twelve_workers_per_chat(rig: Rig) -> None:
    for n in range(10, 10 + MAX_WORKERS_PER_CHAT - 1):
        insert(rig.store, n, ended_by="chat")
    insert(rig.store, 40, parent=OTHER, ended_by="chat")
    await rig.start(1)  # the twelfth
    assert MAX_WORKERS_PER_CHAT == 12
    assert (await rig.refused(rig.start(2))).code == "workers_used_up"
    assert len(rows(rig.store)) == 13
    rig.trees.add(3, owner_session=OTHER)
    await rig.start(3, caller=OTHER)


async def test_the_total_is_read_inside_the_insert_transaction(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Another writer lands the chat's twelfth row just before the insert's transaction begins:
    the total read inside that transaction sees it."""
    for n in range(10, 10 + MAX_WORKERS_PER_CHAT - 1):
        insert(rig.store, n, ended_by="chat")
    original = rig.store._connection
    landed: list[str] = []

    @contextlib.contextmanager
    def racing(*, write: bool = False, **kwargs: Any) -> Iterator[sqlite3.Connection]:
        if write and not landed:
            landed.append("another writer")
            with original(write=True) as other:
                other.execute(
                    "INSERT INTO worker_chats (session_id,parent_session,worktree_id,vault_id,"
                    "created_at,ended_at,ended_by) VALUES (?,?,?,?,?,?,'chat')",
                    (uid(5030), CALLER, tree_id(30), VAULT, STAMP, STAMP),
                )
        with original(write=write, **kwargs) as connection:
            yield connection

    monkeypatch.setattr(rig.store, "_connection", racing)
    assert (await rig.refused(rig.start(1))).code == "workers_used_up"
    assert landed and len(rows(rig.store)) == MAX_WORKERS_PER_CHAT


async def _idle(rig: Rig, n: int = 1) -> str:
    sid = (await rig.start(n)).session_id
    rig.actor(sid).busy = False  # its first turn ended
    return sid


async def test_send_to_own_worker(rig: Rig) -> None:
    sid = await _idle(rig)
    assert await rig.service.send(CALLER, sid, "Now add a test.") == "sent"
    assert rig.actor(sid).sent[-1] == "Now add a test."


async def test_send_reopens_a_closed_worker_without_a_key(rig: Rig) -> None:
    sid = await _idle(rig)
    rig.host.actors.pop(sid)
    assert await rig.service.send(CALLER, sid, "Go on.") == "sent"
    assert rig.host.calls[-1] == ("open", sid, False, False)
    assert rig.actor(sid).sent == ["Go on."]


async def test_send_starts_a_held_worker_whose_process_ended_again(rig: Rig) -> None:
    sid = await _idle(rig)
    actor = rig.actor(sid)
    actor.live = False
    assert await rig.service.send(CALLER, sid, "Go on.") == "sent"
    assert rig.actor(sid) is actor and actor.sent[-1] == "Go on." and _opens(rig) == []


async def test_a_second_message_while_one_is_on_its_way_is_refused(rig: Rig) -> None:
    sid = await _idle(rig)
    actor = rig.actor(sid)
    actor.gate = asyncio.Event()
    first = asyncio.ensure_future(rig.service.send(CALLER, sid, "one"))
    async with asyncio.timeout(HANG_S):
        while not rig.service.sending(sid):
            await asyncio.sleep(0)
    assert (await rig.refused(rig.service.send(CALLER, sid, "two"))).code == "chat_busy"
    actor.gate.set()
    assert await first == "sent" and actor.sent[1:] == ["one"]


async def test_a_message_reaches_a_worker_whose_agents_still_work(rig: Rig) -> None:
    sid = await _idle(rig)
    rig.actor(sid).agents = 1
    assert await rig.service.send(CALLER, sid, "Also this.") == "sent"


async def test_send_refusals(rig: Rig) -> None:
    sid = await _idle(rig)
    service = rig.service
    assert (await rig.refused(service.send(OTHER, sid, "x"))).code == "unknown_chat"
    assert (await rig.refused(service.send(CALLER, uid(999), "x"))).code == "unknown_chat"
    assert (await rig.refused(service.send(CALLER, sid, ""))).code == "invalid_input"
    rig.actor(sid).busy = True
    assert (await rig.refused(service.send(CALLER, sid, "x"))).code == "chat_busy"
    rig.actor(sid).busy = False
    rig.held = True
    assert (await rig.refused(service.send(CALLER, sid, "x"))).code == "workers_held"
    rig.held = False
    rig.settings.worker_mode = "off"
    assert (await rig.refused(service.send(CALLER, sid, "x"))).code == "workers_off"
    rig.settings.worker_mode = "auto"
    rig.host.actors.pop(sid)
    rig.missing.add(sid)
    assert (await rig.refused(service.send(CALLER, sid, "x"))).code == "chat_missing"
    rig.missing.clear()
    rig.host.send_result = False
    assert (await rig.refused(service.send(CALLER, sid, "x"))).code == "not_sent"
    assert rows(rig.store)[0].ended_at is None
    assert rig.actor(sid).sent == ["x"]


async def test_send_to_an_ended_worker_names_who_ended_it(rig: Rig) -> None:
    by_chat = await _idle(rig, 1)
    by_owner = await _idle(rig, 2)
    await rig.service.stop(CALLER, by_chat)
    assert await rig.service.stop_owner(by_owner)
    for sid, ended_by in ((by_chat, "chat"), (by_owner, "owner")):
        refusal = await rig.refused(rig.service.send(CALLER, sid, "x"))
        assert (refusal.code, refusal.ended_by) == ("chat_ended", ended_by)


async def test_send_reopening_counts_the_live_cap(rig: Rig) -> None:
    sid = await _idle(rig, 1)
    rig.host.actors.pop(sid)
    for n in (2, 3, 4):
        await rig.start(n)
    assert (await rig.refused(rig.service.send(CALLER, sid, "x"))).code == "workers_full"
    assert sid not in rig.host.actors


async def test_worker_mode_changed(rig: Rig) -> None:
    sid = await _idle(rig)  # started under Auto
    rig.settings.worker_mode = "ask"
    assert (await rig.refused(rig.service.send(CALLER, sid, "x"))).code == "worker_mode_changed"
    assert rig.actor(sid).sent == [WORKER_PREFACE + "Fix the login bug."]
    rig.settings.default_mode = "auto"  # the default mode allows auto (E1a's D-1)
    assert await rig.service.send(CALLER, sid, "x") == "sent"
    rig.actor(sid).busy = False
    rig.settings.default_mode = "manual"
    rig.state.modes[sid] = "manual"
    assert await rig.service.send(CALLER, sid, "y") == "sent"


_gates: list[threading.Event] = []


def _release() -> None:
    for event in _gates:
        event.set()


@pytest.fixture(autouse=True)
def _open_gates() -> Iterator[None]:
    yield
    for event in _gates:
        event.set()
    _gates.clear()


async def _waiting(rig: Rig, attempt: Any) -> asyncio.Task[Any]:
    gate = threading.Event()
    _gates.append(gate)
    rig.gate = gate
    rig.entered.clear()
    task = asyncio.ensure_future(attempt)
    assert await asyncio.to_thread(rig.entered.wait, HANG_S)
    return task


async def test_stop_all_while_a_send_waits_sends_no_turn(rig: Rig) -> None:
    sid = await _idle(rig)
    task = await _waiting(rig, rig.service.send(CALLER, sid, "more"))
    rig.stops += 1  # Decision counts the Stop all first (note_stop_all) ...
    assert await rig.service.stop_all() == 1  # ... then stops the workers
    _release()
    assert (await rig.refused(task)).code == "workers_held"
    assert rig.actor(sid).sent == [WORKER_PREFACE + "Fix the login bug."]
    assert rows(rig.store)[0].ended_by == "owner"


async def test_a_stop_all_count_alone_holds_the_send_and_ends_the_worker(rig: Rig) -> None:
    sid = await _idle(rig)
    task = await _waiting(rig, rig.service.send(CALLER, sid, "more"))
    rig.stops += 1  # a Stop all whose worker stop has not run (or failed)
    _release()
    assert (await rig.refused(task)).code == "workers_held"
    assert rig.actor(sid).sent == [WORKER_PREFACE + "Fix the login bug."]
    assert rows(rig.store)[0].ended_by == "owner"


async def test_a_held_send_ends_the_agents_the_worker_left_running(rig: Rig) -> None:
    """The send ends the row before the Stop all reads the open ones, so it would miss them."""
    sid = await _idle(rig)
    rig.actor(sid).agents = 1
    task = await _waiting(rig, rig.service.send(CALLER, sid, "more"))
    rig.stops += 1
    _release()
    assert (await rig.refused(task)).code == "workers_held"
    assert ("close", sid) in rig.host.calls and sid not in rig.host.actors


async def test_an_owner_stop_while_a_send_waits_sends_no_turn(rig: Rig) -> None:
    sid = await _idle(rig)
    task = await _waiting(rig, rig.service.send(CALLER, sid, "more"))
    assert await rig.service.stop_owner(sid)
    _release()
    refusal = await rig.refused(task)
    assert refusal.code in ("workers_held", "chat_ended")
    assert rig.actor(sid).sent == [WORKER_PREFACE + "Fix the login bug."]
    assert rows(rig.store)[0].ended_by == "owner"


async def test_stop_all_while_a_start_waits_sends_no_first_turn(rig: Rig) -> None:
    task = await _waiting(rig, rig.start(1))
    rig.stops += 1
    assert await rig.service.stop_all() == 0
    _release()
    assert (await rig.refused(task)).code == "workers_held"
    [row] = rows(rig.store)
    assert row.ended_by == "owner"
    assert all(not actor.sent for actor in rig.host.actors.values())


async def _reopening(rig: Rig, sid: str) -> tuple[asyncio.Task[Any], threading.Event]:
    """A `send` to the closed worker `sid`, waiting inside its reopen's transcript check."""
    rig.host.actors.pop(sid)  # the worker's actor was closed (idle close, app restart)
    gate, entered = threading.Event(), threading.Event()
    _gates.append(gate)

    def exists(_session_id: str) -> bool:
        entered.set()
        assert gate.wait(HANG_S)
        return True

    rig.service._exists = exists
    task = asyncio.ensure_future(rig.service.send(CALLER, sid, "Go on."))
    assert await asyncio.to_thread(entered.wait, HANG_S)
    return task, gate


def _opens(rig: Rig) -> list[tuple[Any, ...]]:
    return [call for call in rig.host.calls if call[0] == "open"]


async def test_a_parent_stop_while_a_send_reopens_opens_nothing_and_says_chat_ended(
    rig: Rig,
) -> None:
    sid = await _idle(rig)
    task, gate = await _reopening(rig, sid)
    stopped = await rig.service.stop(CALLER, sid)  # the parent's own stop, while the send waits
    gate.set()
    refusal = await rig.refused(task)
    assert (refusal.code, refusal.ended_by) == ("chat_ended", "chat")
    assert stopped.ended_by == "chat" and rows(rig.store)[0].ended_by == "chat"
    assert sid not in rig.host.actors and _opens(rig) == []


async def test_an_owner_stop_while_a_send_reopens_opens_nothing_and_says_chat_ended(
    rig: Rig,
) -> None:
    sid = await _idle(rig)
    task, gate = await _reopening(rig, sid)
    assert await rig.service.stop_owner(sid)
    gate.set()
    refusal = await rig.refused(task)
    assert (refusal.code, refusal.ended_by) == ("chat_ended", "owner")
    assert sid not in rig.host.actors and _opens(rig) == []
    assert rows(rig.store)[0].ended_by == "owner"


async def test_a_row_ended_while_a_send_waits_is_not_reopened(rig: Rig) -> None:
    sid = await _idle(rig)
    rig.host.actors.pop(sid)
    gate, entered = threading.Event(), threading.Event()
    _gates.append(gate)
    real_prefs = rig.state.prefs

    def prefs(session_id: str) -> Prefs:  # the send's last read before it takes the lock
        entered.set()
        assert gate.wait(HANG_S)
        return real_prefs(session_id)

    rig.state.prefs = prefs  # type: ignore[method-assign]
    task = asyncio.ensure_future(rig.service.send(CALLER, sid, "Go on."))
    assert await asyncio.to_thread(entered.wait, HANG_S)
    await rig.service._fail(sid)  # the row ends without any stop of this process
    gate.set()
    refusal = await rig.refused(task)
    assert (refusal.code, refusal.ended_by) == ("chat_ended", "failed")
    assert sid not in rig.host.actors and _opens(rig) == []


async def test_a_held_send_closes_the_worker_it_reopened(rig: Rig) -> None:
    sid = await _idle(rig)
    task, gate = await _reopening(rig, sid)
    rig.stops += 1  # a Stop all whose worker stop has not run yet
    gate.set()
    assert (await rig.refused(task)).code == "workers_held"
    assert len(_opens(rig)) == 1 and ("close", sid) in rig.host.calls
    assert sid not in rig.host.actors
    assert rows(rig.store)[0].ended_by == "owner"


async def test_parent_stop_closes_and_is_idempotent(rig: Rig) -> None:
    sid = (await rig.start()).session_id
    actor = rig.actor(sid)
    stopped = await rig.service.stop(CALLER, sid)
    assert (stopped.session_id, stopped.ended_by) == (sid, "chat") and stopped.ended_at
    assert actor.interrupts == 1 and ("close", sid) in rig.host.calls and sid not in rig.host.actors
    calls = list(rig.host.calls)
    assert await rig.service.stop(CALLER, sid) == stopped
    assert rig.host.calls == calls
    assert (await rig.refused(rig.service.stop(OTHER, sid))).code == "unknown_chat"
    assert (await rig.refused(rig.service.stop(CALLER, uid(999)))).code == "unknown_chat"


async def test_parent_stop_bounds_a_close_that_hangs(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "CLOSE_S", 0.05)
    sid = (await rig.start()).session_id
    rig.host.close_hangs = True
    assert (await rig.service.stop(CALLER, sid)).ended_by == "chat"


async def test_stop_owner_keeps_the_chat_open(rig: Rig) -> None:
    sid = (await rig.start()).session_id
    actor = rig.actor(sid)
    actor.busy = False  # idle: interrupted anyway, to bump its revision
    assert await rig.service.stop_owner(sid) is True
    assert actor.interrupts == 1 and rig.host.get(sid) is actor
    assert ("close", sid) not in rig.host.calls
    assert rows(rig.store)[0].ended_by == "owner"
    assert await rig.service.stop_owner(sid) is False
    assert await rig.service.stop_owner(uid(999)) is False
    await rig.start(2)  # an owner-stopped worker takes no live place
    await rig.start(3)
    await rig.start(4)


@pytest.mark.parametrize("left", ["agents", "shells"])
@pytest.mark.parametrize("busy", [False, True])
async def test_stop_owner_closes_a_worker_that_left_something_running(
    rig: Rig, left: str, busy: bool
) -> None:
    sid = (await rig.start()).session_id
    actor = rig.actor(sid)
    actor.busy = busy
    setattr(actor, left, 1)
    assert await rig.service.stop_owner(sid) is True
    assert actor.interrupts == 1
    assert ("close", sid) in rig.host.calls and rig.host.get(sid) is None
    assert rows(rig.store)[0].ended_by == "owner"


async def test_stop_all_closes_workers_that_left_something_running_side_by_side(rig: Rig) -> None:
    ids = [await _idle(rig, n) for n in (1, 2, 3)]
    rig.actor(ids[0]).agents = 1
    rig.actor(ids[1]).shells = 1
    closing: list[str] = []
    both = asyncio.Event()

    async def close(session_id: str, *, idle_only: bool = False) -> None:
        closing.append(session_id)
        if len(closing) == 2:
            both.set()
        async with asyncio.timeout(HANG_S):
            await both.wait()  # neither ends before the other has begun
        rig.host.actors.pop(session_id)

    rig.host.close = close  # type: ignore[method-assign]
    assert await rig.service.stop_all() == 3
    assert sorted(closing) == sorted(ids[:2])
    assert list(rig.host.actors) == [ids[2]]  # nothing left running: its chat stays open


async def test_stop_all_never_raises_for_one_worker(rig: Rig) -> None:
    first = (await rig.start(1)).session_id
    second = (await rig.start(2)).session_id
    rig.trees.add(3, owner_session=OTHER)
    third = (await rig.start(3, caller=OTHER)).session_id
    ended = insert(rig.store, 9, ended_by="chat")
    rig.actor(first).interrupt_error = RuntimeError("driver")
    rig.host.actors.pop(second)  # closed: nothing to interrupt
    assert await rig.service.stop_all() == 3
    assert {row.session_id: row.ended_by for row in rows(rig.store)} == {
        first: "owner",
        second: "owner",
        third: "owner",
        ended: "chat",
    }
    assert rig.actor(first).interrupts == 1 and rig.actor(third).interrupts == 1
    assert await rig.service.stop_all() == 0


async def test_owner_stops_never_raise_on_a_store_failure(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sid = (await rig.start()).session_id

    @contextlib.contextmanager
    def broken(**_kwargs: Any) -> Iterator[sqlite3.Connection]:
        raise StateError("unavailable")
        yield  # pragma: no cover

    monkeypatch.setattr(rig.store, "_connection", broken)
    assert await rig.service.stop_all() == 0
    assert await rig.service.stop_owner(sid) is False


async def test_reads(rig: Rig) -> None:
    stamps = iter(["2026-12-07T10:00:00.000Z", "2026-12-07T10:05:00.000Z"])
    rig.service = WorkerChats(
        rig.store, rig.vaults, rig.roots, rig.host, rig.state, rig.trees, rig.settings,
        rig.tmp_path / "data", exists=lambda _sid: True, agents={"claude": None},
        now=lambda: next(stamps),
    )  # fmt: skip
    rig.service.bind_hold(rig.hold, lambda: rig.stops)
    old = (await rig.start(1)).session_id
    new = (await rig.start(2)).session_id
    insert(rig.store, 9, parent=OTHER, created_at="2026-12-07T09:00:00.000Z")
    assert [row.session_id for row in rig.service.rows(CALLER)] == [new, old]
    assert rig.service.rows(uid(999)) == []
    rig.host.actors.pop(old)
    assert [row.session_id for row in rig.service.running()] == [new]
    assert rig.service.started_since(datetime(2026, 12, 7, 10, 0, tzinfo=UTC)) == [new, old]
    assert rig.service.started_since(datetime(2026, 12, 7, 10, 1, tzinfo=UTC)) == [new]
    with pytest.raises(WorkerError) as caught:
        rig.service.row(OTHER, new)
    assert caught.value.code == "unknown_chat"


async def test_a_failed_first_send_ends_the_row_and_stays_guarded(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "CLOSE_S", 0.05)
    rig.host.send_result = False
    rig.host.close_hangs = True
    assert (await rig.refused(rig.start())).code == "not_sent"
    [row] = rows(rig.store)
    assert (row.ended_by, row.ended_at is not None) == ("failed", True)
    assert ("close", row.session_id) in rig.host.calls
    assert isinstance(rig.service.spawn_guard(row.session_id), WorkerLaunch)
    assert (await rig.refused(rig.start())).code == "worktree_taken"


async def test_spawn_guard_answers_none_without_reading_more(rig: Rig) -> None:
    assert rig.service.spawn_guard(uid(999)) is None
    assert (rig.settings.reads, rig.vaults.reads, rig.trees.reads) == (0, 0, 0)


@pytest.mark.parametrize("ended_by", [None, "chat", "owner", "failed"])
async def test_spawn_guard_names_every_worker_row(rig: Rig, ended_by: str | None) -> None:
    sid = insert(rig.store, 1, ended_by=ended_by)
    launch = rig.service.spawn_guard(sid)
    assert isinstance(launch, WorkerLaunch)
    roots = launch.fence.roots
    assert roots.cwd == Path(rig.trees.views[tree_id(1)].path)
    assert roots.vault == rig.tmp_path / "vault"
    assert roots.app_memory == rig.tmp_path / "data" / "bot-memory"
    assert len(launch.fence.worker_hooks()["PreToolUse"]) == 3
    assert launch.auto_allowed is True


async def test_spawn_guard_gives_a_worker_in_its_own_tree_no_other_folder(rig: Rig) -> None:
    rig.roots.others = (rig.tmp_path / "shared",)
    launch = rig.service.spawn_guard(insert(rig.store, 1))
    assert isinstance(launch, WorkerLaunch) and launch.fence.roots.beside == ()


async def test_spawn_guard_gives_the_fence_claude_codes_homes(rig: Rig) -> None:
    homes = (rig.tmp_path / "home" / ".claude", rig.tmp_path / "home" / ".claude.json")
    service = WorkerChats(
        rig.store, rig.vaults, rig.roots, rig.host, rig.state, rig.trees,
        rig.settings, rig.tmp_path / "data",
        exists=lambda _session_id: True, agents={"claude": None}, claude_homes=homes,
    )  # fmt: skip
    launch = service.spawn_guard(insert(rig.store, 1))
    assert isinstance(launch, WorkerLaunch) and launch.fence.roots.claude_homes == homes
    plain = rig.service.spawn_guard(uid(5001))
    assert isinstance(plain, WorkerLaunch) and plain.fence.roots.claude_homes == ()


def _busy_for(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, times: int, code: str = "busy"
) -> list[None]:
    original = rig.store._connection
    calls: list[None] = []

    @contextlib.contextmanager
    def flaky(**kwargs: Any) -> Iterator[sqlite3.Connection]:
        calls.append(None)
        if len(calls) <= times:
            raise StateError(code)
        with original(**kwargs) as connection:
            yield connection

    monkeypatch.setattr(rig.store, "_connection", flaky)
    return calls


async def test_spawn_guard_retries_a_busy_store_once(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sid = insert(rig.store, 1)
    rig.settings.worker_mode = "ask"  # so that the asking chat's mode is not read
    calls = _busy_for(rig, monkeypatch, 1)
    assert isinstance(rig.service.spawn_guard(sid), WorkerLaunch)
    assert len(calls) == 2


async def test_spawn_guard_refuses_a_store_that_stays_busy(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sid = insert(rig.store, 1)
    calls = _busy_for(rig, monkeypatch, 2)
    with pytest.raises(StartError) as caught:
        rig.service.spawn_guard(sid)
    assert caught.value.code == "bad_request" and "busy" in caught.value.message
    assert "send again" in caught.value.message.lower()
    assert len(calls) == 2


async def test_spawn_guard_refuses_an_unreadable_store(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _busy_for(rig, monkeypatch, 1, "corrupt")
    with pytest.raises(StartError):
        rig.service.spawn_guard(uid(999))
    assert len(calls) == 1


@pytest.mark.parametrize("broken", ["tree_error", "tree_gone", "vault_gone"])
async def test_spawn_guard_refuses_a_worker_whose_tree_or_vault_cannot_be_read(
    rig: Rig, broken: str
) -> None:
    sid = insert(rig.store, 1)
    if broken == "tree_error":
        rig.trees.error = StateError("unavailable")
    elif broken == "tree_gone":
        del rig.trees.views[tree_id(1)]
    else:
        rig.vaults.error = WorkspaceError("unknown_workspace")
    with pytest.raises(StartError) as caught:
        rig.service.spawn_guard(sid)
    assert caught.value.code == "bad_request"
    assert rig.service.spawn_guard(uid(999)) is None


@pytest.mark.parametrize(
    ("worker_mode", "default_mode", "read_only", "error", "allowed"),
    [
        ("auto", "manual", False, None, True),
        ("ask", "auto", False, None, True),
        ("off", "auto", False, None, True),
        ("ask", "manual", False, None, False),
        ("off", "default", False, None, False),
        ("auto", "auto", True, None, False),
        ("auto", "auto", False, StateError("busy"), False),
    ],
)
async def test_auto_allowed(
    rig: Rig,
    worker_mode: str,
    default_mode: str,
    read_only: bool,
    error: Exception | None,
    allowed: bool,
) -> None:
    sid = insert(rig.store, 1)
    rig.settings.worker_mode = worker_mode
    rig.settings.default_mode = default_mode
    rig.settings.read_only = read_only
    rig.settings.error = error
    launch = rig.service.spawn_guard(sid)
    assert isinstance(launch, WorkerLaunch) and launch.auto_allowed is allowed


async def test_a_worker_starts_on_its_projects_account_and_stays_on_its_own(rig: Rig) -> None:
    sid = await _idle(rig)
    assert set(rig.held_asked) == {(PROJECT, None)}
    rig.held_asked.clear()
    asked: list[str] = []
    rig.service.bind_hold(rig.hold, lambda: rig.stops, lambda chat: asked.append(chat))
    assert await rig.service.send(CALLER, sid, "more") == "sent"
    assert set(asked) == {sid} and rig.held_asked == []
