"""Start and release of a Kanban code card's Bot worktree (`CardLine`).

Start, the owner's click on a code card in `todo` (or Resume of a stopped one in `working`),
claims a task run for a fresh session and makes or reuses the card's one Bot copy, which the
Engineer's task thread then runs in. Every refusal comes before the claim, in this order: the
body (`invalid_body`); the vault is registered, persistent and ordinary (`vault_not_ordinary`);
the card is a code card of one recorded project (`kanban.code_card`'s codes) in `todo` or
`working` (`card_changed`); the Bot is of this vault and granted that project's folder
(`not_granted`); a copy the card already has is not released (`card_cleaning`: its earlier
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
`cancelled` (read as `kanban.code_card` reads it); a card it cannot read stays bound.

A store failure is `unavailable`. Errors carry codes only (`CodeError`), never a path, ref,
branch or id.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from viki_agent.automation.kanban import card_key, code_card
from viki_agent.code import bot_code
from viki_agent.code.bot_code import BotCode
from viki_agent.code.code_files import CodeError
from viki_agent.conversations.command_runtime import storage_call
from viki_agent.drivers.base import StartError
from viki_agent.messaging import card_claims, card_runs
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.storage import BotCodeCopyRow, SessionStore, StateError, WorktreeCardRow
from viki_agent.vaults.vault import VaultService
from viki_agent.workspaces import WorkspaceError, WorkspaceService

_LOGGER = logging.getLogger(__name__)

MSG_CARD_CLEANING = "This card's earlier worktree is still being cleaned up."
MSG_CARD_WORKTREE_STUCK = (
    "This card's worktree couldn't be made. Remove it in Projects, then Start again."
)
_STARTABLE = frozenset({"todo", "working"})
_FINISHED = frozenset({"done", "cancelled"})  # the Kanban statuses whose copy launch releases
MAX_PENDING_RELEASES = 64
# A copy's creation refusal, by `bot_code`'s fixed sentence, under its code.
_MADE_CODES = {message: code for code, message in bot_code._MESSAGES.items()}


class CardLine:
    """A code card's Start and Release. `reader` reads the card; `watch` tracks the claimed
    run; `live(session_id)` says whether a session's process is live, asked by Release in a
    worker thread inside the store's write transaction, so it reads only memory, never the
    store; `copies_released` nudges the release sweep, on the loop; `now` stamps the claim."""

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
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._reader = reader
        self._code = code
        self._watch = watch
        self._live = live
        self._copies_released = copies_released
        self._now = now
        # Releases refused `card_busy`, by (vault id, card key), oldest first: the ref.
        self._pending: dict[tuple[str, str], str] = {}

    async def start(self, vault_id: str, ref: str, bot_id: str, session_id: str) -> dict[str, Any]:
        """Claim `session_id` for the card's task run and give it the card's copy:
        `{run_id, worktree_id, branch, made}`, `made` false when the copy was reused."""
        _require_body(vault_id, ref, bot_id, session_id)
        key = card_key(vault_id, ref)
        folder_id, rebind = await _off_loop(self._admit, vault_id, ref, bot_id, key)
        held: list[str] = []
        try:
            await _stored(
                lambda: self._claim(bot_id, session_id, ref, (vault_id, key, rebind)), held.append
            )
            row, made = await self._copy(
                bot_id, session_id, WorktreeCardRow(vault_id=vault_id, card_ref=ref, card_key=key),
                folder_id,
            )  # fmt: skip
        except BaseException:
            if held:
                await self._end(held[0])
            raise
        self._watch.track(
            session_id, run_id=held[0], workspace_id=vault_id, kind="task", claimed=True
        )
        return {
            "run_id": held[0],
            "worktree_id": row["worktree_id"],
            "branch": row["branch"],
            "made": made,
        }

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

    async def release_finished(self) -> None:
        """At launch, before any session runs: release the bound copy of every card that reads
        `done` or `cancelled`, then nudge the release sweep. A card that cannot be read, or
        reads otherwise, stays bound. Logs codes, never raises."""
        try:
            released = await asyncio.to_thread(self._release_finished)
        except StateError as exc:
            _LOGGER.warning("card copies not released at launch: %s", exc.code)
            return
        except Exception as exc:
            _LOGGER.warning("card copies not released at launch: %s", type(exc).__name__)
            return
        if released:
            self._copies_released()

    def _hold(self, vault_id: str, key: str, ref: str) -> None:
        """Remember a release refused `card_busy`, newest last, at most
        `MAX_PENDING_RELEASES` (the oldest is dropped)."""
        self._pending.pop((vault_id, key), None)
        if len(self._pending) >= MAX_PENDING_RELEASES:
            del self._pending[next(iter(self._pending))]
        self._pending[(vault_id, key)] = ref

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

    def _release_finished(self) -> bool:
        """`release_finished`'s reads and releases, in a worker thread: whether any released."""
        with self._store._connection() as connection:
            bound = connection.execute(
                "SELECT l.vault_id,l.card_ref,l.card_key FROM worktree_cards l "
                "JOIN bot_code_copies c ON c.worktree_id=l.worktree_id WHERE c.state='bound' "
                "ORDER BY l.vault_id,l.card_ref"
            ).fetchall()
        if not bound:
            return False
        slugs = {project["slug"] for project in self._store.list_projects()}
        released = False
        for vault_id, ref, key in bound:
            found = code_card(self._reader, vault_id, ref, slugs)
            if isinstance(found, str):
                _LOGGER.warning("card copy kept at launch: %s", found)
                continue
            if found.status not in _FINISHED:
                continue
            try:
                released = (
                    bool(self._store.release_card(vault_id, key, live=self._live)) or released
                )
            except StateError as exc:
                _LOGGER.warning("card copy kept at launch: %s", exc.code)
        return released

    # --- Start's steps --------------------------------------------------------------------

    def _admit(self, vault_id: str, ref: str, bot_id: str, key: str) -> tuple[str, str | None]:
        """Every refusal before the claim; the card's project folder, and the released copy the
        claim binds again (`_kept_open`), if any."""
        try:
            vault = self._workspaces.get(vault_id)
        except WorkspaceError:
            raise CodeError("vault_not_ordinary") from None
        if vault.policy != "ordinary" or not vault.persistent:
            raise CodeError("vault_not_ordinary")
        projects = {
            project["slug"]: project["workspace_id"] for project in self._store.list_projects()
        }
        found = code_card(self._reader, vault_id, ref, projects)
        if isinstance(found, str):
            raise CodeError(found)
        if found.status not in _STARTABLE:
            raise CodeError("card_changed")
        folder_id = projects[found.slug]
        grant = self._store.bot_code_folder(bot_id)
        with self._store._connection() as connection:
            bot = connection.execute(
                "SELECT workspace_id FROM bots WHERE bot_id=?", (bot_id,)
            ).fetchone()
        if bot is None or bot[0] != vault_id or grant is None or grant["workspace_id"] != folder_id:
            raise CodeError("not_granted")
        copy = self._store.card_copy(vault_id, key)
        if copy is not None and not self._gone(copy):
            if self._kept_open(copy, folder_id):
                return folder_id, copy["worktree_id"]
            self._usable(copy, folder_id)
        return folder_id, None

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

    def _gone(self, copy: BotCodeCopyRow) -> bool:
        """Whether the card's bound copy had no folder left (its worktree row `removed` or
        missing: the owner removed a stuck tree in Projects) and is now settled `former`.
        Such a copy is released (`card_busy` while a session of the card is live); with no
        tree to settle, its release is finished at once as the release sweep finishes a
        removed row's (`finish_release`), so this Start makes a fresh copy. A release this
        call cannot finish is `card_cleaning`."""
        if copy["state"] != "bound":
            return False
        row = self._store.get_worktree(copy["worktree_id"])
        if row is not None and row["state"] != "removed":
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

    def _claim(
        self, bot_id: str, session_id: str, ref: str, rebind: tuple[str, str, str | None]
    ) -> str:
        """Claim the task run; `rebind` (vault id, card key, released copy or None) binds that
        copy to the session in the same write."""
        now = self._now()
        vault_id, key, worktree_id = rebind
        with self._store._connection(write=True) as connection:
            try:
                run_id, replayed = card_claims.claim_task(
                    connection, bot_id=bot_id, session_id=session_id, ref=ref, now=now
                )
                # A retried Start: its run may have ended with the earlier try.
                if replayed and not card_runs.set_live(connection, run_id, True, now):
                    raise card_runs.CardRunError("card_held")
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
        return run_id

    async def _copy(
        self, bot_id: str, session_id: str, card: WorktreeCardRow, folder_id: str
    ) -> tuple[dict[str, str], bool]:
        """The card's copy for the claimed session, and whether this call made it."""
        copy = await _off_loop(self._store.card_copy, card["vault_id"], card["card_key"])
        if copy is None:
            try:
                made = await self._code.make_card(bot_id, session_id, card)
            except StartError as exc:
                raise CodeError(_MADE_CODES.get(exc.message, "failed")) from None
            if made is not None:
                return {"worktree_id": made["worktree_id"], "branch": made["branch"]}, True
            # Another creation won the card, or the grant changed meanwhile: read again.
            copy = await _off_loop(self._store.card_copy, card["vault_id"], card["card_key"])
            if copy is None:
                raise CodeError("failed")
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


def _require_ref(vault_id: object, ref: object) -> None:
    try:
        card_runs.card_ref(ref)
    except card_runs.CardRunError:
        raise CodeError("invalid_body") from None
    if not _canonical_uuid(vault_id):
        raise CodeError("invalid_body")


def _require_body(vault_id: object, ref: object, bot_id: object, session_id: object) -> None:
    _require_ref(vault_id, ref)
    if not _canonical_uuid(bot_id) or not _canonical_uuid(session_id):
        raise CodeError("invalid_body")
