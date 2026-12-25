"""The picture: what VIKI sees of the owner's chats, terminals, plan limits, cards, pull requests,
worktrees, checks and tasks at one moment.

Pure and read-only. `build_picture` takes the chat watch's snapshot (`ChatFacts`), the pass's own
`Observation`, the pass's other readings (`Readings`) and the plan reading, and answers entity
counts plus one line per flagged entity. No I/O, no clock read (every time is a parameter), no
logging, and no chat text: a chat line carries ids, a state and a duration, and the window fills
its title.

Chat times are monotonic floats on the clock the chat watch and `PresenceTracker.seen_at` share;
`wall` and `mono` are the same instant on the wall and monotonic clocks, so the wall time of a
monotonic `t` is `wall - (mono - t)`. The readings' times (`Health.dirty_since`,
`TerminalFacts.since`) are on that monotonic clock too. These line times use whole seconds.
The engine supplies a steady `line_wall` for this conversion so drift of less than a second
keeps the same `since` even at a second boundary.

Counts are of entities, not of lines: `chats` counts every chat the watch holds except the ones
left out (read-only and VIKI's own), `terminals` the open terminals, `pulls` the open pull
requests read, `cards` every Kanban card, `checks` every saved-check folder, `tasks` every open
dated task, `approvals` the inbox items that need the owner, `worktrees` the worktree rows. A part
the pass could not read, or whose watch switch is off, counts 0.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any, Protocol

from viki_agent.decision_loop import rules
from viki_agent.decision_loop.contracts import ActionSpec
from viki_agent.decision_loop.plan_brake import _EPOCH, _holding_reset
from viki_agent.decision_loop.templates import ACTION_LABELS

if TYPE_CHECKING:
    from viki_agent.automation.card_body import CardFacts
    from viki_agent.code.worktrees import WorktreeView
    from viki_agent.decision_loop.detectors import Observation

# A card waiting this long has outlived a normal quick look: the owner's own wait is the cost.
WAIT_LIMIT_S = 600
# A finished turn nobody opened for this long is a result left lying around.
UNOPENED_LIMIT_S = 900
# A running turn with no event for this long, and no card to explain it, has likely hung.
STALL_LIMIT_S = 1800
# A shell command that failed this often in a turn, no edit between, is retried without a change;
# Claude often retries once or twice while it reads the output.
LOOP_REPEATS = 4
# `looping` holds while the newest counted failure is younger than this. It is below
# `STALL_LIMIT_S`, so a chat is not both looping and stalled.
LOOP_FRESH_S = 600
# Above the message-draft offer's 70 (`contracts.CONTEXT_NEARLY_FULL`): time to act, not to hint.
CONTEXT_FULL_PERCENT = 80
# A terminal that has asked for input this long has outlived a normal quick look.
TERMINAL_WAIT_LIMIT_S = 600
# From here a plan window is close enough to its limit that the owner should plan around it.
LIMIT_FULL_PERCENT = 80
# Changes left uncommitted this long are work at risk of being forgotten.
UNCOMMITTED_LIMIT_S = 7200
# A tree this many commits behind its base is a merge that gets harder every day.
BEHIND_LIMIT = 10
# Five lines are about what the owner reads at a glance; the rest stays in the counts.
MAX_LINES_PER_KIND = 5
# A page of lines stays short whatever the app holds.
MAX_LINES = 20

CHAT_FLAGS = ("waiting", "failed", "stalled", "looping", "unopened", "context_full")
CARD_FLAG = "needs_you"
CHECK_FLAG = "failed"
TASK_FLAG = "overdue"
# Kinds in line order: most actionable first, the short kinds early, the many tasks last.
FLAGS: Mapping[str, tuple[str, ...]] = {
    "chat": CHAT_FLAGS,
    "terminal": ("waiting", "failed"),
    "limit": ("nearly_full",),
    "card": ("question", "verdict_fail", "verdict_pass", CARD_FLAG),
    "pull": ("checks_failed", "changes_requested"),
    "worktree": ("conflict", "merged", "uncommitted", "behind"),
    "check": (CHECK_FLAG,),
    "task": (TASK_FLAG,),
}
KINDS = tuple(FLAGS)
COUNTS = (
    "chats",
    "terminals",
    "worktrees",
    "pulls",
    "cards",
    "checks",
    "approvals",
    "tasks",
)

_CHAT_SOURCE = "chat watch"
_TERMINAL_SOURCE = "terminals"
_LIMIT_SOURCE = "plan limits"
_CARD_SOURCE = "kanban"
_PULL_SOURCE = "github"
_WORKTREE_SOURCE = "git"
_CHECK_SOURCE = "saved checks"
_TASK_SOURCE = "vault tasks"
SOURCES = (
    _CHAT_SOURCE,
    _TERMINAL_SOURCE,
    _LIMIT_SOURCE,
    _CARD_SOURCE,
    _PULL_SOURCE,
    _WORKTREE_SOURCE,
    _CHECK_SOURCE,
    _TASK_SOURCE,
)
_LIMIT_WINDOWS = ("five_hour", "seven_day")


@dataclass(frozen=True)
class ChatFacts:
    """One chat as the watch holds it. `state` is a `LiveNowState` name (needs, working, failed,
    done, ready); the times are monotonic seconds, None when unknown: `card_since` the oldest open
    card's, `turn_since` the running turn's start, `turn_ended` the last turn's end,
    `last_event` the newest event of any kind, `looping_since` when one shell command reached its
    `LOOP_REPEATS`th failure in this spell and `looping_last` its newest counted failure (both None
    while no command does)."""

    session_id: str
    read_only: bool
    state: str
    card_kind: str | None
    card_since: float | None
    turn_since: float | None
    turn_result: str | None
    turn_ended: float | None
    last_event: float | None
    context_percent: int | None
    mode: str | None
    model: str | None
    closed: bool
    error: str | None
    looping_since: float | None = None
    looping_last: float | None = None


class ChatSource(Protocol):
    """What the pass reads of the chat watch. `waking` is set by the engine each pass."""

    waking: bool

    def snapshot(self) -> tuple[ChatFacts, ...]: ...


@dataclass(frozen=True)
class PictureLine:
    """One flagged entity. `key` is its id (session id, terminal id, window name, card ref,
    workspace id, worktree id, `ref:line`); `since` is when the fact began, None when unknown;
    `title` is "" for a chat and a limit; `action` is None only on a limit line. `state` is set
    only on a chat line; `percent` on a `context_full` chat line and a limit line; `worktree` on a
    chat, terminal or pull line. `detail` is a card question's first line, "" else; `count` and
    `total` are the flag's numbers (a card's ticked and all Done-when items, conflicts, changes,
    commits behind, failed and all checks), None when it has none; `number` is a pull request's;
    `until` is when a limit window resets, None when unknown."""

    kind: str
    key: str
    flag: str
    title: str
    since: datetime | None
    source: str
    action: ActionSpec | None
    state: str | None = None
    percent: int | None = None
    worktree: str | None = None
    detail: str = ""
    count: int | None = None
    total: int | None = None
    number: int | None = None
    until: datetime | None = None


@dataclass(frozen=True)
class Picture:
    scope: str
    at: datetime
    chats: bool
    counts: Mapping[str, int]
    lines: tuple[PictureLine, ...]


@dataclass(frozen=True)
class Tree:
    """One worktree row: its id, its folder's workspace id, its name and its state."""

    worktree_id: str
    workspace_id: str
    name: str
    state: str


@dataclass(frozen=True)
class WorktreeLinks:
    """`count` worktree rows and, for each session tied to one, that worktree's name
    (`by_session`) and id (`tree_of`); `trees` holds every row."""

    count: int
    by_session: Mapping[str, str]
    trees: tuple[Tree, ...] = ()
    tree_of: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Health:
    """One worktree's git health at the time it was read: files changed, files in conflict, commits
    behind its base (None when unknown) and the monotonic time the changes were first seen
    (None when it has none)."""

    workspace_id: str
    changes: int
    conflicts: int
    behind: int | None
    dirty_since: float | None


@dataclass(frozen=True)
class PullFacts:
    """The newest pull request of one worktree's branch: its state (`OPEN`, `CLOSED`, `MERGED`),
    whether its head is the branch's head, the review decision (None without one), the failed and
    all checks, and when it was last updated."""

    workspace_id: str
    number: int
    title: str
    state: str
    head_matches: bool
    review: str | None
    failed: int
    checks: int
    updated: datetime | None


@dataclass(frozen=True)
class TerminalFacts:
    """One open terminal that is waiting for the owner (`waiting`) or failed (`failed`), and the
    monotonic time it began to."""

    terminal_id: str
    workspace_id: str
    worktree_id: str | None
    label: str
    flag: str
    since: float


@dataclass(frozen=True)
class Readings:
    """What the pass read besides the chat watch and the observation. `health` and `pulls` are by
    worktree id, `cards` by card ref; `pulls_on` is the pull-request switch; `terminal_count`
    counts every open terminal, flagged or not."""

    health: Mapping[str, Health] = field(default_factory=dict)
    pulls: Mapping[str, PullFacts] = field(default_factory=dict)
    pulls_on: bool = False
    cards: Mapping[str, CardFacts] = field(default_factory=dict)
    terminals: tuple[TerminalFacts, ...] = ()
    terminal_count: int = 0


def links_of(views: Iterable[WorktreeView], roots: Iterable[Mapping[str, Any]]) -> WorktreeLinks:
    """Each view's `owner_session`, and each root row's `session_id` whose `worktree_id` names a
    view, mapped to that view's `name` (`by_session`) and `worktree_id` (`tree_of`). A view's
    owner wins over a root row for the same session."""
    by_id: dict[str, str] = {}
    by_session: dict[str, str] = {}
    tree_of: dict[str, str] = {}
    trees: list[Tree] = []
    for view in views:
        by_id[view.worktree_id] = view.name
        trees.append(Tree(view.worktree_id, view.workspace_id, view.name, view.state))
        if view.owner_session:
            by_session[view.owner_session] = view.name
            tree_of[view.owner_session] = view.worktree_id
    for row in roots:
        session_id, worktree_id = row.get("session_id"), row.get("worktree_id")
        if isinstance(session_id, str) and isinstance(worktree_id, str) and worktree_id in by_id:
            by_session.setdefault(session_id, by_id[worktree_id])
            tree_of.setdefault(session_id, worktree_id)
    return WorktreeLinks(len(trees), by_session, tuple(trees), tree_of)


def build_picture(
    *,
    scope: str,
    wall: datetime,
    mono: float,
    today: date,
    chats: Iterable[ChatFacts],
    opened_at: Callable[[str], float | None],
    focused_chat: str | None,
    own: frozenset[str],
    watch_chats: bool,
    watch_kanban: bool,
    watch_tasks: bool,
    watch_approvals: bool,
    obs: Observation,
    links: WorktreeLinks,
    readings: Readings | None = None,
    plan: Mapping[str, object] | None = None,
    line_wall: datetime | None = None,
) -> Picture:
    """The picture at `wall` (`mono` on the monotonic clock). `opened_at(id)` is when the owner
    last had that chat in focus; `focused_chat` the one in focus now; `own` the ids of VIKI's own
    chats; `readings` what the pass read beside them (none: nothing more is flagged); `plan` the
    newest plan reading. A `watch_*` switch off leaves that part out (chats, cards, tasks,
    approvals): it counts 0 and lists nothing, whatever `obs` holds; terminals follow
    `watch_chats`, pull requests `readings.pulls_on`. Never raises on a missing part."""
    read = readings or Readings()
    kept = [c for c in chats if not c.read_only and c.session_id not in own] if watch_chats else []
    line_wall = wall if line_wall is None else line_wall
    chat_lines = _chat_lines(kept, line_wall, mono, opened_at, focused_chat, links)
    terminal_lines = _terminal_lines(read, links, line_wall, mono) if watch_chats else []
    limit_lines = _limit_lines(plan, wall)
    card_lines, card_count = _card_lines(obs, scope, read.cards) if watch_kanban else ([], 0)
    pull_lines = _pull_lines(links, read)
    worktree_lines = _worktree_lines(links, read, line_wall, mono)
    check_lines, check_count = _check_lines(obs)
    task_lines, task_count = _task_lines(obs, scope, today) if watch_tasks else ([], 0)
    counts = {
        "chats": len(kept),
        "terminals": read.terminal_count if watch_chats else 0,
        "worktrees": links.count,
        "pulls": (
            sum(1 for pull in read.pulls.values() if pull.state == "OPEN") if read.pulls_on else 0
        ),
        "cards": card_count,
        "checks": check_count,
        "approvals": (
            sum(1 for item in obs.approvals if item.get("attention") is True)
            if watch_approvals
            else 0
        ),
        "tasks": task_count,
    }
    kinds = (
        chat_lines,
        terminal_lines,
        limit_lines,
        card_lines,
        pull_lines,
        worktree_lines,
        check_lines,
        task_lines,
    )
    lines = tuple(line for group in kinds for line in group[:MAX_LINES_PER_KIND])
    return Picture(scope, wall, watch_chats, counts, lines[:MAX_LINES])


def _action(action_type: str, **ids: str | None) -> ActionSpec:
    return ActionSpec(action_type, ACTION_LABELS[action_type], False, **ids)


def _wall(wall: datetime, mono: float, t: float | None) -> datetime | None:
    if t is None:
        return None
    # Use the same rounding as the engine's clock origin, even at a second boundary.
    origin = wall - timedelta(seconds=mono)
    return (origin + timedelta(seconds=t)).replace(microsecond=0)


def _chat_flag(
    chat: ChatFacts, mono: float, opened_at: Callable[[str], float | None], focused: str | None
) -> tuple[str, float | None] | None:
    """The chat's top flag, in `CHAT_FLAGS` order, and the monotonic time it began; None when
    nothing is flagged."""
    if chat.card_since is not None and mono - chat.card_since >= WAIT_LIMIT_S:
        return "waiting", chat.card_since
    ended = chat.turn_ended
    basis = ended if ended is not None else chat.last_event
    unseen = chat.state in ("failed", "done") and not _opened(chat, basis, opened_at, focused)
    if chat.state == "failed" and unseen:
        return "failed", basis
    last = chat.last_event
    if (
        chat.turn_since is not None
        and chat.card_since is None
        and not chat.closed
        and last is not None
        and mono - last >= STALL_LIMIT_S
    ):
        return "stalled", last
    since, newest = chat.looping_since, chat.looping_last
    if (
        since is not None
        and newest is not None
        and chat.turn_since is not None
        and chat.card_since is None
        and not chat.closed
        and mono - newest < LOOP_FRESH_S
    ):
        return "looping", since
    if chat.state == "done" and unseen and ended is not None and mono - ended >= UNOPENED_LIMIT_S:
        return "unopened", ended
    if _context_full(chat):
        return "context_full", last
    return None


def _opened(
    chat: ChatFacts,
    basis: float | None,
    opened_at: Callable[[str], float | None],
    focused: str | None,
) -> bool:
    """Whether the owner has the chat in focus now or had it since `basis`."""
    if focused == chat.session_id:
        return True
    seen = opened_at(chat.session_id)
    return seen is not None and basis is not None and seen >= basis


def _chat_lines(
    chats: list[ChatFacts],
    wall: datetime,
    mono: float,
    opened_at: Callable[[str], float | None],
    focused: str | None,
    links: WorktreeLinks,
) -> list[PictureLine]:
    found: list[tuple[float | None, PictureLine]] = []
    for chat in chats:
        flagged = _chat_flag(chat, mono, opened_at, focused)
        if flagged is None:
            continue
        flag, began = flagged
        percent = chat.context_percent if flag == "context_full" else None
        line = PictureLine(
            "chat",
            chat.session_id,
            flag,
            "",
            _wall(wall, mono, began),
            _CHAT_SOURCE,
            _action("open_chat", session_id=chat.session_id),
            state=chat.state,
            percent=percent,
            worktree=links.by_session.get(chat.session_id),
        )
        found.append((began, line))
    found.sort(key=lambda pair: (pair[0] is None, pair[0] or 0.0, pair[1].key))
    return [line for _, line in found]


def _context_full(chat: ChatFacts) -> bool:
    percent = chat.context_percent
    return percent is not None and percent >= CONTEXT_FULL_PERCENT and not chat.closed


def _oldest_first(lines: Iterable[PictureLine]) -> list[PictureLine]:
    """Oldest `since` first, an unknown one last, then by key."""
    return sorted(lines, key=lambda line: (line.since is None, line.since or _EPOCH, line.key))


def _terminal_lines(
    readings: Readings, links: WorktreeLinks, wall: datetime, mono: float
) -> list[PictureLine]:
    names = {tree.worktree_id: tree.name for tree in links.trees}
    return _oldest_first(
        PictureLine(
            "terminal",
            t.terminal_id,
            t.flag,
            t.label,
            _wall(wall, mono, t.since),
            _TERMINAL_SOURCE,
            _action("open_code", workspace_id=t.workspace_id),
            worktree=names.get(t.worktree_id) if t.worktree_id else None,
        )
        for t in readings.terminals
        if t.flag == "failed" or (t.flag == "waiting" and mono - t.since >= TERMINAL_WAIT_LIMIT_S)
    )


def _limit_lines(plan: Mapping[str, object] | None, wall: datetime) -> list[PictureLine]:
    """One line per plan window at or over `LIMIT_FULL_PERCENT` with its reset still ahead."""
    windows = plan.get("windows") if plan is not None else None
    if not isinstance(windows, Mapping):
        return []
    lines: list[PictureLine] = []
    for name in _LIMIT_WINDOWS:
        part = windows.get(name)
        reset = _holding_reset(part, LIMIT_FULL_PERCENT / 100, wall.timestamp())
        if reset is None or not isinstance(part, Mapping):
            continue
        try:
            until = _EPOCH + timedelta(seconds=reset)
        except OverflowError:
            until = None
        percent = min(100, round(part["utilization"] * 100))
        lines.append(
            PictureLine(
                "limit",
                name,
                "nearly_full",
                "",
                None,
                _LIMIT_SOURCE,
                None,
                percent=percent,
                until=until,
            )
        )
    return lines


def _card_flag(status: str | None, facts: CardFacts | None) -> str:
    """A card in review shows the verifier's verdict (its question was answered, even though the
    body keeps the question line); any other waiting card shows its question."""
    if status == "review":
        if facts is not None and facts.verdict in ("PASS", "FAIL", "PROVEN", "NOT PROVEN"):
            return "verdict_pass" if facts.verdict in ("PASS", "PROVEN") else "verdict_fail"
        return CARD_FLAG
    return "question" if facts is not None and facts.asks else CARD_FLAG


def _card_lines(
    obs: Observation, scope: str, facts: Mapping[str, CardFacts]
) -> tuple[list[PictureLine], int]:
    if obs.kanban is None:
        return [], 0
    cards = obs.kanban.cards
    waiting = [c for c in cards if rules.present("card_needs_you", {"status": c.status})]
    waiting.sort(key=lambda c: (c.changed, c.ref))
    lines: list[PictureLine] = []
    for card in waiting:
        body = facts.get(card.ref)
        flag = _card_flag(card.status, body)
        lines.append(
            PictureLine(
                "card",
                card.ref,
                flag,
                card.title,
                card.changed,
                _CARD_SOURCE,
                _action("open_note", workspace_id=scope, ref=card.ref),
                detail=body.question if body is not None and flag == "question" else "",
                count=None if body is None else body.done,
                total=None if body is None else body.total,
            )
        )
    return lines, len(cards)


def _worktree_lines(
    links: WorktreeLinks, readings: Readings, wall: datetime, mono: float
) -> list[PictureLine]:
    """One line per ready worktree with a flag, its top flag in `FLAGS["worktree"]` order."""
    lines: list[PictureLine] = []
    for tree in links.trees:
        if tree.state != "ready":
            continue
        health = readings.health.get(tree.worktree_id)
        pull = readings.pulls.get(tree.worktree_id) if readings.pulls_on else None
        flagged = _worktree_flag(health, pull, mono)
        if flagged is None:
            continue
        flag, count, began = flagged
        merged = flag == "merged"
        lines.append(
            PictureLine(
                "worktree",
                tree.worktree_id,
                flag,
                tree.name,
                pull.updated if merged and pull is not None else _wall(wall, mono, began),
                _PULL_SOURCE if merged else _WORKTREE_SOURCE,
                _action("open_code", workspace_id=tree.workspace_id),
                count=count,
                number=pull.number if merged and pull is not None else None,
            )
        )
    return _oldest_first(lines)


def _worktree_flag(
    health: Health | None, pull: PullFacts | None, mono: float
) -> tuple[str, int | None, float | None] | None:
    """The top flag, its count and the monotonic time it began (None when unknown or not timed)."""
    if health is not None and health.conflicts > 0:
        return "conflict", health.conflicts, None
    clean = health is None or health.changes == 0
    if pull is not None and pull.state == "MERGED" and pull.head_matches and clean:
        return "merged", None, None
    if health is not None and health.changes > 0:
        began = health.dirty_since
        if began is not None and mono - began >= UNCOMMITTED_LIMIT_S:
            return "uncommitted", health.changes, began
    if health is not None and health.behind is not None and health.behind >= BEHIND_LIMIT:
        return "behind", health.behind, None
    return None


def _pull_lines(links: WorktreeLinks, readings: Readings) -> list[PictureLine]:
    """One line per open pull request with failed checks or a requested change."""
    if not readings.pulls_on:
        return []
    names = {tree.worktree_id: tree.name for tree in links.trees}
    lines: list[PictureLine] = []
    for worktree_id, pull in readings.pulls.items():
        if pull.state != "OPEN":
            continue
        if pull.failed > 0:
            flag, count, total = "checks_failed", pull.failed, pull.checks
        elif pull.review == "CHANGES_REQUESTED":
            flag, count, total = "changes_requested", None, None
        else:
            continue
        lines.append(
            PictureLine(
                "pull",
                worktree_id,
                flag,
                pull.title,
                pull.updated,
                _PULL_SOURCE,
                _action("open_code", workspace_id=pull.workspace_id),
                worktree=names.get(worktree_id),
                count=count,
                total=total,
                number=pull.number,
            )
        )
    return _oldest_first(lines)


def _check_lines(obs: Observation) -> tuple[list[PictureLine], int]:
    if obs.checks is None or obs.checks.folders is None:
        return [], 0
    folders = obs.checks.folders
    failed = sorted(
        (f for f in folders if f.phase == "failed"), key=lambda f: (f.name, f.workspace_id)
    )
    lines = [
        PictureLine(
            "check",
            folder.workspace_id,
            CHECK_FLAG,
            folder.name,
            None,
            _CHECK_SOURCE,
            _action("open_code", workspace_id=folder.workspace_id),
        )
        for folder in failed
    ]
    return lines, len(folders)


def _task_lines(obs: Observation, scope: str, today: date) -> tuple[list[PictureLine], int]:
    if obs.vault is None:
        return [], 0
    items = obs.vault.tasks.items
    overdue = sorted((t for t in items if t.due < today), key=lambda t: (t.due, t.ref, t.line))
    lines = [
        PictureLine(
            "task",
            f"{task.ref}:{task.line}",
            TASK_FLAG,
            task.text,
            None,
            _TASK_SOURCE,
            _action("open_note", workspace_id=scope, ref=task.ref),
        )
        for task in overdue
    ]
    return lines, len(items)
