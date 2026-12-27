"""The catalog over recorded session roots: a session VIKI recorded in another folder
lists, searches and pages from that folder's project, and only such a session. Synthetic
transcripts in two project folders under tmp_path; the lookup is a dict standing in for
session_roots.SessionRoots."""

from __future__ import annotations

import json
import logging
import os
import re
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest

from viki_agent import catalog as catalog_module
from viki_agent import osfs
from viki_agent.catalog import Catalog, _simple_hash, project_dir
from viki_agent.conversations.conversation_search import ConversationSearch
from viki_agent.events import ToolStarted

VAULT = Path("C:/Vault")
OTHER = Path("C:/Code/app")
ACTIVE = "aaaaaaaa-1111-4111-8111-111111111111"
RECORDED = "bbbbbbbb-2222-4222-8222-222222222222"
UNRECORDED = "cccccccc-3333-4333-8333-333333333333"


def _ts(n: int) -> str:
    return f"2026-10-03T00:00:{n:02d}.000Z"


def _uuid(seed: int, n: int) -> str:
    return f"{seed:08x}-{n:04x}-4000-8000-000000000000"


def _turn(seed: int, prompt: str, reply: str, tool_path: str) -> list[dict[str, Any]]:
    """A prompt, a Read tool call and its result, then a text reply."""
    ids = [_uuid(seed, n) for n in range(4)]
    tool_id = f"toolu_{seed}"
    base = {"isSidechain": False, "entrypoint": "cli"}
    return [
        {
            **base,
            "type": "user",
            "uuid": ids[0],
            "parentUuid": None,
            "timestamp": _ts(seed),
            "message": {"role": "user", "content": prompt},
        },
        {
            **base,
            "type": "assistant",
            "uuid": ids[1],
            "parentUuid": ids[0],
            "timestamp": _ts(seed),
            "message": {
                "id": ids[1],
                "role": "assistant",
                "content": [
                    {
                        "type": "tool_use",
                        "id": tool_id,
                        "name": "Read",
                        "input": {"file_path": tool_path},
                    }
                ],
            },
        },
        {
            **base,
            "type": "user",
            "uuid": ids[2],
            "parentUuid": ids[1],
            "timestamp": _ts(seed),
            "message": {
                "role": "user",
                "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": "ok"}],
            },
        },
        {
            **base,
            "type": "assistant",
            "uuid": ids[3],
            "parentUuid": ids[2],
            "timestamp": _ts(seed),
            "message": {
                "id": ids[3],
                "role": "assistant",
                "content": [{"type": "text", "text": reply}],
            },
        },
    ]


def _write(home: Path, root: Path, session_id: str, lines: list[dict[str, Any]]) -> Path:
    folder = project_dir(home, root)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{session_id}.jsonl"
    path.write_bytes("".join(json.dumps(line) + "\n" for line in lines).encode("utf-8"))
    return path


class Roots:
    """A RootLookup over a dict, counting its calls."""

    def __init__(self, roots: dict[str, Path]) -> None:
        self.roots = roots
        self.snapshots = 0

    def root_of(self, session_id: str) -> Path | None:
        return self.roots.get(session_id)

    def roots_for(self, session_ids: list[str]) -> Mapping[str, Path]:
        return {sid: self.roots[sid] for sid in session_ids if sid in self.roots}

    def transcript_roots_page(self) -> tuple[Mapping[str, Path], bool]:
        self.snapshots += 1
        return dict(self.roots), False


class BrokenRoots(Roots):
    def transcript_roots_page(self) -> tuple[Mapping[str, Path], bool]:
        raise RuntimeError(f"store gone for {RECORDED} at {OTHER}")


@pytest.fixture
def home(tmp_path: Path) -> Path:
    home = tmp_path / "home"
    _write(home, VAULT, ACTIVE, _turn(1, "vault prompt needle", "vault reply", "C:/Vault/a.md"))
    _write(
        home,
        OTHER,
        RECORDED,
        _turn(2, "code prompt needle", "code reply needle", "C:/Code/app/src/main.py"),
    )
    _write(home, OTHER, UNRECORDED, _turn(3, "stray prompt needle", "stray reply", "x.py"))
    return home


def _bound(home: Path, roots: Roots | None = None) -> Catalog:
    catalog = Catalog(home, VAULT)
    catalog.bind_roots(roots or Roots({RECORDED: OTHER}))
    return catalog


def _ids(catalog: Catalog) -> list[str]:
    return [row.session_id for row in catalog.list_sessions().sessions]


def test_a_recorded_session_lists_from_its_own_project(home: Path) -> None:
    result = _bound(home).list_sessions()

    assert (result.state, result.omitted) == ("ready", 0)
    assert sorted(row.session_id for row in result.sessions) == [ACTIVE, RECORDED]


def test_the_active_rows_are_unchanged_and_never_listed_twice(home: Path) -> None:
    unbound = Catalog(home, VAULT).list_sessions().sessions
    # The active session recorded against the vault itself is the active project's own file.
    bound = _bound(home, Roots({RECORDED: OTHER, ACTIVE: VAULT})).list_sessions().sessions

    assert [row for row in bound if row.session_id == ACTIVE] == unbound
    assert sorted(row.session_id for row in bound) == [ACTIVE, RECORDED]


def test_unbound_gives_todays_results(home: Path) -> None:
    catalog = Catalog(home, VAULT)

    assert _ids(catalog) == [ACTIVE]
    assert not catalog.exists(RECORDED) and catalog.transcript_path(RECORDED) is None
    assert {hit.session_id for hit in catalog.search("needle")} == {ACTIVE}
    assert catalog.history(RECORDED).status == "missing"
    assert catalog.root_for(RECORDED) == VAULT


def test_an_unrecorded_transcript_of_another_folder_stays_invisible(home: Path) -> None:
    catalog = _bound(home)

    assert UNRECORDED not in _ids(catalog)
    assert not catalog.exists(UNRECORDED) and catalog.transcript_path(UNRECORDED) is None
    assert UNRECORDED not in {hit.session_id for hit in catalog.search("needle")}


def test_a_recorded_session_answers_exists_and_its_transcript_path(home: Path) -> None:
    catalog = _bound(home)

    assert catalog.exists(RECORDED)
    assert catalog.transcript_path(RECORDED) == project_dir(home, OTHER) / f"{RECORDED}.jsonl"
    assert catalog.root_for(RECORDED) == OTHER and catalog.root_for(ACTIVE) == VAULT


def test_transcript_path_respects_the_catalogs_view_of_which_sessions_exist(home: Path) -> None:
    class ListedCatalog(Catalog):
        def exists(self, session_id: str) -> bool:
            return session_id != ACTIVE

    reader = ListedCatalog(home, VAULT)
    assert Catalog(home, VAULT).transcript_path(ACTIVE) is not None
    assert reader.transcript_path(ACTIVE) is None
    assert reader.transcript_path(UNRECORDED) == project_dir(home, VAULT) / f"{UNRECORDED}.jsonl"
    assert reader.transcript_path("not-a-session") is None


def test_transcript_path_returns_the_path_it_checked(home: Path) -> None:
    class ChangingRoots(Roots):
        def root_of(self, session_id: str) -> Path | None:
            return self.roots.pop(session_id, None)

    reader = _bound(home, ChangingRoots({RECORDED: OTHER}))
    assert reader.transcript_path(RECORDED) == project_dir(home, OTHER) / f"{RECORDED}.jsonl"
    assert reader.transcript_path(RECORDED) is None


def test_a_recorded_session_searches_its_title_and_body(home: Path) -> None:
    roots = Roots({RECORDED: OTHER})
    catalog = _bound(home, roots)

    hits = [hit for hit in catalog.run_search("needle").hits if hit.session_id == RECORDED]

    assert [hit.role for hit in hits] == ["title", "user", "assistant"]
    assert hits[2].snippet == "code reply needle"
    # One snapshot for the listing and one for the search: never one per row.
    assert roots.snapshots == 2


def test_history_and_an_anchor_map_tool_paths_relative_to_the_recorded_root(home: Path) -> None:
    catalog = _bound(home)

    page = catalog.history(RECORDED)
    tools = [event.row.rest for event in page.events if isinstance(event, ToolStarted)]
    assert (page.status, tools) == ("complete", ["src/main.py"])

    service = ConversationSearch(catalog, lambda sid: (sid, None))
    [hit, *_] = service.search(RECORDED, "needle")["hits"]
    window = service.anchor(RECORDED, hit["anchor"])
    rests = [
        item["data"]["row"]["rest"] for item in window["events"] if item["type"] == "tool.started"
    ]
    assert (window["state"], rests) == ("ready", ["src/main.py"])


def test_a_recorded_sessions_cached_row_survives_the_next_listing(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalog = _bound(home)
    first = catalog.list_sessions().sessions
    scanned: list[Path] = []
    original = catalog_module._row_lines  # noqa: SLF001 - own module, own test

    def counting(path: Path, size: int) -> Iterator[bytes]:
        scanned.append(path)
        return original(path, size)

    monkeypatch.setattr(catalog_module, "_row_lines", counting)

    assert catalog.list_sessions().sessions == first
    assert catalog.list_sessions().sessions == first
    assert scanned == []


def test_a_raising_lookup_answers_error_with_the_active_rows_and_logs_no_ids(
    home: Path, caplog: pytest.LogCaptureFixture
) -> None:
    catalog = _bound(home, BrokenRoots({RECORDED: OTHER}))

    with caplog.at_level(logging.WARNING, logger="viki_agent.catalog"):
        result = catalog.list_sessions()

    assert (result.state, result.reason, result.omitted) == ("error", "read_failed", 0)
    assert [row.session_id for row in result.sessions] == [ACTIVE]

    [record] = caplog.records
    assert record.levelno == logging.WARNING
    assert RECORDED not in record.getMessage() and str(OTHER) not in record.getMessage()


def test_a_raising_lookup_fails_the_search(home: Path) -> None:
    catalog = _bound(home, BrokenRoots({RECORDED: OTHER}))

    assert catalog.run_search("needle").state == "error"


def test_a_lookup_naming_no_canonical_id_is_ignored(home: Path) -> None:
    catalog = _bound(home, Roots({RECORDED: OTHER, "../../escape": OTHER}))

    assert sorted(_ids(catalog)) == [ACTIVE, RECORDED]


def _ticking(step: float) -> Callable[[], float]:
    now = 0.0

    def clock() -> float:
        nonlocal now
        now += step
        return now

    return clock


def test_a_deadline_mid_listing_is_partial_with_recorded_files_counted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    active = [_uuid(10 + i, 0) for i in range(2)]
    recorded = [_uuid(20 + i, 0) for i in range(3)]
    paths = [
        _write(home, VAULT, sid, _turn(10 + i, f"p{i}", "r", "a.md"))
        for i, sid in enumerate(active)
    ] + [
        _write(home, OTHER, sid, _turn(20 + i, f"q{i}", "r", "b.py"))
        for i, sid in enumerate(recorded)
    ]
    # The two newest files are recorded ones, so they are the two scanned before the deadline.
    for rank, index in enumerate([2, 3, 0, 4, 1]):
        stamp = 1_800_000_000 - rank * 100
        os.utime(paths[index], (stamp, stamp))
    monkeypatch.setattr(catalog_module, "LIST_DEADLINE_S", 0.05)
    catalog = _bound(home, Roots(dict.fromkeys(recorded, OTHER)))

    cut = catalog.list_sessions(clock=_ticking(0.02))

    assert (cut.state, cut.reason, cut.omitted) == ("partial", "time_budget", 3)
    assert {row.session_id for row in cut.sessions} == {recorded[0], recorded[1]}
    full = catalog.list_sessions(clock=lambda: 0.0)
    assert (full.state, len(full.sessions)) == ("ready", 5)


class PagedRoots(Roots):
    """A lookup whose roots page reports the cap cut the snapshot short."""

    def __init__(self, roots: dict[str, Path], truncated: bool) -> None:
        super().__init__(roots)
        self.truncated = truncated

    def transcript_roots_page(self) -> tuple[Mapping[str, Path], bool]:
        return dict(self.roots), self.truncated


def test_roots_cut_short_by_the_cap_make_the_listing_partial(home: Path) -> None:
    result = _bound(home, PagedRoots({RECORDED: OTHER}, True)).list_sessions()

    assert (result.state, result.reason) == ("partial", "scan_budget")
    assert result.omitted >= 1
    assert {row.session_id for row in result.sessions} == {ACTIVE, RECORDED}


def test_roots_that_were_not_cut_short_leave_the_listing_ready(home: Path) -> None:
    result = _bound(home, PagedRoots({RECORDED: OTHER}, False)).list_sessions()

    assert (result.state, result.omitted) == ("ready", 0)


def test_the_cap_with_the_real_roots_store_is_not_ready(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from viki_agent.code import session_roots
    from viki_agent.code.session_roots import SessionRoots
    from viki_agent.state import AppState, Prefs

    monkeypatch.setattr(session_roots, "MAX_ROOT_ROWS", 1)
    monkeypatch.setattr(catalog_module, "MAX_ROOT_ROWS", 1)
    store = AppState(tmp_path / "data" / "state.json", Prefs()).store
    home, vault, code = tmp_path / "home", tmp_path / "vault", tmp_path / "code"
    for folder in (home, vault, code):
        folder.mkdir()
    ids = [_uuid(9, 1), _uuid(9, 2)]
    for day, sid in enumerate(ids, start=1):
        store.put_session_root(
            {
                "session_id": sid,
                "workspace_id": "00000000-0000-4000-8000-000000000101",
                "worktree_id": None,
                "display_root": str(code),
                "created_at": f"2026-10-0{day}T00:00:00.000Z",
            }
        )
        _write(home, code, sid, _turn(day, f"chat {day}", "reply", "x.py"))

    class Lookup:
        root_of = SessionRoots.root_of
        roots_for = SessionRoots.roots_for
        transcript_roots_page = SessionRoots.transcript_roots_page

        def __init__(self) -> None:
            self._store = store
            self._copies = None

    reader = Catalog(home, vault)
    reader.bind_roots(Lookup())
    listing = reader.list_sessions()

    assert listing.state == "partial" and listing.reason == "scan_budget"
    assert listing.omitted >= 1


@pytest.mark.parametrize(
    ("folder", "name"),
    [
        ("\U0001f9e0 Brain", "---Brain"),
        ("n" * 199 + "\U0001f9e0", "n" * 199 + "--wrq70w"),
    ],
    ids=["short", "long"],
)
def test_a_folder_with_an_emoji_has_the_name_claude_code_gives_it(
    tmp_path: Path, folder: str, name: str
) -> None:
    """Claude Code's JavaScript counts UTF-16 units, two for an emoji, in the name and in a long
    name's hash. The names here come from its expression, run in Node."""
    assert Path(project_dir(tmp_path, Path(folder))).name == name


# Two long folders whose sanitized names share their first 200 characters (sibling worktrees).
LONG_BASE = "/srv/work/" + "/".join(["trial-design-and-label-mechanics"] * 6)
LONG_A = Path(LONG_BASE + "/worktree-a")
LONG_B = Path(LONG_BASE + "/worktree-b")
LONG_SID_A = "aaaaaaaa-1111-4111-8111-111111111111"
LONG_SID_B = "bbbbbbbb-2222-4222-8222-222222222222"


def _cli_folder(home: Path, root: Path, hash_text: str | None = None) -> Path:
    """Claude Code's folder for a long path: 200 sanitized characters, "-", a hash."""
    text = str(root)
    sanitized = re.sub("[^a-zA-Z0-9]", "-", text)
    return home / "projects" / f"{sanitized[:200]}-{hash_text or _simple_hash(text)}"


def _write_long(folder: Path, session_id: str, seed: int, cwd: Path) -> None:
    """A transcript in `folder` whose records name `cwd`, as Claude Code writes them."""
    target = Path(osfs.long_path(folder))
    target.mkdir(parents=True, exist_ok=True)
    lines = [{**line, "cwd": str(cwd)} for line in _turn(seed, f"chat {seed}", "reply", "x.py")]
    (target / f"{session_id}.jsonl").write_bytes(
        "".join(json.dumps(line) + "\n" for line in lines).encode("utf-8")
    )


def test_a_long_folder_never_lists_a_sibling_projects_chats(tmp_path: Path) -> None:
    home = tmp_path / "home"
    assert len(re.sub("[^a-zA-Z0-9]", "-", str(LONG_A))) > 200
    assert _cli_folder(home, LONG_A) != _cli_folder(home, LONG_B)
    _write_long(_cli_folder(home, LONG_B), LONG_SID_B, 2, LONG_B)  # only B has chats so far
    waiting = Catalog(home, LONG_A)

    assert [row.session_id for row in waiting.list_sessions().sessions] == []
    assert project_dir(home, LONG_A).name == _cli_folder(home, LONG_A).name

    _write_long(_cli_folder(home, LONG_A), LONG_SID_A, 1, LONG_A)  # A's first chat

    for reader in (waiting, Catalog(home, LONG_A)):
        assert [row.session_id for row in reader.list_sessions().sessions] == [LONG_SID_A]


def test_one_prefix_match_that_records_another_path_is_refused(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write_long(_cli_folder(home, LONG_B), LONG_SID_B, 2, LONG_B)

    assert project_dir(home, LONG_A).name == _cli_folder(home, LONG_A).name
    assert project_dir(home, LONG_B).name == _cli_folder(home, LONG_B).name


def test_two_prefix_matches_are_refused_even_when_both_record_the_path(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write_long(_cli_folder(home, LONG_A, "zzzzzz"), LONG_SID_A, 1, LONG_A)
    _write_long(_cli_folder(home, LONG_A, "yyyyyy"), LONG_SID_B, 2, LONG_A)

    assert project_dir(home, LONG_A).name == _cli_folder(home, LONG_A).name


@pytest.mark.parametrize("has_fallback", [False, True])
def test_a_running_catalog_opens_the_long_folder_it_now_lists(
    tmp_path: Path, has_fallback: bool
) -> None:
    home = tmp_path / "home"
    exact = _cli_folder(home, LONG_A)
    fallback = _cli_folder(home, LONG_A, "zzzzzz")
    if has_fallback:
        _write_long(fallback, LONG_SID_B, 2, LONG_A)
    reader = Catalog(home, LONG_A)
    assert reader.exists(LONG_SID_B) is has_fallback
    assert not reader.exists(LONG_SID_A)

    # Either the first chat creates the alternate folder, or the exact folder takes precedence.
    current = exact if has_fallback else fallback
    _write_long(current, LONG_SID_A, 1, LONG_A)
    assert [row.session_id for row in reader.list_sessions().sessions] == [LONG_SID_A]
    assert reader.exists(LONG_SID_A)
    assert reader.transcript_home(LONG_SID_A) == home
    assert (
        reader.transcript_path(LONG_SID_A) == Path(osfs.long_path(current)) / f"{LONG_SID_A}.jsonl"
    )
    assert reader.history(LONG_SID_A).events
    assert not reader.exists(LONG_SID_B)


def test_a_long_folder_lookup_lasts_one_batch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    alternate = _cli_folder(home, LONG_A, "zzzzzz")
    _write_long(alternate, LONG_SID_A, 1, LONG_A)
    _write_long(alternate, LONG_SID_B, 2, LONG_A)
    reader = Catalog(home, LONG_A)
    lookups = 0

    def counted(folder: Path, text: str) -> bool:
        nonlocal lookups
        lookups += 1
        return records_path(folder, text)

    records_path = catalog_module._records_path
    monkeypatch.setattr(catalog_module, "_records_path", counted)
    paths = reader.paths_for([LONG_SID_A, LONG_SID_B])
    assert all(path.is_file() for path in paths.values())
    assert lookups == 1

    # A second alternate makes the choice ambiguous, including for a previously listed chat.
    _write_long(_cli_folder(home, LONG_B, "yyyyyy"), LONG_SID_B, 2, LONG_B)
    assert not reader.paths_for([LONG_SID_A])[LONG_SID_A].is_file()
    assert reader.transcript_home(LONG_SID_A) is None
    assert reader.history(LONG_SID_A).status == "missing"


@pytest.mark.parametrize("length", [203, 210])
def test_a_case_only_rename_of_a_long_folder_keeps_both_recorded_chats(
    tmp_path: Path, length: int
) -> None:
    # The two roots compare equal on Windows, but the CLI hashes the actual spelling.
    before = Path("/" + "x" * (length - len("//folder")) + "/folder")
    after = before.with_name("Folder")
    assert len(str(before)) == len(str(after)) == length
    home = tmp_path / "home"
    _write_long(_cli_folder(home, before), LONG_SID_A, 1, before)
    _write_long(_cli_folder(home, after), LONG_SID_B, 2, after)
    roots = {LONG_SID_A: before, LONG_SID_B: after}
    reader = _bound(home, Roots(roots))

    assert all(path.is_file() for path in reader.paths_for(list(roots)).values())
    listing = reader.list_sessions()
    assert listing.state == "ready"
    assert {row.session_id for row in listing.sessions} == set(roots)
    assert {hit.session_id for hit in reader.run_search("reply").hits} == set(roots)
