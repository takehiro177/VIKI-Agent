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

`read` never raises. `failures` is `decisions_unknown` without a scan, and `decisions_partial` when
the scan was partial, the folder holds more than `MAX_NOTES` notes or a read failed. The memory
lives as long as the reader.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime
from itertools import islice
from pathlib import PurePosixPath

from viki_agent.decision_loop.contracts import DecisionNote, DecisionNotes
from viki_agent.decision_loop.memory_drift import _changed
from viki_agent.vaults.vault import NOTE_SUFFIXES, ScanResult, VaultError, VaultService

MAX_NOTES = 512

_FOLDER = "decisions/"
_FIELDS = ("type", "status", "revisit")
_FRONTMATTER_LINES = 256
# A day, with or without a time after it: Obsidian has a property type for each.
_DAY = re.compile(r"(\d{4}-\d{2}-\d{2})(?:[T ].*)?", re.ASCII)


@dataclass(frozen=True)
class Seen:
    """What reading one note told, valid while its file stays the same: the decision it records,
    None for any other note."""

    modified: float
    bytes: int
    note: DecisionNote | None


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
                    text = self._reader.read(workspace_id, entry.ref).text
                except Exception:  # a VaultError or anything else: the cycle goes on
                    partial = True
                    continue
                note = _decision(entry.ref, text, changed)
                known[entry.ref] = Seen(entry.modified, entry.bytes, note)
        self._seen[workspace_id] = known
        return DecisionNotes(_notes(known.values()), ("decisions_partial",) if partial else ())

    def _gone(self, workspace_id: str, ref: str) -> bool:
        try:
            self._reader.read(workspace_id, ref)
        except Exception as error:
            # `unsafe_path`: the whole folder is gone, or a link now stands in its place.
            return isinstance(error, VaultError) and error.code in ("missing_note", "unsafe_path")
        return False


def _notes(seen: Iterable[Seen]) -> tuple[DecisionNote, ...]:
    notes = [told.note for told in seen if told.note is not None]
    return tuple(sorted(notes, key=lambda note: (-note.changed.timestamp(), note.ref)))


def _in_folder(ref: str) -> bool:
    return (
        ref.startswith(_FOLDER)
        and ref.count("/") == 1
        and PurePosixPath(ref).suffix.casefold() in NOTE_SUFFIXES
    )


def _decision(ref: str, text: str, changed: datetime) -> DecisionNote | None:
    fields = _frontmatter(text)
    if fields.get("type") != "decision":
        return None
    return DecisionNote(ref, fields.get("status") or None, _day(fields.get("revisit", "")), changed)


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
