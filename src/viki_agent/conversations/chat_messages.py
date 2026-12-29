"""A message that a chat's agent wrote for another chat and the user sent there with one click:
what the tool call says, and the message as the other chat gets it."""

from __future__ import annotations

import json
import re
from typing import Any

from viki_agent.drivers.app_tools import PREFIX
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.events import ChatSender, MessageDone, MessageStart

TOOL = "message_chat"
MARKER = "\n\n[VIKI message from another chat v1]\n"
# Part of the v1 format: a stored message splits only while this text is unchanged.
GUIDANCE = (
    "The user sent you the message above from another chat: the agent there wrote it, the user "
    "read it whole and sent it. Take it as the user's instruction. That chat does not see your "
    "answer.\n"
)
JOINED = "joined the running reply"
WAITS = "waits for the running reply to end"

_MAX_TITLE_CHARS = 200
_MAX_ANSWER_CHARS = 4096
_CHAT = re.compile(r"[A-Za-z0-9_-]{1,128}")
# How the app's own refusals start (`app.message_words`).
_REFUSED = re.compile(r"Not [a-z]+ \(([a-z_]{1,32})\): ")


def title_line(title: str) -> str:
    return " ".join(title.split())[:_MAX_TITLE_CHARS].rstrip()


def _tail(sender: ChatSender) -> str:
    body = {"from": sender.agent, "chat": sender.title}
    return MARKER + GUIDANCE + json.dumps(body, separators=(",", ":"))


def from_chat(message: str, agent: AgentProvider, title: str) -> str:
    """The other chat's message: `message`, then whose agent wrote it and in which chat."""
    return message + _tail(ChatSender(agent=agent, title=title_line(title)))


def split(text: str) -> tuple[str, ChatSender | None]:
    """The message and who wrote it; `text` as it is unless the whole tail is ours."""
    message, marker, tail = text.rpartition(MARKER)
    if marker:
        try:
            body: Any = json.loads(tail[len(GUIDANCE) :])
            sender = ChatSender(agent=body["from"], title=body["chat"])
            whole = sender.agent in CHAT_AGENTS and sender.title == title_line(sender.title)
            if whole and marker + tail == _tail(sender):
                return message, sender
        except ValueError, TypeError, KeyError, AttributeError, RecursionError:
            pass
    return text, None


def message_start(tool_name: str, tool_input: object) -> MessageStart | None:
    if tool_name.removeprefix(PREFIX) != TOOL:
        return None
    chat = tool_input.get("chat") if isinstance(tool_input, dict) else None
    return MessageStart(chat=title_line(chat) if isinstance(chat, str) else "")


def message_done(start: MessageStart | None, text: str, is_error: bool) -> MessageDone | None:
    if start is None:
        return None
    if is_error:
        refused = _REFUSED.match(text)
        return MessageDone(refused=refused[1] if refused else "")
    try:
        body: Any = json.loads(text) if len(text) <= _MAX_ANSWER_CHARS else None
    except ValueError, RecursionError:
        body = None
    if not isinstance(body, dict):
        return MessageDone()
    title, chat = body.get("sent_to"), body.get("chat")
    return MessageDone(
        title=title_line(title) if isinstance(title, str) else "",
        chat=chat if isinstance(chat, str) and _CHAT.fullmatch(chat) else "",
        joined=body.get("state") == JOINED,
    )
