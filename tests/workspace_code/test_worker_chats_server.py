"""Worker chats through `server.create_app` (E3 P12): the app binds the worker spawn check where
it binds the CLI keys, builds `WorkerChats` with its worktree service, binds its hold to
Decision's, and gives Decision and the agent surface the service.

A worker a chat starts through the agent route runs in its worktree with the worker hooks and no
key; reopening it as the window does (`manager.open(..., agent_cli=True)`) still gets no key and
keeps the hooks; an ordinary chat gets its key; Decision's Stop all ends the worker, and its
launcher and missions list it. Without the worker service a worker row's reopen is refused,
nothing spawns, and ordinary chats keep their keys; without the CLI binary (or the settings) the
check is bound all the same. A worker's fence and every Bot session's carry Claude Code's homes.

Real pieces: a committed repository registered and trusted, the vault active, the app's own store
and settings, and the real Claude driver against a fake spawner.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.conversations.test_codex_sessions import _mutate, _open
from tests.conversations.test_session import watch
from tests.test_codex_driver import THREAD, WORKSPACE, _start_result
from tests.test_server import BASE, BEARER, ORIGIN, TOKEN, authed
from tests.workspace_code.test_roots_server import (
    Folders,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
    needs_git,
)
from tests.workspace_code.test_worktree_card_server import READING, _vault_active
from viki_agent import server
from viki_agent.app.agent_grants import ENV_KEY
from viki_agent.app.diagnostics import Readiness
from viki_agent.app.settings import SettingsService
from viki_agent.catalog import Catalog
from viki_agent.code.projects import slug_candidates
from viki_agent.config import Config
from viki_agent.conversations import codex
from viki_agent.drivers.account import AccountStatus
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.drivers.codex import account as codex_account
from viki_agent.drivers.codex import chats
from viki_agent.drivers.codex.account import CodexAccount
from viki_agent.drivers.codex.transport import CodexRPC
from viki_agent.events import Event
from viki_agent.messaging.bot_fence import GUARD_MATCHER, MCP_MATCHER, WRITE_MATCHER, WriteFence
from viki_agent.messaging.bot_learning import BotLearning
from viki_agent.session import SessionManager, now_iso
from viki_agent.state import AppState, Prefs

from replay import FakeSpawner, init_frame, out, result_frame, user_in

HANG_GUARD_S = 30.0
TURN = [user_in(), out(init_frame()), out(result_frame())]
WINDOW = {**BEARER, "origin": ORIGIN}
WORKER_HOOKS = [WRITE_MATCHER, MCP_MATCHER, GUARD_MATCHER]


@dataclass
class Spawn:
    launch: Launch
    cwd: Path | None = None
    env: dict[str, str] = field(default_factory=dict[str, str])


@dataclass
class Built:
    app: Starlette
    manager: SessionManager
    settings: SettingsService
    spawns: list[Spawn]


def _build(folders: Folders, *, enable_codex: bool = False) -> Built:
    """One launch over the folders with settings and the agent surface; every chat runs the
    real Claude driver (`SessionManager._claude_driver`) against a fake spawner, and each spawn
    keeps its launch, cwd and environment."""
    data = folders.tmp_path / "data"
    state = AppState(data / "state.json", Prefs(mode="auto", effort="low"))
    (folders.tmp_path / "home").mkdir(exist_ok=True)  # the registrations' home holds the work home
    spaces = folders.spaces(state)
    cwd = spaces.resolve_active().cwd if spaces.selected_id() else folders.vault
    config = Config(vault=cwd, claude_home=folders.home, cli=Path("fake"), edge=None, data_dir=data)
    spawns: list[Spawn] = []
    fake = FakeSpawner(TURN)

    async def spawner(argv: Any, at: Path, env: Mapping[str, str]) -> Any:
        spawns[-1].cwd, spawns[-1].env = at, dict(env)
        return await fake(argv, at, env)

    def make(launch: Launch, prefs: Prefs, emit: Callable[[Event], None]) -> Any:
        spawns.append(Spawn(launch))
        return manager._claude_driver(launch, prefs, emit)  # pyright: ignore[reportPrivateUsage]

    manager = SessionManager(
        config=DriverConfig(
            cli=("claude.exe",),
            vault=cwd,
            env={"PATH": "synthetic"},
            spawner=spawner,
            grace_s=0.05,
            poll_s=0.05,
            control_timeout_s=0.05,
        ),
        state=state,
        claude_home=folders.home,
        make_driver=make,
    )
    settings = SettingsService(
        state.store, provider_defaults=lambda: Prefs(), on_chat_defaults=lambda _prefs: None
    )
    app = server.create_app(
        config=config,
        token=TOKEN,
        manager=manager,
        catalog=Catalog(folders.home, cwd),
        static_dir=None,
        workspaces=spaces,
        provider_accounts={"codex": CodexAccount(data)} if enable_codex else None,
        agent_cli=folders.tmp_path / "viki-agent",
        readiness=Readiness(
            config=config, launch_id=str(uuid.uuid4()), git_available=lambda: folders.git
        ),
        opener=lambda _url: None,
        settings=settings,
    )
    return Built(app, manager, settings, spawns)


@contextmanager
def running(built: Built) -> Iterator[TestClient]:
    with TestClient(built.app, base_url=BASE) as client:
        yield client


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


def _keyed(spawn: Spawn) -> bool:
    return ENV_KEY in spawn.env


def _worker_shaped(spawn: Spawn, tree: Path) -> None:
    """A worker's spawn: the worker launch with its three hook matchers, in its tree, no key."""
    launch = spawn.launch
    assert launch.worker and not launch.agent_cli
    assert launch.hooks is not None
    assert [matcher.matcher for matcher in launch.hooks["PreToolUse"]] == WORKER_HOOKS
    assert launch.cwd == tree and spawn.cwd == tree
    assert not _keyed(spawn)


@dataclass
class Worker:
    grant_id: str
    headers: dict[str, str]
    session_id: str
    tree: Path
    name: str


def _start_worker(
    client: TestClient,
    built: Built,
    folders: Folders,
    *,
    mode: str = "ask",
    signed_out: pytest.MonkeyPatch | None = None,
) -> Worker:
    """Make a worktree and start a worker in it with a plan reading so Decision allows it."""
    built.settings.patch(
        str(uuid.uuid4()), built.settings.read().document.revision, {"chat.worker_mode": mode}
    )
    observe = built.manager._config.observe_limits  # pyright: ignore[reportPrivateUsage]
    assert observe is not None
    observe(READING)
    grants = built.manager._agent_grants  # pyright: ignore[reportPrivateUsage]
    assert grants is not None
    grant = grants.issue(str(uuid.uuid4()))
    assert grant is not None
    headers = {"authorization": f"Bearer {grant.token}"}
    body = {
        "project": slug_candidates(_code_name(folders))[0],
        "name": "worker-tree",
        "from": None,
        "branch": None,
        "purpose": None,
        "card": None,
    }
    made = client.post(f"/api/agent/{grant.id}/worktrees", headers=headers, json=body)
    assert made.status_code == 201, made.text
    tree = made.json()["worktree"]
    assert tree["state"] == "ready", tree
    url = f"/api/agent/{grant.id}/chats"
    request = {"worktree": tree["worktree_id"], "message": "hello"}
    if signed_out is not None:

        async def unavailable(_login: CodexAccount) -> AccountStatus:
            return AccountStatus("signed_out")

        with signed_out.context() as patch:
            patch.setattr(CodexAccount, "status", unavailable)
            refused = client.post(url, headers=headers, json=request)
        assert refused.status_code == 409, refused.text
        assert refused.json()["error"]["code"] == "codex_unavailable"
        assert _get(client, url, headers)["chats"] == []
    started = client.post(url, headers=headers, json=request)
    assert started.status_code == 201, started.text
    session_id = started.json()["chat"]["session_id"]
    return Worker(grant.id, headers, session_id, Path(tree["path"]), tree["name"])


def _code_name(folders: Folders) -> str:
    spaces = folders.spaces(AppState(folders.tmp_path / "data" / "state.json", Prefs()))
    return spaces.get(folders.code_id, kind="code").name


def _turn(client: TestClient, built: Built, session_id: str, *, create: bool) -> None:
    """One turn of `session_id`, made as the window makes a new chat or reopens one."""

    async def turn() -> None:
        manager = built.manager
        if create:
            actor = manager.create(session_id, agent_cli=True)
        else:
            await manager.close(session_id)
            actor = manager.open(session_id, profile=False, agent_cli=True)
        seen = watch(actor)
        assert await actor.send("hello")
        await seen.until("turn.done")

    client.portal.call(turn)  # type: ignore[union-attr]


@needs_git
def test_a_worker_from_the_agent_route_runs_in_its_tree_with_hooks_and_no_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = _fake_user_home(tmp_path, monkeypatch)
    folders = _folders(tmp_path, git=True)
    _vault_active(folders)
    built = _build(folders)
    with running(built) as client:
        worker = _start_worker(client, built, folders)
        [spawn] = built.spawns
        assert spawn.launch.session_id == worker.session_id
        _worker_shaped(spawn, worker.tree)
    # Its fence and guard keep Claude Code's homes: the user's and the app's.
    assert _fence_of(spawn).roots.claude_homes == (
        user / ".claude",
        user / ".claude.json",
        folders.home,
    )


def _fake_user_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    user = tmp_path / "user"
    user.mkdir()
    monkeypatch.setenv("HOME", str(user))
    monkeypatch.setenv("USERPROFILE", str(user))
    return user


def _fence_of(spawn: Spawn) -> WriteFence:
    assert spawn.launch.hooks is not None
    fence = spawn.launch.hooks["PreToolUse"][0].hooks[0].__self__  # type: ignore[attr-defined]
    assert isinstance(fence, WriteFence)
    return fence


def test_bot_sessions_fences_keep_claude_codes_homes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The Bot side: every Bot session's fence comes from `BotLearning.fence`, built with the
    same homes."""
    user = _fake_user_home(tmp_path, monkeypatch)
    made: list[BotLearning] = []
    real_learning, real_create = server.BotLearning, server.create_app

    def learning(*args: Any, **kwargs: Any) -> BotLearning:
        made.append(real_learning(*args, **kwargs))
        return made[-1]

    def with_knowledge(**kwargs: Any) -> Starlette:
        return real_create(**kwargs, denied_roots=lambda: [])

    monkeypatch.setattr(server, "BotLearning", learning)
    monkeypatch.setattr(server, "create_app", with_knowledge)
    folders = _folders(tmp_path)
    _build(folders)
    [bots] = made
    assert bots.claude_homes == (user / ".claude", user / ".claude.json", folders.home)


@pytest.mark.parametrize("without", [("agent_cli",), ("agent_cli", "settings")])
def test_without_the_cli_a_worker_row_is_still_guarded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, without: tuple[str, ...]
) -> None:
    """No `viki-agent` binary (and maybe no settings): the worker check is bound all the same,
    so a worker row's reopen in stored auto mode spawns nothing, and an ordinary chat still
    spawns, with no key."""
    real = server.create_app

    def stripped(**kwargs: Any) -> Starlette:
        return real(**{**kwargs, **dict.fromkeys(without)})

    monkeypatch.setattr(server, "create_app", stripped)
    built = _build(_folders(tmp_path))
    worker = str(uuid.uuid4())
    with built.manager.app_state.store._connection(write=True) as connection:  # pyright: ignore[reportPrivateUsage]
        connection.execute(
            "INSERT INTO worker_chats (session_id,parent_session,worktree_id,vault_id,created_at,"
            "ended_at,ended_by) VALUES (?,?,?,?,?,NULL,NULL)",
            (worker, str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4()), now_iso()),
        )
    built.manager.app_state.remember(worker, new_session=True, mode="auto")
    with running(built) as client:

        async def reopen() -> dict[str, Any]:
            actor = built.manager.create(worker, agent_cli=True)
            seen = watch(actor)
            await actor.send("hello")
            return (await seen.until("error"))["data"]

        refused = client.portal.call(reopen)  # type: ignore[union-attr]
        assert built.spawns == []
        _turn(client, built, str(uuid.uuid4()), create=True)
    assert refused["code"] == "bad_request"
    [spawn] = built.spawns
    assert spawn.launch.session_id != worker and not _keyed(spawn)


@needs_git
def test_reopening_the_worker_as_the_window_does_gets_no_key_and_keeps_the_hooks(
    tmp_path: Path,
) -> None:
    folders = _folders(tmp_path, git=True)
    _vault_active(folders)
    built = _build(folders)
    with running(built) as client:
        worker = _start_worker(client, built, folders)
        _turn(client, built, worker.session_id, create=False)
        first, again = built.spawns
        assert again.launch.session_id == worker.session_id and again.launch.resume
        _worker_shaped(first, worker.tree)
        _worker_shaped(again, worker.tree)


def test_an_ordinary_chat_gets_its_key(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:
        _turn(client, built, str(uuid.uuid4()), create=True)
    [spawn] = built.spawns
    assert not spawn.launch.worker and spawn.launch.hooks is None
    assert _keyed(spawn)


@needs_git
def test_decisions_stop_all_ends_the_worker(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _vault_active(folders)
    built = _build(folders)
    with running(built) as client:
        worker = _start_worker(client, built, folders)
        stopped = client.post("/api/v2/decision/missions/stop", headers=WINDOW)
        assert stopped.status_code == 200, stopped.text
        [chat] = _get(client, f"/api/agent/{worker.grant_id}/chats", worker.headers)["chats"]
        workers = _get(client, "/api/v2/decision/missions", BEARER)["workers"]
    assert (chat["session_id"], chat["state"], chat["ended_by"]) == (
        worker.session_id,
        "ended",
        "owner",
    )
    assert workers == []


@needs_git
def test_decisions_launcher_and_missions_list_the_worker(tmp_path: Path) -> None:
    folders = _folders(tmp_path, git=True)
    _vault_active(folders)
    built = _build(folders)
    with running(built) as client:
        worker = _start_worker(client, built, folders)
        launcher = _get(client, "/api/v2/decision/launcher", BEARER)
        [listed] = _get(client, "/api/v2/decision/missions", BEARER)["workers"]
    assert worker.session_id in launcher["started"]
    assert (listed["session_id"], listed["worktree"]) == (worker.session_id, worker.name)
    assert listed["project"] == slug_candidates(_code_name(folders))[0]


def test_without_the_worker_service_a_worker_reopen_is_refused_and_chats_keep_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With no `WorkerChats` (no worktree service), the spawn check is the store's alone: a
    `worker_chats` row refuses its session's spawn, and every other chat keeps its key."""
    monkeypatch.setattr(server, "WorkerChats", lambda *_args, **_kwargs: None)
    folders = _folders(tmp_path)
    built = _build(folders)
    worker = str(uuid.uuid4())
    with built.manager.app_state.store._connection(write=True) as connection:  # pyright: ignore[reportPrivateUsage]
        connection.execute(
            "INSERT INTO worker_chats (session_id,parent_session,worktree_id,vault_id,created_at,"
            "ended_at,ended_by) VALUES (?,?,?,?,?,NULL,NULL)",
            (worker, str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4()), now_iso()),
        )
    with running(built) as client:

        async def reopen() -> dict[str, Any]:
            actor = built.manager.open(worker, profile=False, agent_cli=True)
            seen = watch(actor)
            await actor.send("hello")
            return (await seen.until("error"))["data"]

        refused = client.portal.call(reopen)  # type: ignore[union-attr]
        assert built.spawns == []
        _turn(client, built, str(uuid.uuid4()), create=True)
        grants = built.manager._agent_grants  # pyright: ignore[reportPrivateUsage]
        assert grants is not None
        grant = grants.issue(str(uuid.uuid4()))
        assert grant is not None
        listed = client.get(
            f"/api/agent/{grant.id}/chats", headers={"authorization": f"Bearer {grant.token}"}
        )
    assert refused["code"] == "bad_request"
    [spawn] = built.spawns
    assert spawn.launch.session_id != worker and _keyed(spawn)
    assert listed.status_code == 503, listed.text


@needs_git
@pytest.mark.parametrize(
    ("mode", "saved", "reviewer"), [("ask", "ask", "user"), ("auto", "auto_review", "auto_review")]
)
def test_codex_worker_stays_in_its_tree_on_read_reopen_and_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, saved: str, reviewer: str
) -> None:
    folders = _folders(tmp_path, git=True)
    _vault_active(folders)
    built = _build(folders, enable_codex=True)
    store = built.manager.app_state.store
    calls: list[tuple[str, dict[str, Any]]] = []

    async def fake_open(rpc: CodexRPC) -> None:
        rpc.version = "0.166.0"

    async def call(rpc: CodexRPC, method: str, params: dict[str, Any]) -> dict[str, Any]:
        calls.append((method, params))
        if method == "account/read":
            return {"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}
        if method == "model/list":
            return {"data": [{"model": "gpt-x"}]}
        if method == "thread/read":
            return {"thread": {"id": THREAD, "cwd": worker.tree.as_posix()}}
        if method in ("thread/start", "thread/resume"):
            return {
                **_start_result(Path(params["cwd"]), WORKSPACE),
                "approvalPolicy": "on-request",
                "approvalsReviewer": reviewer,
            }
        if method in ("mcpServerStatus/list", "thread/list"):
            return {"data": []}
        if method == "turn/start":
            notify = rpc._on_notification  # pyright: ignore[reportPrivateUsage]
            assert notify is not None
            turn = {"id": str(uuid.uuid4()), "status": "completed"}
            notify("turn/completed", {"threadId": THREAD, "turn": turn})
            return {"turn": turn}
        if method == "thread/turns/list":
            return {
                "data": [
                    {
                        "id": "turn",
                        "status": "completed",
                        "items": [{"id": "a", "type": "agentMessage", "text": "Worker result"}],
                    }
                ]
            }
        raise AssertionError(method)

    monkeypatch.setattr(chats, "find_codex_cli", lambda: Path("fake"))
    monkeypatch.setattr(codex, "find_cli", lambda: Path("fake"))
    monkeypatch.setattr(codex_account, "find_cli", lambda: Path("fake"))
    monkeypatch.setattr(CodexRPC, "open", fake_open)
    monkeypatch.setattr(CodexRPC, "active", property(lambda _rpc: True))
    monkeypatch.setattr(CodexRPC, "call", call)

    def change(**settings: str) -> None:
        built.settings.patch(str(uuid.uuid4()), built.settings.read().document.revision, settings)

    with running(built) as client:
        change(**{"chat.worker_agent": "codex"})
        worker = _start_worker(client, built, folders, mode=mode, signed_out=monkeypatch)
        sid = worker.session_id
        url = f"/api/agent/{worker.grant_id}/chats/{sid}"
        binding = store.provider_session(sid, "codex")
        assert binding and binding["rooted"] and binding["thread_id"] == THREAD
        assert not built.spawns
        assert [p["cwd"] for m, p in calls if m == "thread/start"] == [str(worker.tree)]
        change(**{"chat.worker_agent": "claude"})
        assert client.portal is not None
        client.portal.call(built.manager.close, sid)
        grants = built.manager._agent_grants  # pyright: ignore[reportPrivateUsage]
        assert grants is not None
        foreign = grants.issue(str(uuid.uuid4()))
        assert foreign is not None
        denied = client.get(
            f"/api/agent/{foreign.id}/chats/{sid}",
            headers={"authorization": f"Bearer {foreign.token}"},
        )
        assert denied.status_code == 404
        assert not any(method == "thread/turns/list" for method, _ in calls)
        read = _get(client, url, worker.headers)
        assert read["history"]["messages"] == [{"role": "assistant", "text": "Worker result"}]
        assert [p["threadId"] for m, p in calls if m == "thread/turns/list"] == [THREAD]
        sent = client.post(url + "/send", headers=worker.headers, json={"message": "Continue"})
        assert sent.status_code == 200, sent.text
        assert [p["threadId"] for m, p in calls if m == "thread/resume"] == [THREAD]
        turns = [p for m, p in calls if m == "turn/start"]
        assert len(turns) == 2
        assert all(p["cwd"] == str(worker.tree) and p["sandboxPolicy"] == WORKSPACE for p in turns)
        assert all(p["approvalsReviewer"] == reviewer for p in turns)
        assert turns[0]["input"][0]["text"].endswith("hello")
        assert turns[1]["input"][0]["text"].endswith("Continue")
        assert [m for m, p in calls].count("mcpServerStatus/list") == 2
        if mode == "auto":
            change(**{"chat.worker_mode": "ask"})
            refused = client.post(url + "/send", headers=worker.headers, json={"message": "Again"})
            assert refused.json()["error"]["code"] == "worker_mode_changed"
        stopped = client.post("/api/v2/decision/missions/stop", headers=WINDOW)
        assert stopped.status_code == 200
        assert _get(client, url, worker.headers)["chat"]["ended_by"] == "owner"
        client.portal.call(built.manager.close, sid)
        with authed(client) as ws:
            opened = _open(ws, sid, existing_only=True)
            assert opened["data"]["provider"] == "codex"
            assert opened["data"]["worker"] is True
            assert opened["data"]["mode"] == saved
            changed = _mutate(ws, opened, "session.set_mode", mode="full_access")
            assert changed[-1]["data"]["status"] == "rejected"
            if mode == "ask":
                # Same path, different owner. Reopening the worker must not bypass ownership.
                with store._connection(write=True) as connection:  # pyright: ignore[reportPrivateUsage]
                    connection.execute(
                        "UPDATE worktrees SET owner_session=? WHERE path=?",
                        (str(uuid.uuid4()), str(worker.tree)),
                    )
            # Auto was revoked above. Neither change may reach the native thread.
            retry = _mutate(ws, opened, "turn.send", text="Try again")
            assert retry[-1]["data"]["status"] == "rejected"
            assert [m for m, _ in calls].count("turn/start") == 2
        record = store.get(sid)
        assert record and record["mode"] == saved
        assert not built.spawns
