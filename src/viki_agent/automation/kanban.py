"""Which todo cards wait for a seat on Kanban: notes directly in `kanban/` whose frontmatter
reads `status: todo` and a tag `owner/<seat>`, spelled exactly as the Kanban view reads them.
Model-free and read-only through `reader` (a `VaultService`): one zero-content scan and at most
`MAX_KANBAN_NOTES / _BATCH` bounded metadata-prefix calls, never a full note read. Nothing here
opens a file, logs, or raises for a vault problem; with no card found, a `VaultError`, a partial
listing, a frontmatter the display parser could not read, or more notes than the cap leaves the
answer unknown (`None`), so the caller runs the slot rather than skip a card.

`read_kanban` is the second reader over the same walk (`kanban_notes`, `batches`): every card the
Decision loop can see, with the refs it could not read listed apart and never guessed, and the
moment it read them. `card_refusal` is the third: one scan and one metadata call to check that a
chat-named ref is a readable card of a project; `code_card` is the fourth: the same reads, for a
card of a code project.
"""

from __future__ import annotations

import contextlib
import hashlib
from collections.abc import Collection, Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath

from viki_agent.vaults.note_metadata import DisplayMetadata
from viki_agent.vaults.vault import (
    NOTE_SUFFIXES,
    UNIX_EPOCH,
    MetadataItem,
    NoteEntry,
    ScanResult,
    VaultError,
    VaultService,
)

MAX_KANBAN_NOTES = 128
_BATCH = 32
KANBAN_FOLDER = "kanban"
_GENERIC_STEMS = frozenset({"skill", "readme", "index"})


@dataclass(frozen=True)
class Card:
    ref: str
    title: str
    status: str | None
    tags: tuple[str, ...]
    changed: datetime

    def matches(self, display: DisplayMetadata | None) -> bool:
        """Reject a changed status or assignment between the scan and the card read."""
        return (
            display is not None
            and display.frontmatter_state == "ready"
            and self.status == display.status
            and self.tags == _card_tags(display)
        )


@dataclass(frozen=True)
class KanbanRead:
    """`read_at` is this computer's clock as `read_kanban` began, None for a Kanban no read made:
    a card changed after it carries a file time ahead of the clock."""

    cards: tuple[Card, ...]
    unread: tuple[str, ...]
    complete: bool
    read_at: datetime | None = None


def kanban_notes(scan: ScanResult) -> tuple[NoteEntry, ...]:
    """The notes directly in `kanban/`, in scan order (`scan.entries` arrives sorted by
    casefolded ref)."""
    return tuple(
        entry
        for entry in scan.entries
        if entry.ref.count("/") == 1 and entry.ref.split("/")[0] == KANBAN_FOLDER
    )


def shown_cards(reader: VaultService, workspace_id: str) -> frozenset[str]:
    """The refs of the notes in `kanban/`, from one names-only listing. A `VaultError` propagates
    (`missing_folder` without the folder)."""
    notes = kanban_notes(reader.scan_folder(workspace_id, KANBAN_FOLDER))
    return frozenset(entry.ref for entry in notes)


def _listing(reader: VaultService, workspace_id: str, scan: ScanResult) -> ScanResult:
    """`scan`, or `kanban/`'s own listing when `scan` was cut: the folder sorts late, so the
    notes before it can use up the vault's limits."""
    return reader.scan_folder(workspace_id, KANBAN_FOLDER) if scan.partial else scan


def batches(
    reader: VaultService, workspace_id: str, refs: Sequence[str]
) -> Iterator[tuple[MetadataItem, ...]]:
    """The metadata items of the first `MAX_KANBAN_NOTES` refs, one bounded call per `_BATCH`
    refs, made only as the caller asks for the next batch. A `VaultError` propagates."""
    capped = list(refs[:MAX_KANBAN_NOTES])
    for start in range(0, len(capped), _BATCH):
        yield reader.metadata(workspace_id, capped[start : start + _BATCH]).items


def names_project(tag: str) -> bool:
    """A bare `project/` names none, as Kanban reads it."""
    return tag.startswith("project/") and tag != "project/"


def _card_tags(display: DisplayMetadata) -> tuple[str, ...]:
    return tuple("owner/verifier" if tag == "owner/checker" else tag for tag in display.tags or ())


def waiting_cards(reader: VaultService, workspace_id: str, seat: str) -> tuple[str, ...] | None:
    """The ref of every todo card for `seat` among the first `MAX_KANBAN_NOTES` `kanban/` notes,
    oldest file time first, then by ref, whenever one matched, even beside a note or a later
    batch it could not read. `()` only when the listing is complete, every Kanban note's
    frontmatter was read (`ready` or `absent`), none matched, and Kanban holds at most
    `MAX_KANBAN_NOTES` notes; None otherwise."""
    try:
        scan = _listing(reader, workspace_id, reader.scan(workspace_id))
    except VaultError:
        return None
    if scan.partial:
        return None
    kanban = kanban_notes(scan)
    owner_tag = f"owner/{seat}"
    matched: set[str] = set()
    undecided = False
    try:
        for items in batches(reader, workspace_id, [entry.ref for entry in kanban]):
            for item in items:
                display = item.display_metadata
                if display is None or display.frontmatter_state not in ("ready", "absent"):
                    undecided = True
                elif (
                    display.frontmatter_state == "ready"
                    and display.status == "todo"
                    and display.tags is not None
                    and owner_tag in _card_tags(display)
                ):
                    matched.add(item.ref)
    except VaultError:
        undecided = True
    if matched:
        oldest = sorted(kanban, key=lambda entry: (entry.modified, entry.ref))
        return tuple(entry.ref for entry in oldest if entry.ref in matched)
    return None if undecided or len(kanban) > MAX_KANBAN_NOTES else ()


def card_key(workspace_id: str, ref: str) -> str:
    """The key a run bound to the card at `ref` stores as its `request_hash` in place of the ref:
    the SHA-256 hex of the workspace id and the ref, joined by a NUL."""
    return hashlib.sha256(f"{workspace_id}\0{ref}".encode()).hexdigest()


# Metadata states and reasons that say the read failed this time, not that the note is wrong.
_TRANSIENT_STATES = frozenset({"unknown", "changed"})
_TRANSIENT_REASONS = frozenset({"target_busy", "read_failed"})


def card_refusal(reader: VaultService, vault_id: str, ref: str, project: str) -> str | None:
    """Why `ref` cannot serve as a card of `project` in the vault `vault_id`, or None when it can.
    `ref` is chat data and the caller has already checked `routines.card_nameable`. One scan (and
    `kanban/`'s own when that was cut) and one metadata call of `[ref]`, never a note read or a
    write. The answers:
    `card_not_found` (`ref` is not `kanban/<name>` with a note suffix, the scan does not list it,
    or the note itself cannot serve: its metadata item is absent, unsupported, truncated, not
    valid text, a private path or a missing file, or its frontmatter is not ready),
    `card_other_project` (it has `project/` tags and none is `project/<project>`, spelled exactly)
    and `vault_unavailable` (the scan or the metadata call failed, the listing was cut without
    `ref`, or the card cannot be read right now: its metadata state is `unknown` or `changed`, or
    `unreadable` with reason `target_busy` or `read_failed`); a card without frontmatter or
    without `project/` tags passes."""
    display = _card_display(reader, vault_id, ref)
    if isinstance(display, str):
        return display
    tags = [tag for tag in display.tags or () if names_project(tag)]
    if tags and f"project/{project}" not in tags:
        return "card_other_project"
    return None


def _card_display(reader: VaultService, vault_id: str, ref: str) -> DisplayMetadata | str:
    """The card's display metadata (frontmatter ready or absent), or the `card_refusal` code that
    says it cannot be read."""
    path = PurePosixPath(ref)
    if (
        ref.count("/") != 1
        or path.parts[0] != KANBAN_FOLDER
        or path.suffix.casefold() not in NOTE_SUFFIXES
    ):
        return "card_not_found"
    try:
        scan = _listing(reader, vault_id, reader.scan(vault_id))
    except VaultError:
        return "vault_unavailable"
    if ref not in {entry.ref for entry in kanban_notes(scan)}:
        return "vault_unavailable" if scan.partial else "card_not_found"
    try:
        items = reader.metadata(vault_id, [ref]).items
    except VaultError as exc:
        return "card_not_found" if exc.code == "invalid_metadata_request" else "vault_unavailable"
    item = next((item for item in items if item.ref == ref), None)
    if item is None:
        return "card_not_found"
    if item.state in _TRANSIENT_STATES or (
        item.state == "unreadable" and item.reason in _TRANSIENT_REASONS
    ):
        return "vault_unavailable"
    display = item.display_metadata
    if display is None or display.frontmatter_state not in ("ready", "absent"):
        return "card_not_found"
    return display


@dataclass(frozen=True)
class CodeCard:
    """A card of exactly one known code project: its `ref`, its `status` (None when the note
    names none) and the `slug` of its `project/<slug>` tag."""

    ref: str
    status: str | None
    slug: str


@dataclass(frozen=True)
class PlainCard:
    """A card with no status or no `project/` tag, worked in the vault."""

    ref: str
    status: str | None


def work_card(
    reader: VaultService, vault_id: str, ref: str, slugs: Collection[str]
) -> CodeCard | PlainCard | str:
    """The card at `ref` as a code card, a plain card or a refusal. `slugs` are the recorded
    `projects.slug` values. It reads as `card_refusal` does and returns that function's read
    refusals unchanged (`card_not_found`, `vault_unavailable`). A card with no status or no
    `project/` tag is a `PlainCard`; the others are `several_projects` (more than one distinct
    `project/` tag) and `unknown_project` (the one tag names no slug of `slugs`, spelled
    exactly)."""
    display = _card_display(reader, vault_id, ref)
    if isinstance(display, str):
        return display
    if display.status is None:
        return PlainCard(ref, None)
    named = {tag[len("project/") :] for tag in display.tags or () if names_project(tag)}
    if not named:
        return PlainCard(ref, display.status)
    if len(named) > 1:
        return "several_projects"
    (slug,) = named
    return CodeCard(ref, display.status, slug) if slug in slugs else "unknown_project"


def code_card(
    reader: VaultService, vault_id: str, ref: str, slugs: Collection[str]
) -> CodeCard | str:
    """The card at `ref` as a card of one code project, or why it is none. `slugs` are the
    recorded `projects.slug` values. It reads as `card_refusal` does and returns that function's
    read refusals unchanged (`card_not_found`, `vault_unavailable`); the others are
    `not_code_card` (no frontmatter, no status or no `project/` tag), `several_projects` (more
    than one distinct `project/` tag) and `unknown_project` (the one tag names no slug of
    `slugs`, spelled exactly)."""
    found = work_card(reader, vault_id, ref, slugs)
    return "not_code_card" if isinstance(found, PlainCard) else found


def read_kanban(reader: VaultService, workspace_id: str, scan: ScanResult) -> KanbanRead:
    """Every card among the first `MAX_KANBAN_NOTES` Kanban notes of `scan`. `unread` is every
    Kanban ref the scan lists that did not become a card, in scan order: the refs whose front
    matter, change time or batch could not be read, and the refs listed past the cap, which were
    never read. `complete` says the listing was whole (not partial), so a ref absent from it
    is gone; it does not say nothing is unread."""
    with contextlib.suppress(VaultError):  # else the cut scan's cards still count
        scan = _listing(reader, workspace_id, scan)
    # Taken after the scan, so a file time it listed is later only when it is ahead of the clock.
    read_at = datetime.now(UTC)
    notes = kanban_notes(scan)
    modified = {entry.ref: entry.modified for entry in notes[:MAX_KANBAN_NOTES]}
    cards: list[Card] = []
    with contextlib.suppress(VaultError):
        for items in batches(reader, workspace_id, [entry.ref for entry in notes]):
            cards.extend(_cards(items, modified))
    placed = {card.ref for card in cards}
    return KanbanRead(
        cards=tuple(cards),
        unread=tuple(entry.ref for entry in notes if entry.ref not in placed),
        complete=not scan.partial,
        read_at=read_at,
    )


def _cards(items: tuple[MetadataItem, ...], modified: dict[str, float]) -> Iterator[Card]:
    for item in items:
        display = item.display_metadata
        if display is None or display.frontmatter_state not in ("ready", "absent"):
            continue
        try:
            changed = UNIX_EPOCH + timedelta(seconds=modified[item.ref])
        except OverflowError, ValueError:
            continue
        yield Card(
            item.ref,
            display.display_title or _path_title(item.ref),
            display.status,
            _card_tags(display),
            changed,
        )


def _path_title(ref: str) -> str:
    path = PurePosixPath(ref)
    if path.stem.casefold() in _GENERIC_STEMS:
        return f"{path.parent.name} / {path.name}"
    return path.stem
