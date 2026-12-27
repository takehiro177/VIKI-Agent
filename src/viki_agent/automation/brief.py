"""Vault facts Decision reads: inbox freshness and soon-due project tasks, read once
through the bounded, read-only `VaultService` and turned into small frozen facts the policy
layer can reason about without touching the filesystem itself. The same reads also carry the
oldest inbox captures' own excerpts and tags, each kept task's tags (its tasks.md's own joined
with its project overview's), and, through the separate `read_goals`, the user's active-project
goals, each with when its project folder last changed (`Goal.touched`, taken from the same scan
with no extra read).

Every read goes through `reader` (a `VaultService`); nothing here opens a file, logs, or raises
for an ordinary vault problem — a `VaultError` anywhere in reach only narrows what gets reported,
through `partial`, and never propagates out of `read_vault_facts`. `read_goals` skips a failed or
non-qualifying read the same way, unless the overview is only out of reach for the moment and was
read before.
"""

from __future__ import annotations

import hashlib
import heapq
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta

from viki_agent.automation.card_body import fence_after
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop.contracts import OVERDUE_CHECK_AFTER, item_key
from viki_agent.decision_loop.state import inline_tags
from viki_agent.vaults.vault import Note, NoteEntry, ScanResult, VaultError, VaultService

MAX_INBOX_READS = 20
MAX_INBOX_NOTE_BYTES = 65536
MAX_INBOX_ITEMS = 3
INBOX_EXCERPT_CHARS = 2000
MAX_TASK_FILES = 64
# The tasks listed, and the most overdue of them that Decision proposes on.
MAX_TASK_ITEMS = 5
MAX_ACTED_TASKS = 3
# The tasks read past those listed: they take the places of tasks the user answered and left open.
MAX_MORE_TASKS = 95
MAX_GOAL_READS = 48
MAX_GOALS = 24
SOON_DAYS = 7
TEXT_MAX = 160
# The refusals of a note that a chat, an editor or a sync tool holds just now. Any other says that
# the note itself may not or cannot be read, so nothing read of it before is used.
_BUSY = frozenset({"target_busy", "changed", "read_failed", "root_unavailable"})

_INBOX_PREFIX = "00-inbox/"
_TASKS_REF = re.compile(r"^10-projects/[^/]+/tasks\.md$")
_PROJECT_OVERVIEW_REF = re.compile(r"^10-projects/([^/]+)/\1\.md$")
_TASK_LINE = re.compile(r"^\s*[-*+] \[ \] (.*)$")
_TICKED_LINE = re.compile(r"^\s*[-*+] \[[xX]\] ")
_DATE_TOKEN = re.compile(r"📅 (\d{4}-\d{2}-\d{2})")
_PLACEHOLDER = re.compile(r"^<[^<>]*>$")


@dataclass(frozen=True)
class InboxItem:
    ref: str
    title: str | None
    captured: str
    excerpt: str
    tags: tuple[str, ...] | None


@dataclass(frozen=True)
class InboxFacts:
    count: int
    oldest: str | None
    checked: int
    undated: int
    partial: bool
    items: tuple[InboxItem, ...] = ()


@dataclass(frozen=True)
class TaskItem:
    ref: str
    line: int
    text: str
    due: date
    tags: tuple[str, ...] | None = None


@dataclass(frozen=True)
class TickedFile:
    ref: str
    count: int
    digest: str
    tags: tuple[str, ...] | None


@dataclass(frozen=True)
class TaskFacts:
    overdue: int
    today: int
    soon: int
    items: tuple[TaskItem, ...]
    files: int
    files_key: str
    partial: bool
    ticked: tuple[TickedFile, ...] = ()
    # `(ref, overdue_key)` of each file with a task `OVERDUE_CHECK_AFTER` or more past due, made
    # from all of them, so another file's change never moves it.
    overdue_keys: tuple[tuple[str, str], ...] = ()
    # The next `MAX_MORE_TASKS` after `items`, in the same order.
    more: tuple[TaskItem, ...] = ()


@dataclass(frozen=True)
class VaultFacts:
    inbox: InboxFacts
    tasks: TaskFacts


@dataclass(frozen=True)
class Goal:
    ref: str
    title: str | None
    tags: tuple[str, ...] | None
    # Newest modification of any note under the project's folder; None when the scan was partial
    # (a newer note may be unseen) or the stamp is not a usable instant.
    touched: datetime | None = None


def captured_at(value: str | None) -> datetime | None:
    """A `captured:` frontmatter value as an aware instant. A date or time with no UTC offset is
    this computer's local time. None when it can't be read, or is so close to year 1 or year 9999
    that its UTC form (what `stamp()` needs) overflows."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    try:
        aware = parsed if parsed.tzinfo is not None else parsed.astimezone()
        aware.astimezone(UTC)
    except OverflowError, OSError, ValueError:  # Windows refuses a local time before 1970
        return None
    return aware


def _fenced_lines(lines: list[str]) -> list[bool]:
    """True for every line inside a ``` or ~~~ fence, delimiter lines included, plus every line
    of a multi-line HTML comment — an unclosed `<!--` line through the next line that contains
    `-->` — so a checklist line quoted inside a fenced example, or commented out, is never parsed
    as a real task."""
    fenced = [False] * len(lines)
    fence = ""
    in_comment = False
    for i, line in enumerate(lines):
        stripped = line.strip()
        if in_comment:
            fenced[i] = True
            in_comment = "-->" not in stripped
            continue
        if not fence and stripped.startswith("<!--") and "-->" not in stripped:
            fenced[i] = True
            in_comment = True
            continue
        was, fence = fence, fence_after(fence, stripped, tildes=True)
        fenced[i] = bool(was or fence)
    return fenced


def _clean_text(text: str) -> str:
    """Backticks, `**` and wikilink brackets removed, whitespace collapsed."""
    cleaned = text.replace("`", "").replace("**", "").replace("[[", "").replace("]]", "")
    return " ".join(cleaned.split())


def _cut(text: str, limit: int) -> str:
    """`text` cut to at most `limit` characters, with "…" last if cut."""
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _body_text(text: str) -> str:
    """`text` after its closing frontmatter `---` line, unchanged; the whole text when there is
    no frontmatter block, empty when one opens but never closes."""
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        return text
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            return "".join(lines[i + 1 :])
    return ""


def tags_of(note: Note) -> tuple[str, ...] | None:
    """Lower-cased frontmatter tags with any leading `#` stripped, as the display parser reads
    them: `()` for a note with none, whether `tags: []` or no `tags` key at all (as in most
    tasks.md files and inbox captures, which are schema-exempt). `None` when they are unknown:
    the display parser could not read the frontmatter, or it found no frontmatter where the
    plain key reader still found a `tags` key (a "--- " opening line, say)."""
    display = note.display_metadata
    if display is None or display.tags is None:
        return None
    if display.frontmatter_state == "absent" and "tags" in note.frontmatter:
        return None
    return tuple(tag.removeprefix("#").lower() for tag in display.tags)


def parse_tasks(text: str, today: date) -> list[tuple[int, str, date]]:
    """Open (unchecked) checkbox lines outside fenced code blocks that carry a first
    `📅 YYYY-MM-DD` due date no later than `today + SOON_DAYS`: `(1-based line, display text,
    due date)`. An invalid calendar date skips the line; a line with no date token at all is not
    a dated task; a line whose display text is nothing but one untouched `<placeholder>` (a
    template's `<next action>`) is skipped too."""
    lines = text.split("\n")
    fenced = _fenced_lines(lines)
    horizon = today + timedelta(days=SOON_DAYS)
    items: list[tuple[int, str, date]] = []
    for i, raw in enumerate(lines):
        if fenced[i]:
            continue
        match = _TASK_LINE.match(raw.removesuffix("\r"))
        if match is None:
            continue
        content = match.group(1)
        found = _DATE_TOKEN.search(content)
        if found is None:
            continue
        try:
            due = date.fromisoformat(found.group(1))
        except ValueError:
            continue
        if due > horizon:
            continue
        display = _clean_text(content[: found.start()] + content[found.end() :])
        if _PLACEHOLDER.match(display):
            continue
        items.append((i + 1, _cut(display, TEXT_MAX), due))
    return items


def parse_ticked(text: str) -> list[str]:
    """Checked (`- [x]` / `- [X]`) checkbox lines outside fenced code blocks (the same fence
    rule `parse_tasks` uses, so a checked box quoted inside a fenced example or a comment is
    never counted), in original order, each with any trailing `\\r` stripped."""
    lines = text.split("\n")
    fenced = _fenced_lines(lines)
    ticked: list[str] = []
    for i, raw in enumerate(lines):
        if fenced[i]:
            continue
        line = raw.removesuffix("\r")
        if _TICKED_LINE.match(line):
            ticked.append(line)
    return ticked


def overdue_key(ref: str, late: Iterable[tuple[date, str]]) -> str:
    """The item key of one tasks file's set of overdue `(due date, text)` tasks."""
    return item_key(
        "overdue_tasks", ref, *sorted(f"{due.isoformat()} {text}" for due, text in late)
    )


def _files_key(pairs: Iterable[tuple[str, str]]) -> str:
    joined = "\n".join(f"{ref}\t{sha}" for ref, sha in pairs)
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


_EMPTY_INBOX = InboxFacts(count=0, oldest=None, checked=0, undated=0, partial=True)
_EMPTY_TASKS = TaskFacts(
    overdue=0, today=0, soon=0, items=(), files=0, files_key=_files_key(()), partial=True
)


def _with_inline_tags(own: tuple[str, ...] | None, text: str) -> tuple[str, ...] | None:
    """`own` (a note's frontmatter tags) then each inline tag written anywhere in `text`, once
    each. `None` (unknown) stays `None`: the note is then held under any tag rule. The scan reads
    the whole text it is given, frontmatter included, so a tag-like word there can over-hold,
    which is the safe side."""
    if own is None:
        return None
    return tuple(dict.fromkeys((*own, *inline_tags(text))))


def _inbox_item(entry: NoteEntry, note: Note, at: datetime) -> InboxItem:
    display = note.display_metadata
    title = display.display_title if display is not None else None
    excerpt = _body_text(note.text)[:INBOX_EXCERPT_CHARS]
    # The excerpt is cut, but the capture's tags come from its whole text (at most
    # MAX_INBOX_NOTE_BYTES, checked before and after the read): a tag below the cut still holds it.
    return InboxItem(
        entry.ref, title, stamp(at), excerpt, _with_inline_tags(tags_of(note), note.text)
    )


def _inbox_facts(reader: VaultService, workspace_id: str, scan: ScanResult) -> InboxFacts:
    # `scan.entries` already arrives sorted by `ref.casefold()` (VaultService._scan_root), so
    # filtering keeps "the first 20 by ref" without a second sort.
    entries = [e for e in scan.entries if e.ref.casefold().startswith(_INBOX_PREFIX)]
    count = len(entries)
    checked = entries[:MAX_INBOX_READS]
    undated = 0
    read_failed = False
    oldest_at: datetime | None = None
    # Every dated, successfully-read note in `checked`: at most MAX_INBOX_READS, so collecting
    # them (rather than streaming through a heap) is cheap, and `items` below re-reads nothing.
    dated: list[tuple[datetime, NoteEntry, Note]] = []
    for entry in checked:
        # A capture too large to scan for tags is never read and never used: it cannot be told
        # clear of a Never send tag, so none of its text goes anywhere.
        if entry.bytes > MAX_INBOX_NOTE_BYTES:
            undated += 1
            continue
        try:
            note = reader.read(workspace_id, entry.ref)
        except VaultError:
            read_failed = True
            continue
        if note.byte_size > MAX_INBOX_NOTE_BYTES:  # grew since the scan: the same rule
            undated += 1
            continue
        at = captured_at(note.frontmatter.get("captured"))
        if at is None:
            undated += 1
            continue
        if oldest_at is None or at < oldest_at:
            oldest_at = at
        dated.append((at, entry, note))
    partial = scan.partial or read_failed or count > MAX_INBOX_READS
    oldest = stamp(oldest_at) if oldest_at is not None else None
    kept = sorted(dated, key=lambda d: (d[0], d[1].ref))[:MAX_INBOX_ITEMS]
    items = tuple(_inbox_item(entry, note, at) for at, entry, note in kept)
    return InboxFacts(count, oldest, len(checked), undated, partial, items)


def _task_overview_tags(
    reader: VaultService, workspace_id: str, scan: ScanResult, items: tuple[TaskItem, ...]
) -> dict[str, tuple[str, ...] | None]:
    """Each kept item's project overview's tags (`10-projects/<slug>/<slug>.md`): its frontmatter
    tags, then each inline tag of its whole already-read text once -- read once per distinct
    project among `items`, so at most one extra read for each of the `MAX_TASK_FILES` files. A
    project with no overview has no tags, `()`: the read finds no such note and `scan` lists none
    in another letter case either. Any other failed read, or frontmatter tags that are themselves
    unknown, leaves that project's tags unknown, `None`."""
    tags_by_slug: dict[str, tuple[str, ...] | None] = {}
    for item in items:
        slug = item.ref.split("/")[1]
        if slug in tags_by_slug:
            continue
        ref = f"10-projects/{slug}/{slug}.md"
        try:
            note = reader.read(workspace_id, ref)
        except VaultError as error:
            missing = error.code == "missing_note" and not _listed(scan, ref)
            tags_by_slug[slug] = () if missing else None
            continue
        tags_by_slug[slug] = _with_inline_tags(tags_of(note), note.text)
    return tags_by_slug


def _listed(scan: ScanResult, ref: str) -> bool:
    """Whether `scan` lists `ref` in any letter case."""
    key = ref.casefold()
    return any(entry.ref.casefold() == key for entry in scan.entries)


def _joined_tags(
    own: tuple[str, ...] | None, project: tuple[str, ...] | None
) -> tuple[str, ...] | None:
    """A task's tags: its tasks.md's own, then its project overview's, each once; None (unknown)
    when either is unknown."""
    if own is None or project is None:
        return None
    return tuple(dict.fromkeys((*own, *project)))


def _ticked_tags(
    own: tuple[str, ...] | None,
    slug: str,
    tags_by_slug: dict[str, tuple[str, ...] | None],
    scan: ScanResult,
) -> tuple[str, ...] | None:
    """A ticked file's tags, joined with its project overview's the same way a kept task's are,
    without any extra read: the overview's tags already in `tags_by_slug` when this project had
    a kept item (so its overview was read for that); `()` (no overview, so `own` alone is already
    complete) when `scan` lists no overview for `slug` in any case; otherwise unknown (`None`),
    so a never-send tag rule on an unread overview still holds the file back rather than risk
    sending it."""
    if slug in tags_by_slug:
        return _joined_tags(own, tags_by_slug[slug])
    if not _listed(scan, f"10-projects/{slug}/{slug}.md"):
        return _joined_tags(own, ())
    return None


def _task_facts(
    reader: VaultService, workspace_id: str, scan: ScanResult, today: date
) -> TaskFacts:
    # The most recently changed files, kept in the scan's own order.
    found = [e for e in scan.entries if _TASKS_REF.match(e.ref.casefold())]
    newest = heapq.nlargest(MAX_TASK_FILES, found, key=lambda e: e.modified)
    kept = {e.ref for e in newest}
    candidates = [e for e in found if e.ref in kept]
    pairs: list[tuple[str, str]] = []
    ticked: list[TickedFile] = []
    overdue_keys: list[tuple[str, str]] = []
    read_failed = False
    counts = {"overdue": 0, "today": 0, "soon": 0}

    def parsed_items() -> Iterable[TaskItem]:
        nonlocal read_failed
        for entry in candidates:
            try:
                note = reader.read(workspace_id, entry.ref)
            except VaultError:
                read_failed = True
                continue
            pairs.append((entry.ref, note.sha256))
            # The file's frontmatter tags, then each inline tag written anywhere in the file: one
            # Never send tag holds every task and ticked line of the file, wherever it sits.
            # Joined with the overview's below, once the best are known.
            own_tags = _with_inline_tags(tags_of(note), note.text)
            ticked_lines = parse_ticked(note.text)
            ticked.append(
                TickedFile(
                    entry.ref,
                    len(ticked_lines),
                    hashlib.sha256("\n".join(ticked_lines).encode("utf-8")).hexdigest(),
                    own_tags,
                )
            )
            parsed = parse_tasks(note.text, today)
            late = [(due, text) for _, text, due in parsed if today - due >= OVERDUE_CHECK_AFTER]
            if late:
                overdue_keys.append((entry.ref, overdue_key(entry.ref, late)))
            for line, line_text, due in parsed:
                if due < today:
                    counts["overdue"] += 1
                elif due == today:
                    counts["today"] += 1
                else:
                    counts["soon"] += 1
                yield TaskItem(entry.ref, line, line_text, due, own_tags)

    def bucket_key(item: TaskItem) -> tuple[int, date, str, int]:
        bucket = 0 if item.due < today else 1 if item.due == today else 2
        return (bucket, item.due, item.ref, item.line)

    # The byte cap bounds the bytes read, not the parsed form: the capped files can still parse into
    # millions of TaskItems. `nsmallest` walks this generator once and keeps only the best
    # few it needs in memory, instead of materializing every item and sorting three times.
    best = tuple(heapq.nsmallest(MAX_TASK_ITEMS + MAX_MORE_TASKS, parsed_items(), key=bucket_key))
    tags_by_slug = _task_overview_tags(reader, workspace_id, scan, best)
    best = tuple(
        replace(item, tags=_joined_tags(item.tags, tags_by_slug.get(item.ref.split("/")[1])))
        for item in best
    )
    ticked_files = tuple(
        replace(tf, tags=_ticked_tags(tf.tags, tf.ref.split("/")[1], tags_by_slug, scan))
        for tf in ticked
    )
    return TaskFacts(
        overdue=counts["overdue"],
        today=counts["today"],
        soon=counts["soon"],
        items=best[:MAX_TASK_ITEMS],
        files=len(candidates),
        files_key=_files_key(pairs),
        partial=scan.partial or read_failed or len(found) > len(candidates),
        ticked=ticked_files,
        overdue_keys=tuple(overdue_keys),
        more=best[MAX_TASK_ITEMS:],
    )


def read_vault_facts(reader: VaultService, workspace_id: str, today: date) -> VaultFacts:
    """Inbox freshness and soon-due project tasks, from one `reader.scan`. A `VaultError` there
    gives empty, all-partial facts; this function itself never raises."""
    try:
        scan = reader.scan(workspace_id)
    except VaultError:
        return VaultFacts(inbox=_EMPTY_INBOX, tasks=_EMPTY_TASKS)
    return VaultFacts(
        inbox=_inbox_facts(reader, workspace_id, scan),
        tasks=_task_facts(reader, workspace_id, scan, today),
    )


def _instant(stamp: float | None) -> datetime | None:
    try:
        return None if stamp is None else datetime.fromtimestamp(stamp, UTC)
    except OverflowError, OSError, ValueError:
        return None


def read_goals(
    reader: VaultService, workspace_id: str, scan: ScanResult, last: Sequence[Goal] = ()
) -> tuple[Goal, ...]:
    """Up to `MAX_GOALS` active projects, newest-modified first: project overviews
    (`10-projects/<slug>/<slug>.md`) whose frontmatter reads `type: project` and
    `status: active`, from at most `MAX_GOAL_READS` reads of the given `scan` (never re-scanned
    here). An overview that is busy (`_BUSY`) keeps its goal of `last`, what the check before read;
    any other failed read, or an overview that isn't an active project, is skipped rather than
    raised; reading stops as soon as `MAX_GOALS` qualify. Each goal's `touched` is the newest
    `modified` of any scanned note under its project folder (nested, any letter case), or None
    when the scan is partial or that stamp is not finite or cannot become a datetime."""
    newest: dict[str, float] = {}
    for entry in scan.entries:
        parts = entry.ref.casefold().split("/")
        if len(parts) >= 3 and parts[0] == "10-projects":
            newest[parts[1]] = max(newest.get(parts[1], entry.modified), entry.modified)
    candidates = sorted(
        (entry for entry in scan.entries if _PROJECT_OVERVIEW_REF.match(entry.ref.casefold())),
        key=lambda entry: entry.modified,
        reverse=True,
    )[:MAX_GOAL_READS]
    known = {goal.ref: goal for goal in last}
    goals: list[Goal] = []
    for entry in candidates:
        if len(goals) >= MAX_GOALS:
            break
        slug = entry.ref.casefold().split("/")[1]
        touched = None if scan.partial else _instant(newest.get(slug))
        try:
            note = reader.read(workspace_id, entry.ref)
        except VaultError as exc:
            if exc.code in _BUSY and entry.ref in known:
                goals.append(replace(known[entry.ref], touched=touched))
            continue
        display = note.display_metadata
        if display is None or display.type != "project" or display.status != "active":
            continue
        goals.append(
            Goal(
                note.ref,
                display.display_title,
                _with_inline_tags(tags_of(note), note.text),
                touched,
            )
        )
    return tuple(goals)
