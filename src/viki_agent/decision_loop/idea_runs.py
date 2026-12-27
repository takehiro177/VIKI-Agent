"""The idea run: one contained look by a model with no tools at the digest of a pass's picture.

`IdeaRuns` is the engine's `IdeaHost`. `consider` builds the digest (`ideas.build_digest`) from a
pass's inputs, leaving out each line its `held` answers for (the engine's Never send and tried
holds), and when the digest names a line that nothing serves and no run is in flight, starts one
run as a task of its own; it never awaits it. `kept` answers the ideas the scope's runs kept, from
memory (at most `MAX_KEPT` per scope, the newest), forgetting each one whose line the picture no
longer shows with the same kind, key, flag and `since`.

A run, modelled on the Bots' reflect run (`messaging.bot_reflect`):
1. makes a new empty private folder `<data>/idea-runs/<session id>` for a fresh session id,
   spends one run of the scope's day and notes the tried hash of each line the digest names in
   the store's "ideas" record (`IdeaRecord`: a day, a count and hashes, never text), and sets the
   session's model to the native default, mode default and effort low;
2. creates the session with no tools (`read_only_tools` and `no_tools`), its cwd that folder
   through `root_resolver`, and sends the digest text as its one turn;
3. denies every card; a card or a `tool.started` interrupts the turn and drops the reply
   ("tool_used"), as do the deadline (`DEADLINE_S`, "deadline") and `stop` ("stopped");
4. reads the reply with `ideas.parse_reply`; the ideas it keeps join the scope's memory;
5. closes the session, then removes the folder only while it is empty (`os.rmdir`); a folder that
   is not is left and logged by error type alone. A cancel (the shutdown) while step 1 runs in
   its thread waits for that thread, so the folder it made is removed too.

Each run's outcome (`IdeaOutcome`: its time, the exact digest text, why the reply was dropped
whole, the ideas kept and the ideas dropped by reason) is kept in memory per scope for "Last idea
run" (`last`), and its end wakes the engine, except an "unavailable" run (step 1 failed, nothing
was spent). The holds on a start (the switch, the daily limit, the plan brake, quiet hours,
Never send, the tried hash, Stop all) are the engine's: this host holds only "one run at a time"
and, after an "unavailable" run, every start for `UNAVAILABLE_HOLD` from that run's start.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import uuid
from collections import Counter
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

from viki_agent import protection
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import ideas
from viki_agent.decision_loop.contracts import canonical_json, sha256_hex
from viki_agent.decision_loop.picture import Picture, PictureLine
from viki_agent.decision_loop.store import count_day

if TYPE_CHECKING:
    from viki_agent.decision_loop.engine import IdeaInputs

log = logging.getLogger(__name__)

DEADLINE_S = 180.0
EFFORT = "low"
MODE = "default"
FOLDER = "idea-runs"  # under the data folder
RECORD = "ideas"  # the store's JSON name
MAX_KEPT = 10  # kept ideas per scope
MAX_TRIED = 64  # tried hashes the record keeps, the newest
MAX_RUNS = 1000  # a day's stored runs count stops here
# After an "unavailable" run (its folder or record could not be made) no run starts for this
# long, so a refused folder or a failing store is tried at most as often as the engine's
# longest timed cycle (15m) instead of at every pass; a passing fault heals within it.
UNAVAILABLE_HOLD = timedelta(minutes=15)
_HEX = re.compile(r"[0-9a-f]{64}")
_DRIVER_REASONS = frozenset(
    {"too_many_sessions", "cli_missing", "not_logged_in", "billing", "crashed"}
)

RootResolver = Callable[[str], Awaitable[Path | None]]


class _Session(Protocol):
    def subscribe(self, subscriber: Callable[[dict[str, Any]], None]) -> Callable[[], None]: ...

    async def send(self, text: str) -> bool | None: ...

    def deny_pending(self) -> None: ...

    async def interrupt(self) -> None: ...


class _State(Protocol):
    def remember(self, session_id: str, **changes: Any) -> object: ...


class _Manager(Protocol):
    @property
    def app_state(self) -> _State: ...

    def native_model(self) -> str | None: ...

    def create(
        self,
        session_id: str,
        *,
        read_only_tools: bool,
        no_tools: bool,
        root_resolver: RootResolver,
    ) -> _Session: ...

    async def close(self, session_id: str) -> None: ...


class _Store(Protocol):
    def get_json(self, scope: str, name: str) -> object: ...

    def set_json(self, scope: str, name: str, value: object, now: datetime) -> None: ...


@dataclass(frozen=True)
class IdeaRecord:
    """The store's "ideas" value of a scope as of `day`: the runs started that day and the tried
    hashes (`tried_hash`) of the lines runs were shown, oldest first."""

    day: str
    runs: int
    tried: tuple[str, ...]


@dataclass(frozen=True)
class IdeaOutcome:
    """One run's end: when it started, the exact digest text it was given, why its reply was
    dropped whole ("" when the reply was read), how many ideas it kept, and the ideas
    `ideas.parse_reply` dropped, counted by reason."""

    at: datetime
    digest: str
    reason: str
    kept: int
    dropped: Mapping[str, int]


def tried_hash(line: PictureLine) -> str:
    """The hash a tried line is noted by: its kind, key, flag and `since`, never its text."""
    since = "" if line.since is None else stamp(line.since)
    return sha256_hex(canonical_json([line.kind, line.key, line.flag, since]))


def read_record(value: object, day: str) -> IdeaRecord:
    """The stored "ideas" `value` as of `day`: its runs count only when stored for `day` or for
    the next one, under which they go on (`store.count_day`), its tried hashes whatever the day.
    A value of any other shape reads as an empty record."""
    if (
        type(value) is dict
        and set(value) == {"day", "runs", "tried"}
        and type(value["day"]) is str
        and type(value["runs"]) is int
        and 0 <= value["runs"] <= MAX_RUNS
        and type(value["tried"]) is list
        and all(type(one) is str and _HEX.fullmatch(one) for one in value["tried"])
    ):
        day = count_day(value["day"], day)
        runs = value["runs"] if value["day"] == day else 0
        return IdeaRecord(day, runs, tuple(value["tried"][-MAX_TRIED:]))
    return IdeaRecord(day, 0, ())


def _spent(record: IdeaRecord, hashes: Iterable[str]) -> dict[str, object]:
    """`record` with one more run and `hashes` noted as the newest tried."""
    new = list(dict.fromkeys(hashes))
    tried = [one for one in record.tried if one not in new] + new
    return {"day": record.day, "runs": min(record.runs + 1, MAX_RUNS), "tried": tried[-MAX_TRIED:]}


def _nothing_held(_line: PictureLine) -> bool:
    return False


def _line_of(idea: ideas.Idea) -> tuple[str, str, str, datetime | None]:
    return idea.kind, idea.key, idea.flag, idea.since


def _merged(old: Iterable[ideas.Idea], new: Iterable[ideas.Idea]) -> list[ideas.Idea]:
    """`old` then `new`, an old idea for a line a new one names dropped, the newest `MAX_KEPT`."""
    fresh = list(new)
    named = {_line_of(idea) for idea in fresh}
    return ([idea for idea in old if _line_of(idea) not in named] + fresh)[-MAX_KEPT:]


def _make_folder(root: Path, folder: Path) -> None:
    """Make `folder`, new and private, in the private `root`."""
    protection.create_private_directory(root)  # False when it exists
    protection.require_private_directory(root)  # refuses a link or junction
    if not protection.create_private_directory(folder):
        raise FileExistsError  # only a folder made for this run


def _remove_folder(folder: Path) -> None:
    """Remove `folder` only while it is empty; otherwise leave it and log the error's type."""
    try:
        os.rmdir(folder)
    except FileNotFoundError:
        pass
    except OSError as error:
        log.warning("Idea run folder left in place: %s", type(error).__name__)


@dataclass(eq=False)  # hashable by identity: an actor keeps its subscribers in a set
class _Turn:
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    card: bool = False
    tool: bool = False
    status: str | None = None
    error: str | None = None
    closed: str | None = None
    order: list[str] = field(default_factory=list)
    texts: dict[str, str] = field(default_factory=dict)

    @property
    def text(self) -> str:
        # One character over the cap, so `parse_reply` sees a reply too long.
        return "\n".join(self.texts[block] for block in self.order)[: ideas.MAX_REPLY + 1]

    def __call__(self, envelope: dict[str, Any]) -> None:
        kind, data = envelope.get("type"), envelope.get("data") or {}
        if kind in ("text.delta", "text.done"):
            block = str(data.get("block_id", ""))
            if block not in self.texts:
                self.order.append(block)
                self.texts[block] = ""
            if kind == "text.delta":
                if len(self.texts[block]) <= ideas.MAX_REPLY:
                    self.texts[block] += str(data.get("text", ""))
            elif not self.texts[block]:
                self.texts[block] = str(data.get("text", ""))
            return
        if kind in ("permission.requested", "question.asked"):
            self.card = self.tool = True  # a card is a tool call the hook did not stop
        elif kind == "tool.started":
            self.tool = True
        elif kind == "turn.done":
            self.status = self.status or data.get("status")
        elif kind == "error":
            code = data.get("code")
            self.error = self.error or (code if code in _DRIVER_REASONS else "error")
        elif kind == "session.closed":
            self.closed = self.closed or data.get("reason")
        else:
            return
        self.wake.set()


@dataclass(eq=False)
class _Run:
    scope: str
    session_id: str
    folder: Path
    digest: ideas.Digest
    at: datetime
    day: str
    stopping: bool = False
    made: bool = False
    turn: _Turn | None = None


class IdeaRuns:
    """The idea runs of the app, one at a time, and the ideas and outcomes they leave."""

    def __init__(
        self,
        manager: _Manager,
        store: _Store,
        data_dir: Path,
        *,
        wake: Callable[[], None] | None = None,
        deadline_s: float = DEADLINE_S,
    ) -> None:
        self._manager = manager
        self._store = store
        self._root = data_dir / FOLDER
        self._wake = wake
        self._deadline_s = deadline_s
        self._run: _Run | None = None
        self._task: asyncio.Task[None] | None = None
        self._kept: dict[str, list[ideas.Idea]] = {}
        self._last: dict[str, IdeaOutcome] = {}
        self._closed = False
        self._held_until: datetime | None = None

    @property
    def running(self) -> str | None:
        """The scope of the run in flight, None when none is."""
        return None if self._run is None else self._run.scope

    def last(self, scope: str) -> IdeaOutcome | None:
        """The outcome of the scope's last finished run since the app started."""
        return self._last.get(scope)

    def kept(self, scope: str, picture: Picture, now: datetime) -> Sequence[ideas.Idea]:
        if picture.scope != scope:
            return ()
        shown = {(line.kind, line.key, line.flag, line.since) for line in picture.lines}
        still = [idea for idea in self._kept.get(scope, ()) if _line_of(idea) in shown]
        if still:
            self._kept[scope] = still
        else:
            self._kept.pop(scope, None)
        return tuple(still)

    def consider(
        self,
        scope: str,
        inputs: IdeaInputs,
        now: datetime,
        *,
        held: Callable[[PictureLine], bool] | None = None,
        day: str | None = None,
    ) -> None:
        """Start a run for the lines of `inputs` nothing serves, unless one is in flight, the
        host is closed, `now` is within `UNAVAILABLE_HOLD` of the start of an "unavailable" run
        (any scope) or the digest names no line. `held` leaves a line out of the digest; `day`
        is the day the run counts on (`now`'s date when None)."""
        if self._closed or self._run is not None or inputs.picture.scope != scope:
            return
        held_until = self._held_until
        # A `now` before the run means the clock was set back: the hold's end says nothing then.
        if held_until is not None and held_until - UNAVAILABLE_HOLD <= now < held_until:
            return
        digest = ideas.build_digest(
            inputs.picture, inputs.served, inputs.open_types, held or _nothing_held, now
        )
        if not digest.ids:
            return
        session_id = str(uuid.uuid4())
        run = _Run(
            scope, session_id, self._root / session_id, digest, now, day or now.date().isoformat()
        )
        self._run = run
        self._task = asyncio.get_running_loop().create_task(self._drive(run))

    def stop(self) -> None:
        """Stop all: the run in flight, if any, interrupts its turn and keeps no idea, even one
        already read while its session closes; its outcome is "stopped" unless the reply was
        already dropped for another reason."""
        run = self._run
        if run is not None:
            run.stopping = True
            if run.turn is not None:
                run.turn.wake.set()

    async def close(self) -> None:
        """The shutdown step: no run starts after it, and the one in flight is cancelled."""
        self._closed = True
        self.stop()
        task = self._task
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task

    def _prepare(self, run: _Run) -> None:
        """In a thread: the folder, the spent count and tried hashes, the session's settings."""
        _make_folder(self._root, run.folder)
        run.made = True
        record = read_record(self._store.get_json(run.scope, RECORD), run.day)
        hashes = (tried_hash(line) for line in run.digest.ids.values())
        manager = self._manager
        manager.app_state.remember(
            run.session_id, model=manager.native_model(), mode=MODE, effort=EFFORT
        )
        # Last: a run that could not begin must not count, nor hold its lines as shown.
        self._store.set_json(run.scope, RECORD, _spent(record, hashes), run.at)

    async def _drive(self, run: _Run) -> None:
        reason, found, dropped = "internal", (), Counter[str]()
        session: _Session | None = None
        unsubscribe: Callable[[], None] | None = None
        try:
            if run.stopping:
                reason = "stopped"
                return
            prepare = asyncio.ensure_future(asyncio.to_thread(self._prepare, run))
            try:
                await asyncio.shield(prepare)
            except asyncio.CancelledError:
                # The thread runs on: wait for it, so the folder it made is removed below.
                await asyncio.wait((prepare,))
                raise
            except Exception as error:
                log.warning("Idea run not started: %s", type(error).__name__)
                reason = "unavailable"
                return
            if run.stopping:
                reason = "stopped"
                return
            folder = run.folder

            async def resolve(_session_id: str) -> Path | None:
                return folder

            session = self._manager.create(
                run.session_id, read_only_tools=True, no_tools=True, root_resolver=resolve
            )
            run.turn = turn = _Turn()
            unsubscribe = session.subscribe(turn)
            reason, found, dropped = await self._outcome(run, session, turn)
        except asyncio.CancelledError:
            reason = "stopped"
            raise
        except Exception as error:
            log.warning("Idea run failed: %s", type(error).__name__)
        finally:
            if unsubscribe is not None:
                unsubscribe()
            if session is not None:
                with contextlib.suppress(Exception):
                    await self._manager.close(run.session_id)
            if run.made:
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(_remove_folder, run.folder)
            self._finish(run, reason, found, dropped)

    async def _outcome(
        self, run: _Run, session: _Session, turn: _Turn
    ) -> tuple[str, tuple[ideas.Idea, ...], Counter[str]]:
        """(why the reply was dropped whole, "" when it was read; the ideas kept; the drops)."""
        deadline = asyncio.get_running_loop().time() + self._deadline_s
        # A reply or Stop all can arrive while the driver is still sending the digest.
        send = asyncio.ensure_future(session.send(run.digest.text))
        send.add_done_callback(lambda _: turn.wake.set())
        reason = ""
        try:
            while True:
                turn.wake.clear()
                if send.done() and not send.result():
                    return turn.error or "not_sent", (), Counter()
                if turn.card:
                    turn.card = False
                    session.deny_pending()
                if turn.tool or run.stopping:
                    reason = "tool_used" if turn.tool else "stopped"
                    break
                if send.done() and (turn.status is not None or turn.closed is not None):
                    break
                try:
                    async with asyncio.timeout_at(deadline):
                        await turn.wake.wait()
                except TimeoutError:
                    reason = "deadline"
                    break
        finally:
            if not send.done():
                send.cancel()
                await asyncio.gather(send, return_exceptions=True)
            elif not send.cancelled():
                send.exception()  # a send failure can race the deadline or shutdown
        if reason:
            with contextlib.suppress(Exception):
                await session.interrupt()
            return reason, (), Counter()
        if turn.status != "success":
            reason = turn.error or ("cancelled" if turn.status == "cancelled" else "error")
            return reason, (), Counter()
        found, dropped = ideas.parse_reply(turn.text, run.digest)
        return "", found, dropped

    def _finish(
        self, run: _Run, reason: str, found: tuple[ideas.Idea, ...], dropped: Counter[str]
    ) -> None:
        """Keep the run's ideas and outcome; an "unavailable" run holds starts and wakes no one."""
        if run.stopping and not reason:  # a stop after the reply was read
            reason, found, dropped = "stopped", (), Counter()
        if found:
            self._kept[run.scope] = _merged(self._kept.get(run.scope, ()), found)
        self._last[run.scope] = IdeaOutcome(
            run.at, run.digest.text, reason, len(found), dict(dropped)
        )
        self._run = None
        if reason == "unavailable":  # nothing was spent: a wake would only loop passes
            self._held_until = run.at + UNAVAILABLE_HOLD
            return
        if self._wake is not None:
            try:
                self._wake()
            except Exception as error:
                log.warning("Idea run end not passed on: %s", type(error).__name__)
