r"""The write fence: PreToolUse hooks every Bot-bound session runs with (ADR-089).

Claude Code calls four hooks of the app's before a Bot session's tool runs, through the SDK's
initialize request, so they hold in every permission mode a Bot runs in:

- The taint hook (`TAINT_MATCHER`) records a session as tainted (`bot_taint`) before its first
  WebFetch or WebSearch call runs, and lets the call go on to its permission card.
- The fence hook (`WRITE_MATCHER`) refuses a Write, Edit, MultiEdit or NotebookEdit whose target
  is Bot memory (`<vault>/bot-memory/`, `<data>/bot-memory/`), the owner's memory records
  (`<vault>/memory/`) or anything else in the app's data folder (`<data>`, the Bot memory area's
  parent) but `<data>/session-tmp/`, where each Claude process's own temp folder is made, and
  Claude Code's own homes (`FenceRoots.claude_homes`), in any
  session (but an untainted Bot's own session's plan file, `<slug>-of-<session id>.md` or
  `<slug>-of-<session id>-agent-<name>.md` directly in a home folder's `plans` subfolder, where
  Claude Code puts it, may be written by Write, Edit or MultiEdit; the id is the one the hook
  input carries, never the path's, and a plan file without the id suffix is refused; a worker
  chat has no such exception), and, in a tainted one, also the vault's learned memory
  (`system/memory/`), anything under a `.claude`, `.agents` or `.codex` folder (from which Claude
  Code and Codex load settings, rules and skills) and an instruction file (`CLAUDE.md`,
  `CLAUDE.local.md`, `AGENTS.md`, `AGENTS.override.md`, `GEMINI.md`) at any depth.
- A session with a card run the app started (`card_runs.GUARDED_KINDS`: a task, check, fix or
  routine row, bound at any time) is refused those same tainted places without being marked
  (`MSG_CARD_RUN`), a read the fence makes at each write and keeps once it is true; taint's own
  message wins when both hold, and the plan-file exception depends on taint only. A read that
  fails refuses the write (`MSG_FAILED`).
- The MCP gate (`MCP_MATCHER`) refuses a call to an MCP server the owner turned off for this Bot
  (`bots.mcp_off`, read at every call), or to any server from the owner's Claude Code while the
  Bot's group switch is off. The session's own app servers (`viki_<name>`) are never gated. A
  call it lets go on (an own server's included) is recorded as `mcp` taint first, exactly as the
  taint hook records a web call; a refused call never reaches a server and records nothing. So
  each MCP call gets one decision, from one read of the switches.
- The push guard (`GUARD_MATCHER`, every tool) reads the string `command` of any tool that has one
  (Bash, PowerShell, Monitor, an MCP shell) and refuses a command that pushes or changes anything
  on GitHub (`push_guard.push_reason`) or names Bot memory, the owner's memory records, learned
  memory, a `.claude` folder, an instruction file, the app's data folder outside `session-tmp`,
  one of Claude Code's homes or, in a tainted session (or one whose taint can't be read), an
  `.agents` or `.codex` folder (`shell_paths.vault_reason`, a relative name read against the
  hook's `cwd`). A card run alone does not close those two to the shell. A
  call with no `command` is not its concern. It checks in a thread, off the event loop. Like the
  others it answers only nothing or a refusal, and a check that fails, or runs past
  `GUARD_DEADLINE_S`, refuses.

A worker chat (a chat VIKI started in a worktree it made) runs three of these, from
`WriteFence.for_worker(roots)`'s `worker_hooks()`, `roots.cwd` being its worktree:

- the fence hook with the worker rule: besides what it refuses in every session, a Write, Edit,
  MultiEdit or NotebookEdit lands only inside the worktree or `<data>/session-tmp/`
  (`MSG_WORKER_WRITE` elsewhere), and never on a `.git` file or folder below the worktree
  (`MSG_WORKER_GIT`), since Git config and hooks run with the environment of whoever runs Git
  there next, VIKI's key included. Taint plays no part: the tree's own instruction files and
  agent folders are ordinary work there, and a worker has no taint hook;
- the MCP gate with every server off and no own server, so it refuses every MCP call
  (`MSG_WORKER_MCP`);
- the shell guard, as for a Bot but without its rule on pushes and GitHub (`push_reason`), as a
  worker has the rights of the chat that asked: the vault's places, the data folder and Claude
  Code's homes, read from the command's text, while the worktree's own agent folders and
  instruction files stay ordinary work.

A path is compared after resolving links and with letter case folded. On Windows, that
comparison alone is not enough, two ways:

- For a file that does not yet exist, `realpath` keeps a literal spelling NTFS would rewrite on
  creation (an alternate-data-stream name such as `CLAUDE.local.md::$DATA`, or a trailing dot or
  space such as `CLAUDE.md.`), which can land on a rule's exact name without ever spelling it.
- A vault root is always a plain drive-letter path, so a target spelled with a `\\?\`, `\\.\`,
  UNC (`\\server\share\...`) or `\\?\UNC\...` prefix never starts with a root's own spelling,
  however deep underneath the root `realpath` actually resolves it.

So, on Windows, any target whose raw or resolved path has such a component, or such a drive, is
refused outright, rule or not.

A target is also judged as Claude Code may expand it: without whitespace at either end, with a
leading `~` as the user's home folder and, on Windows, with a leading Git Bash drive path
(`/c/...`) as `C:\...`. Each reading is judged on its own and the call goes on only when all of
them are allowed, so the fence does not depend on Claude Code having normalised the path.

A hook that fails refuses the write rather than let it through. The fence hook sees only the
file tools; a shell command that writes a file is read by the guard, from its text only
(`push_guard.py` says what that cannot see).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import unicodedata
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import Any, cast

from anyio import fail_after
from anyio.to_thread import run_sync
from claude_agent_sdk import HookContext, HookInput, HookJSONOutput, HookMatcher
from claude_agent_sdk.types import HookEvent

from viki_agent.app.settings import McpOff
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.roster import PROVIDER_HOMES
from viki_agent.messaging.bot_taint import reads_mcp_resource, taint_source
from viki_agent.messaging.push_guard import MSG_GUARD_FAILED, command_of, push_reason
from viki_agent.messaging.shell_paths import SESSION_TMP, folder_reason, vault_reason

log = logging.getLogger(__name__)

WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
WRITE_MATCHER = "Write|Edit|MultiEdit|NotebookEdit"
# The tools that may write a plan file in a Claude home's `plans` folder.
PLAN_TOOLS = frozenset({"Write", "Edit", "MultiEdit"})
TAINT_MATCHER = "WebFetch|WebSearch"
MCP_MATCHER = "mcp__.*|.*McpResource.*"  # the second as `reads_mcp_resource`
# Every tool: Claude Code runs a hook whose matcher is empty, `*` or `.*` for any tool name, and
# the guard reads whichever tool carries a string `command` (Bash, PowerShell, Monitor, an MCP
# shell, a tool not yet invented), so no name list can leave one out.
GUARD_MATCHER = ".*"
# The settings store can be busy for a moment while the app writes it; a read that fails this
# many times in a row refuses the call.
MCP_READS = 3
# Seconds the push guard's check may take in its thread before the call is refused: well under
# the SDK's 60-second hook timeout.
GUARD_DEADLINE_S = 20.0
INSTRUCTION_NAMES = frozenset(
    {"claude.md", "claude.local.md", "agents.md", "agents.override.md", "gemini.md"}
)
# The folders Codex loads settings, rules and skills from, and every provider's beside them. Codex
# reads its skills through the shell, so the shell rule keeps its folders only in a tainted session.
CODEX_FOLDERS = frozenset({".agents", CODEX.home})
AGENT_FOLDERS = CODEX_FOLDERS | PROVIDER_HOMES

MSG_BOT_MEMORY = (
    "VIKI Agent keeps Bot memory itself, so Bots don't write memory files. Say in your reply "
    "what should be remembered; VIKI Agent asks the owner before it keeps anything."
)
MSG_RECORDS = (
    "memory/ holds the owner's approved memory records. Only VIKI Agent writes them, after the "
    "owner approves."
)
MSG_DATA_WRITE = (
    "Bots can't write in VIKI Agent's data folder. Say in your reply what should change."
)
MSG_CLAUDE_HOME_WRITE = (
    "Bots and worker chats can't write in Claude Code's own folders: ~/.claude, ~/.claude.json "
    "or a Claude account's folder. Say in your reply what should change."
)
MSG_TAINTED = (
    "This session read web or MCP content, so it can't change instruction, skill or memory "
    "files. Ask the owner to make this change."
)
MSG_CARD_RUN = (
    "This session works a Kanban card VIKI Agent started, so it can't change instruction, skill, "
    "settings or memory files. Say in your reply what should change; the owner makes it."
)
MSG_CHECK_HELD = "The Verifier is checking this card. Wait until the check ends to edit it."
MSG_CHECK_NOTE = "A Verifier checking a vault card can edit only that card."
MSG_SPELLING = (
    "VIKI Agent refuses this path spelling: a stream name, a trailing dot or space, or a "
    "\\\\?\\, device or network path. Use the plain path."
)
MSG_FAILED = "VIKI Agent couldn't check this write, so it was refused. Try again."
MSG_MCP_ALL = "The owner turned off the servers from their Claude Code for this Bot."
MSG_MCP_NAME_SERVER = "Name the server: some servers are off for this Bot."
MSG_MCP_FAILED = "VIKI Agent couldn't check this MCP call, so it was refused. Try again."
MSG_WORKER_WRITE = (
    "A worker chat writes only inside its own worktree. Say in your reply what should change "
    "anywhere else."
)
MSG_WORKER_GIT = (
    "A worker chat's file tools don't write Git's own files (a .git folder or file). Use git "
    "commands for your commits, and say in your reply what else should change."
)
MSG_WORKER_MCP = "Worker chats run without MCP servers. Say in your reply what you need from one."
# A worker's MCP gate: every server off, and no own server to spare.
WORKER_MCP_OFF = McpOff(all=True, names=frozenset())


def msg_mcp_off(name: str) -> str:
    return (
        f"The owner turned off the MCP server '{name}' for this Bot. Don't call its tools; if "
        "you need it, say so in your reply."
    )


@dataclass(frozen=True)
class FenceRoots:
    """Where a Bot session runs and the folders the fence keeps: its working folder (the vault),
    the vault, and the app's own Bot memory area (`<data>/bot-memory`), whose parent is the app's
    data folder. `claude_homes` are Claude Code's own homes (`claude_code_homes`), kept apart
    from the vault's places, so a worktree's own agent folders and instruction files stay
    writable. `beside` are the other folders a worker may write: those of the chat that handed it
    the work."""

    cwd: Path
    vault: Path
    app_memory: Path
    claude_homes: tuple[Path, ...] = ()
    beside: tuple[Path, ...] = ()


def claude_code_homes(claude_home: Path, extra: Iterable[Path] = ()) -> tuple[Path, ...]:
    """Claude Code's own homes, which no Bot or worker chat writes: the user's `~/.claude`
    folder and `~/.claude.json` file (kept when CLAUDE_CONFIG_DIR moves the app's home), the
    app's Claude home (`config.Config.claude_home`) and each extra account's folder
    (`chat.claude_accounts`), each once. Every session that loads them, a chat holding the
    `viki-agent` key included, runs their settings, hooks and instructions."""
    home = Path.home()
    homes: list[Path] = []
    for path in (home / ".claude", home / ".claude.json", claude_home, *extra):
        if path not in homes:
            homes.append(path)
    return tuple(homes)


def _target(tool_input: Mapping[str, Any]) -> str | None:
    value = tool_input.get("file_path", tool_input.get("notebook_path"))
    return value if isinstance(value, str) and value and "\x00" not in value else None


def _key(path: Path | str) -> str:
    # macOS finds a folder by either Unicode spelling of its name, so both have one key.
    return unicodedata.normalize("NFC", os.path.realpath(path).casefold()).rstrip("\\/")


def _within(path: str, root: Path) -> bool:
    base = _key(root)
    return path == base or path.startswith(base + os.sep.casefold()) or path.startswith(base + "/")


_CLAUDE_JSON = ".claude.json"
_SESSION_ID = re.compile(r"[0-9a-f-]{36}")


def _own_plan(path: str, home: Path, session_id: str | None) -> bool:
    """Whether `path` (already a `_key`) is the plan file of session `session_id` directly in
    `<home>/plans`: `<slug>-of-<session id>.md`, or a subagent's
    `<slug>-of-<session id>-agent-<name>.md`, the id in any letter case, nothing else in the
    name and no subfolder. The id is the one the hook was called with, never read from `path`.
    The folder's own name is not resolved: a `plans` link that points at the home or elsewhere
    moves the target's key out from under the prefix, so it opens nothing. `~/.claude.json` is
    the one home entry that is a file and has no `plans` folder, whether or not it exists, so it
    opens nothing either.

    Claude Code names a session's plan file after the session's id; a plan file it writes
    without that suffix is refused, which errs safe."""
    if home.name.casefold() == _CLAUDE_JSON or not session_id:
        return False
    sid = session_id.casefold()
    if not _SESSION_ID.fullmatch(sid):
        return False
    prefix = _key(home) + os.sep.casefold() + "plans"
    if not path.startswith((prefix + os.sep.casefold(), prefix + "/")):
        return False
    name = path[len(prefix) + 1 :]
    return bool(re.fullmatch(rf"[^/\\]+-of-{sid}(?:-agent-[a-z0-9_-]+)?\.md", name))


_PLAIN_DRIVE = re.compile(r"[A-Za-z]:")


def _windows_path_problem(raw: str) -> bool:
    """Whether `raw`, read as a Windows path, has a spelling that could step around a rule:

    - a drive that is neither empty (a relative path) nor a plain `X:` (a drive-letter or
      drive-relative path) — a `\\\\?\\`, `\\\\.\\`, UNC (`\\\\server\\share`) or `\\\\?\\UNC\\`
      prefix, which a vault root (always a plain drive-letter path) can never start with; or
    - a component NTFS would rewrite on creation: a stream name (a colon past the drive) or a
      trailing dot or space. `.` and `..` themselves are not flagged.

    A pure function over `PureWindowsPath`, so it can be tested on every platform; `fence_reason`
    calls it only when `os.name == "nt"`."""
    pure = PureWindowsPath(raw)
    if pure.drive and not _PLAIN_DRIVE.fullmatch(pure.drive):
        return True
    parts = pure.parts[1:] if pure.anchor else pure.parts
    return any(
        part not in (".", "..") and (":" in part or part.endswith((".", " "))) for part in parts
    )


_DRIVE_FORM = re.compile(r"/(?:proc/cygdrive/|cygdrive/|mnt/)?([A-Za-z])(?=/|$)")


def _spellings(raw: str) -> tuple[str, ...]:
    """`raw` first, then, each once and only when it differs, the readings Claude Code may give
    it before it writes: `raw` without whitespace (or a byte-order mark) at either end; that with
    a leading `~` or `~/` (on Windows also `~\\`; elsewhere a backslash is part of a file name)
    read as the user's home folder (never `~user`); and, on Windows
    only, that with a leading Git Bash drive path (`/c/...`, `/cygdrive/c/...`,
    `/proc/cygdrive/c/...`, `/mnt/c/...`) read as `C:/...`. Off Windows a `/c/...` path is just a
    path. The fence refuses a target when any reading lands in a kept place."""
    found = [raw]
    trimmed = raw
    while (shorter := trimmed.strip().strip("\ufeff")) != trimmed:
        trimmed = shorter
    if trimmed != raw:
        found.append(trimmed)
    if (
        trimmed == "~"
        or trimmed.startswith("~/")
        or (os.name == "nt" and trimmed.startswith("~\\"))
    ):
        home = str(Path.home())
        found.append(home + trimmed[1:])
    if os.name == "nt":
        drive = _DRIVE_FORM.match(trimmed)
        if drive:
            found.append(f"{drive[1].upper()}:/{trimmed[drive.end() :].lstrip('/')}")
    return tuple(dict.fromkeys(spelling for spelling in found if spelling))


def fence_reason(
    tool: object,
    tool_input: Mapping[str, Any],
    roots: FenceRoots,
    *,
    tainted: bool,
    worker: bool = False,
    session_id: str | None = None,
    card_run: bool = False,
) -> str | None:
    """Why the fence refuses this call, or None to let it go on to its permission card. For a
    `worker`, a write lands only in `roots.cwd`, one of `roots.beside` (never on a `.git` file or
    folder there) or `<data>/session-tmp`, and
    `tainted` is not read. `session_id` is the calling session's id, as the hook was given it:
    an untainted Bot may write its own session's plan file in a Claude home (`_own_plan`).
    `card_run` (the session works a card run the app started) refuses the places a tainted
    session is refused, with `MSG_CARD_RUN` unless `tainted` holds too; it opens no plan file
    and does not close the plan-file exception, which `tainted` alone decides.

    The target is judged as given and as Claude Code may expand it (`_spellings`): the first
    refusal counts, and the call goes on only when every reading is allowed."""
    if tool not in WRITE_TOOLS:
        return None
    raw = _target(tool_input)
    if raw is None:
        return None
    for spelling in _spellings(raw):
        reason = _reason_for(
            spelling,
            tool,
            roots,
            tainted=tainted,
            worker=worker,
            session_id=session_id,
            card_run=card_run,
        )
        if reason is not None:
            return reason
    return None


def _reason_for(
    raw: str,
    tool: object,
    roots: FenceRoots,
    *,
    tainted: bool,
    worker: bool,
    session_id: str | None,
    card_run: bool,
) -> str | None:
    """The fence's answer for one spelling `raw` of the target."""
    path = Path(raw)
    resolved = _key(path if path.is_absolute() else roots.cwd / path)
    if os.name == "nt" and (_windows_path_problem(raw) or _windows_path_problem(resolved)):
        return MSG_SPELLING
    if _within(resolved, roots.vault / "bot-memory") or _within(resolved, roots.app_memory):
        return MSG_BOT_MEMORY
    if _within(resolved, roots.vault / "memory"):
        return MSG_RECORDS
    data = roots.app_memory.parent
    if _within(resolved, data) and not _within(resolved, data / SESSION_TMP):
        return MSG_DATA_WRITE
    inside = [home for home in roots.claude_homes if _within(resolved, home)]
    if inside:
        # Claude Code writes a session's plan file into `<config home>/plans` by default (its
        # `plansDirectory` setting must lie inside the project), so an untainted Bot's own
        # plan file stays open to the three text tools. A worker has no such exemption.
        if (
            tool in PLAN_TOOLS
            and not worker
            and not tainted
            and all(_own_plan(resolved, home, session_id) for home in inside)
        ):
            return None
        return MSG_CLAUDE_HOME_WRITE
    if worker:
        for own in (roots.cwd, *roots.beside):
            if not _within(resolved, own):
                continue
            # Git config and hooks a worker wrote would run with VIKI's environment, key
            # included, when VIKI runs Git there, so no `.git` below the tree: a linked
            # worktree's pointer file, its own or a nested repository's folder. On the resolved
            # key, so letter case, links and short names land where they point.
            below = resolved[len(_key(own)) :]
            return MSG_WORKER_GIT if ".git" in re.split(r"[\\/]", below) else None
        if _within(resolved, data / SESSION_TMP):
            return None
        return MSG_WORKER_WRITE
    if not (tainted or card_run):
        return None
    parts = Path(resolved).parts
    if (
        _within(resolved, roots.vault / "system" / "memory")
        or not AGENT_FOLDERS.isdisjoint(parts)
        or (parts and parts[-1] in INSTRUCTION_NAMES)
    ):
        return MSG_TAINTED if tainted else MSG_CARD_RUN
    return None


def _server_forms(name: str) -> tuple[str, str]:
    """The server part Claude Code may give `name`'s tools: every character outside
    `[A-Za-z0-9_-]` made an underscore, and that with runs of underscores collapsed and trimmed.
    The CLI does the first in JavaScript (`name.replace(/[^a-zA-Z0-9_-]/g, "_")`, no `u` flag),
    so it replaces one UTF-16 code unit at a time: a character above U+FFFF (an emoji, say) is
    a surrogate pair and becomes two underscores, where a per-code-point `re.sub` would give one.
    Only the first form is evidenced (`tests/fixtures/claude/fork.jsonl`, and
    `scripts/capture.py` scenario 45 on CLI 2.1.332: a dot run and a double space each kept one
    underscore per character); the second refuses more."""
    n1 = "".join(
        ch if ch.isascii() and (ch.isalnum() or ch in "_-") else "__" if ord(ch) > 0xFFFF else "_"
        for ch in name
    )
    return n1, re.sub("_+", "_", n1).strip("_")


def _named(tool: str, names: Iterable[str]) -> str | None:
    """The off name whose tools `tool` belongs to, by `_server_forms`."""
    for name in sorted(names):
        if any(tool.startswith(f"mcp__{form}__") for form in _server_forms(name)):
            return name
    return None


def _same_server(server: str, name: str) -> bool:
    return server == name or bool(set(_server_forms(server)) & set(_server_forms(name)))


def _own_call(tool: object, tool_input: object, own: frozenset[str]) -> bool:
    """Whether the call goes to one of the session's own app servers. Exact, so no Claude Code
    server can pass for one: an `mcp__` name is own only when it splits at `__` into exactly
    `mcp`, a name in `own` and a non-empty tool, with no underscore touching the second split.
    `viki_x` is not `viki_xy`, and `mcp__viki_x__y__t` or `mcp__viki_x___y` may be a Claude Code
    server's (`viki_x  y`, `viki_x_`). This over-refuses one way only: an own server whose name
    holds `__` or ends in `_`, or an own tool whose name holds `__` or starts with `_`, is
    treated as a Claude Code server's, so it is refused while the group switch is off (never
    while nothing is off)."""
    if not isinstance(tool, str):
        return False
    if tool.startswith("mcp__"):
        parts = tool.split("__")
        return (
            len(parts) == 3
            and parts[1] in own
            and bool(parts[2])
            and not parts[1].endswith("_")
            and not parts[2].startswith("_")
        )
    if reads_mcp_resource(tool) and isinstance(tool_input, Mapping):
        server = cast(Mapping[str, Any], tool_input).get("server")
        return isinstance(server, str) and server in own
    return False


def mcp_gate_reason(
    tool: object, tool_input: object, off: McpOff, own: frozenset[str]
) -> str | None:
    """Why the MCP gate refuses this call, or None to let it go on. Pure: `off` is what the Bot
    has switched off, `own` the session's own app server names, which are never gated. A call
    that is not an MCP call passes; an MCP call the gate cannot parse is refused while anything
    is off."""
    if not isinstance(tool, str) or _own_call(tool, tool_input, own):
        return None
    if not off.all and not off.names:
        return None
    if tool.startswith("mcp__"):
        # The name test first: a server part that starts with underscores (an emoji, a space
        # and `calendar` is `mcp_____calendar__t`) does not split cleanly, yet it is the off
        # server's own.
        name = _named(tool, off.names)
        if name is not None:
            return msg_mcp_off(name)
        server, sep, rest = tool.removeprefix("mcp__").partition("__")
        if not server or not sep or not rest:
            return MSG_MCP_FAILED
        return MSG_MCP_ALL if off.all else None
    if not reads_mcp_resource(tool):
        return None
    if not isinstance(tool_input, Mapping):
        return MSG_MCP_FAILED
    server = cast(Mapping[str, Any], tool_input).get("server")
    if server is None or server == "":
        # A listing of every server would include the off ones; a read must name its server.
        return MSG_MCP_NAME_SERVER
    if not isinstance(server, str):
        return MSG_MCP_FAILED
    name = next((n for n in sorted(off.names) if _same_server(server, n)), None)
    if name is not None:
        return msg_mcp_off(name)
    return MSG_MCP_ALL if off.all else None


def _deny(reason: str) -> HookJSONOutput:
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }


class WriteFence:
    """One Bot session's hooks. `tainted` reads the session's taint as stored (its Bot thread's
    included); `mark` stores a new source; `mcp_off` reads what the Bot has switched off. All
    three block, so the hooks call them in a thread. `own` holds the session's own app server
    names. `card_run` reads whether the session works a card run the app started; it blocks
    too, is read at each write and kept once true, and never marks. `check_write` says why a
    running card check refuses a write to a path; it blocks and is read at each write. A worker
    chat's fence comes from `for_worker` instead, and gives `worker_hooks()` only; a Bot's gives
    `hooks()` only.
    A Codex Bot's driver calls the same checks on Codex's approval requests (`check_command`,
    `check_write`, `note`)."""

    def __init__(
        self,
        roots: FenceRoots,
        *,
        tainted: Callable[[], bool],
        mark: Callable[[str], None],
        mcp_off: Callable[[], McpOff],
        own: frozenset[str],
        card_run: Callable[[], bool] = lambda: False,
        check_write: Callable[[Path], str | None] | None = None,
    ) -> None:
        self.roots = roots
        self._tainted = tainted
        self._mark = mark
        self._mcp_off = mcp_off
        self._own = own
        self._card_run = card_run
        self._check_write = check_write
        self._seen: set[str] = set()
        self._stored: set[str] = set()  # those of `_seen` the store holds
        self._storing: set[str] = set()  # those on their way to it
        self._card_run_seen = False
        self._worker = False

    @classmethod
    def for_worker(cls, roots: FenceRoots) -> WriteFence:
        """A worker chat's fence, `roots.cwd` being its worktree: never tainted, nothing to mark,
        every MCP server off and no own server."""
        fence = cls(
            roots,
            tainted=lambda: False,
            mark=lambda _source: None,
            mcp_off=lambda: WORKER_MCP_OFF,
            own=frozenset(),
        )
        fence._worker = True
        return fence

    def hooks(self) -> dict[HookEvent, list[HookMatcher]]:
        """The `hooks` value of this Bot session's `ClaudeAgentOptions`."""
        if self._worker:
            raise ValueError("a worker chat's fence gives worker_hooks()")
        return {
            "PreToolUse": [
                HookMatcher(matcher=TAINT_MATCHER, hooks=[self.observe]),
                HookMatcher(matcher=WRITE_MATCHER, hooks=[self.fence]),
                HookMatcher(matcher=MCP_MATCHER, hooks=[self.gate]),
                HookMatcher(matcher=GUARD_MATCHER, hooks=[self.guard]),
            ]
        }

    def worker_hooks(self) -> dict[HookEvent, list[HookMatcher]]:
        """The `hooks` value of this worker chat's `ClaudeAgentOptions`: the fence with the
        worker rule, the MCP gate with every server off, and the shell guard."""
        if not self._worker:
            raise ValueError("only a worker chat's fence gives worker_hooks()")
        return {
            "PreToolUse": [
                HookMatcher(matcher=WRITE_MATCHER, hooks=[self.fence]),
                HookMatcher(matcher=MCP_MATCHER, hooks=[self.gate]),
                HookMatcher(matcher=GUARD_MATCHER, hooks=[self.guard]),
            ]
        }

    def is_tainted(self) -> bool:
        return bool(self._seen) or self._tainted()

    async def _read_mcp_off(self) -> McpOff:
        for _ in range(MCP_READS - 1):
            with contextlib.suppress(Exception):
                return await run_sync(self._mcp_off)
        return await run_sync(self._mcp_off)

    def _hold(self, source: str) -> bool:
        """Mark the session in this process and say whether the source still has to be stored."""
        # Held here first, so a write later in this process is fenced even if storing fails.
        self._seen.add(source)
        if source in self._stored or source in self._storing:
            return False
        self._storing.add(source)
        return True

    async def _store(self, source: str) -> None:
        try:
            await run_sync(self._mark, source)
        except Exception as error:
            log.warning("Bot taint was not stored: %s", type(error).__name__)
            return  # the next call of this source tries again
        finally:
            self._storing.discard(source)
        if source in self._seen:  # not cleared meanwhile
            self._stored.add(source)

    def forget_taint(self) -> None:
        """The owner cleared the session's mark: the next outside read is marked anew."""
        self._seen.clear()
        self._stored.clear()
        self._storing.clear()

    async def _record(self, source: str | None) -> None:
        if source is not None and self._hold(source):
            await self._store(source)

    def note(self, source: str) -> None:
        if self._hold(source):
            asyncio.create_task(self._store(source))

    async def observe(
        self, input_data: HookInput, tool_use_id: str | None, context: HookContext
    ) -> HookJSONOutput:
        await self._record(taint_source(cast(Mapping[str, Any], input_data).get("tool_name")))
        return {}

    async def fence(
        self, input_data: HookInput, tool_use_id: str | None, context: HookContext
    ) -> HookJSONOutput:
        data = cast(Mapping[str, Any], input_data)
        tool_input = data.get("tool_input")
        if not isinstance(tool_input, Mapping):
            return {}
        session_id = data.get("session_id")
        try:
            target = _target(cast(Mapping[str, Any], tool_input))
        except Exception as error:
            log.warning("Bot write fence failed: %s", type(error).__name__)
            return _deny(MSG_FAILED)
        reason = await self.check_write(
            [target] if target is not None else [],
            session_id if isinstance(session_id, str) else None,
            tool=data.get("tool_name"),
        )
        return {} if reason is None else _deny(reason)

    async def check_write(
        self, paths: Sequence[str], session_id: str | None, *, tool: object = "Write"
    ) -> str | None:
        def check(tainted: bool, card_run: bool) -> str | None:
            for path in paths:
                reason = fence_reason(
                    tool,
                    {"file_path": path},
                    self.roots,
                    tainted=tainted,
                    worker=self._worker,
                    session_id=session_id,
                    card_run=card_run,
                )
                if reason is not None:
                    return reason
            return None

        def held(check_write: Callable[[Path], str | None]) -> str | None:
            for path in paths:
                for spelling in _spellings(path):
                    reason = check_write(self.roots.cwd / spelling)
                    if reason is not None:
                        return reason
            return None

        try:
            tainted = bool(self._seen) or await run_sync(self._tainted, abandon_on_cancel=True)
            if not self._card_run_seen and await run_sync(self._card_run, abandon_on_cancel=True):
                self._card_run_seen = True
            # Only the loop holds new marks. If one arrived while paths resolved, check again
            # with it. Both flags can only change from false to true.
            while True:
                tainted = tainted or bool(self._seen)
                card_run = self._card_run_seen
                reason = await run_sync(check, tainted, card_run, abandon_on_cancel=True)
                if (tainted or not self._seen) and card_run == self._card_run_seen:
                    break
            # Unlike the sticky marks, another session can take or end a check between any two
            # writes, so its claim is read again each time.
            if reason is None and self._check_write is not None and tool in WRITE_TOOLS:
                reason = await run_sync(held, self._check_write, abandon_on_cancel=True)
            return reason
        except Exception as error:
            log.warning("Bot write fence failed: %s", type(error).__name__)
            return MSG_FAILED

    async def gate(
        self, input_data: HookInput, tool_use_id: str | None, context: HookContext
    ) -> HookJSONOutput:
        """Deny-only: `{}` lets the call go on to its permission card, never allows it. The one
        decision on this call: a call it lets go on is recorded as taint before `{}` returns; a
        refused one never reaches its server, so it records nothing."""
        data = cast(Mapping[str, Any], input_data)
        tool, tool_input = data.get("tool_name"), data.get("tool_input")
        # An own server is never gated, so it reads nothing: a broken settings document leaves
        # it working.
        if not _own_call(tool, tool_input, self._own):
            try:
                reason = mcp_gate_reason(tool, tool_input, await self._read_mcp_off(), self._own)
            except Exception as error:
                log.warning("Bot MCP gate failed: %s", type(error).__name__)
                return _deny(MSG_MCP_FAILED)
            if reason is not None:
                return _deny(MSG_WORKER_MCP if self._worker else reason)
        await self._record(taint_source(tool))
        return {}

    async def guard(
        self, input_data: HookInput, tool_use_id: str | None, context: HookContext
    ) -> HookJSONOutput:
        """Deny-only: `{}` lets the call go on to its permission card, never allows it. Refuses a
        command that names a place the vault keeps (the hook's `cwd` reads a relative name) and,
        for a Bot, one that pushes or changes anything on GitHub. A call with no string `command`
        is not its concern; a check that fails refuses."""
        data = cast(Mapping[str, Any], input_data)
        command = command_of(data.get("tool_input"))
        if command is None:
            return {}
        reason = await self.check_command(command, data.get("cwd"))
        return {} if reason is None else _deny(reason)

    async def check_command(
        self, command: str, cwd: str | None, *, judge_cwd: bool = False
    ) -> str | None:
        """`judge_cwd` also refuses a working folder that is or lies in a kept place. Codex names
        one per command; for Claude Code's hooks that stays outside what the guard sees."""

        def marked() -> bool:
            try:
                return self.is_tainted()
            except Exception as error:
                log.warning("Bot taint was not read: %s", type(error).__name__)
                return True

        def check(tainted: bool) -> str | None:
            if judge_cwd:
                reason = folder_reason(cwd or "", self.roots, tainted=tainted)
                if reason is not None:
                    return reason
            pushes = None if self._worker else push_reason(command)
            return pushes or vault_reason(command, self.roots, cwd, tainted=tainted)

        try:
            # Off the event loop, under a deadline: a check still running is left to finish in
            # its thread, and the call is refused.
            with fail_after(GUARD_DEADLINE_S):
                tainted = await run_sync(marked, abandon_on_cancel=True)
                reason = await run_sync(check, tainted, abandon_on_cancel=True)
                if reason is None and not tainted and self._seen:
                    # A mark arrived while the check ran.
                    reason = await run_sync(check, True, abandon_on_cancel=True)
                return reason
        except Exception as error:
            log.warning("Bot push guard failed: %s", type(error).__name__)
            return MSG_GUARD_FAILED


FenceResolver = Callable[[str], Awaitable[WriteFence | None]]
