"""Read-only data for the right rail and the status bar: the agents roster with their real last
runs, three fixed routine rows, the vault counts and the git chip. Nothing here writes, holds a
file open, or reads outside the vault and its transcript project folders. Every function blocks:
the server calls them in a thread.

Rules (tests/acceptance/test_rails_accept.py pins them):
- agents(vault, last_runs): one AgentInfo per `.md` file at any depth under
  `<vault>/.claude/agents/`, as Claude Code finds them, sorted by name.
  The frontmatter is the block between a first line `---` and the next `---` line, read as
  plain `key: value` lines (no YAML library; a value's surrounding quotes are dropped, and a
  bare YAML block-scalar indicator — `>`, `>-`, `|`, `|-`, ... — alone on the value's own line
  counts as an empty value, so its indented body folds in the same way as any wrapped plain
  value): `name` (the file stem when absent), `description` (one line: newlines collapsed to
  single spaces, stripped), `tools` (a comma-separated value, a `[a, b]` list, or a YAML `- item`
  sequence, split, stripped and unquoted; [] when absent, or one "all but ..." entry naming the
  `disallowedTools` when only those are given),
  `model` ("" when absent). A file without frontmatter is skipped. `last_run` comes from
  `last_runs` by name ("" when the agent never ran). An agent file that is a link (a symbolic
  link, a junction or another name-surrogate reparse point) is skipped, as are a linked folder and
  a file replaced
  between that check and its read, and only the first 256 KiB of each file is read. When
  `.claude` or `.claude/agents` is a symbolic link or a junction, the list is []. The listing
  stops at 1,000 entries or 2 s and keeps the agents read so far.
- last_runs(*project_dirs), one folder per Claude account home: {agentType: ISO 8601 UTC, second
  precision, "Z" suffix} of the newest file per agentType over every
  `<folder>/*/subagents/**/*.meta.json` whose JSON object
  has a string `agentType`; unreadable or malformed files are skipped; a missing folder gives {}.
  A meta file is read again only when its size or modification time changed. The walk stops at
  50,000 entries or 2 s and keeps the newest stamps found so far.
- routines(): three fixed rows, in this order, all planned=True. Like `gates`, the window shows
  none of them and they stay for the wire shape; the real routines are in `automation.routines`:
  ("07:30", "/daily · morning brief"), ("22:00", "curator · nightly"),
  ("Sun 18:00", "/weekly + /retro").
- counts(vault): files (not directories; any path part starting with "." excluded) anywhere under
  `30-knowledge/`, `40-sources/` and `00-inbox/`; a missing folder counts 0. A file symbolic
  link counts (by its stat; it is never read).
- Every walk (counts, last_runs) lists folders one at a time and never descends a folder link:
  a symbolic link or a junction is neither followed nor counted, and a counted folder that is
  itself one counts 0. A cloud placeholder folder is a real folder and is walked. A folder that
  cannot be listed is skipped. The walks run in the server's shared thread pool and a thread
  cannot be cancelled, so each one is bounded whatever the folder holds: counts stops at
  200,000 entries or 3 s over its three folders and then raises, which rails_read() reports as
  counts_state "error" (no partial numbers). A bound that is hit is logged once per launch.
- git_chip(vault): through winproc.git, independently read the current branch, short HEAD,
  HEAD commit date, and status. Only a successful status read gives a dirty count, including
  zero. Failed status is unknown, never clean. A successful blank branch with known HEAD is
  detached; an unborn repository retains its branch without a HEAD. Each call is capped at
  5 s. A non-repository is reported only after Git availability and marker-free ancestry
  are established; ambiguity remains unknown. Failure warnings contain only the subcommand
  and exception type, once per kind. Every lookup runs in
  `winproc.untrusted_git` (a vault's own repository settings are nobody's to trust, at any
  policy), and status stays out of submodules.
- vault_git(vault): the same four lookups, giving the chip and, from the same status answer
  (`--porcelain -z --no-renames`, read unstripped), the changed paths. Untracked files are
  shown whatever the vault's Git configuration says (`--untracked-files=normal`, which also
  lists an untracked folder as one path). `dirty` counts every
  record. The list holds at most 200 paths (`truncated` when more qualified) and leaves out a
  path longer than 1024 characters, one with a control character or lone surrogate, and one
  with any part the code reader treats as private (`code.code_files.is_private`): private
  names are counted, never listed or logged. A record that is not `XY path` makes the whole
  status read fail (dirty None, changes None). The list is offered only when the vault folder
  holds its own `.git` (a file in a linked worktree counts): below a bigger repository's top the
  paths would be relative to that top, so changes is None and the chip is unchanged.
  git_chip(vault) is its first item. While `<vault>/.git/HEAD` (a plain file in a real `.git`
  folder) keeps its text the branch answer is reused, and while the short HEAD stays the same
  the commit time is reused; a failed lookup is never kept.
- rails_read(vault, *project_dirs): a Rails from the four parts, each computed on its own; a part
  that raises is logged at WARNING (the exception type, never a path) and replaced by its empty
  value ([], routines(), VaultCounts(0, 0, 0), the empty chip), so one bad file never blanks
  the whole rail. `gates` is always [] — retired, but kept on the wire for the frontend's Rails
  type and fakes.
"""

from __future__ import annotations

import errno
import json
import logging
import os
import re
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from stat import S_ISDIR, S_ISREG
from typing import Literal

from viki_agent import osfs, winproc
from viki_agent.events import (
    AgentInfo,
    ChangedPath,
    GitChip,
    Rails,
    Routine,
    VaultChanges,
    VaultCounts,
)

__all__ = ["agents", "counts", "git_chip", "last_runs", "rails_read", "routines", "vault_git"]

_LOGGER = logging.getLogger(__name__)

# The changed-path list is for a narrow rail row list: past this the rest is only counted.
_MAX_CHANGES = 200
_MAX_CHANGED_PATH = 1024

# Log each failed Git subcommand and exception type once per launch. A 60 s rail refresh
# should not fill the rotating log with repeated expected failures; no path or stderr enters
# the message. A changed failure type still produces one new observation.
_LOGGED_GIT_FAILURES: set[tuple[str, str]] = set()

_GIT_SCOPE_VARIABLES = frozenset(
    {
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_CEILING_DIRECTORIES",
        "GIT_DISCOVERY_ACROSS_FILESYSTEM",
        "GIT_NAMESPACE",
        "GIT_EXEC_PATH",
    }
)


def _has_git_scope_override() -> bool:
    # The presence is enough; do not read values because they may contain private paths.
    return any(
        (upper := name.upper()) in _GIT_SCOPE_VARIABLES or upper.startswith("GIT_CONFIG")
        for name in os.environ
    )


def _read_text_or_none(path: Path) -> str | None:
    """UTF-8 text of `path` (CRLF is normalised by text-mode read; a leading BOM is stripped
    here, since plain "utf-8" decoding leaves it in). None when the file can't be read."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    return text.removeprefix("﻿")


# The rail's reads run in the server's shared thread pool, beside the chat list, search and
# history reads, and a thread cannot be cancelled. So every walk ends by itself: it never
# descends a folder link, and it stops at an entry cap and a deadline whatever the folder
# holds. With every part at its bound and git at its own (5 s a lookup), one rail read holds a
# thread for at most about 32 s, inside the window's 60 s refresh.
#
# counts: 200,000 entries is far above a large personal vault (a few thousand notes in the three
# folders) and a local SSD lists that many in about a second; 3 s leaves room for a slow disk.
# last_runs and agents read Claude's own folders, which are smaller, so they get 50,000 and
# 1,000 entries and 2 s each.
_COUNTS_ENTRIES = 200_000
_COUNTS_SECONDS = 3.0
_LAST_RUNS_ENTRIES = 50_000
_LAST_RUNS_SECONDS = 2.0
_AGENTS_ENTRIES = 1_000
_AGENTS_SECONDS = 2.0
_AGENT_FILE_BYTES = 256 * 1024

# Windows reparse tags with this bit name another path (symbolic links, junctions, WSL links);
# cloud placeholders do not have it and stay ordinary files and folders.
_NAME_SURROGATE = 0x20000000

# Each bound hit is logged once per launch: the rail refreshes every 60 s.
_LOGGED_BUDGETS: set[str] = set()

# The listing call, kept as a module name so a test can refuse one folder.
_scandir = os.scandir


class _WalkBudget(Exception):
    """A walk reached its entry cap or its deadline."""


class _Budget:
    """Entries left and a monotonic deadline, shared by every folder of one call."""

    __slots__ = ("deadline", "entries_left")

    def __init__(self, entries: int, seconds: float) -> None:
        self.entries_left = entries
        self.deadline = time.monotonic() + seconds

    def spend(self) -> None:
        self.entries_left -= 1
        if self.entries_left < 0 or time.monotonic() >= self.deadline:
            raise _WalkBudget


def _log_budget_once(part: str) -> None:
    if part not in _LOGGED_BUDGETS:
        _LOGGED_BUDGETS.add(part)
        _LOGGER.warning("rails: %s budget", part)


def _is_real_folder(entry: os.DirEntry[str]) -> bool:
    """A folder the walk may enter: a directory that is neither a symbolic link nor a junction.
    Every other reparse point (a cloud placeholder folder) is an ordinary folder here."""
    return (
        entry.is_dir(follow_symlinks=False) and not entry.is_symlink() and not entry.is_junction()
    )


def _is_real_folder_path(path: Path) -> bool:
    try:
        return S_ISDIR(path.lstat().st_mode) and not path.is_junction()
    except OSError:
        return False


def _is_link_path(path: Path) -> bool:
    """A symbolic link or a junction (a path that does not exist is neither)."""
    try:
        return path.is_symlink() or path.is_junction()
    except OSError:
        return False


def _walk_files(folder: Path, budget: _Budget, *, hidden: bool) -> Iterator[os.DirEntry[str]]:
    """Each file entry under `folder`, from an explicit stack of folders. Folder links are never
    entered and never yielded; a file symbolic link is yielded (it is only ever stat'ed). With
    `hidden` False a name starting with "." is neither entered nor yielded. A folder that
    cannot be listed is skipped. Every listed entry spends the budget, which raises
    `_WalkBudget` when it runs out."""
    stack = [os.fspath(folder)]
    while stack:
        try:
            listing = _scandir(stack.pop())
        except OSError:
            continue
        with listing:
            while True:
                try:
                    entry = next(listing)
                except StopIteration, OSError:
                    break
                budget.spend()
                if not hidden and entry.name.startswith("."):
                    continue
                try:
                    if _is_real_folder(entry):
                        stack.append(entry.path)
                        continue
                    is_file = entry.is_file()
                except OSError:
                    continue
                if is_file:
                    yield entry


def _is_link_entry(entry: os.DirEntry[str]) -> bool:
    """A symbolic link, a junction or any other reparse point that names another path."""
    info = entry.stat(follow_symlinks=False)
    return (
        entry.is_symlink()
        or entry.is_junction()
        or bool(getattr(info, "st_reparse_tag", 0) & _NAME_SURROGATE)
    )


def _agent_text(path: str, checked: os.stat_result) -> str | None:
    """The first `_AGENT_FILE_BYTES` of an agent file as text, newlines normalised as a text-mode
    read would and a leading BOM stripped. None when it can't be read, or when the file opened
    is not the file `checked` described (it was replaced after the check)."""

    def same_file(fd: int) -> None:
        opened = os.fstat(fd)
        if (opened.st_ino, opened.st_dev) != (checked.st_ino, checked.st_dev):
            raise OSError(errno.ESTALE, "the file changed after it was checked")

    try:
        raw = osfs.read_regular(path, _AGENT_FILE_BYTES, follow_symlinks=False, pre_read=same_file)
    except OSError:
        return None
    text = raw.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    return text.removeprefix("﻿")


def _strip_quotes(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


# A bare YAML block-scalar indicator on a value's own line: `>`, `>-`, `>+`, `|`, `|-`, `|2`, ...
_BLOCK_SCALAR_RE = re.compile(r"^[|>][+\-0-9]*$")


def _parse_frontmatter(text: str) -> dict[str, str] | None:
    """The block between a first line `---` and the next `---` line, as plain `key: value`
    lines: an indented continuation line is space-joined onto the previous key — except that a
    YAML block-scalar indicator (`>`, `|`, ...) alone on the key's line first resets the value to
    "", so its folded body joins in exactly the same way, and an `- item` line, indented or not,
    under an empty value is instead collected into the same comma-separated form a plain
    `tools: a, b` line would produce. A value's surrounding quotes are dropped. None when the
    opening or closing marker is missing (no frontmatter); {} for a present-but-empty block."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        return None
    fields: dict[str, str] = {}
    key: str | None = None
    sequence_keys: set[str] = set()
    for line in lines[1:end]:
        listed = key is not None and (key in sequence_keys or fields[key] == "")
        if key is not None and (line.startswith((" ", "\t")) or (listed and line.startswith("- "))):
            item = line.strip()
            if item.startswith("- ") and listed:
                sequence_keys.add(key)
                piece = item[2:].strip()
                fields[key] = piece if fields[key] == "" else f"{fields[key]}, {piece}"
            else:
                fields[key] = f"{fields[key]} {item}".strip()
            continue
        if ":" not in line:
            key = None
            continue
        raw_key, _, raw_value = line.partition(":")
        key = raw_key.strip()
        value = raw_value.strip()
        # The continuation branch above folds the indented body into an empty value exactly
        # like any wrapped plain value, so a block-scalar indicator need only be discarded here.
        fields[key] = "" if _BLOCK_SCALAR_RE.match(value) else value
    return {key: _strip_quotes(value) for key, value in fields.items()}


def _tool_names(value: str) -> list[str]:
    if value.startswith("[") and value.endswith("]"):
        value = value[1:-1]
    return [name for part in value.split(",") if (name := _strip_quotes(part.strip()))]


def _agent_files(top: Path, budget: _Budget) -> Iterator[os.DirEntry[str]]:
    """The `.md` entries of `top` and of the folders below it, links not followed. Raises OSError
    when `top` cannot be listed; a folder below it that cannot is left out."""
    folders: list[str] = []
    listing = _scandir(top)
    while True:
        with listing:
            for entry in listing:
                budget.spend()
                if Path(entry.path).suffix == ".md":
                    yield entry
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False) and not _is_link_entry(entry):
                        folders.append(entry.path)
                except OSError:
                    continue
        while folders:
            try:
                listing = _scandir(folders.pop())
                break
            except OSError:
                continue
        else:
            return


def agents(vault: Path, last_runs: dict[str, str]) -> list[AgentInfo]:
    folder = vault / ".claude" / "agents"
    # A link or a junction there would lead the read out of the vault. A missing or plain-file
    # folder is left to the listing below, which reports it as it always did.
    if _is_link_path(folder.parent) or _is_link_path(folder):
        return []
    budget = _Budget(_AGENTS_ENTRIES, _AGENTS_SECONDS)
    out: list[AgentInfo] = []
    try:
        for entry in _agent_files(folder, budget):
            try:
                # The listing's own entry data carries no file identity on Windows, so the
                # check and the identity come from one lstat of the path.
                checked = os.lstat(entry.path)
                if _is_link_entry(entry) or not S_ISREG(checked.st_mode):
                    continue
            except OSError:
                continue
            text = _agent_text(entry.path, checked)
            fields = _parse_frontmatter(text) if text is not None else None
            if fields is None:
                continue
            name = fields.get("name") or Path(entry.path).stem
            tools = _tool_names(fields.get("tools", ""))
            if not tools and (barred := _tool_names(fields.get("disallowedTools", ""))):
                tools = [f"all but {', '.join(barred)}"]
            out.append(
                AgentInfo(
                    name=name,
                    description=fields.get("description", ""),
                    tools=tools,
                    model=fields.get("model", ""),
                    last_run=last_runs.get(name, ""),
                )
            )
    except FileNotFoundError:
        return []
    except _WalkBudget:
        _log_budget_once("agents")
    out.sort(key=lambda agent: agent.name)
    return out


def _iso_seconds(epoch: float) -> str:
    stamp = datetime.fromtimestamp(epoch, tz=UTC).isoformat(timespec="seconds")
    return stamp.replace("+00:00", "Z")


def _agent_type(text: str) -> str | None:
    try:
        data = json.loads(text)
    except ValueError, RecursionError:
        return None
    if not isinstance(data, dict):
        return None
    agent_type = data.get("agentType")
    return agent_type if isinstance(agent_type, str) else None


# The last scan of one set of project folders: path -> (mtime_ns, size, agentType) per meta file.
_META_CACHE: tuple[tuple[Path, ...], dict[Path, tuple[int, int, str | None]]] | None = None


def _meta_paths(project_dir: Path, budget: _Budget) -> Iterator[Path]:
    """`<project_dir>/*/subagents/**/*.meta.json`, through real folders only."""
    try:
        listing = _scandir(project_dir)
    except OSError:
        return
    sessions: list[str] = []
    with listing:
        while True:
            try:
                entry = next(listing)
            except StopIteration, OSError:
                break
            budget.spend()
            try:
                if _is_real_folder(entry):
                    sessions.append(entry.path)
            except OSError:
                continue
    for session in sessions:
        subagents = Path(session, "subagents")
        if not _is_real_folder_path(subagents):
            continue
        for entry in _walk_files(subagents, budget, hidden=True):
            if entry.name.endswith(".meta.json"):
                yield Path(entry.path)


def last_runs(*project_dirs: Path) -> dict[str, str]:
    global _META_CACHE
    budget = _Budget(_LAST_RUNS_ENTRIES, _LAST_RUNS_SECONDS)
    cached = _META_CACHE[1] if _META_CACHE is not None and _META_CACHE[0] == project_dirs else {}
    fresh: dict[Path, tuple[int, int, str | None]] = {}
    newest: dict[str, float] = {}
    try:
        for path in (path for folder in project_dirs for path in _meta_paths(folder, budget)):
            try:
                stat = path.stat()
            except OSError:
                continue
            known = cached.get(path)
            if known is not None and known[:2] == (stat.st_mtime_ns, stat.st_size):
                agent_type = known[2]
            else:
                text = _read_text_or_none(path)
                if text is None:
                    continue
                agent_type = _agent_type(text)
            fresh[path] = (stat.st_mtime_ns, stat.st_size, agent_type)
            if agent_type is not None and stat.st_mtime > newest.get(agent_type, float("-inf")):
                newest[agent_type] = stat.st_mtime
    except _WalkBudget:
        # Keep what was found: the roster shows the newest runs seen, never an endless walk.
        _log_budget_once("last_runs")
    _META_CACHE = (project_dirs, fresh)
    return {agent_type: _iso_seconds(mtime) for agent_type, mtime in newest.items()}


def routines() -> list[Routine]:
    return [
        Routine(when="07:30", name="/daily · morning brief", planned=True),
        Routine(when="22:00", name="curator · nightly", planned=True),
        Routine(when="Sun 18:00", name="/weekly + /retro", planned=True),
    ]


def counts(vault: Path) -> VaultCounts:
    """Raises `_WalkBudget` past its bound: the counts are then unavailable, never partial."""
    budget = _Budget(_COUNTS_ENTRIES, _COUNTS_SECONDS)

    def count_files(folder: Path) -> int:
        if not _is_real_folder_path(folder):
            return 0
        return sum(1 for _ in _walk_files(folder, budget, hidden=False))

    return VaultCounts(
        knowledge=count_files(vault / "30-knowledge"),
        sources=count_files(vault / "40-sources"),
        inbox=count_files(vault / "00-inbox"),
    )


def git_chip(vault: Path) -> GitChip:
    return vault_git(vault)[0]


def _parse_status(raw: str) -> tuple[int, VaultChanges] | None:
    """The record count and the listable paths of a `status --porcelain -z --no-renames` answer,
    None when any record is not `XY path`. A private name is dropped from the list here and
    nowhere else, so what leaves this function is already safe to send."""
    # code_files imports the vault module, which imports this one: load it on first use.
    from viki_agent.code.code_files import is_private

    records = raw.split("\0")
    if records[-1] == "":
        records.pop()  # the terminator of the last record, or the whole of a clean answer
    listed: list[ChangedPath] = []
    eligible = 0
    for record in records:
        if len(record) < 4 or record[2] != " ":
            return None
        xy, path = record[:2], record[3:]
        if (
            len(path) > _MAX_CHANGED_PATH
            or any(ord(char) < 32 or 0xD800 <= ord(char) <= 0xDFFF for char in path)
            # An untracked folder ends with "/": cut it so no empty last part is tested.
            or is_private(path.removesuffix("/").split("/"))
        ):
            continue
        eligible += 1
        if len(listed) < _MAX_CHANGES:
            listed.append(ChangedPath(path=path, change=_change_kind(xy)))
    return len(records), VaultChanges(paths=listed, truncated=eligible > _MAX_CHANGES)


def _change_kind(xy: str) -> Literal["added", "modified", "deleted", "untracked", "conflicted"]:
    if "U" in xy or xy in ("AA", "DD"):
        return "conflicted"
    if xy == "??":
        return "untracked"
    if "D" in xy:
        return "deleted"
    return "added" if "A" in xy else "modified"


def _head_text(vault: Path) -> str | None:
    """The text of `<vault>/.git/HEAD` when `.git` is a real folder and HEAD a plain file, else
    None (a `.git` file, a link, a junction, a missing or refused HEAD)."""
    git_dir = vault / ".git"
    try:
        if not S_ISDIR(git_dir.lstat().st_mode) or git_dir.is_junction():
            return None
        try:
            (git_dir / "reftable").lstat()
        except FileNotFoundError:
            pass
        else:
            return None  # reftable keeps a fixed stub in HEAD; the real one is in that folder
        text = winproc._metadata_text(git_dir / "HEAD")
    except RuntimeError, OSError:
        return None
    if text is not None and text.rstrip("\r\n") == "ref: refs/heads/.invalid":
        return None
    return text


def _names_branch(head_text: str, branch: str) -> bool:
    """Whether HEAD's text alone gives `branch --show-current`'s answer: `ref: refs/heads/<b>`
    for a branch <b>, no `ref:` at all for a detached HEAD's empty answer. Git follows a branch
    that is itself a symbolic ref, so for one of those the text decides nothing."""
    text = head_text.rstrip("\r\n")
    if branch:
        return text == f"ref: refs/heads/{branch}"
    return not text.startswith("ref:")


# The last good answers per vault: (HEAD text, branch) and (short head, commit time). Each
# entry is replaced by one assignment, no lock: a lost race only repeats a command.
_BRANCH_SEEN: dict[Path, tuple[str, str]] = {}
_DATE_SEEN: dict[Path, tuple[str, str]] = {}


def vault_git(vault: Path) -> tuple[GitChip, VaultChanges | None]:
    """The git chip and the vault's changed paths from the same four lookups. The changes are
    None whenever the status read failed or its answer was malformed (the chip's dirty count is
    then None too); `dirty` counts every record, the list leaves private names out."""
    if _has_git_scope_override():
        return GitChip(branch="", head="", committed_at="", dirty=None), None
    # A vault's own repository settings are nobody's to trust, at any policy, so its lookups run
    # untrusted, and status stays out of submodules: their own settings name filter drivers
    # this read does not switch off.

    # Each normal lookup has a 5 s cap. A repo without detectable metadata needs one more
    # capped Git availability check, so the worst case is 25 s within the 60 s rail refresh.
    # These calls run in the read worker pool and must not strand the next poll.
    def try_git(*args: str, strip: bool = True) -> str | None:
        try:
            out = winproc.git(vault, *args, timeout=5.0)
        except Exception as exc:
            _warn_once(args[0], exc)
            return None
        return out.strip() if strip else out

    with winproc.untrusted_git():
        # --show-current succeeds with an empty value on detached HEAD and still names an
        # unborn branch. A failed branch lookup remains distinct from that successful empty one.
        head_text = _head_text(vault)
        seen = _BRANCH_SEEN.get(vault)
        cached = (
            seen[1] if seen is not None and head_text is not None and seen[0] == head_text else None
        )
        branch_read = None if cached is not None else try_git("branch", "--show-current")
        # Stored only when HEAD's text spells the answer and kept that text across the lookup,
        # so the pair is one state that only a new HEAD text can change.
        if (
            branch_read is not None
            and head_text is not None
            and _names_branch(head_text, branch_read)
            and _head_text(vault) == head_text
        ):
            _BRANCH_SEEN[vault] = (head_text, branch_read)
        head_read = try_git("rev-parse", "--short", "HEAD")
        if cached is not None:
            # A remembered branch stands only beside a head git still answers; a repository that
            # answers nothing else is asked again, as without the cache.
            branch_read = cached if head_read is not None else try_git("branch", "--show-current")
        seen_date = _DATE_SEEN.get(vault)
        if (
            head_text is not None
            and head_read is not None
            and seen_date is not None
            and seen_date[0] == head_read
        ):
            date_read = seen_date[1]
        else:
            # The short head comes back with the time, so the stored pair is one commit.
            log_read = try_git("log", "-1", "--format=%h %cI")
            short, space, date = (log_read or "").partition(" ")
            date_read = date if space else log_read
            if space and short == head_read and head_text is not None and head_read is not None:
                _DATE_SEEN[vault] = (head_read, date)
        # Unstripped: the first record of an unstaged change starts with a space.
        status = try_git(
            "status",
            "--porcelain",
            "-z",
            "--no-renames",
            "--ignore-submodules=all",
            "--untracked-files=normal",
            strip=False,
        )
        absent = (
            status is None
            and branch_read is None
            and head_read is None
            and date_read is None
            and _proved_not_repository(vault)
        )
    parsed = _parse_status(status) if status is not None else None
    if status is not None and parsed is None:
        # No record text reaches the log: only the fixed subcommand and a fixed type.
        _warn_once("status", ValueError())
    # Porcelain paths are relative to the repository's root, so below a bigger repository's top
    # they would name files outside the vault: list only when the vault is the top itself.
    # `.git` is a file in a linked worktree, and still marks its top. No extra git call.
    listable = parsed is not None and _is_work_tree_top(vault)
    branch = branch_read or ""
    head = head_read or ""
    ref_state = "branch" if branch else "detached" if branch_read == "" and head else "unknown"
    state = "known" if parsed is not None else "not_repository" if absent else "unknown"
    chip = GitChip(
        branch=branch,
        head=head,
        committed_at=date_read or "",
        dirty=parsed[0] if parsed is not None else None,
        state=state,
        ref_state=ref_state,
    )
    return chip, parsed[1] if parsed is not None and listable else None


def _is_work_tree_top(vault: Path) -> bool:
    try:
        (vault / ".git").lstat()
    except OSError:
        return False
    return True


def _warn_once(subcommand: str, exc: Exception) -> None:
    # Record only the fixed subcommand and exception type. Exception messages may include a
    # private path or Git stderr; neither belongs in the app log.
    key = (subcommand, type(exc).__name__)
    if key not in _LOGGED_GIT_FAILURES:
        _LOGGED_GIT_FAILURES.add(key)
        _LOGGER.warning("rails: git %s failed (%s)", *key)


def _proved_not_repository(vault: Path) -> bool:
    """A failed Git command alone cannot distinguish no repo from a broken or slow repo."""
    if _has_git_scope_override():
        return False
    try:
        if vault.resolve(strict=True) != vault.absolute():
            return False
        for folder in (vault, *vault.parents):
            try:
                (folder / ".git").lstat()
            except FileNotFoundError:
                continue
            return False  # directory, worktree file, or even a broken marker: uncertain
    except OSError:
        return False
    try:
        winproc.git(vault, "--version", timeout=5.0)
    except Exception:
        return False
    return True


def rails_read(vault: Path, *project_dirs: Path) -> Rails:
    """Everything the rails show; the module rules above say what each part holds."""
    agent_list: list[AgentInfo] = []
    count = VaultCounts(knowledge=0, sources=0, inbox=0)
    counts_state: Literal["ready", "error"] = "error"
    chip = GitChip(branch="", head="", committed_at="", dirty=None)
    changes: VaultChanges | None = None
    try:
        agent_list = agents(vault, last_runs(*project_dirs))
    except Exception as exc:
        _LOGGER.warning("rails: agents failed (%s)", type(exc).__name__)
    try:
        count = counts(vault)
        counts_state = "ready"
    except _WalkBudget:
        _log_budget_once("counts")
    except Exception as exc:
        _LOGGER.warning("rails: counts failed (%s)", type(exc).__name__)
    try:
        chip, changes = vault_git(vault)
    except Exception as exc:
        # Keep the other rails when an unexpected Git observation step raises outside
        # try_git. The fallback remains unknown and cannot certify a clean vault.
        _LOGGER.warning("rails: git failed (%s)", type(exc).__name__)
    return Rails(
        agents=agent_list,
        gates=[],
        routines=routines(),
        counts=count,
        git=chip,
        counts_state=counts_state,
        changes=changes,
    )
