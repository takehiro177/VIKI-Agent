"""The recorded decisions of one vault: the notes directly in its `decisions/` folder.

`DecisionNotesReader.read` lists that folder itself (`VaultService.folder_stamp`: file facts, no
text), so a vault too large to scan in its time still shows every decision. It takes the plain note
files, newest change first (ties by ref), at most `MAX_NOTES`. A note is read once, through
`VaultService.read`, and what that told (`Seen`) is remembered per workspace while the file stays as
it was listed, so only new and changed notes cost a read. One that no read can open (`_NEVER`)
counts as no decision until its file changes. A change time a `datetime` cannot hold leaves the note
out.

The answer is what the folder holds now, without the notes that left it. A note whose read failed
stays as it was last known and is tried again the next time. A folder that is missing, or a link,
holds none; with one that cannot be listed the answer is all that was last known. A note that is
only remembered has unknown tags, since the file may carry others by now, and Never send must not go
by the old ones.

`read` never raises. `failures` is `decisions_unknown` when the folder could not be listed, and
`decisions_partial` when a read failed. The memory lives as long as the reader.

`offered` orders the accepted decisions for one item's request to the Decision model; `state.py`
decides which of them may go and how many.
"""

from __future__ import annotations

import re
import stat
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import date, datetime
from itertools import islice
from pathlib import PurePosixPath

from viki_agent.automation.brief import _with_inline_tags, tags_of
from viki_agent.decision_loop.contracts import DecisionNote, DecisionNotes
from viki_agent.decision_loop.memory_drift import _changed
from viki_agent.decision_loop.state import _fold
from viki_agent.vaults.vault import Note, VaultError, VaultService

MAX_NOTES = 512

_FOLDER = "decisions"
_NEVER = ("note_too_large", "invalid_encoding", "invalid_ref")
_FIELDS = ("type", "status", "revisit", "decided_on", "up")
_PROJECT_TAG = "project/"
# The target of a wikilink, less its heading and its label.
_LINK = re.compile(r"\[\[([^\]|#]+)")
_FRONTMATTER_LINES = 256
# A day, with or without a time after it: Obsidian has a property type for each.
_DAY = re.compile(r"(\d{4}-\d{2}-\d{2})(?:[T ].*)?", re.ASCII)

type _Row = tuple[str, int, int, int, int, int, int]  # one of `VaultService.folder_stamp`


@dataclass(frozen=True)
class Seen:
    """What reading one note told, valid while its `row` of the listing stays the same: the
    decision it records, None for any other note."""

    row: _Row
    note: DecisionNote | None


class DecisionNotesReader:
    def __init__(self, reader: VaultService) -> None:
        self._reader = reader
        self._seen: dict[str, dict[str, Seen]] = {}

    def read(self, workspace_id: str) -> DecisionNotes:
        """What is known of the vault's decisions now, newest change first."""
        seen = self._seen.get(workspace_id, {})
        try:
            rows = self._reader.folder_stamp(workspace_id, _FOLDER)
        except Exception as error:
            if not isinstance(error, VaultError) or error.code != "unsafe_path":
                kept = [_remembered(told) for told in seen.values()]
                return DecisionNotes(_notes(kept), ("decisions_unknown",))
            rows = ()  # no such folder, or a link in its place
        failures: tuple[str, ...] = ()
        # A new map, stored whole at the end: the read of a halted cycle may still be running.
        known: dict[str, Seen] = {}
        for ref, row, changed in _newest(rows):
            told = seen.get(ref)
            if told is None or told.row != row:
                try:
                    note = _decision(ref, self._reader.read(workspace_id, ref), changed)
                    told = Seen(row, note)
                except Exception as error:  # a VaultError or anything else: the cycle goes on
                    if isinstance(error, VaultError) and error.code in _NEVER:
                        told = Seen(row, None)
                    else:
                        failures = ("decisions_partial",)
                        told = None if told is None else _remembered(told)
            if told is not None:
                known[ref] = told
        self._seen[workspace_id] = known
        return DecisionNotes(_notes(known.values()), failures)


def offered(notes: Iterable[DecisionNote], project: str | None) -> tuple[DecisionNote, ...]:
    """The accepted decisions of `notes` for an item of `project` (any letter case, None for no
    project): those of its project first, then the newest by the day they were decided (else last
    changed), ties by ref."""
    own = None if project is None else _fold(project)

    def place(note: DecisionNote) -> tuple[bool, int, str]:
        day = note.decided or note.changed.date()
        return own not in note.projects, -day.toordinal(), note.ref

    return tuple(sorted((note for note in notes if note.status == "accepted"), key=place))


def project_tag(tags: Iterable[str]) -> str | None:
    """What the first `project/<slug>` tag names, as written."""
    slugs = (tag[len(_PROJECT_TAG) :] for tag in tags if tag.startswith(_PROJECT_TAG))
    return next((slug for slug in slugs if slug), None)


def _remembered(told: Seen) -> Seen:
    """`told` for a file that could not be read again: its decision with unknown tags."""
    return told if told.note is None else replace(told, note=replace(told.note, tags=None))


def _newest(rows: Iterable[_Row]) -> list[tuple[str, _Row, datetime]]:
    """The plain files among `rows` (no link, no second name), newest change first, at most
    `MAX_NOTES`: each one's ref, its row and when it changed."""
    listed: list[tuple[str, _Row, datetime]] = []
    for row in rows:
        name, _, mode, links, _, modified, attributes = row
        linked = attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT or links != 1
        changed = _changed(modified / 1e9)
        if stat.S_ISREG(mode) and not linked and changed is not None:
            listed.append((f"{_FOLDER}/{name}", row, changed))
    return sorted(listed, key=lambda one: (-one[1][5], one[0]))[:MAX_NOTES]


def _notes(seen: Iterable[Seen]) -> tuple[DecisionNote, ...]:
    notes = [told.note for told in seen if told.note is not None]
    return tuple(sorted(notes, key=lambda note: (-note.changed.timestamp(), note.ref)))


def _decision(ref: str, read: Note, changed: datetime) -> DecisionNote | None:
    fields = _frontmatter(read.text)
    if fields.get("type") != "decision":
        return None
    tags = _with_inline_tags(tags_of(read), read.text)
    link = _LINK.search(fields.get("up", ""))
    named = (link and PurePosixPath(link[1].strip()).name, project_tag(tags or ()))
    return DecisionNote(
        ref,
        fields.get("status") or None,
        _day(fields.get("revisit", "")),
        changed,
        tags=tags,
        projects=tuple(_fold(name) for name in named if name),
        decided=_day(fields.get("decided_on", "")),
    )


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
