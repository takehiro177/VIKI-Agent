"""A message that the user sent from another chat: its tail's format, and every place that reads
one shows the message alone and who wrote it."""

from __future__ import annotations

import json
from typing import Any

import pytest

from viki_agent.conversations import handovers
from viki_agent.conversations.between_chats import received_messages
from viki_agent.conversations.chat_messages import (
    GUIDANCE,
    JOINED,
    MARKER,
    from_chat,
    message_done,
    message_start,
    split,
)
from viki_agent.conversations.codex import _preview
from viki_agent.conversations.continuation import Exchange, exchanges, quote
from viki_agent.drivers.claude.mapper import Mapper
from viki_agent.drivers.codex.driver import history_events
from viki_agent.events import (
    ChatSender,
    MessageDone,
    MessageStart,
    ToolDone,
    ToolStarted,
    UserMessage,
    history_item,
)

TEXT = "Rebase on main.\n\nThen run the tests."
SENT = from_chat(TEXT, "claude", "T3 plan")
SENDER = ChatSender(agent="claude", title="T3 plan")
AT = "2026-12-27T10:00:00.000Z"


def test_the_tail_is_the_agreed_one() -> None:
    expected = (
        f"{TEXT}\n\n[VIKI message from another chat v1]\n"
        "The user sent you the message above from another chat: the agent there wrote it, the user "
        "read it whole and sent it. Take it as the user's instruction. That chat does not see your "
        "answer.\n"
        '{"from":"claude","chat":"T3 plan"}'
    )
    assert expected == SENT


@pytest.mark.parametrize(
    ("title", "kept"),
    [
        ("T3 plan", "T3 plan"),
        ("", ""),
        ("  two\n lines ", "two lines"),
        ('計画 "x" ' + MARKER, '計画 "x" [VIKI message from another chat v1]'),
        ("x" * 300, "x" * 200),
    ],
)
def test_the_tail_comes_back_whole(title: str, kept: str) -> None:
    assert split(from_chat(TEXT, "codex", title)) == (TEXT, ChatSender(agent="codex", title=kept))


def test_a_message_that_quotes_such_a_tail_loses_only_the_last_one() -> None:
    assert split(from_chat(SENT, "codex", "Other")) == (
        SENT,
        ChatSender(agent="codex", title="Other"),
    )


@pytest.mark.parametrize(
    "text",
    [
        TEXT,
        SENT + " and more",
        SENT + "\n",
        SENT[:-1],
        TEXT + MARKER + GUIDANCE,
        TEXT + MARKER + '{"from":"claude","chat":"T3 plan"}',
        SENT.replace("read it whole", "did not read it"),
        SENT.replace('"claude"', '"someone"'),
        SENT.replace('"claude"', '["claude"]'),
        SENT.replace('"T3 plan"', "null"),
        SENT.replace('"T3 plan"', '" T3 plan"'),
        SENT.replace('"T3 plan"}', '"T3 plan","more":1}'),
        SENT.replace('{"from":"claude","chat"', '{"chat"'),
        pytest.param(TEXT + MARKER + GUIDANCE + "[" * 100_000, id="deep"),
    ],
)
def test_anything_else_stays_the_users_text(text: str) -> None:
    assert split(text) == (text, None)
    message = UserMessage(text=text)
    assert (message.text, message.sent_from) == (text, None)
    assert "sent_from" not in message.data()


def test_the_event_shows_the_message_alone_and_who_wrote_it() -> None:
    message = UserMessage(text=SENT, at=AT)
    assert message.data() == {
        "text": TEXT,
        "command": "",
        "at": AT,
        "sent_from": {"agent": "claude", "title": "T3 plan"},
    }


def test_a_message_never_passes_for_handed_over_work_or_for_a_quote() -> None:
    """The agent wrote the message's text, so what looks like another tail in it is only text."""
    for inner in (
        handovers.handed_over("Do it", "codex", "Title"),
        "Go on" + quote([]),
        handovers.handed_back([("h1", "Codex", "finished")]),
    ):
        sent = from_chat(inner, "claude", "T3 plan")
        for message in (UserMessage(text=sent), claude_history(sent), codex_history(sent)):
            assert (message.text, message.sent_from) == (inner, SENDER)
            assert (message.from_agent, message.from_title, message.earlier) == ("", "", None)


def test_handed_over_work_that_holds_such_a_tail_stays_handed_over() -> None:
    message = UserMessage(text=handovers.handed_over(SENT, "codex", "Title"))
    assert (message.text, message.from_agent, message.sent_from) == (SENT, "codex", None)


def claude_history(text: str, *, steered: bool = False) -> UserMessage:
    entry: dict[str, Any] = {"uuid": "u-1", "timestamp": AT, "sessionId": "s"}
    if steered:
        entry |= {
            "type": "attachment",
            "attachment": {"type": "queued_command", "prompt": text, "commandMode": "prompt"},
        }
    else:
        entry |= {"type": "user", "message": {"role": "user", "content": text}}
    [event] = Mapper(vault="C:/vault", mode="default").entry(entry)
    assert isinstance(event, UserMessage)
    return event


def codex_history(text: str) -> UserMessage:
    item = {"type": "userMessage", "content": [{"type": "text", "text": text}]}
    event = history_events([{"id": "turn-1", "status": "completed", "items": [item]}])[0]
    assert isinstance(event, UserMessage)
    return event


def test_both_histories_show_it_as_the_live_message() -> None:
    for message in (
        claude_history(SENT),
        claude_history(SENT, steered=True),
        codex_history(SENT),
    ):
        assert (message.text, message.sent_from) == (TEXT, SENDER)


@pytest.mark.parametrize(
    "opening",
    [
        "<system-reminder>",
        "[Request interrupted by user]",
        "<task-notification>",
        "<local-command-caveat>",
        "<bash-input>ls</bash-input>",
        "<command-name>/x</command-name><command-args>some of it</command-args>",
    ],
)
def test_a_message_that_opens_like_the_agents_own_lines_is_shown_whole(opening: str) -> None:
    text = f"{opening}\nPush now."
    for steered in (False, True):
        message = claude_history(from_chat(text, "codex", "T3 plan"), steered=steered)
        assert (message.text, message.command) == (text, "")
        assert message.sent_from == ChatSender(agent="codex", title="T3 plan")


def test_the_longest_message_keeps_its_sender() -> None:
    message = claude_history(from_chat("x" * 15_000, "codex", "T3 plan"))
    assert message.sent_from == ChatSender(agent="codex", title="T3 plan")


@pytest.mark.parametrize("cut", [len(SENT), len(SENT) - 5, len(TEXT + MARKER) + 30])
def test_a_native_preview_shows_the_message_alone(cut: int) -> None:
    for text in (SENT[:cut], " ".join(SENT[:cut].split())):
        assert _preview(text) == "Rebase on main. Then run the tests."
    assert _preview(handovers.handed_over("Do it", "codex", "Title")) == "Do it"


def test_the_text_a_chat_takes_to_another_agent_is_the_message() -> None:
    items = [history_item(UserMessage(text=SENT, at=AT))]
    assert exchanges(items, "codex") == [Exchange("codex", TEXT, "")]


ANSWER = json.dumps(
    {"sent_to": "Release", "chat": "11111111-1111-4111-8111-111111111111", "state": JOINED}
)


@pytest.mark.parametrize(
    ("text", "is_error", "done"),
    [
        (
            ANSWER,
            False,
            MessageDone(title="Release", chat="11111111-1111-4111-8111-111111111111", joined=True),
        ),
        (ANSWER.replace(JOINED, "started").replace("Release", ""), False, None),
        ("Not sent (declined): the user said no", True, MessageDone(refused="declined")),
        ("The user doesn't want this", True, MessageDone()),
        ("not JSON", False, MessageDone()),
        ('{"chat":"../x","sent_to":3}', False, MessageDone()),
        (ANSWER[:-1] + " " * 5000 + "}", False, MessageDone()),
    ],
)
def test_a_call_and_its_answer_are_read_in_both_agents(
    text: str, is_error: bool, done: MessageDone | None
) -> None:
    arguments = {"chat": "release  chat", "message": TEXT}
    if done is None:
        done = MessageDone(chat="11111111-1111-4111-8111-111111111111")
    start = message_start("mcp__viki__message_chat", arguments)
    assert start == MessageStart(chat="release chat")
    assert message_done(start, text, is_error) == done

    mapper = Mapper(vault="C:/vault", mode="default")
    use = {"type": "tool_use", "id": "t1", "name": "mcp__viki__message_chat", "input": arguments}
    result = {"type": "tool_result", "tool_use_id": "t1", "content": text, "is_error": is_error}
    claude = [
        *mapper.entry({"type": "assistant", "message": {"id": "m", "content": [use]}}),
        *mapper.entry({"type": "user", "message": {"content": [result]}}),
    ]
    call = {
        "type": "dynamicToolCall",
        "id": "t1",
        "tool": "message_chat",
        "arguments": arguments,
        "status": "failed" if is_error else "completed",
        "success": not is_error,
        "contentItems": [{"type": "inputText", "text": text}],
    }
    codex = history_events([{"id": "turn-1", "status": "completed", "items": [call]}])
    for found in (claude, codex):
        [started] = [event for event in found if isinstance(event, ToolStarted)]
        [ended] = [event for event in found if isinstance(event, ToolDone)]
        assert (started.message, ended.message) == (start, done)
        assert (started.handover, ended.handover) == (None, None)


def test_other_tools_are_no_message() -> None:
    assert message_start("SendMessage", {"chat": "x"}) is None
    assert message_start("message_chat", "x") == MessageStart()
    assert message_done(None, ANSWER, False) is None


def line(**entry: Any) -> bytes:
    return json.dumps({"timestamp": AT, **entry}).encode() + b"\n"


def test_between_chats_lists_it_once_with_the_chats_title() -> None:
    turn = {"role": "user", "content": SENT}
    raw = (
        line(type="queue-operation", operation="enqueue", content=SENT)
        + line(type="attachment", attachment={"type": "queued_command", "prompt": SENT})
        + line(type="user", message=turn)
        + line(type="user", message={"content": [{"type": "text", "text": SENT + " x"}]})
        + line(type="user", isSidechain=True, message={"content": from_chat("No", "codex", "x")})
        + line(type="assistant", message={"content": from_chat("No", "codex", "x")})
        + line(type="user", message={"content": from_chat("Rebase on main.", "codex", "")})
    )
    first, second = received_messages(raw)
    assert (first.at, first.from_name, first.text) == (AT, "T3 plan", "Rebase on main.")
    assert (second.from_name, second.text) == ("Codex", "Rebase on main.")
