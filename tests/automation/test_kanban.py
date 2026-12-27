"""`waiting_cards` over a synthetic vault in `tmp_path`, read through the real bounded
`VaultService` (the `test_brief` fixtures), so the Kanban contract is checked against the same
metadata reader the app builds.
"""

from __future__ import annotations

import dataclasses
import hashlib
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from tests.automation.test_brief import WID, service, spy_reads, write
from viki_agent.automation import kanban
from viki_agent.automation.kanban import (
    MAX_KANBAN_NOTES,
    CodeCard,
    PlainCard,
    card_key,
    card_refusal,
    code_card,
    read_kanban,
    shown_cards,
    waiting_cards,
    work_card,
)
from viki_agent.vaults.vault import MetadataBatch, ScanResult, VaultError, VaultService

SEAT = "research"


def card(status: str = "todo", tags: str = "[owner/research]") -> str:
    return f"---\nstatus: {status}\ntags: {tags}\n---\n\n# A card\n"


def waiting(tmp_path: Path) -> tuple[str, ...] | None:
    return waiting_cards(service(tmp_path), WID, SEAT)


def spy_metadata(reader: VaultService, monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    """The refs of every `reader.metadata` call, in call order."""
    calls: list[list[str]] = []
    original = reader.metadata

    def counting(workspace_id: str, refs: list[str]) -> MetadataBatch:
        calls.append(list(refs))
        return original(workspace_id, refs)

    monkeypatch.setattr(reader, "metadata", counting)
    return calls


def test_the_budgets_are_the_values_the_plan_names() -> None:
    assert (MAX_KANBAN_NOTES, kanban._BATCH, kanban.KANBAN_FOLDER) == (128, 32, "kanban")


@pytest.mark.parametrize(
    ("ref", "is_card"),
    [
        ("kanban/x.md", True),
        ("cards/x.md", False),
        ("Kanban/x.md", False),
        ("kanban/sub/x.md", False),
    ],
)
def test_only_a_note_directly_in_kanban_is_a_card(tmp_path: Path, ref: str, is_card: bool) -> None:
    write(tmp_path / ref, card())
    reader = service(tmp_path)
    assert waiting_cards(reader, WID, SEAT) == ((ref,) if is_card else ())
    cards = read_kanban(reader, WID, reader.scan(WID)).cards
    assert [one.ref for one in cards] == ([ref] if is_card else [])


def test_a_todo_card_for_the_seat_is_waiting(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "a.md", card())
    assert waiting(tmp_path) == ("kanban/a.md",)


def test_block_list_tags_count(tmp_path: Path) -> None:
    text = "---\nstatus: todo\ntags:\n  - other\n  - owner/research\n---\n"
    write(tmp_path / "kanban" / "a.md", text)
    assert waiting(tmp_path) == ("kanban/a.md",)


def test_a_match_after_other_notes_is_found(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "a.md", card("working"))
    write(tmp_path / "kanban" / "b.md", card())
    assert waiting(tmp_path) == ("kanban/b.md",)


def test_every_waiting_card_comes_oldest_file_time_first_then_by_ref(tmp_path: Path) -> None:
    """A tie goes by the ref itself, not the scan's casefolded order (`B` before `a`)."""
    base = datetime(2026, 9, 27, 9, 0, tzinfo=UTC)
    for name, minutes in (("a", 2), ("B", 2), ("c", 1), ("d", 0), ("e", 3)):
        path = tmp_path / "kanban" / f"{name}.md"
        write(path, card("working" if name == "e" else "todo"))
        at = (base + timedelta(minutes=minutes)).timestamp()
        os.utime(path, (at, at))
    assert waiting(tmp_path) == ("kanban/d.md", "kanban/c.md", "kanban/B.md", "kanban/a.md")


def test_a_cards_key_is_the_sha256_of_its_workspace_and_ref() -> None:
    key = card_key(WID, "kanban/a.md")
    assert key == hashlib.sha256(f"{WID}\0kanban/a.md".encode()).hexdigest()
    assert len({key, card_key("ws-2", "kanban/a.md"), card_key(WID, "kanban/b.md")}) == 3


@pytest.mark.parametrize(
    ("folder", "text"),
    [
        ("kanban", card("Todo")),
        ("kanban", card(tags='["#owner/research"]')),
        ("kanban", card(tags="[Owner/research]")),
        ("Kanban", card()),
        ("kanban", card("working")),
        ("kanban", card(tags="[owner/writer]")),
        ("kanban", card(tags="[owner/research-lead]")),
        ("kanban", card(tags="[owner/researcher]")),
        ("kanban", "---\nstatus: todo\n---\n"),
        ("kanban", "# No frontmatter\n"),
        ("kanban/sub", card()),
        ("other", card()),
    ],
)
def test_a_note_that_is_not_the_seats_todo_card_is_not_waiting(
    tmp_path: Path, folder: str, text: str
) -> None:
    write(tmp_path / folder / "x.md", text)
    assert waiting(tmp_path) == ()


def test_no_kanban_folder_is_not_waiting(tmp_path: Path) -> None:
    write(tmp_path / "notes" / "a.md", "# A\n")
    assert waiting(tmp_path) == ()


def test_an_unreadable_frontmatter_leaves_it_unknown(tmp_path: Path) -> None:
    write(
        tmp_path / "kanban" / "a.md",
        "---\nstatus: todo\nstatus: todo\ntags: [owner/research]\n---\n",
    )
    assert waiting(tmp_path) is None


def test_a_match_beside_an_unreadable_note_is_waiting(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "a.md", "---\nstatus: todo\nstatus: todo\n---\n")
    write(tmp_path / "kanban" / "b.md", card())
    assert waiting(tmp_path) == ("kanban/b.md",)


def cut_the_vault_listing(reader: VaultService, monkeypatch: pytest.MonkeyPatch) -> None:
    """As a vault over the listing's limits: cut before it reached `kanban/`."""
    original = reader.scan
    monkeypatch.setattr(
        reader, "scan", lambda wid: dataclasses.replace(original(wid), entries=(), partial=True)
    )


def cut_the_folder_listing(reader: VaultService, monkeypatch: pytest.MonkeyPatch) -> None:
    original = reader.scan_folder
    monkeypatch.setattr(
        reader,
        "scan_folder",
        lambda wid, folder: dataclasses.replace(original(wid, folder), partial=True),
    )


def test_a_cut_vault_listing_still_finds_the_cards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(tmp_path / "kanban" / "a.md", card())
    reader = service(tmp_path)
    cut_the_vault_listing(reader, monkeypatch)
    assert waiting_cards(reader, WID, SEAT) == ("kanban/a.md",)
    assert card_refusal(reader, WID, "kanban/a.md", PROJECT) is None
    read = read_kanban(reader, WID, reader.scan(WID))
    assert ([one.ref for one in read.cards], read.complete) == (["kanban/a.md"], True)


def test_a_cut_kanban_listing_is_unknown(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    write(tmp_path / "kanban" / "a.md", card())
    reader = service(tmp_path)
    cut_the_vault_listing(reader, monkeypatch)
    cut_the_folder_listing(reader, monkeypatch)
    assert waiting_cards(reader, WID, SEAT) is None


def test_a_scan_error_is_unknown(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    reader = service(tmp_path)

    def failing(workspace_id: str) -> ScanResult:
        raise VaultError("root_unavailable")

    monkeypatch.setattr(reader, "scan", failing)
    assert waiting_cards(reader, WID, SEAT) is None


def test_a_metadata_error_is_unknown(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    write(tmp_path / "kanban" / "a.md", card())
    reader = service(tmp_path)

    def failing(workspace_id: str, refs: list[str]) -> MetadataBatch:
        raise VaultError("root_changed")

    monkeypatch.setattr(reader, "metadata", failing)
    assert waiting_cards(reader, WID, SEAT) is None


def test_the_matches_stand_beside_a_later_failed_batch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    at = datetime(2026, 9, 27, 9, 0, tzinfo=UTC).timestamp()
    for number in range(40):
        path = tmp_path / "kanban" / f"n{number:03}.md"
        write(path, card())
        os.utime(path, (at, at))  # one file time, so the refs order the matches
    reader = service(tmp_path)
    original = reader.metadata
    calls: list[int] = []

    def second_fails(workspace_id: str, refs: list[str]) -> MetadataBatch:
        calls.append(len(refs))
        if len(calls) == 2:
            raise VaultError("root_changed")
        return original(workspace_id, refs)

    monkeypatch.setattr(reader, "metadata", second_fails)
    assert waiting_cards(reader, WID, SEAT) == tuple(f"kanban/n{n:03}.md" for n in range(32))
    assert calls == [32, 8]


def test_more_than_the_cap_is_unknown_after_four_bounded_calls(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for number in range(MAX_KANBAN_NOTES + 2):
        write(tmp_path / "kanban" / f"n{number:03}.md", card("working"))
    reader = service(tmp_path)
    metadata_calls = spy_metadata(reader, monkeypatch)
    reads = spy_reads(reader, monkeypatch)
    assert waiting_cards(reader, WID, SEAT) is None
    assert [len(refs) for refs in metadata_calls] == [32, 32, 32, 32]
    assert reads == []


def test_a_match_within_the_cap_stands_beside_the_notes_past_it(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "n000.md", card())
    for number in range(1, MAX_KANBAN_NOTES + 2):
        write(tmp_path / "kanban" / f"n{number:03}.md", card("working"))
    write(tmp_path / "kanban" / f"n{MAX_KANBAN_NOTES + 2:03}.md", card())  # never read
    assert waiting(tmp_path) == ("kanban/n000.md",)


def test_a_small_kanban_is_one_call(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for number in range(31):
        write(tmp_path / "kanban" / f"n{number:03}.md", card("working"))
    reader = service(tmp_path)
    metadata_calls = spy_metadata(reader, monkeypatch)
    reads = spy_reads(reader, monkeypatch)
    assert waiting_cards(reader, WID, SEAT) == ()
    assert [len(refs) for refs in metadata_calls] == [31]
    assert reads == []


def test_shown_cards_lists_only_the_notes_directly_in_kanban(tmp_path: Path) -> None:
    for ref in ("kanban/One.md", "kanban/old/Two.md", "90-archive/kanban/Three.md"):
        write(tmp_path / ref, card())
    assert shown_cards(service(tmp_path), WID) == {"kanban/One.md"}


def test_read_kanban_reads_every_batch_in_scan_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for number in range(MAX_KANBAN_NOTES + 2):
        write(tmp_path / "kanban" / f"n{number:03}.md", card("working"))
    reader = service(tmp_path)
    metadata_calls = spy_metadata(reader, monkeypatch)
    reads = spy_reads(reader, monkeypatch)
    result = read_kanban(reader, WID, reader.scan(WID))
    assert [len(refs) for refs in metadata_calls] == [32, 32, 32, 32]
    assert [one.ref for one in result.cards] == [f"kanban/n{n:03}.md" for n in range(128)]
    assert result.unread == ("kanban/n128.md", "kanban/n129.md")
    assert result.complete is True
    assert reads == []


def test_read_kanban_keeps_title_status_tags_and_change_time(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "a.md", "---\ntitle: Real title\nstatus: todo\n---\n")
    write(tmp_path / "kanban" / "plain-note.md", "---\nstatus: blocked\ntags: [x, owner/a]\n---\n")
    write(tmp_path / "kanban" / "README.md", "---\nstatus: done\n---\n")
    write(tmp_path / "kanban" / "bare.md", "no front matter\n")
    reader = service(tmp_path)
    scan = reader.scan(WID)
    result = read_kanban(reader, WID, scan)
    by_ref = {one.ref: one for one in result.cards}
    assert by_ref["kanban/a.md"].title == "Real title"
    assert by_ref["kanban/plain-note.md"].title == "plain-note"
    assert by_ref["kanban/README.md"].title == "kanban / README.md"
    assert (by_ref["kanban/plain-note.md"].status, by_ref["kanban/plain-note.md"].tags) == (
        "blocked",
        ("x", "owner/a"),
    )
    assert (by_ref["kanban/bare.md"].status, by_ref["kanban/bare.md"].tags) == (None, ())
    entry = next(one for one in scan.entries if one.ref == "kanban/a.md")
    expected = datetime.fromtimestamp(entry.modified, UTC)
    assert by_ref["kanban/a.md"].changed == expected
    assert result.unread == ()
    assert result.complete is True


def test_read_kanban_lists_what_it_could_not_read(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "a.md", "---\nstatus: todo\nstatus: todo\n---\n")
    write(tmp_path / "kanban" / "b.md", card())
    reader = service(tmp_path)
    result = read_kanban(reader, WID, reader.scan(WID))
    assert [one.ref for one in result.cards] == ["kanban/b.md"]
    assert result.unread == ("kanban/a.md",)
    assert result.complete is True


def test_read_kanban_a_failed_batch_leaves_the_rest_unread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for number in range(40):
        write(tmp_path / "kanban" / f"n{number:03}.md", card("working"))
    reader = service(tmp_path)
    original = reader.metadata
    calls: list[int] = []

    def second_fails(workspace_id: str, refs: list[str]) -> MetadataBatch:
        calls.append(len(refs))
        if len(calls) == 2:
            raise VaultError("root_changed")
        return original(workspace_id, refs)

    monkeypatch.setattr(reader, "metadata", second_fails)
    result = read_kanban(reader, WID, reader.scan(WID))
    assert len(result.cards) == 32
    assert result.unread == tuple(f"kanban/n{n:03}.md" for n in range(32, 40))


def test_read_kanban_a_partial_scan_is_incomplete(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(tmp_path / "kanban" / "a.md", card())
    reader = service(tmp_path)
    scan = dataclasses.replace(reader.scan(WID), partial=True)
    cut_the_folder_listing(reader, monkeypatch)
    result = read_kanban(reader, WID, scan)
    assert result.complete is False
    assert [one.ref for one in result.cards] == ["kanban/a.md"]


def test_read_kanban_takes_its_read_time_and_keeps_a_file_time_ahead_of_it(tmp_path: Path) -> None:
    """The read time is this computer's clock as the read began; a card whose file time is
    ahead of it is still read, with that time, for the seat planner to compare."""
    write(tmp_path / "kanban" / "a.md", card())
    reader = service(tmp_path)
    scan = reader.scan(WID)
    ahead = (datetime.now(UTC) + timedelta(days=1)).timestamp()
    entries = tuple(dataclasses.replace(one, modified=ahead) for one in scan.entries)
    before = datetime.now(UTC)
    result = read_kanban(reader, WID, dataclasses.replace(scan, entries=entries))
    after = datetime.now(UTC)
    assert result.read_at is not None and before <= result.read_at <= after
    assert result.read_at.utcoffset() == timedelta(0)
    (only,) = result.cards
    assert only.changed > result.read_at and result.unread == ()


def test_read_kanban_an_unholdable_change_time_is_unread(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "a.md", card())
    reader = service(tmp_path)
    scan = reader.scan(WID)
    entries = tuple(dataclasses.replace(one, modified=1e20) for one in scan.entries)
    result = read_kanban(reader, WID, dataclasses.replace(scan, entries=entries))
    assert result.cards == ()
    assert result.unread == ("kanban/a.md",)


def test_a_first_batch_match_still_reads_every_batch_for_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for number in range(64):
        status = "todo" if number in (0, 40) else "working"
        write(tmp_path / "kanban" / f"n{number:03}.md", card(status))
    at = datetime(2026, 9, 27, 9, 0, tzinfo=UTC).timestamp()
    os.utime(tmp_path / "kanban" / "n000.md", (at + 60, at + 60))
    os.utime(tmp_path / "kanban" / "n040.md", (at, at))
    reader = service(tmp_path)
    metadata_calls = spy_metadata(reader, monkeypatch)
    reads = spy_reads(reader, monkeypatch)
    assert waiting_cards(reader, WID, SEAT) == ("kanban/n040.md", "kanban/n000.md")
    assert [len(refs) for refs in metadata_calls] == [32, 32]
    assert reads == []


PROJECT = "viki-agent"
REF = "kanban/a.md"


def refusal(tmp_path: Path, ref: str = REF, project: str = PROJECT) -> str | None:
    return card_refusal(service(tmp_path), WID, ref, project)


def test_a_card_without_project_tags_passes(tmp_path: Path) -> None:
    write(tmp_path / REF, card())
    assert refusal(tmp_path) is None


def test_a_card_without_frontmatter_passes(tmp_path: Path) -> None:
    write(tmp_path / REF, "# No frontmatter\n")
    assert refusal(tmp_path) is None


@pytest.mark.parametrize(
    "tags",
    [
        "[project/viki-agent]",
        "[owner/research, project/viki-agent]",
        "[project/other, project/viki-agent]",
        "[Project/other]",
        "[project]",
        "[project/]",
        '["#project/other"]',
    ],
)
def test_a_card_whose_project_tags_name_the_project_or_none_passes(
    tmp_path: Path, tags: str
) -> None:
    write(tmp_path / REF, card(tags=tags))
    assert refusal(tmp_path) is None


def test_block_list_project_tags_count(tmp_path: Path) -> None:
    write(tmp_path / REF, "---\nstatus: todo\ntags:\n  - project/viki-agent\n---\n")
    assert refusal(tmp_path) is None
    write(tmp_path / REF, "---\nstatus: todo\ntags:\n  - project/other\n---\n")
    assert refusal(tmp_path) == "card_other_project"


@pytest.mark.parametrize(
    "tags",
    [
        "[project/other]",
        "[project/viki-agent-x]",
        "[project/viki]",
        "[project/Viki-Agent]",
        "[owner/research, project/other, project/third]",
    ],
)
def test_project_tags_that_do_not_name_the_project_are_refused(tmp_path: Path, tags: str) -> None:
    write(tmp_path / REF, card(tags=tags))
    assert refusal(tmp_path) == "card_other_project"


def test_a_markdown_suffix_is_a_note_suffix(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "a.markdown", card())
    assert refusal(tmp_path, "kanban/a.markdown") is None


def test_a_card_that_is_not_there_is_not_found(tmp_path: Path) -> None:
    write(tmp_path / "kanban" / "b.md", card())
    assert refusal(tmp_path) == "card_not_found"


@pytest.mark.parametrize(
    "ref",
    [
        "x.md",
        "cards/x.md",
        "Kanban/x.md",
        "kanban/sub/x.md",
        "kanban/x.txt",
        "kanban/x",
        "kanban/",
        "kanban",
        "",
        "../kanban/x.md",
    ],
)
def test_a_ref_that_is_not_a_kanban_note_is_not_found_without_a_scan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ref: str
) -> None:
    for name in ("x.md", "cards/x.md", "Kanban/x.md", "kanban/sub/x.md", "kanban/x.txt"):
        write(tmp_path / name, card())
    reader = service(tmp_path)

    def no_scan(workspace_id: str) -> ScanResult:
        raise AssertionError("scanned")

    monkeypatch.setattr(reader, "scan", no_scan)
    assert card_refusal(reader, WID, ref, PROJECT) == "card_not_found"


def test_a_card_with_unreadable_frontmatter_is_not_found(tmp_path: Path) -> None:
    write(tmp_path / REF, "---\nstatus: todo\nstatus: todo\n---\n")
    assert refusal(tmp_path) == "card_not_found"


def test_a_scan_error_is_vault_unavailable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    write(tmp_path / REF, card())
    reader = service(tmp_path)

    def failing(workspace_id: str) -> ScanResult:
        raise VaultError("root_unavailable")

    monkeypatch.setattr(reader, "scan", failing)
    assert card_refusal(reader, WID, REF, PROJECT) == "vault_unavailable"


def test_a_partial_scan_without_the_card_is_vault_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(tmp_path / "kanban" / "b.md", card())
    reader = service(tmp_path)
    cut_the_vault_listing(reader, monkeypatch)
    cut_the_folder_listing(reader, monkeypatch)
    assert card_refusal(reader, WID, REF, PROJECT) == "vault_unavailable"


def test_a_partial_scan_that_lists_the_card_still_checks_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(tmp_path / REF, card(tags="[project/other]"))
    reader = service(tmp_path)
    cut_the_vault_listing(reader, monkeypatch)
    cut_the_folder_listing(reader, monkeypatch)
    assert card_refusal(reader, WID, REF, PROJECT) == "card_other_project"


def test_an_invalid_metadata_request_is_not_found(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(tmp_path / REF, card())
    reader = service(tmp_path)

    def invalid(workspace_id: str, refs: list[str]) -> MetadataBatch:
        raise VaultError("invalid_metadata_request")

    monkeypatch.setattr(reader, "metadata", invalid)
    assert card_refusal(reader, WID, REF, PROJECT) == "card_not_found"


@pytest.mark.parametrize("code", ["root_changed", "root_unavailable", "unknown_workspace"])
def test_another_metadata_error_is_vault_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, code: str
) -> None:
    write(tmp_path / REF, card())
    reader = service(tmp_path)

    def failing(workspace_id: str, refs: list[str]) -> MetadataBatch:
        raise VaultError(code)

    monkeypatch.setattr(reader, "metadata", failing)
    assert card_refusal(reader, WID, REF, PROJECT) == "vault_unavailable"


def with_item(
    reader: VaultService,
    monkeypatch: pytest.MonkeyPatch,
    state: str,
    reason: str | None,
    display: bool = False,
) -> None:
    """Make `reader.metadata` report the card's item with this `state` and `reason`, and no
    display unless `display` keeps the real one."""
    original = reader.metadata

    def changed(workspace_id: str, refs: list[str]) -> MetadataBatch:
        batch = original(workspace_id, refs)
        items = tuple(
            dataclasses.replace(
                item,
                state=state,
                reason=reason,
                display_metadata=item.display_metadata if display else None,
            )
            for item in batch.items
        )
        return dataclasses.replace(batch, items=items)

    monkeypatch.setattr(reader, "metadata", changed)


@pytest.mark.parametrize(
    ("state", "reason"),
    [
        ("unknown", "deadline"),
        ("unknown", "byte_limit"),
        ("unknown", None),
        ("changed", "changed"),
        ("unreadable", "target_busy"),
        ("unreadable", "read_failed"),
    ],
)
def test_a_card_that_cannot_be_read_right_now_is_vault_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str, reason: str | None
) -> None:
    write(tmp_path / REF, card())
    reader = service(tmp_path)
    with_item(reader, monkeypatch, state, reason)
    assert card_refusal(reader, WID, REF, PROJECT) == "vault_unavailable"


@pytest.mark.parametrize(
    ("state", "reason"),
    [
        ("unreadable", "missing_note"),
        ("unreadable", "private_path"),
        ("unreadable", "unsafe_path"),
        ("unreadable", "note_too_large"),
        ("unreadable", "invalid_encoding"),
        ("unsupported", "unsupported_metadata"),
        ("truncated", "prefix_limit"),
        ("unreadable", None),
    ],
)
def test_a_card_whose_note_is_wrong_is_not_found(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str, reason: str | None
) -> None:
    write(tmp_path / REF, card())
    reader = service(tmp_path)
    with_item(reader, monkeypatch, state, reason)
    assert card_refusal(reader, WID, REF, PROJECT) == "card_not_found"


def test_a_missing_display_is_not_found(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    write(tmp_path / REF, card())
    reader = service(tmp_path)
    with_item(reader, monkeypatch, "ready", None)
    assert card_refusal(reader, WID, REF, PROJECT) == "card_not_found"


def test_a_batch_without_the_card_is_not_found(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(tmp_path / REF, card())
    reader = service(tmp_path)
    original = reader.metadata
    monkeypatch.setattr(
        reader,
        "metadata",
        lambda wid, refs: dataclasses.replace(original(wid, refs), items=()),
    )
    assert card_refusal(reader, WID, REF, PROJECT) == "card_not_found"


@pytest.mark.parametrize("tags", ["[owner/research]", "[project/other]"])
def test_the_check_makes_one_scan_and_one_metadata_call_and_no_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tags: str
) -> None:
    for number in range(40):
        write(tmp_path / "kanban" / f"n{number:03}.md", card())
    write(tmp_path / REF, card(tags=tags))
    reader = service(tmp_path)
    scans: list[str] = []
    original = reader.scan

    def counting(workspace_id: str) -> ScanResult:
        scans.append(workspace_id)
        return original(workspace_id)

    monkeypatch.setattr(reader, "scan", counting)
    metadata_calls = spy_metadata(reader, monkeypatch)
    reads = spy_reads(reader, monkeypatch)
    card_refusal(reader, WID, REF, PROJECT)
    assert scans == [WID]
    assert metadata_calls == [[REF]]
    assert reads == []


def test_the_check_leaves_the_card_file_unchanged(tmp_path: Path) -> None:
    path = tmp_path / REF
    write(path, card(tags="[project/viki-agent]"))
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    assert refusal(tmp_path) is None
    assert (path.read_bytes(), path.stat().st_mtime_ns) == before


SLUGS = frozenset({"viki-agent", "other"})


def code(tmp_path: Path, ref: str = REF, slugs: frozenset[str] = SLUGS) -> CodeCard | str:
    return code_card(service(tmp_path), WID, ref, slugs)


def test_a_card_with_one_known_project_tag_is_a_code_card(tmp_path: Path) -> None:
    write(tmp_path / REF, card("working", "[owner/research, project/viki-agent]"))
    assert code(tmp_path) == CodeCard(ref=REF, status="working", slug="viki-agent")


@pytest.mark.parametrize("text", [card(tags="[owner/research]"), "# No frontmatter\n"])
def test_a_card_without_a_project_tag_is_not_a_code_card(tmp_path: Path, text: str) -> None:
    write(tmp_path / REF, text)
    assert code(tmp_path) == "not_code_card"


def test_a_card_without_a_status_is_not_a_code_card(tmp_path: Path) -> None:
    write(tmp_path / REF, "---\ntags: [project/viki-agent]\n---\n")
    assert code(tmp_path) == "not_code_card"


def test_a_bare_project_tag_makes_no_code_card(tmp_path: Path) -> None:
    write(tmp_path / REF, card(tags="[project/]"))
    assert code(tmp_path) == "not_code_card"


def test_a_card_of_two_projects_is_refused(tmp_path: Path) -> None:
    write(tmp_path / REF, card(tags="[project/viki-agent, project/other]"))
    assert code(tmp_path) == "several_projects"


@pytest.mark.parametrize("tag", ["project/missing", "project/Viki-Agent"])
def test_a_project_tag_naming_no_project_is_refused(tmp_path: Path, tag: str) -> None:
    write(tmp_path / REF, card(tags=f"[{tag}]"))
    assert code(tmp_path) == "unknown_project"


def test_code_card_passes_the_read_refusals_through(tmp_path: Path) -> None:
    assert code(tmp_path, "kanban/none.md") == "card_not_found"
    assert code(tmp_path, "notes/a.md") == "card_not_found"


def work(tmp_path: Path, ref: str = REF) -> CodeCard | PlainCard | str:
    return work_card(service(tmp_path), WID, ref, SLUGS)


def test_work_card_reads_a_plain_card(tmp_path: Path) -> None:
    write(tmp_path / REF, card("todo", "[owner/research]"))
    assert work(tmp_path) == PlainCard(ref=REF, status="todo")


def test_work_card_without_status_is_plain(tmp_path: Path) -> None:
    write(tmp_path / REF, "---\ntags: [project/viki-agent]\n---\n")
    assert work(tmp_path) == PlainCard(ref=REF, status=None)


def test_work_card_keeps_project_refusals(tmp_path: Path) -> None:
    write(tmp_path / REF, card(tags="[project/viki-agent, project/other]"))
    assert work(tmp_path) == "several_projects"
    write(tmp_path / REF, card(tags="[project/missing]"))
    assert work(tmp_path) == "unknown_project"
    write(tmp_path / REF, card("working", "[project/viki-agent]"))
    assert work(tmp_path) == CodeCard(ref=REF, status="working", slug="viki-agent")
    assert work(tmp_path, "kanban/none.md") == "card_not_found"


def test_a_bare_project_tag_names_no_project(tmp_path: Path) -> None:
    write(tmp_path / REF, card(tags="[project/]"))
    assert work(tmp_path) == PlainCard(ref=REF, status="todo")
