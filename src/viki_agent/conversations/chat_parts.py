"""A chat whose agent changed is one chat: its parts, its one row and its one label.

A part is a stretch of one agent's own session. The table `chat_parts` holds them oldest first; a
chat that never changed its agent has no row there. The newest part's session stands for the chat
everywhere: its tab, its row, its title, pin and colour, and the work it handed over.

`PartChange` is one change of agent. It is read off the loop before the message goes out. `record`
runs in the transaction that marks that message `dispatching`, and refuses when the chat went on
meanwhile; `take_back` runs in the one that ends it `not_dispatched` (`CommandService`). An app
that dies in between leaves the record, since the message may have gone. So a part at the end
counts only when its session has a history: until then, or once its file is gone, the part before
it is the chat's newest, and the next change takes its place.
"""

from __future__ import annotations

import logging
import sqlite3
from collections.abc import Callable, Iterable, Sequence, Set
from dataclasses import dataclass, field, replace
from itertools import groupby
from typing import Any, NamedTuple

from viki_agent.conversations.session_metadata import SessionMetadataService
from viki_agent.drivers.provider import AgentProvider
from viki_agent.events import ChatPart, SessionRow
from viki_agent.storage import SessionStore

log = logging.getLogger(__name__)

# The label fields that belong to the chat. The rest say what the user did with one session.
_COPIED: dict[str, Any] = {"title": "", "pinned": 0, "color": None}


class ChatChanged(Exception):
    """The chat went on another way since the change was read."""


class _Row(NamedTuple):
    chat_id: str
    position: int
    session_id: str
    provider: AgentProvider
    model: str | None
    command_id: str | None

    @property
    def part(self) -> ChatPart:
        return ChatPart(session_id=self.session_id, provider=self.provider, model=self.model)


_SELECT = "SELECT chat_id,position,session_id,provider,model,command_id FROM chat_parts "
_ONE_CHAT = "WHERE chat_id=(SELECT chat_id FROM chat_parts WHERE session_id=? LIMIT 1) "
_ORDER = "ORDER BY chat_id,position"


def _rows_of(connection: sqlite3.Connection, session_id: str) -> tuple[_Row, ...]:
    """Every row of the chat that has this session."""
    found = connection.execute(_SELECT + _ONE_CHAT + _ORDER, (session_id,)).fetchall()
    return tuple(_Row(*row) for row in found)


def sessions_of(store: SessionStore, session_id: str) -> frozenset[str]:
    """Blocks. Every session of the chat that has this one."""
    with store._connection() as connection:
        rows = _rows_of(connection, session_id)
    return frozenset((session_id, *(row.session_id for row in rows)))


def _alone(connection: sqlite3.Connection, session_id: str) -> ChatPart:
    """A session by itself. Only Claude Code keeps chats that this app has no binding for."""
    codex = connection.execute("SELECT 1 FROM codex_sessions WHERE session_id=?", (session_id,))
    provider: AgentProvider = "claude" if codex.fetchone() is None else "codex"
    return ChatPart(session_id=session_id, provider=provider, model=None)


@dataclass(eq=False, kw_only=True)
class PartChange:
    """The chat goes on in `target`, from its newest part, the last of `before`."""

    scope: str
    before: tuple[ChatPart, ...]  # the parts that count
    target: ChatPart
    seen: tuple[_Row, ...]  # the chat's rows when it was read
    _label: dict[str, Any] | None = field(default=None, repr=False)
    _written: dict[str, Any] | None = field(default=None, repr=False)

    @property
    def source(self) -> ChatPart:
        return self.before[-1]

    @property
    def chat_id(self) -> str:
        return self.before[0].session_id

    @property
    def used(self) -> bool:
        """Whether the target is an earlier part of this chat."""
        return any(part.session_id == self.target.session_id for part in self.before)

    @property
    def back(self) -> bool:
        """Whether the target has seen all of the chat up to its agent's newest part."""
        own = [part for part in self.before if part.provider == self.target.provider]
        return bool(own) and own[-1].session_id == self.target.session_id

    def at(self, source_model: str | None, target_model: str | None) -> None:
        """What both agents run as the message goes out: no event tells it for a turn later."""
        self.before = (*self.before[:-1], replace(self.source, model=source_model))
        self.target = replace(self.target, model=target_model)

    def record(self, connection: sqlite3.Connection, command_id: str, now: str) -> None:
        source, target = self.source, self.target
        if _rows_of(connection, source.session_id) != self.seen:
            raise ChatChanged
        chat_id, count = self.chat_id, len(self.before)
        connection.execute(
            "DELETE FROM chat_parts WHERE chat_id=? AND position>?", (chat_id, count)
        )
        rows = [(chat_id, count + 1, *_values(target), command_id, now)]
        if not self.seen:
            rows = [(chat_id, 1, *_values(source), None, None), *rows]
        connection.executemany("INSERT INTO chat_parts VALUES (?,?,?,?,?,?,?)", rows)
        self._copy_label(connection)
        _move_work(connection, source.session_id, target.session_id)

    def take_back(self, connection: sqlite3.Connection) -> None:
        source, target = self.source.session_id, self.target.session_id
        # A chat of one part again has no row.
        kept = len(self.before) if len(self.before) > 1 else 0
        connection.execute(
            "DELETE FROM chat_parts WHERE chat_id=? AND position>?", (self.chat_id, kept)
        )
        _move_work(connection, target, source)
        written = self._written
        if written and _label_of(connection, self.scope, target) == written:
            if self._label is None:
                connection.execute(
                    "DELETE FROM session_metadata WHERE scope=? AND session_id=?",
                    (self.scope, target),
                )
            else:
                SessionStore._put_session_metadata(connection, self.scope, self._label)

    def _copy_label(self, connection: sqlite3.Connection) -> None:
        source, target = self.source.session_id, self.target.session_id
        old = _label_of(connection, self.scope, source) or _COPIED
        copied = {name: old[name] for name in _COPIED}
        self._label = own = _label_of(connection, self.scope, target)
        if own is None and (
            copied == _COPIED or SessionStore._session_metadata_full(connection, self.scope)
        ):
            return
        self._written = {
            "session_id": target,
            "revision": (own["revision"] if own else 0) + 1,
            **copied,
            "archived": 0,  # the user just wrote in this chat
            "unread": 0,
        }
        SessionStore._put_session_metadata(connection, self.scope, self._written)


def _values(part: ChatPart) -> tuple[str, str, str | None]:
    return part.session_id, part.provider, part.model


def _label_of(connection: sqlite3.Connection, scope: str, session_id: str) -> dict[str, Any] | None:
    return SessionStore._get_session_metadata(connection, scope, session_id)


def _move_work(connection: sqlite3.Connection, old: str, new: str) -> None:
    """The work a chat handed over. A worker in a worktree stays with the session that owns the
    worktree (`worktrees.owner_session`), which no other can send to or stop it for."""
    connection.execute("UPDATE handovers SET parent_session=? WHERE parent_session=?", (new, old))
    connection.execute(
        "UPDATE worker_chats SET parent_session=? WHERE parent_session=? AND worktree_id IS NULL",
        (new, old),
    )


@dataclass(frozen=True)
class _Chat:
    parts: tuple[ChatPart, ...]  # those that count
    sessions: frozenset[str]  # of every row
    last: str  # the session of the last row
    title: str  # the app's, "" for none

    @property
    def newest(self) -> ChatPart:
        return self.parts[-1]


class ChatParts:
    """Reads the store on the caller's thread. `began` answers which of these sessions have a
    history or, in this launch, had a turn."""

    def __init__(
        self, store: SessionStore, scope: str, began: Callable[[set[str]], set[str]]
    ) -> None:
        self._store = store
        self._scope = scope
        self._began = began
        self._titles: dict[str, str] = {}  # of the chats in the newest list, by their newest part

    def chat(self, session_id: str) -> tuple[ChatPart, ...]:
        """The parts of the chat that has this session: one for a session without a record."""
        with self._store._connection() as connection:
            rows = _rows_of(connection, session_id)
            alone = _alone(connection, session_id)
        [counted] = self._counted([rows]) if rows else [()]
        if any(row.session_id == session_id for row in counted):
            return tuple(row.part for row in counted)
        return (alone,)

    def left(self, session_id: str) -> bool:
        """Whether the chat that has this session went on in a newer one."""
        return self.chat(session_id)[-1].session_id != session_id

    def after(self, command_id: str, source: str, target: str) -> tuple[ChatPart, ...]:
        """The chat as this message leaves it, also while the message is still on its way."""
        with self._store._connection() as connection:
            rows = _rows_of(connection, target)
            alone = _alone(connection, target)
        if any(row.command_id == command_id for row in rows):
            return tuple(row.part for row in rows)
        return (*self.chat(source), alone)

    def change(self, source: ChatPart, target: ChatPart) -> PartChange | None:
        """`source` going on as `target`, or None when it may not: `source` is not its chat's
        newest part, `target` is in another chat, or one of them was handed its work."""
        with self._store._connection() as connection:
            rows = _rows_of(connection, source.session_id)
            other = _rows_of(connection, target.session_id)
            worker = connection.execute(
                "SELECT 1 FROM worker_chats WHERE session_id IN (?,?)",
                (source.session_id, target.session_id),
            ).fetchone()
        [counted] = self._counted([rows]) if rows else [()]
        if (
            worker
            or (other and other != rows)
            or (counted and counted[-1].session_id != source.session_id)
        ):
            return None
        before = tuple(row.part for row in counted) or (source,)
        return PartChange(scope=self._scope, before=before, target=target, seen=rows)

    def recover(self) -> None:
        """At launch, before any call: work that went along with a message that never went out is
        the newest part's again. A chat that nothing is known of here is another vault's."""
        try:
            left = {
                chat.newest.session_id: chat.last
                for chat in self._chats()
                if chat.last != chat.newest.session_id
            }
            for newest in self._began(set(left)) if left else ():
                with self._store._connection(write=True) as connection:
                    _move_work(connection, left[newest], newest)
        except Exception as exc:
            log.warning("chat parts not recovered: %s", type(exc).__name__)

    def newest(self) -> dict[str, str]:
        """For each session that is in a chat but does not stand for it, the one that does."""
        return {
            session_id: chat.newest.session_id
            for chat in self._chats()
            for session_id in chat.sessions - {chat.newest.session_id}
        }

    def rows(self, rows: list[SessionRow]) -> list[SessionRow]:
        """The list with one row for each chat: its newest part's, or until that one is listed the
        newest that is. The oldest part listed names the chat, unless the user did."""
        listed = {row.session_id: row for row in rows}
        one: dict[str, SessionRow | None] = {}
        titles: dict[str, str] = {}
        for chat in self._chats(listed.keys()):
            here = [listed[part.session_id] for part in chat.parts if part.session_id in listed]
            if len(chat.parts) == 1 or not here:
                continue
            newest = chat.newest
            title = titles[newest.session_id] = chat.title or here[0].title
            one |= dict.fromkeys(chat.sessions)
            one[here[-1].session_id] = replace(
                here[-1],
                session_id=newest.session_id,
                provider=newest.provider,
                title=title,
                parts=list(chat.parts),
            )
        self._titles = titles
        return [row for listed_row in rows if (row := one.get(listed_row.session_id, listed_row))]

    def names(self, rows: Sequence[SessionRow]) -> dict[str, tuple[str, str]]:
        """For each session of a chat of several parts, the chat's id and its title in the list.
        `rows` may hold the rows of one agent only."""
        listed = {row.session_id: row.title for row in rows}
        found: dict[str, tuple[str, str]] = {}
        for chat in self._chats(listed.keys()):
            if len(chat.parts) == 1:
                continue
            newest, own = chat.newest.session_id, [part.session_id for part in chat.parts]
            title = chat.title or self._titles.get(newest)
            title = title or next((listed[name] for name in own if name in listed), "")
            found |= dict.fromkeys(own, (newest, title))
        return found

    def _chats(self, listed: Set[str] = frozenset()) -> list[_Chat]:
        with self._store._connection() as connection:
            rows = [_Row(*row) for row in connection.execute(_SELECT + _ORDER)]
            if not rows:
                return []
            labels = "SELECT session_id,title FROM session_metadata WHERE scope=? AND title<>''"
            titles = dict(connection.execute(labels, (self._scope,)).fetchall())
        chats = [tuple(chat) for _, chat in groupby(rows, key=lambda row: row.chat_id)]
        return [
            _Chat(
                parts=tuple(row.part for row in counted),
                sessions=frozenset(row.session_id for row in chat),
                last=chat[-1].session_id,
                title=titles.get(counted[-1].session_id, ""),
            )
            for chat, counted in zip(chats, self._counted(chats, listed), strict=True)
        ]

    def _counted(
        self, chats: Iterable[tuple[_Row, ...]], listed: Set[str] = frozenset()
    ) -> list[tuple[_Row, ...]]:
        """Each chat without the parts at its end that have no history. A session in the list has
        one; the others are asked about together."""
        chats, known, gone = list(chats), set(listed), set[str]()
        while ask := {chat[-1].session_id for chat in chats if len(chat) > 1} - known - gone:
            known |= self._began(ask)
            gone |= ask - known
            for index, chat in enumerate(chats):
                while len(chat) > 1 and chat[-1].session_id in gone:
                    chat = chats[index] = chat[:-1]
        return chats


class ChatLabels(SessionMetadataService):
    """A chat has one label, its newest part's. The others would show as chats that are gone."""

    def __init__(self, store: SessionStore, scope: str, parts: ChatParts, **options: Any) -> None:
        super().__init__(store, scope, **options)
        self._parts = parts

    def list(self) -> list[dict[str, Any]]:
        earlier = self._parts.newest()
        return [row for row in super().list() if row["session_id"] not in earlier]
