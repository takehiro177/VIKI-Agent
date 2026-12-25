"""The decision notes' reader: which notes of `decisions/` it reads, how often, and what it keeps.

The vault is a scripted double whose `read` counts calls, so the bounds show as numbers.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import cast

import pytest

from viki_agent.decision_loop.contracts import DecisionNote, DecisionNotes
from viki_agent.decision_loop.decision_notes import MAX_NOTES, DecisionNotesReader
from viki_agent.vaults.vault import NoteEntry, ScanResult, VaultError, VaultService

WORKSPACE = "5b8f2c1e-3d4a-4e6b-9c7d-0a1b2c3d4e5f"
CHANGED = datetime(2026, 10, 20, 9, 0, tzinfo=UTC)
EPOCH = CHANGED.timestamp()
TEA = "decisions/Tea comes first.md"
PARTIAL = ("decisions_partial",)


@dataclass
class Vault:
    """The scan and the reads of one vault: `notes` maps a ref to its frontmatter, `modified` a
    ref to its change time; a ref in `broken` fails to read."""

    notes: dict[str, dict[str, str]] = field(default_factory=dict)
    modified: dict[str, float] = field(default_factory=dict)
    sizes: dict[str, int] = field(default_factory=dict)
    broken: dict[str, Exception] = field(default_factory=dict)
    reads: list[str] = field(default_factory=list)

    def put(self, ref: str, modified: float = EPOCH, **changes: str) -> None:
        self.notes[ref] = {"type": "decision", "status": "proposed", **changes}
        self.modified[ref] = modified

    def scan(self, *, partial: bool = False) -> ScanResult:
        entries = tuple(
            NoteEntry(ref, ref, self.sizes.get(ref, 1), modified)
            for ref, modified in self.modified.items()
        )
        return ScanResult(entries, partial, ("entry_limit",) if partial else (), 0, 0, 0)

    def read(self, workspace_id: str, ref: str) -> object:
        assert workspace_id == WORKSPACE
        self.reads.append(ref)
        if ref in self.broken:
            raise self.broken[ref]
        return SimpleNamespace(text=sheet(self.notes[ref]))


def sheet(fields: dict[str, str]) -> str:
    lines = [f"{name}: {value}" for name, value in fields.items()]
    return "\n".join(["---", *lines, "---", "", "# A decision", ""])


@pytest.fixture
def vault() -> Vault:
    return Vault()


@pytest.fixture
def reader(vault: Vault) -> DecisionNotesReader:
    return DecisionNotesReader(cast(VaultService, vault))


def refs(found: DecisionNotes) -> list[str]:
    return [note.ref for note in found.notes]


def test_only_new_or_changed_notes_are_read(vault: Vault, reader: DecisionNotesReader) -> None:
    vault.put(TEA, status="accepted", revisit="2026-11-01")
    vault.put("decisions/b.md", EPOCH + 60)
    first = reader.read(WORKSPACE, vault.scan())
    assert first == DecisionNotes(
        (
            DecisionNote(
                "decisions/b.md", "proposed", None, datetime(2026, 10, 20, 9, 1, tzinfo=UTC)
            ),
            DecisionNote(TEA, "accepted", date(2026, 11, 1), CHANGED),
        )
    )
    assert vault.reads == ["decisions/b.md", TEA]  # the newest change first
    assert reader.read(WORKSPACE, vault.scan()) == first
    assert len(vault.reads) == 2  # nothing changed: no read

    vault.reads.clear()
    vault.put(TEA, EPOCH + 120, status="proposed")
    assert reader.read(WORKSPACE, vault.scan()).notes[0].status == "proposed"
    vault.sizes[TEA] = 9  # the same time, another size
    vault.put("decisions/c.md")
    reader.read(WORKSPACE, vault.scan())
    assert vault.reads == [TEA, TEA, "decisions/c.md"]


def test_a_memo_belongs_to_its_workspace(vault: Vault) -> None:
    asked: list[str] = []

    def read(workspace_id: str, ref: str) -> object:
        asked.append(workspace_id)
        return SimpleNamespace(text=sheet(vault.notes[ref]))

    vault.put(TEA)
    reader = DecisionNotesReader(cast(VaultService, SimpleNamespace(read=read)))
    for workspace_id in ("w1", "w2", "w1"):
        assert refs(reader.read(workspace_id, vault.scan())) == [TEA]
    assert asked == ["w1", "w2"]


def test_only_the_newest_notes_count_past_the_cap(
    vault: Vault, reader: DecisionNotesReader
) -> None:
    assert MAX_NOTES == 512
    for n in range(MAX_NOTES + 1):
        vault.put(f"decisions/n{n:03d}.md", EPOCH + n)
    found = reader.read(WORKSPACE, vault.scan())  # one call reads them all
    assert len(found.notes) == len(vault.reads) == MAX_NOTES
    assert "decisions/n000.md" not in vault.reads  # the oldest
    assert found.failures == PARTIAL


def test_other_folders_suffixes_and_types_are_left_out(
    vault: Vault, reader: DecisionNotesReader
) -> None:
    for ref in (
        "decisions/old/a.md",
        "decisions/a.txt",
        "decisions.md",
        "notes/decisions.md",
        "10-projects/decisions/a.md",
    ):
        vault.put(ref)
    vault.put("decisions/readme.md", type="note")
    vault.put("decisions/bare.md")
    del vault.notes["decisions/bare.md"]["type"]
    vault.put("decisions/kept.markdown")
    found = reader.read(WORKSPACE, vault.scan())
    assert (refs(found), found.failures) == (["decisions/kept.markdown"], ())
    assert sorted(vault.reads) == [
        "decisions/bare.md",
        "decisions/kept.markdown",
        "decisions/readme.md",
    ]
    reader.read(WORKSPACE, vault.scan())
    assert len(vault.reads) == 3  # a note of another type is remembered too


@pytest.mark.parametrize("quote", ['"', "'"])
def test_one_pair_of_matching_quotes_is_stripped(
    vault: Vault, reader: DecisionNotesReader, quote: str
) -> None:
    def quoted(value: str) -> str:
        return f"{quote}{value}{quote}"

    vault.put(TEA, type=quoted("decision"), status=quoted("accepted"), revisit=quoted("2026-11-01"))
    assert reader.read(WORKSPACE, vault.scan()).notes == (
        DecisionNote(TEA, "accepted", date(2026, 11, 1), CHANGED),
    )


@pytest.mark.parametrize(
    ("written", "status"),
    [
        ("proposed # Ana decides", "proposed"),
        ("'proposed' # Ana decides", "proposed"),
        ("proposed#1", "proposed#1"),  # no comment without a space before it
        ("\"proposed'", "\"proposed'"),
        ('"', '"'),
    ],
)
def test_a_status_ends_at_its_quote_or_at_a_comment(
    vault: Vault, reader: DecisionNotesReader, written: str, status: str
) -> None:
    vault.put(TEA, status=written)
    assert [note.status for note in reader.read(WORKSPACE, vault.scan()).notes] == [status]


@pytest.mark.parametrize(
    "revisit",
    [
        "2026-11-01",
        '"2026-11-01"',
        "2026-11-01 # a year on",
        "2026-11-01T09:00",
        "2026-11-01 09:00",
    ],
)
def test_a_revisit_is_the_day_it_names(
    vault: Vault, reader: DecisionNotesReader, revisit: str
) -> None:
    vault.put(TEA, revisit=revisit)
    (note,) = reader.read(WORKSPACE, vault.scan()).notes
    assert note.revisit == date(2026, 11, 1)


@pytest.mark.parametrize(
    "revisit", ["", '""', "soon", "2026-13-01", "20261101", "2026-W43-3", "2026-11-01x", None]
)
def test_a_revisit_that_is_not_a_plain_date_is_none(
    vault: Vault, reader: DecisionNotesReader, revisit: str | None
) -> None:
    vault.put(TEA)
    if revisit is not None:
        vault.notes[TEA]["revisit"] = revisit
    (note,) = reader.read(WORKSPACE, vault.scan()).notes
    assert note.revisit is None


def test_an_absent_or_empty_status_is_none(vault: Vault, reader: DecisionNotesReader) -> None:
    vault.put("decisions/a.md", status="")
    vault.put("decisions/b.md")
    del vault.notes["decisions/b.md"]["status"]
    found = reader.read(WORKSPACE, vault.scan())
    assert [note.status for note in found.notes] == [None, None]


@pytest.mark.parametrize("error", [VaultError("read_failed"), RuntimeError("store down")])
def test_a_failed_read_keeps_what_was_known_and_says_partial(
    vault: Vault, reader: DecisionNotesReader, error: Exception
) -> None:
    vault.put(TEA, status="accepted")
    reader.read(WORKSPACE, vault.scan())
    vault.put(TEA, EPOCH + 60, status="superseded")
    vault.put("decisions/new.md")
    vault.broken = {TEA: error, "decisions/new.md": error}
    found = reader.read(WORKSPACE, vault.scan())
    assert [(note.ref, note.status) for note in found.notes] == [(TEA, "accepted")]
    assert found.failures == PARTIAL

    vault.broken = {}
    found = reader.read(WORKSPACE, vault.scan())  # both are tried again
    assert [(note.ref, note.status) for note in found.notes] == [
        (TEA, "superseded"),
        ("decisions/new.md", "proposed"),
    ]
    assert found.failures == ()


@pytest.mark.parametrize("gone", ["missing_note", "unsafe_path"], ids=["the note", "the folder"])
def test_a_note_is_forgotten_once_it_is_known_to_be_gone(
    vault: Vault, reader: DecisionNotesReader, gone: str
) -> None:
    vault.put(TEA)
    reader.read(WORKSPACE, vault.scan())
    modified = vault.modified[TEA]

    del vault.modified[TEA]  # the scan misses a note that is still there
    missed = reader.read(WORKSPACE, vault.scan(partial=True))
    assert (refs(missed), missed.failures) == ([TEA], PARTIAL)
    vault.broken = {TEA: VaultError("access_denied")}  # nor does another failure say it is gone
    assert refs(reader.read(WORKSPACE, vault.scan(partial=True))) == [TEA]
    vault.broken = {TEA: VaultError(gone)}
    assert reader.read(WORKSPACE, vault.scan(partial=True)) == DecisionNotes((), PARTIAL)

    vault.broken, vault.modified[TEA], vault.reads[:] = {}, modified, []
    assert refs(reader.read(WORKSPACE, vault.scan())) == [TEA]
    del vault.modified[TEA]
    assert reader.read(WORKSPACE, vault.scan()) == DecisionNotes(())  # no read needed
    vault.modified[TEA] = modified
    reader.read(WORKSPACE, vault.scan())
    assert vault.reads == [TEA, TEA]  # forgotten, so read afresh


def test_without_a_scan_the_answer_is_what_was_known(
    vault: Vault, reader: DecisionNotesReader
) -> None:
    vault.put(TEA)
    assert reader.read(WORKSPACE, None) == DecisionNotes((), ("decisions_unknown",))
    whole = reader.read(WORKSPACE, vault.scan())
    assert reader.read(WORKSPACE, None) == DecisionNotes(whole.notes, ("decisions_unknown",))
    assert vault.reads == [TEA]


WAITING = "type: decision\nstatus: proposed"


@pytest.mark.parametrize(
    "text",
    [
        # Obsidian writes a list over several lines, and `Note.frontmatter` stops at one.
        "---\ntype: decision\ntags:\n  - billing\nstatus: proposed\n---\n",
        f"---\naliases:\n- Tea\n{WAITING}\n---\n",
        f'---\r\nup: "[[tea: a study]]"\r\n{WAITING}\r\n---\r\n',
        f"---\n{WAITING}\nstatus: accepted\n---\n",  # the first of each counts
        f"---\n{WAITING}\n---\nstatus: accepted\n",  # the body does not
    ],
)
def test_the_fields_read_past_every_other_line(text: str) -> None:
    assert [note.status for note in read_text(text).notes] == ["proposed"]


@pytest.mark.parametrize(
    "text",
    [
        "",
        "# Tea comes first\n",
        f"{WAITING}\n",
        f"---\n{WAITING}\n",  # never closed
        f"\n---\n{WAITING}\n---\n",
        "---\nsource:\n  type: decision\nstatus: proposed\n---\n",  # nested under another field
        "---\n" + "x: 1\n" * 256 + f"{WAITING}\n---\n",
    ],
)
def test_a_note_whose_frontmatter_names_no_decision_is_left_out(text: str) -> None:
    assert read_text(text) == DecisionNotes(())


def read_text(text: str) -> DecisionNotes:
    vault = SimpleNamespace(read=lambda workspace_id, ref: SimpleNamespace(text=text))
    scan = ScanResult((NoteEntry(TEA, TEA, 1, EPOCH),), False, (), 0, 0, 0)
    return DecisionNotesReader(cast(VaultService, vault)).read(WORKSPACE, scan)


@pytest.mark.parametrize("modified", [1e300, float("inf"), float("nan")])
def test_a_change_time_out_of_range_leaves_the_note_out(
    vault: Vault, reader: DecisionNotesReader, modified: float
) -> None:
    vault.put(TEA)
    vault.put("decisions/odd.md", modified)
    assert reader.read(WORKSPACE, vault.scan()).notes == (
        DecisionNote(TEA, "proposed", None, CHANGED),
    )
