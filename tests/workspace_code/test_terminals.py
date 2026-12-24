"""The terminal service over the real root gate and removal guard: every refusal comes before any
start; a start hands `start` the roster's argv, the gate's cwd and the terminal environment; a
worktree is in use from a start's reservation to its terminal's close; a shell that exits stays
listed, `ended`, and is not started again; and shutdown ends every terminal.

No test starts a process: each service's `start` is a `Recorder` that answers a `FakePty`, which
the real `PtyPump` runs."""

from __future__ import annotations

import ast
import asyncio
import os
import sys
import threading
import uuid
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path

import pytest

import viki_agent
from tests.workspace_code.terminal_fixtures import (
    WORKTREE,
    _protected_bound,
    _untrusted,
    _vault,
    _worktree,
)
from tests.workspace_code.test_roots_server import (
    Built,
    Folders,
    _build,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _folders,
)
from viki_agent import winproc
from viki_agent.code import terminals
from viki_agent.code.session_roots import SessionRoots
from viki_agent.code.terminal_roster import AGENTS
from viki_agent.code.terminal_scan import PROBE_REPLY
from viki_agent.code.terminals import MAX_TERMINALS, TerminalError, TerminalService
from viki_agent.domain import PolicyKind

HANG_GUARD_S = 30.0
STAMP = "2026-11-28T00:00:00.000Z"
KILLED = -9
VERSION = "9.9.9"
LEAKED = "CLAUDECODE"


class FakePty:
    """Satisfies `PtyLike` for the real `PtyPump`: a shell that prints nothing and runs until it
    exits by itself (`exit`) or is ended (`terminate`). `calls` records each call that ends it."""

    pid = 4242

    def __init__(self) -> None:
        self.gone = threading.Event()
        self.released = threading.Event()
        self.code: int | None = None
        self.calls: list[str] = []

    def exit(self, code: int) -> None:
        self.code = code
        self.gone.set()

    def read(self, size: int = 65536) -> bytes:
        self.gone.wait()
        return b""

    def write(self, data: bytes) -> None:
        pass

    def resize(self, cols: int, rows: int) -> None:
        pass

    def nudge(self) -> None:
        pass

    def foreground_is_shell(self) -> bool:
        return True

    def wait(self, timeout: float | None) -> int | None:
        return self.code if self.gone.wait(timeout) else None

    def terminate(self) -> None:
        self.calls.append("terminate")
        if not self.gone.is_set():
            self.exit(KILLED)

    def release(self) -> None:
        self.calls.append("release")
        self.released.set()


class ProbingPty(FakePty):
    """A pty whose program prints one OSC 7501 probe, then nothing; `writes` is what was sent."""

    def __init__(self) -> None:
        super().__init__()
        self.writes: list[bytes] = []
        self.reads = 0
        self.second_read = threading.Event()

    def read(self, size: int = 65536) -> bytes:
        self.reads += 1
        if self.reads == 1:
            return b"a]7501;?b"
        self.second_read.set()
        return super().read(size)

    def write(self, data: bytes) -> None:
        self.writes.append(data)


@dataclass
class Start:
    argv: list[str]
    cwd: Path
    env: dict[str, str]
    size: tuple[int, int]
    pty: FakePty = field(default_factory=FakePty)


class Recorder:
    """The service's `start`: records every call and answers its `FakePty`. With `gate`, a call
    first waits for it; with `fail`, a call raises it instead."""

    def __init__(self) -> None:
        self.calls: list[Start] = []
        self.entered = threading.Event()
        self.gate: threading.Event | None = None
        self.fail: OSError | None = None
        self.make_pty: Callable[[], FakePty] = FakePty

    def __call__(
        self,
        argv: Sequence[str],
        *,
        cwd: str | os.PathLike[str],
        env: Mapping[str, str],
        cols: int,
        rows: int,
    ) -> FakePty:
        call = Start(list(argv), Path(cwd), dict(env), (cols, rows), self.make_pty())
        self.calls.append(call)
        self.entered.set()
        if self.gate is not None:
            assert self.gate.wait(HANG_GUARD_S)
        if self.fail is not None:
            raise self.fail
        return call.pty


@dataclass
class Rig:
    folders: Folders
    built: Built
    roots: SessionRoots
    started: Recorder
    programs: Path  # the one PATH entry the service searches
    service: TerminalService

    def install(self, command: str) -> Path:
        """A program file for `command` that `find_program` accepts on this OS."""
        program = self.programs / (f"{command}.cmd" if sys.platform == "win32" else command)
        program.write_text("synthetic\n", encoding="utf-8")
        program.chmod(0o755)
        return program

    async def start(
        self, worktree_id: str | None = None, agent: str = "shell", size: tuple[int, int] = (80, 24)
    ) -> str:
        return await self.service.start(self.folders.code_id, worktree_id, agent, *size)


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[Rig]:
    folders = _folders(tmp_path)
    built = _build(folders)
    roots = SessionRoots(
        built.state.store, built.spaces, exists=lambda _sid: False, actor=lambda _sid: None
    )
    started = Recorder()
    programs = tmp_path / "programs"
    programs.mkdir()
    service = TerminalService(
        built.state.store,
        built.spaces,
        roots,
        app_version=VERSION,
        start=started,
        path=lambda: str(programs),
    )
    state = Rig(folders, built, roots, started, programs, service)
    yield state
    if started.gate is not None:
        started.gate.set()
    await state.service.shutdown()
    for call in started.calls:  # no fake shell outlives its test, a failed one's included
        call.pty.gone.set()


async def _refused(rig: Rig, workspace_id: str, worktree_id: str | None, agent: str) -> str:
    """The code a start is refused with; nothing was started, listed or left reserved."""
    with pytest.raises(TerminalError) as refused:
        await rig.service.start(workspace_id, worktree_id, agent, 80, 24)
    assert rig.started.calls == [] and rig.service.rows() == []
    assert worktree_id is None or not rig.service.in_worktree(worktree_id)
    return refused.value.code


# --- starts ------------------------------------------------------------------------------------


async def test_a_shell_starts_in_the_folder_with_the_terminal_environment(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(LEAKED, "1")
    terminal_id = await rig.start(size=(100, 30))
    [call] = rig.started.calls
    assert call.argv == winproc.terminal_argv(None)
    assert call.cwd == rig.folders.display
    assert LEAKED not in call.env
    assert "NoDefaultCurrentDirectoryInExePath" not in call.env  # the Shell alone stays plain
    assert (call.env["TERM_PROGRAM"], call.env["TERM_PROGRAM_VERSION"]) == ("viki-agent", VERSION)
    assert call.size == (100, 30)
    [row] = rig.service.rows()
    assert (row.terminal_id, row.workspace_id, row.worktree_id) == (
        terminal_id,
        rig.folders.code_id,
        None,
    )
    assert (row.agent, row.label, row.cols, row.rows, row.ended) == (
        "shell",
        "Shell",
        100,
        30,
        False,
    )
    assert rig.service.get(terminal_id) is not None and rig.service.get(str(uuid.uuid4())) is None


async def test_only_an_agent_tab_answers_a_probe_its_program_prints(rig: Rig) -> None:
    rig.install("claude")
    rig.started.make_pty = ProbingPty
    await rig.start()  # a shell
    await rig.start(agent="claude")
    shell, agent = (call.pty for call in rig.started.calls)
    assert isinstance(shell, ProbingPty) and isinstance(agent, ProbingPty)
    for pty in (shell, agent):
        assert await asyncio.to_thread(pty.second_read.wait, HANG_GUARD_S)
    await asyncio.sleep(0.2)  # a wrongly queued reply would have been written by now
    assert shell.writes == []
    assert agent.writes == [PROBE_REPLY]


def _active_vault(rig: Rig, policy: PolicyKind) -> str:
    spaces = rig.folders.spaces(rig.built.state)
    [vault] = spaces.list()
    key = vault.workspace_id
    required = spaces.inspect_policy(key).acknowledgements_required
    if vault.policy != policy:
        spaces.set_policy(str(uuid.uuid4()), key, vault.policy_revision, policy, required)
    spaces.select(str(uuid.uuid4()), key, required)
    assert spaces.resolve_active().workspace.workspace_id == key
    rig.service = TerminalService(
        rig.built.state.store, spaces, rig.roots, start=rig.started, path=lambda: str(rig.programs)
    )
    return key


@pytest.mark.parametrize("policy", ["ordinary", "protected"])
@pytest.mark.parametrize("agent", ["shell", "copilot"])
async def test_terminal_starts_at_active_vault_root(
    rig: Rig, policy: PolicyKind, agent: str
) -> None:
    key = _active_vault(rig, policy)
    program = rig.install(agent) if agent != "shell" else None
    await rig.service.start(key, None, agent, 80, 24)
    [call] = rig.started.calls
    assert call.cwd == rig.folders.vault
    assert call.argv == winproc.terminal_argv(program)
    [row] = rig.service.rows()
    assert (row.workspace_id, row.worktree_id, row.agent) == (key, None, agent)


async def test_vault_terminal_refuses_readonly_and_worktrees(rig: Rig) -> None:
    key = _active_vault(rig, "existing_readonly")
    assert await _refused(rig, key, None, "shell") == "trust_required"
    _worktree(rig.built, rig.folders)
    assert await _refused(rig, key, WORKTREE, "shell") == "unknown_worktree"


async def test_replaced_vault_after_program_lookup_cannot_launch(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    key = _active_vault(rig, "protected")
    rig.install("copilot")
    find = terminals.find_program

    def replace_folder(commands: Sequence[str], path: str | None) -> Path | None:
        program = find(commands, path)
        rig.folders.vault.rename(rig.folders.vault.with_name("original"))
        rig.folders.vault.mkdir()
        return program

    monkeypatch.setattr(terminals, "find_program", replace_folder)
    assert await _refused(rig, key, None, "copilot") == "root_unavailable"


async def test_an_agent_runs_its_program_from_path_in_the_worktree(rig: Rig) -> None:
    program = rig.install("claude")
    path = _worktree(rig.built, rig.folders)
    terminal_id = await rig.start(WORKTREE, "claude")
    [call] = rig.started.calls
    assert call.argv == winproc.terminal_argv(program)
    assert call.cwd == path
    # An agent's npm shim must not find a `node` in the project (terminal_roster.terminal_env).
    assert (call.env.get("NoDefaultCurrentDirectoryInExePath") == "1") is (sys.platform == "win32")
    [row] = rig.service.rows()
    assert (row.terminal_id, row.worktree_id, row.agent, row.label) == (
        terminal_id,
        WORKTREE,
        "claude",
        "Claude Code",
    )


async def test_a_requester_that_leaves_does_not_cancel_the_start(rig: Rig) -> None:
    rig.started.gate = threading.Event()
    listed = asyncio.Event()
    rig.service.subscribe(listed.set)
    request = asyncio.create_task(rig.start())
    assert await asyncio.to_thread(rig.started.entered.wait, HANG_GUARD_S)
    request.cancel()
    with pytest.raises(asyncio.CancelledError):
        await request
    rig.started.gate.set()
    async with asyncio.timeout(HANG_GUARD_S):
        await listed.wait()
    [row] = rig.service.rows()
    assert not row.ended and len(rig.started.calls) == 1


async def test_agents_lists_the_installed_ones_first_each_group_in_roster_order(rig: Rig) -> None:
    rig.install("gemini")
    rig.install("codex")
    found = [agent for agent in AGENTS if agent.id in ("codex", "gemini")]
    missing = [agent for agent in AGENTS if agent not in found]
    assert await rig.service.agents() == [
        {"id": agent.id, "label": agent.label, "url": agent.url, "installed": agent in found}
        for agent in [*found, *missing]
    ]


async def test_rows_are_ordered_by_creation_then_id(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    stamps = iter(["2026-11-28T00:00:02.000Z", *["2026-11-28T00:00:01.000Z"] * 2])
    monkeypatch.setattr(terminals, "now_iso", lambda: next(stamps))
    late, *same = [await rig.start() for _ in range(3)]
    assert [row.terminal_id for row in rig.service.rows()] == [*sorted(same), late]


async def test_each_change_bumps_the_revision_once_and_tells_each_subscriber(rig: Rig) -> None:
    told: list[int] = []
    remove = rig.service.subscribe(lambda: told.append(rig.service.revision))
    terminal_id = await rig.start()
    assert told == [1]
    await rig.service.close(terminal_id)
    revision = rig.service.revision
    await rig.service.close(terminal_id)  # an unknown id now: nothing ends, nothing changes
    assert told == list(range(1, revision + 1)) and rig.service.revision == revision > 1
    remove()
    await rig.start()
    assert len(told) == revision


async def test_the_service_names_the_windows_build_on_windows_only(rig: Rig) -> None:
    assert uuid.UUID(rig.service.generation).version == 4
    if sys.platform == "win32":
        assert rig.service.windows_build == sys.getwindowsversion().build
    else:
        assert rig.service.windows_build is None


# --- refusals ----------------------------------------------------------------------------------


async def test_off_the_supported_platforms_a_start_is_refused_first(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(terminals, "TERMINALS_SUPPORTED", False)
    assert not rig.service.supported()
    assert await _refused(rig, str(uuid.uuid4()), None, "nope") == "unsupported_platform"


def _unknown(_built: Built, _short: Path) -> str:
    return str(uuid.uuid4())


@pytest.mark.parametrize(
    ("make", "code"),
    [
        (_untrusted, "trust_required"),
        (_protected_bound, "trust_required"),
        (_vault, "unknown_workspace"),
        (_unknown, "unknown_workspace"),
    ],
    ids=["untrusted", "protected-bound", "vault", "unknown"],
)
async def test_a_workspace_the_gate_refuses_starts_nothing(
    rig: Rig, make: Callable[[Built, Path], str], code: str
) -> None:
    workspace_id = make(rig.built, rig.folders.vault.parent)
    assert await _refused(rig, workspace_id, None, "shell") == code


@pytest.mark.parametrize("state", ["removing", "kept", "removed", "missing"])
async def test_a_worktree_that_is_not_ready_starts_nothing(rig: Rig, state: str) -> None:
    path = _worktree(rig.built, rig.folders, "ready" if state == "missing" else state)
    if state == "missing":  # a ready row whose folder is gone
        path.rmdir()
    assert await _refused(rig, rig.folders.code_id, WORKTREE, "shell") == "worktree_not_ready"


async def test_an_unknown_worktree_starts_nothing(rig: Rig) -> None:
    assert await _refused(rig, rig.folders.code_id, WORKTREE, "shell") == "unknown_worktree"


async def test_a_worktree_a_removal_holds_starts_nothing(rig: Rig) -> None:
    _worktree(rig.built, rig.folders)
    rig.roots.block(WORKTREE)
    assert await _refused(rig, rig.folders.code_id, WORKTREE, "shell") == "worktree_not_ready"


@pytest.mark.parametrize(
    ("agent", "code"), [("nope", "unknown_agent"), ("codex", "agent_not_found")]
)
async def test_an_unknown_or_missing_agent_starts_nothing(rig: Rig, agent: str, code: str) -> None:
    rig.install("claude")  # another agent's program is on PATH
    assert await _refused(rig, rig.folders.code_id, None, agent) == code


async def test_the_gate_runs_again_right_before_the_shell_starts(rig: Rig) -> None:
    rig.install("claude")
    _worktree(rig.built, rig.folders)

    def path() -> str:  # read between the two gates, as the worktree's removal begins
        rig.built.state.store.update_worktree_state(WORKTREE, "ready", "removing", STAMP)
        return str(rig.programs)

    service = TerminalService(
        rig.built.state.store, rig.built.spaces, rig.roots, start=rig.started, path=path
    )
    with pytest.raises(TerminalError) as refused:
        await service.start(rig.folders.code_id, WORKTREE, "claude", 80, 24)
    assert refused.value.code == "worktree_not_ready"
    assert rig.started.calls == [] and not service.in_worktree(WORKTREE)


async def test_an_argv_the_shell_cannot_take_starts_nothing(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(_program: Path | None) -> list[str]:
        raise ValueError("an argv PowerShell cannot take as literals")

    monkeypatch.setattr(winproc, "terminal_argv", refuse)
    assert await _refused(rig, rig.folders.code_id, None, "shell") == "unsupported_path"


async def test_a_shell_that_is_missing_answers_start_failed_and_starts_nothing(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    def missing(_program: Path | None) -> list[str]:
        raise FileNotFoundError("powershell.exe")

    monkeypatch.setattr(winproc, "terminal_argv", missing)
    assert await _refused(rig, rig.folders.code_id, None, "shell") == "start_failed"


async def test_a_start_past_the_limit_is_refused_counting_the_starts_under_way(rig: Rig) -> None:
    for _ in range(MAX_TERMINALS - 1):
        await rig.start()
    rig.started.entered.clear()
    rig.started.gate = threading.Event()
    starting = asyncio.create_task(rig.start())  # the last place, reserved while its shell starts
    assert await asyncio.to_thread(rig.started.entered.wait, HANG_GUARD_S)
    with pytest.raises(TerminalError) as refused:
        await rig.start()
    assert refused.value.code == "terminal_limit"
    rig.started.gate.set()
    await starting
    assert len(rig.started.calls) == len(rig.service.rows()) == MAX_TERMINALS


async def test_a_shell_that_cannot_start_answers_start_failed_and_drops_its_reservation(
    rig: Rig,
) -> None:
    _worktree(rig.built, rig.folders)
    rig.started.fail = OSError("synthetic start failure")
    with pytest.raises(TerminalError) as refused:
        await rig.start(WORKTREE)
    assert refused.value.code == "start_failed"
    assert len(rig.started.calls) == 1 and rig.service.rows() == []
    assert not rig.service.in_worktree(WORKTREE)


# --- lifecycle ---------------------------------------------------------------------------------


async def test_the_worktree_is_in_use_from_the_reservation_to_the_close(rig: Rig) -> None:
    _worktree(rig.built, rig.folders)
    rig.started.gate = threading.Event()
    assert not rig.service.in_worktree(WORKTREE)
    starting = asyncio.create_task(rig.start(WORKTREE))
    assert await asyncio.to_thread(rig.started.entered.wait, HANG_GUARD_S)
    assert rig.service.in_worktree(WORKTREE) and rig.service.rows() == []  # reserved, unlisted
    rig.started.gate.set()
    terminal_id = await starting
    assert rig.service.in_worktree(WORKTREE)
    await rig.service.close(terminal_id)
    assert not rig.service.in_worktree(WORKTREE)
    assert rig.service.rows() == [] and rig.service.get(terminal_id) is None
    [call] = rig.started.calls
    assert call.pty.calls[-1] == "release"


async def test_a_shell_that_exits_stays_listed_ended_and_is_not_started_again(rig: Rig) -> None:
    terminal_id = await rig.start()
    ended = asyncio.Event()

    def check() -> None:
        if any(row.ended for row in rig.service.rows()):
            ended.set()

    rig.service.subscribe(check)
    [call] = rig.started.calls
    call.pty.exit(3)
    async with asyncio.timeout(HANG_GUARD_S):
        await ended.wait()
    assert await asyncio.to_thread(call.pty.released.wait, HANG_GUARD_S)
    [row] = rig.service.rows()
    assert (row.terminal_id, row.ended, row.exit_code) == (terminal_id, True, 3)
    assert rig.service.get(terminal_id) is not None and len(rig.started.calls) == 1


async def test_shutdown_ends_every_terminal_and_refuses_later_starts(rig: Rig) -> None:
    _worktree(rig.built, rig.folders)
    rig.install("claude")
    await rig.start()
    await rig.start(WORKTREE, "claude")
    await rig.service.shutdown()
    assert [row.ended for row in rig.service.rows()] == [True, True]
    assert [call.pty.calls[-1] for call in rig.started.calls] == ["release", "release"]
    with pytest.raises(TerminalError) as refused:
        await rig.start()
    assert refused.value.code == "unavailable"
    assert len(rig.started.calls) == 2


class FailingPty(FakePty):
    """A shell whose end raises, as a failing `os.close` or a closed executor can."""

    def terminate(self) -> None:
        self.calls.append("terminate")
        raise OSError(5, "synthetic I/O error")


async def test_shutdown_survives_one_failing_terminal_and_ends_the_rest(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    made = iter([FailingPty(), FakePty()])
    rig.started.make_pty = lambda: next(made)
    await rig.start()
    await rig.start()
    await rig.service.shutdown()  # returns, so the server's cleanup goes on
    assert rig.started.calls[1].pty.calls[-1] == "release"
    assert "OSError" in caplog.text and "synthetic I/O error" not in caplog.text


async def test_in_workspace_is_true_from_the_reservation_to_the_close(rig: Rig) -> None:
    _worktree(rig.built, rig.folders)
    code_id = rig.folders.code_id
    rig.started.gate = threading.Event()
    assert not rig.service.in_workspace(code_id)
    starting = asyncio.create_task(rig.start(WORKTREE))  # in a worktree of the project
    assert await asyncio.to_thread(rig.started.entered.wait, HANG_GUARD_S)
    assert rig.service.in_workspace(code_id) and rig.service.rows() == []  # reserved, unlisted
    rig.started.gate.set()
    terminal_id = await starting
    assert rig.service.in_workspace(code_id)
    assert not rig.service.in_workspace("88888888-8888-4888-8888-888888888888")
    await rig.service.close(terminal_id)
    assert not rig.service.in_workspace(code_id)


async def test_an_ended_terminal_does_not_hold_the_project(rig: Rig) -> None:
    terminal_id = await rig.start()
    [call] = rig.started.calls
    code_id = rig.folders.code_id
    call.pty.exit(0)
    assert await asyncio.to_thread(call.pty.released.wait, HANG_GUARD_S)
    async with asyncio.timeout(HANG_GUARD_S):
        while not rig.service.rows()[0].ended:
            await asyncio.sleep(0.01)
    assert not rig.service.in_workspace(code_id)  # nothing runs; the tab is still listed
    await rig.service.close(terminal_id)


async def test_a_start_under_way_at_shutdown_ends_its_own_shell(rig: Rig) -> None:
    rig.started.gate = threading.Event()
    starting = asyncio.create_task(rig.start())
    assert await asyncio.to_thread(rig.started.entered.wait, HANG_GUARD_S)
    # Queued before the gate opens, so shutdown's first step runs before the start resumes.
    stopping = asyncio.create_task(rig.service.shutdown())
    rig.started.gate.set()
    await stopping
    [call] = rig.started.calls
    assert starting.done()  # shutdown waited for the start, and for the shell it ended
    assert call.pty.calls == ["terminate", "release"] and rig.service.rows() == []
    with pytest.raises(TerminalError) as refused:
        await starting
    assert refused.value.code == "unavailable"


# --- what the modules hold ---------------------------------------------------------------------


def test_only_winproc_and_the_terminal_service_name_start_pty() -> None:
    src = Path(viki_agent.__file__).parents[1]
    naming = {
        path.relative_to(src).as_posix()
        for path in src.rglob("*.py")
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if (isinstance(node, ast.Name) and node.id == "start_pty")
        or (isinstance(node, ast.Attribute) and node.attr == "start_pty")
        or (
            isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.alias)
            and node.name == "start_pty"
        )
    }
    assert naming == {"viki_agent/winproc.py", "viki_agent/code/terminals.py"}
