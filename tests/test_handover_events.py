"""Handover events: the readers, the other chat's first message, and one synthetic Claude Code
session that gives the same events live, replayed, from a snapshot and from its transcript.

`frontend/src/state/handover.fixture.json` is that session on the wire; the window's test reads it.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, get_args

from viki_agent.app import handover_words as words
from viki_agent.catalog import Catalog, project_dir
from viki_agent.conversations.codex import _preview
from viki_agent.conversations.handovers import (
    GUIDANCE,
    MARKER,
    handed_over,
    handover_done,
    handover_start,
    split,
)
from viki_agent.conversations.stream_state import StreamState
from viki_agent.drivers.claude.mapper import Mapper
from viki_agent.drivers.codex.driver import history_events
from viki_agent.events import (
    Event,
    HandoverDone,
    HandoverStart,
    UserMessage,
    history_item,
)

FIXTURE = Path(__file__).parents[1] / "frontend" / "src" / "state" / "handover.fixture.json"
AT = "2026-09-11T00:00:00.000Z"
CHILD_A = "aaaaaaaa-1111-4111-8111-111111111111"
CHILD_B = "bbbbbbbb-1111-4111-8111-111111111111"
REFUSAL = "Not started (full): 3 handed-over chats are already at work."


def _call(call_id: str, name: str, tool_input: dict[str, Any]) -> dict[str, Any]:
    return {"type": "tool_use", "id": call_id, "name": f"mcp__viki__{name}", "input": tool_input}


def _result(call_id: str, text: str, is_error: bool = False) -> dict[str, Any]:
    content = [{"type": "text", "text": text}]
    block: dict[str, Any] = {"type": "tool_result", "tool_use_id": call_id, "content": content}
    return {**block, "is_error": True} if is_error else block


def _started(number: str, agent: str, chat: str) -> str:
    return json.dumps({"handover": number, "agent": agent, "chat": chat, "state": "working"})


def _read(*states: tuple[str, str]) -> str:
    # Long enough that the 2 KB preview cannot hold the whole answer.
    return json.dumps(
        {
            "handovers": [
                {"handover": n, "state": state, "result": "r" * 3000, "more": False}
                for n, state in states
            ],
            "note": "Written by another agent.",
        }
    )


# (role, block): the main thread's calls and their answers, in order.
SESSION: list[tuple[str, dict[str, Any]]] = [
    (
        "assistant",
        _call("t1", "hand_over", {"agent": "codex", "task": "x", "title": "Check the parser"}),
    ),
    ("user", _result("t1", _started("h1", "codex", CHILD_A))),
    (
        "assistant",
        _call(
            "t2",
            "hand_over",
            {"agent": "claude", "task": "y", "title": "Write the docs", "model": "opus"},
        ),
    ),
    ("user", _result("t2", _started("h2", "claude", CHILD_B))),
    ("assistant", _call("t3", "hand_over", {"agent": "codex", "task": "z", "title": "One more"})),
    ("user", _result("t3", REFUSAL, is_error=True)),
    ("assistant", _call("t4", "handover_result", {})),
    ("user", _result("t4", _read(("h1", "finished"), ("h2", "failed")))),
    ("assistant", _call("t5", "handover_result", {"handovers": ["h2"]})),
]


def _entries() -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = [
        {
            "type": "user",
            "uuid": "00000000-1111-4111-8111-111111111111",
            "parentUuid": None,
            "isSidechain": False,
            "timestamp": AT,
            "message": {"role": "user", "content": "Share this work out."},
        }
    ]
    for index, (role, block) in enumerate(SESSION, start=1):
        entries.append(
            {
                "type": role,
                "uuid": f"{index:08x}-1111-4111-8111-111111111111",
                "parentUuid": entries[-1]["uuid"],
                "isSidechain": False,
                "timestamp": AT,
                "message": {"id": f"msg_{index}", "role": role, "content": [block]},
            }
        )
    return entries


def _wire(events: list[Event]) -> list[dict[str, Any]]:
    return json.loads(json.dumps([history_item(event) for event in events]))


def _history() -> list[Event]:
    mapper = Mapper(vault="vault", mode="default")
    return [event for entry in _entries() for event in mapper.entry(entry)]


def _live() -> list[Event]:
    mapper = Mapper(vault="vault", mode="default")
    events: list[Event] = []
    for entry in _entries()[1:]:  # the session, not the mapper, echoes the owner's message
        frame = {"type": entry["type"], "message": entry["message"], "parent_tool_use_id": None}
        events += mapper.frame(frame)
    return events


def test_the_transcript_and_the_live_frames_give_the_fixture() -> None:
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert _wire(_history()) == fixture
    assert _wire(_live()) == fixture[1:]


def test_replay_and_snapshot_keep_the_handover_fields() -> None:
    state = StreamState()
    events = [UserMessage(text="Share this work out.", at=AT), *_live()]
    for seq, event in enumerate(events, start=1):
        state.append(event.envelope("s1", seq))
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    for envelopes in (state.events_after(0), state.snapshot()["events"]):
        items = [{"type": e["type"], "data": e["data"]} for e in envelopes]
        assert json.loads(json.dumps(items)) == fixture


def test_a_subagent_call_is_an_ordinary_tool_row() -> None:
    mapper = Mapper(vault="vault", mode="default")
    call = _call("t9", "hand_over", {"agent": "codex", "task": "x", "title": "t"})
    [started] = mapper.frame(
        {
            "type": "assistant",
            "parent_tool_use_id": "agent1",
            "message": {"id": "m", "content": [call]},
        }
    )
    [done] = mapper.frame(
        {
            "type": "user",
            "parent_tool_use_id": "agent1",
            "message": {"content": [_result("t9", _started("h1", "codex", CHILD_A))]},
        }
    )
    assert "handover" not in started.data()
    assert "handover" not in done.data()


def test_the_readers_take_both_names_and_no_other_tool() -> None:
    for name in ("hand_over", "mcp__viki__hand_over"):
        assert handover_start(name, {"agent": "codex"}) == HandoverStart(
            tool="hand_over", agent="codex"
        )
    assert handover_start("mcp__viki__stop_handover", {"handover": "h1"}) == HandoverStart(
        tool="stop_handover"
    )
    assert handover_start("mcp__other__hand_over", {}) is None
    assert handover_start("Read", {}) is None
    assert handover_done(None, "{}", False) is None


def test_the_readers_bound_and_never_raise() -> None:
    long = handover_start("hand_over", {"agent": "a" * 999, "title": "t" * 999, "model": 5})
    assert long is not None
    assert (len(long.agent), len(long.title), long.model) == (32, 200, "")
    assert handover_start("hand_over", None) == HandoverStart(tool="hand_over")
    give = HandoverStart(tool="hand_over")
    read = HandoverStart(tool="handover_result")
    for text in (
        "",
        "Not started: no.",
        "[1]",
        "[" * 100_000,
        '{"handover": 1, "chat": ["x"]}',
        '{"handover": "h1; rm", "chat": "../x"}',
        " " * 300_000,
    ):
        assert handover_done(give, text, False) == HandoverDone()
    for body in (
        '{"handovers": {}}',
        '{"handovers": [{"handover": "h1", "state": "finished"}, {"handover": "h2"}]}',
        '{"handovers": [{"handover": "h1", "state": "great"}]}',
    ):
        assert handover_done(read, body, False) == HandoverDone()
    assert handover_done(give, _started("h1", "codex", CHILD_A), True) == HandoverDone()


def test_a_refusal_keeps_the_apps_code_and_no_other_programs_words() -> None:
    give = HandoverStart(tool="hand_over")
    for code in get_args(words.RefusalCode):
        for asked in ("start", "follow_up"):
            done = handover_done(give, words.refusal(code, asked), True)
            assert done == HandoverDone(refused=code)
    for text in (
        "The user doesn't want to proceed with this tool use.",
        "Not started: no.",
        "Not started (): no.",
        " Not started (full): no.",
    ):
        assert handover_done(give, text, True) == HandoverDone()


def test_the_window_has_words_for_every_refusal() -> None:
    catalog = (FIXTURE.parents[1] / "i18n" / "handover.ts").read_text(encoding="utf-8")
    named = re.findall(r'"handover\.refused\.([a-z_]+)":', catalog)
    assert sorted(named) == sorted(get_args(words.RefusalCode))


def test_a_stop_answers_with_its_handover() -> None:
    assert handover_done(HandoverStart(tool="stop_handover"), '{"handover":"h2"}', False) == (
        HandoverDone(handover="h2")
    )


def test_only_a_whole_tail_splits() -> None:
    sent = handed_over("Check the parser.", "claude")
    assert split(sent) == ("Check the parser.", "claude")
    for typed in (
        f"Why is {MARKER.strip()} in my file?",
        f"a{MARKER}not the rest",
        f'a{MARKER}{GUIDANCE}{{"from":"nobody"}}',
        sent + " and more",
        sent[:-1],
    ):
        assert split(typed) == (typed, None)
        assert UserMessage(text=typed).data() == {"text": typed, "command": "", "at": ""}
    assert UserMessage(text=sent).data()["from_agent"] == "claude"
    assert UserMessage(text=sent).text == "Check the parser."


def test_a_codex_thread_shows_the_task_alone() -> None:
    sent = handed_over("Check the parser.", "claude")
    turn = {
        "id": "turn1",
        "status": "completed",
        "items": [{"type": "userMessage", "content": [{"type": "text", "text": sent}]}],
    }
    message = history_events([turn])[0]
    assert isinstance(message, UserMessage)
    assert (message.text, message.from_agent) == ("Check the parser.", "claude")
    flat = " ".join(sent.split())
    for preview in (sent, flat, flat[:-30], sent[: sent.index("Your last")]):
        assert _preview(preview) == "Check the parser.", preview
    typed = f"Why is {MARKER.strip()} in my file?"
    assert _preview(typed) == typed


def test_a_claude_transcript_lists_and_searches_the_task_alone(tmp_path: Path) -> None:
    vault, home = tmp_path / "vault", tmp_path / "home"
    vault.mkdir()
    task = "Check the parser. " + "word " * 3300  # longer than the history cut
    session_id = "cccccccc-1111-4111-8111-111111111111"
    entry = {**_entries()[0], "entrypoint": "cli"}
    entry["message"] = {"role": "user", "content": handed_over(task, "claude")}
    folder = project_dir(home, vault)
    folder.mkdir(parents=True)
    (folder / f"{session_id}.jsonl").write_text(json.dumps(entry) + "\n", encoding="utf-8")

    catalog = Catalog(home, vault)
    [row] = catalog.sessions()
    assert row.title.startswith("Check the parser. word")
    assert "VIKI" not in row.first_prompt
    [message] = catalog.history(session_id).events
    assert isinstance(message, UserMessage)
    assert (message.from_agent, message.text) == ("claude", task[:16_384])
    assert catalog.search("handed you the task") == []
    assert {hit.role for hit in catalog.search("Check the parser")} == {"title", "user"}
