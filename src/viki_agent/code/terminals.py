"""The in-window terminals (Terminals): each one starts through the root gate and the removal
guard, at most `MAX_TERMINALS` are held in this process, and each ends on its close or at
shutdown.

A start checks the active vault or trusted project, looks up its program, then, on the
event loop in one step with no await between, reads `SessionRoots.blocked` and reserves its place,
so a worktree removal and a start cannot both pass. A second thread step runs the gate again,
whose answer is the shell's cwd, and starts the argv `winproc.terminal_argv` builds through
`winproc.start_pty`; from then on `terminal_live.LiveTerminal` owns the pty. A shell that exits
leaves its terminal listed, `ended`, until it is closed: nothing here starts one again. A log
line names the operation and the exception type, never a path, a command or terminal content.
"""

from __future__ import annotations

import asyncio
import functools
import logging
import os
import sys
import uuid
from collections.abc import Awaitable, Callable
from pathlib import Path

from viki_agent import winproc
from viki_agent.code.code_checks import CodeRunError, trusted_root
from viki_agent.code.session_roots import SessionRoots
from viki_agent.code.terminal_live import LiveTerminal, TerminalInfo, TerminalRow
from viki_agent.code.terminal_pump import PtyLike, PtyPump
from viki_agent.code.terminal_roster import (
    SHELL_ID,
    Agent,
    by_id,
    find_program,
    installed,
    terminal_env,
)
from viki_agent.session import now_iso
from viki_agent.storage import SessionStore, StateError
from viki_agent.workspaces import WorkspaceError, WorkspaceService

MAX_TERMINALS = 16
SETTLE_WAIT_S = 5.0
TERMINALS_SUPPORTED = sys.platform in {"win32", "darwin", "linux"}  # read at call time
_SHELL_LABEL = "Shell"  # the shell alone, as the launcher names it

_LOGGER = logging.getLogger(__name__)


class TerminalError(Exception):
    """A refused terminal request; `code` is the one `terminal.refused` carries."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _discard(pty: PtyLike) -> None:
    """End a shell that no `LiveTerminal` owns. Both calls can block (on POSIX, `terminate` waits
    for the shell), so this runs in a thread."""
    pty.terminate()
    pty.release()


class TerminalService:
    """The terminals of this server process. Touched only on the event loop; its blocking steps
    run in threads."""

    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        roots: SessionRoots,
        *,
        app_version: str = "",
        start: Callable[..., PtyLike] | None = None,
        path: Callable[[], str | None] = lambda: os.environ.get("PATH"),
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._roots = roots
        self._app_version = app_version
        self._start = start  # None: winproc.start_pty, looked up at call time
        self._path = path
        self.generation = str(uuid.uuid4())
        self.revision = 0  # +1 on every change, so a reconnected window's list is never older
        self.windows_build: int | None = None
        if sys.platform == "win32":
            self.windows_build = sys.getwindowsversion().build
        self._terminals: dict[str, LiveTerminal] = {}
        # A starting terminal's id to its project and worktree.
        self._reserved: dict[str, tuple[str, str | None]] = {}
        self._opening: set[asyncio.Task[str]] = set()
        self._subscribers: list[Callable[[], None]] = []
        self._closing = False

    def supported(self) -> bool:
        return TERMINALS_SUPPORTED

    async def start(
        self, workspace_id: str, worktree_id: str | None, agent: str, cols: int, rows: int
    ) -> str:
        """The new terminal's id, or TerminalError. The start runs in a task of its own, so a
        requester that leaves does not cancel it midway: the terminal still starts and is
        listed."""
        task = asyncio.create_task(self._open(workspace_id, worktree_id, agent, cols, rows))
        self._opening.add(task)
        task.add_done_callback(self._opened)
        return await asyncio.shield(task)

    def _opened(self, task: asyncio.Task[str]) -> None:
        self._opening.discard(task)
        if not task.cancelled():
            task.exception()  # retrieved, so a refusal whose requester left logs nothing

    async def _open(
        self, workspace_id: str, worktree_id: str | None, agent_id: str, cols: int, rows: int
    ) -> str:
        if not self.supported():
            raise TerminalError("unsupported_platform")
        agent = by_id(agent_id)
        if agent is None and agent_id != SHELL_ID:
            raise TerminalError("unknown_agent")
        program = await asyncio.to_thread(self._prepare, workspace_id, worktree_id, agent)
        # No await from here to the reservation: a removal's block and this test cannot interleave.
        if self._closing:
            raise TerminalError("unavailable")
        if len(self._terminals) + len(self._reserved) >= MAX_TERMINALS:
            raise TerminalError("terminal_limit")
        if worktree_id is not None and self._roots.blocked(worktree_id):
            raise TerminalError("worktree_not_ready")
        terminal_id = str(uuid.uuid4())
        self._reserved[terminal_id] = (workspace_id, worktree_id)
        try:
            pty = await asyncio.to_thread(
                self._launch, workspace_id, worktree_id, program, cols, rows
            )
            try:
                if self._closing:  # shutdown began while the shell started
                    raise TerminalError("unavailable")
                label = _SHELL_LABEL if agent is None else agent.label
                info = TerminalInfo(
                    terminal_id, workspace_id, worktree_id, agent_id, label, now_iso()
                )
                terminal = LiveTerminal(
                    info,
                    pty,
                    loop=asyncio.get_running_loop(),
                    cols=cols,
                    rows=rows,
                    on_change=self._changed,
                    pump=functools.partial(PtyPump, agent=agent is not None),
                )
                terminal.start()
            except BaseException:
                await asyncio.to_thread(_discard, pty)  # end the shell this failed start made
                raise
            self._terminals[terminal_id] = terminal
        finally:
            del self._reserved[terminal_id]
        self._changed()
        return terminal_id

    def _prepare(
        self, workspace_id: str, worktree_id: str | None, agent: Agent | None
    ) -> Path | None:
        """Gate the request, then find the agent's program on PATH; None for the shell alone."""
        self._root(workspace_id, worktree_id)
        if agent is None:
            return None
        program = find_program(agent.commands, self._path())
        if program is None:
            raise TerminalError("agent_not_found")
        return program

    def _launch(
        self,
        workspace_id: str,
        worktree_id: str | None,
        program: Path | None,
        cols: int,
        rows: int,
    ) -> PtyLike:
        # Trust, the root or the worktree can change after the first gate, so the gate runs
        # again and the shell starts in its answer.
        cwd = self._root(workspace_id, worktree_id)
        try:
            argv = winproc.terminal_argv(program)
        except ValueError:
            raise TerminalError("unsupported_path") from None
        except OSError:  # the shell itself is missing (no powershell.exe)
            raise TerminalError("start_failed") from None
        start = self._start or winproc.start_pty
        env = terminal_env(os.environ, version=self._app_version, agent=program is not None)
        try:
            return start(argv, cwd=cwd, env=env, cols=cols, rows=rows)
        except OSError:
            raise TerminalError("start_failed") from None

    def _root(self, workspace_id: str, worktree_id: str | None) -> Path:
        # A terminal runs with the user's permissions. Its vault exception does not
        # extend to saved checks, previews or any other consumer of trusted_root.
        try:
            active = self._workspaces.resolve_active()
            if workspace_id != active.workspace.workspace_id:
                return trusted_root(self._store, self._workspaces, workspace_id, worktree_id)
            if active.chat_only or not active.workspace.persistent:
                raise TerminalError("unknown_workspace")
            if worktree_id is not None:
                raise TerminalError("unknown_worktree")
            current = self._workspaces.get(workspace_id, kind="vault")
            if current.bootstrap == "pending" or current.policy not in ("ordinary", "protected"):
                raise TerminalError("trust_required")
            if (
                current.root != active.workspace.root
                or active.cwd != Path(current.root.display)
                or self._workspaces.current_root(current) != current.root
            ):
                raise TerminalError("root_unavailable")
            return active.cwd
        except CodeRunError as error:
            raise TerminalError(error.code) from None
        except WorkspaceError, StateError:
            raise TerminalError("root_unavailable") from None

    async def agents(self) -> list[dict[str, str | bool]]:
        """Every roster agent as `terminal.agents` lists it: those found on PATH first, each
        group in `AGENTS` order. The PATH scan runs in a thread."""
        found = await asyncio.to_thread(installed, self._path())
        found.sort(key=lambda pair: pair[1] is None)  # stable: each group keeps its order
        return [
            {
                "id": agent.id,
                "label": agent.label,
                "url": agent.url,
                "installed": program is not None,
            }
            for agent, program in found
        ]

    def rows(self) -> list[TerminalRow]:
        """Every terminal's row, by `created_at`, then id."""
        return sorted(
            (terminal.row() for terminal in self._terminals.values()),
            key=lambda row: (row.created_at, row.terminal_id),
        )

    def get(self, terminal_id: str) -> LiveTerminal | None:
        return self._terminals.get(terminal_id)

    def subscribe(self, fn: Callable[[], None]) -> Callable[[], None]:
        """Call `fn()` after every change to the list. The returned `remove` stops it; safe to
        call more than once."""
        self._subscribers.append(fn)

        def remove() -> None:
            if fn in self._subscribers:
                self._subscribers.remove(fn)

        return remove

    def has_live_work(self) -> bool:
        return bool(self._opening or self._terminals)

    def in_worktree(self, worktree_id: str) -> bool:
        """Whether a terminal uses the worktree: from its start's reservation to its close."""
        return any(reserved[1] == worktree_id for reserved in self._reserved.values()) or any(
            terminal.row().worktree_id == worktree_id for terminal in self._terminals.values()
        )

    def in_workspace(self, workspace_id: str) -> bool:
        """Whether a terminal belongs to the project, in its main folder or any of its
        worktrees, from its start's reservation until its shell ends: the removal guard's
        `WorkspaceService.add_live_check` asks it. An ended terminal still listed runs nothing."""
        return any(reserved[0] == workspace_id for reserved in self._reserved.values()) or any(
            row.workspace_id == workspace_id and not row.ended
            for row in (terminal.row() for terminal in self._terminals.values())
        )

    def _changed(self) -> None:
        self.revision += 1
        for fn in list(self._subscribers):
            fn()

    async def close(self, terminal_id: str) -> None:
        """End the terminal, waiting at most SETTLE_WAIT_S, then forget it; an unknown id does
        nothing."""
        terminal = self._terminals.get(terminal_id)
        if terminal is None:
            return
        try:
            async with asyncio.timeout(SETTLE_WAIT_S):
                await terminal.end()
        except TimeoutError as exc:
            _LOGGER.warning("terminal: close failed (%s)", type(exc).__name__)
        finally:
            if self._terminals.pop(terminal_id, None) is not None:
                self._changed()

    async def shutdown(self) -> None:
        """Refuse every later start, then end every terminal and wait for the starts under way,
        each of which ends its own shell, all at once and at most SETTLE_WAIT_S in total."""
        self._closing = True
        waits: list[Awaitable[object]] = [terminal.end() for terminal in self._terminals.values()]
        if self._opening:
            waits.append(asyncio.wait(list(self._opening)))
        try:
            async with asyncio.timeout(SETTLE_WAIT_S):
                results = await asyncio.gather(*waits, return_exceptions=True)
        except TimeoutError as exc:
            _LOGGER.warning("terminals: shutdown failed (%s)", type(exc).__name__)
            return
        for result in results:  # one terminal's failure must not skip the server's cleanup
            if isinstance(result, BaseException):
                _LOGGER.warning("terminals: shutdown failed (%s)", type(result).__name__)
