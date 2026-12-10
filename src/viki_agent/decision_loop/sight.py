"""What the picture reads besides the chat watch and the observation, kept between passes: the git
health of ready worktrees, their folders' pull requests, the waiting cards' bodies and the open
terminals.

`Sight.step` runs on the event loop once per pass and answers the pass's `picture.Readings`. A
health read (`health(workspace_id, worktree_id)`) and a folder's pull-request read
(`pulls(workspace_id)`) each run as a job on a worker thread (`start`): a step starts at most one
of each, only while no job of that source is in flight, and uses a job's result on a later pass.
A pass never waits on git or `gh`, and nothing reads without a pass.

A health read is due for a ready worktree when a chat tied to it (`WorktreeLinks.tree_of`) ended
a turn after the tree's last read began, or when the tree has no reading younger than
`HEALTH_TTL_S` and a chat tied to it is not closed; never-read trees first, then the oldest read.
A folder's pull requests are due while the pull switch is on and the folder was never read or
was read `PULL_TTL_S` ago, the least recently read first. A failed read keeps its code and its
time, so it is tried again only for a new reason or after the TTL; a busy `gh` (`overloaded`)
keeps no code and the folder's earlier pull requests, and counts from its start like any read;
a pull result that lands after the switch went off is dropped, and so are the pull readings.
A failed health read keeps the tree's `dirty_since`.

Card bodies are read inside the pass itself (`cards_due`, then `read_cards` in the pass's worker
thread, then `step` keeps them), never from a job. Everything here but `read_cards` runs on the
loop. Card questions and pull-request titles are untrusted text: nothing here logs.
"""

from __future__ import annotations

import asyncio
import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any, Protocol

from viki_agent.code.code_files import CodeError
from viki_agent.code.pulls import FAILED_CONCLUSIONS
from viki_agent.decision_loop.picture import Health, PullFacts, Readings, TerminalFacts

if TYPE_CHECKING:
    from viki_agent.automation.card_body import CardFacts
    from viki_agent.automation.kanban import Card
    from viki_agent.code.pulls import ProjectRow
    from viki_agent.code.terminal_live import TerminalRow
    from viki_agent.decision_loop.card_reads import CardReads
    from viki_agent.decision_loop.picture import ChatFacts, Tree, WorktreeLinks

# A tree's git health is read again after this long while a chat tied to it is open.
HEALTH_TTL_S = 1800.0
# A folder's pull requests are listed again after this long while the switch is on.
PULL_TTL_S = 600.0

# The code kept for a health answer with no usable row for the tree.
_INVALID_ROW = "invalid_row"


class Start(Protocol):
    """Starts `work` on a worker thread; its future settles on the loop."""

    def __call__[T](self, work: Callable[[], T], /) -> asyncio.Future[T]: ...


def in_thread[T](work: Callable[[], T]) -> asyncio.Future[T]:
    return asyncio.ensure_future(asyncio.to_thread(work))


@dataclass
class _Job[T]:
    future: asyncio.Future[T]
    key: str  # the tree's id for a health read, the folder's for a pull read
    workspace_id: str
    at: float  # when it started, on the pass's monotonic clock
    dropped: bool = False


@dataclass(frozen=True)
class _HealthRead:
    workspace_id: str
    at: float
    health: Health | None
    error: str | None
    dirty_since: float | None = None  # kept through a failed read, cleared by a clean one


@dataclass(frozen=True)
class _PullRead:
    at: float
    facts: Mapping[str, PullFacts]
    error: str | None


class Sight:
    def __init__(
        self,
        *,
        health: Callable[[str, str], Mapping[str, Any]] | None = None,
        pulls: Callable[[str], Sequence[ProjectRow]] | None = None,
        cards: CardReads | None = None,
        terminals: Callable[[], Sequence[TerminalRow]] | None = None,
        start: Start = in_thread,
    ) -> None:
        """`health` is `CodeHealth.read`, `pulls` a folder's `PullReader.project` that does not
        wait for a `gh` slot, `terminals` the open terminals' rows; a reader that is None reads
        nothing."""
        self._read_health = health
        self._read_pulls = pulls
        self._cards = cards
        self._terminals = terminals
        self._start = start
        self._closed = False
        self._health: dict[str, _HealthRead] = {}
        self._pulls: dict[str, _PullRead] = {}
        self._first_seen: dict[tuple[str, str], float] = {}
        self._health_job: _Job[Mapping[str, Any]] | None = None
        self._pull_job: _Job[Sequence[ProjectRow]] | None = None

    def cards_due(self, scope: str, cards: Sequence[Card]) -> tuple[tuple[str, datetime], ...]:
        return () if self._cards is None else self._cards.due(scope, cards)

    def read_cards(
        self, scope: str, due: Sequence[tuple[str, datetime]]
    ) -> dict[str, tuple[datetime, CardFacts | None]]:
        """In the pass's worker thread."""
        return {} if self._cards is None else self._cards.read(scope, due)

    def step(
        self,
        *,
        mono: float,
        chats: Iterable[ChatFacts],
        links: WorktreeLinks,
        pulls_on: bool,
        terminals_on: bool,
        cards: Mapping[str, tuple[datetime, CardFacts | None]],
    ) -> Readings:
        """Keeps this pass's card reads and the finished jobs' results, starts the due reads and
        answers the readings: fresh health, pull requests while the switch is on, card facts and
        the terminals. `chats` are the picture's kept chats."""
        if self._cards is not None:
            self._cards.keep(cards)
        self._harvest_health()
        self._harvest_pulls(pulls_on)
        if not pulls_on:
            self._pulls.clear()
        ready = {tree.worktree_id: tree for tree in links.trees if tree.state == "ready"}
        folders = {tree.workspace_id for tree in ready.values()}
        self._health = {key: read for key, read in self._health.items() if key in ready}
        self._pulls = {key: read for key, read in self._pulls.items() if key in folders}
        if not self._closed:
            self._start_health(mono, chats, links, ready)
            if pulls_on:
                self._start_pulls(mono, folders)
        terminals, count = self._sample_terminals(mono) if terminals_on else ((), 0)
        if not terminals_on:
            self._first_seen.clear()
        return Readings(
            health={
                key: read.health
                for key, read in self._health.items()
                if read.health is not None and mono - read.at < HEALTH_TTL_S
            },
            pulls={
                key: facts
                for read in self._pulls.values()
                for key, facts in read.facts.items()
                if key in ready
            },
            pulls_on=pulls_on,
            cards={} if self._cards is None else self._cards.facts(),
            terminals=terminals,
            terminal_count=count,
        )

    def close(self) -> None:
        """No job starts after this; the jobs in flight are cancelled (a running read still ends
        at its own timeouts, its result unused)."""
        self._closed = True
        for job in (self._health_job, self._pull_job):
            if job is not None:
                job.future.cancel()

    async def settle(self) -> None:
        """Waits for the jobs in flight."""
        jobs = [job.future for job in (self._health_job, self._pull_job) if job is not None]
        if jobs:
            await asyncio.wait(jobs)

    def _launch[T](self, work: Callable[[], T], key: str, workspace_id: str, at: float) -> _Job[T]:
        future = self._start(work)
        future.add_done_callback(_retrieve)
        return _Job(future, key, workspace_id, at)

    def _harvest_health(self) -> None:
        job = self._health_job
        if job is None or not job.future.done():
            return
        self._health_job = None
        if job.future.cancelled():
            return
        kept = self._health.get(job.key)
        before = None if kept is None else kept.dirty_since
        error = job.future.exception()
        if error is not None:
            self._health[job.key] = _HealthRead(
                job.workspace_id, job.at, None, _code(error), before
            )
            return
        found = _row(job.future.result(), job.key)
        if isinstance(found, str):
            self._health[job.key] = _HealthRead(job.workspace_id, job.at, None, found, before)
            return
        changes, conflicts, behind = found
        dirty = (job.at if before is None else before) if changes > 0 else None
        health = Health(job.workspace_id, changes, conflicts, behind, dirty)
        self._health[job.key] = _HealthRead(job.workspace_id, job.at, health, None, dirty)

    def _harvest_pulls(self, on: bool) -> None:
        job = self._pull_job
        if job is None:
            return
        if not on:
            job.dropped = True
        if not job.future.done():
            return
        self._pull_job = None
        if job.dropped or job.future.cancelled():
            return
        error = job.future.exception()
        if isinstance(error, CodeError) and error.code == "overloaded":
            # Busy `gh`: no error and the earlier facts stay, but the read counts as started.
            kept = self._pulls.get(job.key)
            self._pulls[job.key] = _PullRead(job.at, {} if kept is None else kept.facts, None)
            return
        if error is not None:
            self._pulls[job.key] = _PullRead(job.at, {}, _code(error))
            return
        facts = _pull_facts(job.workspace_id, job.future.result())
        self._pulls[job.key] = _PullRead(job.at, facts, None)

    def _start_health(
        self, mono: float, chats: Iterable[ChatFacts], links: WorktreeLinks, ready: dict[str, Tree]
    ) -> None:
        read = self._read_health
        if read is None or self._health_job is not None:
            return
        tied: dict[str, list[ChatFacts]] = {}
        for chat in chats:
            tree_id = links.tree_of.get(chat.session_id)
            if tree_id is not None and tree_id in ready:
                tied.setdefault(tree_id, []).append(chat)
        due: list[tuple[float, str]] = []
        for tree_id, linked in tied.items():
            kept = self._health.get(tree_id)
            last = -math.inf if kept is None else kept.at
            turned = any(c.turn_ended is not None and c.turn_ended > last for c in linked)
            stale = mono - last >= HEALTH_TTL_S and any(not c.closed for c in linked)
            if turned or stale:
                due.append((last, tree_id))
        if not due:
            return
        tree = ready[min(due)[1]]
        workspace_id, worktree_id = tree.workspace_id, tree.worktree_id
        self._health_job = self._launch(
            lambda: read(workspace_id, worktree_id), worktree_id, workspace_id, mono
        )

    def _start_pulls(self, mono: float, folders: set[str]) -> None:
        read = self._read_pulls
        if read is None or self._pull_job is not None:
            return
        due: list[tuple[float, str]] = []
        for workspace_id in folders:
            kept = self._pulls.get(workspace_id)
            last = -math.inf if kept is None else kept.at
            if mono - last >= PULL_TTL_S:
                due.append((last, workspace_id))
        if not due:
            return
        workspace_id = min(due)[1]
        self._pull_job = self._launch(lambda: read(workspace_id), workspace_id, workspace_id, mono)

    def _sample_terminals(self, mono: float) -> tuple[tuple[TerminalFacts, ...], int]:
        """The flagged terminals, each with when its flag was first seen, and how many are
        open: failed once it ended failing, waiting while it asks for input and runs."""
        rows = () if self._terminals is None else self._terminals()
        found: list[TerminalFacts] = []
        seen: dict[tuple[str, str], float] = {}
        for row in rows:
            if row.ended and row.failed:
                flag = "failed"
            elif row.activity == "waiting" and not row.ended:
                flag = "waiting"
            else:
                continue
            key = (row.terminal_id, flag)
            since = seen[key] = self._first_seen.get(key, mono)
            found.append(
                TerminalFacts(
                    row.terminal_id, row.workspace_id, row.worktree_id, row.label, flag, since
                )
            )
        self._first_seen = seen
        return tuple(found), len(rows)


def _retrieve(future: asyncio.Future[Any]) -> None:
    """Marks a job's exception as seen, so a job that is never harvested warns nothing."""
    if not future.cancelled():
        future.exception()


def _code(error: BaseException) -> str:
    """A failure's code, else its type: never its text."""
    return error.code if isinstance(error, CodeError) else type(error).__name__


def _row(answer: object, worktree_id: str) -> tuple[int, int, int | None] | str:
    """The tree's `(changes, conflicts, behind)` from a `CodeHealth.read` answer, else the code
    of why there is none: the row's own `error`, or `_INVALID_ROW`."""
    rows = answer.get("worktrees") if isinstance(answer, Mapping) else None
    if not isinstance(rows, list):
        return _INVALID_ROW
    row = next(
        (r for r in rows if isinstance(r, Mapping) and r.get("worktree_id") == worktree_id),
        None,
    )
    if row is None:
        return _INVALID_ROW
    error = row.get("error")
    if error is not None:
        return error if isinstance(error, str) else _INVALID_ROW
    changes, conflicts, behind = row.get("changes"), row.get("conflicts"), row.get("base_behind")
    if type(changes) is not int or type(conflicts) is not int:
        return _INVALID_ROW
    if behind is not None and type(behind) is not int:
        return _INVALID_ROW
    return changes, conflicts, behind


def _pull_facts(workspace_id: str, rows: Sequence[ProjectRow]) -> dict[str, PullFacts]:
    """Each row's pull request by worktree id; a row with none is left out."""
    facts: dict[str, PullFacts] = {}
    for row in rows:
        status = row.status
        if status is None or status.pull is None:
            continue
        pull = status.pull
        facts[row.worktree_id] = PullFacts(
            workspace_id,
            pull.number,
            pull.title,
            pull.state,
            status.head_matches,
            pull.review_decision,
            sum(check.conclusion in FAILED_CONCLUSIONS for check in pull.checks),
            len(pull.checks),
            _when(pull.updated_at),
        )
    return facts


def _when(value: str | None) -> datetime | None:
    """`gh`'s `updatedAt` (checked for its shape, not its values) as a datetime."""
    if value is None:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None
