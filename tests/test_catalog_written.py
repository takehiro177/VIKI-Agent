"""`Catalog.written_files`: the files a list of chats wrote, read from the raw transcript lines.

Synthetic transcripts under tmp_path, beside tests/test_catalog.py (`_write`), the budget tests
(`_ticking`) and the roots tests (`Roots`). The budgets are patched down to a few KB and
hundredths of a second, so no test sleeps; the only wait is a permit timeout of 50 ms.
"""

from __future__ import annotations

import json
import tracemalloc
from pathlib import Path
from typing import Any

import pytest

from tests.test_catalog import _write
from tests.test_catalog_budgets import _ticking
from tests.test_catalog_roots import BrokenRoots, Roots
from viki_agent import catalog as catalog_module
from viki_agent.catalog import WRITE_TOOLS, Catalog, WrittenScan, project_dir
from viki_agent.messaging import bot_fence

VAULT = Path("C:/Vault")
OTHER = Path("C:/Code/app")


def _sid(n: int) -> str:
    return f"{n:08x}-1111-4111-8111-111111111111"


def _stamp(n: int) -> str:
    return f"2026-12-01T10:00:{n:02d}.000Z"


def _transcript(*entries: dict[str, Any]) -> list[dict[str, Any]]:
    """Chain the entries in order, as the CLI writes them (uuid, parentUuid)."""
    out: list[dict[str, Any]] = []
    parent: str | None = None
    for index, entry in enumerate(entries):
        uuid = f"{index + 1:08x}-2222-4222-8222-222222222222"
        out.append({"uuid": uuid, "parentUuid": parent, "isSidechain": False, **entry})
        parent = uuid
    return out


def _use(
    tool_id: str,
    name: str = "Write",
    path: str | None = "C:/Vault/a.md",
    n: int = 1,
    *,
    key: str = "file_path",
    sidechain: bool = False,
    stamp: str | None = None,
) -> dict[str, Any]:
    tool_input: dict[str, Any] = {} if path is None else {key: path, "content": "x"}
    return {
        "type": "assistant",
        "isSidechain": sidechain,
        "timestamp": stamp or _stamp(n),
        "message": {
            "role": "assistant",
            "content": [{"type": "tool_use", "id": tool_id, "name": name, "input": tool_input}],
        },
    }


def _result(tool_id: str, *, error: bool, n: int = 2, sidechain: bool = False) -> dict[str, Any]:
    block: dict[str, Any] = {"type": "tool_result", "tool_use_id": tool_id, "content": "x"}
    if error:
        block["is_error"] = True
    return {
        "type": "user",
        "isSidechain": sidechain,
        "timestamp": _stamp(n),
        "message": {"role": "user", "content": [block]},
    }


@pytest.fixture
def home(tmp_path: Path) -> Path:
    return tmp_path / "home"


def _put(home: Path, sid: str, *entries: dict[str, Any], root: Path = VAULT) -> Path:
    return _write(project_dir(home, root), sid, _transcript(*entries))


def _listed(scan: WrittenScan) -> list[tuple[str, str, int]]:
    return [(f.session_id, f.path, f.writes) for f in scan.files]


# --- the shared tool list ------------------------------------------------------------------------


def test_the_write_tool_list_is_the_bot_fences() -> None:
    """catalog.py must not import messaging, so the two copies are pinned equal here."""
    assert WRITE_TOOLS == bot_fence.WRITE_TOOLS
    assert {"Write", "Edit", "MultiEdit", "NotebookEdit"} == WRITE_TOOLS


# --- AC-1: which calls are listed ----------------------------------------------------------------


def test_each_write_tool_is_listed_with_its_path(home: Path) -> None:
    _put(
        home,
        _sid(1),
        _use("t1", "Write", "C:/Vault/write.md", 1),
        _use("t2", "Edit", "C:/Vault/edit.md", 2),
        _use("t3", "MultiEdit", "C:/Vault/multi.md", 3),
        _use("t4", "NotebookEdit", "C:/Vault/nb.ipynb", 4, key="notebook_path"),
        _use("t5", "Read", "C:/Vault/read.md", 5),
        _use("t6", "Bash", "C:/Vault/bash.md", 6),
    )

    scan = Catalog(home, VAULT).written_files([_sid(1)])

    assert (scan.state, scan.reason, scan.scanned, scan.total) == ("ready", "", 1, 1)
    assert sorted(f.path for f in scan.files) == [
        "C:/Vault/edit.md",
        "C:/Vault/multi.md",
        "C:/Vault/nb.ipynb",
        "C:/Vault/write.md",
    ]
    assert {f.session_id for f in scan.files} == {_sid(1)}
    assert {f.root for f in scan.files} == {None}  # the vault


def test_an_errored_write_is_not_listed(home: Path) -> None:
    """The Bot write fence refuses some writes and they still leave a tool_use: only the call
    whose result is an error goes, not the other calls on the same path."""
    _put(
        home,
        _sid(1),
        _use("ok", "Write", "C:/Vault/kept.md", 1),
        _result("ok", error=False),
        _use("bad", "Write", "C:/Vault/refused.md", 3),
        _result("bad", error=True, n=4),
        _use("same-ok", "Edit", "C:/Vault/same.md", 5),
        _use("same-bad", "Edit", "C:/Vault/same.md", 6),
        _result("same-bad", error=True, n=7),
    )

    scan = Catalog(home, VAULT).written_files([_sid(1)])

    assert _listed(scan) == [(_sid(1), "C:/Vault/kept.md", 1), (_sid(1), "C:/Vault/same.md", 1)]
    assert [f.at for f in scan.files if f.path == "C:/Vault/same.md"] == [_stamp(5)]


@pytest.mark.parametrize("separators", [None, (",", ":")], ids=["spaced", "compact"])
def test_the_error_flag_is_found_in_either_json_spelling(
    home: Path, separators: tuple[str, str] | None
) -> None:
    """The raw-line prefilter looks for `"is_error": true` and `"is_error":true`."""
    lines = _transcript(_use("bad", path="C:/Vault/refused.md"), _result("bad", error=True))
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True)
    text = "".join(json.dumps(line, separators=separators) + "\n" for line in lines)
    (folder / f"{_sid(1)}.jsonl").write_bytes(text.encode("utf-8"))

    assert Catalog(home, VAULT).written_files([_sid(1)]).files == []


def test_a_write_with_no_result_yet_counts(home: Path) -> None:
    _put(home, _sid(1), _use("t1", path="C:/Vault/pending.md"))

    assert _listed(Catalog(home, VAULT).written_files([_sid(1)])) == [
        (_sid(1), "C:/Vault/pending.md", 1)
    ]


def test_sidechain_entries_are_skipped(home: Path) -> None:
    """A subagent's writes are not the chat's own; neither are its results."""
    _put(
        home,
        _sid(1),
        _use("side", path="C:/Vault/sub.md", sidechain=True),
        _use("main", path="C:/Vault/main.md", n=2),
        # A sidechain result must not cancel a main call that reuses the id.
        _result("main", error=True, sidechain=True),
    )

    assert _listed(Catalog(home, VAULT).written_files([_sid(1)])) == [
        (_sid(1), "C:/Vault/main.md", 1)
    ]


def test_a_tool_use_id_counts_once_across_the_scan(home: Path) -> None:
    """A resumed or forked chat copies its parent's entries: the same call is not two writes."""
    _put(
        home,
        _sid(1),
        _use("same", path="C:/Vault/a.md", n=1),
        _use("same", path="C:/Vault/a.md", n=2),
        _use("other", path="C:/Vault/a.md", n=3),
    )
    _put(home, _sid(2), _use("same", path="C:/Vault/a.md", n=4), _use("new", path="C:/Vault/b.md"))

    scan = Catalog(home, VAULT).written_files([_sid(1), _sid(2)])

    assert _listed(scan) == [(_sid(1), "C:/Vault/a.md", 2), (_sid(2), "C:/Vault/b.md", 1)]


def test_writes_fold_per_session_and_path_with_the_newest_time(home: Path) -> None:
    _put(
        home,
        _sid(1),
        _use("t1", path="C:/Vault/a.md", n=5),
        _use("t2", path="C:/Vault/a.md", n=9),
        _use("t3", path="C:/Vault/a.md", n=2),
        _use("t4", path="C:/Vault/b.md", n=3),
    )
    _put(home, _sid(2), _use("t5", path="C:/Vault/a.md", n=20))

    scan = Catalog(home, VAULT).written_files([_sid(1), _sid(2)])

    rows = {(f.session_id, f.path): (f.at, f.writes) for f in scan.files}
    assert rows == {
        (_sid(1), "C:/Vault/a.md"): (_stamp(9), 3),
        (_sid(1), "C:/Vault/b.md"): (_stamp(3), 1),
        (_sid(2), "C:/Vault/a.md"): (_stamp(20), 1),
    }


def test_a_timestamp_is_normalised_and_a_bad_one_skips_only_its_write(home: Path) -> None:
    _put(
        home,
        _sid(1),
        _use("t1", path="C:/Vault/jp.md", stamp="2026-12-01T19:00:01.5+09:00"),
        _use("t2", path="C:/Vault/naive.md", stamp="2026-12-01T10:00:01"),
        _use("t3", path="C:/Vault/junk.md", stamp="yesterday"),
        _use("t4", path="C:/Vault/kept.md", n=4),
        {**_use("t5", path="C:/Vault/none.md"), "timestamp": None},
    )

    scan = Catalog(home, VAULT).written_files([_sid(1)])

    assert {f.path: f.at for f in scan.files} == {
        "C:/Vault/jp.md": "2026-12-01T10:00:01.500Z",
        "C:/Vault/kept.md": _stamp(4),
    }
    assert all(len(f.at) == 24 for f in scan.files)


def test_a_path_outside_the_bound_skips_its_write(home: Path) -> None:
    _put(
        home,
        _sid(1),
        _use("t1", path="C:/Vault/" + "x" * 600),
        _use("t2", path="C:/Vault/new\nline.md"),
        _use("t3", path=""),
        _use("t4", path="C:/Vault/" + "あ" * 400),  # 409 characters, 1209 bytes: inside
        _use("t5", path="/" + "あ" * 511),  # 512 characters, 1534 bytes: inside
        _use("t6", path="/" + "あ" * 512),  # 513 characters: over the character bound
        _use("t7", path=None),
        _use("t8", path="C:/Vault/ok.md"),
    )

    paths = [f.path for f in Catalog(home, VAULT).written_files([_sid(1)]).files]

    assert paths == ["C:/Vault/" + "あ" * 400, "/" + "あ" * 511, "C:/Vault/ok.md"]


def test_a_path_with_a_lone_surrogate_has_no_utf8_form_and_is_skipped(home: Path) -> None:
    """JSON can carry a lone surrogate (a JS string cut mid-pair); it cannot be listed as text."""
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True)
    lines = _transcript(
        _use("t1", path="C:/Vault/bad-\ud83d.md"), _use("t2", path="C:/Vault/ok.md")
    )
    # ensure_ascii keeps the surrogate escaped, so the file itself is valid UTF-8.
    text = "".join(json.dumps(line) + "\n" for line in lines)
    (folder / f"{_sid(1)}.jsonl").write_bytes(text.encode("utf-8"))

    assert [f.path for f in Catalog(home, VAULT).written_files([_sid(1)]).files] == [
        "C:/Vault/ok.md"
    ]


def test_corrupt_and_odd_lines_are_skipped(home: Path) -> None:
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True)
    good = _transcript(_use("t1", path="C:/Vault/ok.md"))[0]
    stamp = _stamp(1).encode()
    raw = (
        b'{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","id":"x"\n'
        + b'["tool_use","Write"]\n'
        + b'{"type":"assistant","message":{"content":"tool_use Write"}}\n'
        + b'{"type":"assistant","message":{"content":[{"type":"tool_use","name":["Write"],'
        + b'"id":"l","input":{"file_path":"C:/Vault/listname.md"}}]},"timestamp":"'
        + stamp
        + b'"}\n'
        + b'{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write",'
        + b'"id":7,"input":{"file_path":"C:/Vault/noid.md"}}]},"timestamp":"'
        + stamp
        + b'"}\n'
        + b'{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write",'
        + b'"id":"i","input":"C:/Vault/notdict.md"}]},"timestamp":"'
        + stamp
        + b'"}\n'
        + b"\xff\xfe not json\n"
        + json.dumps(good).encode("utf-8")
        + b"\r\n"
    )
    (folder / f"{_sid(1)}.jsonl").write_bytes(raw)

    scan = Catalog(home, VAULT).written_files([_sid(1)])

    assert [f.path for f in scan.files] == ["C:/Vault/ok.md"]
    assert (scan.state, scan.reason) == ("ready", "")


def test_a_recorded_root_reads_that_projects_transcript_and_is_one_snapshot(home: Path) -> None:
    _put(home, _sid(1), _use("t1", path="C:/Vault/a.md"))
    _put(home, _sid(2), _use("t2", path="C:/Code/app/src/main.py"), root=OTHER)
    roots = Roots({_sid(2): OTHER})
    catalog = Catalog(home, VAULT)
    catalog.bind_roots(roots)

    scan = catalog.written_files([_sid(1), _sid(2)])

    assert [(f.session_id, f.root) for f in scan.files] == [(_sid(1), None), (_sid(2), OTHER)]
    assert roots.snapshots == 1


def test_a_failing_roots_lookup_reads_the_vault_and_says_read_failed(home: Path) -> None:
    """The listing's rule (`list_sessions`): a lookup that fails cannot say which chats ran in
    other folders, so `ready` would present their writes as none. The vault's chats are still
    read, and the answer says a chat may be missing."""
    _put(home, _sid(1), _use("t1", path="C:/Vault/a.md"))
    _put(home, _sid(2), _use("t2", path="C:/Code/app/src/main.py"), root=OTHER)
    catalog = Catalog(home, VAULT)
    catalog.bind_roots(BrokenRoots({_sid(2): OTHER}))

    scan = catalog.written_files([_sid(1), _sid(2)])

    assert _listed(scan) == [(_sid(1), "C:/Vault/a.md", 1)]
    assert (scan.state, scan.reason) == ("partial", "read_failed")
    assert (scan.scanned, scan.total) == (1, 2)


def test_ids_are_deduplicated_in_order_and_non_uuids_are_not_counted(home: Path) -> None:
    _put(home, _sid(1), _use("t1", path="C:/Vault/a.md"))
    _put(home, _sid(2), _use("t2", path="C:/Vault/b.md"))

    scan = Catalog(home, VAULT).written_files([_sid(2), "not-a-uuid", _sid(1), _sid(2), "../x"])

    assert [f.session_id for f in scan.files] == [_sid(2), _sid(1)]
    assert (scan.scanned, scan.total) == (2, 2)
    empty = Catalog(home, VAULT).written_files([])
    assert (empty.files, empty.state, empty.scanned, empty.total) == ([], "ready", 0, 0)


# --- AC-4: budgets and unread chats --------------------------------------------------------------


def _three(home: Path) -> list[str]:
    ids = [_sid(1), _sid(2), _sid(3)]
    for n, sid in enumerate(ids, start=1):
        _put(home, sid, _use(f"t{n}", path=f"C:/Vault/{n}.md"))
    return ids


def test_a_superseded_scan_stops_between_chats_and_answers_no_files(home: Path) -> None:
    ids = _three(home)
    flags = iter([False, True, True])

    scan = Catalog(home, VAULT).written_files(ids, cancelled=lambda: next(flags))

    assert (scan.state, scan.reason) == ("partial", "cancelled")
    assert scan.files == []
    assert (scan.scanned, scan.total) == (1, 3)


def test_the_deadline_stops_the_scan_between_chats(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = _three(home)
    monkeypatch.setattr(catalog_module, "SEARCH_DEADLINE_S", 0.05)

    scan = Catalog(home, VAULT).written_files(ids, clock=_ticking(0.03))

    assert (scan.state, scan.reason) == ("partial", "time_budget")
    assert [f.path for f in scan.files] == ["C:/Vault/1.md"]  # what it read still reaches them
    assert (scan.scanned, scan.total) == (1, 3)


def test_the_byte_budget_stops_the_scan_between_chats(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = _three(home)
    biggest = max(p.stat().st_size for p in project_dir(home, VAULT).glob("*.jsonl"))
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", biggest + 1)

    scan = Catalog(home, VAULT).written_files(ids)

    assert (scan.state, scan.reason) == ("partial", "scan_budget")
    assert [f.path for f in scan.files] == ["C:/Vault/1.md"]
    assert (scan.scanned, scan.total) == (1, 3)


def test_the_budgets_are_checked_in_the_searchs_order(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """cancelled, then the deadline, then the byte budget."""
    ids = _three(home)
    monkeypatch.setattr(catalog_module, "SEARCH_DEADLINE_S", 0.05)
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", 1)

    due = Catalog(home, VAULT).written_files(ids, clock=_ticking(0.05))
    assert (due.reason, due.scanned, due.files) == ("time_budget", 0, [])

    both = Catalog(home, VAULT).written_files(ids, cancelled=lambda: True, clock=_ticking(0.05))
    assert (both.reason, both.scanned, both.files) == ("cancelled", 0, [])

    monkeypatch.undo()
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", 1)
    only_bytes = Catalog(home, VAULT).written_files(ids)
    assert (only_bytes.reason, only_bytes.scanned, only_bytes.files) == ("scan_budget", 0, [])


def test_an_oversized_transcript_is_read_from_its_newest_window(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", 4_000)
    monkeypatch.setattr(catalog_module, "TAIL_WINDOW_BYTES", 2_500)
    paths = [f"C:/Vault/note-{n:02d}.md" for n in range(30)]
    entries = [_use(f"t{n}", path=p, n=n) for n, p in enumerate(paths)]
    written = _put(home, _sid(1), *entries)
    assert written.stat().st_size > 4_000

    scan = Catalog(home, VAULT).written_files([_sid(1)])

    listed = [f.path for f in scan.files]
    assert (scan.state, scan.reason) == ("partial", "file_budget")
    assert (scan.scanned, scan.total) == (1, 1)
    assert 0 < len(listed) < len(paths)
    assert listed == paths[-len(listed) :]  # the newest writes, whole entries only
    assert paths[0] not in listed and paths[-1] in listed


def test_a_missing_transcript_is_skipped_and_is_not_a_read_failure(home: Path) -> None:
    _put(home, _sid(1), _use("t1", path="C:/Vault/a.md"))

    scan = Catalog(home, VAULT).written_files([_sid(2), _sid(1)])

    assert (scan.state, scan.reason) == ("ready", "")
    assert [f.path for f in scan.files] == ["C:/Vault/a.md"]
    assert (scan.scanned, scan.total) == (1, 2)


def test_an_unreadable_chat_drops_its_rows_and_says_read_failed(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = _three(home)
    stat = catalog_module._stat_for_read  # noqa: SLF001
    locked = project_dir(home, VAULT) / f"{ids[0]}.jsonl"
    window = catalog_module._window  # noqa: SLF001

    def deny_stat(path: Path) -> Any:
        return "unreadable" if path == locked else stat(path)

    monkeypatch.setattr(catalog_module, "_stat_for_read", deny_stat)
    stat_failed = Catalog(home, VAULT).written_files(ids)
    assert (stat_failed.state, stat_failed.reason) == ("partial", "read_failed")
    assert [f.session_id for f in stat_failed.files] == ids[1:]
    assert (stat_failed.scanned, stat_failed.total) == (2, 3)
    monkeypatch.undo()

    def deny_read(path: Path, start: int, length: int, cancelled: Any = None) -> bytes:
        if path == locked:
            raise PermissionError(5, "denied")
        return window(path, start, length, cancelled)

    monkeypatch.setattr(catalog_module, "_window", deny_read)
    read_failed = Catalog(home, VAULT).written_files(ids)
    assert (read_failed.state, read_failed.reason) == ("partial", "read_failed")
    assert [f.session_id for f in read_failed.files] == ids[1:]
    assert (read_failed.scanned, read_failed.total) == (2, 3)


def _grow_on_read(
    monkeypatch: pytest.MonkeyPatch, growing: Path, *, times: int
) -> list[tuple[Path, int]]:
    """Append a newline to `growing` right after each of its first `times` reads, as a chat with
    a reply running does. Returns the log of every read of any transcript as (path, length)."""
    window = catalog_module._window  # noqa: SLF001
    reads: list[tuple[Path, int]] = []

    def grow_after_read(path: Path, start: int, length: int, cancelled: Any = None) -> bytes:
        reads.append((path, length))
        raw = window(path, start, length, cancelled)
        if path == growing and sum(1 for p, _ in reads if p == growing) <= times:
            with path.open("ab") as fh:
                fh.write(b"\n")
        return raw

    monkeypatch.setattr(catalog_module, "_window", grow_after_read)
    return reads


def test_a_chat_that_changes_during_its_first_read_is_read_again(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = _three(home)
    growing = project_dir(home, VAULT) / f"{ids[1]}.jsonl"
    first = growing.stat().st_size
    reads = _grow_on_read(monkeypatch, growing, times=1)

    scan = Catalog(home, VAULT).written_files(ids)

    assert (scan.state, scan.reason) == ("ready", "")
    assert [f.session_id for f in scan.files] == ids
    assert (scan.scanned, scan.total) == (3, 3)
    # Two reads of the changed chat, each of the size its own stat saw.
    assert [length for path, length in reads if path == growing] == [first, first + 1]


def test_a_chat_that_changes_during_every_attempt_contributes_nothing(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = _three(home)
    growing = project_dir(home, VAULT) / f"{ids[1]}.jsonl"
    reads = _grow_on_read(monkeypatch, growing, times=10)

    scan = Catalog(home, VAULT).written_files(ids)

    assert (scan.state, scan.reason) == ("partial", "read_failed")
    assert [f.session_id for f in scan.files] == [ids[0], ids[2]]
    assert (scan.scanned, scan.total) == (2, 3)
    assert sum(1 for path, _ in reads if path == growing) == catalog_module.READ_ATTEMPTS


def test_a_retry_is_charged_to_the_byte_budget(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ids = _three(home)
    folder = project_dir(home, VAULT)
    growing = folder / f"{ids[1]}.jsonl"
    spent = sum((folder / f"{sid}.jsonl").stat().st_size for sid in ids[:2])
    # The first reads of chats one and two fit; chat two's retry (one byte longer) would not.
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", spent + 1)
    reads = _grow_on_read(monkeypatch, growing, times=1)

    scan = Catalog(home, VAULT).written_files(ids[:2])

    assert (scan.state, scan.reason) == ("partial", "read_failed")
    assert [f.session_id for f in scan.files] == [ids[0]]
    assert (scan.scanned, scan.total) == (1, 2)
    assert sum(1 for path, _ in reads if path == growing) == 1  # no retry was read

    # A retry that was charged leaves the next chat nothing to be read with: the budget holds
    # chat one, chat two's first read and its retry (one byte longer), and not a byte more.
    reads.clear()
    first = (folder / f"{ids[0]}.jsonl").stat().st_size
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", first + 2 * growing.stat().st_size + 1)
    scan = Catalog(home, VAULT).written_files(ids)
    assert (scan.state, scan.reason) == ("partial", "scan_budget")
    assert [f.session_id for f in scan.files] == [ids[0], ids[1]]
    assert ids[2] not in {path.stem for path, _ in reads}


def test_a_retry_past_the_deadline_is_not_read(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ids = _three(home)
    growing = project_dir(home, VAULT) / f"{ids[0]}.jsonl"
    # The clock is read once between chats and once before the retry; the deadline falls between.
    monkeypatch.setattr(catalog_module, "SEARCH_DEADLINE_S", 0.05)
    reads = _grow_on_read(monkeypatch, growing, times=1)

    scan = Catalog(home, VAULT).written_files(ids, clock=_ticking(0.03))

    assert sum(1 for path, _ in reads if path == growing) == 1
    assert [f.session_id for f in scan.files] == []
    assert (scan.state, scan.reason) == ("partial", "time_budget")


def test_the_scan_holds_one_transcripts_bytes_at_a_time(home: Path) -> None:
    """The module docstring's rule for listing and search: one transcript's bytes at a time. The
    scan's traced peak is the file being read plus the one before it if that is still bound, so
    two files' worth means the previous chat's bytes outlived the call that read them.

    Measured on this scan: about 1.0 times one file when each read dies with its helper, 2.0 when
    the loop keeps the previous read bound. The bound of 1.5 sits halfway; the rest of the peak is
    a few KB of parsed lines, so neither side comes near it."""
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True)
    filler = (
        json.dumps({"type": "user", "message": {"role": "user", "content": "x" * 1000}}) + "\n"
    ).encode()
    body = filler * (3 * (1 << 20) // len(filler))
    ids = [_sid(n) for n in (1, 2, 3)]
    for sid in ids:
        (folder / f"{sid}.jsonl").write_bytes(body)
    catalog = Catalog(home, VAULT)

    tracemalloc.start()
    try:
        scan = catalog.written_files(ids)
        _current, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert (scan.state, scan.reason, scan.scanned) == ("ready", "", 3)
    assert peak < 1.5 * len(body)


def test_a_stop_reason_outranks_the_window_reason(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = _three(home)
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", 10)  # every chat is windowed
    monkeypatch.setattr(catalog_module, "TAIL_WINDOW_BYTES", 10_000)
    windowed = Catalog(home, VAULT).written_files(ids)
    assert windowed.reason == "file_budget"

    monkeypatch.setattr(catalog_module, "SEARCH_DEADLINE_S", 0.05)
    stopped = Catalog(home, VAULT).written_files(ids, clock=_ticking(0.03))
    assert stopped.reason == "time_budget"


# --- AC-5: isolation from the parse permit and the chain cache -----------------------------------


def test_a_scan_completes_while_the_parse_permit_is_held(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A history read that waits on the permit answers `busy` after PARSE_WAIT_S; the scan reads
    raw bytes and never asks for it."""
    _put(home, _sid(1), _use("t1", path="C:/Vault/a.md"))
    catalog = Catalog(home, VAULT)
    monkeypatch.setattr(catalog_module, "PARSE_WAIT_S", 0.05)
    assert catalog._parse_permit.acquire(blocking=False)  # noqa: SLF001
    try:
        # The permit really is taken: a chain read gives up.
        assert catalog.conversation_chain(_sid(1)).status == "busy"
        scan = catalog.written_files([_sid(1)])
    finally:
        catalog._parse_permit.release()  # noqa: SLF001

    assert _listed(scan) == [(_sid(1), "C:/Vault/a.md", 1)]
    assert (scan.state, scan.reason) == ("ready", "")


def test_a_scan_leaves_the_chain_cache_as_it_found_it(home: Path) -> None:
    for n in (1, 2, 3):
        _put(home, _sid(n), _use(f"t{n}", path=f"C:/Vault/{n}.md"))
    catalog = Catalog(home, VAULT)
    for n in (1, 2):  # two cached chains; the third chat is never read through the chain
        assert catalog.conversation_chain(_sid(n)).status == "complete"
    before = list(catalog._chain_cache.items())  # noqa: SLF001

    scan = catalog.written_files([_sid(1), _sid(2), _sid(3)])

    after = list(catalog._chain_cache.items())  # noqa: SLF001
    assert len(scan.files) == 3
    assert [key for key, _ in after] == [key for key, _ in before] == [_sid(1), _sid(2)]
    assert all(a is b for (_, a), (_, b) in zip(after, before, strict=True))
