"""Bot learning: what joins episodes, taint, the write fence, recall and approved proposals.

`BotLearning` is the one service the server binds (ADR-087, ADR-088, ADR-089):

- `fence(session_id)` returns a Bot's write fence before each launch. Claude Code sessions
  record episodes. For Codex, the recorder only tracks sources of outside text.
- `recall_text(...)`, from `ProfileLaunchService.bot_system_prompt`: the approved memory the
  session starts with (`bot_recall`), remembering which lessons it recalled;
- `observe(...)`, from the manager's observer: every session envelope, for the recorder;
- `apply`, `reject` and `undo`: the owner's decision on one sealed proposal. Protected and
  read-only vaults keep Bot records in the app's data folder;
- `import_legacy`: code-only proposals made from the Bot's earlier auto-memory files, one per
  file, which the owner approves like any other.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import stat
import threading
import uuid
import weakref
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any, Literal

from anyio.to_thread import run_sync

from viki_agent.app.settings import McpOff
from viki_agent.automation.routines import stamp
from viki_agent.domain import CanonicalRoot, PolicyKind
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.messaging import card_runs
from viki_agent.messaging.bot_episodes import EpisodeRecorder, EpisodeStore
from viki_agent.messaging.bot_fence import MSG_CHECK_HELD, MSG_CHECK_NOTE, FenceRoots, WriteFence
from viki_agent.messaging.bot_memory import app_memory_directory, memory_ref
from viki_agent.messaging.bot_proposals import (
    ProposalStore,
    Run,
    Stored,
    summary,
)
from viki_agent.messaging.bot_recall import compose, creator_for
from viki_agent.messaging.bots import BotError, BotService
from viki_agent.messaging.dream_ops import DUPLICATE_FACT, Proposal, gist, repeats
from viki_agent.storage import SessionStore, StateError
from viki_agent.vaults import lesson_body, memory_record
from viki_agent.vaults.memory import MemoryItem, MemoryService, MemoryServiceError
from viki_agent.vaults.memory_record import NoteSource, SessionSource, Source
from viki_agent.vaults.skill_proposals import SkillProposalError, SkillProposalService
from viki_agent.vaults.vault import BOT_MEMORY_FOLDER, VaultError, VaultService, _is_reparse
from viki_agent.workspaces import WorkspaceError, WorkspaceService, canonical_root

log = logging.getLogger(__name__)

MAX_IMPORT_FILES = 40
MAX_IMPORT_READS = 400  # earlier memory files one import call reads looking for new proposals
# A record's lines less its two fences and eleven fields: a correction or retirement adds fields.
MAX_IMPORT_LINES = memory_record.MAX_RECORD_LINES - 13
# A lesson used this often, found helpful SKILL_MARGIN more times than harmful, and judged helpful
# in at least SKILL_SCORE_SESSIONS sessions is offered as a skill.
SKILL_USES = 10
SKILL_MARGIN = 3
SKILL_SCORE_SESSIONS = 2
MAX_SKILL_SESSIONS = 10
_RESULT_NAMESPACE = uuid.UUID("6f1f2b7e-5d43-4c4e-9a59-0b1c3e8f6a21")
ADD_OPS = frozenset({"lesson_add", "fact_add", "profile_add"})
# Memory refusals that mean the proposal's target moved on since it was checked.
STALE_CODES = frozenset(
    {"conflict", "stale_revision", "invalid_transition", "invalid_record", "missing_note"}
)


class LearningError(Exception):
    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class Admission:
    workspace_id: str
    policy_revision: int
    root_physical_id: str
    vault: Path
    policy: PolicyKind

    @property
    def target(self) -> Literal["vault", "app"]:
        return "vault" if self.policy == "ordinary" else "app"

    def require_vault_write(self) -> None:
        if self.target != "vault":
            raise LearningError("vault_protected" if self.policy == "protected" else "read_only")


def result_id(proposal_id: str) -> str:
    """The memory id an approved add writes: fixed per proposal, so a retry meets its own
    first write rather than adding a second record."""
    return str(uuid.uuid5(_RESULT_NAMESPACE, proposal_id))


class BotLearning:
    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkspaceService,
        bots: BotService,
        memories: MemoryService,
        vault: VaultService,
        data_dir: Path,
        *,
        tasks: set[asyncio.Task[Any]],
        app_records: MemoryService | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        claude_homes: tuple[Path, ...] = (),
    ) -> None:
        """`claude_homes` (`bot_fence.claude_code_homes`) go into every Bot session's fence and
        guard."""
        self.store = store
        self.claude_homes = claude_homes
        self.workspaces = workspaces
        self.bots = bots
        self.memories = memories
        self.app_records = app_records
        self.vault = vault
        self.data_dir = data_dir
        self.now = now
        self.episodes = EpisodeStore(store)
        self.proposals = ProposalStore(store)
        self.recorder = EpisodeRecorder(self.episodes, tasks=tasks, now=now)
        self.skills: SkillProposalService | None = None
        self._recalled: dict[str, tuple[str, ...]] = {}
        self._working: dict[str, str] = {}  # the Bot of each watched session in a turn
        self._lock = threading.Lock()
        self._deciding: set[str] = set()
        self._importing = threading.Lock()
        # The fence of each session's running process; an entry goes with its process.
        self._fences: weakref.WeakValueDictionary[str, WriteFence] = weakref.WeakValueDictionary()

    def _stamp(self) -> str:
        return stamp(self.now())

    def fence(
        self,
        session_id: str,
        *,
        mcp_off: Callable[[str], McpOff],
        own: Callable[[str], frozenset[str]],
    ) -> WriteFence | None:
        """Blocks. None for a session no Bot owns. `mcp_off` reads what a Bot (by its id) has
        switched off, at every MCP call; `own` reads a session's own app server names, here,
        once, and an error from it propagates so the session does not start ungated."""
        try:
            info = self.episodes.session(session_id)
        except StateError, OSError:
            raise LearningError("binding_unavailable") from None
        if info is None:
            return None
        agent = next((record for record in PROVIDERS if record.id == info.runtime), None)
        if agent is None:
            raise LearningError("binding_unavailable")
        try:
            workspace = self.workspaces.get(info.workspace_id)
        except WorkspaceError:
            raise LearningError("workspace_missing") from None
        vault = Path(workspace.root.display)
        names: frozenset[str] = frozenset()
        if agent.watches_bot_chats:  # else EpisodeRecorder observes its turns by itself
            names = own(session_id)
            with self._lock:
                lessons = self._recalled.get(session_id, ())
            self.recorder.watch(session_id, info, lessons)
        fence = WriteFence(
            FenceRoots(
                cwd=vault,
                vault=vault,
                app_memory=self.data_dir / BOT_MEMORY_FOLDER,
                claude_homes=self.claude_homes,
            ),
            tainted=lambda: self.episodes.tainted(session_id, for_write=True),
            mark=lambda source: self.recorder.mark(session_id, info, source),
            mcp_off=lambda: mcp_off(info.bot_id),
            own=names,
            card_run=lambda: self._card_run(session_id),
            check_write=lambda path: self._check_write(session_id, path),
        )
        self._fences[session_id] = fence
        return fence

    def _check_write(self, session_id: str, path: Path) -> str | None:
        """Other Bot sessions include chats running in a different vault. Compare
        resolved targets, and keep a plain check inside its own note even across links."""
        with self.store._connection() as connection:
            checks = connection.execute(
                "SELECT r.session_id,w.display_root,r.ref,EXISTS("
                "SELECT 1 FROM worktree_cards l JOIN bot_code_copies c "
                "ON c.worktree_id=l.worktree_id WHERE l.vault_id=r.workspace_id "
                "AND l.card_key=r.card_key AND c.state='bound' AND l.linked_at<=r.started_at) "
                "FROM card_runs r JOIN workspaces w ON w.workspace_id=r.workspace_id "
                "WHERE r.kind='check' AND (r.state='live' OR r.session_id=?)",
                (session_id,),
            ).fetchall()
        if not checks:
            return None
        target = path.resolve()
        for holder, root, ref, code in checks:
            note = Path(root).resolve() / ref
            if holder == session_id:
                if not code and target != note:
                    return MSG_CHECK_NOTE
            elif target == note or (target.exists() and note.exists() and target.samefile(note)):
                return MSG_CHECK_HELD
        return None

    def _card_run(self, session_id: str) -> bool:
        """Blocks. Whether the session has a card run the app started; a read error propagates,
        so the fence refuses the write."""
        with self.store._connection() as connection:
            return card_runs.app_card_run(connection, session_id)

    def observe(self, session_id: str, envelope: dict[str, Any]) -> None:
        self.recorder.observe(session_id, envelope)
        kind = envelope.get("type")
        if kind == "turn.started":
            info = self.recorder.watching(session_id)
            if info is not None:
                with self._lock:
                    self._working[session_id] = info.bot_id
        elif kind in ("turn.done", "session.closed"):
            with self._lock:
                self._working.pop(session_id, None)

    def working(self, bot_id: str) -> bool:
        """Whether a watched session of this Bot is in the middle of a turn."""
        with self._lock:
            return bot_id in self._working.values()

    def records(self, workspace_id: str) -> tuple[MemoryItem, ...]:
        """Read both stores across policy changes. Only the vault supplies the owner's profile.
        A listing cut short raises: a Bot would lose the unseen records without a word."""
        items = self.memories.complete(workspace_id)
        if self.app_records is None:
            return items
        return items + tuple(
            item
            for item in self.app_records.complete(workspace_id)
            if (item.fields.creator or "").startswith("bot:")
        )

    def recall_text(self, workspace_id: str, bot_id: str, session_id: str) -> str:
        """Blocks. The recall blocks for this spawn, "" when the vault's records can't be read."""
        try:
            items = self.records(workspace_id)
            stats = self.proposals.stats(workspace_id, bot_id)
        except (MemoryServiceError, StateError) as error:
            log.warning("Bot recall skipped: %s", type(error).__name__)
            with self._lock:  # this start gets no lesson, so none counts as used in it
                self._recalled.pop(session_id, None)
            return ""
        recall = compose(items, bot_id, stats, self.now())
        with self._lock:
            self._recalled[session_id] = recall.lesson_ids
        return recall.text

    def untaint(self, session_id: str) -> bool:
        """Blocks. Clear the session's own mark, in the store and in its open chat."""
        removed = self.episodes.untaint(session_id)
        self.recorder.forget_taint(session_id)
        fence = self._fences.get(session_id)
        if fence is not None:
            fence.forget_taint()
        return removed

    def bot(self, bot_id: str) -> dict[str, Any]:
        try:
            return self.bots.get(bot_id)
        except BotError as error:
            raise LearningError(error.code) from None

    def admission(self, workspace_id: str) -> Admission:
        """Where to put a new Bot record for this saved vault."""
        try:
            workspace = self.workspaces.get(workspace_id)
        except WorkspaceError:
            raise LearningError("workspace_missing") from None
        if not workspace.persistent or (
            workspace.policy != "ordinary" and self.app_records is None
        ):
            raise LearningError("vault_not_ordinary")
        return Admission(
            workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            Path(workspace.root.display),
            workspace.policy,
        )

    def open_proposals(self) -> dict[str, Any]:
        """Open proposals for the active saved vault, with card refs for its own sessions."""
        try:
            active = self.workspaces.resolve_active().workspace
        except WorkspaceError:
            raise LearningError("not_active") from None
        if not active.persistent:
            raise LearningError("vault_not_ordinary")
        workspace_id = active.workspace_id
        self.admission(workspace_id)
        proposals = [
            {**summary(stored), "bot_id": stored.bot_id}
            for stored in self.proposals.open_in(workspace_id)
        ]
        sessions = {e["session_id"] for p in proposals for e in p["evidence"]}
        if sessions:
            marks = ",".join("?" for _ in sessions)
            with self.store._connection() as connection:
                cards = dict(
                    connection.execute(
                        "SELECT session_id,ref FROM card_runs WHERE workspace_id=? "
                        f"AND session_id IN ({marks})",
                        (workspace_id, *sessions),
                    )
                )
            for proposal in proposals:
                for evidence in proposal["evidence"]:
                    evidence["card"] = cards.get(evidence["session_id"])
        return {"workspace_id": workspace_id, "proposals": proposals}

    def overview(self, bot_id: str) -> dict[str, Any]:
        """Blocks. The Bot's runs, proposals, lessons and tainted sessions."""
        bot = self.bot(bot_id)
        workspace_id = bot["workspace_id"]
        stats = self.proposals.stats(workspace_id, bot_id)
        lessons: list[dict[str, Any]] = []
        records_readable = True
        try:
            records_kept = self.admission(workspace_id).target
        except LearningError:
            records_kept = None
        try:
            items = self.records(workspace_id)
        except MemoryServiceError:
            items, records_readable = (), False
        mine = creator_for(bot_id)
        left_out = compose(items, bot_id, stats, self.now()).left_out
        for item in items:
            if item.fields.creator != mine or item.state == "retired":
                continue
            stat = stats.get(item.fields.id)
            lessons.append(
                {
                    "memory_id": item.fields.id,
                    "ref": item.ref,
                    "state": item.state,
                    "claim": item.claim,
                    "uses": stat.uses if stat else 0,
                    "helpful": stat.helpful if stat else 0,
                    "harmful": stat.harmful if stat else 0,
                    "last_used_at": stat.last_used_at if stat else None,
                    "no_room": item.fields.id in left_out,
                }
            )
        return {
            "bot_id": bot_id,
            "workspace_id": workspace_id,
            "records_readable": records_readable,
            "records_kept": records_kept,
            "runs": [run.__dict__ for run in self.proposals.runs(bot_id)],
            "proposals": [summary(stored) for stored in self.proposals.listing(bot_id)],
            "records": lessons,
            "tainted_sessions": self.episodes.tainted_sessions(bot_id),
            "episodes": {
                "unreflected": self.episodes.count(bot_id, after=None, reflected=False),
                "last_finished_at": self.episodes.last_finished(bot_id),
            },
            "legacy_files": self._legacy_count(workspace_id, bot_id) if records_kept else 0,
        }

    async def _claim(self, proposal_id: str) -> Stored:
        with self._lock:
            if proposal_id in self._deciding:
                raise LearningError("conflict")
            self._deciding.add(proposal_id)
        try:
            return await run_sync(self.proposals.get, proposal_id)
        except BaseException:
            self._release(proposal_id)
            raise

    def _release(self, proposal_id: str) -> None:
        with self._lock:
            self._deciding.discard(proposal_id)

    async def reject(self, proposal_id: str) -> None:
        stored = await self._claim(proposal_id)
        try:
            if stored.state != "open":
                raise LearningError("conflict")
            await run_sync(
                lambda: self.proposals.decide(
                    proposal_id, expected="open", state="rejected", now=self._stamp()
                )
            )
        finally:
            self._release(proposal_id)

    async def apply(self, proposal_id: str) -> str:
        """Apply one open proposal; answers its new state (`applied` or `stale`)."""
        stored = await self._claim(proposal_id)
        try:
            if stored.state != "open":
                raise LearningError("conflict")
            admission = await run_sync(self.admission, stored.workspace_id)
            try:
                result = await self._write(stored, admission)
            except MemoryServiceError as error:
                if error.code not in STALE_CODES:
                    raise LearningError(error.code) from None
                await run_sync(
                    lambda: self.proposals.decide(
                        proposal_id, expected="open", state="stale", now=self._stamp()
                    )
                )
                return "stale"
            await run_sync(
                lambda: self.proposals.decide(
                    proposal_id,
                    expected="open",
                    state="applied",
                    now=self._stamp(),
                    result_id=result,
                )
            )
            return "applied"
        finally:
            self._release(proposal_id)

    def _holder(
        self, admission: Admission, memory_id: str, bot_id: str
    ) -> tuple[MemoryService, MemoryItem | None]:
        """Check the exact ref in both stores. A partial scan cannot establish absence."""
        vault = self.memories.lookup(admission.workspace_id, memory_id)
        if self.app_records is not None:
            app = self.app_records.lookup(admission.workspace_id, memory_id)
            if app is not None:
                if vault is not None or app.fields.creator != creator_for(bot_id):
                    raise MemoryServiceError("conflict")
                return self.app_records, app
        return self.memories, vault

    async def _write(self, stored: Stored, admission: Admission) -> str | None:
        body = stored.body
        args = (admission.workspace_id, admission.policy_revision, admission.root_physical_id)
        op = stored.op
        if op in ADD_OPS:
            if op == "profile_add":
                admission.require_vault_write()
            memory_id = result_id(stored.proposal_id)
            # A previous try may have saved the record before the decision committed. Its
            # original store still owns it even if today's policy selects the other one.
            holder, existing = await run_sync(self._holder, admission, memory_id, stored.bot_id)
            if existing is None:
                if admission.target == "app":
                    if self.app_records is None:
                        raise LearningError("vault_not_ordinary")
                    holder = self.app_records
            else:
                _verify_add(stored, existing, allow_pending=True)
                if existing.state == "active":
                    return memory_id
                # A cut between publication and review left these bytes pending. The original
                # service rechecks its review and the exact bytes before recording approval.
                if holder is self.memories:
                    admission.require_vault_write()
            written = await holder.write_approved(
                *args,
                memory_id=memory_id,
                kind="owner" if op == "profile_add" else "assistant",
                claim=body["claim"],
                sources=_sources(body),
                creator=None if op == "profile_add" else creator_for(stored.bot_id),
            )
            return written.memory_id
        if stored.target_id is None or stored.target_sha256 is None:
            raise LearningError("corrupt")
        holder, item = await run_sync(self._holder, admission, stored.target_id, stored.bot_id)
        if item is None:
            raise MemoryServiceError("missing_note")
        if holder is self.memories:
            admission.require_vault_write()
        if op == "record_retire":
            await holder.retire(
                admission.workspace_id,
                stored.target_id,
                stored.target_sha256,
                admission.policy_revision,
                admission.root_physical_id,
            )
            return None
        try:
            corrected = await holder.correct(
                admission.workspace_id,
                stored.target_id,
                stored.target_sha256,
                body["claim"],
                admission.policy_revision,
                admission.root_physical_id,
                sources=_sources(body),
            )
        except MemoryServiceError as error:
            if error.code != "already_corrected":
                raise
            replacement_id = error.extra["replacement_id"]
        else:
            return corrected.record.memory_id
        # A previous try may have saved this proposal's replacement and then failed to retire
        # the old record. Finish that one; a correction from anywhere else makes this stale.
        replacement = await run_sync(holder.lookup, admission.workspace_id, replacement_id)
        if (
            replacement is None
            or replacement.state != "active"
            or replacement.claim != body["claim"]
            or replacement.fields.creator != creator_for(stored.bot_id)
            or replacement.fields.sources != tuple(_sources(body))
        ):
            raise MemoryServiceError("conflict")
        await holder.retire(
            admission.workspace_id,
            stored.target_id,
            stored.target_sha256,
            admission.policy_revision,
            admission.root_physical_id,
            retired_by=replacement_id,
        )
        return replacement_id

    async def undo(self, proposal_id: str) -> None:
        """Retire the record an applied add wrote; other ops have no undo. A record that is not
        what the add wrote any more is refused with `record_changed`."""
        stored = await self._claim(proposal_id)
        try:
            if stored.state != "applied" or stored.op not in ADD_OPS or not stored.result_id:
                raise LearningError("not_undoable")
            admission = await run_sync(self.admission, stored.workspace_id)
            try:
                holder, item = await run_sync(
                    self._holder, admission, stored.result_id, stored.bot_id
                )
                if item is not None and item.fields.retired_by is not None:
                    raise LearningError("corrected")
                if item is not None and item.state != "retired":
                    _verify_add(stored, item)
                    if holder is self.memories:
                        admission.require_vault_write()
                    await holder.retire(
                        admission.workspace_id,
                        item.fields.id,
                        item.sha256,
                        admission.policy_revision,
                        admission.root_physical_id,
                    )
            except MemoryServiceError as error:
                changed = error.code == "conflict"
                raise LearningError("record_changed" if changed else error.code) from None
            await run_sync(
                lambda: self.proposals.decide(
                    proposal_id, expected="applied", state="undone", now=self._stamp()
                )
            )
        finally:
            self._release(proposal_id)

    def offer_skills(self, workspace_id: str, bot_id: str, bot_name: str) -> int:
        """Blocks. Offer each of the Bot's active lessons used at least SKILL_USES times, found
        helpful SKILL_MARGIN more times than harmful, with helpful scores from at least
        SKILL_SCORE_SESSIONS sessions (`ProposalStore.helpful_sessions`; counts from before the
        score ledger name no session), as a skill proposal (`SkillProposalService`, its
        `repeated_request` trigger) naming the sessions it was learned from. A name already held
        by a proposal or a skill is left alone. Answers how many were offered."""
        if self.skills is None:
            return 0
        stats = self.proposals.stats(workspace_id, bot_id)
        agreed = self.proposals.helpful_sessions(workspace_id, bot_id)
        try:
            items = self.records(workspace_id)
        except MemoryServiceError:
            return 0
        offered = 0
        for item in items:
            stat = stats.get(item.fields.id)
            lesson = lesson_body.parse(item.claim)
            if (
                item.state != "active"
                or item.fields.creator != creator_for(bot_id)
                or lesson is None
                or stat is None
                or stat.uses < SKILL_USES
                or stat.helpful - stat.harmful < SKILL_MARGIN
                or agreed.get(item.fields.id, 0) < SKILL_SCORE_SESSIONS
            ):
                continue
            sessions = [
                source.session
                for source in item.fields.sources
                if isinstance(source, SessionSource)
            ][:MAX_SKILL_SESSIONS]
            if not sessions:
                continue
            try:
                self.skills.create(
                    workspace_id,
                    skill_text(item.fields.id, lesson, bot_name),
                    "repeated_request",
                    sessions,
                    new_only=True,
                )
            except SkillProposalError:
                continue
            offered += 1
        return offered

    def _legacy_refs(self, workspace_id: str, bot_id: str) -> list[str]:
        """This Bot's earlier memory file refs, sorted, within its own `bot-memory/<bot_id>/`
        folder - never a whole-vault scan, which could stop (`VaultService.MAX_ENTRIES`,
        `MAX_VISITED_ITEMS`) before reaching it in a large vault."""
        area = _LegacyArea(self.workspaces, bot_id, self.data_dir)
        try:
            scan = area.scan(workspace_id)
        except VaultError:
            return []
        prefix = f"{BOT_MEMORY_FOLDER}/{bot_id}/"
        names = sorted(
            entry.ref
            for entry in scan.entries
            if entry.ref.casefold().endswith(".md")
            and PurePosixPath(entry.ref).name.casefold() != "memory.md"
        )
        return [f"{prefix}{name}" for name in names]

    def _legacy_count(self, workspace_id: str, bot_id: str) -> int:
        """How many of this Bot's earlier memory files exist in its folder: what the "Import
        earlier memory ({count} files)" label names. Cheap, since the overview reads this often
        - never decodes a proposal's sealed body, only lists the folder `_legacy_refs` already
        lists cheaply. A later import that finds nothing new among them still finishes as
        `nothing_new`, so this is a plain file count, not a prediction of what a click offers."""
        return len(self._legacy_refs(workspace_id, bot_id))

    def import_legacy(self, bot_id: str) -> Run:
        """Blocks. One import at a time: each must see what the one before offered."""
        with self._importing:
            return self._import_legacy(bot_id)

    def _import_legacy(self, bot_id: str) -> Run:
        """Up to MAX_IMPORT_FILES new `fact_add` proposals, one per earlier memory file
        of this Bot (its body, without frontmatter), reading at most MAX_IMPORT_READS of them in
        sorted order so a Bot with many earlier files is imported over several calls. A ref
        already behind an open, rejected or applied proposal (`ProposalStore.fact_add_notes`,
        every one, not the owner-facing window `listing` keeps) is skipped before it can spend
        any of that read budget - an approved file must not keep paying to be re-discovered as a
        duplicate of the kept record it became, which would starve the files behind it. Among
        the rest, skips a file whose claim repeats one already kept (and not retired), open, or
        rejected."""
        bot = self.bot(bot_id)
        workspace_id = bot["workspace_id"]
        admission = self.admission(workspace_id)
        refs = self._legacy_refs(workspace_id, bot_id)
        if not refs:
            raise LearningError("nothing_to_import")
        try:
            items = self.records(workspace_id)
        except MemoryServiceError as error:
            raise LearningError(error.code) from None
        seen = [gist(item.claim) for item in items if item.state != "retired"]
        noted: set[str] = set()
        for stored in self.proposals.fact_add_notes(bot_id):
            claim = stored.body.get("claim", "")
            if claim:
                seen.append(gist(claim))
            for note in stored.body.get("notes", []):
                if isinstance(note, dict) and isinstance(note.get("note"), str):
                    noted.add(note["note"])
        proposals: list[Proposal] = []
        area = self.vault
        prefix = ""
        if admission.target == "app":
            area = _LegacyArea(self.workspaces, bot_id, self.data_dir)
            prefix = f"{BOT_MEMORY_FOLDER}/{bot_id}/"
        read = 0
        for ref in refs:
            if len(proposals) >= MAX_IMPORT_FILES:
                break
            if ref in noted:
                continue  # already proposed: skip for free, never spending the read budget
            if read >= MAX_IMPORT_READS:
                break
            read += 1
            try:
                note = area.read(workspace_id, ref.removeprefix(prefix))
            except VaultError:
                continue
            claim = _body(note.source)
            if claim is None:
                continue
            new = gist(claim)
            if repeats(new, seen, DUPLICATE_FACT):
                continue
            seen.append(new)
            proposals.append(
                Proposal(
                    "fact_add",
                    claim,
                    (),
                    f"From this Bot's earlier memory file {ref}.",
                    notes=((ref, note.sha256),),
                )
            )
        run = self.proposals.start_run(workspace_id, bot_id, "import", "user", None, self._stamp())
        reason, stored_count, no_room = "internal", 0, 0
        try:
            stored_count, no_room = self.proposals.add(run, proposals, self._stamp())
            reason = "proposals_full" if no_room else "" if stored_count else "nothing_new"
        finally:
            self.proposals.finish_run(
                run.run_id,
                reason=reason,
                episodes=0,
                proposed=stored_count,
                rejected=read - stored_count - no_room,
                now=self._stamp(),
            )
        return run


class _LegacyArea(VaultService):
    """Limit the scan and each read to this Bot's earlier vault or app memory directory."""

    def __init__(self, workspaces: WorkspaceService, bot_id: str, data_dir: Path) -> None:
        super().__init__(workspaces)
        self._bot_id = bot_id
        self._data_dir = data_dir

    def _root(self, workspace_id: str) -> CanonicalRoot:
        try:
            workspace = self._workspaces.get(workspace_id)
            if workspace.policy == "ordinary":
                root = super()._root(workspace_id)
                area = Path(root.display, memory_ref(self._bot_id))
                levels = (area.parent, area)
            else:
                area = app_memory_directory(self._data_dir, workspace_id, self._bot_id)
                levels = (self._data_dir, area.parent.parent, area.parent, area)
        except (WorkspaceError, ValueError) as exc:
            raise VaultError("unknown_workspace") from exc
        for level in levels:
            try:
                info = level.lstat()
            except FileNotFoundError:
                raise VaultError("missing_folder") from None
            except OSError as exc:
                raise VaultError("root_unavailable") from exc
            if _is_reparse(info) or not stat.S_ISDIR(info.st_mode):
                raise VaultError("unsafe_path")
        try:
            return canonical_root(str(area), deny=())
        except WorkspaceError as exc:
            raise VaultError("root_unavailable") from exc


def skill_text(memory_id: str, lesson: lesson_body.Lesson, bot_name: str) -> str:
    """The `SKILL.md` a proven lesson is offered as: named by its record, described by its
    trigger, its action and first example as the body."""
    trigger = " ".join(lesson.trigger.split()).replace('"', "'")
    description = f"{trigger} (a lesson {' '.join(bot_name.split())} learned)"[:200]
    # `native_assets._frontmatter` reads no backslash inside quotes and ends at any `---`.
    description = re.sub("-{3,}", "-", description.replace("\\", "/"))
    lines = [
        "---",
        f"name: lesson-{memory_id[:8]}",
        f"description: {json.dumps(description, ensure_ascii=False)}",
        "---",
        "",
        f"# {trigger}",
        "",
        lesson.action,
    ]
    if lesson.examples:
        lines += ["", f'Example from earlier work: "{lesson.examples[0]}"']
    return "\n".join(lines) + "\n"


def _body(source: str) -> str | None:
    """A memory file's text as one record claim: frontmatter dropped, blank lines and trailing
    spaces dropped; None when nothing is left or it is too large for a record."""
    text = source.lstrip("﻿").replace("\r\n", "\n")
    lines = text.split("\n")
    if lines and lines[0].strip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
        if end is not None:
            lines = lines[end + 1 :]
    claim = "\n".join(line.rstrip() for line in lines if line.strip())
    if not claim or "\r" in claim:
        return None
    if (
        len(claim.encode("utf-8")) > memory_record.MAX_CLAIM_BYTES
        or claim.count("\n") >= MAX_IMPORT_LINES
    ):
        return None
    return claim


def _verify_add(stored: Stored, item: MemoryItem, *, allow_pending: bool = False) -> None:
    """Check the exact addition, including its original attribution, before replay or undo."""
    if item.state != "active" and not (allow_pending and item.state == "pending"):
        raise MemoryServiceError("conflict")
    owner = stored.op == "profile_add"
    created = item.fields.created
    expected = memory_record.Fields(
        result_id(stored.proposal_id),
        "owner" if owner else "assistant",
        "vault",
        "approved",
        created,
        reviewed=created,
        creator=None if owner else creator_for(stored.bot_id),
        sources=tuple(_sources(stored.body)),
    )
    if item.fields != expected or item.claim != stored.body["claim"]:
        raise MemoryServiceError("conflict")
    content = memory_record.compose(expected, item.claim).encode("utf-8")
    if hashlib.sha256(content).hexdigest() != item.sha256:
        raise MemoryServiceError("conflict")


def _sources(body: dict[str, Any]) -> list[Source]:
    sources: list[Source] = []
    seen: set[str] = set()
    for item in body.get("evidence", []):
        session = item.get("session_id")
        if isinstance(session, str) and session not in seen:
            seen.add(session)
            sources.append(SessionSource(session))
    for item in body.get("notes", []):
        if isinstance(item, dict) and isinstance(item.get("note"), str):
            sources.append(NoteSource(item["note"], item["sha256"]))
    return sources[: memory_record.MAX_SOURCES]
