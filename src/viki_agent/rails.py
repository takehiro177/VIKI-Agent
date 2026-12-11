"""Read-only data for the right rail and the status bar: the agents roster with their real last
runs, the planned routines, the vault counts and the git chip. Nothing here writes, holds a
file open, or reads outside the vault and the transcript project folder. Every function blocks:
the server calls them in a thread.

Rules (tests/acceptance/test_rails_accept.py pins them):
- agents(vault, last_runs): one AgentInfo per `<vault>/.claude/agents/*.md`, sorted by name.
  The frontmatter is the block between a first line `---` and the next `---` line, read as
  plain `key: value` lines (no YAML library; a value's surrounding quotes are dropped, and a
  bare YAML block-scalar indicator — `>`, `>-`, `|`, `|-`, ... — alone on the value's own line
  counts as an empty value, so its indented body folds in the same way as any wrapped plain
  value): `name` (the file stem when absent), `description` (one line: newlines collapsed to
  single spaces, stripped), `tools` (a plain comma-separated value, or an indented YAML `- item`
  sequence collected into that same comma-separated form, split and stripped, [] when absent),
  `model` ("" when absent). A file without frontmatter is skipped. `last_run` comes from
  `last_runs` by name ("" when the agent never ran).
- last_runs(project_dir): {agentType: ISO 8601 UTC, second precision, "Z" suffix} of the newest
  file per agentType over every `<project_dir>/*/subagents/**/*.meta.json` whose JSON object
  has a string `agentType`; unreadable or malformed files are skipped; a missing folder gives {}.
  A meta file is read again only when its size or modification time changed.
- routines(): the three planned rows, in this order, all planned=True until a schedule exists:
  ("07:30", "/daily · morning brief"), ("22:00", "curator · nightly"),
  ("Sun 18:00", "/weekly + /retro").
- counts(vault): files (not directories; any path part starting with "." excluded) anywhere under
  `30-knowledge/`, `40-sources/` and `00-inbox/`; a missing folder counts 0.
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
  (`--porcelain -z --no-renames`, read unstripped), the changed paths. `dirty` counts every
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
- read(vault, project_dir): a Rails from the four parts, each computed on its own; a part that
  raises is logged at WARNING (the exception type, never a path) and replaced by its empty
  value ([], routines(), VaultCounts(0, 0, 0), the empty chip), so one bad file never blanks
  the whole rail. `gates` is always [] — retired, but kept on the wire for the frontend's Rails
  type and fakes.
"""

from __future__ import annotations

import json
import logging
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from stat import S_ISDIR
from typing import Literal

from viki_agent import winproc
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


def _read_text(path: Path) -> str:
    """UTF-8 text of `path` (CRLF is normalised by text-mode read; a leading BOM is stripped
    here, since plain "utf-8" decoding leaves it in). "" when the file can't be read."""
    return _read_text_or_none(path) or ""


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
    "", so its folded body joins in exactly the same way, and an indented `- item` continuation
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
        if key is not None and line.startswith((" ", "\t")):
            item = line.strip()
            if item.startswith("- ") and (key in sequence_keys or fields[key] == ""):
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


def agents(vault: Path, last_runs: dict[str, str]) -> list[AgentInfo]:
    folder = vault / ".claude" / "agents"
    try:
        paths = [p for p in folder.iterdir() if p.is_file() and p.suffix == ".md"]
    except FileNotFoundError:
        return []
    out: list[AgentInfo] = []
    for path in paths:
        fields = _parse_frontmatter(_read_text(path))
        if fields is None:
            continue
        name = fields.get("name") or path.stem
        tools = [tool.strip() for tool in fields.get("tools", "").split(",") if tool.strip()]
        out.append(
            AgentInfo(
                name=name,
                description=fields.get("description", ""),
                tools=tools,
                model=fields.get("model", ""),
                last_run=last_runs.get(name, ""),
            )
        )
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


# The last scan of one project folder: path -> (mtime_ns, size, agentType) of each meta file.
_META_CACHE: tuple[Path, dict[Path, tuple[int, int, str | None]]] | None = None


def last_runs(project_dir: Path) -> dict[str, str]:
    global _META_CACHE
    try:
        paths = list(project_dir.glob("*/subagents/**/*.meta.json"))
    except FileNotFoundError:
        return {}
    cached = _META_CACHE[1] if _META_CACHE is not None and _META_CACHE[0] == project_dir else {}
    fresh: dict[Path, tuple[int, int, str | None]] = {}
    newest: dict[str, float] = {}
    for path in paths:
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
    _META_CACHE = (project_dir, fresh)
    return {agent_type: _iso_seconds(mtime) for agent_type, mtime in newest.items()}


def routines() -> list[Routine]:
    return [
        Routine(when="07:30", name="/daily · morning brief", planned=True),
        Routine(when="22:00", name="curator · nightly", planned=True),
        Routine(when="Sun 18:00", name="/weekly + /retro", planned=True),
    ]


def counts(vault: Path) -> VaultCounts:
    def count_files(folder: Path) -> int:
        if not folder.is_dir():
            return 0
        return sum(
            1
            for p in folder.rglob("*")
            if p.is_file() and not any(part.startswith(".") for part in p.relative_to(folder).parts)
        )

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
            "status", "--porcelain", "-z", "--no-renames", "--ignore-submodules=all", strip=False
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


def rails_read(vault: Path, project_dir: Path) -> Rails:
    """Everything the rails show; see the module rules (`read` in the text above)."""
    agent_list: list[AgentInfo] = []
    count = VaultCounts(knowledge=0, sources=0, inbox=0)
    counts_state: Literal["ready", "error"] = "error"
    chip = GitChip(branch="", head="", committed_at="", dirty=None)
    changes: VaultChanges | None = None
    try:
        agent_list = agents(vault, last_runs(project_dir))
    except Exception as exc:
        _LOGGER.warning("rails: agents failed (%s)", type(exc).__name__)
    try:
        count = counts(vault)
        counts_state = "ready"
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
