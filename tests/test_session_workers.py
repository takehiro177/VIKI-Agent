"""Worker chats at spawn (E3): every Claude process a worker row names starts with the worker's
hooks, `Launch.worker` and no VIKI Agent CLI key, whichever way it is made; a resolver that cannot
answer refuses the spawn rather than starting a possible worker without its hooks."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_codex_sessions import FakeCodex
from tests.conversations.test_session import FORK, watch
from tests.test_agent_grants import CRASH, TURN, Spawns
from viki_agent import session as session_module
from viki_agent.app.agent_grants import AgentGrants
from viki_agent.drivers.app_tools import AppTool, AppToolAnswer, AppToolCall, Ask
from viki_agent.drivers.base import StartError
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import ClaudeDriver, DriverConfig
from viki_agent.drivers.codex import chats
from viki_agent.messaging.bot_fence import FenceRoots, WriteFence
from viki_agent.session import (
    MSG_WORKER_AUTO_OFF,
    FolderLost,
    ReaderLaunch,
    SessionManager,
    WorkerLaunch,
)
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError

from replay import SID, Entry

CLI = Path("/synthetic/bin/viki-agent")
HANG_GUARD_S = 30


class Worker:
    """A real manager over a fake spawner, with a worker resolver that names `rows` as workers
    and a root resolver that puts every spawn in the worktree; both record their calls."""

    def __init__(
        self,
        tmp_path: Path,
        script: list[Entry],
        monkeypatch: pytest.MonkeyPatch,
        *,
        mode: str = "manual",
        auto_allowed: bool = True,
    ) -> None:
        self.spawns = Spawns(script)
        (tmp_path / "home" / "sessions").mkdir(parents=True, exist_ok=True)
        self.tree = tmp_path / "project-worktrees" / "tree"
        self.manager = SessionManager(
            config=DriverConfig(
                cli=("claude.exe",),
                vault=tmp_path / "vault",
                env={"PATH": "synthetic"},
                spawner=self.spawns,
                grace_s=0.05,
                poll_s=0.05,
                control_timeout_s=0.05,
            ),
            state=AppState(tmp_path / "state.json", Prefs(mode=mode, effort="low")),
            claude_home=tmp_path / "home",
        )
        self.grants = AgentGrants(CLI)
        self.manager.bind_agent_cli(self.grants)
        self.fence = WriteFence.for_worker(
            FenceRoots(
                cwd=self.tree, vault=tmp_path / "vault", app_memory=tmp_path / "data" / "bot-memory"
            )
        )
        self.rows = {SID}
        self.copy: Path | None = None  # what `rows` read instead of working in the tree
        self.auto_allowed = auto_allowed
        self.failure: BaseException | None = None
        self.calls: list[tuple[str, str]] = []
        self.launches: list[Launch] = []
        self.manager.bind_roots(self.root)
        self.manager.bind_workers(self.resolve)
        real = ClaudeDriver

        def record(launch: Launch, **kwargs: Any) -> ClaudeDriver:
            self.launches.append(launch)
            return real(launch, **kwargs)

        monkeypatch.setattr(session_module, "ClaudeDriver", record)

    async def resolve(self, session_id: str) -> WorkerLaunch | ReaderLaunch | None:
        self.calls.append(("worker", session_id))
        if self.failure is not None:
            raise self.failure
        if session_id not in self.rows:
            return None
        if self.copy is not None:
            return ReaderLaunch(self.copy, "manual")
        return WorkerLaunch(fence=self.fence, auto_allowed=self.auto_allowed)

    async def root(self, session_id: str) -> Path | None:
        self.calls.append(("root", session_id))
        return self.tree if session_id in self.rows else None


def _no_key(env: Mapping[str, str]) -> bool:
    return not any(name.upper().startswith("VIKI_AGENT_") for name in env)


def _is_worker(work: Worker, launch: Launch) -> bool:
    return (
        launch.worker
        and not launch.agent_cli
        and launch.hooks == work.fence.worker_hooks()
        and launch.cwd == work.tree
    )


@pytest.mark.parametrize("made_by", ["create", "open"])
async def test_a_worker_spawns_with_its_hooks_and_no_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, made_by: str
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    # agent_cli=True as the server's window reopen asks for it: a worker row overrides it.
    if made_by == "create":
        actor = work.manager.create(SID, agent_cli=True)
    else:
        actor = work.manager.open(SID, agent_cli=True)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    [launch] = work.launches
    assert _is_worker(work, launch)
    [env] = work.spawns.envs
    assert _no_key(env) and not work.grants._grants
    await actor.close()


async def test_the_resume_after_a_crash_is_a_worker_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, CRASH, monkeypatch)
    actor = work.manager.create(SID, agent_cli=True)
    seen = watch(actor)
    await actor.send("hello")
    await seen.until("error")
    await actor.send("again")  # the crash rebuilt the launch as a resume
    await seen.until("error", count=2)
    assert f"--resume={SID}" in work.spawns.argvs[1]
    assert len(work.launches) == 2 and all(_is_worker(work, launch) for launch in work.launches)
    assert all(_no_key(env) for env in work.spawns.envs) and not work.grants._grants
    assert work.calls.count(("worker", SID)) == 2


async def test_a_task_across_folders_reaches_a_worker_as_it_was_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An ordinary chat gets the list of its folders under each message, a worker by its launch."""
    work = Worker(tmp_path, TURN, monkeypatch)
    asked: list[str] = []

    async def context(session_id: str) -> str:
        asked.append(session_id)  # it also checks the folders, so it is asked for a worker too
        return "Selected projects for this conversation:"

    work.manager.bind_roots(work.root, context=context)
    for session_id in (SID, FORK):
        actor = work.manager.create(session_id)
        seen = watch(actor)
        assert await actor.send("hello")
        await seen.until("turn.done")
        await actor.close()
    sent = [
        frame["message"]["content"]
        for child in work.spawns.fake.children
        for frame in child.process.replayer.seen
        if frame.get("type") == "user"
    ]
    assert sent == ["hello", "hello\nSelected projects for this conversation:"]
    assert asked == [SID, FORK]


@pytest.mark.parametrize(
    ("agents", "keeps_first", "restarts"),
    [(False, False, True), (False, True, True), (True, True, False), (True, False, True)],
)
async def test_a_worker_gets_the_folders_as_they_are_at_each_message(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    agents: bool,
    keeps_first: bool,
    restarts: bool,
) -> None:
    """A process keeps those it started with, so new ones take a new process at the next message.
    One more folder waits for the background agents of the last process; a lost one does not."""
    work = Worker(tmp_path, [*TURN, *TURN[:1], *TURN[2:]], monkeypatch)
    first, second = tmp_path / "first", tmp_path / "second"

    def share(*folders: Path) -> None:
        roots = replace(work.fence.roots, beside=folders)
        work.fence = WriteFence.for_worker(roots)

    share(first)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    assert actor.started is not None and actor.started.additional_folders == [str(first)]
    share(*([first] if keeps_first else []), second)
    monkeypatch.setattr(type(actor), "agents", property(lambda _actor: int(agents)))
    assert await actor.send("again")
    await seen.until("turn.done", count=2)
    given = [[arg for arg in argv if arg.startswith("--add-dir=")] for argv in work.spawns.argvs]
    later = [f"--add-dir={path}" for path in (first, second)][0 if keeps_first else 1 :]
    assert given == [[f"--add-dir={first}"], *([later] if restarts else [])]
    await actor.close()


@pytest.mark.parametrize("lost", [True, False])
async def test_a_worker_that_lost_its_folder_ends_with_the_refused_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lost: bool
) -> None:
    """Its process, and any agent in it, could still change that folder. Another refusal, such as a
    busy store, leaves them."""
    work = Worker(tmp_path, [*TURN, *TURN[:1], *TURN[2:]], monkeypatch)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    work.failure = (FolderLost if lost else StartError)("bad_request", "Not now.")
    assert not await actor.send("again")
    assert (await seen.until("error"))["data"]["message"] == "Not now."
    assert actor.live is not lost
    work.failure = None
    assert await actor.send("again")
    await seen.until("turn.done", count=2)
    assert len(work.spawns.argvs) == (2 if lost else 1)
    await actor.close()


async def test_a_fork_of_a_worker_is_an_ordinary_chat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The fork's new id has no worker row, so it starts as the owner's ordinary chat, key
    included: the owner's own act, accepted in the design."""
    work = Worker(tmp_path, TURN, monkeypatch)
    actor = work.manager.fork(SID, FORK, agent_cli=True)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    [launch] = work.launches
    assert not launch.worker and launch.hooks is None and launch.agent_cli
    assert ("worker", FORK) in work.calls
    [env] = work.spawns.envs
    assert not _no_key(env) and len(work.grants._grants) == 1
    await actor.close()


async def test_the_worker_resolver_runs_before_the_root_resolver(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    assert work.calls == [("worker", SID), ("root", SID)]
    await actor.close()


async def test_auto_is_refused_when_workers_may_not_run_on_auto(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch, mode="auto", auto_allowed=False)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert not await actor.start()
    error = (await seen.until("error"))["data"]
    assert error["code"] == "bad_request" and error["message"] == MSG_WORKER_AUTO_OFF
    assert not work.launches and not work.spawns.envs and not actor.live
    # Once the chat has another mode, it starts.
    work.manager.app_state.remember(SID, mode="manual")
    assert await actor.send("hello")
    await seen.until("turn.done")
    assert len(work.launches) == 1 and _is_worker(work, work.launches[0])
    await actor.close()


async def test_auto_starts_when_workers_may_run_on_auto(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch, mode="auto", auto_allowed=True)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    assert len(work.launches) == 1 and _is_worker(work, work.launches[0])
    await actor.close()


@pytest.mark.parametrize("mode", ["auto", "manual"])
async def test_a_worker_that_runs_already_answers_to_the_rule_at_each_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    work = Worker(tmp_path, [*TURN, *TURN], monkeypatch, mode=mode)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    work.auto_allowed = False  # the setting or the asking chat left Auto
    assert await actor.send("hello") is (mode == "manual")
    if mode == "auto":
        assert (await seen.until("error"))["data"]["message"] == MSG_WORKER_AUTO_OFF
        assert actor.live and seen.types.count("user.message") == 1
        work.auto_allowed = True
        assert await actor.send("hello")
    await seen.until("turn.done", count=2)
    assert len(work.launches) == 1
    await actor.close()


async def test_an_ordinary_chat_that_runs_is_not_asked_about_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, [*TURN, *TURN], monkeypatch, mode="auto")
    work.rows = set()
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    assert await actor.send("hello")
    await seen.until("turn.done", count=2)
    assert work.calls.count(("worker", SID)) == 1
    await actor.close()


@pytest.mark.parametrize(
    ("failure", "code"),
    [
        (StartError("bad_request", "store busy, send again"), "bad_request"),
        (StateError("corrupt"), "internal"),
        (RuntimeError("synthetic resolver failure"), "internal"),
    ],
)
async def test_a_resolver_that_cannot_answer_refuses_and_spawns_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: Exception, code: str
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    work.failure = failure
    actor = work.manager.create(SID, agent_cli=True)
    seen = watch(actor)
    assert not await actor.start()
    assert (await seen.until("error"))["data"]["code"] == code
    assert not work.launches and not work.spawns.envs and not actor.live
    assert work.calls == [("worker", SID)]
    assert not work.grants._grants


async def test_a_running_worker_that_cannot_be_checked_gets_no_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, [*TURN, *TURN], monkeypatch)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    work.failure = StateError("corrupt")
    assert not await actor.send("go on")
    assert (await seen.until("error"))["data"]["code"] == "internal"
    work.failure = None
    assert await actor.send("go on")
    await seen.until("turn.done", count=2)
    assert len(work.launches) == 1
    await actor.close()


async def test_none_leaves_an_ordinary_chat_as_it_was_key_included(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    work.rows = set()
    actor = work.manager.create(SID, agent_cli=True)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    [launch] = work.launches
    assert launch == Launch(SID, agent_cli=True)
    assert launch.hooks is None and launch.cwd is None and not launch.worker
    [env] = work.spawns.envs
    assert not _no_key(env) and len(work.grants._grants) == 1
    await actor.close()


async def test_a_worker_resolver_bound_later_reaches_an_existing_actor(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    actor = work.manager.open(SID, agent_cli=True)
    seen = watch(actor)
    calls: list[str] = []

    async def later(session_id: str) -> WorkerLaunch | None:
        calls.append(session_id)
        return WorkerLaunch(fence=work.fence, auto_allowed=True)

    work.manager.bind_workers(later)
    assert await actor.send("hello")
    await seen.until("turn.done")
    assert calls == [SID] and ("worker", SID) not in work.calls
    assert _is_worker(work, work.launches[0]) and not work.grants._grants
    await actor.close()


def test_the_driver_issues_no_key_for_a_worker_launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A worker launch never carries agent_cli; even one that did gets no key."""
    work = Worker(tmp_path, TURN, monkeypatch)
    launch = Launch(SID, agent_cli=True, worker=True)
    issued: list[str] = []
    monkeypatch.setattr(work.grants, "issue", lambda session_id: issued.append(session_id))
    monkeypatch.setattr(session_module, "ClaudeDriver", lambda *_args, **_kwargs: None)
    work.manager._claude_driver(launch, Prefs(mode="manual", effort="low"), lambda _event: None)
    assert issued == []


async def test_a_worker_without_a_root_runs_where_its_fence_is_and_gets_no_other_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chat handed work by one that runs in the vault without a root record."""
    work = Worker(tmp_path, TURN, monkeypatch)

    async def nowhere(_session_id: str) -> Path | None:
        return None

    async def shared(_session_id: str) -> tuple[Path, ...]:
        return (tmp_path / "shared",)

    work.manager.bind_roots(nowhere, folders=shared)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    [launch] = work.launches
    assert _is_worker(work, launch) and launch.add_dirs == ()
    await actor.close()


async def test_a_reader_starts_in_its_copy_with_three_tools_at_every_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Whatever mode is stored and whatever the caller asks for: `manual`, no hook, no CLI key,
    none of the app's tools and no other folder."""

    async def shared(_session_id: str) -> tuple[Path, ...]:
        return (tmp_path / "shared",)

    work = Worker(tmp_path, CRASH, monkeypatch, mode="auto", auto_allowed=False)
    work.copy = tmp_path / "data" / "review-runs" / SID
    work.manager.bind_roots(work.root, folders=shared)
    source = Source()
    work.manager.bind_app_tools(source)
    actor = work.manager.create(SID, agent_cli=True)
    seen = watch(actor)
    await actor.send("hello")
    await seen.until("error")
    await actor.send("again")  # the crash rebuilt the launch as a resume
    await seen.until("error", count=2)
    read = Launch(SID, cwd=work.copy, read_only_tools=True, reader=True)
    assert work.launches == [read, replace(read, resume=True)]
    assert all(launch.hooks is None for launch in work.launches)
    for argv in work.spawns.argvs:
        assert "--tools=Read,Glob,Grep" in argv and "--strict-mcp-config" in argv
        assert argv[argv.index("--permission-mode") + 1] == "manual"
    assert all(_no_key(env) for env in work.spawns.envs) and not work.grants._grants
    assert source.asked == [] and work.calls == [("worker", SID)] * 2


async def test_a_reader_is_a_chat_like_any_other_and_no_run_of_the_apps_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    work.copy = tmp_path / "copy"
    own = work.manager.create("33333333-3333-4333-8333-333333333333", read_only_tools=True)
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    assert own.own_run and not actor.own_run
    await actor.close()


async def test_a_running_reader_is_asked_about_before_each_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, [*TURN, *TURN], monkeypatch)
    work.copy = tmp_path / "copy"
    actor = work.manager.create(SID)
    seen = watch(actor)
    assert await actor.send("hello")
    await seen.until("turn.done")
    work.copy = None  # the store now names a worker, which this process is not
    assert not await actor.send("hello")
    work.copy, work.failure = tmp_path / "copy", StateError("corrupt")
    assert not await actor.send("hello")
    work.failure = None
    assert seen.types.count("user.message") == 1
    assert await actor.send("hello")
    await seen.until("turn.done", count=2)
    assert len(work.launches) == 1 and work.calls.count(("worker", SID)) == 4
    await actor.close()


@pytest.mark.parametrize("running", [False, True])
async def test_a_stop_while_a_reader_waits_for_its_copy_sends_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, running: bool
) -> None:
    work = Worker(tmp_path, [*TURN, *TURN], monkeypatch)
    work.copy = tmp_path / "copy"
    actor = work.manager.create(SID)
    seen = watch(actor)
    if running:
        assert await actor.send("hello")
        await seen.until("turn.done")
    copying, copied = asyncio.Event(), asyncio.Event()

    async def slow(session_id: str) -> WorkerLaunch | ReaderLaunch | None:
        copying.set()
        await copied.wait()
        return await work.resolve(session_id)

    work.manager.bind_workers(slow)
    sending = asyncio.create_task(actor.send("hello"))
    async with asyncio.timeout(HANG_GUARD_S):
        await copying.wait()
        await actor.interrupt()
        copied.set()
        assert not await sending
    assert seen.types.count("user.message") == len(work.launches) == int(running)
    await actor.close()


class Source:
    """The app's own tools as the manager asks for them."""

    tools = (AppTool(name="hand_over", description="", schema={"type": "object"}),)

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.agents: list[str] = []

    async def refresh(self, session_id: str) -> None:
        self.asked.append("refresh")

    def for_chat(self, session_id: str, agent: str) -> Source:
        self.asked.append(session_id)
        self.agents.append(agent)
        return self

    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        raise AssertionError


async def test_only_an_ordinary_chat_gets_the_apps_own_tools(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    source = Source()
    work.manager.bind_app_tools(source)
    ordinary = "22222222-2222-4222-8222-222222222222"
    fork = "44444444-4444-4444-8444-444444444444"
    actors = [
        work.manager.create(SID, agent_cli=True),  # a worker
        work.manager.create("33333333-3333-4333-8333-333333333333"),  # without a CLI key
        work.manager.create(
            "55555555-5555-4555-8555-555555555555", read_only_tools=True, agent_cli=True
        ),
        work.manager.create(ordinary, agent_cli=True),
        work.manager.fork(ordinary, fork, agent_cli=True),
    ]
    for actor in actors:
        seen = watch(actor)
        assert await actor.send("hello")
        await seen.until("turn.done")
        await actor.close()
    assert source.asked == ["refresh", ordinary, "refresh", fork]
    assert source.agents == ["claude", "claude"]


async def test_a_codex_chat_gets_the_apps_own_tools_and_a_codex_worker_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = Worker(tmp_path, TURN, monkeypatch)
    source = Source()
    work.manager.bind_app_tools(source)
    given: list[object] = []

    class Codex(FakeCodex):
        def __init__(self, _exe: Path, _cwd: Path, **params: Any) -> None:
            given.append(params["app_tools"])
            thread, save = str(uuid.uuid4()), params["save_thread"]
            super().__init__(None, params["thread_id"], lambda _id: save(thread), params["emit"])

        async def send(self, text: str, /, *, resolve_skills: bool = True) -> None:
            await super().send(text)

    async def root(_session_id: str) -> Path:
        return work.tree

    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(chats, "CodexDriver", Codex)
    ordinary = "22222222-2222-4222-8222-222222222222"
    store = work.manager.app_state.store
    for session_id in (SID, ordinary):
        binding = store.create_provider_session(
            "codex", session_id, "scope", None, "2000-01-01", mode="ask"
        )
        for _ in range(2):  # a new thread, then the same one in the chat's next process
            actor = chats.open_codex(
                work.manager,
                binding,
                root=root,
                home=tmp_path / "codex",
                mode="ask",
                worker=session_id in work.rows,
            )
            seen = watch(actor)
            assert await actor.send("hello")
            await seen.until("turn.done")
            await work.manager.close(session_id)
    assert given == [None, None, source, source]
    assert source.asked == ["refresh", ordinary] * 2
    assert source.agents == ["codex", "codex"]
