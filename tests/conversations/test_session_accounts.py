"""Which Claude account a chat's process starts on: the account reaches claude only as
`CLAUDE_CONFIG_DIR` in that process's environment, a new chat takes its choice, then its
folder's pick, then the default, a resumed chat or a fork the home holding its transcript, and an
account that is gone refuses the start with nothing spawned."""

from __future__ import annotations

import tempfile
import threading
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.test_catalog import _assistant, _user, _write
from tests.test_driver_reports import initialize
from tests.test_server import BASE, BEARER, ORIGIN, TOKEN, EchoDriver
from tests.test_server_v2 import connected, subscribe
from viki_agent import server
from viki_agent.accounts import ACCOUNT_REFUSALS, MSG_ACCOUNT_GONE, ClaudeAccounts
from viki_agent.app.diagnostics import ProviderChecks, Readiness
from viki_agent.catalog import Catalog, project_dir
from viki_agent.config import Config
from viki_agent.drivers.base import StartError
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import ClaudeDriver, DriverConfig
from viki_agent.events import Error, ErrorCode, Event, SessionStarted
from viki_agent.session import MAX_CHOSEN_ACCOUNTS, SessionManager, now_iso
from viki_agent.state import AppState, Prefs

from replay import SID, FakeSpawner

WORK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
GONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
FOLDER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
WRITE = {**BEARER, "Origin": ORIGIN}
HANG_GUARD_S = 30


def ident() -> str:
    return str(uuid.uuid4())


async def test_the_account_reaches_the_process_only_as_claude_config_dir(tmp_path: Path) -> None:
    """The same argv either way; the default account's process gets the environment unchanged."""
    spawner = FakeSpawner(initialize())
    envs: list[dict[str, str]] = []
    argvs: list[list[str]] = []

    async def capture(argv: Any, cwd: Path, env: Any) -> Any:
        argvs.append(list(argv))
        envs.append(dict(env))
        return await spawner(argv, cwd, env)

    config = DriverConfig(
        cli=("claude.exe",),
        vault=tmp_path,
        env={"PATH": "synthetic"},
        spawner=capture,
        grace_s=0.01,
        poll_s=0.01,
        control_timeout_s=0.05,
    )
    work = tmp_path / "claude-work"
    for launch in (Launch(SID, claude_config_dir=str(work)), Launch(SID)):
        driver = ClaudeDriver(
            launch, mode="default", effort="high", model=None, config=config, emit=lambda _e: None
        )
        try:
            await driver.open()
        finally:
            await driver.close()
    assert envs == [{"PATH": "synthetic", "CLAUDE_CONFIG_DIR": str(work)}, {"PATH": "synthetic"}]
    assert argvs[0] == argvs[1]


@dataclass
class Stack:
    app: Starlette
    manager: SessionManager
    state: AppState
    vault: Path
    home: Path
    work: Path
    picks: dict[str, str]
    spawned: list[Launch]


def _stack(tmp_path: Path) -> Stack:
    # A short folder: a transcript's path repeats the vault's path, which must stay under
    # Windows MAX_PATH even beneath pytest's default basetemp.
    short = Path(tempfile.mkdtemp(dir=tmp_path.parent, prefix="a"))
    vault, home, work = short / "vault", short / "home", short / "claude-work"
    vault.mkdir()
    for folder in (home, work):
        (folder / "sessions").mkdir(parents=True)
    state = AppState(tmp_path / "data" / "state.json", Prefs(mode="auto", effort="low"))
    spawned: list[Launch] = []

    def make_driver(launch: Launch, _prefs: Prefs, emit: Callable[[Event], None]) -> EchoDriver:
        spawned.append(launch)
        return EchoDriver(launch, emit)

    manager = SessionManager(
        config=DriverConfig(cli=("fake",), vault=vault, env={}),
        state=state,
        claude_home=home,
        make_driver=make_driver,
    )
    picks: dict[str, str] = {}
    accounts = ClaudeAccounts(
        home, [{"id": WORK, "label": "Work", "folder": str(work)}], picks=lambda: picks
    )
    config = Config(
        vault=vault, claude_home=home, cli=Path("fake"), edge=None, data_dir=tmp_path / "data"
    )
    readiness = Readiness(config=config, launch_id=ident(), git_available=lambda: False)
    app = server.create_app(
        config=config,
        token=TOKEN,
        manager=manager,
        catalog=Catalog(home, vault, accounts.extra_homes),
        static_dir=None,
        readiness=readiness,
        checks=ProviderChecks(readiness=readiness, cli_version=str, git_version=str),
        diagnostics_document=dict,
        accounts=accounts,
    )
    return Stack(app, manager, state, vault, home, work, picks, spawned)


def _transcript(folder: Path, session_id: str) -> None:
    user = ident()
    _write(folder, session_id, [_user(user, None, "hello", 1), _assistant(ident(), user, "hi", 2)])


def _errors(stack: Stack, session_id: str) -> list[str]:
    actor = stack.manager.get(session_id)
    assert actor is not None
    return [e["data"]["message"] for e in actor.events_after(0) if e["type"] == "error"]


async def test_a_new_chat_runs_on_its_chosen_account(tmp_path: Path) -> None:
    stack = _stack(tmp_path)
    chosen, plain = ident(), ident()
    stack.manager.choose_account(chosen, WORK)
    assert await stack.manager.create(chosen).start()
    assert await stack.manager.create(plain).start()
    assert [launch.claude_config_dir for launch in stack.spawned] == [str(stack.work), None]


async def test_a_new_chat_in_a_picked_folder_runs_on_that_account(tmp_path: Path) -> None:
    stack = _stack(tmp_path)
    session_id = ident()
    stack.state.store.put_session_root(
        {
            "session_id": session_id,
            "workspace_id": FOLDER,
            "worktree_id": None,
            "display_root": str(tmp_path / "code"),
            "created_at": now_iso(),
        }
    )
    stack.picks[f"workspace:{FOLDER}"] = WORK
    assert await stack.manager.create(session_id).start()
    assert stack.spawned[-1].claude_config_dir == str(stack.work)


async def test_an_account_that_is_gone_refuses_the_start_and_spawns_nothing(
    tmp_path: Path,
) -> None:
    stack = _stack(tmp_path)
    chosen = ident()
    stack.manager.choose_account(chosen, GONE)
    assert not await stack.manager.create(chosen).start()
    assert _errors(stack, chosen) == [MSG_ACCOUNT_GONE]
    stack.picks[f"workspace:{FOLDER}"] = GONE
    picked = ident()
    stack.state.store.put_session_root(
        {
            "session_id": picked,
            "workspace_id": FOLDER,
            "worktree_id": None,
            "display_root": str(tmp_path / "code"),
            "created_at": now_iso(),
        }
    )
    assert not await stack.manager.create(picked).start()
    assert _errors(stack, picked) == [MSG_ACCOUNT_GONE]
    assert stack.spawned == []


def _last_error(stack: Stack, session_id: str) -> dict[str, Any]:
    """The chat's error as sent, which the snapshot a reload or a second window reads repeats."""
    actor = stack.manager.get(session_id)
    assert actor is not None
    sent = [e["data"] for e in actor.events_after(0) if e["type"] == "error"][-1]
    assert actor._stream.snapshot()["state"]["error"] == sent
    return sent


@pytest.mark.parametrize("code", ["not_logged_in", "billing", "crashed"])
async def test_a_refused_start_names_the_extra_account_it_is_about(
    tmp_path: Path, code: ErrorCode
) -> None:
    class Refused(EchoDriver):
        async def open(self) -> SessionStarted:
            raise StartError(code, "The default account's words.")

    stack = _stack(tmp_path)
    stack.manager._make_driver = lambda launch, _prefs, emit: Refused(launch, emit)
    resumed, chosen, forked, plain = ident(), ident(), ident(), ident()
    _transcript(project_dir(stack.work, stack.vault), resumed)
    stack.manager.choose_account(chosen, WORK)
    assert not await stack.manager.create(chosen).start()
    assert not await stack.manager.open(resumed).start()
    assert not await stack.manager.fork(resumed, forked).start()
    assert not await stack.manager.create(plain).start()

    default = {
        "code": code,
        "message": "The default account's words.",
        "recoverable": code != "billing",
    }
    assert _last_error(stack, plain) == default
    words = ACCOUNT_REFUSALS.get(code)
    extra = (
        default
        if words is None
        else default | {"message": words.format(label="Work"), "account": WORK}
    )
    assert [_last_error(stack, each) for each in (chosen, resumed, forked)] == [extra] * 3


async def test_a_sign_out_in_the_middle_of_a_chat_names_its_extra_account(tmp_path: Path) -> None:
    stack = _stack(tmp_path)
    emits: list[Callable[[Event], None]] = []

    def make(launch: Launch, _prefs: Prefs, emit: Callable[[Event], None]) -> EchoDriver:
        emits.append(emit)
        return EchoDriver(launch, emit)

    stack.manager._make_driver = make
    chosen, plain = ident(), ident()
    stack.manager.choose_account(chosen, WORK)
    for session_id in (chosen, plain):
        assert await stack.manager.create(session_id).start()
        emits[-1](Error(code="not_logged_in", message="Signed out.", recoverable=True))
    assert _last_error(stack, chosen)["account"] == WORK
    assert "account" not in _last_error(stack, plain)


async def test_a_resumed_chat_and_a_fork_run_on_the_home_holding_the_transcript(
    tmp_path: Path,
) -> None:
    stack = _stack(tmp_path)
    second, first = ident(), ident()
    _transcript(project_dir(stack.work, stack.vault), second)
    _transcript(project_dir(stack.home, stack.vault), first)
    # A pick for the chat's folder does not move an existing transcript's chat.
    stack.picks[f"workspace:{FOLDER}"] = WORK
    assert await stack.manager.open(second).start()
    assert await stack.manager.open(first).start()
    assert await stack.manager.fork(second, ident()).start()
    assert [(launch.resume, launch.claude_config_dir) for launch in stack.spawned] == [
        (True, str(stack.work)),
        (True, None),
        (False, str(stack.work)),
    ]


@contextmanager
def _client(stack: Stack) -> Iterator[TestClient]:
    with TestClient(stack.app, base_url=BASE) as client:
        yield client


def test_the_new_chat_route_takes_an_account_and_refuses_an_unknown_one(tmp_path: Path) -> None:
    stack = _stack(tmp_path)
    new, other = ident(), ident()
    with _client(stack) as client, connected(client) as (ws, _):
        unknown = client.patch(
            f"/api/v2/sessions/{other}/prefs", json={"claude_account": GONE}, headers=WRITE
        )
        assert unknown.status_code == 400
        assert unknown.json()["error"]["fields"] == {"claude_account": "unknown_account"}
        bad = client.patch(
            f"/api/v2/sessions/{other}/prefs", json={"claude_account": 3}, headers=WRITE
        )
        assert (bad.status_code, bad.json()["error"]["code"]) == (400, "invalid_input")
        chosen = client.patch(
            f"/api/v2/sessions/{new}/prefs",
            json={"claude_account": WORK, "effort": "max"},
            headers=WRITE,
        )
        assert (chosen.status_code, chosen.json()) == (200, {"model": None, "effort": "max"})
        subscribe(ws, new)  # session.open: create, register, start
        assert [launch.claude_config_dir for launch in stack.spawned] == [str(stack.work)]
        again = client.patch(
            f"/api/v2/sessions/{new}/prefs", json={"claude_account": "default"}, headers=WRITE
        )
        assert (again.status_code, again.json()["error"]["code"]) == (409, "session_exists")


def test_invalid_preferences_leave_the_first_spawn_on_the_last_accepted_account(
    tmp_path: Path,
) -> None:
    stack = _stack(tmp_path)
    plain, chosen = ident(), ident()
    with _client(stack) as client, connected(client) as (ws, _):
        saved = client.patch(
            f"/api/v2/sessions/{chosen}/prefs", json={"claude_account": WORK}, headers=WRITE
        )
        assert saved.status_code == 200
        for session_id, changes in (
            (plain, {"claude_account": WORK, "model": ""}),
            (chosen, {"claude_account": "default", "effort": "invalid"}),
        ):
            refused = client.patch(
                f"/api/v2/sessions/{session_id}/prefs", json=changes, headers=WRITE
            )
            assert (refused.status_code, refused.json()["error"]["code"]) == (400, "invalid_input")
            assert not stack.state.ours(session_id)
            subscribe(ws, session_id)
        assert [launch.claude_config_dir for launch in stack.spawned] == [None, str(stack.work)]


def test_inherit_clears_only_this_chat_override_and_uses_the_folder_pick(tmp_path: Path) -> None:
    stack = _stack(tmp_path)
    reset, other = ident(), ident()
    stack.picks[f"workspace:{FOLDER}"] = WORK
    with _client(stack) as client, connected(client) as (ws, _):
        for session_id in (reset, other):
            stack.state.store.put_session_root(
                {
                    "session_id": session_id,
                    "workspace_id": FOLDER,
                    "worktree_id": None,
                    "display_root": str(tmp_path / "code"),
                    "created_at": now_iso(),
                }
            )
            response = client.patch(
                f"/api/v2/sessions/{session_id}/prefs",
                json={"claude_account": "default"},
                headers=WRITE,
            )
            assert response.status_code == 200
        response = client.patch(
            f"/api/v2/sessions/{reset}/prefs", json={"claude_account": "inherit"}, headers=WRITE
        )
        assert response.status_code == 200
        subscribe(ws, reset)
        subscribe(ws, other)
        assert [launch.claude_config_dir for launch in stack.spawned] == [str(stack.work), None]


def test_a_retry_cannot_overtake_an_account_save_still_running_after_a_timeout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = _stack(tmp_path)
    session_id = ident()
    path = f"/api/v2/sessions/{session_id}/prefs"
    entered, release = threading.Event(), threading.Event()
    prefs = stack.state.prefs

    def slow_read(key: str) -> Prefs:
        entered.set()
        assert release.wait(HANG_GUARD_S)
        return prefs(key)

    monkeypatch.setattr(stack.state, "prefs", slow_read)
    retry = {"claude_account": "inherit", "effort": "max"}
    with _client(stack) as client, connected(client) as (ws, _), ThreadPoolExecutor(1) as pool:
        first = pool.submit(client.patch, path, json={"claude_account": WORK}, headers=WRITE)
        try:
            assert entered.wait(HANG_GUARD_S)
            busy = client.patch(path, json=retry, headers=WRITE)
            assert busy.status_code == 429
            assert busy.json()["error"]["code"] == "overloaded"
        finally:
            release.set()
        assert first.result(HANG_GUARD_S).status_code == 200
        assert client.patch(path, json=retry, headers=WRITE).status_code == 200
        subscribe(ws, session_id)
        assert [launch.claude_config_dir for launch in stack.spawned] == [None]


def test_the_agent_library_shows_a_run_from_an_extra_account(tmp_path: Path) -> None:
    stack = _stack(tmp_path)
    agents = stack.vault / ".claude" / "agents"
    agents.mkdir(parents=True)
    (agents / "curator.md").write_text("---\nname: curator\n---\n", encoding="utf-8")
    runs = project_dir(stack.work, stack.vault) / ident() / "subagents"
    runs.mkdir(parents=True)
    (runs / "a.meta.json").write_text('{"agentType": "curator"}', encoding="utf-8")
    with _client(stack) as client:
        (curator,) = client.get("/api/rails", headers=BEARER).json()["agents"]
    assert curator["name"] == "curator" and curator["last_run"]


def test_the_capabilities_list_the_accounts_without_paths(tmp_path: Path) -> None:
    """Listed with the provider's readiness, where the shell already reads sign-in state."""
    stack = _stack(tmp_path)
    with _client(stack) as client:
        response = client.get("/api/v2/capabilities", headers=BEARER)
    assert response.status_code == 200
    assert response.json()["provider"]["claude"]["accounts"] == [
        {"id": "default", "label": None, "folder_exists": True},
        {"id": WORK, "label": "Work", "folder_exists": True},
    ]
    assert "claude-work" not in response.text


async def test_choices_for_chats_never_opened_are_held_up_to_their_cap(tmp_path: Path) -> None:
    stack = _stack(tmp_path)
    ids = [ident() for _ in range(MAX_CHOSEN_ACCOUNTS + 1)]
    for session_id in ids:
        stack.manager.choose_account(session_id, WORK)
    assert await stack.manager.create(ids[0]).start()
    assert await stack.manager.create(ids[-1]).start()
    assert [launch.claude_config_dir for launch in stack.spawned] == [None, str(stack.work)]
