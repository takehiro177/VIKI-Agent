"""Tests for the pure picture model: each chat flag at its limit minus one second and at the
limit, which chats are left out, the entity flags, the terminal, limit and card flags, the caps,
the chat switch and the worktree links. Every time is a parameter, so nothing reads a clock. The
limits are written as numbers here on purpose: a changed constant must break a test."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.test_vault_watch import WID
from tests.decision_loop.test_vault_watch import service as vault_service
from viki_agent.automation.brief import (
    InboxFacts,
    TaskFacts,
    TaskItem,
    VaultFacts,
    read_vault_facts,
)
from viki_agent.automation.card_body import CardFacts
from viki_agent.automation.kanban import Card, KanbanRead
from viki_agent.code.worktrees import WorktreeView
from viki_agent.decision_loop import contracts, picture
from viki_agent.decision_loop.chat_watch import ChatWatch
from viki_agent.decision_loop.detectors import Observation
from viki_agent.decision_loop.picture import (
    COUNTS,
    ChatFacts,
    Picture,
    Readings,
    TerminalFacts,
    Tree,
    WorktreeLinks,
    build_picture,
    links_of,
)

SCOPE = "ws-vault"
WALL = datetime(2026, 12, 9, 12, 0, tzinfo=UTC)
MONO = 10_000.0
TODAY = date(2026, 12, 9)
NO_LINKS = WorktreeLinks(0, {})


def test_wall_uses_whole_seconds_for_monotonic_line_times() -> None:
    assert picture._wall(WALL, MONO, None) is None
    assert picture._wall(WALL, MONO, MONO - 1.001) == WALL - timedelta(seconds=2)


def test_a_fractional_tick_cannot_move_a_fixed_line_across_a_second() -> None:
    started = MONO - 11.0000002
    first = picture._wall(WALL, MONO, started)
    elapsed = 60.0000004
    assert picture._wall(WALL + timedelta(seconds=elapsed), MONO + elapsed, started) == first


def chat(session_id: str = "c1", **changes: Any) -> ChatFacts:
    """A quiet, idle chat: no card, no turn, nothing flagged."""
    base = ChatFacts(
        session_id=session_id,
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
        overdue=sum(item.due < TODAY for item in items),
        today=sum(item.due == TODAY for item in items),
        soon=sum(item.due > TODAY for item in items),
        items=items,
        files=1,
        files_key="k",
        partial=False,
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
    readings: Readings | None = None,
    plan: Mapping[str, object] | None = None,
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
        readings=readings,
        plan=plan,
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


def looping(since_ago: float, last_ago: float, **changes: Any) -> ChatFacts:
    """A running turn whose shell command reached its fourth failure `since_ago` seconds ago."""
    base = chat(
        state="working",
        turn_since=MONO - 4000,
        last_event=MONO - last_ago,
        looping_since=MONO - since_ago,
        looping_last=MONO - last_ago,
    )
    return replace(base, **changes)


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
        pytest.param(looping(1000, 30), "looping", id="looping"),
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
        pytest.param(
            looping(1000, 30, state="needs", card_since=MONO - 700),
            "waiting",
            id="waiting-over-looping",
        ),
        pytest.param(looping(1000, 30, context_percent=85), "looping", id="looping-over-full"),
    ],
)
def test_the_top_flag_follows_the_order(facts: ChatFacts, top: str) -> None:
    assert flags(pic((facts,))) == [("c1", top)]


def test_a_looping_chat_gets_a_line_since_its_fourth_failure() -> None:
    now = [MONO - 100]
    watch = ChatWatch(monotonic=lambda: now[0])

    def feed(t: float, event_type: str, **data: Any) -> None:
        now[0] = t
        envelope = {"v": 1, "type": event_type, "session_id": "c1", "seq": 1, "generation": ""}
        watch.observe("c1", False, {**envelope, "data": data})

    feed(MONO - 100, "turn.started", turn_id="t1")
    row = {"head": "uv", "rest": "run pytest tests -q", "tail": ""}
    for n, ago in enumerate((90, 80, 70, 60, 50)):
        feed(MONO - ago - 1, "tool.started", block_id=f"t{n}", tool="Bash", row=row, parent_id="")
        feed(
            MONO - ago,
            "tool.done",
            block_id=f"t{n}",
            is_error=True,
            summary="",
            preview="",
            tail="",
        )
    (facts,) = watch.snapshot()
    assert (facts.looping_since, facts.looping_last) == (MONO - 60, MONO - 50)
    (line,) = pic((facts,)).lines
    assert (line.kind, line.flag, line.state, line.percent) == ("chat", "looping", "working", None)
    assert line.since == WALL - timedelta(seconds=60)
    assert line.action == contracts.ActionSpec("open_chat", "Open chat", False, session_id="c1")


def test_a_looping_chat_clears_600s_after_its_last_failure() -> None:
    assert flags(pic((looping(1000, 599),))) == [("c1", "looping")]
    assert pic((looping(1000, 600),)).lines == ()


@pytest.mark.parametrize(
    "facts",
    [
        pytest.param(looping(1000, 30, turn_since=None), id="no-turn"),
        pytest.param(looping(1000, 30, state="needs", card_since=MONO - 10), id="young-card"),
        pytest.param(looping(1000, 30, closed=True), id="closed"),
        pytest.param(looping(1000, 30, looping_since=None), id="no-since"),
        pytest.param(looping(1000, 30, looping_last=None), id="no-last"),
    ],
)
def test_a_chat_that_cannot_be_looping_is_not(facts: ChatFacts) -> None:
    assert pic((facts,)).lines == ()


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


def test_own_chats_are_left_out_of_lines_and_count() -> None:
    chats = (
        waiting(700),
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
        pytest.param(looping(1000, 30), 1000, id="looping-since-the-fourth-failure"),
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
        "open_code", "Open project", False, workspace_id="code-a"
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


def test_the_picture_says_when_some_task_lists_were_not_read() -> None:
    vault = vault_with()
    unread = observation(vault=replace(vault, tasks=replace(vault.tasks, partial=True)))
    assert pic(obs=unread).tasks_partial is True
    assert pic(obs=unread, watch_tasks=False).tasks_partial is False
    assert pic(obs=observation(vault=vault)).tasks_partial is False
    assert pic().tasks_partial is False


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
    assert picture.KINDS == (
        "chat",
        "terminal",
        "limit",
        "card",
        "pull",
        "worktree",
        "check",
        "task",
    )
    assert picture.COUNTS == (
        "chats",
        "terminals",
        "worktrees",
        "pulls",
        "cards",
        "checks",
        "approvals",
        "tasks",
    )
    assert picture.CHAT_FLAGS == (
        "waiting",
        "failed",
        "stalled",
        "looping",
        "unopened",
        "context_full",
    )
    assert picture.CONTEXT_FULL_PERCENT > contracts.CONTEXT_NEARLY_FULL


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


def test_links_carry_each_worktree_row_and_each_sessions_worktree_id() -> None:
    views = (view("w1", "feat-a", owner="s-owner"), view("w2", "feat-b"), view("w3", "feat-c"))
    roots = (
        {"session_id": "s-root", "worktree_id": "w2"},
        {"session_id": "s-gone", "worktree_id": "w-missing"},
        {"session_id": "s-owner", "worktree_id": "w3"},
    )
    links = links_of(views, roots)
    assert links.trees == (
        Tree("w1", "code-a", "feat-a", "ready"),
        Tree("w2", "code-a", "feat-b", "ready"),
        Tree("w3", "code-a", "feat-c", "ready"),
    )
    assert dict(links.tree_of) == {"s-owner": "w1", "s-root": "w2"}
    assert (WorktreeLinks(0, {}).trees, dict(WorktreeLinks(0, {}).tree_of)) == ((), {})


def terminal(
    terminal_id: str = "t1", flag: str = "waiting", ago: float = 700, **changes: Any
) -> TerminalFacts:
    base = TerminalFacts(terminal_id, "code-a", "w1", "Shell", flag, MONO - ago)
    return replace(base, **changes)


def with_terminals(*found: TerminalFacts, total: int | None = None) -> Readings:
    return Readings(terminals=found, terminal_count=len(found) if total is None else total)


RESET = int(WALL.timestamp()) + 3600


def plan_of(**use: float) -> dict[str, object]:
    windows = [
        {"id": name, "utilization": value, "resets_at": RESET} for name, value in use.items()
    ]
    return {"windows": windows}


def test_terminal_and_limit_flags_at_their_limits() -> None:
    assert pic(readings=with_terminals(terminal(ago=599))).lines == ()
    assert flags(pic(readings=with_terminals(terminal(ago=600)))) == [("t1", "waiting")]
    assert pic(plan=plan_of(seven_day=0.79)).lines == ()
    assert pic(plan=plan_of(five_hour=0.8)).lines == ()
    assert flags(pic(plan=plan_of(seven_day=0.8))) == [("seven_day", "nearly_full")]


def test_a_failed_terminal_is_flagged_at_once_and_a_waiting_one_only_after_its_limit() -> None:
    result = pic(readings=with_terminals(terminal("t1", "failed", ago=1)))
    assert flags(result) == [("t1", "failed")]


def test_a_terminal_line_carries_its_label_worktree_action_and_time() -> None:
    links = WorktreeLinks(1, {}, (Tree("w1", "code-a", "feat-a", "ready"),))
    (line,) = pic(readings=with_terminals(terminal(ago=700)), links=links).lines
    assert line == picture.PictureLine(
        "terminal",
        "t1",
        "waiting",
        "Shell",
        WALL - timedelta(seconds=700),
        "terminals",
        contracts.ActionSpec("open_code", "Open project", False, workspace_id="code-a"),
        worktree="feat-a",
    )
    (loose,) = pic(readings=with_terminals(terminal(worktree_id=None))).lines
    assert loose.worktree is None
    (unknown,) = pic(readings=with_terminals(terminal(worktree_id="w9")), links=links).lines
    assert unknown.worktree is None


def test_terminal_lines_are_oldest_first_and_counted_apart_from_the_lines() -> None:
    found = (
        terminal("t-new", "failed", ago=10),
        terminal("t-old", "waiting", ago=900),
        terminal("t-quiet", "waiting", ago=5),
    )
    result = pic(readings=with_terminals(*found, total=7))
    assert [line.key for line in result.lines] == ["t-old", "t-new"]
    assert result.counts["terminals"] == 7


def test_terminals_follow_the_chat_switch() -> None:
    readings = with_terminals(terminal("t1", "failed"))
    result = pic(readings=readings, watch_chats=False)
    assert result.lines == ()
    assert result.counts["terminals"] == 0
    assert pic(readings=readings).counts["terminals"] == 1


def test_a_limit_line_has_no_action_and_names_the_window_percent_and_reset() -> None:
    (line,) = pic(plan=plan_of(seven_day=0.8)).lines
    assert line == picture.PictureLine(
        "limit",
        "seven_day",
        "nearly_full",
        "",
        None,
        "plan limits",
        None,
        percent=80,
        until=datetime.fromtimestamp(RESET, UTC),
    )


def test_weekly_limit_line_caps_its_percent() -> None:
    result = pic(plan=plan_of(seven_day=1.4))
    assert [(line.key, line.percent) for line in result.lines] == [("seven_day", 100)]


def test_a_limit_whose_reset_is_not_ahead_or_past_the_calendar() -> None:
    stale = {
        "windows": [{"id": "seven_day", "utilization": 0.9, "resets_at": int(WALL.timestamp())}]
    }
    assert pic(plan=stale).lines == ()
    ahead = {
        "windows": [{"id": "seven_day", "utilization": 0.9, "resets_at": int(WALL.timestamp()) + 1}]
    }
    assert flags(pic(plan=ahead)) == [("seven_day", "nearly_full")]
    far = {"windows": [{"id": "seven_day", "utilization": 0.9, "resets_at": 10**18}]}
    (line,) = pic(plan=far).lines
    assert line.until is None


@pytest.mark.parametrize(
    "plan",
    [
        pytest.param(None, id="no-reading"),
        pytest.param({}, id="no-windows"),
        pytest.param({"windows": "full"}, id="windows-not-a-list"),
        pytest.param({"windows": ["full"]}, id="parts-not-maps"),
        pytest.param({"utilization": 0.99, "resets_at": RESET}, id="only-top-level"),
    ],
)
def test_a_plan_reading_without_windows_makes_no_limit_line(
    plan: Mapping[str, object] | None,
) -> None:
    assert pic(plan=plan).lines == ()


def body(**changes: Any) -> CardFacts:
    return replace(CardFacts(False, "", None, None, None), **changes)


def card_lines(
    status: str, facts: CardFacts | None, ref: str = "kanban/a.md"
) -> tuple[picture.PictureLine, ...]:
    obs = observation(kanban=KanbanRead((card(ref, status, WALL, "Alpha"),), (), True))
    readings = Readings(cards={} if facts is None else {ref: facts})
    return pic(obs=obs, readings=readings).lines


@pytest.mark.parametrize(
    ("status", "facts", "flag"),
    [
        pytest.param("blocked", None, "needs_you", id="no-body"),
        pytest.param("blocked", body(), "needs_you", id="empty-body"),
        pytest.param("blocked", body(asks=True, question="Which one?"), "question", id="asks"),
        pytest.param(
            "review",
            body(asks=True, question="Which one?", verdict="PASS"),
            "verdict_pass",
            id="review-verdict-over-answered-question",
        ),
        pytest.param("review", body(asks=True, verdict="FAIL"), "verdict_fail", id="review-fail"),
        pytest.param(
            "review",
            body(asks=True, question="Which one?"),
            "needs_you",
            id="review-question-without-verdict",
        ),
        pytest.param("review", body(verdict="FAIL"), "verdict_fail", id="fail"),
        pytest.param("review", body(verdict="PASS"), "verdict_pass", id="pass"),
        pytest.param("review", body(), "needs_you", id="review-without-verdict"),
        pytest.param("blocked", body(verdict="FAIL"), "needs_you", id="verdict-needs-review"),
    ],
)
def test_card_flags_follow_the_body(status: str, facts: CardFacts | None, flag: str) -> None:
    (line,) = card_lines(status, facts)
    assert (line.key, line.flag, line.title) == ("kanban/a.md", flag, "Alpha")


def test_a_card_line_carries_the_question_and_its_done_items() -> None:
    (asking,) = card_lines("blocked", body(asks=True, question="Which one?", done=2, total=5))
    assert (asking.detail, asking.count, asking.total) == ("Which one?", 2, 5)
    (verdict,) = card_lines("review", body(question="Left over", verdict="PASS", done=5, total=5))
    assert (verdict.detail, verdict.count, verdict.total) == ("", 5, 5)
    (plain,) = card_lines("blocked", None)
    assert (plain.detail, plain.count, plain.total) == ("", None, None)
    (no_items,) = card_lines("blocked", body(asks=True, question="Which one?"))
    assert (no_items.count, no_items.total) == (None, None)


def test_a_body_of_a_card_that_does_not_wait_makes_no_line() -> None:
    assert card_lines("working", body(asks=True, question="Which one?")) == ()


def test_card_bodies_do_not_change_the_card_count_or_the_kanban_switch() -> None:
    obs = observation(kanban=_cards())
    asks = Readings(cards={"kanban/a.md": body(asks=True, question="Which one?")})
    result = pic(obs=obs, readings=asks)
    assert result.counts["cards"] == 6
    assert [(line.key, line.flag) for line in result.lines] == [
        ("kanban/b.md", "needs_you"),
        ("kanban/a.md", "question"),
    ]
    assert pic(obs=obs, readings=asks, watch_kanban=False).lines == ()


def test_the_vocabulary_names_every_kind_with_its_flags_and_sources() -> None:
    assert tuple(picture.FLAGS) == picture.KINDS
    assert dict(picture.FLAGS) == {
        "chat": ("waiting", "failed", "stalled", "looping", "unopened", "context_full"),
        "terminal": ("waiting", "failed"),
        "limit": ("nearly_full",),
        "card": ("question", "verdict_fail", "verdict_pass", "needs_you"),
        "pull": ("checks_failed", "changes_requested"),
        "worktree": ("conflict", "merged", "uncommitted", "behind"),
        "check": ("failed",),
        "task": ("overdue",),
    }
    assert picture.SOURCES == (
        "chat watch",
        "terminals",
        "plan limits",
        "kanban",
        "github",
        "git",
        "saved checks",
        "vault tasks",
    )


def test_the_new_limits_have_their_starting_values() -> None:
    assert (
        picture.TERMINAL_WAIT_LIMIT_S,
        picture.LIMIT_FULL_PERCENT,
        picture.UNCOMMITTED_LIMIT_S,
        picture.BEHIND_LIMIT,
    ) == (600, 80, 7200, 10)
    assert (picture.LOOP_REPEATS, picture.LOOP_FRESH_S) == (4, 600)
    # A looping chat's newest event is at most 600 s old, a stalled one's at least 1800 s.
    assert picture.LOOP_FRESH_S < picture.STALL_LIMIT_S


def test_the_task_row_counts_every_dated_task_and_lists_five(tmp_path: Path) -> None:
    due = TODAY - timedelta(days=2)
    tasks = "".join(f"- [ ] Task {name} \U0001f4c5 {due}\n" for name in "abcdefgh")
    (tmp_path / "10-projects" / "p").mkdir(parents=True)
    (tmp_path / "10-projects" / "p" / "tasks.md").write_text(tasks, encoding="utf-8")
    vault = read_vault_facts(vault_service(tmp_path), WID, TODAY)
    seen = pic(obs=replace(observation(), vault=vault))
    lines = [line for line in seen.lines if line.kind == "task"]
    assert (seen.counts["tasks"], len(lines)) == (8, 5)
