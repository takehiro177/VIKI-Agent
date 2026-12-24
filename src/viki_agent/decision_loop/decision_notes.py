"""The recorded decisions of one vault: the notes directly in its `decisions/` folder.

`DecisionNotesReader.read` starts from the vault's scan, so listing costs nothing: it takes the
note files directly in the folder, newest change first (ties by ref), at most `MAX_NOTES`. A note is
read once, through `VaultService.read`, and what that told (`Seen`) is remembered per workspace
while the file's change time and size stay the same, so only new and changed notes cost a read.

The answer is all that is remembered. A note whose read failed, one that a partial scan missed and,
with no scan, the whole folder therefore stay as they were last known: a passing failure never makes
an open question disappear. Only a whole scan forgets a note that is gone. A change time a
`datetime` cannot hold leaves the note out.

`read` never raises. `failures` is `decisions_unknown` without a scan, and `decisions_partial` when
the scan was partial, the folder holds more than `MAX_NOTES` notes or a read failed. The memory
lives as long as the reader.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from itertools import islice
from pathlib import PurePosixPath

from viki_agent.decision_loop.contracts import DecisionNote, DecisionNotes
from viki_agent.decision_loop.memory_drift import _changed
from viki_agent.vaults.vault import NOTE_SUFFIXES, ScanResult, VaultService

MAX_NOTES = 512

_FOLDER = "decisions/"
_FIELDS = ("type", "status", "revisit")
_FRONTMATTER_LINES = 256
# `date.fromisoformat` also takes "20261101" and "2026-W43-3".
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)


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
        seen = self._seen.setdefault(workspace_id, {})
        if scan is None:
            return DecisionNotes(_known(seen), ("decisions_unknown",))
        listed = [
            (entry, changed)
            for entry in scan.entries
            if _in_folder(entry.ref) and (changed := _changed(entry.modified)) is not None
        ]
        if not scan.partial:
            for gone in seen.keys() - {entry.ref for entry, _ in listed}:
                # A cycle that was halted may still be reading in its own thread.
                seen.pop(gone, None)
        listed.sort(key=lambda pair: (-pair[0].modified, pair[0].ref))
        partial = scan.partial or len(listed) > MAX_NOTES
        for entry, changed in listed[:MAX_NOTES]:
            known = seen.get(entry.ref)
            if known is None or (known.modified, known.bytes) != (entry.modified, entry.bytes):
                try:
                    text = self._reader.read(workspace_id, entry.ref).text
                except Exception:  # a VaultError or anything else: the cycle goes on
                    partial = True
                    continue
                seen[entry.ref] = Seen(
                    entry.modified, entry.bytes, _decision(entry.ref, text, changed)
                )
        return DecisionNotes(_known(seen), ("decisions_partial",) if partial else ())


def _known(seen: Mapping[str, Seen]) -> tuple[DecisionNote, ...]:
    notes = [known.note for known in list(seen.values()) if known.note is not None]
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
    """The `_FIELDS` among the top-level lines of the note's frontmatter, the first of each, less
    one pair of matching quotes; none without a closed block. Every other line is passed over,
    lists over several lines included, which is how Obsidian writes tags and aliases and where
    `VaultService`'s own `Note.frontmatter` stops."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    fields: dict[str, str] = {}
    for line in islice(lines, 1, _FRONTMATTER_LINES + 1):
        if line.strip() == "---":
            return fields
        name, _, value = line.partition(":")
        if name in _FIELDS:
            fields.setdefault(name, _unquoted(value.strip()))
    return {}


def _unquoted(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


def _day(value: str) -> date | None:
    if not _DAY.fullmatch(value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:  # such as month 13
        return None
