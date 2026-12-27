"""Extra tests for the transcript reader, beside the frozen acceptance suite
(tests/acceptance/test_catalog_accept.py): edges its synthetic transcripts and the one real
golden don't happen to exercise — a broken parentUuid graph, real-world file quirks, and the
in-memory caches.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import logging
import os
import re
import sys
import threading
import time
import tracemalloc
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

import pytest

from viki_agent import catalog as catalog_module
from viki_agent import config, osfs
from viki_agent.catalog import (
    CHAIN_CACHE,
    PAGE_ENTRIES,
    Catalog,
    _build_chain,
    _read_entries,
    project_dir,
)
from viki_agent.conversations.continuation import Exchange, Gap, exchanges, quote
from viki_agent.conversations.conversation_search import ConversationSearch
from viki_agent.events import Event, SessionRow, history_item

VAULT = Path("C:/Vault")
SID = "aaaaaaaa-1111-4111-8111-111111111111"
# Bounds a wait on an event that normally fires within milliseconds; never real work.
HANG_GUARD_S = 30


def _ts(n: int) -> str:
    return f"2026-09-11T00:00:{n:02d}.000Z"


def _uuid(n: int) -> str:
    """A canonical entry uuid. The reader treats anything else as missing, so tests that care
    what it logs or caches need the real shape."""
    return f"{n:08x}-1111-4111-8111-111111111111"


def _prompts(events: list[Event]) -> list[str]:
    return [e.text for e in events if e.TYPE == "user.message"]  # type: ignore[attr-defined]


def _user(uuid: str, parent: str | None, text: str, n: int, **extra: Any) -> dict[str, Any]:
    return {
        "type": "user",
        "uuid": uuid,
        "parentUuid": parent,
        "isSidechain": False,
        "entrypoint": "cli",  # a MAIN_ENTRYPOINTS value, so rows aren't "other" and get searched
        "timestamp": _ts(n),
        "message": {"role": "user", "content": text},
        **extra,
    }


def _assistant(uuid: str, parent: str | None, text: str, n: int, **extra: Any) -> dict[str, Any]:
    return {
        "type": "assistant",
        "uuid": uuid,
        "parentUuid": parent,
        "isSidechain": False,
        "entrypoint": "cli",
        "timestamp": _ts(n),
        "message": {"id": uuid, "role": "assistant", "content": [{"type": "text", "text": text}]},
        **extra,
    }


def _compact(uuid: str, logical_parent: str | None, n: int) -> dict[str, Any]:
    return {
        "type": "system",
        "uuid": uuid,
        "parentUuid": None,
        "isSidechain": False,
        "subtype": "compact_boundary",
        "timestamp": _ts(n),
        "logicalParentUuid": logical_parent,
        "compactMetadata": {"trigger": "auto", "preTokens": 1000},
    }


def _summary(uuid: str, parent: str, n: int) -> dict[str, Any]:
    return {
        "type": "user",
        "uuid": uuid,
        "parentUuid": parent,
        "isSidechain": False,
        "isCompactSummary": True,
        "timestamp": _ts(n),
        "message": {"role": "user", "content": "summary"},
    }


def _write(folder: Path, session_id: str, lines: list[dict[str, Any]]) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{session_id}.jsonl"
    text = "".join(json.dumps(line, ensure_ascii=False) + "\n" for line in lines)
    path.write_bytes(text.encode("utf-8"))
    return path


def test_a_parentuuid_cycle_does_not_hang_and_is_ignored() -> None:
    z = {"type": "progress", "uuid": "z", "parentUuid": "p", "isSidechain": False}
    p = {"type": "progress", "uuid": "p", "parentUuid": "q", "isSidechain": False}
    q = {"type": "progress", "uuid": "q", "parentUuid": "p", "isSidechain": False}
    r = _user("r", None, "hello", 1)
    s = _assistant("s", "r", "hi", 2)
    # z's walk-up loops p <-> q forever without reaching a user/assistant entry; it must give up
    # (via the "stop at a uuid seen before" rule) rather than hang, leaving the real r->s chain.
    chain = _build_chain([z, p, q, r, s])
    assert [e["uuid"] for e in chain] == ["r", "s"]


def test_history_reaches_back_across_two_compactions(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1, a1 = _user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2)
    c1, sum1 = _compact("c1", "a1", 3), _summary("sum1", "c1", 4)
    u2, a2 = _user("u2", "sum1", "two", 5), _assistant("a2", "u2", "ans2", 6)
    c2, sum2 = _compact("c2", "a2", 7), _summary("sum2", "c2", 8)
    u3, a3 = _user("u3", "sum2", "three", 9), _assistant("a3", "u3", "ans3", 10)
    _write(folder, SID, [u1, a1, c1, sum1, u2, a2, c2, sum2, u3, a3])

    page = Catalog(home, VAULT).history(SID)

    types = [e.TYPE for e in page.events]
    assert types == [
        "user.message",
        "text.done",
        "compacted",
        "user.message",
        "text.done",
        "compacted",
        "user.message",
        "text.done",
    ]
    prompts = [e.text for e in page.events if e.TYPE == "user.message"]  # type: ignore[attr-defined]
    assert prompts == ["one", "two", "three"]


@pytest.mark.parametrize("recorded", [True, False])
def test_a_compact_boundary_that_names_an_unwritten_entry_keeps_the_older_part(
    recorded: bool,
) -> None:
    u1 = _user("u1", None, "first", 1)
    a1 = _assistant("a1", "u1", "answer", 2)
    late = _user("late", "a1", "sent while it compacted", 3)
    side = _user("side", None, "a side agent's", 4, isSidechain=True)
    c1 = _compact("c1", "never-written", 5)
    if recorded:
        c1["compactMetadata"] = {"trigger": "auto", "preservedSegment": {"tailUuid": "a1"}}
    sum1 = _summary("sum1", "c1", 6)
    u2 = _user("u2", "sum1", "next", 7)
    a2 = _assistant("a2", "u2", "answer", 8)

    chain = _build_chain([u1, a1, late, side, c1, sum1, u2, a2])

    before = ["u1", "a1"] if recorded else ["u1", "a1", "late"]
    assert [e["uuid"] for e in chain] == [*before, "c1", "sum1", "u2", "a2"]


def test_entries_written_a_second_time_do_not_cut_the_chat() -> None:
    a1 = _assistant("a1", "u1", "one", 2)
    c1, c2, c3 = _compact("c1", "a1", 3), _compact("c2", "a1", 6), _compact("c3", "a2", 8)
    entries = [
        _user("u1", None, "first", 1),
        a1,
        c1,
        _user("u2", "c1", "second", 4),
        _assistant("a2", "u2", "two", 5),
        c2,
        {**a1, "parentUuid": "c2"},
        c3,
        _user("u3", "c3", "third", 9),
        _assistant("a3", "u3", "three", 10),
    ]
    chain = [entry["uuid"] for entry in _build_chain(entries)]
    assert chain == ["u1", "a1", "c1", "u2", "a2", "c3", "u3", "a3"]


def test_a_command_s_answer_at_the_end_of_a_chat_is_on_the_chain_and_found(tmp_path: Path) -> None:
    asked = _user("u1", None, "<command-name>/context</command-name>", 1)
    answer = {
        "type": "system",
        "subtype": "local_command",
        "uuid": "s1",
        "parentUuid": "u1",
        "content": "<local-command-stdout>12%</local-command-stdout>",
    }
    assert [entry["uuid"] for entry in _build_chain([asked, answer])] == ["u1", "s1"]
    home = tmp_path / "home"
    _write(project_dir(home, VAULT), SID, [asked, answer])
    [hit] = Catalog(home, VAULT).search("12%")
    assert (hit.role, hit.snippet) == ("assistant", "12%")


def test_a_fork_does_not_count_as_a_chat_the_user_started(tmp_path: Path) -> None:
    home = tmp_path / "home"
    ids = [f"00000000-0000-4000-8000-00000000000{n}" for n in range(3)]
    for session_id, via in zip(ids, (None, "fork", "compact"), strict=True):
        source = {"type": "claude_code_session", "id": ids[0], "via": via}
        origin = {"type": "derived-from", "sessions": [source]}
        lines = [_user("u1", None, "hello", 1), _assistant("a1", "u1", "hi", 2)]
        _write(project_dir(home, VAULT), session_id, [*([origin] if via else []), *lines])
    rows = {row.session_id: row.automatic for row in Catalog(home, VAULT).sessions()}
    assert [rows[session_id] for session_id in ids] == [False, True, False]


def test_an_entry_whose_parent_was_lost_follows_the_one_written_before_it() -> None:
    u1 = _user("u1", None, "first", 1)
    a1 = _assistant("a1", "u1", "answer", 2)
    u2 = _user("u2", "lost-in-a-crash", "next", 3)
    a2 = _assistant("a2", "u2", "answer", 4)
    assert [e["uuid"] for e in _build_chain([u1, a1, u2, a2])] == ["u1", "a1", "u2", "a2"]
    # A tail window starts at such an entry: nothing is before it.
    assert [e["uuid"] for e in _build_chain([u2, a2])] == ["u2", "a2"]


def _call(uuid: str, parent: str, call_id: str, n: int, reply: str = "msg") -> dict[str, Any]:
    """One tool call of the reply `reply`: the CLI writes an entry per call."""
    block = {"type": "tool_use", "id": call_id, "name": "Read", "input": {}}
    message = {"id": reply, "role": "assistant", "content": [block]}
    return _assistant(uuid, parent, "", n, message=message)


def _result(uuid: str, parent: str, call_id: str, n: int, **extra: Any) -> dict[str, Any]:
    block = {"type": "tool_result", "tool_use_id": call_id, "content": f"output of {call_id}"}
    return _user(uuid, parent, "", n, message={"role": "user", "content": [block]}, **extra)


@pytest.mark.parametrize(
    ("continued_from", "order"),
    [
        ("r2", ["t1", "t2", "t1", "t2"]),  # the second call's branch: the first result was lost
        ("r1", ["t1", "t2", "t2", "t1"]),  # the first call's: the second call and its result were
    ],
)
def test_history_keeps_every_parallel_tool_call_and_its_result(
    tmp_path: Path, continued_from: str, order: list[str]
) -> None:
    home = tmp_path / "home"
    lines = [
        _user("u1", None, "read both", 1),
        _call("a1", "u1", "t1", 2),
        _call("a2", "a1", "t2", 3),
        _result("r1", "a1", "t1", 4),
        _result("r2", "a2", "t2", 5),
        _assistant("a3", continued_from, "both read", 6),
    ]
    _write(project_dir(home, VAULT), SID, lines)

    page = Catalog(home, VAULT).history(SID)

    steps = [e for e in page.events if e.TYPE.startswith("tool.")]
    assert [e.block_id for e in steps] == order  # type: ignore[attr-defined]
    assert sum(e.TYPE == "tool.done" for e in steps) == 2
    assert [page.events[0].TYPE, page.events[-1].TYPE] == ["user.message", "text.done"]


def test_a_rewound_branch_s_parallel_calls_stay_out_of_the_chain() -> None:
    kept = [_user("u1", None, "first", 1), _call("a1", "u1", "t1", 2), _result("r1", "a1", "t1", 3)]
    rewound = [
        _user("u2", "r1", "edited away", 4),
        _call("b1", "u2", "t2", 5, reply="old"),
        _call("b2", "b1", "t3", 6, reply="old"),
        _result("s1", "b1", "t2", 7),
        _result("s2", "b2", "t3", 8),
    ]
    now = [_user("u3", "r1", "instead", 9), _assistant("a3", "u3", "done", 10)]

    chain = _build_chain([*kept, *rewound, *now])

    assert [e["uuid"] for e in chain] == ["u1", "a1", "r1", "u3", "a3"]


def test_a_result_under_another_reply_is_placed_only_for_a_call_nothing_answers() -> None:
    first = [_user("u1", None, "go", 1), _call("a1", "u1", "t1", 2), _call("a2", "a1", "t2", 3)]
    # `stray` answers t1 but hangs under a reply that is not on the chain; `repeat` answers t2,
    # which the chain already answers; `other` is a subagent's, so it cannot answer t1.
    beside = [
        _call("x", "u1", "t9", 4, reply="other"),
        _result("other", "x", "t1", 5, agentId="sub"),
        _result("stray", "x", "t1", 6),
        _result("repeat", "x", "t2", 7),
    ]
    then = [_result("r2", "a2", "t2", 8), _assistant("a3", "r2", "done", 9)]

    chain = _build_chain([*first, *beside, *then])

    assert [e["uuid"] for e in chain] == ["u1", "a1", "a2", "stray", "r2", "a3"]


def test_crlf_line_endings_are_read(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True, exist_ok=True)
    u1, a1 = _user("u1", None, "hello crlf", 1), _assistant("a1", "u1", "hi back", 2)
    text = "\r\n".join(json.dumps(e, ensure_ascii=False) for e in (u1, a1)) + "\r\n"
    (folder / f"{SID}.jsonl").write_bytes(text.encode("utf-8"))

    page = Catalog(home, VAULT).history(SID)

    prompts = [e.text for e in page.events if e.TYPE == "user.message"]  # type: ignore[attr-defined]
    assert prompts == ["hello crlf"]


def test_invalid_utf8_bytes_are_replaced_not_fatal(tmp_path: Path) -> None:
    path = tmp_path / "t.jsonl"
    u1 = _user("u1", None, "bad byte here", 1)
    raw = json.dumps(u1, ensure_ascii=False).encode("utf-8")
    marker = b"bad byte here"
    idx = raw.index(marker)
    raw = raw[: idx + 3] + b"\xff" + raw[idx + 3 :]  # an invalid UTF-8 byte inside the text
    path.write_bytes(raw + b"\n")

    entries = _read_entries(path)

    assert len(entries) == 1
    assert "\ufffd" in entries[0]["message"]["content"]


def test_modified_falls_back_to_mtime_when_the_file_has_no_timestamps(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True, exist_ok=True)
    entry = {
        "type": "user",
        "uuid": "u1",
        "parentUuid": None,
        "isSidechain": False,
        "message": {"role": "user", "content": "no timestamp here"},
    }
    path = folder / f"{SID}.jsonl"
    path.write_text(json.dumps(entry, ensure_ascii=False) + "\n", encoding="utf-8")

    rows = Catalog(home, VAULT).sessions()

    assert len(rows) == 1
    assert rows[0].modified.endswith("Z")
    parsed = datetime.fromisoformat(rows[0].modified.replace("Z", "+00:00"))
    actual_mtime = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
    assert abs((parsed - actual_mtime).total_seconds()) < 1.0


def test_search_query_with_regex_and_json_special_characters(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1 = _user("u1", None, "cost is $5 (approx.) [ok]? see a.b*c+d", 1)
    a1 = _assistant("a1", "u1", "noted", 2)
    _write(folder, SID, [u1, a1])
    catalog = Catalog(home, VAULT)

    hits = catalog.search("$5 (approx.) [ok]?")

    # the title falls back to the first prompt here, so it matches too (title, then user)
    assert [h.role for h in hits] == ["title", "user"]
    assert all("$5" in h.snippet for h in hits)
    # literal regex/JSON metacharacters (unbalanced bracket, backslash) must never raise, since
    # matching is plain byte containment, never re.
    assert catalog.search("[unclosed(.*+?^${}\\") == []


def test_search_matches_backslash_paths_and_quoted_phrases(tmp_path: Path) -> None:
    # the query text lives in a second turn, never in the title (which falls back to the first
    # prompt, "hello") — so a hit can only come from the raw-line prefilter over transcript text.
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1, a1 = _user("u1", None, "hello", 1), _assistant("a1", "u1", "hi", 2)
    quoted = 'open C:\\Users\\x\\notes.md and say "hello there"'
    u2, a2 = _user("u2", "a1", quoted, 3), _assistant("a2", "u2", "ok", 4)
    _write(folder, SID, [u1, a1, u2, a2])
    catalog = Catalog(home, VAULT)

    # a Windows path (contains a backslash) and a quoted phrase (contains double quotes): both
    # are stored JSON-escaped (`\\` and `\"`) in the raw JSONL, unlike the plain query text.
    for query in ("C:\\Users", '"hello there"', "hello there"):
        found = catalog.search(query)
        assert [h.role for h in found] == ["user"], query
        assert found[0].session_id == SID


def test_search_allows_a_single_cjk_character_but_not_a_single_ascii_one(tmp_path: Path) -> None:
    # The 2-character floor exists to filter 1-letter Latin noise; a lone CJK character is
    # already a selective query (as opposed to "x"), so it must not be held to the same floor.
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1 = _user("u1", None, "図書館の予約をしたい", 1)
    a1 = _assistant("a1", "u1", "noted", 2)
    _write(folder, SID, [u1, a1])
    catalog = Catalog(home, VAULT)

    assert [h.role for h in catalog.search("図")] == ["title", "user"]
    assert catalog.search("x") == []


def test_a_lone_surrogate_in_text_or_query_does_not_break_search(tmp_path: Path) -> None:
    # JSON.stringify writes "\ud83d" for a JS string cut mid-pair; json.loads gives it back as a
    # lone surrogate, which has no UTF-8 form.
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True)
    u1, a1 = _user("u1", None, "hello", 1), _assistant("a1", "u1", "hi", 2)
    u2 = _user("u2", "a1", "cut emoji \ud83d here", 3)
    lines = "".join(json.dumps(e) + "\n" for e in (u1, a1, u2))  # ASCII: the surrogate escaped
    (folder / f"{SID}.jsonl").write_text(lines, encoding="utf-8")
    catalog = Catalog(home, VAULT)

    assert [h.role for h in catalog.search("emoji")] == ["user"]
    assert catalog.search("\ud83d emoji") == []


def test_a_query_with_no_ascii_letter_still_matches_a_line_full_of_capitals(
    tmp_path: Path,
) -> None:
    """The line scan skips lowercasing each line when neither form it looks for holds an ASCII
    letter — a full second copy of a file that can be hundreds of MB, saved on every query
    written in a script without one. It is only sound because `.lower()` folds A-Z and nothing
    else, so a line of capitals must still match a query that has none, and an ASCII query must
    still fold."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1, a1 = _user("u1", None, "hello", 1), _assistant("a1", "u1", "hi", 2)
    u2 = _user("u2", "a1", "QRS の 天気予報 XYZ の話", 3)
    a2 = _assistant("a2", "u2", "OK", 4)
    _write(folder, SID, [u1, a1, u2, a2])
    reader = Catalog(home, VAULT)

    assert [h.role for h in reader.search("天気予報")] == ["user"]  # no fold: matched raw
    assert [h.role for h in reader.search("QRS")] == ["user"]  # folded: matched lowercased
    assert [h.role for h in reader.search("qrs")] == ["user"]


@pytest.mark.parametrize(
    ("text", "query"),
    [
        ("これでどう？ いいかな", "どう？"),
        ("これでどう？ いいかな", "どう?"),
        ("（仮）の案です", "（仮）"),
        ("これでいこう！", "これでいこう！"),
        ("ｻｰﾊﾞｰを再起動", "ｻｰﾊﾞｰ"),
        ("それは…", "…"),
        ("Grepで探して", "ＧＲＥＰで"),
        ("第１０回の記録", "第１０回"),
        ("ＧＲＥＰ の結果", "ＧＲＥＰ"),
        ("École fermée", "École"),
        ("École fermée", "école"),
        ("Über uns", "über"),
        ("Привет, мир", "привет"),
        ("ПРИВЕТ", "Привет"),
        ("Hauptstraße 5", "Hauptstraße"),
        ("two words here", "two   words"),
        ("two  words here", "two words"),
    ],
)
def test_search_finds_text_in_the_spelling_it_was_written_in(
    tmp_path: Path, text: str, query: str
) -> None:
    home = tmp_path / "home"
    lines = [_user("u1", None, "hello", 1), _assistant("a1", "u1", f"{text} end", 2)]
    _write(project_dir(home, VAULT), SID, lines)
    catalog = Catalog(home, VAULT)

    (body,) = catalog.run_search(query).hits
    (title, _) = catalog.run_search(query, titles={SID: text}).hits

    assert body.role == "assistant" and body.snippet == " ".join(f"{text} end".split())
    assert title.role == "title" and title.snippet == text


def test_a_search_snippet_is_cut_around_the_match_in_the_original_text(tmp_path: Path) -> None:
    """Each "㌔" folds to two characters, so a place taken from the folded text lies too far on."""
    home = tmp_path / "home"
    reply = "㌔" * 400 + "目印？" + "後" * 400
    lines = [_user("u1", None, "hello", 1), _assistant("a1", "u1", reply, 2)]
    _write(project_dir(home, VAULT), SID, lines)

    (found,) = Catalog(home, VAULT).search("目印?")

    assert "㌔目印？後" in found.snippet and len(found.snippet) <= 120


def test_many_matching_titles_leave_room_for_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(catalog_module, "SEARCH_LIMIT", 4)
    home = tmp_path / "home"
    ids = [f"00000000-0000-4000-8000-00000000000{n}" for n in range(6)]
    for n, session_id in enumerate(ids):
        lines = [_user("u1", None, "hello", n), _assistant("a1", "u1", "needle", n + 1)]
        _write(project_dir(home, VAULT), session_id, lines)
    result = Catalog(home, VAULT).run_search("needle", titles=dict.fromkeys(ids, "The needle"))
    assert [hit.role for hit in result.hits] == ["title", "assistant"] * 2
    assert (result.scanned, result.reason) == (2, "hit_limit")


def test_an_old_chat_is_found_by_title_when_the_time_ends_before_its_file(tmp_path: Path) -> None:
    home = tmp_path / "home"
    ids = [f"00000000-0000-4000-8000-00000000000{n}" for n in range(3)]
    for n, session_id in enumerate(ids):
        lines = [_user("u1", None, "hello", n), _assistant("a1", "u1", "needle", n + 1)]
        path = _write(project_dir(home, VAULT), session_id, lines)
        os.utime(path, (1_700_000_000 + n, 1_700_000_000 + n))
    reader = Catalog(home, VAULT)
    reader.list_sessions()
    now = [0.0]

    def read_slowly(*args: Any, **kwargs: Any) -> Any:
        now[0] += 10.0
        return search(*args, **kwargs)

    search = reader._search_transcript
    reader._search_transcript = read_slowly  # type: ignore[method-assign]
    result = reader.run_search("needle", clock=lambda: now[0], titles={ids[0]: "The needle"})

    assert [(hit.session_id, hit.role) for hit in result.hits][-1] == (ids[0], "title")
    assert (result.scanned, result.total, result.reason) == (1, 3, "time_budget")


def test_a_chat_that_folds_too_slowly_ends_the_search_and_keeps_its_title(tmp_path: Path) -> None:
    home = tmp_path / "home"
    lines = [_user("u1", None, "hello", 1), _assistant("a1", "u1", "needle " + "ﷺ" * 9000, 2)]
    _write(project_dir(home, VAULT), SID, lines)
    reader = Catalog(home, VAULT)
    reader.list_sessions()
    half_seconds, checks = itertools.count(), itertools.count()
    query = "needle ﷺ x"

    slow = reader.run_search(
        query, clock=lambda: next(half_seconds) / 2, titles={SID: "needle ﷺ x"}
    )
    dropped = reader.run_search(query, cancelled=lambda: next(checks) > 1)

    assert ([hit.role for hit in slow.hits], slow.reason) == (["title"], "time_budget")
    assert (dropped.hits, dropped.reason) == ([], "cancelled")


def test_a_bare_command_is_the_first_prompt_as_typed(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    daily = "<command-message>daily</command-message>\n<command-name>/daily</command-name>\n"
    u1 = _user("u1", None, daily + "<command-args></command-args>", 1)
    a1 = _assistant("a1", "u1", "done", 2)
    u2, a2 = _user("u2", "a1", "what next?", 3), _assistant("a2", "u2", "this", 4)
    _write(folder, SID, [u1, a1, u2, a2])

    [row] = Catalog(home, VAULT).sessions()

    assert (row.first_prompt, row.title) == ("/daily", "/daily")


def test_a_chat_that_began_with_blanks_is_listed_by_its_next_message(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    first, answer = _user("u1", None, " ", 1), _assistant("a1", "u1", "A chart.", 2)
    _write(folder, SID, [first, answer, _user("u2", "a1", "what is this chart?", 3)])

    [row] = Catalog(home, VAULT).sessions()

    assert row.title == "what is this chart?"


@pytest.mark.parametrize("query", ["/research", "tide", "/research tide"])
def test_a_slash_command_is_found_by_its_name_and_its_words(tmp_path: Path, query: str) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    named = "<command-message>research</command-message>\n<command-name>/research</command-name>\n"
    command = _user(_uuid(3), _uuid(2), named + "<command-args>tide tables</command-args>", 3)
    lines = [
        _user(_uuid(1), None, "hello", 1),
        _assistant(_uuid(2), _uuid(1), "hi", 2),
        command,
        _assistant(_uuid(4), _uuid(3), "done", 4),
    ]
    _write(folder, SID, lines)
    assert [hit.role for hit in Catalog(home, VAULT).search(query)] == ["user"]
    in_chat = ConversationSearch(Catalog(home, VAULT), lambda session: (session, None))
    assert len(in_chat.search(SID, query)["hits"]) == 1


def test_the_last_cli_version_is_the_newest_entry_that_names_one(tmp_path: Path) -> None:
    home, vault = tmp_path / "home", tmp_path / "vault"
    catalog = Catalog(home, vault)
    assert catalog.last_cli_version(SID) is None
    folder = project_dir(home, vault)
    _write(folder, SID, [_user(_uuid(1), None, "hello", 1)])
    assert catalog.last_cli_version(SID) is None
    path = _write(
        folder,
        SID,
        [
            _user(_uuid(1), None, "hello", 1, version="2.1.309"),
            _assistant(_uuid(2), _uuid(1), "hi", 2, version="2.1.300"),
            {"type": "last-prompt"},
        ],
    )
    with path.open("ab") as fh:
        fh.write(b'{"version": "2.1.3')  # a torn last line
    assert catalog.last_cli_version(SID) == "2.1.300"


def test_non_uuid_session_id_is_treated_as_missing(tmp_path: Path) -> None:
    catalog = Catalog(tmp_path / "home", VAULT)

    assert catalog.exists("not-a-uuid") is False
    assert catalog.exists("AAAAAAAA-1111-4111-8111-111111111111") is False  # canonical: lowercase

    page = catalog.history("not-a-uuid")
    assert page.events == []
    assert page.next_before_uuid is None


def test_chain_cache_is_reused_then_invalidated_on_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1, a1 = _user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2)
    _write(folder, SID, [u1, a1])
    catalog = Catalog(home, VAULT)

    calls: list[Path] = []
    original = catalog_module._window

    def counting(path: Path, start: int, length: int) -> bytes:
        calls.append(path)
        return original(path, start, length)

    monkeypatch.setattr(catalog_module, "_window", counting)

    catalog.history(SID)
    catalog.history(SID)
    assert len(calls) == 1

    u2, a2 = _user("u2", "a1", "two", 3), _assistant("a2", "u2", "ans2", 4)
    _write(folder, SID, [u1, a1, u2, a2])  # grows the file: size and mtime both change

    catalog.history(SID)
    assert len(calls) == 2


def test_a_sessions_row_is_rebuilt_when_its_file_changes(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1, a1 = _user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2)
    _write(folder, SID, [u1, a1])
    catalog = Catalog(home, VAULT)
    [before] = catalog.sessions()

    renamed = {"type": "custom-title", "customTitle": "Renamed", "sessionId": SID}
    _write(folder, SID, [u1, a1, renamed, _user("u2", "a1", "two", 30)])
    [after] = catalog.sessions()

    assert (before.title, after.title) == ("one", "Renamed")
    assert after.modified > before.modified


def _append(folder: Path, session_id: str, lines: list[dict[str, Any]]) -> None:
    with (folder / f"{session_id}.jsonl").open("ab") as fh:
        for line in lines:
            fh.write(json.dumps(line, ensure_ascii=False).encode("utf-8") + b"\n")


def _count_parsed_lines(monkeypatch: pytest.MonkeyPatch) -> list[bytes]:
    parsed: list[bytes] = []
    original = catalog_module._fold_row_lines  # noqa: SLF001 - own module, own test

    def counting(state: Any, lines: Any, vault: Path) -> Any:
        kept = list(lines)
        parsed.extend(kept)
        return original(state, iter(kept), vault)

    monkeypatch.setattr(catalog_module, "_fold_row_lines", counting)
    return parsed


def test_an_appended_turn_parses_only_the_new_lines(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The session the user is working in grows every turn, so its row cache key never matches.
    Parsing tens of MB again for each refresh held the interpreter lock and stalled sends."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1, a1 = _user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2, version="2.1.1")
    _write(folder, SID, [u1, a1])
    catalog = Catalog(home, VAULT)
    [before] = catalog.sessions()

    parsed = _count_parsed_lines(monkeypatch)
    for turn, title in enumerate(("Renamed", "Renamed again"), start=2):
        parsed.clear()
        added = [
            _user(f"u{turn}", "a1", "more", 30 + turn, version=f"2.1.{turn}"),
            {"type": "custom-title", "customTitle": title, "sessionId": SID},
        ]
        _append(folder, SID, added)
        [after] = catalog.sessions()

        assert [json.loads(line) for line in parsed] == added
        assert (before.title, after.title) == ("one", title)
        assert after.first_prompt == "one"  # fixed by the first entry, not by the newest one
        assert after == Catalog(home, VAULT).sessions()[0]


def test_a_torn_last_line_after_a_resumed_scan_is_read_once_it_is_whole(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    path = folder / f"{SID}.jsonl"
    _write(folder, SID, [_user("u1", None, "one", 1)])
    catalog = Catalog(home, VAULT)
    catalog.sessions()
    title = json.dumps({"type": "custom-title", "customTitle": "Renamed"}).encode("utf-8")

    _append(folder, SID, [_assistant("a1", "u1", "ans1", 2)])
    with path.open("ab") as fh:
        fh.write(title[:20])
    [torn] = catalog.sessions()
    with path.open("ab") as fh:
        fh.write(title[20:] + b"\n")
    [whole] = catalog.sessions()

    assert (torn.title, whole.title) == ("one", "Renamed")
    assert whole == Catalog(home, VAULT).sessions()[0]


def test_a_grown_file_whose_old_part_changed_is_parsed_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Same length and the same newline at the old end prove nothing: one changed byte does."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    _write(folder, SID, [_user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2)])
    catalog = Catalog(home, VAULT)
    catalog.sessions()

    parsed = _count_parsed_lines(monkeypatch)
    _write(folder, SID, [_user("u1", None, "two", 1), _assistant("a1", "u1", "ans1", 2)])
    _append(folder, SID, [_user("u2", "a1", "more", 3)])
    [after] = catalog.sessions()

    assert len(parsed) == 3
    assert after.first_prompt == "two"


def test_a_rewritten_transcript_is_scanned_whole_and_never_folded(tmp_path: Path) -> None:
    """A fold is only sound for an append. A file that shrank, and one that grew by being written
    again from the start, both fall through to the ordinary scan."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    path = folder / f"{SID}.jsonl"
    u1, a1 = _user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2)
    _write(folder, SID, [u1, a1, {"type": "custom-title", "customTitle": "Renamed"}])
    catalog = Catalog(home, VAULT)
    [titled] = catalog.sessions()
    grown = path.stat().st_size

    _write(folder, SID, [_user("u9", None, "shorter", 5)])  # shorter: a rewrite, not an append
    [shrunk] = catalog.sessions()

    long_prompt = "a much longer first prompt, so the file grows while its lines all change"
    _write(folder, SID, [_user("u9", None, long_prompt, 5), _assistant("a9", "u9", "ans", 6)])
    assert path.stat().st_size > grown  # longer than the cached scan, and still not an append
    assert path.read_bytes()[grown - 1 : grown] != b"\n"
    [rewritten] = catalog.sessions()

    assert (titled.title, shrunk.title) == ("Renamed", "shorter")
    assert rewritten == Catalog(home, VAULT).sessions()[0]


def test_an_append_that_completes_a_half_written_line_is_read_whole(tmp_path: Path) -> None:
    """The CLI can be caught mid-write: the scan skips the fragment as corrupt and stops on a byte
    that is not a newline. The completed line must not be folded over — the appended bytes alone
    are half a JSON object and would be skipped again, losing the line for the life of the
    process."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    path = folder / f"{SID}.jsonl"
    _write(folder, SID, [_user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2)])
    title_line = json.dumps({"type": "custom-title", "customTitle": "Renamed"}).encode("utf-8")
    with path.open("ab") as fh:
        fh.write(title_line[:20])
    catalog = Catalog(home, VAULT)
    [torn] = catalog.sessions()

    with path.open("ab") as fh:
        fh.write(title_line[20:] + b"\n")
    [whole] = catalog.sessions()

    assert (torn.title, whole.title) == ("one", "Renamed")


def test_growth_past_the_read_budget_stops_folding(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Over FULL_READ_BYTES a row comes from a head window and a tail window, which is not the
    prefix of anything: nothing may be folded onto it, and nothing may be folded onto the state
    that preceded it."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    path = folder / f"{SID}.jsonl"
    _write(
        folder,
        SID,
        [
            _user("u1", None, "one", 1),
            _assistant("a1", "u1", "ans1", 2),
            _user("u2", "a1", "two", 3),
            _assistant("a2", "u2", "ans2", 4),
        ],
    )
    raw = path.read_bytes()
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", len(raw))
    monkeypatch.setattr(catalog_module, "HEAD_WINDOW_BYTES", 0)
    # A tail window the width of the last line, so the windows an over-budget scan reads hold
    # neither the first prompt nor the entrypoint — which is exactly what folding would forge.
    monkeypatch.setattr(catalog_module, "TAIL_WINDOW_BYTES", len(raw) - raw.rindex(b"\n", 0, -1))
    catalog = Catalog(home, VAULT)
    [inside] = catalog.sessions()

    _append(folder, SID, [{"type": "custom-title", "customTitle": "Renamed"}])
    [over] = catalog.sessions()
    # Read cold while the file is untouched: these rows carry the mtime, not a timestamp.
    [over_cold] = Catalog(home, VAULT).sessions()
    _append(folder, SID, [{"type": "ai-title", "aiTitle": "Ignored while custom-title stands"}])
    [larger] = catalog.sessions()
    [larger_cold] = Catalog(home, VAULT).sessions()

    assert (inside.title, inside.first_prompt) == ("one", "one")
    assert (over, larger) == (over_cold, larger_cold)
    assert (over.title, over.first_prompt) == ("Renamed", "")


def test_a_stale_chain_is_dropped_before_the_file_is_read_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The ordinary case is the session the user is in: claude appended a turn, so the cached
    chain is stale and their next "load older" re-parses. If the stale chain is only replaced
    after the parse, it stays resident beside the file's bytes and the new entries list —
    measured at ~145 MB of an ~850 MB peak on a real 263 MB transcript."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    u1, a1 = _user("u1", None, "one", 1), _assistant("a1", "u1", "ans1", 2)
    _write(folder, SID, [u1, a1])
    reader = Catalog(home, VAULT)

    still_cached: list[bool] = []
    original = catalog_module._read_entries  # noqa: SLF001 - own module, own test

    def watching(path: Path) -> list[dict[str, Any]]:
        still_cached.append(SID in reader._chain_cache)  # noqa: SLF001
        return original(path)

    monkeypatch.setattr(catalog_module, "_read_entries", watching)

    reader.history(SID)
    _write(folder, SID, [u1, a1, _user("u2", "a1", "two", 3)])  # grows: the cache is now stale
    reader.history(SID)

    assert still_cached == [False, False]


def test_the_chain_cache_is_bounded_by_bytes_and_never_drops_the_newest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """CHAIN_CACHE counts files, which says nothing about memory — a chain retains roughly half
    its file's bytes as live objects, so eight large sessions is over a gigabyte held for the
    life of the process. The newest entry is exempt: it is the session being read, and evicting
    it would make every "load older" click re-parse the largest file in the vault."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    ids = [_uuid(i) for i in range(3)]
    for i, sid in enumerate(ids):
        _write(folder, sid, [_user(f"u{i}", None, "hello " + "pad " * 200, 1)])
    one_file = (folder / f"{ids[0]}.jsonl").stat().st_size

    monkeypatch.setattr(catalog_module, "CHAIN_CACHE_BYTES", one_file * 2)
    reader = Catalog(home, VAULT)
    for sid in ids:
        reader.history(sid)
    # Two files fit the budget, three do not: the oldest goes, though the count cap (8) is idle.
    assert list(reader._chain_cache) == ids[1:]  # noqa: SLF001

    monkeypatch.setattr(catalog_module, "CHAIN_CACHE_BYTES", one_file // 2)
    lean = Catalog(home, VAULT)
    lean.history(ids[0])
    lean.history(ids[1])
    # Each is over the whole budget on its own, and the one just read is still kept.
    assert list(lean._chain_cache) == [ids[1]]  # noqa: SLF001


def test_chain_cache_evicts_the_least_recently_used(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    catalog = Catalog(home, VAULT)
    session_ids = [f"{i:08x}-1111-4111-8111-111111111111" for i in range(CHAIN_CACHE + 1)]
    for i, sid in enumerate(session_ids):
        _write(folder, sid, [_user(f"u{i}", None, f"hello {i}", 1)])
        catalog.history(sid)

    assert len(catalog._chain_cache) == CHAIN_CACHE  # noqa: SLF001 - own cache, own test
    assert session_ids[0] not in catalog._chain_cache  # noqa: SLF001
    assert session_ids[-1] in catalog._chain_cache  # noqa: SLF001


def _mixed_chain(folder: Path) -> Path:
    """A transcript whose main chain holds a non-canonical root, a sidechain entry and a turn past
    `until`, beside a sidechain branch that is never the leaf."""
    return _write(
        folder,
        SID,
        [
            {"type": "progress", "uuid": "not-a-uuid", "parentUuid": None, "isSidechain": False},
            _user(_uuid(1), "not-a-uuid", "one", 1),
            _assistant(_uuid(2), _uuid(1), "ans1", 2),
            _user(_uuid(3), _uuid(2), "aside", 3, isSidechain=True),
            _user(_uuid(4), _uuid(1), "branch", 4, isSidechain=True),
            _user(_uuid(5), _uuid(3), "two", 5),
            _assistant(_uuid(6), _uuid(5), "ans2", 6),
            _user(_uuid(7), _uuid(6), "live", 7),
        ],
    )


def test_the_conversation_chain_has_the_expected_uuids_and_order(tmp_path: Path) -> None:
    home = tmp_path / "home"
    path = _mixed_chain(project_dir(home, VAULT))
    reader = Catalog(home, VAULT)

    chain = reader.conversation_chain(SID, until=_ts(7))

    assert chain.status == "complete"
    uuids = [entry["uuid"] for entry in chain.entries]
    assert uuids == [_uuid(1), _uuid(2), _uuid(5), _uuid(6)]
    lines = {json.loads(line)["uuid"]: line for line in path.read_bytes().splitlines()}
    for entry in chain.entries:
        expected = hashlib.sha256(lines[entry["uuid"]]).hexdigest()
        assert entry["_viki_source_revision"] == expected


def test_a_non_canonical_uuid_mid_chain_keeps_the_entries_before_it(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(
        project_dir(home, VAULT),
        SID,
        [
            _user(_uuid(1), None, "one", 1),
            {
                "type": "progress",
                "uuid": "not-a-uuid",
                "parentUuid": _uuid(1),
                "isSidechain": False,
            },
            _user(_uuid(3), "not-a-uuid", "three", 3),
        ],
    )
    chain = Catalog(home, VAULT).conversation_chain(SID)
    assert [entry["uuid"] for entry in chain.entries] == [_uuid(1), _uuid(3)]


def test_the_conversation_chain_carries_a_failure_status_and_no_entries(tmp_path: Path) -> None:
    reader = Catalog(tmp_path / "home", VAULT)
    assert reader.conversation_chain(SID) == catalog_module.ConversationChain("missing", [])


def test_two_conversation_chain_calls_parse_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    _mixed_chain(project_dir(home, VAULT))
    reader = Catalog(home, VAULT)
    parses: list[Path] = []
    original = catalog_module._read_entries  # noqa: SLF001 - own module, own test

    def counting(path: Path) -> list[dict[str, Any]]:
        parses.append(path)
        return original(path)

    monkeypatch.setattr(catalog_module, "_read_entries", counting)

    first = reader.conversation_chain(SID)
    second = reader.conversation_chain(SID, until=_ts(7))

    assert len(parses) == 1
    assert [e["uuid"] for e in first.entries][:-1] == [e["uuid"] for e in second.entries]


class _WatchedPermit:
    """The parse permit, telling the test when a caller starts waiting on it."""

    def __init__(self, permit: threading.BoundedSemaphore, waiting: threading.Event) -> None:
        self._permit = permit
        self._waiting = waiting

    def acquire(self, blocking: bool = True, timeout: float | None = None) -> bool:
        if blocking:
            self._waiting.set()
        return self._permit.acquire(blocking, timeout)

    def release(self) -> None:
        self._permit.release()


def test_a_second_reader_waits_on_the_parse_permit_and_reuses_the_chain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    _mixed_chain(project_dir(home, VAULT))
    reader = Catalog(home, VAULT)
    parsing, finish, waiting = threading.Event(), threading.Event(), threading.Event()
    parses: list[Path] = []
    original = catalog_module._read_entries  # noqa: SLF001 - own module, own test

    def held(path: Path) -> list[dict[str, Any]]:
        parses.append(path)
        parsing.set()
        assert finish.wait(HANG_GUARD_S)
        return original(path)

    monkeypatch.setattr(catalog_module, "_read_entries", held)
    watched = _WatchedPermit(reader._parse_permit, waiting)  # noqa: SLF001
    reader._parse_permit = watched  # type: ignore[assignment]  # noqa: SLF001
    results: list[catalog_module.ConversationChain] = []

    def read() -> None:
        results.append(reader.conversation_chain(SID))

    leader, follower = threading.Thread(target=read), threading.Thread(target=read)
    leader.start()
    assert parsing.wait(HANG_GUARD_S)
    follower.start()
    assert waiting.wait(HANG_GUARD_S)
    finish.set()
    leader.join(HANG_GUARD_S)
    follower.join(HANG_GUARD_S)

    assert len(parses) == 1
    assert [r.status for r in results] == ["complete", "complete"]
    first, second = (r.entries for r in results)
    assert len(first) == len(second) == 5
    assert all(a is b for a, b in zip(first, second, strict=True))


def test_a_skipped_entry_is_logged_with_enough_to_find_it(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """The likeliest way this app breaks is the CLI writing a shape the mapper was not written
    against, and the symptom is a page quietly short of turns, never an error. The one line that
    records it has to say which session, which entry and which mapper rule gave up — a constant
    sentence left a log of identical lines nobody could act on."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    good = _user(_uuid(1), None, "one", 1, sessionId=SID)
    reply = _assistant(_uuid(2), _uuid(1), "ans", 2, sessionId=SID)
    bad = _user(_uuid(3), _uuid(2), "unused", 3, sessionId=SID)
    bad["message"] = "not a dict"  # Mapper does message.get("content"): AttributeError
    _write(folder, SID, [good, reply, bad])

    with caplog.at_level(logging.WARNING, logger="viki_agent.catalog"):
        page = Catalog(home, VAULT).history(SID)

    assert _prompts(page.events) == ["one"]  # one bad entry still costs one entry, not the page
    messages = [record.getMessage() for record in caplog.records]
    assert messages  # history maps a user entry twice (turn classifier, then the page)
    for text in messages:
        assert f"session={SID}" in text
        assert f"uuid={_uuid(3)}" in text
        assert "type=user" in text
        assert "AttributeError" in text
        assert "mapper.py:" in text  # the raise site names the rule that broke


def test_a_skipped_entry_never_quotes_the_transcript_in_the_log(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """One mapper rule puts transcript text inside the exception itself: Mapper.entry's
    `int(meta.get("preTokens", 0))` raises `invalid literal for int() with base 10: '<value>'`,
    and the value came off the wire. Hard rule 8 keeps prompt text and frame bodies out of
    viki-agent.log, so the handler logs the exception's type and raise site — never str(exc),
    and never exc_info, because a rendered traceback carries the message too. Each record is
    rendered here the way a handler writes it, traceback included, so either slip fails this."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    pasted = "leak-canary-9f3c"  # stands for the web pages the user pastes into a session
    boundary = _compact(_uuid(3), _uuid(2), 3)
    boundary["compactMetadata"] = {"trigger": "auto", "preTokens": pasted}  # int(): ValueError
    _write(
        folder,
        SID,
        [
            _user(_uuid(1), None, "one", 1, sessionId=SID),
            _assistant(_uuid(2), _uuid(1), "ans", 2, sessionId=SID),
            boundary,
            _user(_uuid(4), _uuid(3), "two", 4, sessionId=SID),
        ],
    )

    with caplog.at_level(logging.WARNING, logger="viki_agent.catalog"):
        page = Catalog(home, VAULT).history(SID)

    assert _prompts(page.events) == ["one", "two"]  # the boundary is lost, the page is not
    # Formatted, not getMessage(): a Formatter appends the traceback when a record carries
    # exc_info, so this is what would reach the file, not only the sentence.
    rendered = [logging.Formatter().format(record) for record in caplog.records]
    assert rendered
    for text in rendered:
        assert "ValueError" in text
        assert "mapper.py:" in text
        assert pasted not in text


def test_a_transcripts_own_fields_cannot_forge_a_line_in_the_log(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Everything in a transcript is attacker-influenced (the user pastes web pages into
    sessions), so a uuid carrying a newline would write whole lines of its own into
    viki-agent.log. Shown only when it is a value we recognise, as server.py does with a
    dropped client message's type."""
    forged = "\n2026-09-11 09:00:00 WARNING viki_agent.server nothing to see here"
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    good = _user(_uuid(1), None, "one", 1, sessionId=SID)
    bad = _user(forged, _uuid(1), "unused", 2, sessionId=forged)
    bad["message"] = "not a dict"
    _write(folder, SID, [good, bad])

    with caplog.at_level(logging.WARNING, logger="viki_agent.catalog"):
        Catalog(home, VAULT).history(SID)

    messages = [record.getMessage() for record in caplog.records]
    assert messages
    for text in messages:
        assert "\n" not in text
        assert "session=? uuid=?" in text


def _turn_with_tools(lines: list[dict[str, Any]], index: int, tools: int) -> None:
    """Appends one turn to `lines`: the user's prompt, `tools` tool_use/tool_result pairs, then
    a reply — the shape that makes "20 turns" say nothing about how big a page is."""
    parent = str(lines[-1]["uuid"]) if lines else None
    prompt = _uuid(index * 10_000)
    lines.append(_user(prompt, parent, f"Question {index}", 1))
    parent = prompt
    for n in range(tools):
        use, result = _uuid(index * 10_000 + n * 2 + 1), _uuid(index * 10_000 + n * 2 + 2)
        tool_id = f"toolu_{index}_{n}"
        block = {"type": "tool_use", "id": tool_id, "name": "Read", "input": {"file_path": "x.md"}}
        lines.append(
            _assistant(use, parent, "", 1)
            | {"message": {"id": use, "role": "assistant", "content": [block]}}
        )
        lines.append(
            _user(result, use, "", 1)
            | {
                "message": {
                    "role": "user",
                    "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": "ok"}],
                }
            }
        )
        parent = result
    lines.append(_assistant(_uuid(index * 10_000 + tools * 2 + 1), parent, f"Answer {index}", 1))


def test_a_page_is_cut_by_entries_as_well_as_turns(tmp_path: Path) -> None:
    """PAGE_TURNS counts the user's prompts, and a modern turn is not small: the newest 20 of
    their own carry 4,715 events and 2.35 MB of JSON in one frame, parsed and mounted before
    they have typed anything. The entry bound cuts the page back at a turn boundary."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    lines: list[dict[str, Any]] = []
    for index in range(1, 11):  # 10 turns of 100 tool calls: 202 entries and 202 events each
        _turn_with_tools(lines, index, 100)
    _write(folder, SID, lines)
    reader = Catalog(home, VAULT)

    pages = []
    before: str | None = None
    while True:
        page = reader.history(SID, before_uuid=before)
        pages.append(page)
        if page.next_before_uuid is None:
            break
        before = page.next_before_uuid

    per_turn = 202  # the prompt, 100 tool.started, 100 tool.done, the reply
    assert [len(_prompts(p.events)) for p in pages] == [5, 5]  # not 10, and PAGE_TURNS never bit
    # The turn that crosses the line comes whole, so a page is the bound plus at most one turn.
    assert all(len(p.events) <= PAGE_ENTRIES + per_turn for p in pages)
    walked = [text for page in reversed(pages) for text in _prompts(page.events)]
    assert walked == [f"Question {n}" for n in range(1, 11)]


def test_a_short_newest_turn_does_not_become_a_page_too_small_to_scroll(tmp_path: Path) -> None:
    """The conversation asks for an older page only from a scroll event, and a column that does
    not overflow never fires one. So the entry bound rounds up: a two-line "ok" typed after an
    enormous turn must not open the session as the whole first page, with the rest unreachable."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    lines: list[dict[str, Any]] = []
    _turn_with_tools(lines, 1, 2)
    _turn_with_tools(lines, 2, 600)  # 1,202 entries
    _turn_with_tools(lines, 3, 0)  # "ok": 2 entries
    _write(folder, SID, lines)

    page = Catalog(home, VAULT).history(SID)

    assert _prompts(page.events) == ["Question 2", "Question 3"]


def test_one_turn_over_the_entry_bound_is_still_one_whole_page(tmp_path: Path) -> None:
    """Splitting a turn would put a tool_use on one page and its result on another, which the
    whole-turn rule exists to prevent. So the entry bound yields: it stops a page accumulating
    many large turns, and cannot bound a single enormous one."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    lines: list[dict[str, Any]] = []
    _turn_with_tools(lines, 1, 2)
    _turn_with_tools(lines, 2, 600)  # 1,202 entries on its own
    _write(folder, SID, lines)
    reader = Catalog(home, VAULT)

    page = reader.history(SID)

    assert _prompts(page.events) == ["Question 2"]
    assert len(page.events) > PAGE_ENTRIES
    older = reader.history(SID, before_uuid=page.next_before_uuid)
    assert _prompts(older.events) == ["Question 1"]
    assert older.next_before_uuid is None


@pytest.mark.parametrize("folded", [False, True])
def test_a_background_agents_close_survives_a_page_boundary(tmp_path: Path, folded: bool) -> None:
    """A background agent's tool_result says async_launched and leaves its routing row open;
    what closes it is the <task-notification> injected whenever it finishes, however many turns
    later, and saved as an attachment when it was `folded` into a running reply. That entry
    starts no turn, so the launch and the close can land on different pages, and a Mapper only
    closes a row whose launch it saw. The live path emits subagent.done for these same entries,
    so the history path must too."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    tool_id = "toolu_bg"
    use = {
        "type": "tool_use",
        "id": tool_id,
        "name": "Agent",
        "input": {"subagent_type": "Explore", "description": "find it"},
    }
    launch = _assistant(_uuid(2), _uuid(1), "", 2) | {
        "message": {"id": "msg_1", "role": "assistant", "content": [use]}
    }
    launched = _user(_uuid(3), _uuid(2), "", 3) | {
        "message": {
            "role": "user",
            "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": "launched"}],
        },
        "toolUseResult": {"isAsync": True, "status": "async_launched"},
    }
    lines: list[dict[str, Any]] = [
        _user(_uuid(1), None, "Question 1", 1),
        launch,
        launched,
        _assistant(_uuid(4), _uuid(3), "launched.", 4),
    ]
    parent = _uuid(4)
    for n in range(2, 23):  # 21 more turns, so the launch falls off the newest page
        prompt, reply = _uuid(n * 100), _uuid(n * 100 + 1)
        lines += [
            _user(prompt, parent, f"Question {n}", 5),
            _assistant(reply, prompt, f"Answer {n}", 6),
        ]
        parent = reply
    text = (
        f"<task-notification><tool-use-id>{tool_id}</tool-use-id>"
        "<status>completed</status></task-notification>"
    )
    notice = _user(_uuid(9_999), parent, text, 7)
    if folded:
        del notice["message"]
        notice["type"] = "attachment"
        notice["attachment"] = {
            "type": "queued_command",
            "commandMode": "task-notification",
            "prompt": text,
        }
    lines.append(notice)
    if folded:  # into a running turn, whose reply goes on after it
        lines.append(_assistant(_uuid(10_000), _uuid(9_999), "Noted.", 8))
    _write(folder, SID, lines)
    reader = Catalog(home, VAULT)

    page = reader.history(SID)
    older = reader.history(SID, before_uuid=page.next_before_uuid)

    assert "Question 1" not in _prompts(page.events)  # the launch is on the older page
    assert [e.TYPE for e in older.events if e.TYPE.startswith(("subagent.", "tool."))] == [
        "subagent.started"
    ]
    closes = [e for e in page.events if e.TYPE == "subagent.done"]
    assert [e.block_id for e in closes] == [tool_id]  # type: ignore[attr-defined]


def test_sessions_row_build_stays_close_to_the_files_own_size(tmp_path: Path) -> None:
    """Row-building streams the file in one pass and keeps no entries list (see the module
    docstring's memory note): peak allocation while building rows must stay close to the file's
    own size, not multiples of it. A two-copy build (a full `entries` list of parsed dicts,
    plus a `raw.splitlines()` duplicate of the raw bytes) measures ~7-8x file size for a
    transcript this shape; the streaming scan measures ~1x — this pins the difference with a
    generous margin so it isn't sensitive to normal allocator/interpreter variance."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    lines: list[dict[str, Any]] = []
    for i in range(4000):
        n = i % 60
        lines.append(_user(f"u{i}", f"a{i - 1}" if i else None, f"question {i} " + "pad " * 5, n))
        lines.append(_assistant(f"a{i}", f"u{i}", f"answer {i} " + "pad " * 5, n))
    path = _write(folder, SID, lines)
    file_size = path.stat().st_size
    catalog = Catalog(home, VAULT)

    tracemalloc.start()
    try:
        rows = catalog.sessions()
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert len(rows) == 1
    assert peak < file_size * 3


def test_search_scan_stays_close_to_the_files_own_size(tmp_path: Path) -> None:
    """`_search_transcript` scans lines via `_iter_lines` (`io.BytesIO`, not `raw.splitlines()` —
    see the module docstring's memory note): peak allocation while scanning for a match must stay
    close to the file's own size, not multiples of it. Measured for a transcript this shape: ~1x
    with the `io.BytesIO` scan, ~2.2x with a `raw.splitlines()` scan (a second full-size copy of
    `raw`, as a list of line objects) — the 1.5x threshold sits between the two with margin on
    each side, so it isn't sensitive to normal allocator/interpreter variance."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    lines: list[dict[str, Any]] = []
    for i in range(4000):
        n = i % 60
        lines.append(_user(f"u{i}", f"a{i - 1}" if i else None, f"question {i} " + "pad " * 5, n))
        lines.append(_assistant(f"a{i}", f"u{i}", f"answer {i} " + "pad " * 5, n))
    path = _write(folder, SID, lines)
    file_size = path.stat().st_size
    catalog = Catalog(home, VAULT)

    tracemalloc.start()
    try:
        hits = catalog.search("question 3999")
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert hits  # the needle is real: a false-positive-free test would hide a broken scan
    assert peak < file_size * 1.5


def test_malformed_lines_never_become_an_error_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Corrupt lines are the ordinary state of a transcript being written, and also of a tail
    window, which begins inside one by construction. They cost one entry each and nothing else:
    no failed read, no omitted count, no partial listing. A file that is nothing but corruption is
    simply not a session — which is a known answer, not a gap in one."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    good = [
        _user(_uuid(1), None, "one", 1),
        _assistant(_uuid(2), _uuid(1), "ans", 2),
        _user(_uuid(3), _uuid(2), "two", 3),
    ]
    junk_line = "{not json " * 5 + "\n"
    lines = "".join(
        [junk_line] * 40
        + [json.dumps(entry, ensure_ascii=False) + "\n" for entry in good]
        + [junk_line] * 60
    )
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{SID}.jsonl").write_bytes(lines.encode("utf-8"))
    junk = _uuid(99)
    (folder / f"{junk}.jsonl").write_bytes(b"{not json\n" * 10)

    whole = Catalog(home, VAULT)
    listing = whole.list_sessions()
    assert (listing.state, listing.reason, listing.omitted) == ("ready", "", 0)
    assert [row.session_id for row in listing.sessions] == [SID]
    page = whole.history(SID)
    assert (page.status, page.reason) == ("complete", "")
    assert _prompts(page.events) == ["one", "two"]

    raw = (folder / f"{SID}.jsonl").read_bytes()
    # A window that begins 20 bytes into a corrupt line, with more corruption on both sides.
    start = raw.index(json.dumps(good[2], ensure_ascii=False).encode("utf-8")) - 20
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", start)
    monkeypatch.setattr(catalog_module, "TAIL_WINDOW_BYTES", len(raw) - start)
    monkeypatch.setattr(catalog_module, "HEAD_WINDOW_BYTES", start)
    windowed = Catalog(home, VAULT)
    assert windowed.list_sessions().state == "ready"
    tail = windowed.history(SID)
    assert (tail.status, tail.reason) == ("partial", "tail_budget")
    assert _prompts(tail.events) == ["two"]  # the window's own good entry, the junk skipped


@pytest.mark.parametrize("field", ["parentUuid", "logicalParentUuid"])
@pytest.mark.parametrize("bad", [["not", "a", "uuid"], {"a": 1}, 7])
def test_a_link_field_that_is_not_a_string_costs_one_entry(
    tmp_path: Path, field: str, bad: object
) -> None:
    """An entry whose parentUuid or logicalParentUuid is a list or a dict used to raise TypeError
    in the chain build (unhashable set and dict lookups), which took the whole history, the
    conversation chain and the search of that session down. It is damage like any other line: that
    one entry is skipped and the rest of the chat loads."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    damaged = _user(_uuid(3), _uuid(2), "damaged", 3)
    if field == "logicalParentUuid":
        damaged = _compact(_uuid(3), _uuid(2), 3)  # the only entry type that follows this field
    damaged[field] = bad
    _write(
        folder,
        SID,
        [
            _user(_uuid(1), None, "one", 1),
            _assistant(_uuid(2), _uuid(1), "ans", 2),
            damaged,
            _user(_uuid(4), _uuid(2), "two", 4),
        ],
    )
    reader = Catalog(home, VAULT)
    page = reader.history(SID)
    assert (page.status, page.reason) == ("complete", "")
    assert _prompts(page.events) == ["one", "two"]
    assert reader.conversation_chain(SID).status == "complete"
    assert [hit.snippet for hit in reader.run_search("two").hits] == ["two"]


def test_a_line_nested_deeper_than_json_can_parse_costs_one_entry(tmp_path: Path) -> None:
    """Past the interpreter's recursion allowance json.loads raises RecursionError, which is not a
    ValueError: a single ~40 KB line of nested brackets — a tool result that echoed one — used to
    take the listing, the search and the history of that session down with it, so /api/sessions
    and /api/search answered 500 on every poll until the user found the file by hand. It is
    corruption like any other: one entry lost, no error state."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    folder.mkdir(parents=True, exist_ok=True)
    good = [
        _user(_uuid(1), None, "one", 1),
        _assistant(_uuid(2), _uuid(1), "ans", 2),
        _user(_uuid(3), _uuid(2), "two", 3),
    ]
    # Valid JSON, and the needle sits inside it, so the search's line prefilter hands this line to
    # json.loads instead of skipping it — the only way to reach the scan's third parse site.
    deep = "[" * 20_000 + '"deepneedle"' + "]" * 20_000
    lines = [json.dumps(good[0], ensure_ascii=False), deep] + [
        json.dumps(entry, ensure_ascii=False) for entry in good[1:]
    ]
    (folder / f"{SID}.jsonl").write_bytes(("\n".join(lines) + "\n").encode("utf-8"))

    reader = Catalog(home, VAULT)
    listing = reader.list_sessions()
    assert (listing.state, listing.reason, listing.omitted) == ("ready", "", 0)
    assert [(row.session_id, row.title) for row in listing.sessions] == [(SID, "one")]
    page = reader.history(SID)
    assert (page.status, page.reason) == ("complete", "")
    assert _prompts(page.events) == ["one", "two"]
    found = reader.run_search("deepneedle")
    assert (found.state, found.hits) == ("ready", [])
    assert [hit.snippet for hit in reader.run_search("two").hits] == ["two"]


def test_main_entrypoints_read_this_app_as_ours(tmp_path: Path) -> None:
    """Sessions this app starts carry "viki-agent" and read as "ours", never as "other". An
    entrypoint that was never this app (the SDK driver) still reads as "other", so the list
    cannot widen into hiding genuinely foreign sessions."""
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    entrypoints = ("viki-agent", "sdk-py", "claude-desktop")
    for n, entrypoint in enumerate(entrypoints):
        u1 = _user(f"u{n}", None, f"one {n}", 1, entrypoint=entrypoint)
        a1 = _assistant(f"a{n}", f"u{n}", "ans", 2, entrypoint=entrypoint)
        _write(folder, _uuid(n), [u1, a1])

    rows = {row.entrypoint: row.other for row in Catalog(home, VAULT).sessions()}

    assert rows["viki-agent"] is False
    assert rows["sdk-py"] is True
    assert rows["claude-desktop"] is False  # the user's own chats too


@pytest.mark.vault
def test_real_vault_timing() -> None:
    """Timing only, never content: a cold sessions list, the newest session's last page, one
    search, each within a bound the UI can wait for."""
    cfg = config.load()
    root = config.vault_path(os.environ)
    if root is None or not root.is_dir():
        pytest.skip("set VIKI_VAULT to a vault to run this check")
    catalog = Catalog(cfg.claude_home, root)

    def seconds(call: Callable[[], object]) -> float:
        start = time.perf_counter()
        call()
        return time.perf_counter() - start

    rows: list[SessionRow] = []
    assert seconds(lambda: rows.extend(catalog.sessions())) < 3.0
    assert rows
    assert seconds(lambda: catalog.history(rows[0].session_id)) < 1.5
    assert seconds(lambda: catalog.search("markdown")) < 1.5


@pytest.mark.parametrize("field", ["first_prompt", "custom_title", "entrypoint"])
def test_an_aligned_rewrite_plus_append_matches_a_cold_row(tmp_path: Path, field: str) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    original = [_user("u1", None, "old", 1)]
    replacement = [_user("u1", None, "new", 1)]
    if field == "custom_title":
        original.append({"type": "custom-title", "customTitle": "old title"})
        replacement.append({"type": "custom-title", "customTitle": "new title"})
    if field == "entrypoint":
        replacement[0]["entrypoint"] = "api"  # same byte length, outside MAIN_ENTRYPOINTS
    path = _write(folder, SID, original)
    boundary = path.stat().st_size
    reader = Catalog(home, VAULT)
    reader.sessions()
    _write(folder, SID, replacement)
    assert path.stat().st_size == boundary
    _append(folder, SID, [_assistant("a1", "u1", "later reply", 2)])
    assert path.read_bytes()[boundary - 1 : boundary] == b"\n"

    cold = Catalog(home, VAULT)
    assert reader.sessions() == cold.sessions()
    assert reader.search("new") == cold.search("new")


@pytest.mark.parametrize("operation", ["list", "search"])
@pytest.mark.parametrize("change", ["grow", "shrink"])
def test_a_changed_read_is_bounded_and_reports_incomplete_coverage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, operation: str, change: str
) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    path = _write(
        folder, SID, [_user("u1", None, "initial", 1), _assistant("a1", "u1", "reply", 2)]
    )
    size = path.stat().st_size
    reader = Catalog(home, VAULT)
    if operation == "search":
        reader.sessions()  # the race belongs to the body read, after the listing's cache hit
    entries = (
        [_user("u1", None, "initial", 1), _assistant("a1", "u1", "x" * 8192 + " needle", 2)]
        if change == "grow"
        else [_user("u2", None, "replacement needle", 3)]
    )
    changed = "".join(json.dumps(entry) + "\n" for entry in entries).encode()
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", 1024)
    if change == "grow":
        assert size < catalog_module.FULL_READ_BYTES < len(changed)
    else:
        assert len(changed) < size
    starts: list[int] = []
    requested: list[int] = []
    received: list[int] = []
    handles: list[Any] = []
    opener = Path.open
    changed_once = False

    class ObservedRead:
        def __init__(self, handle: Any) -> None:
            self.handle = handle

        def __enter__(self) -> ObservedRead:
            return self

        def __exit__(self, *_exc: object) -> None:
            self.handle.close()

        def seek(self, start: int) -> int:
            starts.append(start)
            return self.handle.seek(start)

        def read(self, length: int = -1) -> bytes:
            requested.append(length)
            raw = self.handle.read(length)
            received.append(len(raw))
            return raw

    def racing_open(self: Path, *args: Any, **kwargs: Any) -> Any:
        nonlocal changed_once
        mode = args[0] if args else kwargs.get("mode", "r")
        if self == path and mode == "rb":
            if not changed_once:
                changed_once = True
                path.write_bytes(changed)
            handle = opener(self, *args, **kwargs)
            handles.append(handle)
            return ObservedRead(handle)
        return opener(self, *args, **kwargs)

    monkeypatch.setattr(Path, "open", racing_open)
    result = reader.list_sessions() if operation == "list" else reader.run_search("needle")

    if operation == "list":
        assert starts == [0]
        assert requested == [size]  # one captured-size read, including when the new file is larger
        assert received == [min(size, len(changed))]
        assert handles and all(handle.closed for handle in handles)
        assert (result.state, result.reason) == ("partial", "read_failed")
        assert result.omitted == 1 and result.sessions == []  # type: ignore[union-attr]
    else:
        # The search reads again, and each read is bounded by the size its own stat captured.
        assert starts == [0, 0]
        assert requested == [size, len(changed)]
        assert received == [min(size, len(changed)), len(changed)]
        assert handles and all(handle.closed for handle in handles)
        # The grown file is now over FULL_READ_BYTES, so its answer is a windowed one.
        assert (result.state, result.reason) == (
            ("partial", "file_budget") if change == "grow" else ("ready", "")
        )
        assert len(result.hits) == 1 and result.scanned == 1  # type: ignore[union-attr]
        assert result.total == 1  # type: ignore[union-attr]
    cached = reader._row_cache.get(SID)  # noqa: SLF001 - no torn observation may be cached
    fresh = path.stat()
    assert cached is None or cached[:2] != (fresh.st_size, fresh.st_mtime_ns)
    monkeypatch.undo()
    assert reader.list_sessions().state == "ready"  # an explicit later observation succeeds
    assert reader.run_search("needle").hits


def test_a_search_gives_up_on_a_file_that_changes_during_every_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    path = _write(
        project_dir(home, VAULT),
        SID,
        [_user("u1", None, "initial", 1), _assistant("a1", "u1", "a needle here", 2)],
    )
    size = path.stat().st_size
    reader = Catalog(home, VAULT)
    reader.sessions()  # the race belongs to the body read, after the listing's cache hit
    requested: list[int] = []
    opener = Path.open

    class ObservedRead:
        def __init__(self, handle: Any) -> None:
            self.handle = handle

        def __enter__(self) -> ObservedRead:
            return self

        def __exit__(self, *_exc: object) -> None:
            self.handle.close()

        def seek(self, start: int) -> int:
            return self.handle.seek(start)

        def read(self, length: int = -1) -> bytes:
            requested.append(length)
            return self.handle.read(length)

    def racing_open(self: Path, *args: Any, **kwargs: Any) -> Any:
        mode = args[0] if args else kwargs.get("mode", "r")
        if self == path and mode == "rb":
            with opener(self, "ab") as fh:
                fh.write(b"\n")
            return ObservedRead(opener(self, *args, **kwargs))
        return opener(self, *args, **kwargs)

    monkeypatch.setattr(Path, "open", racing_open)
    result = reader.run_search("needle")

    attempts = catalog_module.READ_ATTEMPTS
    assert requested == [size + n for n in range(attempts)]  # each bounded by its own stat
    assert (result.state, result.reason) == ("partial", "read_failed")
    assert result.hits == [] and result.scanned == 0 and result.total == 1


def test_what_is_found_in_a_part_of_a_chat_is_found_in_the_chat(tmp_path: Path) -> None:
    """One title hit for the chat, and what each of its two sessions says."""
    home = tmp_path / "home"
    first, newest, alone = (f"{n * 8}-1111-4111-8111-111111111111" for n in "abc")
    for minute, session_id in enumerate((first, newest, alone), 1):
        entries = [_user("u1", None, f"needle {minute}", minute)]
        _write(project_dir(home, VAULT), session_id, entries)
    chat: dict[str, tuple[str, str]] = {
        session_id: (newest, "Release needle") for session_id in (first, newest)
    }
    asked: list[set[str]] = []

    def chats(rows: list[SessionRow]) -> dict[str, tuple[str, str]]:
        asked.append({row.session_id for row in rows})
        return chat

    found = Catalog(home, VAULT).run_search("needle", chats=chats).hits
    assert asked == [{first, newest, alone}]
    assert [(hit.session_id, hit.title, hit.role, hit.snippet) for hit in found] == [
        (alone, "needle 3", "title", "needle 3"),
        (alone, "needle 3", "user", "needle 3"),
        (newest, "Release needle", "title", "Release needle"),
        (newest, "Release needle", "user", "needle 2"),
        (newest, "Release needle", "user", "needle 1"),
    ]


def test_an_unchanged_row_cache_hit_opens_no_transcript(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    path = _write(project_dir(home, VAULT), SID, [_user("u1", None, "one", 1)])
    reader = Catalog(home, VAULT)
    before = reader.sessions()
    opener = Path.open

    def no_transcript_open(self: Path, *args: Any, **kwargs: Any) -> Any:
        assert self != path
        return opener(self, *args, **kwargs)

    monkeypatch.setattr(Path, "open", no_transcript_open)
    assert reader.sessions() == reader.sessions() == before


def test_search_reserves_the_tail_boundary_probe_byte(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    path = _write(project_dir(home, VAULT), SID, [_user("u1", None, "one", 1)])
    reader = Catalog(home, VAULT)
    reader.sessions()
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", 16)
    monkeypatch.setattr(catalog_module, "TAIL_WINDOW_BYTES", 32)
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", 32)
    reads: list[tuple[int, int]] = []
    window = catalog_module._window

    def counted(path: Path, start: int, length: int) -> bytes:
        reads.append((start, length))
        return window(path, start, length)

    monkeypatch.setattr(catalog_module, "_window", counted)
    result = reader.run_search("needle")
    assert (result.state, result.reason, result.scanned) == ("partial", "scan_budget", 0)
    assert reads == []
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", 33)
    allowed = reader.run_search("needle")
    assert (allowed.state, allowed.reason, allowed.scanned) == ("partial", "file_budget", 1)
    assert reads == [(path.stat().st_size - 33, 33)]


def _grow_search_transcript_after_first_read(
    monkeypatch: pytest.MonkeyPatch, path: Path, after: Callable[[], None] | None = None
) -> list[int]:
    """Append a newline to `path` right after its first body read, as a chat with a reply running
    does, so the search must read it again. Returns the length of each read of it."""
    window = catalog_module._window  # noqa: SLF001
    reads: list[int] = []

    def grow_after_read(p: Path, start: int, length: int, *rest: Any) -> bytes:
        raw = window(p, start, length, *rest)
        if p == path:
            reads.append(length)
            if len(reads) == 1:
                with p.open("ab") as fh:
                    fh.write(b"\n")
                if after is not None:
                    after()
        return raw

    monkeypatch.setattr(catalog_module, "_window", grow_after_read)
    return reads


def test_a_search_retry_is_charged_to_the_byte_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    path = _write(
        project_dir(home, VAULT),
        SID,
        [_user("u1", None, "initial", 1), _assistant("a1", "u1", "a needle here", 2)],
    )
    reader = Catalog(home, VAULT)
    reader.sessions()  # the race belongs to the body read, after the listing's cache hit
    # The first read fits exactly; the retry (one byte longer) would not.
    monkeypatch.setattr(catalog_module, "SEARCH_SCAN_BYTES", path.stat().st_size)
    reads = _grow_search_transcript_after_first_read(monkeypatch, path)

    result = reader.run_search("needle")

    assert len(reads) == 1
    assert result.hits == [] and result.scanned == 0
    assert (result.state, result.reason) == ("partial", "read_failed")


def test_a_search_retry_past_the_deadline_is_not_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    path = _write(
        project_dir(home, VAULT),
        SID,
        [_user("u1", None, "initial", 1), _assistant("a1", "u1", "a needle here", 2)],
    )
    reader = Catalog(home, VAULT)
    reader.sessions()
    monkeypatch.setattr(catalog_module, "SEARCH_DEADLINE_S", 0.05)
    now = [0.0]

    def past_the_deadline() -> None:
        now[0] = 1.0  # the deadline falls while the first read is running

    reads = _grow_search_transcript_after_first_read(monkeypatch, path, past_the_deadline)

    result = reader.run_search("needle", clock=lambda: now[0])

    assert len(reads) == 1
    assert result.hits == [] and result.scanned == 0
    assert (result.state, result.reason) == ("partial", "read_failed")


LONG_FOLDER = (
    "/srv/work/shared notes/"
    "oncology-trial-design-and-label-mechanics/oncology-trial-design-and-label-mechanics/"
    "oncology-trial-design-and-label-mechanics/oncology-trial-design-and-label-mechanics/"
    "2026 phase III readout preparation/team vault"
)
LONG_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301"


def test_a_long_folder_s_transcript_directory_is_named_as_claude_code_names_it() -> None:
    # Claude Code's own name for a 203-character path: the first 200 characters, "-", a hash.
    assert project_dir(Path("home"), Path("a" * 203)).name == "a" * 200 + "-9xx4u9"
    assert project_dir(Path("home"), Path("ab-" * 70)).name.startswith("ab-" * 66 + "ab-")


def test_a_long_folder_name_is_found_by_its_prefix_when_the_hash_differs(tmp_path: Path) -> None:
    sanitized = re.sub("[^a-zA-Z0-9]", "-", str(Path(LONG_FOLDER)))
    written = tmp_path / "projects" / (sanitized[:200] + "-zzzzzz")
    Path(osfs.long_path(written)).mkdir(parents=True)
    # Its transcript records this very folder, so the folder is this project's.
    record = {"type": "user", "uuid": "u1", "parentUuid": None, "cwd": str(Path(LONG_FOLDER))}
    (Path(osfs.long_path(written)) / f"{LONG_ID}.jsonl").write_text(
        json.dumps(record) + "\n", encoding="utf-8"
    )

    assert project_dir(tmp_path, Path(LONG_FOLDER)).name == written.name
    assert project_dir(tmp_path, Path(LONG_FOLDER)) == project_dir(tmp_path, Path(LONG_FOLDER))


def test_a_short_folder_name_is_unchanged() -> None:
    assert project_dir(Path("home"), Path("/a/b c")).name == "-a-b-c"


@pytest.mark.skipif(sys.platform == "win32", reason="the folder passes MAX_PATH on Windows")
def test_the_catalog_finds_a_long_folder_s_transcript(tmp_path: Path) -> None:
    claude_home = tmp_path / "claude-home"
    vault = Path(str(PurePosixPath(LONG_FOLDER)))
    sanitized = re.sub("[^a-zA-Z0-9]", "-", os.path.realpath(vault))
    written = claude_home / "projects" / (sanitized[:200] + "-zzzzzz")
    written.mkdir(parents=True)
    transcript = written / f"{LONG_ID}.jsonl"
    record = {"type": "user", "uuid": "u1", "parentUuid": None, "sessionId": LONG_ID}
    # A different hash needs the transcript's working directory to distinguish
    # folders with the same long prefix.
    transcript.write_text(json.dumps(record) + "\n", encoding="utf-8")
    assert not Catalog(claude_home, vault).exists(LONG_ID)
    record["cwd"] = os.path.realpath(vault.with_name("other"))
    transcript.write_text(json.dumps(record) + "\n", encoding="utf-8")
    assert not Catalog(claude_home, vault).exists(LONG_ID)

    record["cwd"] = os.path.realpath(vault)
    transcript.write_text(json.dumps(record) + "\n", encoding="utf-8")
    assert Catalog(claude_home, vault).exists(LONG_ID)


def test_search_finds_a_message_sent_into_a_running_reply(tmp_path: Path) -> None:
    home = tmp_path / "home"
    steer = {"type": "queued_command", "commandMode": "prompt", "prompt": "add the walrus chart"}
    note = {"type": "file", "filename": "walrus.md", "content": "walrus"}
    rows = [
        _user("u1", None, "start", 1),
        *(
            {**_user(uuid, parent, "", n), "type": "attachment", "attachment": attachment}
            for uuid, parent, n, attachment in (("s1", "u1", 2, steer), ("f1", "s1", 3, note))
        ),
    ]
    _write(project_dir(home, VAULT), SID, rows)

    hits = Catalog(home, VAULT).run_search("walrus").hits

    assert [(hit.role, hit.snippet) for hit in hits] == [("user", "add the walrus chart")]


def test_search_finds_a_terminal_command_as_the_chat_shows_it(tmp_path: Path) -> None:
    home = tmp_path / "home"
    folder = project_dir(home, VAULT)
    command = "<bash-input>npm test</bash-input>"
    _write(folder, SID, [_user(_uuid(1), None, "hi", 1), _user(_uuid(2), _uuid(1), command, 2)])
    for query in ("!npm", "!npm test"):
        hits = Catalog(home, VAULT).run_search(query).hits
        assert [(hit.role, hit.snippet) for hit in hits] == [("user", "!npm test")], query


def test_search_matches_and_shows_the_name_the_user_gave_a_chat(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _write(project_dir(home, VAULT), SID, [_user("u1", None, "spreadsheet help", 1)])
    catalog = Catalog(home, VAULT)
    names = {SID: "Quarterly budget"}

    named = catalog.run_search("quarterly", titles=names).hits
    assert [(hit.role, hit.title) for hit in named] == [("title", "Quarterly budget")]
    # The list shows only the new name, so the old title finds the message and not a title.
    body = catalog.run_search("spreadsheet", titles=names).hits
    assert [(hit.role, hit.title) for hit in body] == [("user", "Quarterly budget")]


@pytest.mark.parametrize(
    ("chats", "limit", "answer"),
    [
        (3, 2, ("partial", "hit_limit")),  # chats left unsearched
        (1, 1, ("partial", "hit_limit")),  # the last chat alone overfills the page
        (1, 2, ("ready", "")),  # everything searched and everything shown
    ],
)
def test_a_search_cut_at_the_hit_cap_says_so(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    chats: int,
    limit: int,
    answer: tuple[str, str],
) -> None:
    home = tmp_path / "home"
    for n in range(chats):
        # One title hit and one message hit in each chat.
        _write(project_dir(home, VAULT), _uuid(n), [_user("u1", None, "needle", 1)])
    monkeypatch.setattr(catalog_module, "SEARCH_LIMIT", limit)

    result = Catalog(home, VAULT).run_search("needle")

    assert (result.state, result.reason) == answer
    assert len(result.hits) == min(limit, 2 * chats)


def test_a_listed_chat_keeps_its_row_while_it_is_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    path = _write(project_dir(home, VAULT), SID, [_user("u1", None, "Plan the trip", 1)])
    reader = Catalog(home, VAULT)
    before = reader.list_sessions()
    assert before.state == "ready" and len(before.sessions) == 1
    with path.open("ab") as written:
        written.write(b"\n")
    scan = catalog_module._scan_row

    def written_meanwhile(*args: Any) -> Any:
        state = scan(*args)
        with path.open("ab") as written:
            written.write(b"\n")
        return state

    with monkeypatch.context() as patch:
        patch.setattr(catalog_module, "_scan_row", written_meanwhile)
        during = reader.list_sessions()
    assert (during.state, during.sessions) == ("ready", before.sessions)
    assert reader.list_sessions().state == "ready"


@pytest.mark.skipif(sys.platform != "win32", reason="MAX_PATH is a Windows limit")
def test_chats_of_a_folder_near_the_path_limit_are_listed(tmp_path: Path) -> None:
    home = tmp_path / "home"
    room = 240 - len(str(home / "projects"))
    vault = Path(("C:/Work/" + "/".join(["d" * 20] * 12))[:room].rstrip("/"))
    folder = project_dir(home, vault)
    assert len(folder.name) <= 200 and len(str(home / "projects" / folder.name)) < 248
    _write(folder, SID, [_user("u1", None, "Plan the trip", 1)])
    result = Catalog(home, vault).list_sessions()
    assert (result.state, [row.session_id for row in result.sessions]) == ("ready", [SID])


def _quoted(text: str) -> str:
    """A first message as the chat's next agent got it: `text` and up to 128 KiB of quote."""
    chat = [Exchange("codex", f"Hidden question {n}", "hidden words " * 40) for n in range(400)]
    return text + quote(chat)


def test_a_first_message_with_a_whole_quote_lists_titles_searches_and_opens(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    first = _user(_uuid(1), None, _quoted("Go on with the settings."), 1)
    path = _write(
        project_dir(tmp_path / "home", vault),
        SID,
        [first, _assistant(_uuid(2), _uuid(1), "I will.", 2)],
    )
    assert len(path.read_bytes().split(b"\n")[0]) > 130_000
    catalog = Catalog(tmp_path / "home", vault)

    [row] = catalog.sessions()
    assert (row.title, row.first_prompt) == ("Go on with the settings.",) * 2
    message, answer = catalog.history(SID).events
    assert message.data()["text"] == "Go on with the settings."
    assert message.data()["earlier"]["messages"][-1]["user"] == "Hidden question 399"
    assert answer.data()["text"] == "I will."
    assert [hit.role for hit in catalog.search("the settings")] == ["title", "user"]
    assert catalog.search("Hidden question") == catalog.search("conversation context") == []


def test_a_long_folder_is_found_past_a_first_message_with_a_whole_quote(tmp_path: Path) -> None:
    sanitized = re.sub("[^a-zA-Z0-9]", "-", str(Path(LONG_FOLDER)))
    written = Path(osfs.long_path(tmp_path / "projects" / (sanitized[:200] + "-zzzzzz")))
    # The CLI writes the folder after the message on the same line.
    first = _user(_uuid(1), None, _quoted("Go on."), 1, cwd=str(Path(LONG_FOLDER)))
    _write(written, LONG_ID, [first])

    assert project_dir(tmp_path, Path(LONG_FOLDER)).name == written.name


def test_a_chat_is_read_whole_in_one_page_for_a_quote(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    long = "word " * 5000
    lines = [_user(_uuid(1), None, long, 0), _assistant(_uuid(2), _uuid(1), long, 0)]
    for n in range(2, 60):
        lines += [
            _user(_uuid(2 * n - 1), _uuid(2 * n - 2), f"Question {n}", 1),
            _assistant(_uuid(2 * n), _uuid(2 * n - 1), f"Answer {n}", 1),
        ]
    lines += [
        _user(_uuid(200), _uuid(118), "Start it.", 2),
        _assistant(_uuid(201), _uuid(200), "Half", 2),
        _user(_uuid(202), _uuid(201), "[Request interrupted by user]", 2),
        _user(_uuid(203), _uuid(202), "Go on.", 3),
        _assistant(_uuid(204), _uuid(203), "You have hit your limit.", 3, isApiErrorMessage=True),
        _assistant(_uuid(205), _uuid(204), "A helper's words", 3, isSidechain=True),
    ]
    _write(project_dir(tmp_path / "home", vault), SID, lines)
    catalog = Catalog(tmp_path / "home", vault)

    page = catalog.whole_history(SID)
    assert (page.status, page.next_before_uuid) == ("complete", None)
    assert exchanges([history_item(event) for event in page.events], "claude") == [
        Exchange("claude", long, long),
        *(Exchange("claude", f"Question {n}", f"Answer {n}") for n in range(2, 60)),
        Exchange("claude", "Start it.", "Half\n\n[This reply was stopped.]"),
        Exchange("claude", "Go on.", "[This reply failed.]"),
    ]
    # Past the read budget only the end is read, and the quote says that messages are missing.
    monkeypatch.setattr(catalog_module, "FULL_READ_BYTES", 1000)
    monkeypatch.setattr(catalog_module, "TAIL_WINDOW_BYTES", 2500)
    tail = Catalog(tmp_path / "home", vault).whole_history(SID)
    assert tail.status == "partial"
    found = exchanges([history_item(event) for event in tail.events], "claude")
    assert found[0] == Gap(1)
    assert found[-1] == Exchange("claude", "Go on.", "[This reply failed.]")
    monkeypatch.undo()
    # A fork reads its source as far as the window shows it.
    assert _prompts(catalog.whole_history(SID, until=_ts(2)).events)[-1] == "Question 59"
    assert catalog.whole_history(LONG_ID).status == "missing"
