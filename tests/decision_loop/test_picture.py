"""Tests for the pure picture model: each chat flag at its limit minus one second and at the
limit, which chats are left out, the entity flags, the caps, the chat switch and the worktree
links. Every time is a parameter, so nothing reads a clock. The limits are written as numbers
here on purpose: a changed constant must break a test."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest

from viki_agent.automation.brief import InboxFacts, TaskFacts, TaskItem, VaultFacts
from viki_agent.automation.kanban import Card, KanbanRead
from viki_agent.code.worktrees import WorktreeView
from viki_agent.decision_loop import contracts, picture
from viki_agent.decision_loop.detectors import Observation
from viki_agent.decision_loop.picture import (
    COUNTS,
    ChatFacts,
    Picture,
    WorktreeLinks,
    build_picture,
    links_of,
)

SCOPE = "ws-vault"
WALL = datetime(2026, 12, 9, 12, 0, tzinfo=UTC)
MONO = 10_000.0
TODAY = date(2026, 12, 9)
NO_LINKS = WorktreeLinks(0, {})


def chat(session_id: str = "c1", **changes: Any) -> ChatFacts:
    """A quiet, idle chat: no card, no turn, nothing flagged."""
    base = ChatFacts(
        session_id=session_id,
        read_only=False,
        state="ready",
        card_kind=None,
        card_since=None,
        turn_since=None,
        turn_result=None,
        turn_ended=None,
        last_event=MONO - 5,
        context_percent=None,
        mode="default",
        model="model-a",
        closed=False,
        error=None,
    )
    return replace(base, **changes)


def observation(**changes: Any) -> Observation:
    base = Observation(SCOPE, "vault", None, (), (), None, ())
    return replace(base, **changes)


def vault_with(*items: TaskItem) -> VaultFacts:
    inbox = InboxFacts(count=0, oldest=None, checked=0, undated=0, partial=False)
    tasks = TaskFacts(
        overdue=0, today=0, soon=0, items=items, files=1, files_key="k", partial=False
    )
    return VaultFacts(inbox=inbox, tasks=tasks)


def card(ref: str, status: str | None, changed: datetime = WALL, title: str = "") -> Card:
    return Card(ref=ref, title=title or f"Title {ref}", status=status, tags=(), changed=changed)


def pic(
    chats: tuple[ChatFacts, ...] = (),
    *,
    opened: Mapping[str, float] | None = None,
    focused: str | None = None,
    own: frozenset[str] = frozenset(),
    watch_chats: bool = True,
    watch_kanban: bool = True,
    watch_tasks: bool = True,
    watch_approvals: bool = True,
    obs: Observation | None = None,
    links: WorktreeLinks = NO_LINKS,
) -> Picture:
    seen = opened or {}
    return build_picture(
        scope=SCOPE,
        wall=WALL,
        mono=MONO,
        today=TODAY,
        chats=chats,
        opened_at=seen.get,
        focused_chat=focused,
        own=own,
        watch_chats=watch_chats,
        watch_kanban=watch_kanban,
        watch_tasks=watch_tasks,
        watch_approvals=watch_approvals,
        obs=obs or observation(),
        links=links,
    )


def flags(picture_: Picture) -> list[tuple[str, str]]:
    return [(line.key, line.flag) for line in picture_.lines]


def waiting(age: float) -> ChatFacts:
    return chat(state="needs", card_kind="permission", card_since=MONO - age)


def failed(ended_ago: float = 1) -> ChatFacts:
    return chat(state="failed", turn_result="error", turn_ended=MONO - ended_ago)


def stalled(quiet_for: float) -> ChatFacts:
    return chat(state="working", turn_since=MONO - 4000, last_event=MONO - quiet_for)


def unopened(ended_ago: float) -> ChatFacts:
    return chat(state="done", turn_result="success", turn_ended=MONO - ended_ago)


def full(percent: int) -> ChatFacts:
    return chat(context_percent=percent)


# ---- chat flags -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("flag", "below", "at"),
    [
        pytest.param("waiting", waiting(599), waiting(600), id="waiting-600s"),
        pytest.param("unopened", unopened(899), unopened(900), id="unopened-900s"),
        pytest.param("stalled", stalled(1799), stalled(1800), id="stalled-1800s"),
        pytest.param("context_full", full(79), full(80), id="context-full-80"),
    ],
)
def test_chat_flags_at_their_limits(flag: str, below: ChatFacts, at: ChatFacts) -> None:
    assert pic((below,)).lines == ()
    assert flags(pic((at,))) == [("c1", flag)]


@pytest.mark.parametrize(
    ("facts", "flag"),
    [
        pytest.param(failed(), "failed", id="failed"),
        pytest.param(waiting(5000), "waiting", id="waiting"),
        pytest.param(stalled(5000), "stalled", id="stalled"),
        pytest.param(unopened(5000), "unopened", id="unopened"),
        pytest.param(full(95), "context_full", id="context-full"),
    ],
)
def test_each_chat_flag_makes_one_line(facts: ChatFacts, flag: str) -> None:
    result = pic((facts,))
    assert flags(result) == [("c1", flag)]
    assert result.lines[0].kind == "chat"
    assert result.lines[0].state == facts.state


@pytest.mark.parametrize(
    ("facts", "top"),
    [
        pytest.param(
            chat(state="failed", turn_ended=MONO - 5, card_since=MONO - 700),
            "waiting",
            id="waiting",
        ),
        pytest.param(
            chat(
                state="failed",
                turn_ended=MONO - 5,
                turn_since=MONO - 4000,
                last_event=MONO - 2000,
            ),
            "failed",
            id="failed-over-stalled",
        ),
        pytest.param(
            chat(
                state="done",
                turn_ended=MONO - 1000,
                turn_since=MONO - 4000,
                last_event=MONO - 2000,
            ),
            "stalled",
            id="stalled-over-unopened",
        ),
        pytest.param(
            chat(state="done", turn_ended=MONO - 1000, context_percent=90),
            "unopened",
            id="unopened-over-context-full",
        ),
    ],
)
def test_the_top_flag_follows_the_order(facts: ChatFacts, top: str) -> None:
    assert flags(pic((facts,))) == [("c1", top)]


def test_context_full_is_the_last_flag_and_carries_its_percent() -> None:
    result = pic((chat(context_percent=92),))
    (line,) = result.lines
    assert (line.flag, line.percent) == ("context_full", 92)
    other = pic((waiting(700),)).lines[0]
    assert other.percent is None


def test_a_chat_with_an_open_card_is_not_stalled() -> None:
    facts = chat(
        state="needs", card_since=MONO - 100, turn_since=MONO - 4000, last_event=MONO - 3000
    )
    assert pic((facts,)).lines == ()


@pytest.mark.parametrize(
    "facts",
    [
        pytest.param(chat(state="working", turn_since=None, last_event=MONO - 5000), id="no-turn"),
        pytest.param(
            chat(state="working", turn_since=MONO - 9000, last_event=None), id="no-last-event"
        ),
        pytest.param(
            chat(state="working", turn_since=MONO - 9000, last_event=MONO - 5000, closed=True),
            id="closed",
        ),
    ],
)
def test_a_chat_that_cannot_be_stalled_is_not(facts: ChatFacts) -> None:
    assert pic((facts,)).lines == ()


def test_a_closed_chat_is_not_context_full() -> None:
    assert pic((chat(context_percent=99, closed=True),)).lines == ()


# ---- opened -----------------------------------------------------------------------------------


def test_a_failed_chat_is_flagged_until_the_owner_opens_it() -> None:
    facts = failed(ended_ago=100)
    ended = MONO - 100
    assert flags(pic((facts,))) == [("c1", "failed")]
    assert flags(pic((facts,), opened={"c1": ended - 1})) == [("c1", "failed")]
    assert pic((facts,), opened={"c1": ended}).lines == ()
    assert pic((facts,), opened={"c1": ended + 50}).lines == ()
    assert pic((facts,), focused="c1").lines == ()
    assert flags(pic((facts,), focused="other")) == [("c1", "failed")]


def test_an_unopened_chat_is_flagged_only_when_not_opened_since_it_finished() -> None:
    facts = unopened(ended_ago=2000)
    ended = MONO - 2000
    assert flags(pic((facts,), opened={"c1": ended - 1})) == [("c1", "unopened")]
    assert pic((facts,), opened={"c1": ended}).lines == ()
    assert pic((facts,), focused="c1").lines == ()


def test_a_failed_chat_with_no_turn_end_is_compared_from_its_last_event() -> None:
    facts = chat(state="failed", turn_ended=None, last_event=MONO - 50, error="start_failed")
    assert flags(pic((facts,), opened={"c1": MONO - 51})) == [("c1", "failed")]
    assert pic((facts,), opened={"c1": MONO - 50}).lines == ()


def test_a_done_chat_without_a_turn_end_is_not_unopened() -> None:
    assert pic((chat(state="done", turn_ended=None),)).lines == ()


# ---- who is left out --------------------------------------------------------------------------


def test_read_only_chats_and_own_chats_are_left_out_of_lines_and_count() -> None:
    chats = (
        waiting(700),
        replace(waiting(700), session_id="ro", read_only=True),
        replace(waiting(700), session_id="mine"),
    )
    result = pic(chats, own=frozenset({"mine"}))
    assert flags(result) == [("c1", "waiting")]
    assert result.counts["chats"] == 1


def test_watch_chats_off_gives_no_chat_lines_and_a_zero_count() -> None:
    result = pic((waiting(700), failed()), watch_chats=False, obs=observation(kanban=_cards()))
    assert result.chats is False
    assert result.counts["chats"] == 0
    assert [line.kind for line in result.lines] == ["card", "card"]
    assert pic((waiting(700),)).chats is True


# ---- line content -----------------------------------------------------------------------------


def test_a_chat_line_carries_its_time_action_and_worktree() -> None:
    links = WorktreeLinks(1, {"c1": "feat-a"})
    (line,) = pic((waiting(700),), links=links).lines
    assert line.since == WALL - timedelta(seconds=700)
    assert line.title == ""
    assert line.source == "chat watch"
    assert line.worktree == "feat-a"
    assert line.action == contracts.ActionSpec("open_chat", "Open chat", False, session_id="c1")
    assert pic((waiting(700),)).lines[0].worktree is None


@pytest.mark.parametrize(
    ("facts", "since_ago"),
    [
        pytest.param(waiting(700), 700, id="waiting-since-the-card"),
        pytest.param(failed(ended_ago=30), 30, id="failed-since-the-end"),
        pytest.param(stalled(2000), 2000, id="stalled-since-the-last-event"),
        pytest.param(unopened(1000), 1000, id="unopened-since-the-end"),
        pytest.param(chat(context_percent=90, last_event=MONO - 40), 40, id="full-since-event"),
    ],
)
def test_since_is_the_wall_time_the_fact_began(facts: ChatFacts, since_ago: int) -> None:
    (line,) = pic((facts,)).lines
    assert line.since == WALL - timedelta(seconds=since_ago)


def test_chat_lines_are_oldest_first_and_unknown_times_last() -> None:
    chats = (
        replace(waiting(700), session_id="newer"),
        replace(waiting(900), session_id="older"),
        replace(failed(ended_ago=10), session_id="a-fresh", last_event=None, turn_ended=None),
        replace(waiting(800), session_id="middle"),
    )
    assert [line.key for line in pic(chats).lines] == ["older", "middle", "newer", "a-fresh"]


# ---- entity flags -----------------------------------------------------------------------------


def _cards() -> KanbanRead:
    cards = (
        card("kanban/a.md", "blocked", WALL - timedelta(hours=2), "Alpha"),
        card("kanban/b.md", "review", WALL - timedelta(hours=5), "Beta"),
        card("kanban/c.md", "working"),
        card("kanban/d.md", "todo"),
        card("kanban/e.md", "done"),
        card("kanban/f.md", None),
    )
    return KanbanRead(cards, (), True)


def test_entity_flags() -> None:
    folders = (
        contracts.CheckFolder("code-a", "alpha", "h1", "failed"),
        contracts.CheckFolder("code-b", "beta", "h2", "passed"),
        contracts.CheckFolder("code-c", "gamma", "h3", "running"),
        contracts.CheckFolder("code-d", "delta", "h4", "failed"),
    )
    tasks = (
        TaskItem("10-projects/p/tasks.md", 4, "Renew passport", TODAY - timedelta(days=1)),
        TaskItem("10-projects/p/tasks.md", 2, "File taxes", TODAY - timedelta(days=9)),
        TaskItem("10-projects/p/tasks.md", 7, "Call back", TODAY),
        TaskItem("10-projects/p/tasks.md", 9, "Later", TODAY + timedelta(days=3)),
    )
    obs = observation(
        kanban=_cards(),
        checks=contracts.CheckLook(folders),
        vault=vault_with(*tasks),
    )
    result = pic(obs=obs)
    assert [(line.kind, line.key, line.flag, line.title) for line in result.lines] == [
        ("card", "kanban/b.md", "needs_you", "Beta"),
        ("card", "kanban/a.md", "needs_you", "Alpha"),
        ("check", "code-a", "failed", "alpha"),
        ("check", "code-d", "failed", "delta"),
        ("task", "10-projects/p/tasks.md:2", "overdue", "File taxes"),
        ("task", "10-projects/p/tasks.md:4", "overdue", "Renew passport"),
    ]
    assert result.counts["cards"] == 6
    assert result.counts["checks"] == 4
    assert result.counts["tasks"] == 4


def test_entity_lines_open_their_home() -> None:
    folders = (contracts.CheckFolder("code-a", "alpha", "h1", "failed"),)
    obs = observation(
        kanban=KanbanRead((card("kanban/a.md", "blocked", WALL),), (), True),
        checks=contracts.CheckLook(folders),
        vault=vault_with(TaskItem("t/tasks.md", 3, "Do it", TODAY - timedelta(days=1))),
    )
    by_kind = {line.kind: line for line in pic(obs=obs).lines}
    assert by_kind["card"].action == contracts.ActionSpec(
        "open_note", "Open note", False, workspace_id=SCOPE, ref="kanban/a.md"
    )
    assert by_kind["card"].since == WALL
    assert by_kind["check"].action == contracts.ActionSpec(
        "open_code", "Open in Code", False, workspace_id="code-a"
    )
    assert by_kind["task"].action == contracts.ActionSpec(
        "open_note", "Open note", False, workspace_id=SCOPE, ref="t/tasks.md"
    )
    assert {line.source for line in by_kind.values()} == {"kanban", "saved checks", "vault tasks"}
    assert all(line.state is None and line.percent is None for line in by_kind.values())


def test_approvals_are_counted_and_make_no_line() -> None:
    approvals: tuple[Mapping[str, Any], ...] = (
        {"kind": "native", "id": "1", "title": "One", "attention": True},
        {"kind": "native", "id": "2", "title": "Two", "attention": False},
        {"kind": "proposal", "id": "3", "title": "Three", "attention": True},
        {"kind": "proposal", "id": "4", "title": "Four"},
    )
    result = pic(obs=observation(approvals=approvals))
    assert result.counts["approvals"] == 2
    assert result.lines == ()


@pytest.mark.parametrize(
    ("off", "part", "kind"),
    [
        pytest.param("watch_kanban", "cards", "card", id="kanban"),
        pytest.param("watch_tasks", "tasks", "task", id="tasks"),
        pytest.param("watch_approvals", "approvals", None, id="approvals"),
    ],
)
def test_a_switch_off_leaves_its_part_out_and_the_others_stay(
    off: str, part: str, kind: str | None
) -> None:
    approvals: tuple[Mapping[str, Any], ...] = ({"kind": "native", "id": "1", "attention": True},)
    late = TaskItem("10-projects/p/tasks.md", 4, "Renew passport", TODAY - timedelta(days=1))
    folders = (contracts.CheckFolder("code-a", "alpha", "h1", "failed"),)
    obs = observation(
        kanban=_cards(),
        checks=contracts.CheckLook(folders),
        vault=vault_with(late),
        approvals=approvals,
    )
    on = pic((waiting(700),), obs=obs)
    assert on.counts[part] > 0
    switches: dict[str, Any] = {off: False}
    result = pic((waiting(700),), obs=obs, **switches)
    assert result.counts[part] == 0
    assert kind is None or kind not in {line.kind for line in result.lines}
    for name in ("chats", "cards", "checks", "tasks", "approvals"):
        if name != part:
            assert result.counts[name] == on.counts[name] > 0
    assert [line for line in on.lines if line.kind != kind] == [
        line for line in result.lines if line.kind != kind
    ]


def test_tasks_and_approvals_off_leave_an_overdue_task_unseen() -> None:
    late = TaskItem("10-projects/p/tasks.md", 4, "Renew passport", TODAY - timedelta(days=1))
    approvals: tuple[Mapping[str, Any], ...] = ({"kind": "native", "id": "1", "attention": True},)
    obs = observation(vault=vault_with(late), approvals=approvals)
    result = pic(obs=obs, watch_tasks=False, watch_approvals=False)
    assert (result.counts["tasks"], result.counts["approvals"]) == (0, 0)
    assert result.lines == ()


def test_missing_parts_count_zero_and_never_raise() -> None:
    result = pic()
    assert set(result.counts) == set(COUNTS)
    assert all(value == 0 for value in result.counts.values())
    unread = observation(
        checks=contracts.CheckLook(None, ("listing",)), kanban=KanbanRead((), (), False)
    )
    assert pic(obs=unread).counts["checks"] == 0
    assert pic(obs=unread).counts["cards"] == 0


def test_the_picture_names_its_scope_and_moment() -> None:
    result = pic(links=WorktreeLinks(3, {}))
    assert (result.scope, result.at) == (SCOPE, WALL)
    assert result.counts["worktrees"] == 3
    assert tuple(result.counts) == COUNTS


# ---- caps -------------------------------------------------------------------------------------


def test_lines_are_capped_per_kind_oldest_first() -> None:
    chats = tuple(replace(waiting(700 + n), session_id=f"c{n}") for n in range(8))
    cards = KanbanRead(
        tuple(card(f"kanban/{n}.md", "blocked", WALL - timedelta(hours=n)) for n in range(1, 9)),
        (),
        True,
    )
    result = pic(chats, obs=observation(kanban=cards))
    chat_keys = [line.key for line in result.lines if line.kind == "chat"]
    card_keys = [line.key for line in result.lines if line.kind == "card"]
    assert chat_keys == ["c7", "c6", "c5", "c4", "c3"]
    assert card_keys == [f"kanban/{n}.md" for n in (8, 7, 6, 5, 4)]
    assert result.counts["chats"] == 8
    assert result.counts["cards"] == 8


def test_the_total_cap_cuts_from_the_end_of_the_line_order(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(picture, "MAX_LINES", 7)
    chats = tuple(replace(waiting(700 + n), session_id=f"c{n}") for n in range(5))
    cards = KanbanRead(tuple(card(f"kanban/{n}.md", "blocked") for n in range(5)), (), True)
    result = pic(chats, obs=observation(kanban=cards))
    assert [line.kind for line in result.lines] == ["chat"] * 5 + ["card"] * 2


def test_the_default_caps() -> None:
    assert (picture.MAX_LINES_PER_KIND, picture.MAX_LINES) == (5, 20)
    assert picture.KINDS == ("chat", "card", "check", "task")
    assert picture.COUNTS == ("chats", "worktrees", "cards", "checks", "approvals", "tasks")
    assert picture.CHAT_FLAGS == ("waiting", "failed", "stalled", "unopened", "context_full")
    assert picture.CONTEXT_FULL_PERCENT > contracts.CONTEXT_NEARLY_FULL


# ---- worktree links ---------------------------------------------------------------------------


def view(worktree_id: str, name: str, owner: str | None = None) -> WorktreeView:
    return WorktreeView(
        worktree_id=worktree_id,
        workspace_id="code-a",
        project="alpha",
        name=name,
        path="<tree>",
        scratch=None,
        branch=f"viki/{name}",
        base_oid="0" * 40,
        state="ready",
        origin="cli",
        owner_session=owner,
        purpose="",
        pinned=False,
        created_at="2026-12-09T10:00:00Z",
        updated_at="2026-12-09T10:00:00Z",
    )


def test_links_map_owner_sessions_and_session_roots_to_worktree_names() -> None:
    views = (view("w1", "feat-a", owner="s-owner"), view("w2", "feat-b"), view("w3", "feat-c"))
    roots = (
        {"session_id": "s-root", "worktree_id": "w2"},
        {"session_id": "s-none", "worktree_id": None},
        {"session_id": "s-gone", "worktree_id": "w-missing"},
        {"session_id": "s-owner", "worktree_id": "w3"},
    )
    links = links_of(views, roots)
    assert links.count == 3
    assert dict(links.by_session) == {"s-owner": "feat-a", "s-root": "feat-b"}


def test_links_of_nothing_is_empty() -> None:
    links = links_of((), ())
    assert (links.count, dict(links.by_session)) == (0, {})
