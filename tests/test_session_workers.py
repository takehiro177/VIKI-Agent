"""Worker chats at spawn (E3): every Claude process a worker row names starts with the worker's
hooks, `Launch.worker` and no VIKI Agent CLI key, whichever way it is made; a resolver that cannot
answer refuses the spawn rather than starting a possible worker without its hooks."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_session import FORK, watch
from tests.test_agent_grants import CRASH, TURN, Spawns
from viki_agent import session as session_module
from viki_agent.app.agent_grants import AgentGrants
from viki_agent.drivers.base import StartError
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import ClaudeDriver, DriverConfig
from viki_agent.messaging.bot_fence import FenceRoots, WriteFence
from viki_agent.session import MSG_WORKER_AUTO_OFF, SessionManager, WorkerLaunch
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError

from replay import SID, Entry

CLI = Path("/synthetic/bin/viki-agent")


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

    async def resolve(self, session_id: str) -> WorkerLaunch | None:
        self.calls.append(("worker", session_id))
        if self.failure is not None:
            raise self.failure
        if session_id not in self.rows:
            return None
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
    assert work.calls.count(("worker", SID)) == 2  # asked again at every spawn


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
    assert work.calls == [("worker", SID)]  # nothing else was asked
    assert not work.grants._grants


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
