"""The picture: what VIKI sees of the owner's chats, cards, checks and tasks at one moment.

Pure and read-only. `build_picture` takes the chat watch's snapshot (`ChatFacts`), the pass's own
`Observation` and a few cheap reads, and answers entity counts plus one line per flagged entity.
No I/O, no clock read (every time is a parameter), no logging, and no chat text: a chat line
carries ids, a state and a duration, and the window fills its title.

Chat times are monotonic floats on the clock the chat watch and `PresenceTracker.seen_at` share;
`wall` and `mono` are the same instant on the wall and monotonic clocks, so the wall time of a
monotonic `t` is `wall - (mono - t)`.

Counts are of entities, not of lines: `chats` counts every chat the watch holds except the ones
left out (read-only and VIKI's own), `cards` every Kanban card, `checks` every saved-check folder,
`tasks` every open dated task, `approvals` the inbox items that need the owner, `worktrees` the
worktree rows. A part the pass could not read, or whose watch switch is off, counts 0.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any, Protocol

from viki_agent.decision_loop import rules
from viki_agent.decision_loop.contracts import ActionSpec
from viki_agent.decision_loop.templates import ACTION_LABELS

if TYPE_CHECKING:
    from viki_agent.code.worktrees import WorktreeView
    from viki_agent.decision_loop.detectors import Observation

# A card waiting this long has outlived a normal quick look: the owner's own wait is the cost.
WAIT_LIMIT_S = 600
# A finished turn nobody opened for this long is a result left lying around.
UNOPENED_LIMIT_S = 900
# A running turn with no event for this long, and no card to explain it, has likely hung.
STALL_LIMIT_S = 1800
# Above the message-draft offer's 70 (`contracts.CONTEXT_NEARLY_FULL`): time to act, not to hint.
CONTEXT_FULL_PERCENT = 80
# Five lines are about what the owner reads at a glance; the rest stays in the counts.
MAX_LINES_PER_KIND = 5
# A page of lines stays short whatever the app holds.
MAX_LINES = 20

KINDS = ("chat", "card", "check", "task")
COUNTS = ("chats", "worktrees", "cards", "checks", "approvals", "tasks")
CHAT_FLAGS = ("waiting", "failed", "stalled", "unopened", "context_full")
CARD_FLAG = "needs_you"
CHECK_FLAG = "failed"
TASK_FLAG = "overdue"

_CHAT_SOURCE = "chat watch"
_CARD_SOURCE = "kanban"
_CHECK_SOURCE = "saved checks"
_TASK_SOURCE = "vault tasks"


@dataclass(frozen=True)
class ChatFacts:
    """One chat as the watch holds it. `state` is a `LiveNowState` name (needs, working, failed,
    done, ready); the times are monotonic seconds, None when unknown: `card_since` the oldest open
    card's, `turn_since` the running turn's start, `turn_ended` the last turn's end and
    `last_event` the newest event of any kind."""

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


class ChatSource(Protocol):
    """What the pass reads of the chat watch. `waking` is set by the engine each pass."""

    waking: bool

    def snapshot(self) -> tuple[ChatFacts, ...]: ...


@dataclass(frozen=True)
class PictureLine:
    """One flagged entity. `key` is its id (session id, card ref, workspace id, `ref:line`);
    `since` is when the fact began, None when unknown; `title` is "" for a chat; `state`,
    `percent` and `worktree` are set only on a chat line, `percent` only for `context_full`."""

    kind: str
    key: str
    flag: str
    title: str
    since: datetime | None
    source: str
    action: ActionSpec
    state: str | None = None
    percent: int | None = None
    worktree: str | None = None


@dataclass(frozen=True)
class Picture:
    scope: str
    at: datetime
    chats: bool
    counts: Mapping[str, int]
    lines: tuple[PictureLine, ...]


@dataclass(frozen=True)
class WorktreeLinks:
    """`count` worktree rows and, for each session tied to one, that worktree's name."""

    count: int
    by_session: Mapping[str, str]


def links_of(views: Iterable[WorktreeView], roots: Iterable[Mapping[str, Any]]) -> WorktreeLinks:
    """Each view's `owner_session`, and each root row's `session_id` whose `worktree_id` names a
    view, mapped to that view's `name`. A view's owner wins over a root row for the same session."""
    by_id: dict[str, str] = {}
    by_session: dict[str, str] = {}
    count = 0
    for view in views:
        count += 1
        by_id[view.worktree_id] = view.name
        if view.owner_session:
            by_session[view.owner_session] = view.name
    for row in roots:
        session_id, worktree_id = row.get("session_id"), row.get("worktree_id")
        if isinstance(session_id, str) and isinstance(worktree_id, str) and worktree_id in by_id:
            by_session.setdefault(session_id, by_id[worktree_id])
    return WorktreeLinks(count, by_session)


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
) -> Picture:
    """The picture at `wall` (`mono` on the monotonic clock). `opened_at(id)` is when the owner
    last had that chat in focus; `focused_chat` the one in focus now; `own` the ids of VIKI's own
    chats. A `watch_*` switch off leaves that part out (chats, cards, tasks, approvals): it counts
    0 and lists nothing, whatever `obs` holds. Never raises on a missing part."""
    kept = [c for c in chats if not c.read_only and c.session_id not in own] if watch_chats else []
    chat_lines = _chat_lines(kept, wall, mono, opened_at, focused_chat, links)
    card_lines, card_count = _card_lines(obs, scope) if watch_kanban else ([], 0)
    check_lines, check_count = _check_lines(obs)
    task_lines, task_count = _task_lines(obs, scope, today) if watch_tasks else ([], 0)
    counts = {
        "chats": len(kept),
        "worktrees": links.count,
        "cards": card_count,
        "checks": check_count,
        "approvals": (
            sum(1 for item in obs.approvals if item.get("attention") is True)
            if watch_approvals
            else 0
        ),
        "tasks": task_count,
    }
    kinds = (chat_lines, card_lines, check_lines, task_lines)
    lines = tuple(line for group in kinds for line in group[:MAX_LINES_PER_KIND])
    return Picture(scope, wall, watch_chats, counts, lines[:MAX_LINES])


def _action(action_type: str, **ids: str | None) -> ActionSpec:
    return ActionSpec(action_type, ACTION_LABELS[action_type], False, **ids)


def _wall(wall: datetime, mono: float, t: float | None) -> datetime | None:
    return None if t is None else wall - timedelta(seconds=mono - t)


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


def _card_lines(obs: Observation, scope: str) -> tuple[list[PictureLine], int]:
    if obs.kanban is None:
        return [], 0
    cards = obs.kanban.cards
    waiting = [c for c in cards if rules.present("card_needs_you", {"status": c.status})]
    waiting.sort(key=lambda c: (c.changed, c.ref))
    lines = [
        PictureLine(
            "card",
            card.ref,
            CARD_FLAG,
            card.title,
            card.changed,
            _CARD_SOURCE,
            _action("open_note", workspace_id=scope, ref=card.ref),
        )
        for card in waiting
    ]
    return lines, len(cards)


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
