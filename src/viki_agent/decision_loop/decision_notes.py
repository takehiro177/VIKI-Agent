"""The recorded decisions of one vault: the notes directly in its `decisions/` folder.

`DecisionNotesReader.read` starts from the vault's scan, so listing costs nothing: it takes the
note files directly in the folder, newest change first (ties by ref), at most `MAX_NOTES`. A note is
read once, through `VaultService.read`, and what that told (`Seen`) is remembered per workspace
while the file's change time and size stay the same, so only new and changed notes cost a read.

The answer is all that is remembered. A note whose read failed, one that a partial scan missed and,
with no scan, the whole folder therefore stay as they were last known. A whole scan forgets the
notes it does not list. A partial one, which is all that some vaults ever get (one linked file is
enough), has each such note read again, and forgotten once the vault says it is not there. A change
time a `datetime` cannot hold leaves the note out.

A note's project is the one its `up:` wikilink names, when the scan lists something in that
`10-projects/` folder, else the one its first `project/` tag names. The folders are looked at in
every scan, so a project that appears later counts without the note being read again; a partial
scan takes no project away from a note.

`read` never raises. `failures` is `decisions_unknown` without a scan, and `decisions_partial` when
the scan was partial, the folder holds more than `MAX_NOTES` notes or a read failed. The memory
lives as long as the reader.

`offered` orders the accepted decisions for one item's request to the Decision model; `state.py`
decides which of them may go and how many.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import date, datetime
from itertools import islice
from pathlib import PurePosixPath

from viki_agent.automation.brief import _with_inline_tags, tags_of
from viki_agent.decision_loop.contracts import DecisionNote, DecisionNotes
from viki_agent.decision_loop.memory_drift import _changed
from viki_agent.decision_loop.state import _fold, _project
from viki_agent.vaults.vault import NOTE_SUFFIXES, Note, ScanResult, VaultError, VaultService

MAX_NOTES = 512

_FOLDER = "decisions/"
_FIELDS = ("type", "status", "revisit", "decided_on", "up")
_PROJECT_TAG = "project/"
# The target of a wikilink, less its heading and its label.
_LINK = re.compile(r"\[\[([^\]|#]+)")
_FRONTMATTER_LINES = 256
# A day, with or without a time after it: Obsidian has a property type for each.
_DAY = re.compile(r"(\d{4}-\d{2}-\d{2})(?:[T ].*)?", re.ASCII)


@dataclass(frozen=True)
class Seen:
    """What reading one note told, valid while its file stays the same: the decision it records,
    None for any other note, and `up`, the folded name its `up:` links to. The note's project
    alone follows the scan (`_placed`)."""

    modified: float
    bytes: int
    note: DecisionNote | None
    up: str | None = None


class DecisionNotesReader:
    def __init__(self, reader: VaultService) -> None:
        self._reader = reader
        self._seen: dict[str, dict[str, Seen]] = {}

    def read(self, workspace_id: str, scan: ScanResult | None) -> DecisionNotes:
        """What is known of the vault's decisions after this scan, newest change first."""
        seen = self._seen.get(workspace_id, {})
        if scan is None:
            return DecisionNotes(_notes(seen.values()), ("decisions_unknown",))
        listed = {
            entry.ref: (entry, changed)
            for entry in scan.entries
            if _in_folder(entry.ref) and (changed := _changed(entry.modified)) is not None
        }
        partial = scan.partial or len(listed) > MAX_NOTES
        # A new map, stored whole at the end: the read of a halted cycle may still be running.
        known = {
            ref: told
            for ref, told in seen.items()
            if ref in listed or (scan.partial and not self._gone(workspace_id, ref))
        }
        newest = sorted(listed.values(), key=lambda pair: (-pair[0].modified, pair[0].ref))
        for entry, changed in newest[:MAX_NOTES]:
            told = known.get(entry.ref)
            if told is None or (told.modified, told.bytes) != (entry.modified, entry.bytes):
                try:
                    read = self._reader.read(workspace_id, entry.ref)
                    note, up = _decision(entry.ref, read, changed)
                except Exception:  # a VaultError or anything else: the cycle goes on
                    partial = True
                    continue
                known[entry.ref] = Seen(entry.modified, entry.bytes, note, up)
        folders = {_fold(slug) for entry in scan.entries if (slug := _project(entry.ref))}
        known = {ref: _placed(told, folders, scan.partial) for ref, told in known.items()}
        self._seen[workspace_id] = known
        return DecisionNotes(_notes(known.values()), ("decisions_partial",) if partial else ())

    def _gone(self, workspace_id: str, ref: str) -> bool:
        try:
            self._reader.read(workspace_id, ref)
        except Exception as error:
            # `unsafe_path`: the whole folder is gone, or a link now stands in its place.
            return isinstance(error, VaultError) and error.code in ("missing_note", "unsafe_path")
        return False


def offered(notes: Iterable[DecisionNote], project: str | None) -> tuple[DecisionNote, ...]:
    """The accepted decisions of `notes` for an item of `project` (any letter case, None for no
    project): those of its project first, then the newest by the day they were decided (else last
    changed), ties by ref."""
    own = None if project is None else _fold(project)

    def place(note: DecisionNote) -> tuple[bool, int, str]:
        day = note.decided or note.changed.date()
        return own is None or note.project != own, -day.toordinal(), note.ref

    return tuple(sorted((note for note in notes if note.status == "accepted"), key=place))


def project_tag(tags: Iterable[str]) -> str | None:
    """What the first `project/<slug>` tag names, as written."""
    slugs = (tag[len(_PROJECT_TAG) :] for tag in tags if tag.startswith(_PROJECT_TAG))
    return next((slug for slug in slugs if slug), None)


def _placed(told: Seen, folders: set[str], partial: bool) -> Seen:
    """`told` with its note's project read against the project `folders` the scan lists."""
    if (note := told.note) is None:
        return told
    linked = told.up is not None and (told.up in folders or (partial and note.project == told.up))
    tag = project_tag(note.tags or ())
    project = told.up if linked else None if tag is None else _fold(tag)
    return replace(told, note=replace(note, project=project))


def _notes(seen: Iterable[Seen]) -> tuple[DecisionNote, ...]:
    notes = [told.note for told in seen if told.note is not None]
    return tuple(sorted(notes, key=lambda note: (-note.changed.timestamp(), note.ref)))


def _in_folder(ref: str) -> bool:
    return (
        ref.startswith(_FOLDER)
        and ref.count("/") == 1
        and PurePosixPath(ref).suffix.casefold() in NOTE_SUFFIXES
    )


def _decision(ref: str, read: Note, changed: datetime) -> tuple[DecisionNote | None, str | None]:
    """The decision `read` records, its project still to be placed, and what its `up:` names."""
    fields = _frontmatter(read.text)
    if fields.get("type") != "decision":
        return None, None
    link = _LINK.search(fields.get("up", ""))
    note = DecisionNote(
        ref,
        fields.get("status") or None,
        _day(fields.get("revisit", "")),
        changed,
        tags=_with_inline_tags(tags_of(read), read.text),
        decided=_day(fields.get("decided_on", "")),
    )
    return note, None if link is None else _fold(PurePosixPath(link[1].strip()).name)


def _frontmatter(text: str) -> dict[str, str]:
    """The `_FIELDS` among the top-level lines of the note's frontmatter, the first of each; none
    without a closed block. Every other line is passed over, lists over several lines included,
    which is how Obsidian writes tags and aliases and where `Note.frontmatter` stops."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    fields: dict[str, str] = {}
    for line in islice(lines, 1, _FRONTMATTER_LINES + 1):
        if line.strip() == "---":
            return fields
        name, _, value = line.partition(":")
        if name in _FIELDS:
            fields.setdefault(name, _value(value.strip()))
    return {}


def _value(raw: str) -> str:
    """What stands between the quotes, else the text before a comment."""
    if raw[:1] in ("'", '"') and (end := raw.find(raw[0], 1)) > 0:
        return raw[1:end]
    return raw.split(" #", 1)[0].rstrip()


def _day(value: str) -> date | None:
    if (found := _DAY.fullmatch(value)) is None:
        return None
    try:
        return date.fromisoformat(found[1])
    except ValueError:  # such as month 13
        return None
