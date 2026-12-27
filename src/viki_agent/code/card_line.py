"""Start and release of a Kanban code card's Bot worktree (`CardLine`).

Start, window token only: the owner's click, or the window's automatic first start, on a
code card in `todo` (or the owner's Resume of a stopped one in `working`), claims a task run for
a fresh session and makes or reuses the card's one Bot copy, which the
Engineer's task thread then runs in. Every refusal comes before the claim, in this order: the
body (`invalid_body`); the vault is registered, persistent, and ordinary or protected
(`vault_not_ordinary`);
the card is a code card of one recorded project or a plain card (`kanban.work_card`'s codes) in
`todo` or `working` (`card_changed`); the Bot is one of this vault's, any one (`invalid_input`);
the Bot's profile can start a chat now (`bind_launch`'s code, such as `model_unlisted`; unbound: not
asked); that project's folder is a registered, trusted (`ordinary`) and persistent code folder
(`untrusted`); a copy the card already has is not released (`card_cleaning`: its earlier
worktree is still being cleaned up), is of that folder (`card_changed`), is not `kept`
(`card_worktree_stuck`: a failed add left its folder, which the owner removes in Projects) and is
ready (`failed`). A released copy whose worktree row is still `ready` in that folder with its
tree on disk (kept for its open pull request, not yet settled) is no refusal: the claim's write
binds it again to this session (`SessionStore.rebind_card_copy`; `card_busy` while a session
of the card is live, `card_cleaning` when it no longer qualifies), so the reopened card goes on
on its branch and pull request. The one write before the claim: a bound copy whose worktree row
is `removed` or missing (the owner removed it) is released (`card_busy` while a session of the
card is live) and, with no tree to settle, settled `former` at once, so Start makes a fresh copy
(`card_cleaning` when it cannot be settled at once).
Then `card_claims.claim_task` claims the session (`card_held`, `main_chat`, `invalid_input`,
`not_found`; a replay reopens its run unless another live run holds the card); then the card's
bound copy is reused, rechecked as above, or `BotCode.make_card` makes it (refused under
`bot_code`'s codes, `failed` for any other). Any failure after the claim ends the claim, so a
refused or failed Start leaves no live run. Once it holds, the card-run watch tracks the claimed
run, which ends unless its session starts a turn in time.

An automatic Start (`auto`) adds its refusals to the owner's, after the folder's trust: the card
reads `todo` (`card_changed`); the card's project is in `bots.auto_projects`, the settings read
and are not read-only, and the project is still a trusted (`ordinary`), persistent code folder
(`auto_off`); the bound hold (`bind_hold`: Stop all, the plan pause) does not hold starts, an
unbound or failing hold holding them (`auto_held`); the card was never started (`card_started`:
it has a `card_runs` row other than a Bot-thread run, or a `worktree_cards` link other than one
to a copy bound to a session that has no `card_runs` row and was never prepared, as a given-back
claim leaves it). In the claim's
write, before `card_claims.claim_task`, the never-started check is made again and fewer than
`MAX_AUTO_CARDS` other cards started by themselves have a live run, of any kind (`auto_full`); the
card is then remembered as started by itself in that same write once the claim holds (a refused
claim leaves the holder's memory alone), so concurrent automatic Starts never pass the cap, and
forgotten if the Start fails. After the copy, outside any transaction, the
hold and the Stop-all count (`bind_hold`'s `stops`, read before admission) are read again: if
either moved, the Start fails `auto_held` and its claim ends, its copy and link kept, so the card
waits for the owner's Start. A failed automatic Start whose card has no link takes its claim back
instead (its live task run is deleted, in one write that checks the link), so the card still reads
never started; one with a link ends its claim as the owner's does. The same session may replay its
own live automatic claim (a lost answer): the never-started check passes only when the card's one
run is that session's live task run, remembered as started by itself, and every link is to a copy
bound to that session. A replay that fails, in its admission or after, takes nothing back (the
Start it replays owns the claim, its run and the memory), and answers `card_busy` while that
session's task run of the card is live, whatever its own refusal (the Start it replays may still
be making the copy); once that run has ended, its own refusal stands. The memory (`auto_cards`,
at most `MAX_AUTO_REMEMBERED`; past that the oldest card with no live run is dropped, or the
oldest when every one has) lives until the app stops; the owner's successful Start of a card
forgets it. `stop_auto` stops, for every remembered
card, the session holding its live task, check or fix run (a check or fix runs in its own
session, not the remembered one): the turn it runs, and the agents or commands it left running;
`observe` interrupts the first turn of a card
started by itself, and of a check or fix run on one (`note_claim`), when a Stop all ran since its
Start or claim was admitted (a Stop all that came before that turn had begun found nothing to
interrupt).

A plain card, one with a status and no `project/` tag, is started the same way in the vault with
no copy: the admission reads it as `kanban.work_card` does, and its Start answers a null
`worktree_id` and `branch` with `made` false. A `worktree_cards` link of the card, in any copy
state, refuses `card_changed`, after the automatic rules. An automatic Start of a plain card needs
the vault not in `bots.manual_vaults` instead of the project switch, read from settings that read
and are not read-only (`auto_vault_off`). It needs the owner's approval (`auto_unapproved`) before
the history check, including for hand-offs and retries. The owner's Start records the approval
in the same write as the claim. The hold, the first-start rule, the cap of
`MAX_AUTO_CARDS` shared with code cards and the claim's give-back are the code card's.

The dry run (`check`) answers Start's first refusal before the claim, owner's or automatic, by the
same admission with no write: a bound copy whose worktree row is `removed` or missing reads as no
copy rather than being released, no replay passes, then an automatic one is `auto_full` at the
cap and either is `card_held` while a live run holds the card. It claims, copies, links and
remembers nothing.

The give-back (`unclaim`), when a claimed session's chat did not open: in one write, the card's
task, check or fix run is deleted only while it is live and the session was never prepared (no
`session_profile_bindings` row). An automatic Start by that session is forgotten. Its copy and
link stay for the next Start. A prepared session's
run is kept and ends through the card-run watch, so it still counts as a start; so does a run the
watch already ended (its chat never turned), which a late give-back leaves as the card's start
record.

Release, after the owner's Approve or Cancel of the card, reads the card (`kanban.code_card`'s
codes) and refuses `card_changed` unless it reads `done` or `cancelled`, then releases the
card's bound copy (`SessionStore.release_card`; `card_busy` while a run of the card is live or
a session that reaches its copy has a live process), then nudges the release sweep
(`copies_released`), whose rules settle the copy: removed once proven merged, kept while its
pull request is open, else archived with its branch kept. A release refused `card_busy` is
remembered in memory (at most `MAX_PENDING_RELEASES`, the oldest dropped) and retried once each
time the card-run watch writes the end of a task, check or fix run of that card (`run_ended`)
while the card still reads `done` or `cancelled` (else it is forgotten and the copy stays bound):
a success forgets it, another `card_busy` keeps it. At launch, after the card runs are
reconciled, `release_finished` releases the bound copy of every card that reads `done` or
`cancelled` (read as `kanban.code_card` reads it); a card it cannot read stays bound. Once the
Kanban watch sees a vault's `kanban/` folder settle after a change (a pause longer than Kanban's
Undo) it does the same for that vault, holding a card whose run is still live for `run_ended`.

A keyed automatic Start (`start_key`, `auto` only) hands a card that already ran to the next Bot:
its session id is `keyed_session(vault id, ref, start_key)`, so each key starts the card once. In
place of the never-started rule it refuses `card_started` while a `card_runs` row or a
`session_profile_bindings` row holds that session, except a replay (the same session, remembered
as started by itself, its run this card's live task run, never prepared), and `auto_budget` once
the card has `MAX_CARD_STARTS` task runs of other sessions; the owner's Start has no budget. An
automatic Start of a code card whose copy belongs to another Bot is `card_seat`, keyed or not,
before the copy is reused; the card waits for the owner's Start.

A retry (`retry`, keyed `auto` only: the window's automatic second try of a stopped card, whose key
is the retry key) is a keyed automatic Start of a card in `todo` or `working`, with `_require_retry`
in place of the start rule, in the admission and again in the claim's write. The card's newest run
that is not a Bot-thread run decides: none is `card_changed`; a live one is `card_held`, unless it
is that session's own live task run, remembered as started by itself and never prepared (a replay);
one that ended after a turn its owner stopped (its session's newest `bot_episodes` row reads
`cancelled`, `card_runs.owner_stopped`) is `owner_stopped`, final, also after a restart; one that
ended less than `RETRY_WAIT_S` before now is `retry_early`. Then a `card_runs` row or a
`session_profile_bindings` row that holds the key's session is `retry_used`, again except a replay;
then the keyed start's `auto_budget`. If a hold lands after a fresh retry claim, `unclaim` frees
its unused key even when the card has a copy. The dry run (`check`) takes no `retry`.

A delivery to Ops (`hand_to_ops`: the window's automatic hand-off of a troubled card to the Ops
Bot) claims a task run for the session `keyed_session(vault id, ref, ops key)` (any other session
is `invalid_body`) of a card in any status, and makes no copy. Before the claim: the vault
(`vault_not_ordinary`) and the Bot (`invalid_input`, then the launch check's code), as a Start's;
then the scope by `kanban.work_card`'s read of the card: a code card needs its project in
`bots.auto_projects` as an automatic Start does, a plain card or one that cannot be read
(`card_not_found`) needs the vault out of `bots.manual_vaults`, `vault_unavailable` is refused as
it is and any other read code is `auto_off`; the bound hold is `auto_held`. In the claim's write,
Ops needs the owner's approval unless the run reaches a bound project copy. Then
a replay of its own live claim (a retry's) passes every cap; otherwise `owner_stopped` when the
card's newest non-thread run of a Bot other than the caller (so Ops's own runs do not mask it)
ended after a turn its owner stopped, then `ops_given` while a
`card_runs` row or a `session_profile_bindings` row holds the key's session, `ops_busy` while the
Bot has a live task run, `ops_capped` once it has `MAX_OPS_RUNS_DAY` task runs started less than
`OPS_DAY_S` before now, and `auto_full` as an automatic Start's. There is no `MAX_CARD_STARTS`
budget. The card is remembered as started by itself, so `stop_auto` stops the run. When the
hold or the Stop-all count moved since the admission, the delivery fails `auto_held` and, if its
claim was fresh, forgets the card and gives the claim back as `unclaim` does, whether or not the
card has a link, else ends it; a replay that fails takes nothing back, as an automatic Start's.
The claimed run is tracked like a Start's.

A store failure is `unavailable`. Errors carry codes only (`CodeError`), never a path, ref,
branch or id.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import sqlite3
import threading
import uuid
from collections.abc import Awaitable, Callable, Collection, Mapping
from datetime import timedelta
from pathlib import Path
from typing import Any

from viki_agent.app.settings import (
    SettingsError,
    SettingsService,
    auto_project_ids,
    vault_switched_off,
)
from viki_agent.automation.card_body import proof_key
from viki_agent.automation.kanban import CodeCard, PlainCard, card_key, code_card, work_card
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.code import bot_code
from viki_agent.code.bot_code import BotCode
from viki_agent.code.code_files import CodeError
from viki_agent.conversations.command_runtime import storage_call
from viki_agent.domain import CARD_VAULT_POLICIES
from viki_agent.drivers.base import StartError
from viki_agent.messaging import card_claims, card_runs
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.messaging.card_runs import MAX_CARD_STARTS
from viki_agent.storage import BotCodeCopyRow, SessionStore, StateError, WorktreeCardRow
from viki_agent.vaults.vault import VaultError, VaultService
from viki_agent.workspaces import WorkspaceError, WorkspaceService

_LOGGER = logging.getLogger(__name__)

MSG_CARD_CLEANING = "This card's earlier worktree is still being cleaned up."
MSG_CARD_WORKTREE_STUCK = (
    "This card's worktree couldn't be made. Remove it in Projects, then Start again."
)
_STARTABLE = frozenset({"todo", "working"})
_FINISHED = frozenset({"done", "cancelled"})  # the Kanban statuses whose copy launch releases
MAX_PENDING_RELEASES = 64
MAX_AUTO_CARDS = 2
MAX_AUTO_REMEMBERED = 64
RETRY_WAIT_S = 60  # seconds a card's last run must have ended before its retry (`retry_early`)
MAX_OPS_RUNS_DAY = 6  # task runs an Ops Bot may start within `OPS_DAY_S` (`ops_capped`)
OPS_DAY_S = 86_400
_START_KEY = re.compile("[0-9a-f]{64}")
_MADE_CODES = {message: code for code, message in bot_code._MESSAGES.items()}


def card_auto_approved(
    connection: sqlite3.Connection, vault_id: str, key: str, *, copy_at: str | None = None
) -> bool:
    """Whether an automatic run has the owner's approval. Ops, check and fix make no copy.
    They can continue project work in a copy already bound when their run starts (`copy_at`)."""
    approval = connection.execute(
        "SELECT 1 FROM card_approvals WHERE workspace_id=? AND card_key=?", (vault_id, key)
    ).fetchone()
    if approval is not None:
        return True
    if copy_at is None:
        return False
    copy = connection.execute(
        "SELECT 1 FROM worktree_cards l JOIN bot_code_copies c ON c.worktree_id=l.worktree_id "
        "WHERE l.vault_id=? AND l.card_key=? AND c.state='bound' AND l.linked_at<=?",
        (vault_id, key, copy_at),
    ).fetchone()
    if copy is not None:
        return True
    # The claim of the server's own repair after a rollback. Its new copy is made before launch
    # (`CardLine.repair_copy`), so it never runs in the vault.
    repair = connection.execute(
        "SELECT review_key FROM card_runs WHERE workspace_id=? AND card_key=? AND kind='fix' "
        "AND state='live' AND auto_kind='fix'",
        (vault_id, key),
    ).fetchone()
    return repair is not None and rolled_back(connection, vault_id, key, repair[0])


def rolled_back(
    connection: sqlite3.Connection, vault_id: str, key: str, review_key: str | None
) -> bool:
    """Whether this check's merge was undone and its copy retired, so its repair gets a new one."""
    found = connection.execute(
        "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? AND review_key=? "
        "AND kind='check' AND landing='reverted' AND restored_oid IS NOT NULL "
        "AND interrupted IS NULL",
        (vault_id, key, review_key),
    ).fetchone()
    return found is not None


class CardLine:
    """A code card's Start and Release. `reader` reads the card; `watch` tracks the claimed
    run; `live(session_id)` says whether a session's process is live, asked by Release in a
    worker thread inside the store's write transaction, so it reads only memory, never the
    store; `copies_released` nudges the release sweep, on the loop; `now` stamps the claim.
    `settings` reads `bots.auto_projects` (a plain card: `bots.manual_vaults`) for an automatic
    Start (unwired: `auto_off`, a plain card's `auto_vault_off`);
    `interrupt(session_id)` stops a session's work for `stop_auto` and says whether it stopped
    any (unwired: none)."""

    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        reader: VaultService,
        code: BotCode,
        watch: CardRunWatch,
        *,
        live: Callable[[str], bool],
        copies_released: Callable[[], None],
        now: Callable[[], str],
        settings: SettingsService | None = None,
        interrupt: Callable[[str], Awaitable[bool]] | None = None,
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._reader = reader
        self._code = code
        self._watch = watch
        self._live = live
        self._copies_released = copies_released
        self._now = now
        self._settings = settings
        self._interrupt = interrupt
        self._held: Callable[[str | None, str | None], bool] | None = None
        self._landing_held: Callable[[], bool] | None = None
        self._stops: Callable[[], int] | None = None
        self._launch: Callable[[str], str | None] | None = None
        # Releases refused `card_busy`, by (vault id, card key), oldest first: the ref.
        self._pending: dict[tuple[str, str], str] = {}
        # Cards started by themselves, by (vault id, card key), oldest first: the session.
        # Written in the claim's worker thread, read on the loop: under `_auto_lock`.
        self._auto: dict[tuple[str, str], str] = {}
        # Cards of `_auto` whose session has not started its first turn: the Stop-all count
        # their Start was admitted with (`observe`). Under `_auto_lock`, a subset of `_auto`.
        self._first: dict[tuple[str, str], int] = {}
        # Check and fix sessions that have not started their first turn, oldest first: the card
        # and the Stop-all count their claim was admitted with. Under `_auto_lock`.
        self._claims: dict[str, tuple[tuple[str, str], int]] = {}
        # Author main chats are shared with the owner. Hold a command id only
        # from admission inside the actor's send lock through this one turn.
        self._completions: dict[str, tuple[str, int, bool]] = {}
        self._stopped_completions: dict[str, None] = {}  # commands whose turn was stopped
        self._auto_lock = threading.Lock()
        self._tasks: set[asyncio.Task[bool]] = set()  # first turns being interrupted

    def bind_hold(
        self,
        held: Callable[[str | None, str | None], bool],
        stops: Callable[[], int],
        landing_held: Callable[[], bool] | None = None,
    ) -> None:
        """Bind whether automatic Starts in a project (None: the vault) and of a Bot are held now
        (Stop all, the plan pause of the account they run on), how many Stop alls ran since
        launch, and whether landings are held (Stop all alone)."""
        self._held = held
        self._landing_held = landing_held
        self._stops = stops

    def bind_launch(self, check: Callable[[str], str | None]) -> None:
        """Bind whether a Bot's profile can start a chat now: `check(bot_id)` is None when it
        can, else the code Start refuses with. Asked in a worker thread, after the Bot check."""
        self._launch = check

    def auto_cards(self) -> frozenset[tuple[str, str]]:
        """The (vault id, card key) of every card remembered as started by itself."""
        with self._auto_lock:
            return frozenset(self._auto)

    def begin_completion(self, session: str, command: str, count: int) -> bool:
        """Idempotent for the checks before and after command acceptance."""
        with self._auto_lock:
            current = self._completions.setdefault(session, (command, count, False))
            return current == (command, count, False)

    def end_completion(self, session: str, command: str) -> None:
        with self._auto_lock:
            current = self._completions.get(session)
            if current and current[0] == command:
                del self._completions[session]

    def completing(self, session: str, command: str | None = None) -> bool:
        with self._auto_lock:
            current = self._completions.get(session)
            return bool(current and (command is None or current[0] == command))

    def finishing(self, command: str) -> bool:
        """Whether this command's turn is queued or running."""
        with self._auto_lock:
            return any(current[0] == command for current in self._completions.values())

    def completion_stopped(self, command: str) -> bool:
        """Whether the owner or Stop all stopped this command's turn since launch."""
        with self._auto_lock:
            return command in self._stopped_completions

    def finishing_count(self) -> int:
        with self._auto_lock:
            return len(self._completions)

    async def stop_auto(self) -> int:
        """Stop, for every card started by itself, the session that holds its live task,
        check or fix run (the Engineer's task session, or the Verifier's or fixer's own): how
        many had work and were stopped. Logs instead of raising."""
        with self._auto_lock:
            remembered = set(self._auto)
            commands = {
                sid: command for sid, (command, _, started) in self._completions.items() if started
            }
        work: dict[str, str | None] = {**commands}
        if remembered:
            try:
                live = await asyncio.to_thread(self._live_work)
            except Exception as exc:
                _LOGGER.warning("card auto starts not stopped: %s", type(exc).__name__)
            else:
                for card, session in live.items():
                    if card in remembered:
                        work.setdefault(session, None)
        return sum(await asyncio.gather(*(self._stop(sid, cmd) for sid, cmd in work.items())))

    def note_claim(self, vault_id: str, ref: str, session_id: str, admitted: int) -> None:
        """Note a check or fix run just claimed for `session_id`, with the Stop-all count read
        before its claim was admitted, until its first turn (`observe`)."""
        with self._auto_lock:
            while len(self._claims) >= MAX_AUTO_REMEMBERED:
                del self._claims[next(iter(self._claims))]
            self._claims[session_id] = ((vault_id, card_key(vault_id, ref)), admitted)

    def admit_review(
        self, vault_id: str, ref: str, bot_id: str, *, repair: str | None = None
    ) -> None:
        """Before an automatic check or fix: the switches, then the owner's approval
        (`auto_unapproved`). `repair` is a fix's review key, which may follow a rollback. That
        fix needs a new copy, which only the project's switch allows (`repair_copy`)."""
        key = card_key(vault_id, ref)
        with self._store._connection() as db:
            undone = repair is not None and rolled_back(db, vault_id, key, repair)
        if undone:
            self._admit_ops(vault_id, ref, bot_id)
            return
        self._admit_review(vault_id, ref, bot_id)
        with self._store._connection() as db:
            if not card_auto_approved(db, vault_id, key, copy_at=self._now()):
                raise CodeError("auto_unapproved")

    def _admit_review(self, vault_id: str, ref: str, bot_id: str) -> None:
        """A manual Start includes its own proof and bounded repairs, never a landing."""
        try:
            self._admit_ops(vault_id, ref, bot_id)
            return
        except CodeError as exc:
            if exc.code not in ("auto_off", "auto_vault_off"):
                raise
        key = card_key(vault_id, ref)
        with self._store._connection() as db:
            task = db.execute(
                "SELECT auto_kind,proof_key,state FROM card_runs WHERE workspace_id=? "
                "AND card_key=? AND kind='task' ORDER BY rowid DESC LIMIT 1",
                (vault_id, key),
            ).fetchone()
        if not task or task[0] or not task[1] or task[2] != "ended" or self._settings is None:
            raise CodeError("auto_off")
        if self._settings.read().document.read_only:
            raise CodeError("auto_off")
        projects = {p["slug"]: p["workspace_id"] for p in self._store.list_projects()}
        card = work_card(self._reader, vault_id, ref, projects)
        copy = self._store.card_copy(vault_id, key)
        if isinstance(card, CodeCard):
            folder_id = projects[card.slug]
            if not copy:
                raise CodeError("card_changed")
            self._usable(copy, folder_id)
            try:
                folder = self._workspaces.get(folder_id, kind="code")
            except WorkspaceError:
                raise CodeError("untrusted") from None
            if folder.policy != "ordinary" or not folder.persistent:
                raise CodeError("untrusted")
        elif not isinstance(card, PlainCard) or copy is not None:
            raise CodeError("card_changed")
        self._require_unheld(bot_id)

    def follow_review(self, vault_id: str, ref: str, session_id: str, admitted: int) -> None:
        """Cover automatic checks and repairs even after a restart or a manual task."""
        card = vault_id, card_key(vault_id, ref)
        self._remember(card, session_id)
        self._await_first_turn(card, session_id, admitted)

    def observe(self, session_id: str, envelope: Mapping[str, Any]) -> None:
        """The session observer's envelope, on the loop: the first `turn.started` of a card
        started by itself, or of a check or fix run on one, is interrupted (`interrupt`, in a
        task) when a Stop all ran since its Start or claim was admitted, as a Stop all after that
        answer found no turn to stop yet. Later turns are left alone."""
        event = envelope.get("type")
        if event in ("turn.done", "session.closed"):
            data = envelope.get("data") or {}
            stopped = data.get("status") == "cancelled" or data.get("reason") == "requested"
            with self._auto_lock:
                ended = self._completions.pop(session_id, None)
                if ended and stopped:
                    if len(self._stopped_completions) >= MAX_AUTO_REMEMBERED:
                        del self._stopped_completions[next(iter(self._stopped_completions))]
                    self._stopped_completions[ended[0]] = None
        if event != "turn.started":
            return
        command = None
        with self._auto_lock:
            card, claimed = self._claims.pop(session_id, (None, 0))
            completion = self._completions.get(session_id)
            if completion:
                command, admitted, _ = completion
                self._completions[session_id] = (command, admitted, True)
            elif card is not None:
                if card not in self._auto:  # as in `stop_auto`: only cards started by themselves
                    return
                admitted = claimed
            else:
                card = next((card for card, own in self._auto.items() if own == session_id), None)
                if card is None or card not in self._first:
                    return
                admitted = self._first.pop(card)
        if self._stop_count() == admitted:
            return
        task = asyncio.get_running_loop().create_task(self._stop(session_id, command))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _stop(self, session_id: str, command: str | None = None) -> bool:
        """Whether `interrupt` stopped work of that session; logs instead of raising. With
        `command`, only while that command's turn runs: the owner may have started another."""
        if command and not self.completing(session_id, command):
            return False
        interrupt = self._interrupt
        if interrupt is None:
            _LOGGER.warning("card auto start not stopped: no interrupt")
            return False
        try:
            return await interrupt(session_id)
        except Exception as exc:
            _LOGGER.warning("card auto start not stopped: %s", type(exc).__name__)
            return False

    async def start(
        self,
        vault_id: str,
        ref: str,
        bot_id: str,
        session_id: str,
        *,
        auto: bool = False,
        start_key: str | None = None,
        retry: bool = False,
        wake: bool = False,
    ) -> dict[str, Any]:
        """Claim `session_id` for the card's task run and give it the card's copy:
        `{run_id, worktree_id, branch, made}`, `made` false when the copy was reused; a plain
        card (no `project/` tag) gets no copy: `worktree_id` and `branch` are None and `made` is
        false. `auto`: the window's automatic start, admitted by its own rules (module
        docstring). `start_key` (`auto` only, 64 lowercase hex digits): a hand-off's key, whose
        session id must be `keyed_session(vault_id, ref, start_key)`, allowed once per key and at
        most `MAX_CARD_STARTS` task runs per card; any other shape is `invalid_body`. `retry`
        (with `auto` and `start_key`, else `invalid_body`): `start_key` is the retry key, and the
        card may read `working` as well as `todo`; its extra refusals are `retry_early` and
        `retry_used` (module docstring)."""
        _require_body(vault_id, ref, bot_id, session_id, auto, start_key, retry)
        if wake and auto:
            raise CodeError("invalid_body")
        key = card_key(vault_id, ref)
        admitted = self._stop_count() if auto else None
        # A replay of this session's earlier automatic Start: that Start owns the claim.
        replaying = auto and self._remembered_by((vault_id, key), session_id)
        try:
            folder_id, rebind = await _off_loop(
                self._admit, vault_id, ref, bot_id, key, session_id if auto else None,
                start_key, retry,
            )  # fmt: skip
        except CodeError:
            if replaying:
                await self._busy_while_live(vault_id, key, session_id)
            raise
        held: list[tuple[str, bool]] = []  # the committed claim: its run, whether replayed
        try:
            await _stored(
                lambda: self._claim(
                    bot_id,
                    session_id,
                    ref,
                    (vault_id, key, rebind),
                    project_start=folder_id is not None,
                    wake=wake,
                    auto=auto,
                    start_key=start_key,
                    retry=retry,
                ),
                held.append,
            )
            row: Mapping[str, str | None] = {"worktree_id": None, "branch": None}
            made = False
            if folder_id is not None:  # a plain card has no copy
                row, made = await self._copy(
                    bot_id, session_id,
                    WorktreeCardRow(vault_id=vault_id, card_ref=ref, card_key=key), folder_id, auto,
                )  # fmt: skip
            # A Stop all or the plan pause that landed since the admission holds it still.
            if auto and not await asyncio.to_thread(self._still_admitted, admitted, bot_id):
                raise CodeError("auto_held")
        except Exception as exc:
            if auto and (held[0][1] if held else replaying):
                # The Start it replays owns the claim, its run and the memory: none goes back.
                await self._busy_while_live(vault_id, key, session_id)
                raise
            if auto:
                self._forget((vault_id, key), session_id)
            if held and retry and isinstance(exc, CodeError) and exc.code == "auto_held":
                await self._give_back(vault_id, ref, session_id, held[0][0])
            elif held and not (auto and await self._drop(held[0][0], session_id, vault_id, key)):
                await self._end(held[0][0])
            raise
        except BaseException:
            if auto and (held[0][1] if held else replaying):
                raise
            if auto:
                self._forget((vault_id, key), session_id)
            if held:
                await self._end(held[0][0])
            raise
        if not auto:
            self._forget((vault_id, key))  # the owner's Start: no longer started by itself
        elif admitted is not None:
            self._await_first_turn((vault_id, key), session_id, admitted)
        self._watch.track(
            session_id, run_id=held[0][0], workspace_id=vault_id, kind="task", claimed=True
        )
        return {
            "run_id": held[0][0],
            "worktree_id": row["worktree_id"],
            "branch": row["branch"],
            "made": made,
        }

    async def hand_to_ops(
        self,
        vault_id: str,
        ref: str,
        bot_id: str,
        session_id: str,
        ops_key: str,
        *,
        chief: bool = False,
    ) -> dict[str, str]:
        """Claim `session_id` for the Ops Bot's task run of a troubled card: `{run_id}`. The
        session id must be `keyed_session(vault_id, ref, ops_key)` (`ops_key`: 64 lowercase hex
        digits), else `invalid_body`. The refusals are in the module docstring; the card may read
        any status and is given no copy."""
        _require_body(vault_id, ref, bot_id, session_id, True, ops_key)
        key = card_key(vault_id, ref)
        admitted = self._stop_count()
        replaying = self._remembered_by((vault_id, key), session_id)
        try:
            await _off_loop(self._admit_ops, vault_id, ref, bot_id)
        except CodeError:
            if replaying:
                await self._busy_while_live(vault_id, key, session_id)
            raise
        held: list[tuple[str, bool]] = []  # the committed claim: its run, whether replayed
        try:
            await _stored(
                lambda: self._claim(
                    bot_id,
                    session_id,
                    ref,
                    (vault_id, key, None),
                    project_start=False,
                    auto=True,
                    start_key=ops_key,
                    ops=True,
                    chief=chief,
                ),
                held.append,
            )
            # A Stop all or the plan pause that landed since the admission holds it still.
            if not await asyncio.to_thread(self._still_admitted, admitted, bot_id):
                raise CodeError("auto_held")
        except BaseException as failure:
            if held[0][1] if held else replaying:
                # The delivery it replays owns the claim, its run and the memory: none goes back.
                if isinstance(failure, Exception):
                    await self._busy_while_live(vault_id, key, session_id)
                raise
            self._forget((vault_id, key), session_id)
            if held:
                await self._give_back(vault_id, ref, session_id, held[0][0])
            raise
        if admitted is not None:
            self._await_first_turn((vault_id, key), session_id, admitted)
        self._watch.track(
            session_id, run_id=held[0][0], workspace_id=vault_id, kind="task", claimed=True
        )
        return {"run_id": held[0][0]}

    async def check(
        self,
        vault_id: str,
        ref: str,
        bot_id: str,
        *,
        auto: bool = False,
        start_key: str | None = None,
    ) -> None:
        """Start's first refusal before the claim, as `CodeError`, with no write (module
        docstring); returns when Start would claim. `auto`: an automatic Start's; `start_key`:
        a keyed one's (`auto` only, else `invalid_body`)."""
        _require_ref(vault_id, ref)
        if not _canonical_uuid(bot_id) or (
            start_key is not None and not (auto and _key(start_key))
        ):
            raise CodeError("invalid_body")
        await _off_loop(self._check, vault_id, ref, bot_id, auto, start_key)

    async def unclaim(self, vault_id: str, ref: str, session_id: str) -> bool:
        """Whether a live task, check or fix claim was given back before session preparation."""
        _require_ref(vault_id, ref)
        if not _canonical_uuid(session_id):
            raise CodeError("invalid_body")
        key = card_key(vault_id, ref)

        def delete() -> bool:
            with self._store._connection(write=True) as connection:
                return (
                    connection.execute(
                        "DELETE FROM card_runs WHERE workspace_id=? AND card_key=? "
                        "AND session_id=? AND kind IN ('task','check','fix') "
                        "AND state='live' AND NOT EXISTS "
                        "(SELECT 1 FROM session_profile_bindings WHERE session_id=?)",
                        (vault_id, key, session_id, session_id),
                    ).rowcount
                    == 1
                )

        try:
            deleted = await storage_call(delete)
        except StateError:
            raise CodeError("unavailable") from None
        if deleted:
            self._forget((vault_id, key), session_id)
        return deleted

    async def abandon(self, vault_id: str, ref: str, session_id: str, run_id: str) -> None:
        """Release an automatic claim if its preparation stopped before any submit."""
        key = card_key(vault_id, ref)

        def end() -> bool:
            with self._store._connection(write=True) as db:
                params = (run_id, session_id, vault_id, key)
                match = (
                    "WHERE run_id=? AND session_id=? AND workspace_id=? AND card_key=? "
                    "AND state='live' AND auto_kind IS NOT NULL"
                )
                if db.execute(
                    "DELETE FROM card_runs " + match + " AND NOT EXISTS (SELECT 1 FROM "
                    "session_profile_bindings WHERE session_id=?)",
                    (*params, session_id),
                ).rowcount:
                    return True
                return (
                    db.execute(
                        "UPDATE card_runs SET state='ended',ended_at=?,interrupted=1 " + match,
                        (self._now(), *params),
                    ).rowcount
                    == 1
                )

        if await storage_call(end):
            self._watch.abandon(session_id, run_id)
            self._forget((vault_id, key), session_id)

    async def release(self, vault_id: str, ref: str) -> dict[str, list[str]]:
        """Release the card's bound copy once the card reads `done` or `cancelled` (else
        `card_changed`): `{released: [worktree ids]}`, empty when it has none bound; the
        release sweep is nudged when one was released."""
        _require_ref(vault_id, ref)
        key = card_key(vault_id, ref)
        await _off_loop(self._require_finished, vault_id, ref)
        try:
            released = await asyncio.to_thread(
                self._store.release_card, vault_id, key, live=self._live
            )
        except StateError as exc:
            if exc.code == "card_busy":
                self._hold(vault_id, key, ref)
                raise CodeError("card_busy") from None
            raise CodeError("unavailable") from None
        self._pending.pop((vault_id, key), None)
        if released:
            self._copies_released()
        return {"released": released}

    async def run_ended(self, run_id: str) -> None:
        """The card-run watch's end of a task, check or fix run: retry once a release of that
        run's card that was refused `card_busy`, if the card still reads `done` or `cancelled`;
        a card reopened meanwhile, or one that cannot be read, keeps its copy and its pending
        release is dropped. Logs a code instead of raising."""
        if not self._pending:
            return
        try:
            card = await asyncio.to_thread(self._run_card, run_id)
        except StateError as exc:
            _LOGGER.warning("card release not retried: %s", exc.code)
            return
        ref = None if card is None else self._pending.get(card)
        if card is None or ref is None:
            return
        try:
            finished = await asyncio.to_thread(self._finished, card[0], ref)
        except StateError as exc:
            _LOGGER.warning("card release not retried: %s", exc.code)
            finished = False
        if not finished:
            self._pending.pop(card, None)
            return
        try:
            await self.release(card[0], ref)
        except CodeError as exc:
            if exc.code != "card_busy":  # busy: it stays pending for the next end
                _LOGGER.warning("card release not retried: %s", exc.code)

    async def release_finished(self, vault_id: str | None = None) -> None:
        """Release the bound copy of every card that reads `done` or `cancelled`, then nudge the
        release sweep: at launch (`vault_id` None), before any session runs, for every vault; and
        once the Kanban watch sees a vault's `kanban/` folder settle after a change (a pause longer
        than Kanban's Undo), for that vault only, so a card its Bot finished (as in a protected
        vault, where Kanban sends the owner's Approve or Cancel to the Bot) lets go of its copy
        without a restart. A card whose run or
        session is still live (`card_busy`) is held as a refused Release is, so `run_ended`
        retries it; a card that cannot be read, or reads otherwise, stays bound. At launch each
        refusal is logged by its code; after a change only a store failure is. Never raises."""
        where = " at launch" if vault_id is None else ""
        try:
            released, busy = await asyncio.to_thread(self._release_finished, vault_id)
        except StateError as exc:
            _LOGGER.warning("card copies not released%s: %s", where, exc.code)
            return
        except Exception as exc:
            _LOGGER.warning("card copies not released%s: %s", where, type(exc).__name__)
            return
        for vault, key, ref in busy:
            self._hold(vault, key, ref)
        if released:
            self._copies_released()

    def _hold(self, vault_id: str, key: str, ref: str) -> None:
        """Remember a release refused `card_busy`, newest last, at most
        `MAX_PENDING_RELEASES` (the oldest is dropped)."""
        self._pending.pop((vault_id, key), None)
        if len(self._pending) >= MAX_PENDING_RELEASES:
            del self._pending[next(iter(self._pending))]
        self._pending[(vault_id, key)] = ref

    def _remember(
        self,
        card: tuple[str, str],
        session_id: str,
        live: Collection[tuple[str, str]] = frozenset(),
    ) -> None:
        """Remember `card` as started by itself by `session_id`, newest last, at most
        `MAX_AUTO_REMEMBERED`: past that, the oldest card not in `live` (the cards with a live
        run) is dropped, or the oldest when every one is live."""
        with self._auto_lock:
            if self._auto.pop(card, None) != session_id:
                self._first.pop(card, None)
            if len(self._auto) >= MAX_AUTO_REMEMBERED:
                oldest = next(
                    (one for one in self._auto if one not in live), next(iter(self._auto))
                )
                del self._auto[oldest]
                self._first.pop(oldest, None)
            self._auto[card] = session_id

    def _forget(self, card: tuple[str, str], session_id: str | None = None) -> None:
        """Forget `card` as started by itself; with `session_id`, only when that session's."""
        with self._auto_lock:
            if session_id is None or self._auto.get(card) == session_id:
                self._auto.pop(card, None)
                self._first.pop(card, None)

    def _remembered_by(self, card: tuple[str, str], session_id: str) -> bool:
        with self._auto_lock:
            return self._auto.get(card) == session_id

    async def _busy_while_live(self, vault_id: str, key: str, session_id: str) -> None:
        """A failed replay's answer: `card_busy` while `session_id`'s task run of the card is
        live (the Start it replays may still be making the copy, so the window asks again for
        the finished claim), else nothing, and the replay's own refusal stands. A failed read
        is not live."""

        def live() -> bool:
            with self._store._connection() as connection:
                return (
                    connection.execute(
                        "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? "
                        "AND session_id=? AND kind='task' AND state='live'",
                        (vault_id, key, session_id),
                    ).fetchone()
                    is not None
                )

        try:
            claimed = await asyncio.to_thread(live)
        except Exception as exc:
            _LOGGER.warning("card start replay not read: %s", type(exc).__name__)
            claimed = False
        if claimed:
            raise CodeError("card_busy") from None

    def _await_first_turn(self, card: tuple[str, str], session_id: str, admitted: int) -> None:
        """Note the Stop-all count a started card's Start was admitted with, until its session's
        first turn (`observe`); a replay keeps the count of the first Start."""
        with self._auto_lock:
            if self._auto.get(card) == session_id:
                self._first.setdefault(card, admitted)

    def _stop_count(self) -> int | None:
        """How many Stop alls ran since launch, None when unbound or unreadable."""
        try:
            return None if self._stops is None else self._stops()
        except Exception as exc:
            _LOGGER.warning("card auto start held: %s", type(exc).__name__)
            return None

    def _still_admitted(self, admitted: int | None, bot_id: str) -> bool:
        """Whether an automatic Start of `bot_id` admitted with the Stop-all count `admitted` still
        is: no Stop all ran since and the bound hold does not hold it (an unbound, unreadable or
        failing one does). In a worker thread: the hold reads the settings."""
        if admitted is None or self._stop_count() != admitted:
            return False
        try:
            return self._held is not None and not self._held(None, bot_id)
        except Exception as exc:
            _LOGGER.warning("card auto start held: %s", type(exc).__name__)
            return False

    def _live_cards(self, connection: sqlite3.Connection) -> set[tuple[str, str]]:
        """The (vault id, card key) of every card with a live run, of any kind."""
        query = "SELECT DISTINCT workspace_id,card_key FROM card_runs WHERE state='live'"
        return {(row[0], row[1]) for row in connection.execute(query).fetchall()}

    def _live_work(self) -> dict[tuple[str, str], str]:
        """The session of every card's live task, check or fix run, by (vault id, card key)
        (a card has at most one live run)."""
        with self._store._connection() as reading:
            rows = reading.execute(
                "SELECT workspace_id,card_key,session_id FROM card_runs "
                "WHERE state='live' AND kind IN ('task','check','fix')"
            ).fetchall()
        return {(row[0], row[1]): row[2] for row in rows}

    def _run_card(self, run_id: str) -> tuple[str, str] | None:
        """The card (vault id, card key) of the run `run_id`, None when it has no row."""
        with self._store._connection() as connection:
            row = connection.execute(
                "SELECT workspace_id,card_key FROM card_runs WHERE run_id=?", (run_id,)
            ).fetchone()
        return None if row is None else (row[0], row[1])

    def _finished(self, vault_id: str, ref: str) -> bool:
        """Whether the card reads `done` or `cancelled` (read as `kanban.code_card` reads it);
        a card that cannot be read logs its code and reads as not finished."""
        slugs = {project["slug"] for project in self._store.list_projects()}
        found = code_card(self._reader, vault_id, ref, slugs)
        if isinstance(found, str):
            _LOGGER.warning("card release not retried: %s", found)
            return False
        return found.status in _FINISHED

    def _require_finished(self, vault_id: str, ref: str) -> None:
        """Release's read of the card: `kanban.code_card`'s refusal, or `card_changed` unless
        it reads `done` or `cancelled`."""
        slugs = {project["slug"] for project in self._store.list_projects()}
        found = code_card(self._reader, vault_id, ref, slugs)
        if isinstance(found, str):
            raise CodeError(found)
        if found.status not in _FINISHED:
            raise CodeError("card_changed")

    def _release_finished(self, vault_id: str | None) -> tuple[bool, list[tuple[str, str, str]]]:
        """`release_finished`'s reads and releases, in a worker thread (it leaves `_pending` to
        the loop): whether any released, and the (vault id, card key, ref) of each card refused
        `card_busy`."""
        where, args = ("", ()) if vault_id is None else ("AND l.vault_id=? ", (vault_id,))
        with self._store._connection() as connection:
            bound = connection.execute(
                "SELECT l.vault_id,l.card_ref,l.card_key FROM worktree_cards l "
                "JOIN bot_code_copies c ON c.worktree_id=l.worktree_id WHERE c.state='bound' "
                f"{where}ORDER BY l.vault_id,l.card_ref",
                args,
            ).fetchall()
        if not bound:
            return False, []
        slugs = {project["slug"] for project in self._store.list_projects()}
        released = False
        busy: list[tuple[str, str, str]] = []
        for row_vault, ref, key in bound:
            found = code_card(self._reader, row_vault, ref, slugs)
            if isinstance(found, str):
                if vault_id is None:
                    _LOGGER.warning("card copy kept at launch: %s", found)
                continue
            if found.status not in _FINISHED:
                continue
            try:
                released = (
                    bool(self._store.release_card(row_vault, key, live=self._live)) or released
                )
            except StateError as exc:
                if exc.code == "card_busy":
                    busy.append((row_vault, key, ref))
                elif vault_id is None:
                    _LOGGER.warning("card copy kept at launch: %s", exc.code)
                else:
                    _LOGGER.warning("card copy kept: %s", exc.code)
        return released, busy

    def _check(
        self, vault_id: str, ref: str, bot_id: str, auto: bool, start_key: str | None
    ) -> None:
        """`check`'s reads, in a worker thread: the admission, then the claim's own refusals
        that need no session."""
        key = card_key(vault_id, ref)
        self._admit(vault_id, ref, bot_id, key, "" if auto else None, start_key, dry=True)
        with self._store._connection() as connection:
            live = self._live_cards(connection)
        if auto:
            with self._auto_lock:
                others = sum(1 for card in self._auto if card != (vault_id, key) and card in live)
            if others >= MAX_AUTO_CARDS:
                raise CodeError("auto_full")
        if (vault_id, key) in live:
            raise CodeError("card_held")

    def _admit(
        self,
        vault_id: str,
        ref: str,
        bot_id: str,
        key: str,
        auto: str | None = None,
        start_key: str | None = None,
        retry: bool = False,
        *,
        dry: bool = False,
    ) -> tuple[str | None, str | None]:
        """Every refusal before the claim; the card's project folder (None for a plain card,
        which has no copy), and the released copy the claim binds again (`_kept_open`), if any.
        `auto`: the session of an automatic Start ("" for none, so no replay passes);
        `start_key`: its hand-off key, if any (`_require_start`). `retry`: an automatic Start
        of a `working` card as well, under `_require_retry`. `dry`: no write, so a bound
        copy with no folder left reads as no copy instead of being released (`_gone`)."""
        self._require_vault(vault_id)
        projects = {
            project["slug"]: project["workspace_id"] for project in self._store.list_projects()
        }
        found = work_card(self._reader, vault_id, ref, projects)
        if isinstance(found, str):
            raise CodeError(found)
        if found.status not in _STARTABLE:
            raise CodeError("card_changed")
        self._require_bot(vault_id, bot_id)
        predicate = auto is not None and dry
        if predicate and not isinstance(found, PlainCard):
            self._require_predicate(vault_id, ref)
        require = self._require_retry if retry else self._require_start
        if isinstance(found, PlainCard):
            if auto is not None:
                if found.status != "todo" and not retry:
                    raise CodeError("card_changed")
                self.require_auto_vault(vault_id, bot_id)
                with self._store._connection() as connection:
                    if not card_auto_approved(connection, vault_id, key):
                        raise CodeError("auto_unapproved")
                if predicate:  # after the approval, so a card missing both waits for Start
                    self._require_predicate(vault_id, ref)
                with self._store._connection() as connection:
                    require(connection, vault_id, ref, key, auto, start_key)
            with self._store._connection() as connection:
                linked = connection.execute(
                    "SELECT 1 FROM worktree_cards WHERE vault_id=? AND card_key=? LIMIT 1",
                    (vault_id, key),
                ).fetchone()
            if linked is not None:
                raise CodeError("card_changed")
            return None, None
        folder_id = projects[found.slug]
        try:
            folder = self._workspaces.get(folder_id, kind="code")
        except WorkspaceError:
            raise CodeError("untrusted") from None
        if folder.policy != "ordinary" or not folder.persistent:
            raise CodeError("untrusted")
        if auto is not None:
            if found.status != "todo" and not retry:
                raise CodeError("card_changed")
            self.require_auto(folder_id, bot_id)
            with self._store._connection() as connection:
                require(connection, vault_id, ref, key, auto, start_key)
        copy = self._store.card_copy(vault_id, key)
        if copy is not None and not (
            self._removed(copy) or self._merged_away(copy)
            if dry
            else self._retired(copy) or self._gone(copy)
        ):
            if auto is not None and copy["bot_id"] != bot_id:
                raise CodeError("card_seat")  # the code stays with the Bot whose worktree it is
            if self._kept_open(copy, folder_id):
                return folder_id, copy["worktree_id"]
            self._usable(copy, folder_id)
        return folder_id, None

    def _require_predicate(self, vault_id: str, ref: str) -> None:
        """`no_predicate` unless the card has a Request and a Done when item."""
        try:
            source = self._reader.read(vault_id, ref).source
        except VaultError:
            raise CodeError("vault_unavailable") from None
        if not proof_key(source):
            raise CodeError("no_predicate")

    def _admit_ops(self, vault_id: str, ref: str, bot_id: str) -> None:
        """A delivery to Ops's refusals before the claim: the vault and the Bot as `_admit` reads
        them but no status check, then the automatic scope by `kanban.work_card`'s read of the
        card: a code card is `require_auto` of its project's folder; a plain card, and one that
        cannot be read (`card_not_found`), `require_auto_vault`; `vault_unavailable` as it is;
        any other code `auto_off`."""
        self._require_vault(vault_id)
        self._require_bot(vault_id, bot_id)
        projects = {
            project["slug"]: project["workspace_id"] for project in self._store.list_projects()
        }
        found = work_card(self._reader, vault_id, ref, projects)
        if isinstance(found, CodeCard):
            self.require_auto(projects[found.slug], bot_id)
        elif isinstance(found, PlainCard) or found == "card_not_found":
            self.require_auto_vault(vault_id, bot_id)
        else:
            raise CodeError(found if found == "vault_unavailable" else "auto_off")

    def _require_vault(self, vault_id: str) -> None:
        """`vault_not_ordinary` unless the vault is registered, persistent, and ordinary or
        protected."""
        try:
            vault = self._workspaces.get(vault_id)
        except WorkspaceError:
            raise CodeError("vault_not_ordinary") from None
        if vault.policy not in CARD_VAULT_POLICIES or not vault.persistent:
            raise CodeError("vault_not_ordinary")

    def _require_bot(self, vault_id: str, bot_id: str) -> None:
        """`invalid_input` unless the Bot is one of the vault's; then the Bot's launch check's
        code, if it refuses (unbound: not asked)."""
        with self._store._connection() as connection:
            bot = connection.execute(
                "SELECT workspace_id FROM bots WHERE bot_id=?", (bot_id,)
            ).fetchone()
        if bot is None or bot[0] != vault_id:
            raise CodeError("invalid_input")
        if self._launch is not None and (code := self._launch(bot_id)) is not None:
            raise CodeError(code)

    def _kept_open(self, copy: BotCodeCopyRow, folder_id: str) -> bool:
        """Whether the card's copy is released but its worktree row is still `ready` in the
        card's folder with its tree on disk: kept by the release sweep for its open pull
        request, so a reopened card goes on in it."""
        if copy["state"] != "released" or copy["workspace_id"] != folder_id:
            return False
        row = self._store.get_worktree(copy["worktree_id"])
        return (
            row is not None
            and row["state"] == "ready"
            and row["workspace_id"] == folder_id
            and Path(row["path"]).is_dir()
        )

    def _merged_away(self, copy: BotCodeCopyRow) -> bool:
        """Whether the copy's pull request merged at another commit than the proven one. Its
        branch can open no new one, so the card's next work gets a new copy."""
        with self._store._connection() as connection:
            return (
                connection.execute(
                    "SELECT 1 FROM card_runs WHERE check_worktree_id=? AND kind='check' "
                    "AND landing='merged_other' LIMIT 1",
                    (copy["worktree_id"],),
                ).fetchone()
                is not None
            )

    def _retired(self, copy: BotCodeCopyRow) -> bool:
        """`_merged_away`, and the copy is now `former`: its files stay. `card_busy` while a
        session of the card is live."""
        if not self._merged_away(copy):
            return False
        try:
            self._store.retire_card_copy(copy["worktree_id"], live=self._live)
        except StateError as exc:
            raise CodeError("card_busy" if exc.code == "card_busy" else "unavailable") from None
        return True

    def _removed(self, copy: BotCodeCopyRow) -> bool:
        """Whether the card's copy is bound but its worktree row is `removed` or missing."""
        if copy["state"] != "bound":
            return False
        row = self._store.get_worktree(copy["worktree_id"])
        return row is None or row["state"] == "removed"

    def _gone(self, copy: BotCodeCopyRow) -> bool:
        """Whether the card's bound copy had no folder left (its worktree row `removed` or
        missing: the owner removed a stuck tree in Projects) and is now settled `former`.
        Such a copy is released (`card_busy` while a session of the card is live); with no
        tree to settle, its release is finished at once as the release sweep finishes a
        removed row's (`finish_release`), so this Start makes a fresh copy. A release this
        call cannot finish is `card_cleaning`."""
        if not self._removed(copy):
            return False
        try:
            self._store.release_card_copy(copy["worktree_id"], live=self._live)
        except StateError as exc:
            raise CodeError("card_busy" if exc.code == "card_busy" else "unavailable") from None
        if not self._store.finish_release(copy["worktree_id"]):
            raise CodeError("card_cleaning")
        return True

    def _usable(self, copy: BotCodeCopyRow, folder_id: str) -> dict[str, str]:
        """The card's copy as Start reuses it: not released, of the card's folder, ready."""
        if copy["state"] != "bound":
            raise CodeError("card_cleaning")
        if copy["workspace_id"] != folder_id:
            raise CodeError("card_changed")
        row = self._store.get_worktree(copy["worktree_id"])
        if row is not None and row["state"] == "kept":
            raise CodeError("card_worktree_stuck")  # a failed add left a folder behind
        if row is None or row["state"] != "ready" or row["workspace_id"] != folder_id:
            raise CodeError("failed")
        return {"worktree_id": row["worktree_id"], "branch": row["branch"]}

    def require_auto(self, folder_id: str, bot_id: str) -> None:
        """An automatic Start's switch and hold: `auto_off` unless the card's project is in
        `bots.auto_projects` of settings that read and are not read-only, and is still a
        trusted (`ordinary`), persistent code folder; `auto_held` while the bound hold holds
        `bot_id`'s starts, or when it is unbound or fails."""
        self._require_project(folder_id)
        self._require_unheld(bot_id)

    def require_landing(self, folder_id: str) -> None:
        """Landing spends no plan tokens. Stop all and the project switch still apply, Stop all
        first: with the switch off the server still records merges, but not during a Stop all."""
        self._require_unheld(None)
        self._require_project(folder_id)

    def _require_project(self, folder_id: str) -> None:
        if self._settings is None:
            raise CodeError("auto_off")
        try:
            settings = self._settings.read()
        except SettingsError:
            raise CodeError("auto_off") from None
        if settings.document.read_only or folder_id not in auto_project_ids(
            settings.effective["bots.auto_projects"]
        ):
            raise CodeError("auto_off")
        try:
            folder = self._workspaces.get(folder_id, kind="code")
        except WorkspaceError:
            raise CodeError("auto_off") from None
        if folder.policy != "ordinary" or not folder.persistent:
            raise CodeError("auto_off")

    def require_auto_vault(self, vault_id: str, bot_id: str) -> None:
        """A plain card's automatic Start's switch and hold: `auto_vault_off` when the vault is
        in `bots.manual_vaults` or that list cannot be read, or the settings cannot be read or
        are read-only (unwired settings too); then `auto_held` as for a code card."""
        if self._settings is None:
            raise CodeError("auto_vault_off")
        try:
            settings = self._settings.read()
        except SettingsError:
            raise CodeError("auto_vault_off") from None
        if settings.document.read_only or vault_switched_off(
            settings.effective["bots.manual_vaults"], vault_id
        ):
            raise CodeError("auto_vault_off")
        self._require_unheld(bot_id)

    def _require_unheld(self, bot_id: str | None) -> None:
        """`auto_held` while the bound hold holds `bot_id`'s starts (None: a landing, which only
        Stop all holds), or when it is unbound or fails. A code card's Bot also runs in the vault
        and only reaches its copy, so its account is the Bot's or the vault's, never the
        project's."""
        try:
            if bot_id is None:
                held = self._landing_held is None or self._landing_held()
            else:
                held = self._held is None or self._held(None, bot_id)
        except Exception as exc:
            _LOGGER.warning("card auto start held: %s", type(exc).__name__)
            held = True
        if held:
            raise CodeError("auto_held")

    def _require_first_start(
        self, connection: sqlite3.Connection, vault_id: str, key: str, session_id: str
    ) -> None:
        """`card_started` unless the card was never started: no `card_runs` row but Bot-thread
        runs (`kind='thread'`: a Bot thread's turn that named the card, as when one Bot hands it
        to another) and no `worktree_cards` link but to a copy bound to a session with no
        `card_runs` row and no `session_profile_bindings` row (a claim given back, `unclaim`). A
        replay passes: the card's one run is `session_id`'s live task run, the card is remembered
        as started by itself by `session_id`, and every counted link is to a copy bound to
        `session_id` (the copy that Start made)."""
        runs = connection.execute(
            "SELECT session_id,kind,state FROM card_runs "
            "WHERE workspace_id=? AND card_key=? AND kind<>'thread'",
            (vault_id, key),
        ).fetchall()
        links = connection.execute(
            "SELECT c.session_id,c.state FROM worktree_cards l "
            "LEFT JOIN bot_code_copies c ON c.worktree_id=l.worktree_id "
            "WHERE l.vault_id=? AND l.card_key=? AND (c.state IS NOT 'bound' "
            "OR c.session_id IS NULL "
            "OR EXISTS (SELECT 1 FROM card_runs r WHERE r.session_id=c.session_id) "
            "OR EXISTS (SELECT 1 FROM session_profile_bindings b WHERE b.session_id=c.session_id))",
            (vault_id, key),
        ).fetchall()
        if not runs and not links:
            return
        with self._auto_lock:
            remembered = self._auto.get((vault_id, key))
        replay = (
            remembered == session_id
            and [tuple(run) for run in runs] == [(session_id, "task", "live")]
            and all(tuple(link) == (session_id, "bound") for link in links)
        )
        if not replay:
            raise CodeError("card_started")

    def _require_start(
        self,
        connection: sqlite3.Connection,
        vault_id: str,
        ref: str,
        key: str,
        session_id: str,
        start_key: str | None,
    ) -> None:
        """An automatic Start's rule on the card's history. No `start_key`: the first-start rule
        (`_require_first_start`). With one, the card may have run before, but its key once:
        `card_started` while a `card_runs` row or a `session_profile_bindings` row holds the
        key's session (`keyed_session`), unless it replays: `session_id` is that session, the
        card is remembered as started by itself by it, its row is this card's live task run, and
        it was never prepared. Then `auto_budget` once the card has `MAX_CARD_STARTS` task runs
        of other sessions."""
        if start_key is None:
            self._require_first_start(connection, vault_id, key, session_id)
            return
        own = keyed_session(vault_id, ref, start_key)
        row = connection.execute(
            "SELECT workspace_id,card_key,kind,state FROM card_runs WHERE session_id=?", (own,)
        ).fetchone()
        prepared = (
            connection.execute(
                "SELECT 1 FROM session_profile_bindings WHERE session_id=?", (own,)
            ).fetchone()
            is not None
        )
        if row is not None or prepared:
            with self._auto_lock:
                remembered = self._auto.get((vault_id, key))
            replay = (
                session_id == own
                and remembered == own
                and row is not None
                and tuple(row) == (vault_id, key, "task", "live")
                and not prepared
            )
            if not replay:
                raise CodeError("card_started")
        (tasks,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE workspace_id=? AND card_key=? "
            "AND kind='task' AND session_id<>?",
            (vault_id, key, own),
        ).fetchone()
        if tasks >= MAX_CARD_STARTS:
            raise CodeError("auto_budget")

    def _require_retry(
        self,
        connection: sqlite3.Connection,
        vault_id: str,
        ref: str,
        key: str,
        session_id: str,
        start_key: str | None,
    ) -> None:
        """A retry's rule on the card's history (`start_key` is the retry key). The card's newest
        run that is not a Bot-thread run decides: none is `card_changed`; live is `card_held`,
        unless it replays: `session_id` is the key's session (`keyed_session`), the card is
        remembered as started by itself by it, the run is its live task run, and it was never
        prepared; ended after a turn its owner stopped (`card_runs.owner_stopped`) is
        `owner_stopped`; ended less than `RETRY_WAIT_S` from now is `retry_early` (an end far
        ahead was stamped before the computer's clock was set back, and has waited). Then
        `retry_used` while a `card_runs` row or a `session_profile_bindings` row holds the key's
        session, a replay excepted. Then the keyed start's rule (`_require_start`), whose only
        refusal left is `auto_budget`."""
        if start_key is None:
            raise CodeError("invalid_body")
        newest, used, replay = self._own_history(
            connection, vault_id, key, keyed_session(vault_id, ref, start_key), session_id
        )
        if newest is None:
            raise CodeError("card_changed")
        if newest[2] == "live":
            if not replay:
                raise CodeError("card_held")
        elif _owner_stopped(connection, newest[4], newest[0], newest[5]):
            raise CodeError("owner_stopped")  # final: before the wait and the one retry
        elif (
            not connection.execute(
                "SELECT 1 FROM card_runs WHERE session_id=? AND interrupted=1", (newest[0],)
            ).fetchone()
            and abs((parse_stamp(self._now()) - parse_stamp(newest[3])).total_seconds())
            < RETRY_WAIT_S
        ):
            raise CodeError("retry_early")
        if used and not replay:
            raise CodeError("retry_used")
        self._require_start(connection, vault_id, ref, key, session_id, start_key)

    def _own_history(
        self, connection: sqlite3.Connection, vault_id: str, key: str, own: str, session_id: str
    ) -> tuple[Any, bool, bool]:
        """What a keyed claim reads of the card's history, for the key's session `own`: the card's
        newest run that is not a Bot-thread run (session, kind, state, ended time, Bot, start time;
        None for no run); whether a `card_runs` row or a `session_profile_bindings` row holds
        `own`; and whether `session_id` replays its own claim: it is `own`, the card is remembered
        as started by itself by it, the newest run is its live task run, and it was never
        prepared."""
        newest = connection.execute(
            "SELECT session_id,kind,state,ended_at,bot_id,started_at FROM card_runs "
            "WHERE workspace_id=? AND card_key=? AND kind<>'thread' "
            "ORDER BY started_at DESC,run_id DESC LIMIT 1",
            (vault_id, key),
        ).fetchone()
        prepared = (
            connection.execute(
                "SELECT 1 FROM session_profile_bindings WHERE session_id=?", (own,)
            ).fetchone()
            is not None
        )
        used = (
            prepared
            or connection.execute("SELECT 1 FROM card_runs WHERE session_id=?", (own,)).fetchone()
            is not None
        )
        with self._auto_lock:
            remembered = self._auto.get((vault_id, key))
        replay = (
            newest is not None
            and session_id == own
            and remembered == own
            and (newest[0], newest[1], newest[2]) == (own, "task", "live")
            and not prepared
        )
        return newest, used, replay

    def _require_ops(
        self,
        connection: sqlite3.Connection,
        vault_id: str,
        ref: str,
        key: str,
        session_id: str,
        ops_key: str | None,
        bot_id: str,
    ) -> None:
        """A delivery to Ops's rule on the card's history and the Bot's load; a replay of its own
        live claim (`_own_history`) passes them all. `owner_stopped` when the card's newest
        non-thread run of a Bot other than `bot_id` ended after a turn its owner stopped
        (`card_runs.owner_stopped`; Ops's own runs do not mask it). `ops_given` while a
        `card_runs` row or a `session_profile_bindings` row holds the key's session
        (`keyed_session`); `ops_busy` while `bot_id` has a live task run; `ops_capped` once it has
        `MAX_OPS_RUNS_DAY` task runs started less than `OPS_DAY_S` before now (the line's own
        clock). No `MAX_CARD_STARTS` budget: a card that spent it is Ops's to unstick."""
        if ops_key is None:
            raise CodeError("invalid_body")
        _, used, replay = self._own_history(
            connection, vault_id, key, keyed_session(vault_id, ref, ops_key), session_id
        )
        if replay:
            return
        worked = connection.execute(  # not Ops's own runs: they must not mask the card's W
            "SELECT session_id,state,bot_id,started_at FROM card_runs WHERE workspace_id=? "
            "AND card_key=? AND kind<>'thread' AND bot_id<>? "
            "ORDER BY started_at DESC,run_id DESC LIMIT 1",
            (vault_id, key, bot_id),
        ).fetchone()
        if (
            worked is not None
            and worked[1] == "ended"
            and _owner_stopped(connection, worked[2], worked[0], worked[3])
        ):
            raise CodeError("owner_stopped")
        if used:
            raise CodeError("ops_given")
        if connection.execute(
            "SELECT 1 FROM card_runs WHERE bot_id=? AND kind='task' AND state='live' LIMIT 1",
            (bot_id,),
        ).fetchone():
            raise CodeError("ops_busy")
        cutoff = stamp(parse_stamp(self._now()) - timedelta(seconds=OPS_DAY_S))
        (day,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE bot_id=? AND kind='task' AND started_at>?",
            (bot_id, cutoff),
        ).fetchone()
        if day >= MAX_OPS_RUNS_DAY:
            raise CodeError("ops_capped")

    def _claim(
        self,
        bot_id: str,
        session_id: str,
        ref: str,
        rebind: tuple[str, str, str | None],
        *,
        project_start: bool,
        wake: bool = False,
        auto: bool = False,
        start_key: str | None = None,
        retry: bool = False,
        ops: bool = False,
        chief: bool = False,
    ) -> tuple[str, bool]:
        """Claim the task run: its id, and whether the claim replayed the session's own.
        `rebind` (vault id, card key, released copy or None) binds that copy to the session in
        the same write. A `project_start` makes or reuses the card's copy. Other Starts
        record or check approval. `auto`: first the start rule (`_require_start`, a retry's
        `_require_retry`, a delivery to Ops's `_require_ops`, with `start_key` the Ops key) and
        the cap, then, once the claim holds, the card is remembered as started by itself before
        the write commits (a refused claim leaves the holder's memory alone; Start forgets it
        when the copy fails, unless it replays an earlier Start)."""
        now = self._now()
        vault_id, key, worktree_id = rebind
        live: set[tuple[str, str]] = set()
        with self._store._connection(write=True) as connection:
            # A reply can wake an approved task. Only an explicit Start grants approval.
            if (
                (auto or wake)
                and not project_start
                and not card_auto_approved(connection, vault_id, key, copy_at=now if ops else None)
            ):
                raise CodeError("auto_unapproved")
            if auto:
                if ops:
                    self._require_ops(connection, vault_id, ref, key, session_id, start_key, bot_id)
                else:
                    require = self._require_retry if retry else self._require_start
                    require(connection, vault_id, ref, key, session_id, start_key)
                live = self._live_cards(connection)
                with self._auto_lock:
                    others = sum(
                        1 for card in self._auto if card != (vault_id, key) and card in live
                    )
                if others >= MAX_AUTO_CARDS:
                    raise CodeError("auto_full")
            prior = None
            if retry:
                prior = connection.execute(
                    "SELECT interrupted,auto_kind FROM card_runs WHERE workspace_id=? "
                    "AND card_key=? AND kind<>'thread' ORDER BY rowid DESC LIMIT 1",
                    (vault_id, key),
                ).fetchone()
            try:
                run_id, replayed = card_claims.claim_task(
                    connection,
                    bot_id=bot_id,
                    session_id=session_id,
                    ref=ref,
                    now=now,
                    reader=self._reader,
                    automatic=auto,
                    require_predicate=auto and not ops,
                )
                # A retried Start: its run may have ended with the earlier try.
                if replayed and not card_runs.set_live(connection, run_id, True, now):
                    raise card_runs.CardRunError("card_held")
                if auto:  # only a claim that held: a refused one must not replace the holder's
                    if not replayed:
                        label = (
                            ("chief" if chief else "ops")
                            if ops
                            else ("retry" if retry else "start")
                        )
                        if prior and prior[0] and prior[1] == "start":
                            label = "start"
                        connection.execute(
                            "UPDATE card_runs SET auto_kind=? WHERE run_id=?", (label, run_id)
                        )
                    self._remember((vault_id, key), session_id, live)
                elif not project_start and not wake:
                    connection.execute(
                        "INSERT INTO card_approvals (workspace_id,card_key,approved_at) "
                        "VALUES (?,?,?) ON CONFLICT(workspace_id,card_key) DO NOTHING",
                        (vault_id, key, now),
                    )
                if worktree_id is not None:
                    self._store.rebind_card_copy(
                        connection, worktree_id=worktree_id, vault_id=vault_id, card_key=key,
                        bot_id=bot_id, session_id=session_id, now=now, live=self._live,
                    )  # fmt: skip
            except card_runs.CardRunError as exc:
                raise CodeError(exc.code) from None
            except StateError as exc:  # the claim goes back with it
                raise CodeError(
                    "card_busy" if exc.code == "card_busy" else "card_cleaning"
                ) from None
        return run_id, replayed

    async def repair_copy(self, vault: str, ref: str, bot_id: str, session_id: str) -> None:
        """A reverted PR cannot be updated. Bind a new, owned branch before launch."""
        key = card_key(vault, ref)

        def target() -> tuple[str, str] | None:
            with self._store._connection() as db:
                row = db.execute(
                    "SELECT c.landing_project,c.restored_oid,c.check_worktree_id "
                    "FROM card_runs f JOIN card_runs c ON c.workspace_id=f.workspace_id "
                    "AND c.card_key=f.card_key AND c.review_key=f.review_key "
                    "AND c.kind='check' AND c.landing='reverted' AND c.interrupted IS NULL "
                    "WHERE f.session_id=? AND f.workspace_id=? AND f.card_key=? "
                    "AND f.bot_id=? AND f.kind='fix' AND f.state='live' AND f.auto_kind='fix'",
                    (session_id, vault, key, bot_id),
                ).fetchone()
            if row is None:
                return None
            folder, restored, original = row
            self.require_auto(folder, bot_id)
            projects = {p["slug"]: p["workspace_id"] for p in self._store.list_projects()}
            found = work_card(self._reader, vault, ref, projects)
            if (
                not restored
                or not original
                or not isinstance(found, CodeCard)
                or found.status != "review"
                or projects.get(found.slug) != folder
            ):
                raise CodeError("card_changed")
            if copy := self._store.card_copy(vault, key):
                # A cancelled preparation may already have made the new branch.
                tree = self._store.get_worktree(copy["worktree_id"])
                if not tree or tree["worktree_id"] == original or tree["base_oid"] != restored:
                    raise CodeError("card_changed")
            return folder, restored

        if pair := await _off_loop(target):
            folder, restored = pair
            await self._copy(
                bot_id,
                session_id,
                WorktreeCardRow(vault_id=vault, card_ref=ref, card_key=key),
                folder,
                auto=True,
                restored=restored,
            )

    async def _copy(
        self,
        bot_id: str,
        session_id: str,
        card: WorktreeCardRow,
        folder_id: str,
        auto: bool = False,
        restored: str | None = None,
    ) -> tuple[dict[str, str], bool]:
        """The card's copy for the claimed session, and whether this call made it. `auto`: a copy
        of another Bot, made since the admission, is `card_seat` (as `_admit` refuses it)."""
        copy = await _off_loop(self._store.card_copy, card["vault_id"], card["card_key"])
        if copy is None:
            try:
                made = await self._code.make_card(
                    bot_id, session_id, card, folder_id, restored=restored
                )
            except StartError as exc:
                raise CodeError(_MADE_CODES.get(exc.message, "failed")) from None
            if made is not None:
                return {"worktree_id": made["worktree_id"], "branch": made["branch"]}, True
            # Another creation won the card, or the Bot or the folder's trust went: read again.
            copy = await _off_loop(self._store.card_copy, card["vault_id"], card["card_key"])
            if copy is None:
                raise CodeError("failed")
        if auto and copy["bot_id"] != bot_id:
            raise CodeError("card_seat")
        return await _off_loop(self._usable, copy, folder_id), False

    async def _end(self, run_id: str) -> None:
        """End a claim whose Start failed. Logs instead of raising, so the failure stands."""

        def end() -> None:
            with self._store._connection(write=True) as connection:
                card_runs.set_live(connection, run_id, False, self._now())

        try:
            await storage_call(end)
        except Exception as exc:
            _LOGGER.warning("card start claim not ended: %s", type(exc).__name__)

    async def _give_back(self, vault_id: str, ref: str, session_id: str, run_id: str) -> None:
        """Give back a held retry or Ops claim: `unclaim` deletes the live run while it was
        never prepared, whether or not the card has a link (`_drop` keeps a code card's run), else
        the claim ends. Logs instead of raising, so the failure stands."""
        try:
            if await self.unclaim(vault_id, ref, session_id):
                return
        except CodeError as exc:
            _LOGGER.warning("card claim not taken back: %s", exc.code)
        await self._end(run_id)

    async def _drop(self, run_id: str, session_id: str, vault_id: str, key: str) -> bool:
        """Take back a failed automatic Start's claim, so the card reads never started again:
        delete its run, in one write, only while it is still that session's live task run and
        the card has no link (no copy was made). False when nothing was deleted or the write
        failed; the caller then ends the claim. Logs instead of raising."""

        def drop() -> bool:
            with self._store._connection(write=True) as connection:
                return (
                    connection.execute(
                        "DELETE FROM card_runs WHERE run_id=? AND session_id=? AND kind='task' "
                        "AND state='live' AND NOT EXISTS (SELECT 1 FROM worktree_cards "
                        "WHERE vault_id=? AND card_key=?)",
                        (run_id, session_id, vault_id, key),
                    ).rowcount
                    == 1
                )

        try:
            return await storage_call(drop)
        except Exception as exc:
            _LOGGER.warning("card start claim not taken back: %s", type(exc).__name__)
            return False


async def _off_loop[T](call: Callable[..., T], *args: Any) -> T:
    try:
        return await asyncio.to_thread(call, *args)
    except StateError:
        raise CodeError("unavailable") from None


async def _stored[T](call: Callable[[], T], observe: Callable[[T], None]) -> T:
    """`storage_call`: `observe` sees a committed write even if this waiter is cancelled."""
    try:
        return await storage_call(call, observe)
    except StateError:
        raise CodeError("unavailable") from None


def _canonical_uuid(value: object) -> bool:
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except ValueError:
        return False


def _owner_stopped(
    connection: sqlite3.Connection, bot_id: str, session_id: str, started_at: str
) -> bool:
    """Whether the card run of `session_id` (Bot `bot_id`, started `started_at`) ended after a turn
    its owner stopped: `card_runs.owner_stopped` names its session."""
    stopped = card_runs.owner_stopped(connection, bot_id, {session_id: started_at})
    return session_id in stopped


def _require_ref(vault_id: object, ref: object) -> None:
    try:
        card_runs.card_ref(ref)
    except card_runs.CardRunError:
        raise CodeError("invalid_body") from None
    if not _canonical_uuid(vault_id):
        raise CodeError("invalid_body")


def keyed_session(vault_id: str, ref: str, key: str) -> str:
    """The session id a hand-off's start key allows: a version 4 UUID from the first 16 bytes of
    SHA-256 of `vault_id`, `ref` and `key`, NUL-separated (the window derives the same one)."""
    digest = hashlib.sha256(f"{vault_id}\0{ref}\0{key}".encode()).digest()[:16]
    return str(uuid.UUID(bytes=digest, version=4))


def _key(value: object) -> bool:
    return isinstance(value, str) and _START_KEY.fullmatch(value) is not None


def _require_body(
    vault_id: object,
    ref: object,
    bot_id: object,
    session_id: object,
    auto: bool = False,
    start_key: object = None,
    retry: bool = False,
) -> None:
    _require_ref(vault_id, ref)
    if not _canonical_uuid(bot_id) or not _canonical_uuid(session_id):
        raise CodeError("invalid_body")
    if start_key is not None and not (
        auto
        and _key(start_key)
        and session_id == keyed_session(str(vault_id), str(ref), str(start_key))
    ):
        raise CodeError("invalid_body")
    if retry and start_key is None:  # a key is `auto`'s already
        raise CodeError("invalid_body")
