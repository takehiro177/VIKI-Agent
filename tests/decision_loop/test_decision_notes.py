"""The decision notes' reader: which notes of `decisions/` it reads, how often, and what it keeps.

The vault is a scripted double whose `read` counts calls, so the bounds show as numbers; the last
tests read a real folder through `VaultService`.
"""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from tests.decision_loop.test_detectors import WID, workspaces
from viki_agent.decision_loop.contracts import DecisionNote, DecisionNotes
from viki_agent.decision_loop.decision_notes import MAX_NOTES, DecisionNotesReader, offered
from viki_agent.vaults.note_metadata import extract_display
from viki_agent.vaults.vault import VaultError, VaultService

WORKSPACE = "5b8f2c1e-3d4a-4e6b-9c7d-0a1b2c3d4e5f"
CHANGED = datetime(2026, 10, 20, 9, 0, tzinfo=UTC)
EPOCH = CHANGED.timestamp()
TEA = "decisions/Tea comes first.md"
PARTIAL = ("decisions_partial",)
UNKNOWN = ("decisions_unknown",)
UNSETTLED = ("proposed", "superseded", None)


@dataclass
class Vault:
    """The folder's listing and the reads of one vault: `notes` maps a ref to its frontmatter,
    `modified` a ref to its change time; a ref in `broken` fails to read, and `closed` is what the
    listing raises."""

    notes: dict[str, dict[str, str]] = field(default_factory=dict)
    modified: dict[str, float] = field(default_factory=dict)
    sizes: dict[str, int] = field(default_factory=dict)
    broken: dict[str, Exception] = field(default_factory=dict)
    closed: Exception | None = None
    reads: list[str] = field(default_factory=list)

    def put(self, ref: str, modified: float = EPOCH, **changes: str) -> None:
        self.notes[ref] = {"type": "decision", "status": "proposed", **changes}
        self.modified[ref] = modified

    def folder_stamp(self, workspace_id: str, folder: str) -> tuple[tuple[Any, ...], ...]:
        assert (workspace_id, folder) == (WORKSPACE, "decisions")
        if self.closed is not None:
            raise self.closed
        return tuple(
            row(ref.removeprefix("decisions/"), modified, self.sizes.get(ref, 1))
            for ref, modified in self.modified.items()
        )

    def read(self, workspace_id: str, ref: str) -> object:
        assert workspace_id == WORKSPACE
        self.reads.append(ref)
        if ref in self.broken:
            raise self.broken[ref]
        return note_of(sheet(self.notes[ref]))


def note_of(text: str) -> object:
    """`text` as `VaultService.read` answers it, as far as the reader looks."""
    display = extract_display(text.encode(), complete=True)
    return SimpleNamespace(text=text, frontmatter={}, display_metadata=display)


def row(name: str, modified: float, size: int = 1, **facts: int) -> tuple[Any, ...]:
    """One note as `VaultService.folder_stamp` lists it: a plain file unless `facts` say else."""
    mode, links = facts.get("mode", stat.S_IFREG), facts.get("links", 1)
    return (name, 7, mode, links, size, round(modified * 1e9), facts.get("attributes", 0))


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
    first = reader.read(WORKSPACE)
    assert first == DecisionNotes(
        (
            DecisionNote(
                "decisions/b.md", "proposed", None, datetime(2026, 10, 20, 9, 1, tzinfo=UTC), ()
            ),
            DecisionNote(TEA, "accepted", date(2026, 11, 1), CHANGED, ()),
        )
    )
    assert vault.reads == ["decisions/b.md", TEA]  # the newest change first
    assert reader.read(WORKSPACE) == first
    assert len(vault.reads) == 2  # nothing changed: no read

    vault.reads.clear()
    vault.put(TEA, EPOCH + 120, status="proposed")
    assert reader.read(WORKSPACE).notes[0].status == "proposed"
    vault.sizes[TEA] = 9  # the same time, another size
    vault.put("decisions/c.md")
    reader.read(WORKSPACE)
    assert vault.reads == [TEA, TEA, "decisions/c.md"]


def test_a_memo_belongs_to_its_workspace(vault: Vault) -> None:
    asked: list[str] = []

    def read(workspace_id: str, ref: str) -> object:
        asked.append(workspace_id)
        return note_of(sheet(vault.notes[ref]))

    vault.put(TEA)
    listed = SimpleNamespace(
        read=read, folder_stamp=lambda _workspace, folder: vault.folder_stamp(WORKSPACE, folder)
    )
    reader = DecisionNotesReader(cast(VaultService, listed))
    for workspace_id in ("w1", "w2", "w1"):
        assert refs(reader.read(workspace_id)) == [TEA]
    assert asked == ["w1", "w2"]


def test_only_the_newest_notes_count_past_the_cap(
    vault: Vault, reader: DecisionNotesReader
) -> None:
    assert MAX_NOTES == 512
    for n in range(MAX_NOTES + 1):
        vault.put(f"decisions/n{n:03d}.md", EPOCH + n)
    found = reader.read(WORKSPACE)  # one call reads them all
    assert len(found.notes) == len(vault.reads) == MAX_NOTES
    assert "decisions/n000.md" not in vault.reads  # the oldest
    assert found.failures == ()


def test_notes_of_other_types_and_linked_files_are_left_out(
    vault: Vault, reader: DecisionNotesReader, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault.put("decisions/readme.md", type="note")
    vault.put("decisions/bare.md")
    del vault.notes["decisions/bare.md"]["type"]
    vault.put("decisions/kept.markdown")
    plain = vault.folder_stamp(WORKSPACE, "decisions")
    linked = (
        row("a.md", EPOCH, mode=stat.S_IFLNK),
        row("b.md", EPOCH, mode=stat.S_IFDIR),
        row("c.md", EPOCH, links=2),
        row("d.md", EPOCH, attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT),
    )
    monkeypatch.setattr(vault, "folder_stamp", lambda *_: (*linked, *plain))
    found = reader.read(WORKSPACE)
    assert (refs(found), found.failures) == (["decisions/kept.markdown"], ())
    assert sorted(vault.reads) == [
        "decisions/bare.md",
        "decisions/kept.markdown",
        "decisions/readme.md",
    ]
    reader.read(WORKSPACE)
    assert len(vault.reads) == 3  # a note of another type is remembered too


@pytest.mark.parametrize("quote", ['"', "'"])
def test_one_pair_of_matching_quotes_is_stripped(
    vault: Vault, reader: DecisionNotesReader, quote: str
) -> None:
    def quoted(value: str) -> str:
        return f"{quote}{value}{quote}"

    vault.put(TEA, type=quoted("decision"), status=quoted("accepted"), revisit=quoted("2026-11-01"))
    tags = () if quote == '"' else None  # the display parser reads no single-quoted `type`
    assert reader.read(WORKSPACE).notes == (
        DecisionNote(TEA, "accepted", date(2026, 11, 1), CHANGED, tags),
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
    assert [note.status for note in reader.read(WORKSPACE).notes] == [status]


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
    (note,) = reader.read(WORKSPACE).notes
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
    (note,) = reader.read(WORKSPACE).notes
    assert note.revisit is None


def test_an_absent_or_empty_status_is_none(vault: Vault, reader: DecisionNotesReader) -> None:
    vault.put("decisions/a.md", status="")
    vault.put("decisions/b.md")
    del vault.notes["decisions/b.md"]["status"]
    found = reader.read(WORKSPACE)
    assert [note.status for note in found.notes] == [None, None]


@pytest.mark.parametrize("error", [VaultError("read_failed"), RuntimeError("store down")])
def test_a_failed_read_keeps_what_was_known_and_says_partial(
    vault: Vault, reader: DecisionNotesReader, error: Exception
) -> None:
    vault.put(TEA, status="accepted")
    reader.read(WORKSPACE)
    vault.put(TEA, EPOCH + 60, status="superseded")
    vault.put("decisions/new.md")
    vault.broken = {TEA: error, "decisions/new.md": error}
    found = reader.read(WORKSPACE)
    assert [(note.ref, note.status, note.tags) for note in found.notes] == [(TEA, "accepted", None)]
    assert found.failures == PARTIAL

    vault.broken = {}
    found = reader.read(WORKSPACE)  # both are tried again
    assert [(note.ref, note.status) for note in found.notes] == [
        (TEA, "superseded"),
        ("decisions/new.md", "proposed"),
    ]
    assert found.failures == ()


@pytest.mark.parametrize("code", ["note_too_large", "invalid_encoding", "invalid_ref"])
def test_a_note_no_read_can_open_counts_as_none_until_it_changes(
    vault: Vault, reader: DecisionNotesReader, code: str
) -> None:
    vault.put(TEA)
    vault.broken = {TEA: VaultError(code)}
    for _ in range(2):
        assert reader.read(WORKSPACE) == DecisionNotes(())
    assert vault.reads == [TEA]
    vault.broken = {}
    vault.put(TEA, EPOCH + 60)
    assert refs(reader.read(WORKSPACE)) == [TEA]


def test_a_note_that_left_the_folder_is_forgotten(
    vault: Vault, reader: DecisionNotesReader
) -> None:
    vault.put(TEA)
    reader.read(WORKSPACE)
    modified = vault.modified.pop(TEA)
    assert reader.read(WORKSPACE) == DecisionNotes(())
    vault.modified[TEA] = modified
    reader.read(WORKSPACE)
    assert vault.reads == [TEA, TEA]  # read afresh


@pytest.mark.parametrize(
    "error", [VaultError("target_busy"), VaultError("root_unavailable"), RuntimeError("no store")]
)
def test_a_folder_that_cannot_be_listed_leaves_what_was_known(
    vault: Vault, reader: DecisionNotesReader, error: Exception
) -> None:
    vault.closed = error
    assert reader.read(WORKSPACE) == DecisionNotes((), UNKNOWN)
    vault.closed = None
    vault.put(TEA)
    whole = reader.read(WORKSPACE)
    vault.closed = error
    unsure = tuple(replace(note, tags=None) for note in whole.notes)
    assert reader.read(WORKSPACE) == DecisionNotes(unsure, UNKNOWN)
    vault.closed = None
    assert (reader.read(WORKSPACE), vault.reads) == (whole, [TEA])


def test_a_folder_that_is_gone_holds_no_decision(vault: Vault, reader: DecisionNotesReader) -> None:
    vault.put(TEA)
    reader.read(WORKSPACE)
    vault.closed = VaultError("unsafe_path")
    assert reader.read(WORKSPACE) == DecisionNotes(())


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
    vault = SimpleNamespace(
        folder_stamp=lambda *_: (row(TEA.removeprefix("decisions/"), EPOCH),),
        read=lambda workspace_id, ref: note_of(text),
    )
    return DecisionNotesReader(cast(VaultService, vault)).read(WORKSPACE)


def test_a_change_time_out_of_range_leaves_the_note_out(
    vault: Vault, reader: DecisionNotesReader
) -> None:
    vault.put(TEA)
    vault.put("decisions/odd.md", 1e290)
    assert reader.read(WORKSPACE).notes == (DecisionNote(TEA, "proposed", None, CHANGED, ()),)


def test_the_folder_is_read_whole_however_large_the_vault(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The folder on disk, in a vault whose own scan has no time left: every plain note in it
    counts, and nothing else does."""
    folder = tmp_path / "vault" / "decisions"
    (folder / "old").mkdir(parents=True)
    kept = (folder / "Tea comes first.md", folder / "\u304a\u8336\u304c\u5148.markdown")
    for path in (*kept, folder / "old" / "a.md", folder / "a.txt", tmp_path / "vault" / "b.md"):
        path.write_text(sheet({"type": "decision", "status": "proposed"}), encoding="utf-8")
    os.link(kept[0], folder / "second name.md")  # now two names for one file: neither counts
    service = VaultService(workspaces(tmp_path / "vault"))
    reader = DecisionNotesReader(service)
    monkeypatch.setattr("viki_agent.vaults.vault.time.monotonic", lambda: float("inf"))
    assert service.scan(WID).entries == ()
    assert refs(reader.read(WID)) == [f"decisions/{kept[1].name}"]
    (folder / "second name.md").unlink()
    found = reader.read(WID)
    assert (sorted(refs(found)), found.failures) == (
        sorted(f"decisions/{path.name}" for path in kept),
        (),
    )


def test_a_vault_without_the_folder_has_no_decisions(tmp_path: Path) -> None:
    (tmp_path / "vault").mkdir()
    reader = DecisionNotesReader(VaultService(workspaces(tmp_path / "vault")))
    assert reader.read(WID) == DecisionNotes(())


# ---- what the Decision model's request needs of a note -----------------------------------------


def test_a_note_tells_its_title_tags_and_day(vault: Vault, reader: DecisionNotesReader) -> None:
    vault.put(TEA, tags="[Drinks, team/kitchen]", decided_on="2026-10-02 # the offsite")
    vault.put("decisions/odd.md", tags="{a: b}", decided_on="soon")
    vault.notes[TEA]["alias"] = "x #Private/tea"  # a tag written inline anywhere counts
    odd, tea = sorted(reader.read(WORKSPACE).notes, key=lambda note: note.ref, reverse=True)
    assert (tea.title, tea.decided) == ("Tea comes first", date(2026, 10, 2))
    assert tea.tags == ("drinks", "team/kitchen", "private/tea")
    assert (odd.tags, odd.decided) == (None, None)  # tags that cannot be read are unknown


@pytest.mark.parametrize(
    ("fields", "projects"),
    [
        ({"up": '"[[Garden]]"'}, ("garden",)),
        ({"up": "[[garden|The garden]]"}, ("garden",)),
        ({"up": '"[[10-projects/garden/garden#Goal]]"'}, ("garden",)),
        ({"up": '"[[Rules MOC]]"', "tags": "[project/Trip, project/x]"}, ("rules moc", "trip")),
        ({"up": "garden", "tags": "[projects, project/]"}, ()),
        ({}, ()),
    ],
)
def test_a_note_belongs_to_the_projects_it_links_up_to_and_is_tagged_with(
    vault: Vault, reader: DecisionNotesReader, fields: dict[str, str], projects: tuple[str, ...]
) -> None:
    vault.put(TEA)
    vault.notes[TEA] |= fields
    (note,) = reader.read(WORKSPACE).notes
    assert note.projects == projects


def test_the_accepted_decisions_of_the_items_project_come_first_then_the_newest() -> None:
    def note(name: str, project: str | None, day: int, *, changed: bool = False) -> DecisionNote:
        return DecisionNote(
            f"decisions/{name}.md",
            "accepted",
            None,
            datetime(2026, 11, day if changed else 30, tzinfo=UTC),
            projects=("rules moc", project) if project else (),
            decided=None if changed else date(2026, 11, day),
        )

    notes = [
        note("other", "trip", 20),
        note("own old", "garden", 1),
        note("tie b", None, 9),
        note("tie a", None, 9, changed=True),  # no day of its own: the day it changed
        note("own new", "garden", 5),
        *(replace(note(f"not {status}", "garden", 25), status=status) for status in UNSETTLED),
    ]

    def names(project: str | None) -> list[str]:
        return [found.title for found in offered(notes, project)]

    assert names("Garden") == ["own new", "own old", "other", "tie a", "tie b"]
    assert names(None) == ["other", "tie a", "tie b", "own new", "own old"]
    assert names("nowhere") == names(None)
