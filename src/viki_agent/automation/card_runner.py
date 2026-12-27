"""Single active-vault consumer. The database arbitrates claims, even across restarts."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import sqlite3
import uuid
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from viki_agent.app.settings import (
    SettingsService,
    auto_project_ids,
    proof_commands,
    vault_switched_off,
)
from viki_agent.automation.card_body import newest_handoff, owner_done
from viki_agent.automation.card_dispatch import Action, Bot, choose, digest, message, waits
from viki_agent.automation.kanban import (
    MAX_KANBAN_NOTES,
    Card,
    card_key,
    names_project,
    read_kanban,
    shown_cards,
)
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.code.card_line import (
    MAX_AUTO_CARDS,
    RETRY_WAIT_S,
    CardLine,
    card_auto_approved,
    keyed_session,
    rolled_back,
)
from viki_agent.code.card_publish import CardPublish
from viki_agent.code.code_files import CodeError
from viki_agent.conversations.command_runtime import CommandRunner
from viki_agent.conversations.commands import CommandError, CommandInput
from viki_agent.conversations.drafts import DraftConflict, DraftError, DraftService
from viki_agent.messaging import card_proof, card_runs
from viki_agent.messaging.bot_team import roster
from viki_agent.messaging.card_run_watch import STALL_S
from viki_agent.messaging.card_runs import (
    MAX_CLOSINGS,
    CardRunError,
    completion_id,
    kanban_runs,
)
from viki_agent.profiles.service import ProfileError, _decode
from viki_agent.session import CommandDispatchRejected
from viki_agent.storage import SessionStore
from viki_agent.turn_input import TurnInput
from viki_agent.vaults.vault import VaultError, VaultService

log = logging.getLogger(__name__)
# Only the server consumer may try a first card while a new process awaits an
# account's first plan reading: in its context this holds the accounts that had
# theirs. The request handlers run in independent contexts and see None.
FIRST_CARD: ContextVar[frozenset[str] | None] = ContextVar("first_card", default=None)
CLOSE_WAIT_S = 10 * 60  # how long a merged card waits for its closing message, then the owner
SHUTDOWN_S = 4  # what `close` gives a tick or a landing to end by itself
type Claim = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


class AuthorGone(Exception):
    """The Bot that did a merged card's work was removed, so nobody can be asked to close it."""


@dataclass(frozen=True)
class DispatchContext:
    """Inputs that must still match when a queued command reaches the driver."""

    content_digest: str
    project: str | None
    command: tuple[str, ...]


def clear_prompt(drafts: DraftService, session: str, revision: int) -> None:
    """The outbox owns accepted text. A newer edit in the owner's chat always wins."""
    with contextlib.suppress(DraftConflict):
        drafts.save(session, revision, TurnInput(""))


def recorded_verdict(store: SessionStore, vault: str, ref: str, source: str) -> str | None:
    """Decision may summarize the newest Verifier run, never a note's own claim."""
    with store._connection() as db:
        return card_proof.verdict_for(db, vault, ref, source)


def seats(db: sqlite3.Connection, vault: str) -> dict[str, Bot]:
    """Resolve the seven seats using only the claiming transaction's profile snapshot."""
    rows = db.execute(
        "SELECT b.bot_id,r.* FROM bots b JOIN profiles p ON p.profile_id=b.profile_id "
        "JOIN profile_revisions r ON r.profile_id=p.profile_id AND r.revision=p.current_revision "
        "WHERE b.workspace_id=? AND p.archived=0 ORDER BY b.created_at,b.bot_id LIMIT 65",
        (vault,),
    )
    columns = [c[0] for c in rows.description]
    bots: dict[str, Bot] = {}
    for values in rows:
        row = dict(zip(columns, values, strict=True))
        try:
            identity = _decode(row)["identity"]
        except ProfileError:
            # A damaged or unavailable profile must never impersonate a seat.
            return {}
        bots[row["bot_id"]] = {
            "bot_id": row["bot_id"],
            "profile_id": row["profile_id"],
            "profile": {"revision": row["revision"], "identity": identity},
        }
    names = roster(
        [(key, b["profile_id"], b["profile"]["identity"]["name"]) for key, b in bots.items()]
    )
    return {seat: bots[member[0]] for seat, member in names.items()}


def dependencies(
    db: sqlite3.Connection,
    reader: VaultService,
    vault: str,
    source: str,
    cards: dict[str, Card],
    unread: tuple[str, ...] = (),
) -> str:
    names = waits(source)
    if names is None:
        return "dead"
    for name in names:
        ref = f"kanban/{name}.md"
        if ref in unread:
            return "waiting"
        card = cards.get(ref)
        try:
            current = reader.read(vault, ref if card else f"90-archive/{ref}")
        except VaultError:
            return "dead"
        metadata = current.display_metadata
        status = metadata.status if metadata and metadata.frontmatter_state == "ready" else None
        if status == "cancelled":
            return "dead"
        note = current.source
        if status == "done" and owner_done(note):
            continue
        if status not in ("done", "review") or not card_proof.proven(db, vault, ref, note):
            return "waiting"
    return "met"


class CardRunner:
    def __init__(
        self,
        *,
        store: SessionStore,
        reader: VaultService,
        settings: SettingsService,
        line: CardLine,
        publisher: CardPublish,
        active: Callable[[], str],
        held: Callable[[str | None], bool],
        account: Callable[[str], str | None],
        stops: Callable[[], int],
        now: Callable[[], datetime],
        claim: Claim,
        prepare: Claim,
        drafts: DraftService,
        commands: CommandRunner,
        recover: Callable[[], Awaitable[None]],
        finish: Callable[[str, str, str, int], Awaitable[bool]],
        notify: Callable[[str], None] = lambda _vault: None,
    ) -> None:
        self.store, self.reader, self.settings = store, reader, settings
        self.line, self.publisher = line, publisher
        # Whether the plan of a Bot's account or Stop all holds its cards. None: Stop all alone.
        self.active, self.held, self.stops, self.now = active, held, stops, now
        self.claim, self.prepare, self.drafts, self.commands = claim, prepare, drafts, commands
        self.recover, self.finish = recover, finish
        self.changed = asyncio.Event()
        self.closing = False
        self.job: asyncio.Task[None] | None = None
        self.landing: asyncio.Task[None] | None = None
        self.cursor = 0
        self.account = account  # of a Bot's plan; None while it can't be read
        self.probed: set[str] = set()
        self.notify = notify
        self.resuming = False
        self.working = False
        self.monitor: set[str] = set()
        # Each merged card still to close: what its clock counts (an attempt's wait, or its turn)
        # and since when.
        self._closes: dict[str, tuple[str, datetime]] = {}
        self._waiting: tuple[tuple[str, str], ...] = ()  # vault and ref, from the last pass

    def retaining(self) -> bool:
        return not self.closing and bool(
            self.resuming
            or self.working
            or self.monitor
            or self.landing
            and not self.landing.done()
        )

    def follow(self) -> None:
        self.resuming = True
        self.wake()

    def wake(self) -> None:
        self.changed.set()

    def start(self) -> None:
        self.job = asyncio.create_task(self.run())

    async def close(self) -> None:
        """Stop without waiting for a proof command, whose process tree ends now. A landing that
        had submitted nothing goes on at the next start; one that had is reconciled there from
        its saved hold, as after a crash."""
        self.closing = True
        self.publisher.stop()
        self.wake()
        tasks = {task for task in (self.job, self.landing) if task}
        if not tasks:
            return
        _ended, left = await asyncio.wait(tasks, timeout=SHUTDOWN_S)
        for task in left:
            task.cancel()
        if left:
            log.warning("Card work left for the next start: %d", len(left))
            await asyncio.wait(left, timeout=1)

    async def settle_landing(self, run_id: str) -> None:
        """One project proof at a time, independent of the dispatch and stall timer."""

        def status() -> tuple[str, str | None, str | None, str | None] | None:
            with self.store._connection() as db:
                row = db.execute(
                    "SELECT workspace_id,landing,verdict,landing_detail FROM card_runs "
                    "WHERE run_id=?",
                    (run_id,),
                ).fetchone()
            return (row[0], row[1], row[2], row[3]) if row else None

        try:
            before = await asyncio.to_thread(status)
            result = await self.publisher.land(run_id)
            after = await asyncio.to_thread(status)
            if before != after and (vault := after or before):
                self.notify(vault[0])
            if result in ("waiting", "creating", "merging", "queued", "reverting", "postcheck"):
                self.monitor.add(run_id)
            if result in ("merged", "reverted", "sent_back"):
                self.follow()
        except CodeError:
            pass  # the next sweep will read the current card again
        except Exception as error:
            log.warning("Card landing deferred: %s", type(error).__name__)

    async def run(self) -> None:
        while not self.closing:
            self.changed.clear()
            self.working = True
            self.resuming = False
            try:
                await self.recover()
                await self.tick()
            except Exception as error:
                log.warning("Card dispatch deferred: %s", type(error).__name__)
            finally:
                self.working = False
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.changed.wait(), timeout=30)

    def kanban(self) -> list[dict[str, Any]]:
        """Read runs only for the active vault. No note bodies go to the Bots endpoint."""
        try:
            vault = self.active()
            with self.store._connection() as db:
                refs = tuple(
                    row[0]
                    for row in db.execute(
                        "SELECT DISTINCT ref FROM card_runs WHERE workspace_id=? LIMIT ?",
                        (vault, MAX_KANBAN_NOTES + 1),
                    )
                )
                if len(refs) <= MAX_KANBAN_NOTES:
                    return kanban_runs(db, vault, refs)
            # Only larger histories need the current list of Kanban cards.
            refs = tuple(sorted(shown_cards(self.reader, vault)))
            with self.store._connection() as db:
                return kanban_runs(db, vault, refs)
        except Exception as error:
            log.warning("Card statuses unavailable: %s", type(error).__name__)
            return []

    def _room(self, db: sqlite3.Connection, vault: str, now: datetime, limit: object) -> bool:
        """Count autonomous card turns, including the author's post-merge chat."""
        if type(limit) is not int or not 1 <= limit <= 500:
            return False
        today = stamp(now)[:10]
        started, finished, running = db.execute(
            "SELECT count(*) FILTER (WHERE auto_kind IS NOT NULL AND substr(started_at,1,10)=?),"
            "count(*) FILTER (WHERE substr(completion_at,1,10)=?),"
            "count(*) FILTER (WHERE auto_kind IS NOT NULL AND state='live') "
            "FROM card_runs WHERE workspace_id=?",
            (today, today, vault),
        ).fetchone()
        # A crash can separate command acceptance from the usage stamp. Count
        # every such acceptance before choosing a card, in any order, even if
        # its author has already closed it. No transcript is read.
        # A card asked twice today spent two turns, of which the stamp counts one.
        for run_id, stamped in db.execute(
            "SELECT run_id,completion_at IS NOT NULL FROM card_runs WHERE workspace_id=? "
            "AND landing='merged' AND (completion_at IS NULL OR substr(completion_at,1,10)=?)",
            (vault, today),
        ).fetchall():
            finished += max(0, self._asked(db, run_id, today) - stamped)
        return started + finished < limit and running + self.line.finishing_count() < MAX_AUTO_CARDS

    def _asked(self, db: sqlite3.Connection, run_id: str, day: str = "") -> int:
        """How many closing messages of this merge were accepted, on `day` when given."""
        ids = [completion_id(run_id, attempt + 1) for attempt in range(MAX_CLOSINGS)]
        return db.execute(
            f"SELECT count(*) FROM commands WHERE scope=? AND command_id IN "
            f"({','.join('?' * len(ids))}) AND substr(created_at,1,length(?))=?",
            (self.commands.service._scope, *ids, day, day),
        ).fetchone()[0]

    def _close_step(self, run_id: str) -> tuple[str, str, tuple[str, str, int] | None]:
        """What to do about a merged card still in review: `send`, `wait` or `end`, and what its
        clock counts. A stopped turn ends it: that was the owner's choice. A turn that failed or
        left the card open is asked once more. After `MAX_CLOSINGS` the owner closes the card."""
        ids = [completion_id(run_id, attempt + 1) for attempt in range(MAX_CLOSINGS)]
        running = any(self.line.finishing(command) for command in ids)
        state, target = self.publisher.closing(run_id)
        with self.store._connection() as db:
            stamped = db.execute(
                "SELECT completion_at IS NOT NULL FROM card_runs WHERE run_id=?", (run_id,)
            ).fetchone()
            # An old command can be dropped to make room. Its stamp stays.
            sent = self._asked(db, run_id)
            unstamped = sent > 0 and not (stamped and stamped[0])
            asked = max(sent, stamped[0] if stamped else 0)
        if running or unstamped:
            # Sending again only restores a stamp that a crash lost.
            return ("send" if unstamped and target else "wait"), "turn", target
        if (
            state == "end"
            or asked >= MAX_CLOSINGS
            or any(self.line.completion_stopped(command) for command in ids)
        ):
            return "end", "", None
        return ("send" if state == "ready" else "wait"), f"attempt {asked}", target

    async def closings(self, vault: str) -> list[tuple[str, str, int]]:
        """The merged cards to close now. One the server cannot close within `CLOSE_WAIT_S`, or
        whose turn never ends, goes to the owner, also while Stop all or the plan holds work."""
        ready = []
        runs = await asyncio.to_thread(self.publisher.merged, vault)
        for run_id in runs:
            step, counts, target = await asyncio.to_thread(self._close_step, run_id)
            now = self.now()
            if self._closes.get(run_id, ("",))[0] != counts:
                self._closes[run_id] = counts, now
            limit = STALL_S if counts == "turn" else CLOSE_WAIT_S
            waited = (now - self._closes[run_id][1]).total_seconds()
            if step == "end" or waited >= limit:
                await self._end_closing(vault, run_id)
            elif step == "send" and target:
                ready.append(target)
        for run_id in self._closes.keys() - set(runs):
            del self._closes[run_id]
        return ready

    async def _end_closing(self, vault: str, run_id: str) -> None:
        await asyncio.to_thread(self.publisher.end_closing, run_id)
        self._closes.pop(run_id, None)
        self.notify(vault)

    def _may_work(self, vault: str) -> bool:
        if self.held(None):
            return False
        doc = self.settings.read()
        if doc.document.read_only:
            return False
        with self.store._connection() as db:
            return self._room(db, vault, self.now(), doc.effective["bots.daily_runs"])

    def waiting_approval(self) -> list[dict[str, str]]:
        """The cards the last pass would have worked on but for the owner's first Start, at most
        `MAX_KANBAN_NOTES`. Empty while Stop all, the plan or a run limit holds every card."""
        return [{"workspace_id": vault, "ref": ref} for vault, ref in self._waiting]

    def _show_waiting(self, vault: str, waiting: tuple[tuple[str, str], ...]) -> None:
        if waiting != self._waiting:
            self._waiting = waiting
            self.notify(vault)

    def plans(
        self, vault: str, waiting: list[tuple[str, str]] | None = None
    ) -> list[tuple[Card, Action, DispatchContext]]:
        """The next runs. `waiting` collects each card held only by the missing approval, also
        when its Bot is busy or its retry is not due yet."""
        if self.held(None):
            return []
        doc = self.settings.read()
        if doc.document.read_only:
            return []
        config = doc.effective
        projects = {p["slug"]: p["workspace_id"] for p in self.store.list_projects()}
        automatic = auto_project_ids(config["bots.auto_projects"])
        policies = proof_commands(config["bots.proof_commands"])
        now = self.now()
        with self.store._connection() as db:
            db.row_factory = sqlite3.Row
            team = seats(db, vault)
            if not team:
                return []
            rows = db.execute(
                "SELECT * FROM card_runs WHERE workspace_id=? ORDER BY rowid DESC", (vault,)
            ).fetchall()
            live = [r for r in rows if r["state"] == "live"]
            busy = {r["bot_id"] for r in live}
            if not self._room(db, vault, now, config["bots.daily_runs"]):
                return []
            listing = read_kanban(self.reader, vault, self.reader.scan(vault))
            if not listing.complete:
                return []
            cards = {c.ref: c for c in listing.cards}
            histories: dict[str, list[dict[str, Any]]] = {}
            for row in rows:
                histories.setdefault(row["card_key"], []).append(dict(row))
            result = []
            paused: dict[str, bool] = {}
            for card in sorted(cards.values(), key=lambda c: (c.changed, c.ref)):
                if card.status not in ("review", "blocked", "todo", "working", "done"):
                    continue
                tags = {t[8:] for t in card.tags if names_project(t)}
                folder = projects.get(next(iter(tags))) if len(tags) == 1 else None
                if tags and folder is None:
                    continue
                enabled = (
                    folder in automatic
                    if folder
                    else not vault_switched_off(config["bots.manual_vaults"], vault)
                )
                key = card_key(vault, card.ref)
                # Assigned routine and thread runs can carry an owner stop
                # even on a todo card. Only unassigned discussions drop out.
                history = [
                    row
                    for row in histories.get(key, [])
                    if row["state"] == "live"
                    or row["kind"] not in ("thread", "routine")
                    or row["proof_key"]
                ]
                if history and (
                    any(row["state"] == "live" for row in history)
                    or card_runs.latest_stopped(db, vault, key)
                ):
                    continue
                if card.status not in ("review", "done"):
                    history = [row for row in history if row["kind"] not in ("thread", "routine")]
                if not enabled:
                    task = next((row for row in history if row["kind"] == "task"), None)
                    if not task or task["auto_kind"] or not task["proof_key"]:
                        continue
                try:
                    note = self.reader.read(vault, card.ref)
                except VaultError:
                    continue
                if not card.matches(note.display_metadata):
                    continue
                source = note.source
                # The window can undo an answer or send-back for ten seconds.
                if (
                    card.status == "todo"
                    and newest_handoff(source) == ("owner", "todo")
                    and abs((now - card.changed).total_seconds()) < 10
                ):
                    continue
                action = choose(
                    vault,
                    card,
                    source,
                    team,
                    history,
                    dependencies=dependencies(
                        db, self.reader, vault, source, cards, listing.unread
                    ),
                )
                if not action:
                    continue
                bot_id = action.bot["bot_id"]
                if bot_id not in paused:
                    paused[bot_id] = self.held(bot_id)
                if paused[bot_id]:
                    continue
                undone = action.kind == "fix" and rolled_back(db, vault, key, action.key)
                # The repair of an undone merge needs a new copy, which only the switch allows.
                if not enabled and (undone or action.kind not in ("check", "fix")):
                    continue
                # A card written by a chat or a Bot waits for the owner's first Start. A project
                # start works in its own copy, which the project's switch allows.
                if (
                    not (folder and action.kind in ("start", "retry"))
                    and not card_auto_approved(db, vault, key, copy_at=stamp(now))
                    and not undone
                ):
                    if waiting is not None and len(waiting) < MAX_KANBAN_NOTES:
                        waiting.append((vault, card.ref))
                    continue
                if bot_id in busy:
                    continue
                if (
                    action.kind == "retry"
                    and not history[0].get("interrupted")
                    and abs((now - parse_stamp(history[0]["ended_at"])).total_seconds())
                    < RETRY_WAIT_S
                ):
                    continue
                command = tuple(policies[folder]["command"]) if folder in policies else ()
                result.append((card, action, DispatchContext(digest(source), folder, command)))
            return result

    async def tick(self) -> None:
        vault = await asyncio.to_thread(self.active)
        before = self.stops()
        if self.landing is None or self.landing.done():
            pending = await asyncio.to_thread(self.publisher.pending, vault)
            self.monitor.intersection_update(pending)
            if pending and not self.closing and self.stops() == before:
                run_id = pending[self.cursor % len(pending)]
                self.cursor += 1
                self.monitor.discard(run_id)
                self.landing = asyncio.create_task(self.settle_landing(run_id))
        if self.closing:
            return
        closings = await self.closings(vault)
        if self.stops() != before:
            return
        # Only a successful claim consumes an account's probe. A live hold on an
        # observed plan or Stop all has precedence even inside this scope.
        # A snapshot: a send that outlives this pass must still pass its own checks.
        with FIRST_CARD.set(frozenset(self.probed)):
            await self.work(vault, before, closings)

    async def work(self, vault: str, before: int, closings: list[tuple[str, str, int]]) -> None:
        if await asyncio.to_thread(self.held, None):
            self._show_waiting(vault, ())
            return
        for run, ref, number in closings:
            if (
                self.closing
                or not await asyncio.to_thread(self._may_work, vault)
                or self.stops() != before
                or await asyncio.to_thread(self.active) != vault
            ):
                return
            try:
                if await self.finish(vault, run, ref, number):
                    self.wake()
                    return
            except AuthorGone:
                await self._end_closing(vault, run)
            except Exception as error:
                log.warning("Card completion deferred: %s", type(error).__name__)
        await self.start_one(vault, before)

    async def start_one(self, vault: str, before: int) -> None:
        waiting: list[tuple[str, str]] = []
        try:
            plans = await asyncio.to_thread(self.plans, vault, waiting)
        except Exception:
            waiting.clear()
            raise
        finally:
            self._show_waiting(vault, tuple(waiting))
        for card, action, context in plans:
            if (
                self.closing
                or self.stops() != before
                or await asyncio.to_thread(self.active) != vault
            ):
                return
            try:
                if await self.dispatch(vault, card, action, context, before):
                    return
            except (
                CardRunError,
                CodeError,
                ProfileError,
                DraftError,
                CommandError,
                CommandDispatchRejected,
            ):
                continue  # a raced or ineligible card must not starve the next one

    def _current(
        self, vault: str, card: Card, action: Action, context: DispatchContext, run_id: str
    ) -> bool:
        """A claim cannot authorize a stale assignment after a wait in the queue."""
        if self.active() != vault:
            return False
        try:
            if action.kind in ("check", "fix"):
                repair = action.key if action.kind == "fix" else None
                self.line.admit_review(vault, card.ref, action.bot["bot_id"], repair=repair)
            elif context.project:
                self.line.require_auto(context.project, action.bot["bot_id"])
            else:
                self.line.require_auto_vault(vault, action.bot["bot_id"])
            if context.project and action.kind == "check":
                policies = proof_commands(self.settings.read().effective["bots.proof_commands"])
                command = policies.get(context.project, {}).get("command", ())
                if tuple(command) != context.command:
                    return False
            source = self.reader.read(vault, card.ref).source
            if digest(source) != context.content_digest:
                return False
            listing = None
            if (action.kind in ("start", "retry") or action.issue == "waits_dead") and waits(
                source
            ):
                # A prerequisite may have reopened without changing the waiting card.
                listing = read_kanban(self.reader, vault, self.reader.scan(vault))
                if not listing.complete:
                    return False
            with self.store._connection() as db:
                if listing:
                    current = dependencies(
                        db,
                        self.reader,
                        vault,
                        source,
                        {c.ref: c for c in listing.cards},
                        listing.unread,
                    )
                    if current != ("dead" if action.issue == "waits_dead" else "met"):
                        return False
                if not db.execute(
                    "SELECT 1 FROM card_runs WHERE run_id=? AND state='live' "
                    "AND owner_stopped IS NULL",
                    (run_id,),
                ).fetchone():
                    return False
                if context.project:
                    row = db.execute(
                        "SELECT slug FROM projects WHERE workspace_id=?", (context.project,)
                    ).fetchone()
                    if not row or "project/" + row[0] not in card.tags:
                        return False
            return True
        except CodeError, VaultError:
            return False

    async def dispatch(
        self, vault: str, card: Card, action: Action, context: DispatchContext, before: int
    ) -> bool:
        """True after a submission. A preparation failure leaves room for the next card."""
        bot, kind, key = action.bot, action.kind, action.key
        bot_id, ref = bot["bot_id"], card.ref
        session = str(uuid.uuid4())
        if kind in ("check", "fix"):
            repair = key if kind == "fix" else None
            await asyncio.to_thread(self.line.admit_review, vault, ref, bot_id, repair=repair)
            row = await self.claim(
                bot_id,
                {
                    "session_id": session,
                    "ref": ref,
                    "kind": kind,
                    "review_key": key,
                    "thread_id": None,
                },
            )
            if row["replayed"]:
                return False
        else:
            if key:
                session = keyed_session(vault, ref, key)
            if kind in ("chief", "ops") and key:
                row = await self.line.hand_to_ops(
                    vault, ref, bot_id, session, key, chief=kind == "chief"
                )
            else:
                row = await self.line.start(
                    vault, ref, bot_id, session, auto=True, start_key=key, retry=kind == "retry"
                )
        submitted = False
        draft = None
        try:
            if self.closing or self.stops() != before:
                return False
            if kind == "fix":
                await self.line.repair_copy(vault, ref, bot_id, session)
            result = await self.prepare(
                bot["profile_id"],
                {
                    "command_id": session,
                    "session_id": session,
                    "workspace_id": vault,
                    "bot_id": bot_id,
                    "expected_profile_revision": bot["profile"]["revision"],
                },
            )
            if (
                result.get("session_id") != session
                or not result.get("launchable")
                or result["draft"]["text"]
                or result["draft"].get("attachments")
                or result["draft"].get("parts")
                or self.stops() != before
                or self.closing
                or await asyncio.to_thread(self.held, bot_id)
                or await asyncio.to_thread(self.active) != vault
            ):
                return False
            draft = await asyncio.to_thread(
                self.drafts.save,
                session,
                result["draft"]["revision"],
                TurnInput(message(action, ref, context.command)),
            )
            if self.closing or self.stops() != before or await asyncio.to_thread(self.held, bot_id):
                return False
            await self.commands.submit(
                CommandInput(row["run_id"], session, result["generation"], draft.revision),
                admitted=lambda: not self.closing and self.stops() == before,
                revalidate=lambda _: self._current(vault, card, action, context, row["run_id"]),
            )
            submitted = True
        finally:
            # A cancelled waiter can leave a send committed. The watch and its
            # claim timer own uncertain sends, including during shutdown.
            task = asyncio.current_task()
            if not submitted and not (task and task.cancelling()):
                await self.line.abandon(vault, ref, session, row["run_id"])
                self.notify(vault)
            # Background sends have no open editor to consume this draft.
            # Without this, one hundred turns exhaust the nonempty draft quota.
            if draft is not None and not (task and task.cancelling()):
                with contextlib.suppress(DraftError):
                    await asyncio.to_thread(clear_prompt, self.drafts, session, draft.revision)
        if (account := await asyncio.to_thread(self.account, bot_id)) is not None:
            self.probed.add(account)
        self.wake()
        return True
