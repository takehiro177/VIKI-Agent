"""What an agent reads about sending another chat a message: the tool, its answer, the refusals.
`scripts/agent_text_eval.py` tries the wording on real models. The words under the message that
the other chat gets are `conversations.chat_messages.GUIDANCE`."""

from __future__ import annotations

from typing import Literal

from viki_agent.conversations.chat_messages import TOOL
from viki_agent.drivers.app_tools import AppTool, AppToolCard

MESSAGE_CHAT = """\
Send a message to another chat of the user, when they want that chat to do or know something, as \
in "tell the release chat to rebase". Never on your own idea.

The user reads it whole on a card and sends it with one click. That chat then takes it as the \
user's instruction and starts on it. It sees nothing of this chat: write a message that stands \
alone. Say what to do; do not claim that the user approved something. Its answer does not come \
back here: for work whose result you need, use hand_over.

Use this rather than another way you have to message a chat: only here does the user see the text \
and send it."""

MESSAGE_TOOL = AppTool(
    name=TOOL,
    description=MESSAGE_CHAT,
    schema={
        "type": "object",
        "properties": {
            "chat": {
                "type": "string",
                "description": "Its title as the user says it, a part of it, or an id from an "
                "earlier answer.",
            },
            "message": {"type": "string"},
        },
        "required": ["chat", "message"],
        "additionalProperties": False,
    },
)

NEXT = "Its answer stays in that chat. Tell the user it is sent and go on."
NEXT_WAITS = "It goes out when that chat's reply ends. Tell the user so and go on."

RefusalCode = Literal[
    "no_such_chat",
    "several_chats",
    "own_chat",
    "empty",
    "too_long",
    "command",
    "hidden_text",
    "not_read",
    "declined",
    "not_sent",
    "unknown",
]
REFUSALS: dict[RefusalCode, str] = {
    "no_such_chat": (
        "no chat has that title or id. Ask the user which one they mean, or call again with an id."
    ),
    "several_chats": (
        "more than one chat fits. Ask the user which one they mean, or call again with an id."
    ),
    "own_chat": "that is this chat itself. Do the work here, or ask the user which chat they mean.",
    "empty": "the message is empty.",
    "too_long": (
        "the message is over 15,000 characters. Write it shorter, or put the details in a file "
        "that chat can read and name the file."
    ),
    "command": (
        'the message starts with "/" or "!", as a command does. Write what to do in words.'
    ),
    "hidden_text": (
        "the message has characters that the user could not see on the card. "
        "Write it as plain text."
    ),
    "not_read": "VIKI Agent could not read the list of chats just now. Tell the user.",
    "declined": (
        "the user said no to this message. Do not ask again in this reply and do not send it "
        "another way. Go on without it, or ask the user how to go on."
    ),
    "not_sent": "{why}. Do not try again in this reply. Tell the user.",
    "unknown": (
        "VIKI Agent can't tell whether that chat got the message. Do not send it again. "
        "Ask the user to look in that chat."
    ),
}
# Why the other chat did not take it, by the reason `SessionActor.send_command` gives.
_WHY = {
    "start_failed": "that chat's agent did not start, and the chat itself says why",
    "turn_running": "that chat takes no message while it is at work",
    "unavailable": "that chat could not be opened",
}
_WHY_ELSE = "that chat was stopped, closed or changed at that moment"


def refusal(code: RefusalCode, *, why: str = "", chats: str = "") -> str:
    """The form `chat_messages.message_done` reads, for the window's own words."""
    text = REFUSALS[code].format(why=_WHY.get(why, _WHY_ELSE))
    return f"Not sent ({code}): {text}" + (f"\n{chats}" if chats else "")


def card(title: str, agent: str, state: str, message: str, which: str = "") -> AppToolCard:
    """What the user reads before the message goes out: `message` whole, and who gets it. `which`
    tells that chat from another one with the same title."""
    return AppToolCard(
        question=f'May I send this to "{title}"?',
        label="Send a message",
        text=f"To: {title} ({agent}, {state})" + (f", {which}" if which else "") + f"\n\n{message}",
    )
