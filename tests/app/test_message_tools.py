"""What `message_chat` checks and answers (`app/message_tools.py`). The whole way through the server
is `tests/test_chat_messages_server.py`."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast, get_args

import pytest

from viki_agent.app import message_words as words
from viki_agent.app.message_tools import (
    MAX_MESSAGE_CHARS,
    Chat,
    ChatState,
    JoinedTools,
    MessageTools,
    Refused,
    chats_of,
    checked,
    find,
)
from viki_agent.conversations.chat_messages import from_chat
from viki_agent.drivers.app_tools import (
    MSG_NOT_OFFERED,
    AppTool,
    AppToolAnswer,
    AppToolCall,
    AppToolCard,
    Ask,
)
from viki_agent.events import ChatPart, SessionRow
from viki_agent.session import CommandDispatchRejected, CommandDispatchResult, SessionActor
from viki_agent.turn_input import TurnInput, coerce

HANG_GUARD_S = 30.0
OWN = "00000000-0000-4000-8000-000000000000"


def ident(number: int) -> str:
    return f"{number:08d}-0000-4000-8000-000000000000"


def chat(number: int, title: str, state: ChatState = "closed", **more: Any) -> Chat:
    session_id = OWN if number == 0 else ident(number)
    fields: dict[str, Any] = {
        "session_id": session_id,
        "title": title,
        "agent": "codex",
        "state": state,
        "used": f"2026-12-27T10:00:{number:02d}.000Z",
        "sessions": frozenset({session_id}),
    }
    return Chat(**(fields | more))


def row(number: int, title: str = "Release", **more: Any) -> SessionRow:
    fields: dict[str, Any] = {
        "session_id": ident(number),
        "title": title,
        "first_prompt": "",
        "entrypoint": "cli",
        "modified": "2026-12-27T10:00:00.000Z",
        "cli_version": "",
        "other": False,
    }
    return SessionRow(**(fields | more))


ME = chat(0, "T3 plan", "at work")
USED = datetime(2026, 12, 27, 10, tzinfo=UTC).astimezone().strftime("%Y-%m-%d %H:%M")


@pytest.mark.parametrize(
    ("named", "chats", "number"),
    [
        ("release", [chat(1, "Release  0.3")], 1),
        ("RELEASE 0.3", [chat(1, "Release 0.3"), chat(2, "Release 0.3 notes")], 1),
        # An equal closed title comes before a part of an open one.
        ("release", [chat(1, "Release"), chat(2, "Release notes", "idle")], 1),
        ("release", [chat(1, "Release"), chat(2, "Release", "idle"), chat(3, "Release")], 2),
        ("release", [chat(1, "The release"), chat(2, "Release notes", "at work")], 2),
        (ident(2), [chat(1, ident(2), "idle"), chat(2, "Else")], 2),
        (ident(2)[:8], [chat(1, "Release 00000002", "idle"), chat(2, "Else")], 2),
        # The caller's own title fits too: the user means the other one.
        ("plan", [chat(1, "Plan B")], 1),
    ],
)
def test_the_chat_that_is_meant(named: str, chats: list[Chat], number: int) -> None:
    assert find(named, [ME, *chats], OWN).session_id == ident(number)


@pytest.mark.parametrize(
    ("named", "chats", "code", "listed"),
    [
        ("docs", [chat(1, "A"), chat(2, "B", "idle"), chat(3, "C")], "no_such_chat", [2, 3, 1]),
        ("", [chat(1, "A")], "no_such_chat", [1]),
        (ident(1)[:7], [chat(1, "A")], "no_such_chat", [1]),
        (
            "release",
            [chat(1, "Release a", "idle"), chat(2, "Release b", "idle"), chat(3, "Release c")],
            "several_chats",
            [2, 1, 3],
        ),
        ("release", [chat(1, "Release"), chat(2, "Release")], "several_chats", [2, 1]),
        ("t3 plan", [chat(1, "Else")], "own_chat", []),
        ("t3", [chat(1, "Else")], "own_chat", []),
        (OWN, [chat(1, "Else")], "own_chat", []),
        ("x", [chat(n, f"Chat {n}") for n in range(1, 15)], "no_such_chat", [*range(14, 4, -1)]),
    ],
)
def test_none_or_several_name_the_chats_instead(
    named: str, chats: list[Chat], code: str, listed: list[int]
) -> None:
    with pytest.raises(Refused) as refused:
        find(named, [ME, *chats], OWN)
    assert refused.value.code == code
    assert [one.session_id for one in refused.value.chats] == [ident(n) for n in listed]


def test_an_earlier_part_of_the_callers_chat_is_the_callers_chat() -> None:
    mine = chat(1, "T3 plan", sessions=frozenset({ident(1), OWN}))
    with pytest.raises(Refused, match="own_chat"):
        find("t3 plan", [mine], OWN)


def test_only_the_users_own_chats_are_offered() -> None:
    part = ChatPart(session_id=ident(20), provider="claude", model=None)
    rows = [
        row(1),
        row(2, other=True),
        row(3, bot=True),
        row(4, bot_id="b"),
        row(5, asked_by=OWN),
        row(6),  # a worker
        row(7),  # archived
        row(8, "First words", provider="codex", parts=[part]),
        row(9, " \u202e\n"),
    ]
    labels: list[dict[str, object]] = [
        {"session_id": ident(7), "title": "", "archived": True},
        {"session_id": ident(8), "title": "My own  name", "archived": False},
        {"session_id": ident(1), "title": "", "archived": False},
    ]
    found = chats_of(rows, labels, {ident(6)}, lambda _id: "idle")
    assert [(one.session_id, one.title) for one in found] == [
        (ident(1), "Release"),
        (ident(8), "My own name"),
        (ident(9), "Untitled session"),
    ]
    assert found[1].agent == "codex" and found[1].sessions == {ident(8), ident(20)}


@pytest.mark.parametrize(
    ("message", "code"),
    [
        (None, "empty"),
        (3, "empty"),
        (" \n\t", "empty"),
        ("x" * (MAX_MESSAGE_CHARS + 1), "too_long"),
        ("/clear", "command"),
        ("\n  /deploy now", "command"),
        ("!rm x", "command"),
        ("Look\x1b[8m", "hidden_text"),
        ("Look\U000e0041", "hidden_text"),
        ("Look\u202e", "hidden_text"),
        ("Look\ud800", "hidden_text"),
        *(
            (f"Look{hidden}", "hidden_text")
            for hidden in "\u034f\u115f\u17b4\u180b\u2065\u3164\uffa0"
        ),
    ],
)
def test_a_message_that_the_card_or_the_other_agent_would_misread(
    message: object, code: str
) -> None:
    with pytest.raises(Refused, match=code):
        checked(message)


def test_an_ordinary_message_goes_out_as_it_is() -> None:
    for text in ("x" * MAX_MESSAGE_CHARS, "見て 👩‍💻 ⚠️\n\tthen /run", "a/b! "):
        assert checked(text) == text
    assert checked("one\r\ntwo") == "one\ntwo"


class Actor:
    """The other chat, as `MessageTools` reaches it."""

    generation = "generation"

    def __init__(self) -> None:
        self.busy = False
        self.sent: list[str] = []
        self.result: object = CommandDispatchResult("unknown", "native_unconfirmed")
        self.fails_early = False
        self.waits = False
        self.gate = asyncio.Event()
        self.gate.set()

    async def send_command(
        self,
        *,
        expected_generation: str,
        accept: Callable[[], Awaitable[TurnInput]],
        dispatch_intent: Callable[[], Awaitable[None]],
        on_wait: Callable[[], None],
    ) -> CommandDispatchResult:
        assert expected_generation == self.generation
        text = coerce(await accept()).text
        if self.fails_early:
            raise RuntimeError
        await dispatch_intent()
        if self.waits:
            on_wait()
        await self.gate.wait()
        self.sent.append(text)
        if isinstance(self.result, Exception):
            raise self.result
        assert isinstance(self.result, CommandDispatchResult)
        return self.result


class Rig:
    def __init__(self) -> None:
        self.actor = Actor()
        self.chats: list[Chat] = [ME, chat(1, "Release", "idle")]
        self.opened: list[Chat] = []
        self.cards: list[AppToolCard] = []
        self.says_yes = True
        self.unavailable = False
        self.unreadable = False
        self.went_on = False
        self.app = MessageTools(self.listed, self.open, self.left)

    async def listed(self) -> list[Chat]:
        if self.unreadable:
            raise RuntimeError
        return self.chats

    async def open(self, chat: Chat) -> SessionActor:
        self.opened.append(chat)
        if self.unavailable:
            raise RuntimeError
        return cast(SessionActor, self.actor)

    async def left(self, chat: Chat) -> bool:
        assert self.opened == [chat]
        return self.went_on

    async def ask(self, card: AppToolCard) -> bool:
        self.cards.append(card)
        self.chats = [replace(one, title="Renamed") for one in self.chats]  # meanwhile
        return self.says_yes

    async def call(self, chat: object = "release", message: object = "Rebase.") -> AppToolAnswer:
        tools = self.app.for_chat(OWN, "claude")
        assert tools is not None
        arguments = {"chat": chat, "message": message}
        call = AppToolCall(call_id="t1", name="message_chat", arguments=arguments)
        return await tools.call(call, self.ask)


async def test_the_card_shows_the_whole_message_and_who_gets_it() -> None:
    rig = Rig()
    answer = await rig.call(message="Rebase on main.\nThen push.")
    assert rig.cards == [
        AppToolCard(
            question='May I send this to "Release"?',
            label="Send a message",
            text="To: Release (Codex, idle)\n\nRebase on main.\nThen push.",
        )
    ]
    assert rig.actor.sent == [from_chat("Rebase on main.\nThen push.", "claude", "T3 plan")]
    assert answer.ok and json.loads(answer.text) == {
        "sent_to": "Release",
        "chat": ident(1),
        "state": "started",
        "next": "Its answer stays in that chat. Tell the user it is sent and go on.",
    }


async def test_a_chat_at_work_takes_it_into_its_reply() -> None:
    rig = Rig()
    rig.actor.busy = True
    assert json.loads((await rig.call()).text)["state"] == "joined the running reply"


async def test_a_message_that_waits_for_the_reply_does_not_hold_the_asking_chat() -> None:
    rig = Rig()
    rig.actor.busy = rig.actor.waits = True
    rig.actor.gate.clear()
    answer = await rig.call()
    assert answer.ok and json.loads(answer.text) == {
        "sent_to": "Release",
        "chat": ident(1),
        "state": "waits for the running reply to end",
        "next": "It goes out when that chat's reply ends. Tell the user so and go on.",
    }
    assert rig.actor.sent == []
    [send] = rig.app._sends
    rig.actor.gate.set()
    await send
    assert rig.actor.sent == [from_chat("Rebase.", "claude", "T3 plan")]


def code(answer: AppToolAnswer) -> str:
    assert not answer.ok and answer.text.startswith("Not sent (")
    return answer.text[len("Not sent (") :].split("):", 1)[0]


@pytest.mark.parametrize(
    ("chat", "message", "expected"),
    [
        ("docs", "Hi", "no_such_chat"),
        (None, "Hi", "no_such_chat"),
        ("t3 plan", "Hi", "own_chat"),
        ("release", "", "empty"),
        ("release", "/clear", "command"),
        ("release", "x" * 15_001, "too_long"),
        ("release", "x\u200b", "hidden_text"),
    ],
)
async def test_what_can_be_refused_is_refused_before_the_card(
    chat: object, message: object, expected: str
) -> None:
    rig = Rig()
    assert code(await rig.call(chat, message)) == expected
    assert rig.cards == [] and rig.opened == [] and rig.actor.sent == []


async def test_the_card_tells_two_chats_with_one_title_apart() -> None:
    rig = Rig()
    rig.says_yes = False
    one, other = chat(1, "Release", "idle"), chat(2, "release", "idle", used="no time")
    asking = replace(ME, title="Release")  # the asking chat can be the one with the same title
    for meant, chats in ((one, [one, other, ME]), (other, [one, other, ME]), (one, [asking, one])):
        rig.chats = chats
        assert code(await rig.call(meant.session_id)) == "declined"
    named = f"To: Release (Codex, idle), last used {USED}, id 00000001"
    assert [card.text.splitlines()[0] for card in rig.cards] == [
        named,
        "To: release (Codex, idle), id 00000002",
        named,
    ]


async def test_a_refusal_lists_the_chats_so_that_the_agent_can_call_again() -> None:
    rig = Rig()
    rig.chats.append(chat(2, 'Release "b"\n- "x"', "at work", agent="claude"))
    text = (await rig.call("rel")).text
    assert text.splitlines()[1:] == [
        r'- "Release \"b\"\n- \"x\"" (Claude Code, at work), '
        f"last used {USED}, id 00000002",
        f'- "Release" (Codex, idle), last used {USED}, id 00000001',
    ]


async def test_a_list_that_cannot_be_read_sends_nothing() -> None:
    rig = Rig()
    rig.unreadable = True
    assert code(await rig.call()) == "not_read" and rig.cards == []


async def test_deny_sends_nothing() -> None:
    rig = Rig()
    rig.says_yes = False
    assert code(await rig.call()) == "declined"
    assert rig.opened == [] and rig.actor.sent == []


@pytest.mark.parametrize(
    ("result", "expected", "says"),
    [
        (CommandDispatchResult("not_dispatched", "start_failed"), "not_sent", "did not start"),
        (CommandDispatchResult("not_dispatched", "runtime_changed"), "not_sent", "was stopped"),
        (CommandDispatchRejected("turn_running"), "not_sent", "while it is at work"),
        (CommandDispatchResult("unknown", "send_failed"), "unknown", "can't tell"),
        (RuntimeError(), "unknown", "can't tell"),
    ],
)
async def test_a_send_that_fails_is_said_and_never_tried_again(
    result: object, expected: str, says: str
) -> None:
    rig = Rig()
    rig.actor.result = result
    answer = await rig.call()
    assert code(answer) == expected and says in answer.text
    assert len(rig.actor.sent) == 1


async def test_a_failure_before_the_write_is_certain() -> None:
    rig = Rig()
    rig.actor.fails_early = True
    assert code(await rig.call()) == "not_sent"
    rig.unavailable = True
    assert "could not be opened" in (await rig.call(ident(1))).text


async def test_a_chat_that_went_on_with_another_agent_gets_nothing() -> None:
    rig = Rig()
    rig.went_on = True
    answer = await rig.call()
    assert code(answer) == "not_sent" and "changed at that moment" in answer.text
    assert rig.actor.sent == []


async def test_a_stop_after_the_click_does_not_take_it_back() -> None:
    rig = Rig()
    rig.actor.gate.clear()
    call = asyncio.create_task(rig.call())
    while not rig.opened:
        await asyncio.sleep(0)
    call.cancel()
    with pytest.raises(asyncio.CancelledError):
        await call
    rig.actor.gate.set()
    async with asyncio.timeout(HANG_GUARD_S):
        while not rig.actor.sent:
            await asyncio.sleep(0)
    await rig.app.close()


async def test_closing_the_app_ends_a_send_on_its_way() -> None:
    rig = Rig()
    rig.actor.gate.clear()
    call = asyncio.create_task(rig.call())
    while not rig.opened:
        await asyncio.sleep(0)
    await rig.app.close()
    with pytest.raises(asyncio.CancelledError):
        await call
    assert rig.actor.sent == []


class Work:
    """The tools that hand work over; None in `names` for a chat that has none."""

    def __init__(self, *names: str) -> None:
        self.tools = tuple(AppTool(name=name, description="", schema={}) for name in names)
        self.asked: list[str] = []

    async def refresh(self, session_id: str) -> None:
        self.asked.append(session_id)

    def for_chat(self, session_id: str, agent: str) -> Work | None:
        return self if self.tools else None

    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        return AppToolAnswer(f"work {call.name}")


async def test_both_kinds_of_tools_are_one_source() -> None:
    rig, work = Rig(), Work("handover_result")
    source = JoinedTools(work, rig.app)
    await source.refresh(OWN)
    tools = source.for_chat(OWN, "codex")
    assert work.asked == [OWN] and tools is not None
    assert [tool.name for tool in tools.tools] == ["handover_result", "message_chat"]

    async def call(name: str) -> str:
        arguments = {"chat": "release", "message": "Hi"}
        made = AppToolCall(call_id="t1", name=name, arguments=arguments)
        assert tools is not None
        return (await tools.call(made, rig.ask)).text

    # `hand_over` is not listed, but a Codex thread may have begun with it.
    assert await call("handover_result") == "work handover_result"
    assert await call("hand_over") == "work hand_over"
    assert '"sent_to":"Release"' in await call("message_chat")
    tools = JoinedTools(Work(), rig.app).for_chat(OWN, "codex")
    assert tools is not None and [tool.name for tool in tools.tools] == ["message_chat"]
    assert await call("hand_over") == MSG_NOT_OFFERED


def test_the_window_has_words_for_every_refusal() -> None:
    source = Path(__file__).parents[2] / "frontend/src/i18n/chatMessage.ts"
    catalog = source.read_text(encoding="utf-8")
    codes = get_args(words.RefusalCode)
    assert set(codes) == set(words.REFUSALS)
    for one in codes:
        assert f'"chat_message.refused.{one}"' in catalog, one
        assert "{" not in words.refusal(one)


def test_the_tools_text_stays_short() -> None:
    tool = words.MESSAGE_TOOL
    sent = json.dumps([tool.name, tool.description, tool.schema])
    assert len(sent.encode()) <= 1000, len(sent.encode())
