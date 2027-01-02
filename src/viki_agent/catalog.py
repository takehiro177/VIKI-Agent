"""Read-only reader for the vault's Claude Code transcripts: history pages, the sessions list and
search. No database and no persisted index: files are read on demand and cached in memory only.

Transcripts are `~/.claude/projects/<project>/<session_id>.jsonl`, where `<project>` is the
vault's path with every character other than an ASCII letter or digit replaced by "-" (the
CLI's rule; Windows paths compare case-insensitively, so VS Code's "c--…" and this app's "C--…"
are one folder). On POSIX an absolute vault path is resolved first; on macOS it is then
NFC-normalized, matching the CLI's own build, while on Linux the raw realpath is kept, since the
Linux CLI names its transcripts folder that way. The reader never writes, never holds a file open,
and reads UTF-8 with errors="replace". Every public method blocks: call it in a thread.

Rules (tests/acceptance/test_catalog_accept.py pins them):

The conversation chain. Ported from claude-agent-sdk (`_internal/sessions.py`; Copyright (c)
2025 Anthropic, PBC; MIT License), the walk from 0.2.152 (`_build_conversation_chain`) and the
repair of parallel tool calls from 0.2.205 (`_recover_orphaned_parallel_tool_results`); keep this
attribution with the port:
- Entries are JSON objects with a string `uuid` and a type among user, assistant, system,
  attachment, progress. Corrupt lines are skipped.
- The leaf: from every entry that no other entry names as its parentUuid, walk up to the nearest
  user or assistant entry, or a command's saved answer. Prefer leaves that are not isSidechain,
  teamName or isMeta; among them take the latest in file order. A rewound branch (a
  reply the user edited away) is therefore not in the chain.
- Walk from the leaf to the root via parentUuid; stop at a uuid seen before. Unlike the SDK, a
  compact_boundary system entry (whose parentUuid is null) continues the walk at its
  logicalParentUuid, so older pages reach the conversation before a compaction. Claude Code can
  name an entry there that it never wrote; the boundary's own record of the messages it kept
  (compactMetadata.preservedSegment.tailUuid) then says where the conversation goes on. A link
  that still leads nowhere, as after a crash, goes to the entry written before it. The boundary
  stays in the chain (the mapper turns it into `compacted`; it drops the isCompactSummary).
- A reply that calls several tools at once forks the file: one assistant entry per call, all
  with the reply's message.id, and each result under its own call. The walk follows one branch,
  so the calls and results it missed of every reply on the chain are put back after that reply's
  last entry on the chain, calls first, each group in time order. A rewound reply has no entry on
  the chain, so nothing of it comes back.

history(session_id, before_uuid=None, until=None) → HistoryPage:
- Kept entries: the chain minus isSidechain entries and minus entries timestamped at or after
  `until` (ISO 8601 UTC; the live log has those).
- A turn starts at each kept user entry that maps to a user.message (one sent into a running reply
  belongs to that reply's turn); entries before the first such entry form one leading turn. A page
  takes whole turns, newest first, until it holds PAGE_TURNS of them or has reached PAGE_ENTRIES
  entries — the turn that crosses either line comes whole, so a tool_use and its result never
  straddle a page. The page then keeps only the newest of those turns that fit HISTORY_PAGE_BYTES;
  the rest start the next page. A newest turn over that budget on its own keeps its messages and
  its newest steps, and `omitted_steps` counts the older ones left out.
- Newest page first: with before_uuid None the page ends at the last kept entry; otherwise just
  before the entry `before_uuid`. An unknown before_uuid, or a missing transcript, gives an
  empty page with next_before_uuid None.
- events: the page's entries oldest first through one Mapper for the page
  (Mapper(vault=str(vault), mode="default").entry), seeded with the subagent tool_use ids
  launched before the page so a background agent's close is not dropped. next_before_uuid: the
  uuid of the page's first entry when older kept entries exist, else None.

sessions() → list[SessionRow], newest `modified` first:
- One row per `<name>.jsonl` directly in the project folder. Skipped: a file whose first entry
  is isSidechain, and a file with no title and no first prompt.
- first_prompt: the first entry that maps to a user.message (mapper.entry rules), as typed:
  "/cmd args" for a command, else its text; whitespace runs collapsed to one space, cut to
  PROMPT_LEN characters ("…" last if cut).
- title: the last `custom-title` entry's customTitle, else the title a handed-over first prompt
  came with, else the last `ai-title` entry's aiTitle, else first_prompt; collapsed and cut the
  same way to TITLE_LEN.
- entrypoint: the first user or assistant entry's `entrypoint`, "" if none; other: entrypoint
  not in MAIN_ENTRYPOINTS.
- modified: the newest `timestamp` in the file, else the file's mtime, as ISO 8601 UTC with
  milliseconds and "Z" (session.now_iso's format). cli_version: the last `version` in the file.

search(query) → list[SearchHit]:
- The query is NFKC-normalised, stripped and its whitespace collapsed; too short → []. The
  minimum is 2 characters when the normalised query is pure ASCII, else 1 (a single CJK
  character is already a selective search, unlike a single Latin letter). Query, titles and text
  are compared folded, by the search inside one chat's own rule (conversation_search.match_span):
  width, case and compatibility spellings are equal.
- Only sessions that are not `other`. A title containing the query is one hit (role "title",
  at ""); it comes from the listed row, so it stands even when the transcript behind it has
  gone. Transcript lines are scanned as bytes for a part of the query (_line_probes; ASCII
  lower-cased on both sides, or the whole line when a part holds a cased letter of another
  script), and only hit lines are parsed, so text that spells that part in another width is missed;
  a line counts only when the query is in text the user or VIKI wrote:
  the text of a user.message or text.done that mapper.entry makes from it (never tool input or
  output, thinking, or JSON keys). role: "user" or "assistant".
- snippet: that text as one line (whitespace collapsed), at most SNIPPET_LEN characters around
  the first match, with "…" where it was cut. at: the entry's timestamp.
- At most HITS_PER_SESSION hits per session (title first, then file order); sessions newest
  first; at most SEARCH_LIMIT hits in all, and a cut answer is partial (`hit_limit`).

exists(session_id): the project folder has `<session_id>.jsonl`.

Recorded roots. Unbound, only the vault's project is read. With a RootLookup bound
(bind_roots), a session VIKI recorded in another folder is read from that folder's project:
exists, transcript_path, history and conversation_chain find its file there, and history pages and
search anchors map tool paths relative to that folder. sessions() and search add each recorded
session whose project is not the vault's after the vault's own files, from one snapshot of the
lookup per listing and one per search; the deadline, ordering and `omitted` rules above cover
them. An unrecorded transcript of another folder is not listed. A snapshot that raises makes the
listing `error` (reason `read_failed`) carrying only the vault's own rows, so search answers
`error`; it logs one WARNING with no ids.

conversation_chain(session_id, until=None, cancelled=never) → ConversationChain: history's kept
entries minus any whose uuid is not a canonical UUID, taken from the same cached chain, with the
chain's status.

Caching (memory only): a session's row per (path, size, mtime), at most ROW_CACHE of them. A
changed file is read again within its read budget. Growth and a newline at the old boundary do
not establish that its prefix is unchanged, so a scan keeps the SHA-256 of the whole lines it
parsed: when the file still begins with exactly those bytes, only the lines after them are parsed,
and otherwise all of them are. Reading and hashing leave the interpreter lock free; parsing a
transcript of tens of MB holds it, which stalled every other request. The chains of the most
recently read sessions are checked against (size, mtime) before reuse and bounded by both
CHAIN_CACHE entries and CHAIN_CACHE_BYTES of source bytes — the newest entry is never evicted. The
caches are shared by the server's worker threads, so each takes a lock.

Read budgets. Every constant below is module-level and patchable in tests; the time
budgets take an injected `clock` and are checked between files, so one file's read can overshoot
a deadline by that file's own cost.
- A transcript at or under FULL_READ_BYTES is read whole. A larger one is read from its newest
  TAIL_WINDOW_BYTES only (history and search), plus its first HEAD_WINDOW_BYTES for the row scan.
  A window read is open → seek → read → close, and a tail window's leading partial line is
  dropped. The chain then ends where the window does, exactly as it ends at an unresolvable
  parentUuid, and every page built from it is status="partial", reason="tail_budget".
- A search or written_files read that saw its transcript change is retried up to READ_ATTEMPTS
  reads in all, each retry charged to the call's byte budget and checked against its deadline; only
  a read the file stayed unchanged across is used.
- A cold chain parse holds one of PARSE_PERMITS permits and re-checks the cache after acquiring
  it, so several readers of one cold file parse it once. A call waits at most PARSE_WAIT_S for
  the permit, in PARSE_WAIT_SLICE_S slices so that a cancelled caller stops within one, and at
  most PARSE_WAITERS calls wait at once; the rest are status="busy". Listing and search never
  take the permit: they hold one file's bytes at a time.
- list_sessions scans uncached files newest-mtime first and stops at LIST_DEADLINE_S. Unscanned
  and unreadable files are counted in `omitted`, which makes the listing `partial`; a file the
  CLI pruned mid-listing is an ordinary absence, not an error.
- run_search checks, between sessions, cancelled(), then SEARCH_DEADLINE_S, then
  SEARCH_SCAN_BYTES, and trims its encoded result to SEARCH_RESPONSE_BYTES. The reason that
  stopped it wins; last of all, a scan that reached every session but could not open one of their
  transcripts answers `read_failed`. QUERY_MAX_CHARS is the admission bound on the raw query:
  server.py refuses a longer one before calling here.
- written_files(session_ids) checks the same three budgets in the same order between the listed
  chats (SEARCH_DEADLINE_S from the call's start, SEARCH_SCAN_BYTES through _read_cost) and reads
  each transcript whole, or from its newest TAIL_WINDOW_BYTES when over FULL_READ_BYTES, as raw
  lines: a line is parsed only when it names a write tool or flags an error, and it never takes
  the parse permit nor touches the chain cache or a chain. It lists the main chain's Write, Edit,
  MultiEdit and NotebookEdit calls except those whose tool_result is an error; a rewound branch
  still counts, since it wrote to disk. One snapshot of the recorded roots serves the call, and
  nothing is kept after it.

Memory note: one session can be hundreds of MB and grows every turn, which invalidates its cache
entries. So lines are iterated from the file's bytes, never split into a second copy, and the
sessions scan and search keep running values only; only a chain holds parsed entries. A chain
retains roughly half its file's bytes as live Python objects, which is why the chain cache is
bounded by bytes and not only by how many sessions are in it. None of the budgets above bounds
the Python heap or the process: they bound source bytes and counts. Measured on a dict-heavy
synthetic corpus a cold parse peaks at ~3.1x the bytes parsed and a retained chain holds
0.5-2.1x its source bytes, so the defaults put the catalog's own ceiling near 2.2 GiB — finite
and documented, not small.
"""

from __future__ import annotations

import hashlib
import io
import itertools
import json
import logging
import os
import re
import sys
import threading
import time
import traceback
import unicodedata
from collections import OrderedDict
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from stat import S_ISREG
from typing import TYPE_CHECKING, Any, Literal, Protocol

from viki_agent import osfs
from viki_agent.conversations.artifacts import MAX_ARTIFACT_PATH_BYTES, MAX_ARTIFACT_PATH_CHARS
from viki_agent.conversations.continuation import Gap, shown_prompt
from viki_agent.drivers.claude.mapper import (
    _SUBAGENT_TOOLS,
    Mapper,
    is_command_answer,
    reply_stopped,
)
from viki_agent.drivers.images import HistoryMedia
from viki_agent.events import (
    Event,
    HandoverReturned,
    SearchHit,
    SearchResult,
    SessionRow,
    SessionsResult,
    SubagentDone,
    SubagentStarted,
    TextDone,
    ThinkingDone,
    ToolDone,
    ToolStarted,
    TurnDone,
    Usage,
    UserMessage,
    history_item,
)

if TYPE_CHECKING:
    from viki_agent.conversations.conversation_search import Budget

log = logging.getLogger(__name__)

MAIN_ENTRYPOINTS = frozenset({"claude-vscode", "claude-desktop", "cli", "viki-agent"})
PAGE_TURNS = 20
# The second bound on a page, and the one that binds on a modern session. PAGE_TURNS counts the
# user's prompts, and a turn is not small: measured on a real live transcript, the
# newest 20 turns are 4,715 events and 2.35 MB of JSON in one WebSocket frame, which the browser
# parses, folds through the reducer and mounts before anyone types anything. Entries, not events,
# because this is decided before any mapping — so the bound caps the work as well as the payload,
# and every event comes from exactly one entry. At the ~500 bytes per event measured there, this
# keeps an ordinary page inside WS_MAX_SIZE, the only size this repo has ever called reasonable
# for a frame. It rounds up to a whole turn and so cannot bound a single enormous turn — and
# that rounding is deliberate, not a shortcut: see _page_start. HISTORY_PAGE_BYTES bounds that one.
PAGE_ENTRIES = 1000
TITLE_LEN = 80
PROMPT_LEN = 200
SNIPPET_LEN = 120
HITS_PER_SESSION = 3
SEARCH_LIMIT = 50
CHAIN_CACHE = 8
# The chain cache's real bound. CHAIN_CACHE counts files, which says nothing about memory: a
# cached chain retains roughly half its file's bytes as live Python objects (measured: 145 MB
# from a 276 MB transcript), so eight large sessions would hold over a gigabyte for the life of
# the process — nothing ever drops a chain, not even closing the session. Source bytes are the
# proxy because they are the one size known before the parse. Sized so a large real
# corpus (325 MB across 81 files, one of them 263 MB) still fits: a budget that evicts the
# session being read would turn every "load older" click into a full re-parse, which is worse
# than the unbounded cache it replaces. It exists to cap the growth case, not the usual one.
CHAIN_CACHE_BYTES = 512 * 1024 * 1024
# Read budgets (see the module docstring). Sized from measurements on a 200 MiB
# synthetic corpus: ~4.3 ms per MiB parsed, a heap peak of ~3.1x the bytes parsed, and ~1.2 ms
# per MiB for a search's byte scan.
# The largest real transcripts measured are ~265 MiB, so nearly all parse whole (a ~0.8 GiB peak);
# 512 MiB would mean a ~1.6 GiB peak instead.
FULL_READ_BYTES = 256 * 1024 * 1024
TAIL_WINDOW_BYTES = 64 * 1024 * 1024
HEAD_WINDOW_BYTES = 4 * 1024 * 1024
# One permit, because the GIL serialises the parse anyway: two concurrent cold parses of one
# 96 MiB file took 0.96 s of wall time against 0.41 s alone, and held two 3x heap peaks at once.
# With one permit the re-check in _chain_for is single flight per file; raising this would need
# a per-file in-flight table to keep that true.
PARSE_PERMITS = 1
PARSE_WAIT_S = 5.0
# The permit wait runs in slices this long, so a waiting caller that has gone away (a
# superseded search) notices within about one slice and frees its request slot instead of
# holding it for the whole wait — measured at 49 to 101 ms while another request's parse runs,
# since the parse holds the interpreter. The request that holds the permit and parses keeps its
# slot until its own parse ends, even if it is itself superseded.
PARSE_WAIT_SLICE_S = 0.05
PARSE_WAITERS = 4
# LRU bound on the row cache. An entry is small (a row of seven short strings), so this is about
# not growing without limit across a long-running process, not a footprint anyone would notice.
ROW_CACHE = 4096
LIST_DEADLINE_S = 5.0
SEARCH_DEADLINE_S = 2.0
SEARCH_SCAN_BYTES = 2 * 1024 * 1024 * 1024
SEARCH_RESPONSE_BYTES = 256 * 1024
# Reads of one transcript that search and written_files make while it keeps changing under them.
READ_ATTEMPTS = 3
# Code points of the raw query. Enforced by server.py before any read (a 400), not here: this
# module's floor and NFKC rules still decide what a short query means.
QUERY_MAX_CHARS = 256
# The tools whose calls write a file. Mirrors messaging.bot_fence.WRITE_TOOLS, which a test pins
# equal: importing it here would make this module depend on the messaging layer.
WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
# The most roots one RootLookup snapshot lists, so a snapshot with fewer is complete. Mirrors
# session_roots.MAX_ROOT_ROWS, which a test pins equal: importing it would be an import cycle,
# since session_roots loads this module.
MAX_ROOT_ROWS = 4096

# A canonical, lowercase UUID (the shape of a transcript filename's stem). Anything else is
# treated as missing, defense in depth: session ids become file paths.
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
# The CLI's project-folder naming rule: every non-alphanumeric character becomes "-".
_SANITIZE_RE = re.compile(r"[^a-zA-Z0-9]")
_MAX_SANITIZED = 200
# Entry types that carry a uuid/parentUuid chain link (ported from the SDK's
# _TRANSCRIPT_ENTRY_TYPES).
_CHAIN_TYPES = frozenset({"user", "assistant", "progress", "system", "attachment"})
# What a read of one transcript could see. The same values HistoryPage.status reports: a page is
# only ever as complete as the chain it came from.
_ChainStatus = Literal["complete", "partial", "missing", "busy", "unreadable"]
# Mirrors events.SearchResult.reason. Named here so the local that carries one while run_search
# decides between them can be typed; a value events.py does not know would not type-check.
_SearchReason = Literal[
    "",
    "time_budget",
    "scan_budget",
    "file_budget",
    "response_budget",
    "listing_partial",
    "hit_limit",
    "cancelled",
    "read_failed",
    "project_unreadable",
]
# What the raw-line prefilter of written_files looks for: a write tool's call, or an error flag in
# either of the spellings a JSON writer produces.
_WRITE_NAMES = tuple(f'"{name}"'.encode() for name in sorted(WRITE_TOOLS))
_TOOL_USE = b'"tool_use"'
_ERROR_FLAGS = (b'"is_error":true', b'"is_error": true')
_CONTROL_RE = re.compile(r"[\x00-\x1f]")


@dataclass(frozen=True)
class HistoryPage:
    events: list[Event]
    next_before_uuid: str | None  # the next older page's before_uuid; None at the start
    # How much of the transcript this page could see. `partial` pages come from the tail
    # window of an over-budget transcript; `busy`, `missing` and `unreadable` carry no events.
    status: _ChainStatus = "complete"
    reason: Literal["", "tail_budget", "read_failed"] = ""
    omitted_steps: int = 0  # tool steps left out of an oversized turn
    # Why the read failed, as a code with no id or text. The reader that sets it has logged it.
    failure: str = ""


# The serialized budget of one history page. Both agents' readers fit their pages to it, and the
# server refuses a page over it (server.MAX_HISTORY_BYTES).
HISTORY_PAGE_BYTES = 2 << 20
# Room for what a page carries around its events: the keys, the cursor, the notes.
_PAGE_WRAPPER_BYTES = 512


# Stands in a `whole_history` where messages are missing that nobody counted.
UNREAD = UserMessage(text="", earlier=(Gap(1),))


def history_page_bytes(events: Sequence[Event]) -> int:
    """The encoded size of `events` as the array a history page carries. Less one bracket, it
    counts each event with its comma, so the sizes of parts add up."""
    return len(json.dumps([history_item(e) for e in events], separators=(",", ":")))


@dataclass(frozen=True)
class ConversationChain:
    status: _ChainStatus
    entries: list[dict[str, Any]]


@dataclass(frozen=True)
class WrittenFile:
    """One file a chat wrote: its raw path as the transcript holds it, the folder the chat ran
    in (None: the vault), the newest write's time (a 24-character UTC stamp) and the write count."""

    session_id: str
    path: str
    root: Path | None
    at: str
    writes: int


@dataclass(frozen=True)
class WrittenScan:
    files: list[WrittenFile]
    state: Literal["ready", "partial"]
    reason: Literal["", "cancelled", "time_budget", "scan_budget", "file_budget", "read_failed"] = (
        ""
    )
    scanned: int = 0
    total: int = 0  # chats asked for, once deduplicated and checked as ids


class RootLookup(Protocol):
    """The folders VIKI recorded its sessions in (session_roots.SessionRoots)."""

    def root_of(self, session_id: str) -> Path | None: ...

    def roots_for(self, session_ids: list[str]) -> Mapping[str, Path]: ...

    # Every recorded session's folder, and whether the cap cut the snapshot short.
    def transcript_roots_page(self) -> tuple[Mapping[str, Path], bool]: ...


def _simple_hash(text: str) -> str:
    """The Claude Code CLI's 32-bit string hash in base 36, over the text's UTF-16 units: the
    suffix of a long folder's name."""
    value = 0
    units = text.encode("utf-16-le", "surrogatepass")
    for low, high in zip(units[::2], units[1::2], strict=True):
        value = ((value << 5) - value + (high << 8 | low)) & 0xFFFFFFFF
    if value >= 0x80000000:
        value -= 0x100000000
    value = abs(value)
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while value:
        value, rest = divmod(value, 36)
        out = digits[rest] + out
    return out or "0"


# How much of a transcript's start is read to find its `cwd`, which its first message can come
# before: up to 128 KiB of quoted chat, and more once its JSON is escaped.
_CWD_PEEK_BYTES = 512 * 1024
_CWD_PEEK_FILES = 3


def _first_cwd(path: str) -> str | None:
    """The `cwd` of the first record of a transcript that has one, from its first 512 KiB."""
    try:
        with open(path, "rb") as handle:
            head = handle.read(_CWD_PEEK_BYTES)
    except OSError:
        return None
    for line in head.splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if isinstance(record, dict) and isinstance(record.get("cwd"), str):
            return record["cwd"]
    return None


def _same_path(left: str, right: str) -> bool:
    return os.path.normcase(os.path.normpath(left)) == os.path.normcase(os.path.normpath(right))


def _records_path(folder: Path, text: str) -> bool:
    """Whether a transcript in `folder` records `text` as its working folder."""
    seen = 0
    try:
        with os.scandir(osfs.long_path(folder)) as entries:
            for entry in entries:
                if not entry.name.endswith(".jsonl") or not entry.is_file():
                    continue
                cwd = _first_cwd(osfs.long_path(folder / entry.name))
                if cwd is not None:
                    return _same_path(cwd, text)
                seen += 1
                if seen >= _CWD_PEEK_FILES:
                    break
    except OSError:
        return False
    return False


def _long_project_dir(claude_home: Path, text: str, sanitized: str) -> Path:
    """The folder Claude Code writes for a path whose sanitized name passes 200 characters:
    `<first 200 characters>-<hash>`. The exact name is the CLI's own and wins when it exists.
    Otherwise (a CLI that hashes differently) a folder under `projects/` starting with
    `<first 200 characters>-` counts only if it is the only one and one of its transcripts
    records this path as its working folder: sibling projects share that prefix. Else the exact
    name, whose folder may not exist before the first chat."""
    projects = claude_home / "projects"
    prefix = sanitized[:_MAX_SANITIZED] + "-"
    exact = projects / (prefix + _simple_hash(text))
    if not _is_dir(exact):
        matches: list[Path] = []
        try:
            with os.scandir(osfs.long_path(projects)) as entries:
                for entry in entries:
                    if entry.name.startswith(prefix) and entry.is_dir():
                        matches.append(projects / entry.name)
        except OSError:
            matches = []
        if len(matches) == 1 and _records_path(matches[0], text):
            return Path(osfs.long_path(matches[0]))
    return Path(osfs.long_path(exact))


def _is_dir(path: Path) -> bool:
    try:
        return os.path.isdir(osfs.long_path(path))
    except OSError:
        return False


def _project_name(vault: Path) -> tuple[str, str]:
    """The CLI's spelling of the root and its sanitized project name before shortening."""
    text = str(vault)
    if sys.platform != "win32" and os.path.isabs(text):
        # The SDK's rule: resolve symlinks first. macOS then NFC-normalizes, matching the CLI's
        # own build, which reads the on-disk (NFD-tolerant) name back as NFC; the Linux CLI names
        # the folder from the raw realpath, so Linux must not normalize.
        text = os.path.realpath(text)
        if sys.platform == "darwin":
            text = unicodedata.normalize("NFC", text)
    # JavaScript counts UTF-16 units: a character past U+FFFF, such as an emoji, is two.
    return text, _SANITIZE_RE.sub(lambda found: "--" if found[0] > "\uffff" else "-", text)


_MAX_PATH = 260  # Windows' limit for a plain path
_TRANSCRIPT_ROOM = 80  # what a chat's transcript, or one of its agents', adds to the folder


def project_dir(claude_home: Path, vault: Path) -> Path:
    """The folder holding the vault's transcripts."""
    text, sanitized = _project_name(vault)
    if len(sanitized) <= _MAX_SANITIZED:
        folder = claude_home / "projects" / sanitized
        if len(str(folder)) + _TRANSCRIPT_ROOM < _MAX_PATH:
            return folder
        return Path(osfs.long_path(folder))
    return _long_project_dir(claude_home, text, sanitized)


def _iter_lines(raw: bytes) -> Iterator[bytes]:
    """Non-blank lines of `raw`, CRLF-tolerant, one at a time via `io.BytesIO` rather than
    `bytes.splitlines()` — which would hold a second full-size copy of `raw` (as a list of line
    objects) alongside it. See the module docstring's memory note."""
    for line in io.BytesIO(raw):
        stripped = line.rstrip(b"\r\n")
        if stripped.strip():
            yield stripped


def _stat_for_read(path: Path) -> os.stat_result | Literal["missing", "unreadable"]:
    """`path`'s stat, or why it cannot be read. A transcript the CLI deleted or has not written
    yet is `missing`; anything else — a lock, an ACL, a drive that went away — is `unreadable`,
    which the caller reports instead of showing an empty conversation."""
    try:
        return path.stat()
    except FileNotFoundError, NotADirectoryError:
        return "missing"
    except OSError:
        return "unreadable"


def _read_cost(size: int) -> int:
    """The source bytes one read of a file this size holds: the whole file, or a single tail
    window and its leading boundary probe once it is over FULL_READ_BYTES."""
    return min(size, TAIL_WINDOW_BYTES + 1) if size > FULL_READ_BYTES else size


def _window(
    path: Path, start: int, length: int, cancelled: Callable[[], bool] | None = None
) -> bytes:
    """`length` bytes of `path` from `start`: open, seek, read, close. The handle lives inside
    this call and nothing else, so a window read holds a file open for less time than reading it
    whole does (hard rule 1)."""
    with path.open("rb") as fh:
        fh.seek(start)
        if cancelled is None:
            return fh.read(length)
        buffer = io.BytesIO()
        while length:
            if cancelled():
                raise InterruptedError
            chunk = fh.read(min(length, 1 << 20))
            if not chunk:
                break
            buffer.write(chunk)
            length -= len(chunk)
        return buffer.getvalue()


def _tail_window(path: Path, size: int, window: int | None = None) -> bytes:
    """The newest `window` bytes of `path` (TAIL_WINDOW_BYTES, read at call time, when None),
    from the first whole line in them.

    A window usually starts mid-line, and that fragment is dropped whole. Most fragments are not
    JSON objects and would be dropped as corrupt anyway, but a torn write can leave a suffix that
    parses, and half an entry must never reach a chain. The read starts one byte early so the
    single rule "everything after the first newline" also covers a window that happens to begin
    exactly at a line start: that byte is then the newline ending the previous line, and the
    window keeps its first line instead of losing it to the rule."""
    if window is None:
        window = TAIL_WINDOW_BYTES
    begin = size - window
    if begin <= 0:
        return _window(path, 0, size)
    raw = _window(path, begin - 1, window + 1)
    cut = raw.find(b"\n")
    return raw[cut + 1 :] if cut != -1 else b""


def _parse_lines(raw: bytes) -> list[dict[str, Any]]:
    """Every line of `raw` that parses as a JSON object, in order. Corrupt lines and non-object
    lines are skipped; CRLF and invalid UTF-8 bytes (replaced) are tolerated."""
    entries: list[dict[str, Any]] = []
    for line in _iter_lines(raw):
        try:
            obj = json.loads(line.decode("utf-8", errors="replace"))
        except ValueError, RecursionError:
            continue
        if isinstance(obj, dict):
            obj["_viki_source_revision"] = hashlib.sha256(line).hexdigest()
            entries.append(obj)
    return entries


def _read_entries(path: Path) -> list[dict[str, Any]]:
    """The entries of `path` within the read budget: every line of the file when it is at or
    under FULL_READ_BYTES, else every line of its newest TAIL_WINDOW_BYTES.

    Raises OSError: a transcript that cannot be read is an observation the caller reports, not
    an empty conversation. The size comes from this call's own stat rather than the caller's, so
    the one place that decides "whole or window" is the one place that reads."""
    size = path.stat().st_size
    if size <= FULL_READ_BYTES:
        return _parse_lines(_window(path, 0, size))
    return _parse_lines(_tail_window(path, size))


def _build_chain(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The leaf-and-walk chain (see the module docstring), root first."""
    if not entries:
        return []
    # Claude Code can write an older part of the chat again after a compaction, under the same
    # uuids. The first writing counts: from the second, the walk would run in a circle.
    by_uuid: dict[str, dict[str, Any]] = {}
    for entry in entries:
        by_uuid.setdefault(entry["uuid"], entry)
    entries = list(by_uuid.values())
    index = {uid: i for i, uid in enumerate(by_uuid)}

    def resolve_parent(entry: dict[str, Any]) -> dict[str, Any] | None:
        parent = entry.get("parentUuid")
        if parent:
            return by_uuid.get(parent) or written_before(entry)
        if entry.get("type") == "system" and entry.get("subtype") == "compact_boundary":
            logical = entry.get("logicalParentUuid")
            if not logical:
                return None
            kept = by_uuid.get(logical) or by_uuid.get(_kept_tail(entry))
            return kept or written_before(entry)
        return None

    def written_before(entry: dict[str, Any]) -> dict[str, Any] | None:
        """The main entry before `entry` in the file, whose own link leads nowhere. None at the
        start of a tail window, and for a side agent's entry."""
        if entry.get("isSidechain"):
            return None
        for at in range(index[entry["uuid"]] - 1, -1, -1):
            if not entries[at].get("isSidechain"):
                return entries[at]
        return None

    parent_uuids = {e["parentUuid"] for e in entries if e.get("parentUuid")}
    terminals = [e for e in entries if e["uuid"] not in parent_uuids]

    leaves: list[dict[str, Any]] = []
    for terminal in terminals:
        cur: dict[str, Any] | None = terminal
        seen: set[str] = set()
        while cur is not None:
            uid = cur["uuid"]
            if uid in seen:
                break
            seen.add(uid)
            if cur.get("type") in ("user", "assistant") or is_command_answer(cur):
                leaves.append(cur)
                break
            cur = resolve_parent(cur)
    if not leaves:
        return []

    main_leaves = [
        leaf
        for leaf in leaves
        if not leaf.get("isSidechain") and not leaf.get("teamName") and not leaf.get("isMeta")
    ]
    candidates = main_leaves or leaves
    leaf = max(candidates, key=lambda e: index[e["uuid"]])

    chain: list[dict[str, Any]] = []
    seen2: set[str] = set()
    cur = leaf
    while cur is not None:
        uid = cur["uuid"]
        if uid in seen2:
            break
        seen2.add(uid)
        chain.append(cur)
        cur = resolve_parent(cur)
    chain.reverse()
    return _restore_parallel_tools(by_uuid, chain, seen2)


def _kept_tail(boundary: dict[str, Any]) -> str:
    """The last message a compaction kept, by its boundary's own record; "" without one."""
    record = boundary.get("compactMetadata")
    segment = record.get("preservedSegment") if isinstance(record, dict) else None
    tail = segment.get("tailUuid") if isinstance(segment, dict) else None
    return tail if isinstance(tail, str) else ""


def _message_id(entry: dict[str, Any]) -> str | None:
    """The API `message.id` every entry of one reply shares; None for any other entry."""
    message = entry.get("message")
    if entry.get("type") != "assistant" or not isinstance(message, dict):
        return None
    message_id = message.get("id")
    return message_id if isinstance(message_id, str) and message_id else None


def _call_ids(entry: dict[str, Any], kind: Literal["tool_use", "tool_result"]) -> list[str]:
    """The tool calls an entry's blocks of `kind` make or answer."""
    message = entry.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if not isinstance(content, list):
        return []
    field = "id" if kind == "tool_use" else "tool_use_id"
    ids = [b.get(field) for b in content if isinstance(b, dict) and b.get("type") == kind]
    return [call_id for call_id in ids if isinstance(call_id, str)]


def _is_tool_result(entry: dict[str, Any]) -> bool:
    message = entry.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    return (
        entry.get("type") == "user"
        and bool(entry.get("parentUuid"))
        and isinstance(content, list)
        and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content)
    )


def _same_writer(a: dict[str, Any], b: dict[str, Any]) -> bool:
    return bool(a.get("isSidechain")) == bool(b.get("isSidechain")) and a.get("agentId") == b.get(
        "agentId"
    )


def _time_key(entry: dict[str, Any]) -> str:
    timestamp = entry.get("timestamp")
    return timestamp if isinstance(timestamp, str) else ""


def _restore_parallel_tools(
    by_uuid: dict[str, dict[str, Any]], chain: list[dict[str, Any]], on_chain: set[str]
) -> list[dict[str, Any]]:
    """`chain` with the parallel tool calls and results its walk missed (see the module
    docstring). `on_chain` holds the chain's uuids."""
    # Each reply's last entry on the chain, in the order the replies first appear on it.
    anchors: dict[str, dict[str, Any]] = {}
    for entry in chain:
        if message_id := _message_id(entry):
            anchors[message_id] = entry
    if not anchors:
        return chain

    replies: dict[str, list[dict[str, Any]]] = {}
    # The entry that made each call. An id two replies claim is None and places no result.
    owners: dict[str, dict[str, Any] | None] = {}
    results: list[dict[str, Any]] = []
    for entry in by_uuid.values():
        if message_id := _message_id(entry):
            replies.setdefault(message_id, []).append(entry)
            for call_id in _call_ids(entry, "tool_use"):
                owner = owners.get(call_id, entry)
                same = owner is not None and _message_id(owner) == message_id
                owners[call_id] = entry if same else None
        elif _is_tool_result(entry):
            results.append(entry)

    # Each result under the entries it may answer: its parent, and its source and the owners of
    # its calls when the same agent wrote both.
    answers: dict[str, list[dict[str, Any]]] = {}
    for result in results:
        answers.setdefault(result["parentUuid"], []).append(result)
        source = result.get("sourceToolAssistantUUID")
        claimed = [by_uuid.get(source)] if isinstance(source, str) else []
        claimed += [owners.get(call_id) for call_id in _call_ids(result, "tool_result")]
        for owner in claimed:
            if owner is not None and _same_writer(result, owner):
                answers.setdefault(owner["uuid"], []).append(result)

    answered = {call_id for entry in chain for call_id in _call_ids(entry, "tool_result")}
    position = {uuid: i for i, uuid in enumerate(by_uuid)}
    inserts: dict[str, list[dict[str, Any]]] = {}
    for message_id, anchor in anchors.items():
        reply = replies.get(message_id, [anchor])  # absent when a later line reused its uuid
        members = {member["uuid"] for member in reply}
        calls = [member for member in reply if member["uuid"] not in on_chain]
        found = {
            result["uuid"]: result
            for member in reply
            for result in answers.get(member["uuid"], ())
            if result["uuid"] not in on_chain
        }
        restored = [r for r in found.values() if r["parentUuid"] in members]
        # A result under another reply's entry counts only for a call nothing else answers.
        strays = [r for r in found.values() if r["parentUuid"] not in members]
        done = answered.union(*(_call_ids(r, "tool_result") for r in restored)) if strays else set()
        for stray in sorted(strays, key=lambda e: position[e["uuid"]]):
            call_ids = _call_ids(stray, "tool_result")
            if any(
                call_id not in done
                and (owner := owners.get(call_id)) is not None
                and owner["uuid"] in members
                for call_id in call_ids
            ):
                done.update(call_ids)
                restored.append(stray)
        if calls or restored:
            # Stable sorts: on a tie calls keep file order, and results the order of their calls.
            missed = sorted(calls, key=_time_key) + sorted(restored, key=_time_key)
            on_chain.update(entry["uuid"] for entry in missed)
            inserts[anchor["uuid"]] = missed
    if not inserts:
        return chain
    return [e for entry in chain for e in (entry, *inserts.get(entry["uuid"], ()))]


def _log_id(value: Any) -> str:
    """A session id or entry uuid for the log, or "?" when it is not one. Never the raw field:
    transcript fields are attacker-influenced, and a value carrying a newline would forge whole
    lines in viki-agent.log. The same trade server.py makes when it logs a dropped client
    message's type — show it only when it is a value we recognise."""
    return value if isinstance(value, str) and _UUID_RE.match(value) else "?"


def _map_entry(mapper: Mapper, entry: dict[str, Any], *, source_revision: str = "") -> list[Event]:
    """mapper.entry(), with one bad entry costing one entry.

    Everything read here is attacker-influenced: the user pastes web pages into sessions, and
    a transcript can also be truncated mid-write or left half-formed by a crash. The mapper is
    written against the shapes claude actually emits, so an off-shape entry can raise — and
    unguarded that took down the whole read, turning one damaged line into a session that would
    not open, a history page that would not load, or a search that returned nothing."""
    try:
        return list(mapper.entry(entry, source_revision=source_revision))
    except Exception as exc:
        # The likeliest way this app breaks is the CLI writing a shape the mapper was not
        # written against, and this handler is the only place that break surfaces: sessions(),
        # history() and search() all funnel through it, and the symptom is a page quietly short
        # of turns, never an error. A constant sentence left a log full of identical lines that
        # could not say which session, which entry, or which of the mapper's ~690 lines gave up.
        #
        # The raise site, not exc_info: a rendered traceback also carries str(exc), and
        # Mapper.entry's `int(meta.get("preTokens", 0))` raises a ValueError that quotes the
        # transcript's own value verbatim. That is a frame body, which hard rule 8 keeps out of
        # the log file; file:line names the broken rule just as well and can carry nothing.
        site = traceback.extract_tb(exc.__traceback__)[-1]
        etype = entry.get("type")
        log.warning(
            "skipped an unreadable transcript entry: session=%s uuid=%s type=%s %s at %s:%s",
            _log_id(entry.get("sessionId")),
            _log_id(entry.get("uuid")),
            # Allowlisted for the same reason _log_id exists. Every caller already narrows the
            # type to this set, so a value outside it is a malformed line, not information.
            etype if isinstance(etype, str) and etype in _CHAIN_TYPES else "?",
            type(exc).__name__,
            Path(site.filename).name,
            site.lineno,
        )
        return []


def _subagent_ids_before(entries: list[dict[str, Any]]) -> set[str]:
    """The subagent tool_use ids launched in `entries` — what a Mapper reading them would have
    recorded. Total by design: it runs over the same off-shape entries _map_entry guards, so it
    must never raise. See history() for why a page needs the launches that precede it."""
    ids: set[str] = set()
    for entry in entries:
        if entry.get("type") != "assistant":
            continue
        message = entry.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        # Mapper._history_assistant maps content[0] and nothing else, so a launch is only there.
        block = content[0] if isinstance(content, list) and content else None
        if not isinstance(block, dict) or block.get("type") != "tool_use":
            continue
        if block.get("name") in _SUBAGENT_TOOLS and "id" in block:
            ids.add(str(block["id"]))
    return ids


def _page_start(turn_bounds: list[int], end: int) -> int:
    """The first entry of the newest page: whole turns taken newest first, until the page holds
    PAGE_TURNS of them or has reached PAGE_ENTRIES entries.

    A turn is never split — keeping a tool_use and its result on one page is what the page rule
    exists for — so the entry bound rounds up: the turn that crosses it comes whole, and one
    workflow turn with thousands of tool calls is still a single page. Rounding down instead
    would be a trap rather than a tighter bound: a short turn after an enormous one would open
    the session on two lines that do not fill the column, and the conversation asks for the next
    page only from a scroll event, which a column that does not overflow never fires."""
    candidates = turn_bounds[-PAGE_TURNS:]
    start = candidates[-1]  # the newest turn ships whole, however large
    for bound in reversed(candidates[:-1]):
        if end - start >= PAGE_ENTRIES:
            break
        start = bound
    return start


def _fitting_turns(turns: list[list[Event]]) -> int:
    """How many of the newest `turns` (oldest first) fit one page together; at least one."""
    size = _PAGE_WRAPPER_BYTES + history_page_bytes(turns[-1])
    count = 1
    for turn in reversed(turns[:-1]):
        size += history_page_bytes(turn) - 1
        if size > HISTORY_PAGE_BYTES:
            break
        count += 1
    return count


_STEP_EVENTS = (ToolStarted, ToolDone, SubagentStarted, SubagentDone, ThinkingDone)


def _slim_turn(events: list[Event]) -> tuple[list[Event], int]:
    """One turn's events cut to the page budget, and how many steps were left out.

    A step is every event of one tool call, subagent or thinking block, so a start never loses
    its result. The newest steps that fit stay; messages and notices always do."""
    size = _PAGE_WRAPPER_BYTES + history_page_bytes(events)
    if size <= HISTORY_PAGE_BYTES:
        return events, 0
    steps: dict[str, int] = {}
    for event in events:
        if isinstance(event, _STEP_EVENTS):
            size_with_comma = history_page_bytes([event]) - 1
            steps[event.block_id] = steps.get(event.block_id, 0) + size_with_comma
    omitted: set[str] = set()
    for block_id, step_bytes in steps.items():  # oldest first
        if size <= HISTORY_PAGE_BYTES:
            break
        omitted.add(block_id)
        size -= step_bytes
    kept = [e for e in events if not (isinstance(e, _STEP_EVENTS) and e.block_id in omitted)]
    return kept, len(omitted)


def _starts_turn(entry: dict[str, Any], mapper: Mapper) -> bool:
    """Whether `entry` maps to a user.message or a handover.returned (mapper.entry rules): a new
    turn starts here."""
    if entry.get("type") != "user":
        return False
    events = _map_entry(mapper, entry)
    return any(isinstance(event, (UserMessage, HandoverReturned)) for event in events)


def _at_or_after(entry: dict[str, Any], until: str | None) -> bool:
    if until is None:
        return False
    ts = entry.get("timestamp")
    return isinstance(ts, str) and ts >= until


def _clip(text: str, limit: int) -> str:
    """Whitespace runs collapsed to one space, cut to `limit` chars ("…" last if cut)."""
    collapsed = " ".join(text.split())
    return collapsed if len(collapsed) <= limit else collapsed[: limit - 1] + "…"


def _mtime_iso(mtime: float) -> str:
    return (
        datetime.fromtimestamp(mtime, tz=UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _row_lines(path: Path, size: int) -> Iterator[bytes]:
    """The lines a row scan reads of a file over FULL_READ_BYTES: its first HEAD_WINDOW_BYTES (the
    first prompt and the entrypoint) followed by its newest TAIL_WINDOW_BYTES (the titles, the
    version and the newest timestamp).

    Between the two windows lies the part of an over-budget transcript no row ever sees: a
    custom-title line written in the middle of one is missed and the row keeps the older title.
    Raises OSError from the first line, so a caller's `except OSError` around the scan covers it.
    """
    # The head window's own last line is cut short; a piece of a JSON object does not parse, so
    # the scan skips it for the same reason it skips a corrupt line.
    yield from _iter_lines(_window(path, 0, HEAD_WINDOW_BYTES))
    yield from _iter_lines(_tail_window(path, size))


@dataclass(frozen=True)
class _RowState:
    """The running values one streaming row scan carries from one line to the next."""

    first_entry_seen: bool = False
    sidechain: bool = False
    first_prompt_raw: str = ""
    custom_title: str | None = None
    handed_title: str = ""  # of a first prompt that another chat handed over
    ai_title: str | None = None
    entrypoint: str = ""
    entrypoint_seen: bool = False
    version: str = ""
    newest_ts: str = ""
    forked: bool = False


def _fold_row_lines(state: _RowState, lines: Iterator[bytes], vault: Path) -> _RowState:
    """`state` advanced over `lines`, in one streaming pass that never holds a parsed-entries
    list (see the module docstring's memory note). A fresh Mapper per call is enough: whether a
    user entry becomes a UserMessage depends on that entry alone."""
    mapper = Mapper(vault=str(vault), mode="default")
    first_entry_seen = state.first_entry_seen
    first_prompt_raw = state.first_prompt_raw
    custom_title = state.custom_title
    handed_title = state.handed_title
    ai_title = state.ai_title
    entrypoint, entrypoint_seen = state.entrypoint, state.entrypoint_seen
    version = state.version
    newest_ts, forked = state.newest_ts, state.forked
    for line in lines:
        try:
            entry = json.loads(line.decode("utf-8", errors="replace"))
        except ValueError, RecursionError:
            continue
        if not isinstance(entry, dict):
            continue
        if not first_entry_seen:
            first_entry_seen = True
            if entry.get("isSidechain"):
                return replace(state, first_entry_seen=True, sidechain=True)
        etype = entry.get("type")
        if etype == "user" and not first_prompt_raw:
            for event in _map_entry(mapper, entry):
                if isinstance(event, UserMessage):
                    first_prompt_raw = shown_prompt(event.command, event.text).strip()
                    handed_title = event.from_title
                    break
        elif etype == "custom-title" and isinstance(entry.get("customTitle"), str):
            custom_title = entry["customTitle"]
        elif etype == "ai-title" and isinstance(entry.get("aiTitle"), str):
            ai_title = entry["aiTitle"]
        elif etype == "derived-from":
            forked = forked or _forked(entry)
        if not entrypoint_seen and etype in ("user", "assistant"):
            entrypoint = str(entry.get("entrypoint") or "")
            entrypoint_seen = True
        version_field = entry.get("version")
        if isinstance(version_field, str):
            version = version_field
        ts = entry.get("timestamp")
        if isinstance(ts, str) and ts > newest_ts:
            newest_ts = ts
    return replace(
        state,
        first_entry_seen=first_entry_seen,
        first_prompt_raw=first_prompt_raw,
        custom_title=custom_title,
        handed_title=handed_title,
        ai_title=ai_title,
        entrypoint=entrypoint,
        entrypoint_seen=entrypoint_seen,
        version=version,
        newest_ts=newest_ts,
        forked=forked,
    )


def _forked(entry: dict[str, Any]) -> bool:
    """Whether a `derived-from` entry names a fork; `via` is also `compact` or `resume`."""
    sessions = entry.get("sessions")
    return isinstance(sessions, list) and any(
        isinstance(one, dict) and one.get("via") == "fork" for one in sessions
    )


@dataclass(frozen=True)
class _Scanned:
    """The whole lines a full scan has parsed: how many bytes, their SHA-256, and the state."""

    length: int
    digest: bytes
    state: _RowState


def _after_prefix(path: Path, size: int, known: _Scanned) -> tuple[bytes, Any] | None:
    """The bytes of `path` from `known.length` to `size`, with the running hash of the ones
    before them, or None when the file does not still begin with the bytes `known` covers."""
    if size < known.length:
        return None
    running = hashlib.sha256()
    with path.open("rb") as fh:
        left = known.length
        while left:
            chunk = fh.read(min(left, 1 << 20))
            if not chunk:
                return None
            running.update(chunk)
            left -= len(chunk)
        if running.digest() != known.digest:
            return None
        return fh.read(size - known.length), running


def _scan_row(
    path: Path, stat: os.stat_result, vault: Path, known: _Scanned | None = None
) -> tuple[_RowState, _Scanned | None]:
    """The running state of reading every entry of `path` within the read budget (first prompt,
    titles, entrypoint, version and newest timestamp), and what a later scan can continue from.
    `known`, from an earlier scan of `path`, saves parsing the lines it covers again.

    Nothing continues from a file over FULL_READ_BYTES: a head and a tail window are not the
    prefix of anything.

    A file that could not be read raises OSError: that is an unread transcript, which the listing
    counts, not a session the vault does not have."""
    size = stat.st_size
    if size > FULL_READ_BYTES:
        return _fold_row_lines(_RowState(), _row_lines(path, size), vault), None
    grown = _after_prefix(path, size, known) if known is not None else None
    if known is not None and grown is not None:
        (raw, running), start, state = grown, known.length, known.state
    else:
        raw, running, start, state = _window(path, 0, size), hashlib.sha256(), 0, _RowState()
    # A last line without its newline may still be being written, so it counts for this row only.
    end = raw.rfind(b"\n") + 1
    whole = raw[:end]
    running.update(whole)
    state = _fold_row_lines(state, _iter_lines(whole), vault)
    scanned = _Scanned(start + end, running.digest(), state)
    return _fold_row_lines(state, _iter_lines(raw[end:]), vault), scanned


def _row_from_state(state: _RowState, session_id: str, stat: os.stat_result) -> SessionRow | None:
    """The row those running values make, or None for a file that is no session (a sidechain, or
    nothing to title it by)."""
    if state.sidechain or not state.first_entry_seen:
        return None
    title = _clip(
        state.custom_title or state.handed_title or state.ai_title or state.first_prompt_raw,
        TITLE_LEN,
    )
    if not title:
        return None
    return SessionRow(
        session_id=session_id,
        title=title,
        first_prompt=_clip(state.first_prompt_raw, PROMPT_LEN),
        entrypoint=state.entrypoint,
        modified=state.newest_ts or _mtime_iso(stat.st_mtime),
        cli_version=state.version,
        other=state.entrypoint not in MAIN_ENTRYPOINTS,
        automatic=state.forked,
    )


def _search_result(
    hits: list[SearchHit], reason: _SearchReason, scanned: int, total: int, *, unread: bool
) -> SearchResult:
    """The result the server will send, inside SEARCH_RESPONSE_BYTES, carrying the two weakest
    reasons: `response_budget` (a hit had to be dropped) outranks `read_failed`, and a
    `reason` passed in outranks both.

    Trailing hits go first: hits arrive newest session first, so the last one is the least likely
    to be what the user is looking for, and dropping any makes the result partial. Encoded the
    way server.py encodes it (ASCII-escaped, no spaces); the `request_id` it fills in afterwards
    adds at most 36 bytes. With clipped snippets and at most SEARCH_LIMIT hits this is an
    invariant, not a path anything takes: SEARCH_LIMIT hits with a title and snippet clipped to
    their limits encode to 16 KB in ASCII and 65 KB in CJK text — six bytes a character, because
    the encoder escapes to ASCII — against a 256 KiB cap.

    `unread` is the last arm of all: a scan that reached every session but could not open one of
    their transcripts answers `read_failed`, so a result short of a session says so instead of
    passing for complete. Every stronger reason above it wins, this one included."""
    kept = list(hits)
    while True:
        dropped = len(kept) < len(hits)
        weakest: _SearchReason = "response_budget" if dropped else ("read_failed" if unread else "")
        result = SearchResult(
            hits=kept,
            state="partial" if reason or weakest else "ready",
            reason=reason or weakest,
            scanned=scanned,
            total=total,
        )
        if not kept or len(json.dumps(asdict(result), separators=(",", ":"))) <= (
            SEARCH_RESPONSE_BYTES
        ):
            return result
        kept.pop()


def _snippet(text: str, match_start: int, match_end: int, limit: int) -> str:
    """`text` (already one line) cut to at most `limit` chars around [match_start, match_end),
    with "…" where it was cut."""
    n = len(text)
    if n <= limit:
        return text
    budget = max(limit - (match_end - match_start), 0)
    left = budget // 2
    start = max(match_start - left, 0)
    end = min(match_end + (budget - left), n)
    lead, trail = start > 0, end < n
    if lead:
        start += 1
    if trail:
        end -= 1
    snippet = text[start:end]
    if lead:
        snippet = "…" + snippet
    if trail:
        snippet += "…"
    return snippet


def _line_probes(query: str) -> tuple[bytes, ...]:
    """What a raw transcript line must hold, one of these, before it is parsed for `query`.

    A probe holds no whitespace, since the mapped text's was collapsed and the line may hold an
    escape there. Beyond ASCII it is the longest run of word characters, because punctuation
    has a second width there, and ASCII ones only join when that leaves less than two characters.
    The run is looked for as typed, normalised and folded, and JSON-escaped: a line stores `"`
    and `\\` that way. A leading "!" goes: the mapper adds it to a terminal's command."""
    from viki_agent.conversations.conversation_search import _fold

    patterns = (r"\S+",) if query.isascii() else (r"[^\W\x00-\x7f]{2,}", r"\w+", r"\S+")
    probes: set[bytes] = set()
    for spelling in (query, unicodedata.normalize("NFKC", query), _fold(query)):
        found = (re.findall(pattern, spelling) for pattern in patterns)
        run = max(next(runs for runs in found if runs), key=len)
        run = run.lstrip("!") or run
        for form in (run, json.dumps(run, ensure_ascii=False)[1:-1]):
            probes.add(form.lower().encode("utf-8"))
    return tuple(probes)


def _bounded_path(value: str) -> bool:
    """A written path worth listing: 1 to MAX_ARTIFACT_PATH_CHARS characters, at most
    MAX_ARTIFACT_PATH_BYTES in UTF-8, and no control character."""
    if not 1 <= len(value) <= MAX_ARTIFACT_PATH_CHARS or _CONTROL_RE.search(value):
        return False
    try:
        return len(value.encode("utf-8")) <= MAX_ARTIFACT_PATH_BYTES
    except UnicodeEncodeError:  # a lone surrogate has no UTF-8 form
        return False


def _utc_stamp(value: Any) -> str | None:
    """An entry's timezone-aware ISO timestamp as `YYYY-MM-DDTHH:MM:SS.mmmZ`, else None."""
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
        if moment.tzinfo is None:
            return None
        return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except ValueError, OverflowError:
        return None


def _written_calls(raw: bytes, seen: set[str]) -> tuple[dict[str, tuple[str, int]], set[str]]:
    """The writes in one transcript's bytes, as {raw path: (newest `at`, write count)}, and the
    ids of the calls it saw first (those not in `seen`).

    Only the main chain's entries count (never isSidechain). A call whose tool_result, anywhere in
    these bytes, is an error is subtracted at the end, because the result comes after the call. A
    line is parsed only when the raw bytes show a write tool's call or an error flag, so a
    multi-hundred-MB transcript is mostly byte searches (see the module docstring)."""
    calls: list[tuple[str, str, str]] = []  # (tool_use id, path, at)
    errored: set[str] = set()
    ids: set[str] = set()
    for line in _iter_lines(raw):
        if not (
            (_TOOL_USE in line and any(name in line for name in _WRITE_NAMES))
            or any(flag in line for flag in _ERROR_FLAGS)
        ):
            continue
        try:
            entry = json.loads(line.decode("utf-8", errors="replace"))
        except ValueError, RecursionError:
            continue
        if not isinstance(entry, dict) or entry.get("isSidechain") is True:
            continue
        message = entry.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if entry.get("type") == "user" and block.get("type") == "tool_result":
                call_id = block.get("tool_use_id")
                if block.get("is_error") is True and isinstance(call_id, str):
                    errored.add(call_id)
                continue
            name, call_id = block.get("name"), block.get("id")
            if (
                entry.get("type") != "assistant"
                or block.get("type") != "tool_use"
                or not isinstance(name, str)
                or name not in WRITE_TOOLS
                or not isinstance(call_id, str)
                or call_id in seen
                or call_id in ids
            ):
                continue
            tool_input = block.get("input")
            if not isinstance(tool_input, dict):
                continue
            path = tool_input.get("file_path")
            if not isinstance(path, str):
                path = tool_input.get("notebook_path")
            at = _utc_stamp(entry.get("timestamp"))
            if not isinstance(path, str) or not _bounded_path(path) or at is None:
                continue
            ids.add(call_id)
            calls.append((call_id, path, at))
    folded: dict[str, tuple[str, int]] = {}
    for call_id, path, at in calls:
        if call_id in errored:
            continue
        newest, count = folded.get(path, ("", 0))
        folded[path] = (max(newest, at), count + 1)
    return folded, ids


class _ScanSpend:
    """The byte budget of one search or written-files call, shared by its between-chat check and
    its retries so both charge the same counter. The deadline is measured from `started`, the
    call's first clock reading."""

    def __init__(self, clock: Callable[[], float], started: float) -> None:
        self._clock = clock
        self._started = started
        self._bytes = 0

    def charge_first_read(self, size: int) -> bool:
        """Charge a chat's first read, or say the byte budget cannot hold it."""
        cost = _read_cost(size)
        if self._bytes + cost > SEARCH_SCAN_BYTES:
            return False
        self._bytes += cost
        return True

    def retry_allowed(self, size: int) -> bool:
        """Charge a re-read of a changed transcript to the call's budgets, or refuse it."""
        if self._clock() - self._started >= SEARCH_DEADLINE_S:
            return False
        return self.charge_first_read(size)


class _ChangedDuringRead(OSError):
    """The transcript was written while it was read."""


def _read_settled[T](
    path: Path,
    stat: os.stat_result,
    read: Callable[[int], T],
    retry_allowed: Callable[[int], bool],
) -> tuple[T, os.stat_result]:
    """`read(size)` over a transcript whose stat was not changed by that read, with the stat it
    was read under. A read after which `path` has another (size, mtime) is never used, even when
    the file only grew: its prefix is not known to be the one that was read. It is read again, up
    to READ_ATTEMPTS reads in all: the first under `stat`, each later one under a fresh stat, once
    `retry_allowed(new size)` has agreed to charge it to the caller's budgets. Raises OSError when
    no attempt held, the file cannot be stat-ed again or a retry would break a budget, so a caller
    can tell an unread file from one with no matches. A failed attempt's result is released
    before the next read, so one transcript's bytes are alive at a time."""
    for attempt in range(READ_ATTEMPTS):
        if attempt:
            again = _stat_for_read(path)
            if isinstance(again, str):
                raise OSError(f"transcript {again}")
            if not retry_allowed(again.st_size):
                raise OSError("transcript changed during read and a retry would break a budget")
            stat = again
        result = read(stat.st_size)
        fresh = path.stat()
        if (fresh.st_size, fresh.st_mtime_ns) == (stat.st_size, stat.st_mtime_ns):
            return result, stat
        del result
    raise OSError("transcript changed during read")


def _read_written(
    path: Path,
    stat: os.stat_result,
    seen: set[str],
    retry_allowed: Callable[[int], bool],
) -> tuple[dict[str, tuple[str, int]], set[str], os.stat_result]:
    """`_written_calls` over one transcript read whole within FULL_READ_BYTES, else by its newest
    tail window, through `_read_settled`: a read that saw the file change is made again, and only
    one the file stayed unchanged across is used. The third item is the stat that read was made
    under. The bytes are local to each attempt, so a scan holds one transcript at a time, as
    `_search_transcript` does. Raises OSError for a file that cannot be read or that kept changing,
    so a caller can tell an unread file from one with no writes."""

    def read(size: int) -> tuple[dict[str, tuple[str, int]], set[str]]:
        raw = _window(path, 0, size) if size <= FULL_READ_BYTES else _tail_window(path, size)
        return _written_calls(raw, seen)

    (folded, ids), used = _read_settled(path, stat, read, retry_allowed)
    return folded, ids, used


# Project folders can appear or become ambiguous while the app runs. Resolve them once
# per root inside a batch, never across requests. Keep the exact spelling used for the hash.
_ProjectFolders = dict[str, list[tuple[Path, Path]]]


class Catalog:
    def __init__(self, claude_home: Path, vault: Path, extra_homes: Sequence[Path] = ()) -> None:
        """`extra_homes` are the extra Claude accounts' homes (`accounts.ClaudeAccounts`): a
        transcript is read from the first home, the default first, whose project holds it, and
        the listing merges every home's."""
        self.vault = vault
        self.claude_home = claude_home
        self.homes = (claude_home, *extra_homes)
        self._roots: RootLookup | None = None
        # (size, mtime_ns, row), least recently used first; bounded by ROW_CACHE.
        self._row_cache: OrderedDict[str, tuple[int, int, SessionRow, _Scanned | None]] = (
            OrderedDict()
        )
        # (size, mtime_ns, chain, from a tail window), least recently used first.
        self._chain_cache: OrderedDict[str, tuple[int, int, list[dict[str, Any]], bool]] = (
            OrderedDict()
        )
        self._chain_lock = threading.Lock()  # guards the cache and the waiter count, never a parse
        # One permit for every cold parse in the process: the GIL serialises them anyway, so a
        # second concurrent parse buys no speed and doubles the peak heap. _parse_waiters counts
        # only the calls blocked on it, so PARSE_WAITERS is a queue bound, not a concurrency one.
        self._parse_permit = threading.BoundedSemaphore(PARSE_PERMITS)
        self._parse_waiters = 0
        # Listings serialise: the second caller of two then finds the row cache warm instead of
        # scanning the same files again, and the row cache needs no lock of its own.
        self._listing_lock = threading.Lock()
        self._history_media: HistoryMedia | None = None
        self._artifacts_enabled = False

    def bind_artifacts(self) -> None:
        """Enable additive artifact observations for the current application launch."""
        self._artifacts_enabled = True

    def bind_roots(self, roots: RootLookup) -> None:
        """Read each session VIKI recorded in another folder from that folder's project."""
        self._roots = roots

    def has_transcript_for_cleanup(self, session_id: str) -> bool:
        """Check every home before clearing an archive mark. Let lookup and file errors
        reach the caller. Only a missing file is evidence that the transcript is gone."""
        if not _UUID_RE.match(session_id):
            return True
        # Unlike root_of, roots_for propagates a failed read instead of falling back to
        # the vault. That fallback could make a project chat look like a missing chat.
        roots = self._roots.roots_for([session_id]) if self._roots is not None else {}
        _, name = _project_name(roots.get(session_id, self.vault))

        def present(folder: Path) -> bool:
            try:
                (folder / f"{session_id}.jsonl").lstat()
            except FileNotFoundError:
                return False
            return True

        for home in self.homes:
            projects = Path(osfs.long_path(home / "projects"))
            if len(name) <= _MAX_SANITIZED:
                if present(projects / name):
                    return True
                continue
            # For a long name, a different CLI hash can appear after the last listing.
            # Check only this id, without reading any sibling project's transcript.
            prefix = os.path.normcase(name[:_MAX_SANITIZED] + "-")
            try:
                entries = os.scandir(projects)
            except FileNotFoundError:
                continue
            with entries:
                for entry in entries:
                    if os.path.normcase(entry.name).startswith(prefix) and present(
                        projects / entry.name
                    ):
                        return True
        return False

    def root_for(self, session_id: str) -> Path:
        """The folder `session_id` ran in: its recorded root, else the vault."""
        root = self._roots.root_of(session_id) if self._roots is not None else None
        return self.vault if root is None else root

    def _recorded_roots_page(self) -> tuple[Mapping[str, Path] | None, bool]:
        """One snapshot of the recorded roots and whether the cap cut it short. The roots are
        None when the lookup fails: the listing then answers `error` and carries the vault's
        own rows only (see the module docstring)."""
        if self._roots is None:
            return {}, False
        try:
            return self._roots.transcript_roots_page()
        except Exception as exc:
            log.warning("session roots unreadable: %s", type(exc).__name__)
            return None, False

    def _recorded_roots(self) -> Mapping[str, Path] | None:
        """The roots of `_recorded_roots_page`, for callers that do not report a cut."""
        return self._recorded_roots_page()[0]

    def history_mapper(self, root: Path | None = None) -> Mapper:
        """Use the same launch-bound history grammar for paging and searched windows."""
        return Mapper(
            vault=str(root or self.vault),
            mode="default",
            history_media=self._history_media,
            artifacts_enabled=self._artifacts_enabled,
        )

    def bind_history_media(self, resolver: HistoryMedia) -> None:
        """Bind the launch-scoped, read-only asset correlator after construction."""
        self._history_media = resolver

    def _transcript(
        self, session_id: str, recorded: Path | None, projects: _ProjectFolders | None = None
    ) -> Path:
        """The transcript of a session run in its `recorded` root, or in the vault for None: in
        the first home that holds it, else where the default home would hold it."""
        candidates = self._candidates(session_id, recorded, projects)
        if len(candidates) > 1:
            for _home, path in candidates:
                if path.is_file():
                    return path
        return candidates[0][1]

    def _candidates(
        self, session_id: str, recorded: Path | None, projects: _ProjectFolders | None = None
    ) -> list[tuple[Path, Path]]:
        """(home, the transcript's path in that home's project) for each home, default first."""
        root = self.vault if recorded is None else recorded
        folders = projects.get(str(root)) if projects is not None else None
        if folders is None:
            folders = [(home, project_dir(home, root)) for home in self.homes]
            if projects is not None:
                projects[str(root)] = folders
        return [(home, folder / f"{session_id}.jsonl") for home, folder in folders]

    def transcript_home(self, session_id: str) -> Path | None:
        """The Claude home whose project holds `session_id`'s transcript, the default first, or
        None when none does (or the id is no canonical UUID)."""
        if not _UUID_RE.match(session_id):
            return None
        root = self._roots.root_of(session_id) if self._roots is not None else None
        return next(
            (home for home, path in self._candidates(session_id, root) if path.is_file()), None
        )

    def _path_for(self, session_id: str) -> Path:
        root = self._roots.root_of(session_id) if self._roots is not None else None
        return self._transcript(session_id, root)

    def exists(self, session_id: str) -> bool:
        """Whether the session's project (its recorded root's, else the vault's) has a
        transcript for `session_id`."""
        if not _UUID_RE.match(session_id):
            return False
        return self._path_for(session_id).is_file()

    def transcript_path(self, session_id: str) -> Path | None:
        """The file backing a canonical session UUID, or None when it has no transcript."""
        if not _UUID_RE.match(session_id):
            return None
        # A catalog with its own session index decides which transcripts exist.
        # For filesystem lookup, check and return one path even if the root changes.
        if type(self).exists is not Catalog.exists:
            return self._path_for(session_id) if self.exists(session_id) else None
        path = self._path_for(session_id)
        return path if path.is_file() else None

    def last_cli_version(self, session_id: str) -> str | None:
        """The Claude Code version of the session's newest entry that names one, or None when
        there is no readable transcript or its tail window names none."""
        path = self.transcript_path(session_id)
        if path is None:
            return None
        try:
            raw = _tail_window(path, path.stat().st_size)
        except OSError:
            return None
        for line in reversed(raw.splitlines()):
            try:
                entry = json.loads(line)
            except ValueError, RecursionError:
                continue
            if isinstance(entry, dict) and isinstance(entry.get("version"), str):
                return entry["version"]
        return None

    def paths_for(self, session_ids: list[str]) -> dict[str, Path]:
        """Each canonical-UUID id's transcript path, the file there or not: in its recorded
        root's project, from one snapshot of the recorded roots, else in the vault's. A snapshot
        of fewer than MAX_ROOT_ROWS roots is complete. One that long may have stopped short, so
        the ids it lacks whose vault file is absent are looked up together in one bulk lookup
        (_bulk_roots), as every id is when the snapshot fails. An id that is not a canonical
        UUID gets no path, as exists() refuses it."""
        roots = self._recorded_roots()
        projects: _ProjectFolders = {}
        paths: dict[str, Path] = {}
        unlisted: list[str] = []
        for session_id in session_ids:
            if not _UUID_RE.match(session_id):
                continue
            if roots is not None and session_id in roots:
                paths[session_id] = self._transcript(session_id, roots[session_id], projects)
                continue
            path = self._transcript(session_id, None, projects)
            if roots is None or (len(roots) >= MAX_ROOT_ROWS and not path.is_file()):
                unlisted.append(session_id)
            paths[session_id] = path
        for session_id, root in self._bulk_roots(unlisted).items():
            paths[session_id] = self._transcript(session_id, root, projects)
        return paths

    def _bulk_roots(self, session_ids: list[str]) -> Mapping[str, Path]:
        """The recorded roots of `session_ids`, from one RootLookup.roots_for call; none when
        there are no ids or the lookup fails, so those sessions read from the vault, as
        root_of's failure leaves them."""
        if not session_ids or self._roots is None:
            return {}
        try:
            return self._roots.roots_for(session_ids)
        except Exception as exc:
            log.warning("session roots unreadable: %s", type(exc).__name__)
            return {}

    def _cached_chain(
        self, session_id: str, stat: os.stat_result
    ) -> tuple[_ChainStatus, list[dict[str, Any]]] | None:
        """The chain cached for exactly this (size, mtime_ns), or None once any stale entry for
        the session has been dropped."""
        with self._chain_lock:
            cached = self._chain_cache.get(session_id)
            if cached is not None and cached[:2] == (stat.st_size, stat.st_mtime_ns):
                self._chain_cache.move_to_end(session_id)
                return ("partial" if cached[3] else "complete"), cached[2]
            # Drop the stale entry before the parse, not by overwriting it after. The ordinary
            # case is the session the user is in: claude appended a turn, so (size, mtime_ns)
            # no longer matches and the next "load older" re-parses; were the stale entry kept,
            # the old chain, the file's bytes and the new entries list would all be resident
            # together. Measured on a 263 MB transcript that was ~145 MB of an ~850 MB peak, held
            # for a chain that was about to be replaced anyway.
            self._chain_cache.pop(session_id, None)
        return None

    def _chain_for(
        self, session_id: str, cancelled: Callable[[], bool]
    ) -> tuple[_ChainStatus, list[dict[str, Any]]]:
        """The session's conversation chain and how much of the transcript it could be built
        from: "partial" is a chain from the tail window of a transcript over FULL_READ_BYTES.
        The three failure statuses carry no chain and no wait. A caller waiting for the
        permit is answered "busy" once `cancelled()` is true."""
        if not _UUID_RE.match(session_id):
            return "missing", []
        path = self._path_for(session_id)
        stat = _stat_for_read(path)
        if isinstance(stat, str):
            return stat, []
        cached = self._cached_chain(session_id, stat)
        if cached is not None:
            return cached

        if not self._parse_permit.acquire(blocking=False):
            with self._chain_lock:
                if self._parse_waiters >= PARSE_WAITERS:
                    # The queue is full, so this call is told so now. Joining it would hold a
                    # worker thread for up to PARSE_WAITERS × PARSE_WAIT_S, and the browser
                    # would have nothing to show for the wait but a spinner.
                    return "busy", []
                self._parse_waiters += 1
            deadline = time.monotonic() + PARSE_WAIT_S
            acquired = False
            try:
                while not acquired and not cancelled():
                    left = deadline - time.monotonic()
                    if left <= 0:
                        break
                    acquired = self._parse_permit.acquire(timeout=min(PARSE_WAIT_SLICE_S, left))
            finally:
                with self._chain_lock:
                    self._parse_waiters -= 1
            if not acquired:
                return "busy", []
        try:
            # Re-stat and re-check under the permit. A call that waited behind a parse of this
            # same file finds the leader's chain and returns it: that re-check, not the permit
            # count, is what makes one permit single flight per file.
            fresh = _stat_for_read(path)
            if isinstance(fresh, str):
                return fresh, []
            cached = self._cached_chain(session_id, fresh)
            if cached is not None:
                return cached
            try:
                raw = _read_entries(path)
            except FileNotFoundError:
                # Pruned between the re-stat above and _read_entries' own: the CLI deletes
                # transcripts, and an absence a microsecond later is still an absence. Without
                # this arm the browser shows "could not load" for a file that is simply gone.
                return "missing", []
            except OSError:
                return "unreadable", []
            # From this call's stat, which is also the cache key: if the file crossed the budget
            # between the two stats the flag and the bytes are from different moments, and the
            # next read re-parses anyway because size and mtime no longer match.
            partial = fresh.st_size > FULL_READ_BYTES
            typed = [
                e
                for e in raw
                if e.get("type") in _CHAIN_TYPES
                and isinstance(e.get("uuid"), str)
                # A link that is neither a string nor null is damage, like a missing uuid.
                and all(
                    isinstance(e.get(k), str | None) for k in ("parentUuid", "logicalParentUuid")
                )
            ]
            chain = _build_chain(typed)
            with self._chain_lock:
                self._chain_cache[session_id] = (
                    fresh.st_size,
                    fresh.st_mtime_ns,
                    chain,
                    partial,
                )
                self._chain_cache.move_to_end(session_id)
                self._evict()
            return ("partial" if partial else "complete"), chain
        finally:
            self._parse_permit.release()

    def conversation_chain(
        self,
        session_id: str,
        until: str | None = None,
        cancelled: Callable[[], bool] = lambda: False,
    ) -> ConversationChain:
        """The session's main chain for revisioned search, anchor and artifact detail: the chain
        without isSidechain entries, entries at or after `until`, and entries whose uuid is not a
        canonical UUID. A failure status carries no entries.

        Served from the chain cache, so a second reader of a cold file waits on the parse permit
        (PARSE_WAIT_S, or until `cancelled()`, then "busy") and reuses the chain instead of
        parsing it again. The entries are the cache's own dicts, shared with every other reader:
        callers never mutate them. Each carries `_viki_source_revision`, the SHA-256 of its raw
        line, which is why no raw line bytes are kept beside it."""
        status, chain = self._chain_for(session_id, cancelled)
        if status not in ("complete", "partial"):
            return ConversationChain(status, [])
        return ConversationChain(
            status,
            [
                entry
                for entry in chain
                if not entry.get("isSidechain")
                and not _at_or_after(entry, until)
                and _UUID_RE.fullmatch(entry["uuid"])
            ],
        )

    def _evict(self) -> None:
        """Oldest first until the cache is inside both bounds. Called holding `_chain_lock`.

        The newest entry always stays, whatever it weighs: it is the session being read, and the
        caller is about to page through it. Evicting it would make every "load older" click a
        fresh parse of the largest file in the vault — a byte budget that trades a bounded
        footprint for an unbounded re-parse rate is worse than no budget at all.

        A chain from a tail window weighs that window, not its file: the bytes it was built from
        are the ones it retains a share of."""
        total = sum(_read_cost(size) for size, _, _, _ in self._chain_cache.values())
        while len(self._chain_cache) > 1 and (
            len(self._chain_cache) > CHAIN_CACHE or total > CHAIN_CACHE_BYTES
        ):
            _, (size, _, _, _) = self._chain_cache.popitem(last=False)
            total -= _read_cost(size)

    def history(
        self, session_id: str, *, before_uuid: str | None = None, until: str | None = None
    ) -> HistoryPage:
        """One page of a session's conversation, newest page first (see the module rules).

        The page carries the chain's own status: every page of a chain built from a tail window
        is partial, including the empty one an unknown before_uuid gives, because an entry this
        far back may be outside the window rather than absent from the session."""
        status, chain = self._chain_for(session_id, lambda: False)
        if status in ("missing", "busy", "unreadable"):
            if status != "unreadable":
                return HistoryPage(events=[], next_before_uuid=None, status=status)
            log.warning("a chat's history could not be read: code=read_failed")
            return HistoryPage(
                events=[],
                next_before_uuid=None,
                status=status,
                reason="read_failed",
                failure="read_failed",
            )
        partial = status == "partial"
        empty = HistoryPage(
            events=[],
            next_before_uuid=None,
            status=status,
            reason="tail_budget" if partial else "",
        )
        if not chain:
            return empty
        kept = [e for e in chain if not e.get("isSidechain") and not _at_or_after(e, until)]
        if not kept:
            return empty

        if before_uuid is None:
            end = len(kept)
        else:
            found_end = next((i for i, e in enumerate(kept) if e["uuid"] == before_uuid), None)
            if not found_end:  # unknown, or the oldest entry: nothing is before it
                return empty
            end = found_end

        root = self.root_for(session_id)
        classifier = Mapper(vault=str(root), mode="default")
        starts = [i for i in range(end) if _starts_turn(kept[i], classifier)]
        turn_bounds = starts if starts and starts[0] == 0 else [0, *starts]
        start = _page_start(turn_bounds, end)

        mapper = Mapper(
            vault=str(root),
            mode="default",
            history_media=self._history_media,
            artifacts_enabled=self._artifacts_enabled,
        )
        # A background agent's tool_result says async_launched and leaves its routing row open;
        # what closes it is the <task-notification> injected whenever it finishes, however many
        # turns later. Mapper only closes a row whose launch that same instance saw, so a page
        # holding just the notification would drop the subagent.done the live path emits for the
        # same entries — and, worse, would map the launch's own tool_result as an ordinary
        # tool.done. Hand it the launches that precede the page, and only those: the Mapper's
        # closed-subagent set must stay empty here, or this page's own closes are suppressed.
        mapper.note_subagents(_subagent_ids_before(kept[:start]))
        bounds = [bound for bound in turn_bounds if bound >= start]
        turns: list[list[Event]] = []
        for index in range(start, end):
            if len(turns) < len(bounds) and index == bounds[len(turns)]:
                turns.append([])
            entry = kept[index]
            turns[-1].extend(
                _map_entry(
                    mapper,
                    entry,
                    source_revision=entry.get("_viki_source_revision", "")
                    if self._artifacts_enabled
                    else "",
                )
            )
        count = _fitting_turns(turns)
        start = bounds[-count]
        events = [event for turn in turns[-count:] for event in turn]
        # Only a lone turn can still be over the budget here.
        events, omitted_steps = _slim_turn(events)
        # The window's oldest kept entry ends the walk back, and the page after it has None:
        # older turns exist in the file but not in anything this read could see.
        next_before_uuid = kept[start]["uuid"] if start > 0 else None
        return HistoryPage(
            events=events,
            next_before_uuid=next_before_uuid,
            status=status,
            reason="tail_budget" if partial else "",
            omitted_steps=omitted_steps,
        )

    def whole_history(self, session_id: str, *, until: str | None = None) -> HistoryPage:
        """A session's whole conversation as one page, for a quote of its messages: one pass over
        the chain, with no text cut, and a `turn.done` where the user stopped a reply."""
        status, chain = self._chain_for(session_id, lambda: False)
        events: list[Event] = [UNREAD] if status == "partial" else []
        if chain:
            mapper = Mapper(vault=str(self.root_for(session_id)), mode="default", text_limit=None)
            for entry in chain:
                if entry.get("isSidechain") or _at_or_after(entry, until):
                    continue
                if reply_stopped(entry):
                    events.append(TurnDone(status="cancelled", usage=Usage()))
                else:
                    events += _map_entry(mapper, entry)
        return HistoryPage(events=events, next_before_uuid=None, status=status)

    def _cached_row(self, session_id: str, stat: os.stat_result) -> SessionRow | None:
        cached = self._row_cache.get(session_id)
        if cached is not None and cached[:2] == (stat.st_size, stat.st_mtime_ns):
            self._row_cache.move_to_end(session_id)
            return cached[2]
        return None

    def _scan_and_cache(self, path: Path, stat: os.stat_result, root: Path) -> SessionRow | None:
        """The row for `path`, a transcript of a session run in `root`, scanned and cached.
        Raises OSError if the file cannot be read or changes during the scan."""
        session_id = path.stem
        cached = self._row_cache.get(session_id)
        state, scanned = _scan_row(path, stat, root, cached[3] if cached is not None else None)
        # A captured-size read may have stopped before a newly appended suffix. Do not cache
        # its values as a complete observation of the changed file.
        fresh = path.stat()
        if (fresh.st_size, fresh.st_mtime_ns) != (stat.st_size, stat.st_mtime_ns):
            raise _ChangedDuringRead("transcript changed during read")
        row = _row_from_state(state, session_id, stat)
        if row is None:  # a sidechain file, or nothing to title it by: not a session
            self._row_cache.pop(session_id, None)
            return None
        self._row_cache[session_id] = (stat.st_size, stat.st_mtime_ns, row, scanned)
        self._row_cache.move_to_end(session_id)
        # A project with more transcripts than ROW_CACHE evicts rows this same listing cached, so
        # the next one rescans them. A vault holds a few hundred;
        # the bound exists so a long-lived process cannot grow a row cache without limit.
        while len(self._row_cache) > ROW_CACHE:
            self._row_cache.popitem(last=False)
        return row

    def sessions(self) -> list[SessionRow]:
        """Every transcript in the vault's project, newest first (see the module rules)."""
        return self.list_sessions().sessions

    def list_sessions(self, *, clock: Callable[[], float] = time.monotonic) -> SessionsResult:
        """The sessions list as a typed observation: what could be read of the vault's
        project, and how much of it went unread.

        Cached rows always travel; only files whose row must be scanned cost anything, and they
        are scanned newest-mtime first so a listing cut short by LIST_DEADLINE_S carries the rows
        the user is most likely looking for. `omitted` counts transcripts with no row because
        this listing could not read them — never a file that is no session, which is a known
        answer and not a gap."""
        with self._listing_lock:
            return self._list(clock)

    def _list(self, clock: Callable[[], float]) -> SessionsResult:
        started = clock()
        unreadable = 0
        candidates: list[tuple[Path, Path]] = []
        for home in self.homes:
            vault_project = project_dir(home, self.vault)
            try:
                entries = list(vault_project.iterdir())
            except FileNotFoundError:
                # No project folder is a known zero: the vault has never been opened in claude
                # on this account. The sessions VIKI recorded in other folders still list.
                entries = []
            except OSError:
                if home == self.claude_home:
                    return SessionsResult(sessions=[], state="error", reason="project_unreadable")
                unreadable += 1
                entries = []
            candidates += [(path, self.vault) for path in entries if path.suffix == ".jsonl"]
        # Then each session VIKI recorded in another folder, from that folder's project in each
        # home; an unrecorded transcript there is never listed. The id guard is defense in depth,
        # since a recorded id becomes a path.
        roots, truncated = self._recorded_roots_page()
        for home in self.homes:
            vault_project = project_dir(home, self.vault)
            # As in _candidates, preserve the spelling that went into the CLI's folder hash.
            folders: dict[str, Path] = {}
            for sid, root in (roots or {}).items():
                key = str(root)
                if key not in folders:
                    folders[key] = project_dir(home, root)
                if _UUID_RE.match(sid) and folders[key] != vault_project:
                    candidates.append((folders[key] / f"{sid}.jsonl", root))

        rows: list[SessionRow] = []
        unscanned: list[tuple[Path, os.stat_result, Path]] = []
        seen: set[str] = set()
        for path, root in candidates:
            if path.stem in seen:
                continue
            stat = _stat_for_read(path)
            if isinstance(stat, str):
                # "missing" is the CLI pruning a transcript between iterdir and this stat, which
                # is an ordinary absence; anything else is a transcript this listing did not read.
                if stat == "unreadable":
                    unreadable += 1
                continue
            if not S_ISREG(stat.st_mode):
                continue
            seen.add(path.stem)
            cached = self._cached_row(path.stem, stat)
            if cached is not None:
                rows.append(cached)
            else:
                unscanned.append((path, stat, root))

        # Rows the user may never have seen do not justify holding them forever: a file that is
        # no longer in the project cannot become a row again without being scanned again.
        for gone in [sid for sid in self._row_cache if sid not in seen]:
            del self._row_cache[gone]

        unscanned.sort(key=lambda item: item[1].st_mtime_ns, reverse=True)
        overdue = 0
        for index, (path, stat, root) in enumerate(unscanned):
            if clock() - started >= LIST_DEADLINE_S:
                overdue = len(unscanned) - index
                break
            try:
                row = self._scan_and_cache(path, stat, root)
            except FileNotFoundError:
                continue  # pruned between the stat and the read: still an absence, not a failure
            except _ChangedDuringRead:
                # A chat being written: the row it had is better than no row until it rests.
                known = self._row_cache.get(path.stem)
                if known is None:
                    unreadable += 1
                else:
                    rows.append(known[2])
                continue
            except OSError:
                unreadable += 1
                continue
            if row is not None:
                rows.append(row)

        rows.sort(key=lambda r: r.modified, reverse=True)
        if roots is None:
            # A `ready` list would present chats run in other folders as gone.
            return SessionsResult(sessions=rows, state="error", reason="read_failed")
        # `partial` and a count travel together, in both directions, and one expression decides
        # both: the rail's only sentence for a partial listing names the number it could not
        # read, so `partial` with nothing omitted has nothing truthful to say, and `ready` with
        # something omitted would show an incomplete list as if it were the whole one. Only
        # `error` above is free of the rule, because it shows no count at all.
        omitted = overdue + unreadable
        if truncated:
            # Recorded sessions beyond the cap were never looked for: an unknown count is never
            # zero, and a `ready` list would let the window drop labels of chats it cannot see.
            omitted = max(omitted, 1)
        if omitted == 0:
            return SessionsResult(sessions=rows, state="ready")
        # The deadline wins when both happened: it is the one the next listing will fix by
        # itself, and it says something the user can act on (wait, or look at fewer sessions).
        reason = "time_budget" if overdue else "scan_budget" if truncated else "read_failed"
        return SessionsResult(sessions=rows, state="partial", reason=reason, omitted=omitted)

    def _search_transcript(
        self,
        path: Path,
        size: int,
        row: SessionRow,
        query: str,
        probes: tuple[bytes, ...],
        budget: Budget,
        limit: int,
        root: Path | None = None,
    ) -> list[SearchHit]:
        """At most `limit` hits from one transcript of a session run in `root` (None: the vault):
        the whole file within FULL_READ_BYTES, else its newest tail window. Raises OSError, so a
        caller can tell an unread file from one with no matches; `budget` raises its own
        TimeoutError or InterruptedError."""
        from viki_agent.conversations.conversation_search import match_span

        raw = _window(path, 0, size) if size <= FULL_READ_BYTES else _tail_window(path, size)
        mapper = Mapper(vault=str(root or self.vault), mode="default")
        out: list[SearchHit] = []
        # `bytes.lower()` folds A-Z and nothing else, so when no probe holds an ASCII
        # letter no fold can change whether a line matches — and skipping it drops a
        # second full-size copy of every line of the file. A query with no ASCII letter (one in
        # CJK script, say) takes that path, and the file this runs over can be hundreds of MB.
        fold = any(0x61 <= byte <= 0x7A for byte in b"".join(probes))
        # An accented, Cyrillic or Greek letter has a case that `bytes.lower()` leaves alone.
        cased = any(
            not char.isascii() and char != char.upper() for char in b"".join(probes).decode("utf-8")
        )
        for line in _iter_lines(raw):
            if len(out) >= limit:
                break
            if cased:
                low = line.decode("utf-8", errors="replace").lower().encode("utf-8")
            else:
                low = line.lower() if fold else line
            if not any(probe in low for probe in probes):
                continue
            try:
                entry = json.loads(line.decode("utf-8", errors="replace"))
            except ValueError, RecursionError:
                continue
            # A message sent into a running reply is stored as an attachment; the mapper drops the
            # attachments that are no message.
            if not isinstance(entry, dict) or not (
                entry.get("type") in ("user", "assistant", "attachment") or is_command_answer(entry)
            ):
                continue
            at = str(entry.get("timestamp", ""))
            for event in _map_entry(mapper, entry):
                if len(out) >= limit:
                    break
                role: Literal["user", "assistant"]
                if isinstance(event, UserMessage):
                    role, raw_text = "user", shown_prompt(event.command, event.text)
                elif isinstance(event, TextDone):
                    role, raw_text = "assistant", event.text
                else:
                    continue
                text = " ".join(raw_text.split())
                span = match_span(text, query, budget)
                if span is None:
                    continue
                out.append(
                    SearchHit(
                        session_id=row.session_id,
                        title=row.title,
                        role=role,
                        snippet=_snippet(text, *span, SNIPPET_LEN),
                        at=at,
                    )
                )
        return out

    def search(self, query: str) -> list[SearchHit]:
        """Titles and the text the user and VIKI wrote (see the module rules)."""
        return self.run_search(query).hits

    def run_search(
        self,
        query: str,
        *,
        chats: Callable[[list[SessionRow]], Mapping[str, tuple[str, str]]] | None = None,
        cancelled: Callable[[], bool] | None = None,
        clock: Callable[[], float] = time.monotonic,
        titles: Mapping[str, str] | None = None,
    ) -> SearchResult:
        """Search as a typed observation: the hits, how much of the vault they came
        from, and which budget stopped the scan. `chats` answers, for a session that is a part
        of a chat, the chat's id and title: its hits are that chat's.

        Every listed title is compared first: that reads no file, so a chat is found by its name
        however old it is. The transcripts are scanned in the time left, newest first. Titles give
        way to text on a full page, oldest first, down to half of it.

        The budgets are checked between sessions, in this order: cancelled() first,
        so a query the user has already typed past costs no further file; then the deadline,
        measured from this call and so including the listing, because that is the wait they see;
        then the byte budget. One file's scan can overshoot the deadline by its own cost —
        measured at 0.38 s for 96 MiB of the worst case.

        `titles` are the names the user gave chats, by session id. A name stands in for the
        chat's own title, to match on and to show, as it does in the chat list.
        """
        # Imported here: conversation_search imports this module.
        from viki_agent.conversations.conversation_search import Budget, match_span

        started = clock()
        # A lone surrogate (JSON can carry one: a JS string cut mid-pair) has no UTF-8 form.
        query = query.encode("utf-8", "replace").decode("utf-8")
        needle = " ".join(unicodedata.normalize("NFKC", query).split())
        # The 2-character floor guards against 1-letter Latin noise ("x"); that reasoning is
        # ASCII-shaped and doesn't apply to a single CJK character, which is already a selective
        # query, so the floor only applies while every character is ASCII.
        minimum = 2 if needle.isascii() else 1
        if len(needle) < minimum:
            return SearchResult(hits=[], state="ready")
        probes = _line_probes(query)

        listing = self.list_sessions(clock=clock)
        if listing.state == "error":
            # Nothing was searched because nothing could be listed; say which, not "no matches".
            return SearchResult(hits=[], state="error", reason=listing.reason)
        projects: _ProjectFolders = {}
        eligible = [row for row in listing.sessions if not row.other]
        # One snapshot for every row: a listed session that is not in it is the vault's own.
        roots = self._recorded_roots() or {}
        parts = chats(listing.sessions) if chats is not None else {}

        def shown_row(row: SessionRow) -> SessionRow:
            """The row a hit names: its chat's, with the name the user gave it."""
            chat_id, title = parts.get(row.session_id, (row.session_id, ""))
            title = title or (titles or {}).get(row.session_id) or row.title
            return replace(row, session_id=chat_id, title=title)

        # The hits are kept by the session they were found in. A chat may have several.
        named: dict[str, SearchHit] = {}
        titled: set[str] = set()  # the chats whose title is a hit
        bodies: dict[str, list[SearchHit]] = {}
        count = 0  # of the body hits
        overfull = False  # more matched than the page holds
        scanned = 0
        spend = _ScanSpend(clock, started)
        windowed = False
        unread = False  # a session the scan reached and could not open
        stopped: _SearchReason = ""

        def superseded() -> SearchResult:
            # The user has typed past this query: its hits are for a question they are no
            # longer asking, so they are dropped rather than painted over the newer ones.
            return SearchResult(
                hits=[],
                state="partial",
                reason="cancelled",
                scanned=scanned,
                total=len(eligible),
            )

        # The listing alone may have used the time, so the titles have their own.
        budget = Budget(clock() + SEARCH_DEADLINE_S, cancelled or (lambda: False), clock)
        try:
            for row in eligible:
                chat = shown_row(row)
                if chat.session_id in titled or match_span(chat.title, needle, budget) is None:
                    continue
                if len(named) == SEARCH_LIMIT:
                    overfull = True
                    break
                titled.add(chat.session_id)
                named[row.session_id] = SearchHit(
                    session_id=chat.session_id,
                    title=chat.title,
                    role="title",
                    snippet=chat.title,
                    at="",
                )
        except InterruptedError:
            return superseded()
        except TimeoutError:
            stopped = "time_budget"

        most = SEARCH_LIMIT - min(len(named), SEARCH_LIMIT // 2)
        for row in eligible:
            if stopped:
                break
            if count >= most:
                stopped = "hit_limit"
                break
            if cancelled is not None and cancelled():
                return superseded()
            now = clock()
            if now - started >= SEARCH_DEADLINE_S:
                stopped = "time_budget"
                break
            # One chat may finish past the deadline, but not run on without end: folding text
            # built to expand is slow.
            budget = Budget(now + SEARCH_DEADLINE_S, cancelled or (lambda: False), clock)
            recorded = roots.get(row.session_id)
            path = self._transcript(row.session_id, recorded, projects)
            stat = _stat_for_read(path)
            if isinstance(stat, str):
                # Gone or locked since the listing. Its title match stands; there is no file left
                # to search, none is counted as scanned, and the answer says a session went unread.
                unread = True
                continue
            if not spend.charge_first_read(stat.st_size):
                # The scan ends here: this session's text is not searched, the same as one the
                # deadline stopped us before reaching.
                stopped = "scan_budget"
                break
            remaining = HITS_PER_SESSION - (row.session_id in named)
            read = False
            if remaining > 0:
                try:
                    body_hits, stat = _read_settled(
                        path,
                        stat,
                        partial(
                            self._search_transcript,
                            path,
                            row=shown_row(row),
                            query=needle,
                            probes=probes,
                            budget=budget,
                            limit=remaining,
                            root=recorded,
                        ),
                        spend.retry_allowed,
                    )
                    overfull = overfull or len(body_hits) > most - count
                    bodies[row.session_id] = body_hits[: most - count]
                    count += len(bodies[row.session_id])
                    read = True
                except InterruptedError:
                    return superseded()
                except TimeoutError:
                    stopped = "time_budget"
                    break
                except OSError:
                    unread = True  # no hits from it, and no claim that it was searched
            if read:
                scanned += 1
                windowed = windowed or stat.st_size > FULL_READ_BYTES

        shown = set(itertools.islice(named, SEARCH_LIMIT - count))
        overfull = overfull or len(shown) < len(named)
        # The reason that stopped the loop wins; a scan that ran to the end still reports the
        # largest thing it could not see. `unread` is weaker than either of these and than the
        # response cap, so _search_result resolves it last.
        reason: _SearchReason = stopped or (
            "hit_limit"  # the last chat searched can overfill the page
            if overfull
            else "file_budget"
            if windowed
            else "listing_partial"
            if listing.state == "partial"
            else ""
        )
        hits = [
            hit
            for row in eligible
            for hit in (
                *([named[row.session_id]] if row.session_id in shown else ()),
                *bodies.get(row.session_id, ()),
            )
        ]
        return _search_result(hits, reason, scanned, len(eligible), unread=unread)

    def written_files(
        self,
        session_ids: Sequence[str],
        *,
        cancelled: Callable[[], bool] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> WrittenScan:
        """The files the listed chats wrote, one entry per chat and raw path.

        Budgets are checked between chats in run_search's order: cancelled() first (the answer is
        then no files at all), the deadline measured from this call, then the byte budget. A chat
        whose transcript does not exist yet is skipped without a trace; one that changed while it
        was read is read again, up to READ_ATTEMPTS reads in all, each retry charged to the byte
        budget and checked against the deadline. One that cannot be read, or kept changing or could
        not be retried within the budgets, contributes nothing and makes the answer `read_failed`
        unless a stronger reason applies, and so does a failed roots lookup. A tool_use id counts
        once across the call, in the order given. The result is in that order, a chat's files by
        first write."""
        started = clock()
        chats = [sid for sid in dict.fromkeys(session_ids) if _UUID_RE.match(sid)]
        # One snapshot for every chat: a chat that is not in it ran in the vault. A failed lookup
        # leaves every chat to the vault's project, where a chat run in another folder is missing,
        # so the answer cannot be `ready` (the listing's rule: `ready` would present them as gone).
        lookup = self._recorded_roots()
        roots = lookup or {}
        projects: _ProjectFolders = {}
        files: list[WrittenFile] = []
        seen: set[str] = set()
        scanned = 0
        spend = _ScanSpend(clock, started)
        windowed = False
        unread = lookup is None
        stopped: Literal["", "time_budget", "scan_budget"] = ""

        for sid in chats:
            if cancelled is not None and cancelled():
                return WrittenScan(
                    files=[], state="partial", reason="cancelled", scanned=scanned, total=len(chats)
                )
            if clock() - started >= SEARCH_DEADLINE_S:
                stopped = "time_budget"
                break
            recorded = roots.get(sid)
            path = self._transcript(sid, recorded, projects)
            stat = _stat_for_read(path)
            if isinstance(stat, str):
                if stat == "unreadable":
                    unread = True
                continue  # missing: not written yet, which is not a failure
            if not spend.charge_first_read(stat.st_size):
                stopped = "scan_budget"
                break
            try:
                folded, ids, stat = _read_written(path, stat, seen, spend.retry_allowed)
            except OSError:
                unread = True  # nothing from it, and no claim that it was read
                continue
            seen |= ids
            files.extend(
                WrittenFile(sid, written, recorded, at, count)
                for written, (at, count) in folded.items()
            )
            scanned += 1
            windowed = windowed or stat.st_size > FULL_READ_BYTES

        reason: Literal["", "time_budget", "scan_budget", "file_budget", "read_failed"] = (
            stopped or ("file_budget" if windowed else ("read_failed" if unread else ""))
        )
        return WrittenScan(
            files=files,
            state="partial" if reason else "ready",
            reason=reason,
            scanned=scanned,
            total=len(chats),
        )
