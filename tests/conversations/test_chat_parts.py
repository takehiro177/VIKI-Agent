"""The parts of a chat whose agent changed, over a real store: what one change writes, what it takes
back, who may take a chat over, and the chat's one row."""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import pytest

from tests.persistence.test_storage_schema50 import _every_row
from viki_agent.conversations.chat_parts import ChatChanged, ChatLabels, ChatParts, PartChange
from viki_agent.drivers.provider import AgentProvider
from viki_agent.events import ChatPart, SessionRow
from viki_agent.state import AppState, Prefs
from viki_agent.storage import MAX_SESSION_METADATA, StateError

SCOPE = "a" * 64
NOW = "2026-12-26T12:00:00.000Z"
CLAUDE, CODEX, AGAIN, OTHER, WORK = (
    f"{n}{n}{n}{n}{n}{n}{n}{n}-1111-4111-8111-111111111111" for n in "abcde"
)


def part(session_id: str, provider: AgentProvider = "claude", model: str | None = None) -> ChatPart:
    return ChatPart(session_id=session_id, provider=provider, model=model)


A, B, C = part(CLAUDE, model="opus"), part(CODEX, "codex", "gpt-synthetic"), part(AGAIN)


class Chats:
    """`gone` are the sessions without a history."""

    def __init__(self, tmp_path: Path) -> None:
        self.store = AppState(tmp_path / "state.json", Prefs()).store
        self.gone: set[str] = set()
        self.asked: list[set[str]] = []
        self.parts = ChatParts(self.store, SCOPE, self.began)

    def began(self, sessions: set[str]) -> set[str]:
        self.asked.append(set(sessions))
        return sessions - self.gone

    def change(self, source: ChatPart, target: ChatPart) -> PartChange:
        change = self.parts.change(source, target)
        assert change is not None
        return change

    def record(self, change: PartChange) -> PartChange:
        with self.store._connection(write=True) as connection:
            change.record(connection, str(uuid.uuid4()), NOW)
        return change

    def take_back(self, change: PartChange) -> None:
        with self.store._connection(write=True) as connection:
            change.take_back(connection)

    def go_on(self, *parts: ChatPart) -> PartChange:
        """The chat of the first part goes on with each of the others."""
        pairs = zip(parts, parts[1:], strict=False)
        return [self.record(self.change(source, target)) for source, target in pairs][-1]

    def rows(self, sql: str) -> list[tuple[Any, ...]]:
        with self.store._connection() as connection:
            return connection.execute(sql).fetchall()

    def everything(self) -> dict[str, Any]:
        with self.store._connection() as connection:
            return _every_row(connection)

    def label(self, session_id: str, revision: int = 1, **fields: Any) -> None:
        row = {"title": "", "pinned": 0, "archived": 0, "unread": 0, "color": None, **fields}
        row |= {"session_id": session_id, "revision": revision}
        self.store.update_session_metadata(SCOPE, session_id, lambda _row: row)

    def labels(self) -> dict[str, dict[str, Any]]:
        return {row["session_id"]: row for row in self.store.list_session_metadata(SCOPE)}

    def hand_over(self, parent: str, number: int, *, tree: str | None = None) -> str:
        """Work that `parent` handed to a chat, or in a worktree of its own for a worker chat."""
        child = str(uuid.uuid4())
        with self.store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO worker_chats "
                "(session_id,parent_session,worktree_id,vault_id,created_at) VALUES (?,?,?,?,?)",
                (child, parent, tree, OTHER, NOW),
            )
            if tree is None:
                connection.execute(
                    "INSERT INTO handovers "
                    "(parent_session,call_id,number,child_session,agent,asked_at) "
                    "VALUES (?,?,?,?,?,?)",
                    (parent, f"toolu_{number}", number, child, "codex", NOW),
                )
        return child


@pytest.fixture
def chats(tmp_path: Path) -> Chats:
    return Chats(tmp_path)


def row(session_id: str, title: str, modified: str = NOW, **fields: Any) -> SessionRow:
    return SessionRow(
        session_id=session_id,
        title=title,
        first_prompt=title,
        entrypoint="viki-agent",
        modified=modified,
        cli_version="1",
        other=False,
        **fields,
    )


# ---- the record ----------------------------------------------------------------------------------


def test_the_first_change_makes_two_parts_and_each_later_one_adds_one(chats: Chats) -> None:
    assert chats.parts.chat(CLAUDE) == (part(CLAUDE),)
    chats.go_on(A, B)
    stored = "SELECT chat_id,position,session_id,provider,model,started_at FROM chat_parts"
    assert chats.rows(stored) == [
        (CLAUDE, 1, CLAUDE, "claude", "opus", None),
        (CLAUDE, 2, CODEX, "codex", "gpt-synthetic", NOW),
    ]
    chats.go_on(B, A, B)
    assert chats.rows(stored)[2:] == [
        (CLAUDE, 3, CLAUDE, "claude", "opus", NOW),
        (CLAUDE, 4, CODEX, "codex", "gpt-synthetic", NOW),
    ]
    for session_id in (CLAUDE, CODEX):  # each session of the chat names the whole chat
        assert chats.parts.chat(session_id) == (A, B, A, B)


@pytest.mark.parametrize("before", [(), (A, B), (A, B, C)], ids=["first", "back", "fresh"])
def test_a_change_that_is_taken_back_leaves_the_store_as_it_was(
    chats: Chats, before: tuple[ChatPart, ...]
) -> None:
    if before:
        chats.go_on(*before)
    source = before[-1] if before else A
    chats.label(source.session_id, 7, title="Release", pinned=1, color="red", unread=1)
    chats.hand_over(source.session_id, 1)
    chats.hand_over(source.session_id, 2, tree=WORK)
    target = B if source.provider == "claude" else A
    if before:
        chats.label(target.session_id, 3, title="Old title", archived=1)
    was = chats.everything()

    change = chats.record(chats.change(source, target))
    assert chats.everything() != was
    chats.take_back(change)
    assert chats.everything() == was


def test_a_label_the_user_changed_meanwhile_is_not_taken_back(chats: Chats) -> None:
    chats.label(CLAUDE, title="Release")
    change = chats.go_on(A, B)
    chats.label(CODEX, 2, title="Release 2")
    chats.take_back(change)
    assert chats.labels()[CODEX]["title"] == "Release 2"


def test_two_changes_of_one_chat_make_one(chats: Chats) -> None:
    here, there = chats.change(A, B), chats.change(A, part(OTHER, "codex"))
    chats.record(here)
    was = chats.everything()
    with pytest.raises(ChatChanged):
        chats.record(there)
    assert chats.everything() == was

    # The same for a chat that has parts already.
    here, there = chats.change(B, A), chats.change(B, C)
    chats.record(there)
    was = chats.everything()
    with pytest.raises(ChatChanged):
        chats.record(here)
    assert chats.everything() == was


def test_a_session_of_another_chat_cannot_be_written_into_this_one(chats: Chats) -> None:
    late = chats.change(part(OTHER), B)
    chats.go_on(A, B)
    was = chats.everything()
    with pytest.raises(StateError):
        chats.record(late)
    assert chats.everything() == was


# ---- what goes along -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("old", "own", "new"),
    [
        ({"title": "Release", "pinned": 1, "color": "red"}, None, 1),
        ({"title": "Release", "archived": 1, "unread": 1}, {"title": "Before", "pinned": 1}, 5),
        # Without a label the chat has no title, no pin and no colour: its old one must go.
        (None, {"title": "Before", "pinned": 1, "color": "red", "archived": 1}, 5),
        (None, None, None),
        ({"archived": 1}, None, None),
    ],
)
def test_title_pin_and_colour_go_along(
    chats: Chats, old: dict[str, Any] | None, own: dict[str, Any] | None, new: int | None
) -> None:
    chats.go_on(A, B)
    if old is not None:
        chats.label(CODEX, 9, **old)
    if own is not None:
        chats.label(CLAUDE, 4, **own)
    chats.go_on(B, A)
    label = chats.labels().get(CLAUDE)
    if new is None:
        assert label is None
        return
    copied = {name: (old or {}).get(name) for name in ("title", "pinned", "color")}
    assert label == {
        "session_id": CLAUDE,
        "revision": new,
        "title": copied["title"] or "",
        "pinned": copied["pinned"] or 0,
        "color": copied["color"],
        "archived": 0,  # the user just wrote in this chat
        "unread": 0,
    }


def test_a_full_store_of_labels_still_lets_the_chat_go_on(chats: Chats) -> None:
    chats.label(CLAUDE, title="Release")
    with chats.store._connection(write=True) as connection:
        connection.executemany(
            "INSERT INTO session_metadata (scope,session_id,revision,title,pinned,archived,unread) "
            "VALUES (?,?,1,'x',0,0,0)",
            [(SCOPE, str(uuid.uuid4())) for _ in range(MAX_SESSION_METADATA - 1)],
        )
    chats.go_on(A, B)
    assert chats.parts.chat(CODEX) == (A, B)
    assert CODEX not in chats.labels()  # which raises past the limit


def test_the_work_it_handed_over_goes_along(chats: Chats) -> None:
    first = chats.hand_over(CLAUDE, 1)
    in_worktree = chats.hand_over(CLAUDE, 0, tree=WORK)
    other = chats.hand_over(OTHER, 1)
    chats.go_on(A, B)
    second = chats.hand_over(CODEX, 2)
    chats.go_on(B, C)
    asks = "SELECT parent_session,number,child_session FROM handovers ORDER BY rowid"
    assert chats.rows(asks) == [(AGAIN, 1, first), (OTHER, 1, other), (AGAIN, 2, second)]
    parents = dict(chats.rows("SELECT session_id,parent_session FROM worker_chats"))
    assert parents[first] == parents[second] == AGAIN
    # A worker in a worktree stays with the session that owns the worktree.
    assert parents[in_worktree] == CLAUDE and parents[other] == OTHER


# ---- who may take a chat over --------------------------------------------------------------------


def test_who_may_take_a_chat_over(chats: Chats) -> None:
    x, y = part(OTHER), part(WORK, "codex")
    chats.go_on(A, B)
    chats.go_on(x, y)
    assert chats.parts.change(A, C) is None  # not the chat's newest part
    assert chats.parts.change(A, B) is None
    assert chats.parts.change(B, x) is None  # a part of another chat, its first and its newest
    assert chats.parts.change(part(AGAIN), y) is None

    back, fresh = chats.change(B, A), chats.change(B, C)
    assert (back.used, back.back) == (True, True)
    assert (fresh.used, fresh.back) == (False, False)
    # With a newer part of its agent in the chat, an older one has missed more than that part.
    chats.go_on(B, C)
    assert (chats.change(C, B).used, chats.change(C, B).back) == (True, True)
    chats.go_on(C, B)
    assert (chats.change(B, A).used, chats.change(B, A).back) == (True, False)


@pytest.mark.parametrize("side", ["source", "target"])
def test_a_chat_that_was_handed_its_work_keeps_its_agent(chats: Chats, side: str) -> None:
    child = part(chats.hand_over(OTHER, 1), "codex")
    pair = (child, A) if side == "source" else (A, child)
    assert chats.parts.change(*pair) is None


# ---- a part that has no history ------------------------------------------------------------------


def test_a_part_without_a_history_does_not_count_until_it_has_one(chats: Chats) -> None:
    """The app died between the record and the send, or the newest session's file is gone."""
    chats.go_on(A, B)
    chats.gone = {CODEX}
    assert chats.parts.chat(CLAUDE) == (A,)
    assert chats.parts.chat(CODEX) == (part(CODEX),)
    assert chats.parts.rows([row(CLAUDE, "Question")]) == [row(CLAUDE, "Question")]

    # The chat goes on from the part before it, and the next change takes its place.
    fresh = part(OTHER, "codex")
    chats.record(chats.change(A, fresh))
    assert chats.rows("SELECT position,session_id FROM chat_parts") == [(1, CLAUDE), (2, OTHER)]
    assert chats.parts.chat(OTHER) == (A, fresh)


def test_a_launch_gives_the_work_back_when_the_message_never_went_out(chats: Chats) -> None:
    first = chats.hand_over(CLAUDE, 1)
    chats.go_on(A, B)
    work = "SELECT parent_session,child_session FROM handovers"
    record = chats.rows("SELECT * FROM chat_parts")
    chats.parts.recover()
    assert chats.rows(work) == [(CODEX, first)]
    chats.gone = {CLAUDE, CODEX}  # a chat of another vault, which this launch knows nothing of
    chats.parts.recover()
    assert chats.rows(work) == [(CODEX, first)]
    chats.gone = {CODEX}
    chats.parts.recover()
    assert chats.rows(work) == chats.rows("SELECT parent_session,session_id FROM worker_chats")
    assert chats.rows(work) == [(CLAUDE, first)]
    assert chats.rows("SELECT * FROM chat_parts") == record  # which stays: it may have gone


def test_a_history_that_came_keeps_the_part(chats: Chats) -> None:
    chats.go_on(A, B)
    chats.gone = {CLAUDE}  # an earlier part's file may be gone: the chat still has it
    assert chats.parts.chat(CODEX) == (A, B)


# ---- one row, one label --------------------------------------------------------------------------


def test_a_chat_is_one_row_with_its_parts(chats: Chats) -> None:
    alone = row(OTHER, "Alone", "2026-12-26T13:00:00.000Z")
    asked = row(CLAUDE, "First question", "2026-12-26T11:00:00.000Z")
    going_on = row(CODEX, "Go on", "2026-12-26T14:00:00.000Z", provider="codex")
    listed = [going_on, alone, asked]
    chats.asked.clear()
    assert chats.parts.rows(listed) == listed and chats.asked == []

    chats.go_on(A, B)
    chats.asked.clear()
    [chat, other] = chats.parts.rows(listed)
    assert chats.asked == []  # a listed session has a history
    assert other == alone
    assert (chat.session_id, chat.provider, chat.parts) == (CODEX, "codex", [A, B])
    assert (chat.title, chat.first_prompt) == ("First question", "Go on")
    assert chat.modified == going_on.modified
    chats.label(CODEX, title="Release")
    assert chats.parts.rows(listed)[0].title == "Release"

    chats.go_on(B, A)  # back in the first session: its row stands for the chat
    [_, chat] = chats.parts.rows([going_on, alone, asked])
    assert (chat.session_id, chat.parts, chat.title) == (CLAUDE, [A, B, A], "Release")


def test_a_chat_keeps_its_row_while_its_newest_part_is_not_listed_yet(chats: Chats) -> None:
    chats.go_on(A, B, C)
    listed = [row(CODEX, "Go on", provider="codex"), row(CLAUDE, "First question")]
    [chat] = chats.parts.rows(listed)
    assert (chat.session_id, chat.provider, chat.title) == (AGAIN, "claude", "First question")
    assert chat.parts == [A, B, C]
    # Its first part was not listed either: the oldest that was names the chat.
    assert chats.parts.rows(listed[:1])[0].title == "Go on"


def test_a_chat_has_one_label_its_newest_parts(chats: Chats) -> None:
    labels = ChatLabels(chats.store, SCOPE, chats.parts)
    for session_id in (CLAUDE, OTHER):
        chats.label(session_id, title="Release")
    assert {label["session_id"] for label in labels.list()} == {CLAUDE, OTHER}
    chats.go_on(A, B)
    assert {label["session_id"] for label in labels.list()} == {CODEX, OTHER}
    chats.gone = {CODEX}
    assert {label["session_id"] for label in labels.list()} == {CLAUDE, OTHER}
