"""Worker chat reads: a row's state and a transcript page's newest messages, pure."""

from __future__ import annotations

from dataclasses import dataclass

import pytest

from viki_agent.catalog import HistoryPage
from viki_agent.code.worker_read import (
    MAX_LAST_REPLY_CHARS,
    MAX_READ_CHARS,
    MAX_READ_MESSAGES,
    history_view,
    row_view,
)
from viki_agent.code.worktrees import WorktreeView
from viki_agent.events import Event, TextDelta, TextDone, ThinkingDone, UserMessage

SID = "11111111-1111-4111-8111-111111111111"
WID = "22222222-2222-4222-8222-222222222222"
STAMP = "2026-12-07T10:00:00.000Z"


@dataclass(frozen=True)
class Row:
    session_id: str = SID
    worktree_id: str = WID
    created_at: str = STAMP
    ended_at: str | None = None
    ended_by: str | None = None


@dataclass(frozen=True)
class Actor:
    busy: bool = False
    waiting: bool = False
    live: bool = True
    agents: int = 0


def tree(name: str = "fix-login", project: str | None = "viki-agent") -> WorktreeView:
    return WorktreeView(
        worktree_id=WID,
        workspace_id="w" * 36,
        project=project,
        name=name,
        path="C:/trees/fix-login",
        scratch=None,
        branch="viki/fix-login",
        base_oid="a" * 40,
        state="ready",
        origin="cli",
        owner_session=None,
        purpose="",
        pinned=False,
        created_at=STAMP,
        updated_at=STAMP,
    )


def page(events: list[Event], status: str = "complete") -> HistoryPage:
    return HistoryPage(events=events, next_before_uuid=None, status=status)  # type: ignore[arg-type]


def test_open_row_states_follow_the_actor() -> None:
    row = Row()
    assert row_view(row, Actor(busy=True), tree())["state"] == "working"
    assert row_view(row, Actor(waiting=True), tree())["state"] == "needs_you"
    assert row_view(row, Actor(busy=True, waiting=True), tree())["state"] == "needs_you"
    assert row_view(row, Actor(), tree())["state"] == "idle"
    assert row_view(row, None, tree())["state"] == "closed"


def test_a_worker_whose_agents_still_work_is_working() -> None:
    assert row_view(Row(), Actor(agents=2), tree())["state"] == "working"


def test_a_worker_whose_process_ended_is_closed() -> None:
    assert row_view(Row(), Actor(live=False), tree())["state"] == "closed"


def test_a_worker_a_message_is_on_its_way_to_is_working() -> None:
    # Its process may still be starting.
    for actor in (None, Actor(live=False), Actor()):
        assert row_view(Row(), actor, tree(), sending=True)["state"] == "working"
    assert row_view(Row(), Actor(waiting=True), tree(), sending=True)["state"] == "needs_you"


def test_row_view_fields_and_display_names() -> None:
    view = row_view(Row(), Actor(), tree("fix-login", "viki-agent"))
    assert view == {
        "session_id": SID,
        "worktree_id": WID,
        "worktree": "fix-login",
        "project": "viki-agent",
        "state": "idle",
        "ended_by": None,
        "created_at": STAMP,
    }


def test_gone_tree_gives_null_names() -> None:
    view = row_view(Row(), None, None)
    assert view["worktree"] is None
    assert view["project"] is None
    assert view["worktree_id"] == WID
    assert row_view(Row(), Actor(), tree(project=None))["project"] is None


@pytest.mark.parametrize("by", ["chat", "owner", "failed"])
def test_ended_row_is_ended_whatever_the_actor(by: str) -> None:
    row = Row(ended_at=STAMP, ended_by=by)
    for actor in (None, Actor(), Actor(busy=True), Actor(waiting=True)):
        view = row_view(row, actor, tree())
        assert view["state"] == "ended"
        assert view["ended_by"] == by


def user(text: str) -> Event:
    return UserMessage(text=text)


def reply(text: str, block: str = "b") -> Event:
    return TextDone(block_id=block, text=text)


def test_history_keeps_user_and_assistant_text_in_order() -> None:
    events: list[Event] = [
        user("one"),
        TextDelta(block_id="b", text="par"),
        ThinkingDone(block_id="t", text="hmm", duration_ms=1),
        reply("two"),
        user("three"),
    ]
    out = history_view(page(events))
    assert out == {
        "status": "complete",
        "messages": [
            {"role": "user", "text": "one"},
            {"role": "assistant", "text": "two"},
            {"role": "user", "text": "three"},
        ],
    }


def test_history_keeps_the_newest_twenty_oldest_first() -> None:
    total = MAX_READ_MESSAGES + 5
    out = history_view(page([user(f"m{i}") for i in range(total)]))
    texts = [m["text"] for m in out["messages"]]
    assert MAX_READ_MESSAGES == 20
    assert texts == [f"m{i}" for i in range(5, total)]


def test_history_exactly_twenty_is_kept_whole() -> None:
    out = history_view(page([user(f"m{i}") for i in range(MAX_READ_MESSAGES)]))
    assert len(out["messages"]) == MAX_READ_MESSAGES
    assert out["messages"][0]["text"] == "m0"


def test_text_is_cut_to_the_character_limit() -> None:
    assert MAX_READ_CHARS == 4000
    out = history_view(page([reply("x" * 4000), reply("y" * 4001), user("z" * 4001), reply("ok")]))
    assert [len(m["text"]) for m in out["messages"]] == [4000, 4000, 4000, 2]
    # Only a text that was cut says so.
    assert [m.get("truncated") for m in out["messages"]] == [None, True, True, None]


def test_the_newest_reply_is_whole_up_to_its_larger_limit() -> None:
    assert MAX_LAST_REPLY_CHARS == 32_000
    report = "x" * 31_997 + "END"
    out = history_view(page([reply("old" * 2000), reply(report), user("thanks")]))
    assert out["messages"][1] == {"role": "assistant", "text": report}
    assert (len(out["messages"][0]["text"]), out["messages"][0].get("truncated")) == (4000, True)
    [cut] = history_view(page([reply(report + "x")]))["messages"]
    assert cut == {"role": "assistant", "text": report, "truncated": True}


def test_cut_never_splits_a_surrogate_pair() -> None:
    # An emoji is two UTF-16 units; the cut counts characters, so it is kept or dropped whole.
    text = "a" * 3999 + "\U0001f600" + "tail"
    cut = history_view(page([user(text)]))["messages"][0]["text"]
    assert cut == "a" * 3999 + "\U0001f600"
    cut.encode("utf-8")
    text = "a" * 4000 + "\U0001f600"
    cut = history_view(page([user(text)]))["messages"][0]["text"]
    assert cut == "a" * 4000


def test_cut_multibyte_text_stays_valid() -> None:
    text = "日本語" * 2000
    cut = history_view(page([user(text)]))["messages"][0]["text"]
    assert len(cut) == 4000
    assert cut.encode("utf-8").decode("utf-8") == cut


def test_lone_surrogate_in_a_transcript_is_replaced() -> None:
    cut = history_view(page([reply("ok\ud83dx")]))["messages"][0]["text"]
    assert cut == "ok\ufffdx"
    cut.encode("utf-8")


@pytest.mark.parametrize("status", ["complete", "partial", "busy", "missing", "unreadable"])
def test_every_status_passes_through(status: str) -> None:
    events = [user("hi")] if status in ("complete", "partial") else []
    out = history_view(page(events, status))
    assert out["status"] == status
    assert len(out["messages"]) == len(events)


def test_empty_page_has_no_messages() -> None:
    assert history_view(page([])) == {"status": "complete", "messages": []}
