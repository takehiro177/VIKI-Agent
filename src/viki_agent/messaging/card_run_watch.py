"""Card-run watch: ends, reopens and settles the live card runs bound to sessions.

`CardRunWatch.observe` takes every session envelope (the server's session observer) and folds
each session into a few facts: whether a turn runs, whether one has ended, the last
`background.changed` count (0 after `session.closed`; a `session.started` leaves it) and the
steers still waiting. A check also pairs tool starts with successful results in the same
turn. Its verdict and end share one transaction so a writer cannot claim the card before
the check is recorded. A tracked run (`track`, after its binder's store write, or a routine binding
`pend` holds until its session's first `turn.started`) ends once its session is quiet after a
turn (no turn running, a background count of 0, no waiting steer) or closes, and reopens on a new
`turn.started` unless another run holds its card or a verdict is final. A thread run's end
is written `settle_s` later, unless a new `turn.started` comes first, so a relay's handoff to the
next member does not show its card stopped; task, routine, check and fix ends are written at
once. A claimed run whose session starts no turn within `claim_start_s` ends.

One writer: before the end of a task, check or fix run is written, a session that has not
closed and reaches a Kanban card's Bot copy (`SessionStore.card_copy_for_session`) is handed to
`before_end(session_id, idle_only=True)` (the server closes its process there, unless a turn is
running when the close takes the session's lock), awaited outside the lock for at most
`before_end_s`. The hook is skipped when, after the copy lookup, the run is live again or the
session runs a turn, is no longer quiet or has closed. A hook that raises or times out is logged
by its type and the end is written all the same; a turn started meanwhile keeps the run live, as
for any end undone before its write. A timeout stops only the wait: the hook runs on to its end
in the background, kept until it is done (a failure then is logged by its type), and `close`
gives it up to `before_end_s` more before cancelling it. Other runs and sessions never reach the
hook. Once the end of a task, check or fix run is written, its run id is handed to
`after_end(run_id)` (the server retries a card release that was refused while the card was
busy), awaited outside the lock; a hook that raises is logged by its type. When `before_end` timed
out, the id is handed over once more after that call is done.

The first `turn.started` of a session fold that has held no run, with no routine binding
waiting, looks up that session's run in the store (a session's fold is dropped at its close, and
after an app restart, whose `reconcile` ended every row, there is none): an ended run reopens
unless another live run holds its card, and a found run is watched from then on and its
workspace notified. One lookup runs per fold. A run attached to a session that has closed (a bind
that landed after the close) ends at once, whatever its kind: the watch remembers the last
`MAX_FOLDS` closed session ids for that, and a session's `turn.started` takes its id off that
list.

Each write runs in a worker thread, in its own task, in order under one `asyncio.Lock`. It
stores the run's in-memory state as it is when the write runs (an end undone before then writes
nothing) and then calls `notify(workspace_id)`. A failed write is logged, not raised: the row
stays as the store holds it, and the next app start's `reconcile` ends it if it is live. A failed
notify is logged too. A run the store refuses (`set_live` False: another live run holds the card,
as after a same-thread take-over, or the row is gone) is no longer watched.

Bounds: at most `MAX_FOLDS` sessions are folded, tracked ones included. A new session past that
takes the place of the oldest one holding no live run, timer, queued write or routine bind; when
every one holds something, the new session is not folded (its envelopes are ignored, and `track`
logs and drops its run, which stays live until the next start). At most `MAX_PENDING` routine
bindings wait: a new one past that drops the oldest, whose run then stays unbound. At most
`MAX_FOLDS` closed session ids are remembered, oldest out. Every method runs on the event loop's
thread; `observe`, `track` and `pend` do not await.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from viki_agent.conversations.command_runtime import storage_call
from viki_agent.conversations.stream_state import MAX_STEERS
from viki_agent.messaging import card_proof, card_runs
from viki_agent.storage import SessionStore
from viki_agent.vaults.vault import VaultService

log = logging.getLogger(__name__)

STALL_S = 20 * 60
THREAD_SETTLE_S = 10.0
CLAIM_START_S = 120.0
BEFORE_END_S = 15.0  # bounds one card session's close, as `session.CLOSE_TIMEOUT_S` bounds each
_CARD_KINDS = frozenset({"task", "check", "fix"})  # the runs that reach a card's Bot copy
MAX_FOLDS = 512
MAX_PENDING = 64
_FOLDED = frozenset(
    {
        "turn.started",
        "tool.started",
        "tool.done",
        "permission.requested",
        "question.asked",
        "request.answered",
        "request.cancelled",
        "turn.done",
        "background.changed",
        "steer.pending",
        "steer.ended",
        "session.closed",
    }
)


@dataclass
class _Run:
    run_id: str
    workspace_id: str
    kind: str
    live: bool = True  # the state the run's next write stores
    stored: bool = True  # the state its binder or this watch's last applied write left
    queued: bool = False  # a write is queued that has not read `live` yet
    timer: asyncio.TimerHandle | None = None  # its settle (thread) or claim-start timer


@dataclass
class _Session:
    running: bool = False
    turned: bool = False  # a turn.done was folded
    tool_ok: bool = False
    owner_stopped: bool = False
    verified_turn: bool = False  # a successful tool in a turn that also succeeded
    last_event: float = 0.0
    tools: set[str] = field(default_factory=set)
    requests: set[str] = field(default_factory=set)
    shells: bool = False
    background: int = 0
    steers: set[str] = field(default_factory=set)
    closed: bool = False  # kept after session.closed only while its run still waits on something
    binding: bool = False  # its routine binding is being written
    looking_up: bool = False  # a reopened chat is still being matched to its stored run
    looked_up: bool = False  # a run was attached, or its lookup or routine binding was queued
    run: _Run | None = None


@dataclass(frozen=True)
class _Pending:
    workspace_id: str
    profile_id: str
    ref: str


class BeforeEnd(Protocol):
    """The one-writer close (`SessionManager.close`), asked to close only a session with no
    turn running (`idle_only`)."""

    def __call__(self, session_id: str, *, idle_only: bool) -> Awaitable[None]: ...


def _quiet(entry: _Session) -> bool:
    """Closed, or quiet after a turn: none running, no background agent, no waiting steer."""
    return entry.closed or (
        entry.turned and not entry.running and not entry.background and not entry.steers
    )


def _idle(entry: _Session) -> bool:
    """Holds nothing a later envelope, timer or write still needs."""
    run = entry.run
    if entry.looking_up and (entry.owner_stopped or entry.turned):
        return False
    return not entry.binding and (
        run is None or not (run.live or run.queued or run.timer is not None)
    )


class CardRunWatch:
    def __init__(
        self,
        store: SessionStore,
        *,
        notify: Callable[[str], None],
        now: Callable[[], str],
        settle_s: float = THREAD_SETTLE_S,
        claim_start_s: float = CLAIM_START_S,
        before_end: BeforeEnd | None = None,
        before_end_s: float = BEFORE_END_S,
        after_end: Callable[[str], Awaitable[None]] | None = None,
        reader: VaultService | None = None,
        monotonic: Callable[[], float] = time.monotonic,
        check_head: Callable[[str, str], str | None] | None = None,
    ) -> None:
        self._store = store
        self._reader = reader
        self._monotonic = monotonic
        self._check_head = check_head
        self._before_end = before_end
        self._before_end_s = before_end_s
        self._after_end = after_end
        self._notify = notify
        self._now = now
        self._settle_s = settle_s
        self._claim_start_s = claim_start_s
        self._sessions: dict[str, _Session] = {}
        self._pending: dict[str, _Pending] = {}
        self._gone: dict[str, bool] = {}  # closed session ids and owner stops, oldest first
        self._lock = asyncio.Lock()
        self._tasks: set[asyncio.Task[None]] = set()
        self._closings: set[asyncio.Future[None]] = set()  # `before_end` calls still running
        self._closed = False
        self._unrecorded_stops: set[str] = set()

    def resolving_stop(self) -> bool:
        """Briefly hold new automatic work while a stopped chat has no live row yet."""
        return bool(self._unrecorded_stops)

    def _stop(self, session_id: str, entry: _Session) -> None:
        entry.owner_stopped = True
        # An existing live row already excludes new claims. A reopened chat can
        # be stopped before its lookup or queued reopen reaches the store.
        if entry.looking_up or (entry.run and not entry.run.stored):
            self._unrecorded_stops.add(session_id)

    def retained(self, session_id: str) -> bool:
        """The last window may close while this run still needs the session."""
        entry = self._sessions.get(session_id)
        run = entry.run if entry else None
        return bool(run and run.live and run.kind in _CARD_KINDS)

    def draining(self) -> bool:
        """Cover the time from a claim through the actor closing and the proof write."""
        return bool(self._tasks) or any(self.retained(sid) for sid in self._sessions)

    def abandon(self, session: str, run_id: str) -> None:
        """A failed preparation can leave an unused claim-start timer behind."""
        entry = self._sessions.get(session)
        if entry and entry.run and entry.run.run_id == run_id and not entry.turned:
            self._stop_timer(entry.run)
            entry.run = None
            self._forget(session, entry)

    def stalled(self) -> list[str]:
        """A silent, unfinished turn without work or a request awaiting the owner."""
        now = self._monotonic()
        return [
            sid
            for sid, entry in self._sessions.items()
            if entry.running
            and self.retained(sid)
            and not (entry.background or entry.shells or entry.tools or entry.requests)
            and now - entry.last_event >= STALL_S
        ]

    def track(
        self,
        session_id: str,
        *,
        run_id: str,
        workspace_id: str,
        kind: str,
        claimed: bool = False,
    ) -> None:
        """Watch the live run `run_id` its binder has just written for `session_id`, and notify
        `workspace_id`. Tracking a run this watch holds as live there again changes nothing; one
        it holds as ended (a replayed bind reopened its row) is watched as live again, like a
        fresh track, and the session's turn, background and steer state stay as folded. A
        claimed run (a check or fix, claimed before its thread starts, or a fresh task bind, which
        the window writes before its first message) ends unless its session starts a turn within
        `claim_start_s`; a session already quiet after a turn ends its run
        as that turn's end would, and one already closed ends it at once. Logs instead of
        raising."""
        try:
            if self._closed:
                return
            entry = self._entry(session_id)
            held = None if entry is None else entry.run
            if held is not None and held.run_id == run_id and held.live:
                return
            self._tell(workspace_id)
            if entry is None:
                log.warning("card run not watched: all %d session slots are held", MAX_FOLDS)
                return
            self._attach(session_id, entry, _Run(run_id, workspace_id, kind), claimed)
        except Exception as error:
            log.warning("card run not watched: %s", type(error).__name__)

    def pend(self, session_id: str, workspace_id: str, profile_id: str, ref: str) -> None:
        """Hold a routine run's card binding until `session_id`'s first `turn.started`, then write
        it with `card_runs.bind_routine` and watch the run it makes (none when no Bot holds
        `profile_id` in `workspace_id`, or another live run holds the card). The session's
        `session.closed` drops a binding still held."""
        if self._closed:
            return
        self._pending.pop(session_id, None)
        if len(self._pending) >= MAX_PENDING:
            del self._pending[next(iter(self._pending))]
        self._pending[session_id] = _Pending(workspace_id, profile_id, ref)

    def observe(self, session_id: str, envelope: dict[str, Any]) -> None:
        """Fold one session envelope. Logs instead of raising."""
        try:
            self._observe(session_id, envelope)
        except Exception as error:
            log.warning("card run watch failed: %s", type(error).__name__)

    async def reconcile(self) -> None:
        """End every live row in the store and notify each workspace that held one: for app
        start, before any run is tracked, when no session runs. A store error is logged and
        leaves the rows."""
        async with self._lock:
            if self._closed:
                return
            try:
                now = self._now()
                workspace_ids = await storage_call(lambda: self._end_live(now))
            except Exception as error:
                log.warning("card runs not reconciled: %s", type(error).__name__)
                return
            for workspace_id in workspace_ids:
                self._tell(workspace_id)

    async def close(self) -> None:
        """Stop watching: cancel every timer and forget every session and pending binding. A
        queued stop or completed continuation is flushed after in-flight writes. Other queued
        work is dropped. Its row stays in the store until the next startup. A write inside a
        store call finishes without its notify. A `before_end` call still running gets up to
        `before_end_s` more to finish, then is cancelled. Later calls of any method do nothing."""
        self._closed = True
        stops = []
        continued = []
        for session_id, entry in self._sessions.items():
            run = entry.run
            if entry.owner_stopped and (run is None or run.live or run.queued or run.stored):
                stops.append(session_id)
            elif (
                not entry.owner_stopped
                and entry.turned
                and not entry.running
                and (entry.looking_up or (run and run.queued and not run.live))
            ):
                continued.append(session_id)
            if run is not None:
                self._stop_timer(run)
        self._sessions.clear()
        self._pending.clear()
        self._gone.clear()
        self._unrecorded_stops.clear()
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # Cancelled waiting tasks never reached the store. In-flight store calls
        # have finished, so this final write cannot race an earlier reopen.
        if stops or continued:
            now = self._now()
            await storage_call(lambda: self._flush_choices(stops, continued, now))
        closings = list(self._closings)
        if closings:
            _done, left = await asyncio.wait(closings, timeout=self._before_end_s)
            for closing in left:
                closing.cancel()
            await asyncio.gather(*closings, return_exceptions=True)

    def _observe(self, session_id: str, envelope: dict[str, Any]) -> None:
        kind = envelope.get("type")
        if self._closed:
            return
        if kind not in _FOLDED:
            held = self._sessions.get(session_id)
            if held is not None:
                held.last_event = self._monotonic()
            return
        data = envelope.get("data") or {}
        if kind == "session.closed":
            self._pending.pop(session_id, None)
            stopped = self._gone.pop(session_id, False)
            if len(self._gone) >= MAX_FOLDS:
                del self._gone[next(iter(self._gone))]
            entry = self._sessions.get(session_id)
            if entry is not None:
                if entry.running and data.get("reason") == "requested":
                    self._stop(session_id, entry)
                stopped |= entry.owner_stopped
            self._gone[session_id] = stopped
            if entry is not None:
                entry.closed, entry.running, entry.background = True, False, 0
                entry.steers.clear()
                self._end_if_quiet(session_id, entry)
                self._forget(session_id, entry)
            return
        if kind == "turn.started":
            self._gone.pop(session_id, None)
        entry = self._entry(session_id)
        if entry is None:
            return
        entry.last_event = self._monotonic()
        if kind == "turn.started":
            entry.running, entry.closed = True, False
            entry.owner_stopped = False
            self._unrecorded_stops.discard(session_id)
            entry.tool_ok = entry.verified_turn = False
            entry.tools.clear()
            entry.requests.clear()
            self._turn_started(session_id, entry)
            return
        if kind in ("tool.started", "tool.done"):
            block_id = data.get("block_id")
            if entry.running and isinstance(block_id, str) and block_id:
                if kind == "tool.started":
                    entry.tools.add(block_id)
                elif block_id in entry.tools:
                    entry.tools.discard(block_id)
                    entry.tool_ok |= data.get("is_error") is False
            return
        if kind in (
            "permission.requested",
            "question.asked",
            "request.answered",
            "request.cancelled",
        ):
            tool_id = data.get("tool_use_id")
            if isinstance(tool_id, str):
                if kind in ("permission.requested", "question.asked"):
                    entry.requests.add(tool_id)
                else:
                    entry.requests.discard(tool_id)
            return
        if kind == "turn.done":
            if data.get("status") == "cancelled":
                self._stop(session_id, entry)
            entry.verified_turn = (
                entry.running and entry.tool_ok and data.get("status") == "success"
            )
            entry.running, entry.turned = False, True
        elif kind == "background.changed":
            agents = data.get("agents")
            if type(agents) is not int or agents < 0:
                return
            entry.background = agents
            entry.shells = bool(data.get("shells"))
        elif kind == "steer.pending":
            steer_id = data.get("steer_id")
            # The session itself holds at most MAX_STEERS waiting steers.
            if isinstance(steer_id, str) and len(entry.steers) < MAX_STEERS:
                entry.steers.add(steer_id)
            return
        else:
            steer_id = data.get("steer_id")
            if isinstance(steer_id, str):
                entry.steers.discard(steer_id)
        self._end_if_quiet(session_id, entry)

    def _entry(self, session_id: str) -> _Session | None:
        entry = self._sessions.get(session_id)
        if entry is None:
            if len(self._sessions) >= MAX_FOLDS:
                oldest = next((key for key, held in self._sessions.items() if _idle(held)), None)
                if oldest is None:
                    return None
                del self._sessions[oldest]
            entry = self._sessions[session_id] = _Session()
        return entry

    def _forget(self, session_id: str, entry: _Session) -> None:
        """Drop a closed session's entry once nothing waits on it."""
        if self._sessions.get(session_id) is not entry:
            return
        if not entry.looking_up and (entry.run is None or entry.run.stored or _idle(entry)):
            self._unrecorded_stops.discard(session_id)
        if entry.closed and _idle(entry):
            del self._sessions[session_id]

    def _attach(self, session_id: str, entry: _Session, run: _Run, claimed: bool) -> None:
        if entry.run is not None:
            self._stop_timer(entry.run)
        entry.run, entry.looked_up = run, True
        if session_id in self._gone:
            # Its session closed before the run was bound to it: no turn will end the run.
            entry.closed = True
            entry.owner_stopped |= self._gone[session_id]
            self._end(session_id, run)
            return
        if claimed and not (entry.running or entry.turned):
            run.timer = asyncio.get_running_loop().call_later(
                self._claim_start_s, self._expired, session_id, run
            )
        self._end_if_quiet(session_id, entry)

    def _turn_started(self, session_id: str, entry: _Session) -> None:
        run = entry.run
        if run is not None:
            self._stop_timer(run)
            if not run.live:
                self._queue(session_id, run)
                run.live = True
        pending = self._pending.pop(session_id, None)
        if pending is not None:
            loop = asyncio.get_running_loop()
            entry.binding = entry.looked_up = True
            self._keep(loop.create_task(self._bind(session_id, entry, pending)))
        elif run is None and not entry.looked_up:
            loop = asyncio.get_running_loop()
            entry.looking_up = entry.looked_up = True
            self._keep(loop.create_task(self._resolve(session_id, entry)))

    def _end_if_quiet(self, session_id: str, entry: _Session) -> None:
        """End the session's live run once it is quiet after a turn or closed: a thread run
        `settle_s` later (a new turn.started cancels that), any other at once."""
        run = entry.run
        if run is None or not run.live or not _quiet(entry):
            return
        if run.kind == "thread":
            if run.timer is None:
                run.timer = asyncio.get_running_loop().call_later(
                    self._settle_s, self._expired, session_id, run
                )
            return
        self._end(session_id, run)

    def _end(self, session_id: str, run: _Run) -> None:
        """Write the run's end now."""
        self._queue(session_id, run)
        self._stop_timer(run)
        run.live = False

    def _expired(self, session_id: str, run: _Run) -> None:
        """A settle or claim-start timer fired, so no turn.started came in time: end the run.
        A quiet session gains no waiting steer first: a session steers only while
        `SessionActor.busy` (a turn runs, or a steer waits)."""
        try:
            run.timer = None
            entry = self._sessions.get(session_id)
            if entry is None or entry.run is not run:
                return
            if run.live:
                self._end(session_id, run)
            self._forget(session_id, entry)
        except Exception as error:
            log.warning("card run watch failed: %s", type(error).__name__)

    @staticmethod
    def _stop_timer(run: _Run) -> None:
        if run.timer is not None:
            run.timer.cancel()
            run.timer = None

    def _queue(self, session_id: str, run: _Run) -> None:
        if not run.queued:
            loop = asyncio.get_running_loop()
            run.queued = True
            self._keep(loop.create_task(self._write(session_id, run)))

    def _keep(self, task: asyncio.Task[None]) -> None:
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _write(self, session_id: str, run: _Run) -> None:
        if not run.live and run.kind in _CARD_KINDS:
            await self._close_first(session_id, run)
        ended = False
        async with self._lock:
            run.queued = False
            entry = self._sessions.get(session_id)
            if self._closed or entry is None or entry.run is not run:
                return
            # A continuation can start and finish while this write waits. An
            # ended row can still need its previous owner stop cleared.
            if not run.live or not run.stored:
                live = run.live
                continued = not live and not run.stored and not entry.owner_stopped
                try:
                    now = self._now()
                    verified_turn, stopped = entry.verified_turn, entry.owner_stopped
                    applied = await storage_call(
                        lambda: self._set_live(
                            run.run_id, live, now, run.kind, verified_turn, stopped, continued
                        )
                    )
                except Exception as error:
                    log.warning("card run not written: %s", type(error).__name__)
                else:
                    if applied:
                        run.stored = live
                        ended = not live and run.kind in _CARD_KINDS
                        self._tell(run.workspace_id)
                    elif entry.run is run:  # taken over, refused or gone: no retry
                        self._stop_timer(run)
                        entry.run = None
            self._forget(session_id, entry)
        if ended:
            await self._hand_on(run.run_id)

    async def _hand_on(self, run_id: str) -> None:
        if self._after_end is None or self._closed:
            return
        try:
            await self._after_end(run_id)
        except Exception as error:
            log.warning("card run end not handed on: %s", type(error).__name__)

    async def _close_first(self, session_id: str, run: _Run) -> None:
        """Hand a card session that has not closed to `before_end` before its run's end is
        written (see the module docstring). Logs instead of raising."""
        entry = self._sessions.get(session_id)
        hook = self._before_end
        if hook is None or self._closed or entry is None or entry.run is not run or entry.closed:
            return
        try:
            if await storage_call(lambda: self._store.card_copy_for_session(session_id)) is None:
                return
        except Exception as error:
            log.warning("card session not closed before its run ended: %s", type(error).__name__)
            return
        # Checked again after the lookup's await: a turn started meanwhile (the owner typed right
        # after `turn.done`), or a closed or replaced fold, skips the close; the end is written
        # as the run then stands. The close itself leaves a session that is running a turn when
        # it takes the actor's lock (`idle_only`), so a turn started after this check is never
        # interrupted either.
        if (
            self._closed
            or run.live
            or self._sessions.get(session_id) is not entry
            or entry.run is not run
            or entry.running
            or not _quiet(entry)
            or entry.closed
        ):
            return
        # A timeout stops the wait, not the close, which a cancel would leave halfway with the
        # copy still held (`asyncio.wait` cancels nothing; `asyncio.shield` would log the hook's
        # late failure with its message). The task stays referenced until done (`_hook_done`).
        closing = asyncio.ensure_future(hook(session_id, idle_only=True))
        self._closings.add(closing)
        closing.add_done_callback(self._hook_done)
        done, _left = await asyncio.wait({closing}, timeout=self._before_end_s)
        if not done:
            log.warning("card session not closed before its run ended: TimeoutError")
            # The end is handed on while the session still lives, so its release is refused as
            # busy. Handed on again once the close is through, it can go.
            closing.add_done_callback(lambda _done: self._handed_late(run.run_id))

    def _handed_late(self, run_id: str) -> None:
        if not self._closed:
            self._keep(asyncio.get_running_loop().create_task(self._hand_on(run_id)))

    def _hook_done(self, closing: asyncio.Future[None]) -> None:
        self._closings.discard(closing)
        if not closing.cancelled() and (error := closing.exception()) is not None:
            log.warning("card session not closed before its run ended: %s", type(error).__name__)

    async def _bind(self, session_id: str, entry: _Session, pending: _Pending) -> None:
        try:
            async with self._lock:
                if self._closed:
                    return
                try:
                    now = self._now()
                    run_id = await storage_call(
                        lambda: self._bind_routine(session_id, pending, now)
                    )
                except card_runs.CardRunError:
                    return  # the card is held, or the binding is malformed: the run stays unbound
                except Exception as error:
                    log.warning("card run not bound: %s", type(error).__name__)
                    return
                if run_id is None:
                    return  # no Bot holds that profile in that vault
                self._tell(pending.workspace_id)
                if self._sessions.get(session_id) is entry and entry.run is None:
                    run = _Run(run_id, pending.workspace_id, "routine")
                    self._attach(session_id, entry, run, claimed=False)
        finally:
            entry.binding = False
            self._forget(session_id, entry)

    async def _resolve(self, session_id: str, entry: _Session) -> None:
        try:
            await self._look_up(session_id)
        finally:
            entry.looking_up = False
            self._forget(session_id, entry)

    async def _look_up(self, session_id: str) -> None:
        """Watch the run the store holds for a session this watch held none for, reopened when
        it had ended (`_find`), and notify its workspace. The session's entry may be dropped or
        replaced meanwhile: its current one takes the run, so a close meanwhile ends it."""
        async with self._lock:
            held = self._sessions.get(session_id)
            if self._closed or (held is not None and held.run is not None):
                return
            try:
                now = self._now()
                found = await storage_call(lambda: self._find(session_id, now))
            except Exception as error:
                log.warning("card run not looked up: %s", type(error).__name__)
                return
            if found is None:
                return
            run_id, workspace_id, kind = found
            self._tell(workspace_id)
            entry = self._entry(session_id)
            if entry is None:
                log.warning("card run not watched: all %d session slots are held", MAX_FOLDS)
            elif entry.run is None:
                self._attach(session_id, entry, _Run(run_id, workspace_id, kind), claimed=False)

    def _tell(self, workspace_id: str) -> None:
        try:
            self._notify(workspace_id)
        except Exception as error:
            log.warning("Kanban not told of a card run: %s", type(error).__name__)

    def _set_live(
        self,
        run_id: str,
        live: bool,
        now: str,
        kind: str,
        verified_turn: bool,
        stopped: bool,
        continued: bool,
    ) -> bool:
        reasons = None
        if not live and kind == "check" and self._reader is not None:
            reasons = card_proof.inspect_check(
                self._store, self._reader, self._check_head, run_id, verified_turn
            )
        with self._store._connection(write=True) as connection:
            # Apply the same ownership and final-verdict checks as an ordinary
            # reopen. Nobody else can claim between the two transitions.
            if continued and not card_runs.set_live(connection, run_id, True, now):
                return False
            applied = card_runs.set_live(connection, run_id, live, now)
            # The learning recorder runs independently and can finish after the next
            # sweep. Publish the stop and the end as one fact before releasing the card.
            if applied and not live and stopped:
                connection.execute(
                    "UPDATE card_runs SET owner_stopped=1 WHERE run_id=? AND verdict IS NULL",
                    (run_id,),
                )
            if applied and reasons is not None:
                card_proof.record(connection, run_id, reasons, now)
            return applied

    def _bind_routine(self, session_id: str, pending: _Pending, now: str) -> str | None:
        with self._store._connection(write=True) as connection:
            return card_runs.bind_routine(
                connection,
                session_id=session_id,
                workspace_id=pending.workspace_id,
                profile_id=pending.profile_id,
                ref=pending.ref,
                now=now,
                reader=self._reader,
            )

    def _flush_choices(self, stops: list[str], continued: list[str], now: str) -> None:
        """Retain the last owner choice when quitting while a write or lookup waits."""
        with self._store._connection(write=True) as db:
            for session_id in continued:
                row = db.execute(
                    "SELECT run_id FROM card_runs WHERE session_id=? AND state='ended' "
                    "AND owner_stopped=1 AND interrupted IS NULL AND verdict IS NULL",
                    (session_id,),
                ).fetchone()
                if row and card_runs.set_live(db, row[0], True, now):
                    card_runs.set_live(db, row[0], False, now)
            for session_id in stops:
                row = db.execute(
                    "SELECT run_id,kind FROM card_runs WHERE session_id=? AND interrupted IS NULL "
                    "AND owner_stopped IS NULL AND verdict IS NULL",
                    (session_id,),
                ).fetchone()
                if row and card_runs.set_live(db, row[0], False, now):
                    db.execute("UPDATE card_runs SET owner_stopped=1 WHERE run_id=?", (row[0],))
                    if row[1] == "check":
                        card_proof.record(db, row[0], ("other",), now)

    def _end_live(self, now: str) -> list[str]:
        with self._store._connection(write=True) as connection:
            # An interrupted automatic run is not a completed attempt. Leave its
            # session in history, release the handoff key and retry on a fresh chat.
            connection.execute(
                "UPDATE card_runs SET interrupted=1 WHERE state='live' AND auto_kind IS NOT NULL"
            )
            interrupted = connection.execute(
                "SELECT run_id FROM card_runs WHERE kind='check' AND state='live' "
                "AND verdict IS NULL AND interrupted IS NULL"
            ).fetchall()
            workspaces = card_runs.end_live(connection, now)
            for (run_id,) in interrupted:
                card_proof.record(connection, run_id, ("other",), now)
            return workspaces

    def _find(self, session_id: str, now: str) -> tuple[str, str, str] | None:
        """The session's card run (run id, workspace id, kind), read through the unique
        session_id, and reopened when it has ended; None when it has none, or `card_runs.set_live`
        refuses the reopen (another live run holds its card). Only an ended run takes a write."""
        with self._store._connection() as connection:
            row = connection.execute(
                "SELECT run_id,workspace_id,kind,state FROM card_runs WHERE session_id=?",
                (session_id,),
            ).fetchone()
        if row is None:
            return None
        run_id, workspace_id, kind, state = row
        if state == "ended":
            with self._store._connection(write=True) as connection:
                if not card_runs.set_live(connection, run_id, True, now):
                    return None
        return run_id, workspace_id, kind
