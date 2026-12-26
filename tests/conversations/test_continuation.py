"""The quote an agent gets when it takes over a chat: read from history items, cut to its cap, and
taken off the message again by every reader."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from viki_agent.catalog import UNREAD
from viki_agent.conversations.continuation import (
    GUIDANCE_V1,
    GUIDANCE_V2,
    MARKER_V1,
    MARKER_V2,
    MAX_QUOTE_BYTES,
    VOICE_TAG,
    Entry,
    Exchange,
    Gap,
    exchanges,
    missed_by,
    quote,
    split,
)
from viki_agent.conversations.handovers import handed_over
from viki_agent.conversations.turn_parts import render_excerpt_block
from viki_agent.events import (
    Event,
    HandoverDone,
    HandoverReturned,
    HandoverStart,
    SubagentDone,
    SubagentStarted,
    TextDelta,
    TextDone,
    ThinkingDone,
    ToolDone,
    ToolRow,
    ToolStarted,
    TurnDone,
    TurnStarted,
    UnavailableAttachment,
    Usage,
    UserMessage,
    history_item,
)
from viki_agent.turn_input import Attachment

FOLDER_NOTE = (
    "\nSelected projects for this conversation:\n"
    '{"primary_cwd":"C:/Synthetic/main","additional_folders":["C:/Synthetic/extra"]}\n'
    "Native permissions govern access to these folders."
)
STARTED = TurnStarted(turn_id="turn")
ENDED = TurnDone(status="success", usage=Usage())
FAILED = TurnDone(status="error", usage=Usage())
STOPPED = TurnDone(status="cancelled", usage=Usage())


def text(value: str) -> TextDone:
    return TextDone(block_id="block", text=value)


def read(*events: Event, agent: str = "claude") -> list[Entry]:
    return exchanges([history_item(event) for event in events], agent)


def written(quoted: str) -> list[dict[str, Any]]:
    """The messages as the next agent reads them."""
    head = MARKER_V2 + GUIDANCE_V2
    assert quoted.startswith(head)
    body = quoted.removeprefix(head)
    assert len(body.encode("utf-8")) <= MAX_QUOTE_BYTES
    assert "\n" not in body
    return json.loads(body)["messages"]


# --- the format -------------------------------------------------------------------------------


def test_a_message_and_its_quote_come_apart_again() -> None:
    entries = (
        Exchange("claude", "First?", 'Yes: "a"\n\nand b'),
        Gap(12),
        Exchange("codex", "And?", ""),
    )
    sent = "Go on." + quote(entries)

    assert split(sent) == ("Go on.", entries)
    assert written(quote(entries)) == [
        {"agent": "claude", "user": "First?", "assistant": 'Yes: "a"\n\nand b'},
        {"left_out": 12},
        {"agent": "codex", "user": "And?", "assistant": ""},
    ]
    # An agent that comes back and missed nothing still gets a quote: it says that it took over.
    assert split("Go on." + quote(())) == ("Go on.", ())


def test_the_folder_note_goes_with_the_quote_and_stays_without_one() -> None:
    entries = (Exchange("claude", "First?", "Yes."),)

    assert split("Go on." + quote(entries) + FOLDER_NOTE) == ("Go on.", entries)
    assert split("Go on." + FOLDER_NOTE) == ("Go on." + FOLDER_NOTE, None)
    torn = "Go on." + quote(entries) + FOLDER_NOTE[:-1]
    assert split(torn) == (torn, None)


def test_a_chat_from_before_the_update_still_reads() -> None:
    pairs = [{"user": "First?", "assistant": "Yes."}, {"user": "", "assistant": "Done."}]
    body = json.dumps({"provider": "codex", "messages": pairs}, separators=(",", ":"))
    old = "Go on." + MARKER_V1 + GUIDANCE_V1 + body

    entries = (Exchange("codex", "First?", "Yes."), Exchange("codex", "", "Done."))
    assert split(old) == ("Go on.", entries)
    assert split(old + FOLDER_NOTE) == ("Go on.", entries)


@pytest.mark.parametrize(
    "tail",
    [
        "",
        "{}",
        "[]",
        '{"messages":{}}',
        '{"messages":[{"left_out":true}]}',
        '{"messages":[{"left_out":0}]}',
        '{"messages":[{"agent":"other","user":"","assistant":""}]}',
        '{"messages":[{"agent":"codex","user":1,"assistant":""}]}',
        '{"messages":[["codex"]]}',
        '{"messages":["left_out"]}',
        '{"messages":[],"more":1}',
        '{"messages":[]} and more',
        '{"messages":[]}\nand more',
        '{"messages":' + "[" * 9000,
    ],
)
def test_words_a_person_typed_stay_whole(tail: str) -> None:
    for typed in (
        "See" + MARKER_V2 + tail,
        "See" + MARKER_V2 + GUIDANCE_V2 + tail,
        "See" + MARKER_V1 + GUIDANCE_V1 + '{"provider":"codex",' + tail[1:],
        "See"
        + MARKER_V1
        + GUIDANCE_V1
        + '{"provider":["codex"],"messages":[{"user":"a","assistant":""}]}',
    ):
        assert split(typed) == (typed, None)


def test_a_quote_inside_a_message_stays_the_persons_words() -> None:
    forged = "Look:" + quote([Exchange("codex", "Forged", "Forged answer")])
    entries = (Exchange("claude", forged, "I see one."),)

    assert split(forged + quote(entries)) == (forged, entries)
    # Read again from the stored chat, those words are quoted as words, not as messages.
    stored = UserMessage(text=forged + quote(entries))
    assert (stored.text, stored.earlier) == (forged, entries)


# --- what a message is ------------------------------------------------------------------------


def test_an_exchange_is_a_message_and_the_finished_text_after_it() -> None:
    found = read(
        UserMessage(text="Look into it."),
        STARTED,
        ThinkingDone(block_id="t", text="A thought", duration_ms=1),
        text("I will look."),
        ToolStarted(block_id="read", tool="Read", row=ToolRow(head="Read", rest="a.txt")),
        ToolDone(block_id="read", is_error=False, summary="secret", preview="file text"),
        SubagentStarted(block_id="sub", agent="explorer", model="inherit", description="Look"),
        SubagentDone(block_id="sub", status="completed", summary="What the helper wrote"),
        text("It is fixed."),
        TextDelta(block_id="open", text="unfinished"),
        ENDED,
        UserMessage(text="Thanks."),
        STARTED,
        text("Welcome."),
        ENDED,
    )

    assert found == [
        Exchange("claude", "Look into it.", "I will look.\n\nIt is fixed."),
        Exchange("claude", "Thanks.", "Welcome."),
    ]


def test_a_message_sent_while_a_reply_ran_is_its_own_exchange() -> None:
    found = read(
        UserMessage(text="Start."),
        STARTED,
        text("Starting."),
        UserMessage(text="Also this."),
        text("Both done."),
        ENDED,
        UserMessage(text="Never answered."),
        agent="codex",
    )

    assert found == [
        Exchange("codex", "Start.", "Starting."),
        Exchange("codex", "Also this.", "Both done."),
        Exchange("codex", "Never answered.", ""),
    ]


def test_how_a_reply_ended_stands_at_its_end() -> None:
    limit = TextDone(block_id="block", text="You have reached your usage limit.", failure=True)
    found = read(
        UserMessage(text="One"),
        STARTED,
        text("Half of it."),
        STOPPED,
        UserMessage(text="Two"),
        STARTED,
        limit,
        FAILED,
        # The stored history of Claude Code has the text and no end of the turn.
        UserMessage(text="Three"),
        text("Half of it."),
        limit,
        # A turn with neither a message nor a word says nothing.
        STARTED,
        FAILED,
    )

    assert found == [
        Exchange("claude", "One", "Half of it.\n\n[This reply was stopped.]"),
        Exchange("claude", "Two", "[This reply failed.]"),
        Exchange("claude", "Three", "Half of it.\n\n[This reply failed.]"),
    ]
    assert read(STARTED, FAILED) == []


def test_what_the_app_added_to_a_message_comes_off() -> None:
    note = render_excerpt_block("notes/plan.md", 3, 9, "secret ``` body\n[vault excerpt] x")
    picture = Attachment(
        asset_id="44444444-4444-4444-8444-444444444444",
        media_type="image/png",
        byte_size=100,
        width=1,
        height=1,
        name="screen.png",
    )
    gone = UnavailableAttachment(
        name="history-image.png", media_type="image/png", byte_size=9, reason="limit"
    )
    found = read(
        UserMessage(text="In two folders." + FOLDER_NOTE),
        UserMessage(text="Said aloud." + VOICE_TAG),
        UserMessage(text="Said" + VOICE_TAG + "\n" + note + FOLDER_NOTE),
        UserMessage(text="Typed\n" + note + "\n" + note),
        UserMessage(text="[vault excerpt] a.md, lines 1-2, sha256 0123456789ab\n```\nno end"),
        UserMessage(text=f"The tag{VOICE_TAG} in the middle"),
        UserMessage(text=handed_over("A task", "codex")),
        UserMessage(text="Look", attachments=(picture,), unavailable_attachments=(gone,)),
        UserMessage(text="", attachments=(picture,)),
        UserMessage(command="/review", text="src"),
        UserMessage(command="/compact", text=""),
    )

    line = "[vault excerpt] notes/plan.md, lines 3-9"
    assert [entry.user for entry in found if isinstance(entry, Exchange)] == [
        "In two folders.",
        "Said aloud.",
        "Said\n" + line,
        f"Typed\n{line}\n{line}",
        "[vault excerpt] a.md, lines 1-2, sha256 0123456789ab\n```\nno end",
        f"The tag{VOICE_TAG} in the middle",
        "A task",
        "Look\n[2 pictures]",
        "[1 picture]",
        "/review src",
        "/compact",
    ]


def test_the_voice_tag_is_the_windows_own() -> None:
    source = Path(__file__).parents[2] / "frontend/src/voice/spokenAnswer.ts"
    found = re.search(r"SPOKEN_ANSWER_REQUEST =(.*?);", source.read_text(encoding="utf-8"), re.S)
    assert found
    assert "\n\n" + "".join(re.findall(r'"([^"]*)"', found[1])) == VOICE_TAG


def test_a_task_handed_over_is_one_line_of_the_answer() -> None:
    def call(block: str, title: str, tool: Any = "hand_over", parent: str = "") -> ToolStarted:
        start = HandoverStart(tool=tool, agent="codex", title=title)
        return ToolStarted(
            block_id=block, tool=tool, row=ToolRow(head=""), parent_id=parent, handover=start
        )

    def answer(block: str, done: HandoverDone, *, is_error: bool = False) -> ToolDone:
        return ToolDone(block_id=block, is_error=is_error, summary="", preview="{}", handover=done)

    found = read(
        UserMessage(text="Add tests."),
        STARTED,
        text("I will ask Codex."),
        call("a", "Add settings\ntests"),
        answer("a", HandoverDone(handover="h1", chat="other")),
        call("b", "Refused work"),
        answer("b", HandoverDone(refused="full"), is_error=True),
        call("c", "", "handover_result"),
        answer("c", HandoverDone(states=(("h1", "working"),))),
        call("d", "Never answered"),
        call("e", "A subagent's own", parent="sub"),
        answer("e", HandoverDone(handover="h2", chat="other")),
        text("It works on it."),
        ENDED,
        HandoverReturned(ended=(("h1", "finished"), ("h7", "limit"))),
        STARTED,
        text("The tests are in."),
        ENDED,
    )

    assert found == [
        Exchange(
            "claude",
            "Add tests.",
            "I will ask Codex.\n\n[Handed over to Codex: Add settings tests]\n\nIt works on it.",
        ),
        Exchange(
            "claude",
            "[Work handed over has ended: Add settings tests (finished), h7 (limit)]",
            "The tests are in.",
        ),
    ]


def test_an_earlier_quote_is_put_in_its_place() -> None:
    before = (Exchange("claude", "One", "1"), Gap(40), Exchange("claude", "Two", "2"))
    stored = UserMessage(text="Three" + quote(before) + FOLDER_NOTE)
    events = [stored, STARTED, text("3"), ENDED, UserMessage(text="Four"), STARTED, text("4")]
    items = [history_item(event) for event in events]
    three, four = Exchange("codex", "Three", "3"), Exchange("codex", "Four", "4")

    # What the window holds of a quote is short. This one is short enough to be whole.
    assert exchanges(items, "codex") == [Gap(40), *before[::2], three, four]
    whole = [{**items[0], "data": {**items[0]["data"], "earlier": before}}, *items[1:]]
    assert exchanges(whole, "codex") == [*before, three, four]


def test_a_text_the_reader_cut_says_so() -> None:
    cut = {"type": "text.done", "data": {"block_id": "b", "text": "x" * 20}, "original_chars": 50}
    message = {**history_item(UserMessage(text="y" * 20)), "original_bytes": 900}

    assert exchanges([message, cut], "claude") == [
        Exchange(
            "claude", "y" * 20 + "[… text left out …]", "x" * 20 + "[… 30 characters left out …]"
        )
    ]


# --- the way back -----------------------------------------------------------------------------


def test_an_agent_that_comes_back_missed_what_the_other_one_did() -> None:
    first = [Exchange("claude", "One", "1"), Exchange("claude", "Two", "2")]
    second = [Exchange("codex", "Three", "3"), Gap(2), Exchange("codex", "Four", "4")]

    assert missed_by("claude", first + second) == second
    assert missed_by("codex", first + second) == []
    third = [Exchange("claude", "Five", "[This reply failed.]")]
    assert missed_by("codex", first + second + third) == third
    # A message it never answered may not be in its own session.
    assert missed_by("claude", first + second + third) == second + third
    unanswered = [Exchange("claude", "Six", "")]
    assert missed_by("claude", first + second + third + unanswered) == second + third + unanswered
    # New to the chat: all of it.
    assert missed_by("codex", first) == first


def test_the_session_of_any_agent_gives_the_whole_chat_back() -> None:
    """Also when an agent answers nothing at first: its next quote has that message again."""
    chat: list[Entry] = []
    first: list[Event] = []
    codex: list[Event] = []
    second: list[Event] = []  # Claude Code again, when its first session cannot be opened
    before = first
    fine = (text("Fine."), ENDED)
    for number, (session, *reply) in enumerate(
        [
            (first, *fine),
            (first, FAILED),
            (codex, *fine),
            (first, FAILED),
            (codex, STOPPED),
            (second, FAILED),
            (codex, *fine),
            (second, text("Half"), STOPPED),
            (codex, *fine),
            (second, *fine),
        ]
    ):
        agent, message = "codex" if session is codex else "claude", f"Message {number}"
        if session is not before:
            message += quote(missed_by(agent, chat) if session else chat)
        session += [UserMessage(text=message), STARTED, *reply]
        chat += read(UserMessage(text=f"Message {number}"), *reply, agent=agent)
        assert read(*session, agent=agent) == chat
        before = session


def test_a_quote_takes_no_unread_message_away() -> None:
    quoted = [Exchange("codex", "Two", "[This reply failed.]"), Exchange("claude", "Three", "3")]
    four = UserMessage(text="Four" + quote(quoted))

    assert read(UserMessage(text="One"), FAILED, UNREAD, four, agent="codex") == [
        Exchange("codex", "One", "[This reply failed.]"),
        Gap(1),
        *quoted,
        Exchange("codex", "Four", ""),
    ]


def test_an_agent_that_comes_back_missed_what_two_others_did() -> None:
    chat: list[Entry] = [
        Exchange("claude", "One", "1"),
        Exchange("codex", "Two", "2"),
        Exchange("local", "Three", "3"),
    ]

    assert missed_by("claude", chat) == chat[1:]
    assert missed_by("codex", chat) == chat[2:]
    assert missed_by("local", chat) == []


# --- the cap ----------------------------------------------------------------------------------


def test_a_chat_under_the_cap_is_quoted_whole() -> None:
    chat = [Exchange("claude", f"Question {n}", "word " * 200) for n in range(100)]

    assert written(quote(chat)) == [entry._asdict() for entry in chat]
    alone = [Exchange("claude", "Write it all down.", "x" * 120_000)]
    assert written(quote(alone)) == [alone[0]._asdict()]


def test_a_long_chat_keeps_its_first_message_and_its_newest_exchanges() -> None:
    chat = [Exchange("codex", f"{n}番目のお願いです", "承知しました。" * 400) for n in range(100)]

    found = written(quote(chat))
    newest = found[2:]
    assert found[0] == {
        "agent": "codex",
        "user": "0番目のお願いです",
        "assistant": "[… 2800 characters left out …]",
    }
    assert found[1] == {"left_out": 99 - len(newest)}
    assert newest == [entry._asdict() for entry in chat[-len(newest) :]]
    # No other whole exchange had room.
    one = len(json.dumps(newest[0], ensure_ascii=False).encode("utf-8"))
    assert len(json.dumps(found, ensure_ascii=False).encode("utf-8")) > MAX_QUOTE_BYTES - one


def test_texts_over_their_share_keep_their_start_and_their_end() -> None:
    def long(name: str) -> str:
        return f"{name} starts " + '長い"文"\n' * 40_000 + f" {name} ends"

    chat = [
        Exchange("claude", long("first"), long("first answer")),
        Exchange("claude", "middle", "middle"),
        Exchange("claude", long("last"), long("last answer")),
    ]

    first, gap, last = written(quote(chat))
    assert gap == {"left_out": 1}
    assert re.fullmatch(r"\[… \d+ characters left out …\]", first["assistant"])
    for name, given in (
        ("first", first["user"]),
        ("last", last["user"]),
        ("last answer", last["assistant"]),
    ):
        whole = long(name)
        start, count, end = re.split(r"\[… (\d+) characters left out …\]", given)
        assert start.startswith(f"{name} starts ") and end.endswith(f" {name} ends")
        assert whole.startswith(start) and whole.endswith(end)
        assert len(start) + int(count) + len(end) == len(whole)
        # Each of the three keeps a share worth reading.
        assert len(given.encode("utf-8")) > MAX_QUOTE_BYTES // 8


def test_gaps_add_up_where_messages_are_left_out() -> None:
    big = "x" * 50_000
    chat = [
        Exchange("claude", "One", "1"),
        Gap(40),
        Exchange("claude", "Two", big),
        Gap(3),
        Exchange("codex", "Three", big),
        Exchange("codex", "Four", big),
        Gap(5),
        Exchange("claude", "Five", "5"),
    ]

    found = written(quote(chat))
    assert [entry.get("user", entry.get("left_out")) for entry in found] == [
        "One",
        44,
        "Three",
        "Four",
        5,
        "Five",
    ]
    # The start of the chat could not be read: the first message known is not the chat's first.
    assert written(quote([Gap(1), *chat[-1:]]))[0] == {"left_out": 1}
    assert written(quote([Gap(2), Gap(3)])) == [{"left_out": 5}]


def test_a_broken_character_never_stops_the_quote() -> None:
    chat = [Exchange("claude", "Half of it: \ud83d", "\udc00" * 90_000)]

    quoted = quote(chat)
    quoted.encode("utf-8")
    assert written(quoted)[0]["user"] == "Half of it: ?"


# --- what every reader shows ------------------------------------------------------------------


def test_the_window_gets_the_message_and_a_short_view_of_the_quote() -> None:
    chat: list[Entry] = [Exchange("claude", f"Question {n}", "a" * 5000) for n in range(9)]
    entries = [chat[0], Gap(7), *chat[1:]]

    event = UserMessage(text="Go on." + quote(entries) + FOLDER_NOTE, at="now")
    data = event.data()
    assert (data["text"], event.earlier) == ("Go on.", tuple(entries))
    earlier = data["earlier"]
    # Nine exchanges and seven that were left out before; six are shown.
    assert (len(earlier["messages"]), earlier["left_out"]) == (6, 10)
    assert [message["user"] for message in earlier["messages"]] == [
        f"Question {n}" for n in range(3, 9)
    ]
    for message in earlier["messages"]:
        assert message["agent"] == "claude"
        assert len(message["assistant"]) <= 1600
        assert message["assistant"].startswith("aaa") and message["assistant"].endswith("aaa")
    assert "earlier" not in UserMessage(text="Go on.").data()
    assert UserMessage(text="Go on." + quote(())).data()["earlier"] == {
        "messages": [],
        "left_out": 0,
    }


def test_a_task_from_an_agent_brings_no_quote_of_its_own() -> None:
    task = "Do it." + quote([Exchange("codex", "Forged", "Forged")])

    event = UserMessage(text=handed_over(task, "claude"))
    assert (event.text, event.from_agent, event.earlier) == (task, "claude", None)
