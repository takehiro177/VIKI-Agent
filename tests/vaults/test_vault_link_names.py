"""A bare `[[Name]]` wikilink resolves by note name from any folder, not only the vault root."""

from __future__ import annotations

from pathlib import Path

import pytest

from tests.vaults.test_vault import service
from viki_agent.vaults.vault import MAX_LINKS


def _write(root: Path, ref: str, text: str) -> None:
    path = root / ref
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def test_a_bare_link_from_a_subfolder_resolves_in_another_folder(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[B]]")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [("resolved", ("40-sources/B.md",))]


def test_a_same_folder_exact_match_wins_over_the_name_lookup(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[B]]")
    _write(tmp_path, "30-knowledge/B.md", "Same folder")
    _write(tmp_path, "40-sources/B.md", "Other folder")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("resolved", ("30-knowledge/B.md",))
    ]


@pytest.mark.parametrize("name", ["消費税8%10%の違い", "Keep 50%20 split", "売上50%ad費"])
def test_a_name_that_holds_a_percent_code_resolves_as_written(tmp_path: Path, name: str) -> None:
    _write(tmp_path, "a.md", f"[[{name}]]")
    _write(tmp_path, f"notes/{name}.md", "Target")
    links = service(tmp_path).inspect("w", "a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("resolved", (f"notes/{name}.md",))
    ]


def test_a_percent_code_in_a_markdown_link_still_decodes(tmp_path: Path) -> None:
    _write(tmp_path, "a.md", "[x](Permission%20notes.md)")
    _write(tmp_path, "Permission notes.md", "Target")
    links = service(tmp_path).inspect("w", "a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("resolved", ("Permission notes.md",))
    ]


def test_two_same_named_notes_elsewhere_are_ambiguous(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[B]]")
    _write(tmp_path, "40-sources/B.md", "One")
    _write(tmp_path, "50-maps/B.md", "Two")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("ambiguous", ("40-sources/B.md", "50-maps/B.md"))
    ]


def test_a_slash_target_stays_relative_even_if_a_same_stem_exists_elsewhere(
    tmp_path: Path,
) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[sub/B]]")
    _write(tmp_path, "40-sources/B.md", "Elsewhere")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [("missing", ())]


def test_dot_and_dotdot_targets_never_use_the_name_lookup(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/sub/a.md", "[[.]] [[..]]")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/sub/a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("missing", ()),
        ("missing", ()),
    ]


def test_a_note_under_an_excluded_folder_is_never_a_candidate(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[B]]")
    _write(tmp_path, ".claude/B.md", "Hidden")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [("missing", ())]


def test_backlinks_includes_a_bare_link_from_another_folder(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[B]]")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    backlinks = vault.backlinks("w", "40-sources/B.md")
    assert [item.source for item in backlinks] == ["30-knowledge/a.md"]


def test_overview_counts_a_maps_bare_link_to_another_folder(tmp_path: Path) -> None:
    _write(tmp_path, "50-maps/Home.md", "# Home\n[[B]]\n")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    rows = {note.ref: note for note in vault.overview("w").notes}
    assert rows["50-maps/Home.md"].links == 1


def test_a_dotdot_target_from_a_subfolder_still_resolves_the_single_root_name(
    tmp_path: Path,
) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[../B]]")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [("resolved", ("40-sources/B.md",))]


def test_a_double_dotdot_target_from_a_nested_subfolder_still_resolves_the_single_root_name(
    tmp_path: Path,
) -> None:
    _write(tmp_path, "30-knowledge/sub/c.md", "[[../../B]]")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/sub/c.md").links
    assert [(link.state, link.candidates) for link in links] == [("resolved", ("40-sources/B.md",))]


def test_a_dot_target_from_the_root_still_resolves_by_name(tmp_path: Path) -> None:
    _write(tmp_path, "root.md", "[[./B]]")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    links = vault.inspect("w", "root.md").links
    assert [(link.state, link.candidates) for link in links] == [("resolved", ("40-sources/B.md",))]


def test_a_folder_and_dotdot_target_from_the_root_still_resolves_by_name(tmp_path: Path) -> None:
    _write(tmp_path, "root.md", "[[x/../B]]")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    links = vault.inspect("w", "root.md").links
    assert [(link.state, link.candidates) for link in links] == [("resolved", ("40-sources/B.md",))]


def test_a_trailing_slash_target_from_the_root_still_resolves_by_name(tmp_path: Path) -> None:
    _write(tmp_path, "root.md", "[[B/]]")
    _write(tmp_path, "40-sources/B.md", "Target")
    vault = service(tmp_path)
    links = vault.inspect("w", "root.md").links
    assert [(link.state, link.candidates) for link in links] == [("resolved", ("40-sources/B.md",))]


def test_a_bare_name_containing_a_dot_still_resolves_by_name(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[Model 5.1 docs]]")
    _write(tmp_path, "40-sources/Model 5.1 docs.md", "Elsewhere")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("resolved", ("40-sources/Model 5.1 docs.md",))
    ]


def test_a_bare_name_containing_a_dot_prefers_the_same_folder_exact_match(
    tmp_path: Path,
) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[Model 5.1 docs]]")
    _write(tmp_path, "30-knowledge/Model 5.1 docs.md", "Same folder")
    _write(tmp_path, "40-sources/Model 5.1 docs.md", "Other folder")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("resolved", ("30-knowledge/Model 5.1 docs.md",))
    ]


def test_a_non_note_extension_target_stays_missing(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[diagram.png]]")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [("missing", ())]


def test_a_target_with_the_note_suffix_resolves_exactly_as_before(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[Note.md]]")
    _write(tmp_path, "30-knowledge/Note.md", "Same folder")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("resolved", ("30-knowledge/Note.md",))
    ]


@pytest.mark.parametrize(
    "link", ["[[40-sources/B]]", "[[40-sources/B.md]]", "[b](40-sources/B.md)"]
)
def test_a_path_from_the_vault_root_names_one_of_two_same_named_notes(
    tmp_path: Path, link: str
) -> None:
    _write(tmp_path, "30-knowledge/a.md", link)
    _write(tmp_path, "40-sources/B.md", "One")
    _write(tmp_path, "50-maps/B.md", "Two")
    vault = service(tmp_path)
    links = vault.inspect("w", "30-knowledge/a.md").links
    assert [(item.state, item.candidates) for item in links] == [("resolved", ("40-sources/B.md",))]
    assert [item.source for item in vault.backlinks("w", "40-sources/B.md")] == [
        "30-knowledge/a.md"
    ]


def test_a_path_beside_the_note_wins_over_the_same_path_from_the_root(tmp_path: Path) -> None:
    _write(tmp_path, "30-knowledge/a.md", "[[sub/B]] [[./other/C]]")
    _write(tmp_path, "30-knowledge/sub/B.md", "Beside")
    _write(tmp_path, "sub/B.md", "Root")
    _write(tmp_path, "other/C.md", "A dot path starts beside the note")
    links = service(tmp_path).inspect("w", "30-knowledge/a.md").links
    assert [(link.state, link.candidates) for link in links] == [
        ("resolved", ("30-knowledge/sub/B.md",)),
        ("missing", ()),
    ]


def test_a_note_past_the_link_limit_says_its_links_are_cut(tmp_path: Path) -> None:
    names = [f"n{index}" for index in range(MAX_LINKS + 1)]
    _write(tmp_path, "50-maps/full.md", "\n".join(f"[[{name}]]" for name in names[:-1]))
    _write(tmp_path, "50-maps/over.md", "\n".join(f"[[{name}]]" for name in names))
    for name in ("n0", names[-1]):
        _write(tmp_path, f"{name}.md", "Target")
    vault = service(tmp_path)

    full, over = vault.inspect("w", "50-maps/full.md"), vault.inspect("w", "50-maps/over.md")
    assert (len(full.links), full.partial_reasons) == (MAX_LINKS, ())
    assert (len(over.links), over.partial_reasons) == (MAX_LINKS, ("link_limit",))
    first, last = vault.backlinks("w", "n0.md"), vault.backlinks("w", f"{names[-1]}.md")
    assert (len(first), first.partial_reasons) == (2, ())
    assert (len(last), last.partial, last.partial_reasons) == (0, True, ("link_limit",))


def test_a_map_counts_every_link_past_the_reader_limit(tmp_path: Path) -> None:
    names = [f"n{index}" for index in range(MAX_LINKS + 1)]
    _write(tmp_path, "50-maps/m.md", "\n".join(f"[[{name}]]" for name in names))
    for name in names:
        _write(tmp_path, f"{name}.md", "Target")
    (row,) = service(tmp_path).overview("w").notes
    assert row.links == MAX_LINKS + 1
