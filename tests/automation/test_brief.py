"""VaultFacts for the JEV brief: a synthetic vault in `tmp_path`, read through a real
`VaultService` over a fake workspace (a `SimpleNamespace` standing in for
`WorkspaceService`), so these tests exercise the same bounded reader the app builds, never a
stand-in for it.
"""

from __future__ import annotations

import dataclasses
import hashlib
import os
import random
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest

from viki_agent.automation.brief import (
    INBOX_EXCERPT_CHARS,
    MAX_GOAL_READS,
    MAX_GOALS,
    MAX_INBOX_ITEMS,
    MAX_INBOX_NOTE_BYTES,
    MAX_INBOX_READS,
    MAX_MORE_TASKS,
    MAX_TASK_FILES,
    MAX_TASK_ITEMS,
    SOON_DAYS,
    TEXT_MAX,
    InboxFacts,
    TaskFacts,
    TaskItem,
    TickedFile,
    VaultFacts,
    captured_at,
    parse_tasks,
    parse_ticked,
    read_goals,
    read_vault_facts,
)
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop.contracts import DecisionSettings
from viki_agent.decision_loop.detectors import Observation, detect
from viki_agent.decision_loop.engine import owner_of
from viki_agent.decision_loop.state import BuiltState, History, Now, Owner, build_state
from viki_agent.domain import CanonicalRoot
from viki_agent.vaults.vault import Note, ScanResult, VaultError, VaultService
from viki_agent.workspaces import WorkspaceService, root_key

WID = "ws-1"
TODAY = date(2026, 10, 9)


def write(path: Path, text: str) -> None:
    """A UTF-8 text file with forced `\\n` line endings, so no platform's newline translation
    can shift a byte count or a line number a test depends on."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def service(root: Path) -> VaultService:
    info = os.stat(root)
    canonical = CanonicalRoot(
        key=root_key(root.resolve()),
        display=str(root.resolve()),
        physical_id=f"{info.st_dev}:{info.st_ino}",
        aliased=False,
    )
    workspace = SimpleNamespace(root=canonical)
    owner = SimpleNamespace(
        get=lambda _id: workspace,
        current_root=lambda _workspace: workspace.root,
    )
    return VaultService(cast(WorkspaceService, owner))


def spy_reads(reader: VaultService, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every ref `reader.read` is actually called with, in call order."""
    calls: list[str] = []
    original = reader.read

    def counting(workspace_id: str, ref: str) -> Note:
        calls.append(ref)
        return original(workspace_id, ref)

    monkeypatch.setattr(reader, "read", counting)
    return calls


def test_the_budgets_are_the_values_the_plan_names() -> None:
    assert (
        MAX_INBOX_READS,
        MAX_INBOX_NOTE_BYTES,
        MAX_TASK_FILES,
        MAX_TASK_ITEMS,
        SOON_DAYS,
        TEXT_MAX,
    ) == (20, 65536, 64, 5, 7, 160)


def test_the_new_budgets_are_the_values_the_plan_names() -> None:
    assert (MAX_INBOX_ITEMS, INBOX_EXCERPT_CHARS, MAX_GOAL_READS, MAX_GOALS) == (3, 2000, 48, 24)


def test_captured_at_unquotes_and_strips_and_reads_a_plain_date_as_local_time() -> None:
    aware = datetime(2026, 10, 9, tzinfo=UTC)
    assert captured_at("2026-10-09T00:00:00+00:00") == aware
    assert captured_at('  "2026-10-09T00:00:00+00:00"  ') == aware
    assert captured_at("'2026-10-09T00:00:00+00:00'") == aware
    assert captured_at("2026-10-09T09:00:00+09:00") == aware  # a non-UTC offset is still trusted
    local = datetime(2026, 10, 9).astimezone()
    for plain in ("2026-10-09", "2026-10-09T00:00", "2026-10-09T00:00:00"):
        found = captured_at(plain)
        assert found == local
        assert found is not None and found.tzinfo is not None
    assert captured_at("0001-01-01") is None
    assert captured_at("not a date") is None
    assert captured_at("") is None
    assert captured_at(None) is None


def test_captured_at_returns_none_when_the_utc_conversion_would_overflow() -> None:
    # Local year-1 midnight, +01:00: the UTC instant is in year 0 — out of datetime's range.
    assert captured_at("0001-01-01T00:00:00+01:00") is None
    # Local year-9999 end of day, -01:00: the UTC instant is in year 10000 — also out of range.
    assert captured_at("9999-12-31T23:59:59-01:00") is None


def test_a_scan_failure_gives_empty_all_partial_facts_and_never_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    reader = service(tmp_path)

    def _raise(workspace_id: str) -> ScanResult:
        raise VaultError("root_unavailable")

    monkeypatch.setattr(reader, "scan", _raise)
    facts = read_vault_facts(reader, WID, TODAY)
    assert facts == VaultFacts(
        inbox=InboxFacts(count=0, oldest=None, checked=0, undated=0, partial=True),
        tasks=TaskFacts(
            overdue=0,
            today=0,
            soon=0,
            items=(),
            files=0,
            files_key=hashlib.sha256(b"").hexdigest(),
            partial=True,
        ),
    )


def test_a_partial_scan_marks_both_inbox_and_tasks_partial(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    write(vault / "00-inbox" / "a.md", "---\ncaptured: 2026-10-09T00:00:00+00:00\n---\nbody\n")
    reader = service(vault)
    original_scan = reader.scan

    def forced_partial(workspace_id: str) -> ScanResult:
        return dataclasses.replace(original_scan(workspace_id), partial=True)

    monkeypatch.setattr(reader, "scan", forced_partial)
    facts = read_vault_facts(reader, WID, TODAY)
    assert facts.inbox.partial is True
    assert facts.tasks.partial is True


def test_an_empty_vault_gives_zeroed_unpartial_facts(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert facts == VaultFacts(
        inbox=InboxFacts(count=0, oldest=None, checked=0, undated=0, partial=False),
        tasks=TaskFacts(
            overdue=0,
            today=0,
            soon=0,
            items=(),
            files=0,
            files_key=hashlib.sha256(b"").hexdigest(),
            partial=False,
        ),
    )


def test_inbox_notes_at_any_depth_resolve_and_oldest_is_the_minimum(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "00-inbox" / "a.md", "---\ncaptured: 2026-10-05T09:00:00+09:00\n---\nbody\n")
    write(vault / "00-inbox" / "b.md", "---\ncaptured: 2026-10-01T00:00:00Z\n---\nbody\n")
    write(vault / "00-inbox" / "c.md", '---\ncaptured: "2026-10-03T00:00:00+00:00"\n---\nbody\n')
    write(
        vault / "00-inbox" / "sub" / "deep" / "d.md",
        "---\ncaptured: 2026-10-04T00:00:00+00:00\n---\nbody\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert (facts.count, facts.checked, facts.undated, facts.partial) == (4, 4, 0, False)
    # a's 09:00+09:00 is 00:00Z the same day as d: b (2026-10-01Z) is still the earliest.
    assert facts.oldest == "2026-10-01T00:00:00.000Z"


def test_a_plain_date_can_be_the_oldest_and_a_missing_one_is_undated(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "00-inbox" / "naive.md", "---\ncaptured: 2026-10-02\n---\nbody\n")
    late = "---\ncaptured: 2026-10-05T00:00:00Z\n---\nbody\n"
    write(vault / "00-inbox" / "late.md", late)
    write(vault / "00-inbox" / "missing.md", "no frontmatter at all\n")
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert (facts.count, facts.checked, facts.undated, facts.oldest, facts.partial) == (
        3,
        3,
        1,
        stamp(datetime(2026, 10, 2).astimezone()),
        False,
    )


def test_an_oversized_inbox_note_is_skipped_without_a_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    write(vault / "00-inbox" / "normal.md", "---\ncaptured: 2026-10-01T00:00:00Z\n---\nbody\n")
    big_body = "a" * (MAX_INBOX_NOTE_BYTES + 100)
    write(vault / "00-inbox" / "huge.md", big_body)
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).inbox
    assert calls == ["00-inbox/normal.md"]
    assert (facts.count, facts.checked, facts.undated, facts.partial) == (2, 2, 1, False)
    assert facts.oldest == "2026-10-01T00:00:00.000Z"


def test_a_failed_inbox_read_sets_partial_but_is_not_counted_as_undated(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "00-inbox" / "normal.md", "---\ncaptured: 2026-10-01T00:00:00Z\n---\nbody\n")
    (vault / "00-inbox" / "broken.md").write_bytes(b"\xff\xfe not utf-8 at all")
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert (facts.count, facts.checked, facts.undated, facts.partial) == (2, 2, 0, True)
    assert facts.oldest == "2026-10-01T00:00:00.000Z"


def test_an_overflowing_captured_value_is_undated_and_read_vault_facts_does_not_raise(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "00-inbox" / "extreme.md",
        "---\ncaptured: 0001-01-01T00:00:00+01:00\n---\nbody\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert (facts.count, facts.checked, facts.undated, facts.oldest, facts.partial) == (
        1,
        1,
        1,
        None,
        False,
    )


def test_only_the_first_20_inbox_notes_are_read_and_more_marks_partial(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    for i in range(MAX_INBOX_READS + 1):
        write(
            vault / "00-inbox" / f"note-{i:02d}.md",
            f"---\ncaptured: 2026-10-{i + 1:02d}T00:00:00+00:00\n---\nbody\n",
        )
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).inbox
    assert facts.count == MAX_INBOX_READS + 1
    assert facts.checked == MAX_INBOX_READS
    assert facts.partial is True
    assert len(calls) == MAX_INBOX_READS
    # note-20 (the 21st, alphabetically last) falls outside the first 20 and is never read.
    assert "00-inbox/note-20.md" not in calls


def test_inbox_items_are_the_oldest_three_dated_captures_with_title_excerpt_and_tags(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "00-inbox" / "a.md",
        '---\ncaptured: 2026-10-05T00:00:00+00:00\ntags: ["Work", "#idea"]\n---\n'
        "# A Title\nBody of a.\n",
    )
    write(
        vault / "00-inbox" / "b.md",
        "---\ncaptured: 2026-10-01T00:00:00+00:00\n---\n# B Title\nBody of b.\n",
    )
    write(
        vault / "00-inbox" / "c.md",
        "---\ncaptured: 2026-10-03T00:00:00+00:00\n---\n# C Title\nBody of c.\n",
    )
    write(
        vault / "00-inbox" / "d.md",
        "---\ncaptured: 2026-10-09T00:00:00+00:00\n---\n# D Title (too new)\nBody of d.\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert [item.ref for item in facts.items] == [
        "00-inbox/b.md",
        "00-inbox/c.md",
        "00-inbox/a.md",
    ]
    b = facts.items[0]
    assert b.title == "B Title"
    assert b.captured == "2026-10-01T00:00:00.000Z"
    assert b.excerpt == "# B Title\nBody of b.\n"
    assert b.tags == ()  # no tags key at all: no tags, not unknown
    a = facts.items[2]
    assert a.title == "A Title"
    assert a.tags == ("work", "idea")


def test_inbox_item_tags_are_unknown_only_when_the_frontmatter_cannot_be_read(
    tmp_path: Path,
) -> None:
    # A capture is schema-exempt: no `tags` key reads as no tags, like `tags: []`. Only a
    # frontmatter the display parser refuses (`work, home` can mean one tag or two) leaves them
    # unknown.
    vault = tmp_path / "vault"
    write(vault / "00-inbox" / "none.md", "---\ncaptured: 2026-10-01T00:00:00+00:00\n---\nbody\n")
    write(
        vault / "00-inbox" / "empty.md",
        "---\ncaptured: 2026-10-02T00:00:00+00:00\ntags: []\n---\nbody\n",
    )
    write(
        vault / "00-inbox" / "odd.md",
        "---\ncaptured: 2026-10-03T00:00:00+00:00\ntags: work, home\n---\nbody\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert {item.ref: item.tags for item in facts.items} == {
        "00-inbox/none.md": (),
        "00-inbox/empty.md": (),
        "00-inbox/odd.md": None,
    }


def test_tags_come_from_the_display_parser_past_a_block_list(tmp_path: Path) -> None:
    # The plain key reader stops at the first `  - ` line, before `tags`; the display parser
    # reads the whole block, so these tags are known, never taken for "no tags key".
    vault = tmp_path / "vault"
    write(
        vault / "00-inbox" / "a.md",
        "---\ncaptured: 2026-10-01T00:00:00+00:00\naliases:\n  - other\ntags: [Private]\n---\n"
        "body\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert [item.tags for item in facts.items] == [("private",)]


def test_tags_are_unknown_where_only_the_plain_key_reader_finds_a_frontmatter(
    tmp_path: Path,
) -> None:
    # "--- " (a trailing space) opens no frontmatter for the display parser, so it reads no
    # tags, while the plain key reader still finds `tags: [private]`: the two disagree.
    vault = tmp_path / "vault"
    write(
        vault / "00-inbox" / "a.md",
        "--- \ncaptured: 2026-10-01T00:00:00+00:00\ntags: [private]\n---\nbody\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert [item.tags for item in facts.items] == [None]


def test_inbox_item_excerpt_is_the_body_cut_to_2000_chars_with_no_ellipsis(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    long_body = "x" * 2500
    write(
        vault / "00-inbox" / "long.md",
        f"---\ncaptured: 2026-10-01T00:00:00+00:00\n---\n{long_body}",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert len(facts.items[0].excerpt) == INBOX_EXCERPT_CHARS
    assert facts.items[0].excerpt == "x" * INBOX_EXCERPT_CHARS


def test_inbox_items_exclude_undated_oversized_and_unreadable_notes(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "00-inbox" / "dated.md", "---\ncaptured: 2026-10-01T00:00:00+00:00\n---\nbody\n")
    write(vault / "00-inbox" / "undated.md", "no frontmatter\n")
    write(vault / "00-inbox" / "huge.md", "a" * (MAX_INBOX_NOTE_BYTES + 100))
    (vault / "00-inbox" / "broken.md").write_bytes(b"\xff\xfe not utf-8")
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert [item.ref for item in facts.items] == ["00-inbox/dated.md"]


def test_inbox_items_only_come_from_the_first_20_notes_read(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    for i in range(MAX_INBOX_READS):
        write(
            vault / "00-inbox" / f"note-{i:02d}.md",
            f"---\ncaptured: 2026-10-{i + 1:02d}T00:00:00+00:00\n---\nbody\n",
        )
    # Alphabetically last (so outside the first MAX_INBOX_READS), but the earliest capture.
    write(
        vault / "00-inbox" / "zz-oldest.md",
        "---\ncaptured: 2020-01-01T00:00:00+00:00\n---\nbody\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).inbox
    assert facts.partial is True
    assert all(item.ref != "00-inbox/zz-oldest.md" for item in facts.items)


def test_inbox_items_add_no_new_reads_beyond_the_existing_bound(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    for i in range(5):
        write(
            vault / "00-inbox" / f"note-{i}.md",
            f"---\ncaptured: 2026-10-{i + 1:02d}T00:00:00+00:00\n---\nbody {i}\n",
        )
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).inbox
    assert len(facts.items) == MAX_INBOX_ITEMS
    assert len(calls) == 5  # one read per inbox note; items reuse them, no extra reads


def test_open_dated_lines_outside_fences_count() -> None:
    text = (
        "- [ ] outside the fence 📅 2026-10-09\n\n```\n- [ ] inside the fence 📅 2026-10-09\n```\n"
    )
    assert parse_tasks(text, TODAY) == [(1, "outside the fence", TODAY)]


def test_parse_tasks_ignores_checked_boxes_and_lines_without_a_date_token() -> None:
    text = (
        "- [x] already done 📅 2026-10-09\n"
        "- [ ] no date here at all\n"
        "+ [ ] plus marker 📅 2026-10-10\n"
        "* [ ] star marker 📅 2026-10-11\n"
    )
    assert parse_tasks(text, TODAY) == [
        (3, "plus marker", date(2026, 10, 10)),
        (4, "star marker", date(2026, 10, 11)),
    ]


def test_parse_tasks_skips_a_line_with_an_invalid_calendar_date() -> None:
    text = "- [ ] bad date 📅 2026-13-40\n- [ ] good date 📅 2026-10-09\n"
    assert parse_tasks(text, TODAY) == [(2, "good date", TODAY)]


def test_parse_tasks_keeps_only_due_within_the_soon_window() -> None:
    horizon = TODAY + timedelta(days=SOON_DAYS)
    text = (
        f"- [ ] long overdue 📅 {TODAY - timedelta(days=300)}\n"
        f"- [ ] right at the edge 📅 {horizon}\n"
        f"- [ ] one day too far 📅 {horizon + timedelta(days=1)}\n"
    )
    assert parse_tasks(text, TODAY) == [
        (1, "long overdue", TODAY - timedelta(days=300)),
        (2, "right at the edge", horizon),
    ]


def test_display_text_strips_formatting_and_the_date_token() -> None:
    text = "- [ ] Review `config.py` and **[[Project Plan]]** before launch 📅 2026-10-09 please\n"
    assert parse_tasks(text, TODAY) == [
        (1, "Review config.py and Project Plan before launch please", TODAY)
    ]


def test_display_text_is_cut_to_text_max_with_an_ellipsis() -> None:
    long_text = "word " * 50  # far longer than TEXT_MAX once collapsed
    text = f"- [ ] {long_text}📅 2026-10-09\n"
    _, display, _ = parse_tasks(text, TODAY)[0]
    assert len(display) == TEXT_MAX
    assert display == " ".join(long_text.split())[: TEXT_MAX - 1] + "…"


def test_a_template_placeholder_line_gives_no_item() -> None:
    # The vault's task template copies forward as "- [ ] <next action> 📅 2026-01-01"; a project
    # that never filled it in must not show a fake overdue task.
    text = "- [ ] <next action> 📅 2026-01-01\n"
    assert parse_tasks(text, TODAY) == []


def test_a_placeholder_like_token_with_surrounding_text_is_kept() -> None:
    text = "- [ ] Call <Ann> back 📅 2026-10-09\n"
    assert parse_tasks(text, TODAY) == [(1, "Call <Ann> back", TODAY)]


def test_a_task_inside_a_multiline_html_comment_is_ignored() -> None:
    text = "<!--\n- [ ] commented out 📅 2026-10-09\n-->\n- [ ] real task 📅 2026-10-09\n"
    assert parse_tasks(text, TODAY) == [(4, "real task", TODAY)]


def test_a_tilde_fence_task_is_ignored() -> None:
    text = "~~~\n- [ ] inside tilde fence 📅 2026-10-09\n~~~\n"
    assert parse_tasks(text, TODAY) == []


def test_a_comment_opener_inside_a_fence_does_not_swallow_the_fences_close() -> None:
    # CommonMark reads a fence's contents as code: an unclosed "<!--" quoted inside one is not a
    # real comment opener, so it must not swallow the fence's closing line (and hide every task
    # after it, as it would if the comment rule fired inside the fence too).
    text = "- [ ] before 📅 2026-10-01\n```html\n<!--\n```\n- [ ] after the fence 📅 2026-10-01\n"
    assert parse_tasks(text, TODAY) == [
        (1, "before", date(2026, 10, 1)),
        (5, "after the fence", date(2026, 10, 1)),
    ]


def test_parse_ticked_counts_lower_and_upper_x_outside_fences() -> None:
    text = "- [x] done one\n- [X] done two\n- [ ] still open\n```\n- [x] fenced, not counted\n```\n"
    assert parse_ticked(text) == ["- [x] done one", "- [X] done two"]


def test_parse_ticked_matches_plus_and_star_markers() -> None:
    text = "+ [x] plus marker\n* [X] star marker\n- [ ] not ticked\n"
    assert parse_ticked(text) == ["+ [x] plus marker", "* [X] star marker"]


def test_parse_ticked_strips_trailing_cr() -> None:
    assert parse_ticked("- [x] done\r\n- [ ] open\r\n") == ["- [x] done"]


def test_parse_ticked_ignores_a_commented_out_line() -> None:
    text = "<!--\n- [x] commented out\n-->\n- [x] real\n"
    assert parse_ticked(text) == ["- [x] real"]


def test_parse_ticked_ignores_a_tilde_fence() -> None:
    text = "~~~\n- [x] inside tilde fence\n~~~\n- [x] outside\n"
    assert parse_ticked(text) == ["- [x] outside"]


def test_parse_ticked_requires_a_space_after_the_closing_bracket() -> None:
    # Same convention as `_TASK_LINE`: a checkbox with no separating space is not a task line.
    assert parse_ticked("- [x]no space\n") == []


def test_only_direct_project_tasks_files_are_matched(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] counted 📅 2026-10-09\n")
    write(vault / "10-projects" / "alpha" / "notes.md", "- [ ] wrong file 📅 2026-10-09\n")
    write(vault / "10-projects" / "alpha" / "sub" / "tasks.md", "- [ ] too deep 📅 2026-10-09\n")
    write(vault / "10-projects" / "tasks.md", "- [ ] missing the project segment 📅 2026-10-09\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.files == 1
    assert [item.text for item in facts.items] == ["counted"]


def test_items_are_ordered_overdue_then_today_then_soon_tie_broken_by_ref_then_line(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "- [ ] alpha overdue two 📅 2026-10-01\n"
        "- [ ] alpha overdue one 📅 2026-09-30\n"
        "- [ ] alpha today 📅 2026-10-09\n"
        "- [ ] alpha soon two 📅 2026-10-12\n",
    )
    write(
        vault / "10-projects" / "beta" / "tasks.md",
        "- [ ] beta overdue same day 📅 2026-10-01\n"
        "- [ ] beta today 📅 2026-10-09\n"
        "- [ ] beta soon one 📅 2026-10-10\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert (facts.overdue, facts.today, facts.soon) == (3, 2, 2)  # totals, not just the listed
    assert len(facts.items) == MAX_TASK_ITEMS
    assert facts.items == (
        TaskItem("10-projects/alpha/tasks.md", 2, "alpha overdue one", date(2026, 9, 30), ()),
        TaskItem("10-projects/alpha/tasks.md", 1, "alpha overdue two", date(2026, 10, 1), ()),
        TaskItem("10-projects/beta/tasks.md", 1, "beta overdue same day", date(2026, 10, 1), ()),
        TaskItem("10-projects/alpha/tasks.md", 3, "alpha today", date(2026, 10, 9), ()),
        TaskItem("10-projects/beta/tasks.md", 2, "beta today", date(2026, 10, 9), ()),
    )


def test_files_key_is_the_sha256_of_ref_and_sha256_pairs_in_ref_order(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] a 📅 2026-10-09\n")
    write(vault / "10-projects" / "beta" / "tasks.md", "- [ ] b 📅 2026-10-09\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    refs = ["10-projects/alpha/tasks.md", "10-projects/beta/tasks.md"]
    pairs = [(ref, hashlib.sha256((vault / ref).read_bytes()).hexdigest()) for ref in refs]
    expected = hashlib.sha256(
        "\n".join(f"{ref}\t{sha}" for ref, sha in pairs).encode("utf-8")
    ).hexdigest()
    assert facts.files == 2
    assert facts.files_key == expected


def test_a_task_read_error_sets_partial_and_excludes_that_file_from_items_and_the_key(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] fine 📅 2026-10-09\n")
    (vault / "10-projects" / "broken").mkdir(parents=True)
    (vault / "10-projects" / "broken" / "tasks.md").write_bytes(b"\xff\xfe not utf-8")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.partial is True
    assert facts.files == 2
    assert [item.text for item in facts.items] == ["fine"]
    good = vault / "10-projects/alpha/tasks.md"
    expected = hashlib.sha256(
        f"10-projects/alpha/tasks.md\t{hashlib.sha256(good.read_bytes()).hexdigest()}".encode()
    ).hexdigest()
    assert facts.files_key == expected


def test_only_the_most_recently_changed_task_files_are_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    for i in range(MAX_TASK_FILES + 1):  # the last by name changed last, and is overdue
        path = vault / "10-projects" / f"proj-{i:02d}" / "tasks.md"
        write(path, f"- [ ] t{i} 📅 {'2026-10-09' if i < MAX_TASK_FILES else '2020-01-01'}\n")
        os.utime(path, (1_000_000 + i, 1_000_000 + i))
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).tasks
    assert (facts.files, facts.partial) == (MAX_TASK_FILES, True)
    assert facts.items[0].text == f"t{MAX_TASK_FILES}"
    # The kept items' own project overviews (read for `tags`) add calls beyond the tasks files
    # themselves; what this test pins is which *tasks.md* files are ever read, in the scan's order.
    assert [c for c in calls if c.endswith("/tasks.md")] == [
        f"10-projects/proj-{i:02d}/tasks.md" for i in range(1, MAX_TASK_FILES + 1)
    ]


def test_as_many_task_files_as_are_read_leave_the_facts_whole(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    for i in range(MAX_TASK_FILES):
        write(vault / "10-projects" / f"proj-{i:02d}" / "tasks.md", "- [ ] t 📅 2026-10-09\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert (facts.files, facts.partial) == (MAX_TASK_FILES, False)


def test_a_large_task_set_matches_a_plain_sort_in_items_and_counts(tmp_path: Path) -> None:
    # The file and byte caps bound how much is read, not how many TaskItems come out of parsing;
    # this pins the bounded (heapq) selection to the same result a full collect-and-sort gives.
    vault = tmp_path / "vault"
    rng = random.Random(0)
    refs = ["10-projects/alpha/tasks.md", "10-projects/beta/tasks.md"]
    bodies: dict[str, str] = {}
    for ref in refs:
        bodies[ref] = "".join(
            f"- [ ] task {i:05d} 📅 {(TODAY + timedelta(days=rng.randint(-30, 30))).isoformat()}\n"
            for i in range(2000)
        )
        write(vault / ref, bodies[ref])
    facts = read_vault_facts(service(vault), WID, TODAY).tasks

    all_items = [
        TaskItem(ref, line, text, due, ())  # no tags key and no overview: no tags
        for ref, body in bodies.items()
        for line, text, due in parse_tasks(body, TODAY)
    ]
    overdue = sorted((t for t in all_items if t.due < TODAY), key=lambda t: (t.due, t.ref, t.line))
    due_today = sorted((t for t in all_items if t.due == TODAY), key=lambda t: (t.ref, t.line))
    soon = sorted((t for t in all_items if t.due > TODAY), key=lambda t: (t.due, t.ref, t.line))
    ranked = tuple(overdue + due_today + soon)
    expected = ranked[:MAX_TASK_ITEMS]

    assert (facts.overdue, facts.today, facts.soon) == (len(overdue), len(due_today), len(soon))
    assert facts.items == expected
    assert facts.more == ranked[MAX_TASK_ITEMS : MAX_TASK_ITEMS + MAX_MORE_TASKS]


def test_an_overdue_files_key_counts_every_overdue_task_of_that_file_alone(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    alpha, beta = "10-projects/alpha/tasks.md", "10-projects/beta/tasks.md"
    late = [f"- [ ] alpha {n} 📅 2026-09-2{n}\n" for n in range(1, 7)]
    write(vault / alpha, "".join(late))
    write(vault / beta, "- [ ] beta 📅 2026-09-01\n")
    before = dict(read_vault_facts(service(vault), WID, TODAY).tasks.overdue_keys)

    write(vault / beta, "- [x] beta 📅 2026-09-01\n")
    after = dict(read_vault_facts(service(vault), WID, TODAY).tasks.overdue_keys)
    assert after == {alpha: before[alpha]}

    write(vault / alpha, "".join(late[:-1]))  # the last one was never listed
    fewer = dict(read_vault_facts(service(vault), WID, TODAY).tasks.overdue_keys)
    assert fewer[alpha] != before[alpha]


@pytest.mark.parametrize(
    "span",
    [
        ["```npm test``` is the command"],
        ["````", "```", "- [ ] shown 📅 2026-10-01", "```", "````"],
        ["```", "~~~", "- [ ] shown 📅 2026-10-01", "~~~", "```"],
        ["````", "```", "````"],
        ["```", "```python", "- [ ] shown 📅 2026-10-01", "```"],
    ],
    ids=["one-line-span", "longer", "tilde", "unpaired-inner", "info-string"],
)
def test_only_a_commonmark_fence_hides_tasks_and_ticks(span: list[str]) -> None:
    text = "\n".join([*span, "- [ ] real 📅 2026-10-01", "- [x] ticked"])
    assert [line for _, line, _ in parse_tasks(text, TODAY)] == ["real"]
    assert parse_ticked(text) == ["- [x] ticked"]


def test_ticked_counts_and_digest(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "- [x] done one 📅 2026-10-01\n"
        "- [X] done two\n"
        "- [ ] still open 📅 2026-10-09\n"
        "```\n- [x] fenced, not counted\n```\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert len(facts.ticked) == 1
    ticked = facts.ticked[0]
    assert ticked.ref == "10-projects/alpha/tasks.md"
    assert ticked.count == 2
    expected_digest = hashlib.sha256(
        "\n".join(["- [x] done one 📅 2026-10-01", "- [X] done two"]).encode("utf-8")
    ).hexdigest()
    assert ticked.digest == expected_digest
    assert [item.text for item in facts.items] == ["still open"]


def test_a_file_with_no_ticked_lines_still_appears_with_zero_count(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] open only 📅 2026-10-09\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.ticked == (
        TickedFile("10-projects/alpha/tasks.md", 0, hashlib.sha256(b"").hexdigest(), ()),
    )


def test_ticked_tags_join_the_overview_tags_already_read_for_a_kept_item(
    tmp_path: Path,
) -> None:
    # alpha has one dated open task, so it is kept and its overview gets read for that; the
    # ticked file's tags must join the same read, with no read of its own.
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "- [x] done\n- [ ] open 📅 2026-10-09\n",
    )
    write(vault / "10-projects" / "alpha" / "alpha.md", "---\ntags: [work]\n---\nOverview\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.items[0].tags == ("work",)
    assert facts.ticked[0].tags == ("work",)


def test_ticked_tags_are_none_when_the_overview_exists_but_was_never_read(
    tmp_path: Path,
) -> None:
    # alpha has no open dated task, so nothing is kept and its overview is never read — but the
    # overview does exist, so alpha's tags are unknown, not "no tags".
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [x] done\n")
    write(vault / "10-projects" / "alpha" / "alpha.md", "---\ntags: [work]\n---\nOverview\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.items == ()
    assert facts.ticked[0].tags is None


def test_ticked_tags_are_its_own_when_the_project_has_no_overview_at_all(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "beta" / "tasks.md",
        '---\ntags: ["Private"]\n---\n- [x] done\n',
    )
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.ticked[0].tags == ("private",)


def test_ticked_tags_are_none_when_the_tasks_files_own_tags_are_unknown(
    tmp_path: Path,
) -> None:
    # "--- " (a trailing space) opens no frontmatter for the display parser, while the plain
    # key reader still finds "tags": own tags are unknown, which must stay None regardless of
    # how the overview branch would otherwise resolve (no overview exists here either).
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "gamma" / "tasks.md", "--- \ntags: [private]\n---\n- [x] done\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.ticked[0].tags is None


# `tasks_ticked`'s own evidence excerpt is "", so a never-send tag written inline anywhere in
# the tasks.md -- on an open task, a heading, any line other than the ticked ones themselves --
# was never seen unless it also sat in the file's frontmatter. `TickedFile.tags` must carry it
# too, from the one read `_task_facts` already makes.


def test_ticked_tags_gain_an_inline_tag_on_a_line_other_than_the_ticked_ones(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "#private\n- [x] done one\n- [x] done two\n- [x] done three\n"
        "- [x] done four\n- [x] done five\n",
    )
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).tasks
    assert facts.ticked[0].tags == ("private",)
    assert calls == ["10-projects/alpha/tasks.md"]


def test_ticked_tags_join_frontmatter_then_inline_each_once(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "---\ntags: [Alpha]\n---\nSee #alpha and #private twice: #private again.\n- [x] done\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.ticked[0].tags == ("alpha", "private")


def test_ticked_tags_stay_none_with_an_inline_tag_when_own_tags_are_unknown(
    tmp_path: Path,
) -> None:
    # "--- " (a trailing space) opens no frontmatter for the display parser, while the plain key
    # reader still finds "tags": own tags are unknown, which must stay None even though the body
    # carries an inline tag of its own.
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "gamma" / "tasks.md",
        "--- \ntags: [private]\n---\n#work\n- [x] done\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.ticked[0].tags is None


def test_ticked_facts_cover_every_candidate_with_no_extra_reads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [x] a\n- [x] b\n")
    write(vault / "10-projects" / "beta" / "tasks.md", "- [ ] open 📅 2026-10-09\n")
    write(vault / "10-projects" / "beta" / "beta.md", "---\ntags: [beta]\n---\nOverview\n")
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).tasks
    assert {f.ref: f.count for f in facts.ticked} == {
        "10-projects/alpha/tasks.md": 2,
        "10-projects/beta/tasks.md": 0,
    }
    # alpha has no open task, so it is never "best": its (nonexistent) overview is never read,
    # and ticked facts add no call beyond the two tasks.md reads plus beta's one kept overview.
    assert calls == [
        "10-projects/alpha/tasks.md",
        "10-projects/beta/tasks.md",
        "10-projects/beta/beta.md",
    ]


def test_a_failed_read_excludes_that_file_from_ticked_too(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [x] fine\n")
    (vault / "10-projects" / "broken").mkdir(parents=True)
    (vault / "10-projects" / "broken" / "tasks.md").write_bytes(b"\xff\xfe not utf-8")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert [f.ref for f in facts.ticked] == ["10-projects/alpha/tasks.md"]
    assert facts.partial is True


@pytest.mark.parametrize(
    ("own", "expected"),
    [
        ('["Private", "#urgent"]', ("private", "urgent", "alpha")),
        ("[]", ("alpha", "urgent")),
    ],
)
def test_task_item_tags_join_the_tasks_files_own_with_the_overviews(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, own: str, expected: tuple[str, ...]
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        f"---\ntags: {own}\n---\n- [ ] one 📅 2026-10-01\n- [ ] two 📅 2026-10-02\n",
    )
    write(
        vault / "10-projects" / "alpha" / "alpha.md",
        '---\ntags: ["Alpha", "#urgent"]\n---\nOverview\n',
    )
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).tasks
    assert len(facts.items) == 2
    assert all(item.tags == expected for item in facts.items)
    # tasks.md's own tags come from the read that parsed it: no read is added for them.
    assert calls == ["10-projects/alpha/tasks.md", "10-projects/alpha/alpha.md"]


def test_a_tasks_file_without_a_tags_key_adds_no_tags_of_its_own(tmp_path: Path) -> None:
    # A tasks.md is schema-exempt: no `tags` key reads as no tags, so the overview's stand.
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] solo 📅 2026-10-01\n")
    write(vault / "10-projects" / "alpha" / "alpha.md", "---\ntags: [alpha]\n---\nOverview\n")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.items[0].tags == ("alpha",)


def test_a_project_without_an_overview_adds_no_tags(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "beta" / "tasks.md",
        "---\ntags: [beta]\n---\n- [ ] solo 📅 2026-10-01\n",
    )
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).tasks
    assert facts.items[0].tags == ("beta",)
    assert calls == ["10-projects/beta/tasks.md", "10-projects/beta/beta.md"]


def test_task_item_tags_are_unknown_when_the_overview_cannot_be_read(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] solo 📅 2026-10-01\n")
    (vault / "10-projects" / "alpha" / "alpha.md").write_bytes(b"\xff\xfe not utf-8")
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.items[0].tags is None


def test_an_overview_the_scan_lists_in_another_case_is_not_taken_for_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # On a case-sensitive disk the read of `alpha/alpha.md` can miss an `alpha/Alpha.md` the
    # scan lists: the project has an overview, unread, so its tags stay unknown.
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] solo 📅 2026-10-01\n")
    write(vault / "10-projects" / "alpha" / "Alpha.md", "---\ntags: [private]\n---\nOverview\n")
    reader = service(vault)
    original = reader.read

    def case_sensitive(workspace_id: str, ref: str) -> Note:
        if ref == "10-projects/alpha/alpha.md":
            raise VaultError("missing_note")
        return original(workspace_id, ref)

    monkeypatch.setattr(reader, "read", case_sensitive)
    facts = read_vault_facts(reader, WID, TODAY).tasks
    assert facts.items[0].tags is None


def test_overview_tags_gain_an_inline_tag_for_both_task_item_and_ticked_file(
    tmp_path: Path,
) -> None:
    """`_task_overview_tags` reads the overview's whole text but only took its frontmatter
    tags, although both `TaskItem.tags` (via `_joined_tags`) and `TickedFile.tags` (via
    `_ticked_tags`) join whatever it finds -- an inline never-send tag in the overview's body,
    not just its frontmatter, must reach both."""
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "- [x] done one\n- [x] done two\n- [x] done three\n- [x] done four\n- [x] done five\n"
        "- [ ] call the lawyer 📅 2026-10-09\n",
    )
    write(
        vault / "10-projects" / "alpha" / "alpha.md",
        "# Alpha\n#private\nThe overview of a private project.\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY).tasks
    assert facts.items[0].tags == ("private",)
    assert facts.ticked[0].tags == ("private",)


def test_task_overview_is_read_once_per_project_and_only_for_due_tasks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    # alpha contributes four of the five listed (most-overdue) items; gamma's task comes after
    # them, and delta's is not due soon, so its overview must never be read.
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "".join(f"- [ ] a{n} 📅 2026-09-0{n}\n" for n in (1, 2, 4, 5)),
    )
    write(vault / "10-projects" / "alpha" / "alpha.md", "---\ntags: [alpha]\n---\nOverview\n")
    write(vault / "10-projects" / "beta" / "tasks.md", "- [ ] b1 📅 2026-09-03\n")
    write(vault / "10-projects" / "beta" / "beta.md", "---\ntags: [beta]\n---\nOverview\n")
    write(vault / "10-projects" / "gamma" / "tasks.md", "- [ ] g1 📅 2026-10-15\n")
    write(vault / "10-projects" / "gamma" / "gamma.md", "---\ntags: [gamma]\n---\nOverview\n")
    write(vault / "10-projects" / "delta" / "tasks.md", "- [ ] d1 📅 2026-12-15\n")
    write(vault / "10-projects" / "delta" / "delta.md", "---\ntags: [delta]\n---\nOverview\n")
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY).tasks
    assert [item.ref.split("/")[1] for item in facts.items] == [
        "alpha",
        "alpha",
        "beta",
        "alpha",
        "alpha",
    ]
    assert calls.count("10-projects/alpha/alpha.md") == 1
    assert "10-projects/beta/beta.md" in calls
    assert [(item.text, item.tags) for item in facts.more] == [("g1", ("gamma",))]
    assert "10-projects/delta/delta.md" not in calls


def built_under(
    facts: VaultFacts, *never_send: str, send_level: str = "excerpts"
) -> dict[str, BuiltState]:
    """Each candidate `detect` finds in `facts`, by type, as `build_state` builds it under
    these never-send entries (at the default send level unless `send_level` says otherwise)."""
    now = datetime(2026, 10, 9, 9, 0, tzinfo=UTC)
    settings = DecisionSettings(never_send=never_send, send_level=send_level)
    obs = Observation(WID, "vault", facts, (), (), None, ())
    moment = Now(None, False, False, now, 0)
    return {
        candidate.type: build_state(candidate, Owner(), moment, History(), settings)
        for candidate in detect(obs, settings, (), now)
    }


def test_untagged_tasks_and_captures_pass_a_tag_rule(tmp_path: Path) -> None:
    # Neither the tasks.md, its overview nor the capture has a `tags` key: their tags are (),
    # so a "#private" rule leaves both candidates to the Decision model, holding nothing back.
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] Renew the passport 📅 2026-10-09\n")
    write(
        vault / "10-projects" / "alpha" / "alpha.md",
        "---\ntype: project\nstatus: active\n---\n# Alpha\n",
    )
    write(vault / "00-inbox" / "a.md", "---\ncaptured: 2026-10-01T00:00:00+00:00\n---\nCall\n")
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.tasks.items] == [()]
    assert [item.tags for item in facts.inbox.items] == [()]
    built = built_under(facts, "#private")
    assert {kind: (state.blocked, state.held_back) for kind, state in built.items()} == {
        "tasks_due": (False, 0),
        "inbox": (False, 0),
    }


def test_an_unreadable_overview_still_blocks_its_task_under_a_tag_rule(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(vault / "10-projects" / "alpha" / "tasks.md", "- [ ] Renew the passport 📅 2026-10-09\n")
    (vault / "10-projects" / "alpha" / "alpha.md").write_bytes(b"\xff\xfe not utf-8")
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.tasks.items] == [None]
    assert built_under(facts, "#private")["tasks_due"].blocked is True
    assert built_under(facts, "health/")["tasks_due"].blocked is False


_CAPTURE_HEAD = "---\ncaptured: 2026-10-01T00:00:00+00:00\n---\n"


def _capture(vault: Path, name: str, body: str, head: str = _CAPTURE_HEAD) -> None:
    write(vault / "00-inbox" / name, head + body)


def test_an_inline_tag_below_the_excerpt_cut_holds_the_capture(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    body = "Medical result: biopsy came back, discuss with Dr K. " + "detail " * 330
    assert len(body) > INBOX_EXCERPT_CHARS
    _capture(vault, "a.md", body + "\n\n#private\n")
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert facts.inbox.items[0].tags == ("private",)
    assert len(facts.inbox.items[0].excerpt) == INBOX_EXCERPT_CHARS
    for send_level in ("excerpts", "sections"):
        built = built_under(facts, "#private", send_level=send_level)["inbox"]
        assert (built.blocked, "biopsy" in str(built.state)) == (True, False)


@pytest.mark.parametrize(
    "tag", [chr(0x1F4CC), "work" + chr(0x1F4CC), chr(0x1F469) + chr(0x200D) + chr(0x1F4BB)]
)
def test_a_symbol_tag_after_the_excerpt_holds_the_capture(tmp_path: Path, tag: str) -> None:
    vault = tmp_path / "vault"
    _capture(vault, "a.md", "detail " * 330 + f"\n#{tag}/notes.\n")
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert built_under(facts, "#" + tag)["inbox"].blocked
    assert not built_under(facts, "#unrelated")["inbox"].blocked


def test_a_capture_under_the_excerpt_cut_is_held_as_before(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    body = "Medical result: biopsy came back, discuss with Dr K. " + "detail " * 200
    assert len(body) < INBOX_EXCERPT_CHARS
    _capture(vault, "a.md", body + "\n\n#private\n")
    built = built_under(read_vault_facts(service(vault), WID, TODAY), "#private")["inbox"]
    assert (built.blocked, "biopsy" in str(built.state)) == (True, False)


def test_a_tag_at_the_end_of_a_capture_of_the_largest_size_holds_it(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    tail = "\n#private\n"
    filler = "x " * ((MAX_INBOX_NOTE_BYTES - len(_CAPTURE_HEAD) - len(tail)) // 2)
    text = _CAPTURE_HEAD + filler + tail
    write(vault / "00-inbox" / "a.md", text)
    assert (vault / "00-inbox" / "a.md").stat().st_size <= MAX_INBOX_NOTE_BYTES
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.inbox.items] == [("private",)]
    assert built_under(facts, "#private")["inbox"].blocked is True


def test_inline_tags_join_the_frontmatter_tags_once_each_and_nested_tags_count(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    head = "---\ncaptured: 2026-10-01T00:00:00+00:00\ntags: [Work]\n---\n"
    _capture(vault, "a.md", "start\n" * 600 + "#Health/mood and #work and #health/mood\n", head)
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.inbox.items] == [("work", "health/mood")]
    assert built_under(facts, "#health")["inbox"].blocked is True


def test_a_hash_that_is_no_tag_below_the_cut_does_not_hold_a_capture(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _capture(vault, "a.md", "start\n" * 600 + "C# notes, mail#private, #privateish, #2026\n")
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.inbox.items] == [("privateish",)]
    built = built_under(facts, "#private")["inbox"]
    assert (built.blocked, built.held_back) == (False, 0)


def test_a_capture_with_an_unclosed_frontmatter_has_unknown_tags_and_is_held(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "00-inbox" / "a.md",
        "---\ncaptured: 2026-10-01T00:00:00+00:00\n" + "start\n" * 600 + "#private\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [(item.tags, item.excerpt) for item in facts.inbox.items] == [(None, "")]
    built = built_under(facts, "#private")["inbox"]
    assert (built.blocked, "start" in str(built.state)) == (True, False)


def test_a_capture_whose_tags_cannot_be_read_is_held_under_a_tag_rule(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    head = "---\ncaptured: 2026-10-01T00:00:00+00:00\ntags: work, home\n---\n"
    _capture(vault, "a.md", "private detail\n", head)
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.inbox.items] == [None]
    assert built_under(facts, "#private")["inbox"].blocked is True
    assert built_under(facts, "health/")["inbox"].blocked is False  # a folder rule needs no tags


def test_a_capture_over_the_size_cap_is_never_read_and_never_an_item(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _capture(vault, "huge.md", "x " * (MAX_INBOX_NOTE_BYTES // 2) + "\n#private\n")
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    facts = read_vault_facts(reader, WID, TODAY)
    assert calls == []
    assert facts.inbox.items == ()
    assert "x x x" not in str(built_under(facts, "#private")["inbox"].state)


def test_a_capture_that_grew_past_the_size_cap_after_the_scan_is_not_used(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _capture(vault, "a.md", "private detail " * 6000 + "\n#private\n")
    reader = service(vault)
    scanned = reader.scan(WID)
    assert scanned.entries[0].bytes > MAX_INBOX_NOTE_BYTES
    stale = dataclasses.replace(
        scanned, entries=tuple(dataclasses.replace(e, bytes=100) for e in scanned.entries)
    )
    monkeypatch.setattr(reader, "scan", lambda workspace_id: stale)
    facts = read_vault_facts(reader, WID, TODAY)
    assert facts.inbox.items == ()
    # Not even with no Never send rule at all: the capture's text is never put in a request.
    assert "private detail" not in str(built_under(facts)["inbox"].state)


def test_a_capture_that_cannot_be_decoded_or_read_is_never_an_item(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    (vault / "00-inbox").mkdir(parents=True)
    (vault / "00-inbox" / "a-bad.md").write_bytes(b"\xff\xfe not utf-8 at all #private")
    _capture(vault, "b-fails.md", "private detail\n")
    reader = service(vault)
    original = reader.read

    def failing(workspace_id: str, ref: str) -> Note:
        if ref.endswith("b-fails.md"):
            raise VaultError("read_failed")
        return original(workspace_id, ref)

    monkeypatch.setattr(reader, "read", failing)
    facts = read_vault_facts(reader, WID, TODAY)
    assert (facts.inbox.items, facts.inbox.partial) == ((), True)
    assert "private detail" not in str(built_under(facts)["inbox"].state)


def _tasks_under(vault: Path, *never_send: str) -> BuiltState:
    return built_under(read_vault_facts(service(vault), WID, TODAY), *never_send)["tasks_due"]


def test_a_tag_on_another_line_of_a_tasks_file_holds_its_task(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "#private\n\n- [ ] Pay the divorce lawyer 📅 2026-10-09\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.tasks.items] == [("private",)]
    built = _tasks_under(vault, "#private")
    assert "divorce" not in str(built.state), (built.blocked, built.held_back)


def test_a_tag_at_the_top_of_a_tasks_file_holds_every_task_at_the_default_level(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "---\ntags: [Work]\n---\n#private\n\n- [ ] Pay the divorce lawyer 📅 2026-10-09\n"
        "- [ ] Call the bank 📅 2026-10-10\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.tasks.items] == [("work", "private")] * 2
    sent = str(_tasks_under(vault, "#private").state)
    assert "divorce" not in sent and "bank" not in sent


def test_a_tasks_file_without_the_tag_sends_its_tasks(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "- [ ] Pay the lawyer 📅 2026-10-09 #privateish\n",
    )
    assert "lawyer" in str(_tasks_under(vault, "#private").state)


def test_a_tasks_file_whose_tags_cannot_be_read_is_held_under_a_tag_rule(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "tasks.md",
        "---\ntags: work, home\n---\n- [ ] Pay the lawyer 📅 2026-10-09\n",
    )
    facts = read_vault_facts(service(vault), WID, TODAY)
    assert [item.tags for item in facts.tasks.items] == [None]
    assert "lawyer" not in str(_tasks_under(vault, "#private").state)


def test_a_tag_in_a_project_overview_body_is_one_of_its_goal_tags(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "kestrel" / "kestrel.md",
        '---\ntype: project\nstatus: active\ntitle: "Kestrel diagnosis plan"\n---\n'
        "## Summary\nTreatment options.\n\n#private\n",
    )
    _capture(vault, "a.md", "plain capture\n")
    reader = service(vault)
    goals = read_goals(reader, WID, reader.scan(WID))
    assert [g.tags for g in goals] == [("private",)]
    # What a Decision request carries: the goal's title is held back under the tag rule.
    settings = DecisionSettings(never_send=("#private",))
    now = datetime(2026, 10, 9, 9, 0, tzinfo=UTC)
    facts = read_vault_facts(reader, WID, TODAY)
    obs = Observation(WID, "vault", facts, goals, (), None, ())
    candidates = detect(obs, settings, (), now)
    assert candidates
    for candidate in candidates:
        moment = Now(None, False, False, now, 0)
        built = build_state(candidate, owner_of(obs), moment, History(), settings)
        assert "Kestrel" not in str(built.state)


def test_read_goals_keeps_only_active_projects_with_title_and_tags(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "alpha.md",
        '---\ntype: project\nstatus: active\ntags: ["Work"]\n---\n# Alpha Project\nOverview.\n',
    )
    write(
        vault / "10-projects" / "beta" / "beta.md",
        "---\ntype: project\nstatus: done\n---\n# Beta Project\nOverview.\n",
    )
    write(
        vault / "10-projects" / "gamma" / "gamma.md",
        "---\ntype: area\nstatus: active\n---\n# Gamma Area\nOverview.\n",
    )
    reader = service(vault)
    goals = read_goals(reader, WID, reader.scan(WID))
    assert [g.ref for g in goals] == ["10-projects/alpha/alpha.md"]
    assert goals[0].title == "Alpha Project"
    assert goals[0].tags == ("work",)


def test_read_goals_ignores_non_overview_project_files(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "notes.md",
        "---\ntype: project\nstatus: active\n---\n# Not The Overview\n",
    )
    write(vault / "10-projects" / "readme.md", "---\ntype: project\nstatus: active\n---\n# Root\n")
    reader = service(vault)
    goals = read_goals(reader, WID, reader.scan(WID))
    assert goals == ()


def test_read_goals_keeps_at_most_max_goals_most_recently_modified(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    for i in range(MAX_GOALS + 2):
        ref = vault / "10-projects" / f"proj-{i:02d}" / f"proj-{i:02d}.md"
        write(ref, "---\ntype: project\nstatus: active\n---\nOverview.\n")
        # Stagger modification times so "newest" is unambiguous and matches creation order.
        os.utime(ref, (1_700_000_000 + i, 1_700_000_000 + i))
    reader = service(vault)
    goals = read_goals(reader, WID, reader.scan(WID))
    assert len(goals) == MAX_GOALS
    assert [g.ref for g in goals] == [
        f"10-projects/proj-{i:02d}/proj-{i:02d}.md" for i in reversed(range(2, MAX_GOALS + 2))
    ]


def test_read_goals_stops_reading_once_max_goals_qualify(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    for i in range(MAX_GOALS + 2):
        ref = vault / "10-projects" / f"proj-{i:02d}" / f"proj-{i:02d}.md"
        write(ref, "---\ntype: project\nstatus: active\n---\nOverview.\n")
        os.utime(ref, (1_700_000_000 + i, 1_700_000_000 + i))
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    goals = read_goals(reader, WID, reader.scan(WID))
    assert len(goals) == MAX_GOALS
    assert len(calls) == MAX_GOALS


def test_read_goals_reads_at_most_max_goal_reads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    for i in range(MAX_GOAL_READS + 4):
        ref = vault / "10-projects" / f"proj-{i:02d}" / f"proj-{i:02d}.md"
        # None qualify (wrong status), so every candidate is read until the cap stops it.
        write(ref, "---\ntype: project\nstatus: seed\n---\nOverview.\n")
        os.utime(ref, (1_700_000_000 + i, 1_700_000_000 + i))
    reader = service(vault)
    calls = spy_reads(reader, monkeypatch)
    goals = read_goals(reader, WID, reader.scan(WID))
    assert goals == ()
    assert len(calls) == MAX_GOAL_READS


def test_read_goals_skips_a_failed_read(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "alpha.md",
        "---\ntype: project\nstatus: active\n---\n# Alpha\nOverview.\n",
    )
    (vault / "10-projects" / "broken").mkdir(parents=True)
    (vault / "10-projects" / "broken" / "broken.md").write_bytes(b"\xff\xfe not utf-8")
    reader = service(vault)
    goals = read_goals(reader, WID, reader.scan(WID))
    assert [g.ref for g in goals] == ["10-projects/alpha/alpha.md"]


@pytest.mark.parametrize("refusal", ["target_busy", "changed", "read_failed", "private_path"])
def test_read_goals_keeps_a_busy_project_as_it_was_last_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, refusal: str
) -> None:
    """A project another program holds keeps its title and tags, with when its folder last changed
    now; one that may no longer be read, or that was never read, does not."""
    vault = tmp_path / "vault"
    paths = [_active_overview(vault, slug) for slug in ("alpha", "beta")]
    for path in paths:
        os.utime(path, (1_700_000_000, 1_700_000_000))
    reader = service(vault)
    last = read_goals(reader, WID, reader.scan(WID))
    assert len(last) == 2
    os.utime(paths[0], (1_700_000_100, 1_700_000_100))

    def refused(workspace_id: str, ref: str) -> Note:
        raise VaultError(refusal)

    monkeypatch.setattr(reader, "read", refused)
    known = [goal for goal in last if goal.ref.endswith("alpha.md")]
    goals = read_goals(reader, WID, reader.scan(WID), known)
    touched = datetime.fromtimestamp(1_700_000_100, UTC)
    kept = () if refusal == "private_path" else (dataclasses.replace(known[0], touched=touched),)
    assert goals == kept
    (vault / "10-projects" / "alpha" / "alpha.md").unlink()
    assert read_goals(reader, WID, reader.scan(WID), known) == ()


def test_read_goals_never_scans_itself(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    vault = tmp_path / "vault"
    write(
        vault / "10-projects" / "alpha" / "alpha.md",
        "---\ntype: project\nstatus: active\n---\n# Alpha\nOverview.\n",
    )
    reader = service(vault)
    scan = reader.scan(WID)

    def _boom(workspace_id: str) -> ScanResult:
        raise AssertionError("read_goals must not scan on its own")

    monkeypatch.setattr(reader, "scan", _boom)
    goals = read_goals(reader, WID, scan)
    assert [g.ref for g in goals] == ["10-projects/alpha/alpha.md"]


def _active_overview(vault: Path, slug: str) -> Path:
    ref = vault / "10-projects" / slug / f"{slug}.md"
    write(ref, "---\ntype: project\nstatus: active\n---\nOverview.\n")
    return ref


def test_read_goals_reads_when_each_project_last_changed(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    alpha = _active_overview(vault, "alpha")
    beta = _active_overview(vault, "beta")
    tasks = vault / "10-projects" / "alpha" / "tasks.md"
    write(tasks, "- [ ] x\n")
    nested = vault / "10-projects" / "alpha" / "sub" / "deep.md"
    write(nested, "deep\n")
    other_case = vault / "10-projects" / "Beta" / "Extra.md"
    if other_case.parent.exists():  # case-insensitive filesystem: same folder as beta
        other_case = vault / "10-projects" / "beta" / "Extra.md"
    write(other_case, "extra\n")
    os.utime(alpha, (1_700_000_100, 1_700_000_100))
    os.utime(tasks, (1_700_000_200, 1_700_000_200))
    os.utime(nested, (1_700_000_300, 1_700_000_300))
    os.utime(beta, (1_700_000_050, 1_700_000_050))
    os.utime(other_case, (1_700_000_900, 1_700_000_900))
    reader = service(vault)
    goals = {g.ref: g.touched for g in read_goals(reader, WID, reader.scan(WID))}
    assert goals["10-projects/alpha/alpha.md"] == datetime.fromtimestamp(1_700_000_300, UTC)
    # alpha's newer notes do not count for beta, and beta's folder in another case does.
    assert goals["10-projects/beta/beta.md"] == datetime.fromtimestamp(1_700_000_900, UTC)


def test_read_goals_leaves_touched_unknown_on_a_partial_scan(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _active_overview(vault, "alpha")
    _active_overview(vault, "beta")
    reader = service(vault)
    scan = dataclasses.replace(reader.scan(WID), partial=True)
    goals = read_goals(reader, WID, scan)
    assert len(goals) == 2
    assert [g.touched for g in goals] == [None, None]


def test_read_goals_leaves_touched_unknown_for_a_stamp_out_of_range(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _active_overview(vault, "alpha")
    reader = service(vault)
    scan = reader.scan(WID)
    huge = tuple(dataclasses.replace(e, modified=1e20) for e in scan.entries)
    goals = read_goals(reader, WID, dataclasses.replace(scan, entries=huge))
    assert [g.touched for g in goals] == [None]
