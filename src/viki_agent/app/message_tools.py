"""The tool a chat's agent sends another chat a message with, after one click of the user.

It always asks, whatever the chat's mode and **Hand work to other agents** say, and every refusal
that needs no click comes before the card, so `declined` always means that the user said no. What
goes out is the text the card showed, once, to the chat the card named. The words are
`message_words`'; the message as the other chat gets it is `conversations.chat_messages`'s.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import unicodedata
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence, Set
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from viki_agent.app import message_words as words
from viki_agent.conversations.chat_messages import JOINED, WAITS, from_chat, title_line
from viki_agent.decision_loop.playbook import _HIDDEN, _IGNORABLE
from viki_agent.drivers.app_tools import (
    MSG_NOT_OFFERED,
    AppTool,
    AppToolAnswer,
    AppToolCall,
    AppTools,
    Ask,
)
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.events import SessionRow
from viki_agent.session import AppToolSource, CommandDispatchRejected, SessionActor
from viki_agent.turn_input import TurnInput

log = logging.getLogger(__name__)

# With its first line, the card stays under the drivers' CARD_TEXT_LIMIT.
MAX_MESSAGE_CHARS = 15_000
MAX_LISTED = 10
_SHORT_ID = 8
_JOINERS = "\u200c\u200d\ufe0e\ufe0f"  # emoji and some scripts are written with them


ChatState = Literal["at work", "idle", "closed"]


@dataclass(frozen=True, kw_only=True)
class Chat:
    """One chat of the window's list that a message can go to."""

    session_id: str
    title: str
    agent: AgentProvider
    state: ChatState
    used: str  # ISO 8601 UTC
    sessions: frozenset[str]  # with those of its earlier parts


def chats_of(
    rows: Iterable[SessionRow],
    labels: Iterable[Mapping[str, object]],
    workers: Set[str],
    state: Callable[[str], ChatState],
) -> list[Chat]:
    """The window's rows without Bots, handed-over chats, workers, archived chats and other apps'
    sessions. A title the user gave wins, as in the window."""
    named = {label["session_id"]: label for label in labels}
    found: list[Chat] = []
    for row in rows:
        label = named.get(row.session_id, {})
        title = "".join(char for char in str(label.get("title") or row.title) if not _hidden(char))
        if (
            row.other
            or row.bot
            or row.bot_id
            or row.asked_by
            or row.session_id in workers
            or label.get("archived")
        ):
            continue
        found.append(
            Chat(
                session_id=row.session_id,
                title=title_line(title) or "Untitled session",
                agent=row.provider,
                state=state(row.session_id),
                used=row.modified,
                sessions=frozenset({row.session_id, *(part.session_id for part in row.parts)}),
            )
        )
    return found


class Refused(Exception):
    def __init__(
        self, code: words.RefusalCode, *, why: str = "", chats: Sequence[Chat] = ()
    ) -> None:
        super().__init__(code)
        self.code: words.RefusalCode = code
        self.why = why
        self.chats = chats


def _fold(text: str) -> str:
    return " ".join(text.split()).casefold()


def _listed(chats: Iterable[Chat]) -> list[Chat]:
    """The first `MAX_LISTED`: open ones first, then by when they were last used."""
    newest = sorted(chats, key=lambda chat: chat.used, reverse=True)
    return sorted(newest, key=lambda chat: chat.state == "closed")[:MAX_LISTED]


def find(named: str, chats: Sequence[Chat], own: str) -> Chat:
    """The one chat `named` means: by its id, else its title, else a part of its title. At each
    step the chats that are open come before the closed ones."""
    wanted = _fold(named)
    others = [chat for chat in chats if own not in chat.sessions]
    if not wanted:
        raise Refused("no_such_chat", chats=_listed(others))
    steps: tuple[Callable[[Chat], bool], ...] = (
        lambda chat: wanted in (chat.session_id, chat.session_id[:_SHORT_ID]),
        lambda chat: wanted == _fold(chat.title),
        lambda chat: wanted in _fold(chat.title),
    )
    for fits in steps:
        found = [chat for chat in chats if fits(chat)]
        others_found = [chat for chat in found if own not in chat.sessions]
        if found and not others_found:
            raise Refused("own_chat")
        fitting = [chat for chat in others_found if chat.state != "closed"] or others_found
        if len(fitting) > 1:
            raise Refused("several_chats", chats=_listed(others_found))
        if fitting:
            return fitting[0]
    raise Refused("no_such_chat", chats=_listed(others))


def _hidden(char: str) -> bool:
    """Whether a card may draw nothing for it, so that the user could not read it there."""
    return char not in _JOINERS and (
        unicodedata.category(char) in _HIDDEN
        or any(low <= ord(char) <= high for low, high in _IGNORABLE)
    )


def checked(message: object) -> str:
    """The message as the card shows it and the other chat gets it."""
    text = message.replace("\r\n", "\n") if isinstance(message, str) else ""
    if not text.strip():
        raise Refused("empty")
    if len(text) > MAX_MESSAGE_CHARS:
        raise Refused("too_long")
    if any(_hidden(char) for char in text if char not in "\n\t"):
        raise Refused("hidden_text")
    # Claude Code runs `/name` and `!command`, and Codex takes `/name` for a skill.
    if text.lstrip().startswith(("/", "!")):
        raise Refused("command")
    return text


class MessageTools:
    """`chats` reads the window's list and raises when it can't tell which chats a message may go
    to; `open_chat` opens the chat of that id as the window does, and raises when it can't; `left`
    says whether that chat has gone on in another agent's session."""

    def __init__(
        self,
        chats: Callable[[], Awaitable[Sequence[Chat]]],
        open_chat: Callable[[Chat], Awaitable[SessionActor]],
        left: Callable[[Chat], Awaitable[bool]],
    ) -> None:
        self._chats = chats
        self._open = open_chat
        self._left = left
        self._sends: set[asyncio.Task[str]] = set()

    def for_chat(self, session_id: str, agent: AgentProvider) -> ChatMessenger | None:
        return ChatMessenger(self, session_id, agent) if provider(agent).app_tools else None

    async def close(self) -> None:
        """The app closes: a message on its way ends with the chats."""
        for task in self._sends:
            task.cancel()
        await asyncio.gather(*self._sends, return_exceptions=True)

    async def list(self) -> Sequence[Chat]:
        try:
            return await self._chats()
        except Exception as exc:
            log.warning("chats for a message not read: %s", type(exc).__name__)
            raise Refused("not_read") from None

    async def send(self, chat: Chat, text: str) -> str:
        """Send `text` once, and what became of it: "started", `JOINED` a running reply or `WAITS`
        for that one's end. The user has said yes, so a Stop in the asking chat no longer ends
        it."""
        waits = asyncio.Event()
        task = asyncio.create_task(self._send(chat, text, waits.set))
        self._sends.add(task)
        task.add_done_callback(self._sent)
        task.add_done_callback(lambda _task: waits.set())
        await waits.wait()
        return task.result() if task.done() else WAITS

    def _sent(self, task: asyncio.Task[str]) -> None:
        self._sends.discard(task)
        if not task.cancelled():
            task.exception()  # a caller that was stopped does not read it

    async def _send(self, chat: Chat, text: str, on_wait: Callable[[], None]) -> str:
        try:
            actor = await self._open(chat)
        except Exception as exc:
            log.warning("chat for a message not opened: %s", type(exc).__name__)
            raise Refused("not_sent", why="unavailable") from None
        joined: bool | None = None  # None until the moment before the write

        async def accept() -> TurnInput:
            # Under the chat's lock, as for a typed message: the user may have gone on elsewhere.
            if await self._left(chat):
                raise CommandDispatchRejected("stale_generation")
            return TurnInput(text)

        async def dispatch_intent() -> None:
            nonlocal joined
            joined = actor.busy

        try:
            result = await actor.send_command(
                expected_generation=actor.generation,
                accept=accept,
                dispatch_intent=dispatch_intent,
                on_wait=on_wait,
            )
        except CommandDispatchRejected as exc:
            raise Refused("not_sent", why=exc.code) from None
        except Exception as exc:
            log.warning("message to a chat failed: %s", type(exc).__name__)
            raise Refused("not_sent" if joined is None else "unknown") from None
        if result.status == "unknown" and result.reason == "native_unconfirmed":
            # Written; no agent confirms more than that.
            return JOINED if joined else "started"
        if result.status == "unknown":
            raise Refused("unknown")
        raise Refused("not_sent", why=result.reason or "")


class ChatMessenger:
    """The tool in one chat process (`AppTools`)."""

    tools: tuple[AppTool, ...] = (words.MESSAGE_TOOL,)

    def __init__(self, app: MessageTools, session_id: str, agent: AgentProvider) -> None:
        self._app = app
        self._session_id = session_id
        self._agent: AgentProvider = agent

    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        try:
            message = checked(call.arguments.get("message"))
            named = call.arguments.get("chat")
            chats = await self._app.list()
            chat = find(named if isinstance(named, str) else "", chats, self._session_id)
            twins = sum(_fold(one.title) == _fold(chat.title) for one in chats) > 1
            which = _which(chat) if twins else ""
            card = words.card(chat.title, provider(chat.agent).name, chat.state, message, which)
            if not await ask(card):
                raise Refused("declined")
            own = next((chat.title for chat in chats if self._session_id in chat.sessions), "")
            state = await self._app.send(chat, from_chat(message, self._agent, own))
        except Refused as exc:
            text = words.refusal(exc.code, why=exc.why, chats=_lines(exc.chats))
            return AppToolAnswer(text, ok=False)
        answer = {
            "sent_to": chat.title,
            "chat": chat.session_id,
            "state": state,
            "next": words.NEXT_WAITS if state == WAITS else words.NEXT,
        }
        return AppToolAnswer(json.dumps(answer, ensure_ascii=False, separators=(",", ":")))


def _which(chat: Chat) -> str:
    """What tells it from a chat with the same title: the user knows the time, in their own zone."""
    when = ""
    with contextlib.suppress(ValueError, OverflowError, OSError):  # a time only a transcript names
        when = f"last used {datetime.fromisoformat(chat.used).astimezone():%Y-%m-%d %H:%M}, "
    return f"{when}id {chat.session_id[:_SHORT_ID]}"


def _lines(chats: Iterable[Chat]) -> str:
    return "\n".join(
        f"- {json.dumps(chat.title, ensure_ascii=False)} ({provider(chat.agent).name}, "
        f"{chat.state}), {_which(chat)}"
        for chat in chats
    )


class JoinedTools:
    """The tools that hand work over and this one, as the one source `SessionManager` takes."""

    def __init__(self, work: AppToolSource, messages: MessageTools) -> None:
        self._work = work
        self._messages = messages

    async def refresh(self, session_id: str) -> None:
        await self._work.refresh(session_id)

    def for_chat(self, session_id: str, agent: AgentProvider) -> AppTools | None:
        work = self._work.for_chat(session_id, agent)
        messenger = self._messages.for_chat(session_id, agent)
        return work if messenger is None else _Joined(work, messenger)


class _Joined:
    def __init__(self, work: AppTools | None, messenger: ChatMessenger) -> None:
        self._work = work
        self._messenger = messenger
        self.tools: tuple[AppTool, ...] = (*(work.tools if work else ()), *messenger.tools)

    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        """A Codex thread keeps the tools it began with, so a call may name one that this process
        does not list: the tools that hand work over say in words what is off now."""
        if call.name == words.MESSAGE_TOOL.name:
            return await self._messenger.call(call, ask)
        if self._work is None:
            return AppToolAnswer(MSG_NOT_OFFERED, ok=False)
        return await self._work.call(call, ask)
