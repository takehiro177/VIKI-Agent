"""App-owned Bot links and result metadata. Provider history and permissions stay native."""

from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, get_args

from viki_agent.app.settings import SettingsError, forget_codex_bots, landing_configured
from viki_agent.automation.routines import (
    LISTED_ROUTINES,
    MAX_ROUTINES,
    RoutineError,
    RoutineService,
    decode_revision,
    parse_stamp,
    stamp,
)
from viki_agent.conversations.drafts import require_private_store
from viki_agent.decision_loop.rules import ELIGIBLE, REASONS
from viki_agent.events import BotRole
from viki_agent.messaging.card_runs import (
    LANDING_HOLDS_SQL,
    REMOVED_PROOF,
    end_removed_bot,
    rows_for_bot,
)
from viki_agent.persistence.bot_schemas import LEARNING_TABLES
from viki_agent.profiles.service import MAX_INTEGER, ProfileError, ProfileService
from viki_agent.profiles.service import _id as profile_id
from viki_agent.profiles.service import _revision as profile_revision
from viki_agent.storage import SessionStore
from viki_agent.vaults.vault import VaultError
from viki_agent.workspaces import WorkspaceError, WorkspaceService

_LOGGER = logging.getLogger(__name__)
MAX_BOTS = 64
MAX_BOT_THREADS = 50
DELIVERY_STATES = ("held", "off", "unavailable", "sending", "sent", "failed", "unknown")
DELIVERY_REASONS = (
    "none",
    "off",
    "held",
    "not_connected",
    "workspace_mismatch",
    "stale_bot",
    "stale_consent",
    "policy_changed",
    "app_closing",
    "send_failed",
    "send_unknown",
    "unsupported_outcome",
    "capacity",
)
# The window refuses a Bots list naming more projects than this.
MAX_LISTED_PROJECTS = 256


# The owner rule: a current Bot owns its own chat, every session its memory names, and every bound
# chat on its profile and vault that no other Bot's memory claims.
_OWNED = (
    "owned(session_id,bot_id) AS (SELECT chat_session_id,bot_id FROM bots "
    "UNION SELECT m.session_id,m.bot_id FROM session_bot_memory m "
    "JOIN bots bot ON bot.bot_id=m.bot_id "
    "UNION SELECT b.session_id,bot.bot_id FROM session_profile_bindings b "
    "JOIN bots bot ON bot.profile_id=b.profile_id AND bot.workspace_id=b.workspace_id "
    "WHERE NOT EXISTS (SELECT 1 FROM session_bot_memory owner "
    "WHERE owner.session_id=b.session_id AND owner.bot_id!=bot.bot_id))"
)
# The "interactive chat" rule, once, over the aliases b (session_profile_bindings), s (sessions)
# and bot (bots): shared by `threads` and `session_owners`, so a role "chat" is exactly a listed
# thread. A known routine origin stays excluded after its attempts are pruned; a Bot thread's
# member is a run, not a chat of its own.
_INTERACTIVE = (
    "b.profile_id=bot.profile_id AND b.workspace_id=bot.workspace_id AND s.origin='profile' "
    "AND b.session_id<>bot.chat_session_id AND b.launch_origin<>'routine' "
    "AND NOT EXISTS (SELECT 1 FROM task_attempts t WHERE t.session_id=b.session_id) "
    "AND NOT EXISTS (SELECT 1 FROM session_bot_memory owner "
    "WHERE owner.session_id=b.session_id AND owner.bot_id<>bot.bot_id) "
    # `NOT IN`, not a correlated `NOT EXISTS`: the member list does not depend on the row, so
    # SQLite reads it once per statement instead of scanning the table for every owned session
    # (its only index starts with `thread_id`). The column is NOT NULL, so `NOT IN` cannot turn
    # unknown.
    "AND b.session_id NOT IN (SELECT session_id FROM bot_thread_sessions)"
)
# Kept as module constants so a test can ask SQLite for each statement's query plan.
_OWNERS_SQL = (
    "WITH " + _OWNED + " SELECT o.session_id,o.bot_id,"
    "CASE WHEN o.session_id=bot.chat_session_id THEN 'main' "
    "WHEN EXISTS (SELECT 1 FROM session_profile_bindings b "
    "JOIN sessions s ON s.session_id=b.session_id "
    "WHERE b.session_id=o.session_id AND " + _INTERACTIVE + ") THEN 'chat' "
    "ELSE 'run' END "
    "FROM owned o JOIN bots bot ON bot.bot_id=o.bot_id "
    # The main chat sorts first, so it wins if a corrupt store names two owners.
    "ORDER BY o.session_id,(o.session_id=bot.chat_session_id) DESC,o.bot_id"
)
_THREADS_SQL = (
    "SELECT b.session_id,b.profile_revision,b.created_at,b.native_started,"
    "coalesce(m.title,'') AS title,coalesce(m.archived,0) AS archived "
    "FROM bots bot JOIN session_profile_bindings b "
    "ON b.profile_id=bot.profile_id AND b.workspace_id=bot.workspace_id "
    "JOIN sessions s ON s.session_id=b.session_id "
    "LEFT JOIN session_metadata m ON m.session_id=b.session_id AND m.scope=? "
    "WHERE bot.bot_id=? AND " + _INTERACTIVE + " "
    "ORDER BY b.created_at DESC,b.session_id DESC LIMIT ?"
)


class BotError(ValueError):
    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


def _id(value: object, *, code: str = "invalid_input") -> str:
    try:
        return profile_id(value)
    except ProfileError:
        raise BotError(code) from None


def _revision(value: object, *, code: str = "invalid_input") -> int:
    try:
        return profile_revision(value)
    except ProfileError:
        raise BotError(code) from None


def _record(row: sqlite3.Row) -> dict[str, Any]:
    result = dict(row)
    for key in ("bot_id", "profile_id", "workspace_id", "chat_session_id"):
        _id(result[key], code="corrupt")
    _revision(result["state_revision"], code="corrupt")
    digest = result["request_hash"]
    if (
        not isinstance(digest, str)
        or len(digest) != 64
        or any(ch not in "0123456789abcdef" for ch in digest)
    ):
        raise BotError("corrupt")
    try:
        parse_stamp(result["created_at"])
        parse_stamp(result["updated_at"])
    except ValueError:
        raise BotError("corrupt") from None
    return result


def _delivery_values(attention: str, reason: str, state: str, delivery_reason: str) -> None:
    if (
        attention not in ELIGIBLE
        or reason not in REASONS
        or state not in DELIVERY_STATES
        or delivery_reason not in DELIVERY_REASONS
    ):
        raise BotError("invalid_input")


def unchecked_codex(connection: sqlite3.Connection, workspace_id: str) -> bool:
    """Whether a Codex chat of one of the vault's Bots can run without VIKI Agent's checks. Every
    new Codex Bot chat starts in a checked mode, and no Codex Bot process starts without them;
    only "Approve for me" (`auto_review`), saved per chat, turns them off."""
    return (
        connection.execute(
            "SELECT 1 FROM bots b JOIN session_bot_memory m ON m.bot_id=b.bot_id "
            "JOIN session_profile_bindings p ON p.session_id=m.session_id "
            "LEFT JOIN sessions s ON s.session_id=m.session_id "
            "WHERE b.workspace_id=? AND p.workspace_id=b.workspace_id AND p.runtime='codex' "
            "AND coalesce(s.mode,'') NOT IN ('ask','full_access') LIMIT 1",
            (workspace_id,),
        ).fetchone()
        is not None
    )


class BotService:
    def __init__(
        self,
        store: SessionStore,
        profiles: ProfileService,
        routines: RoutineService,
        workspaces: WorkspaceService,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.store, self.profiles, self.routines, self.workspaces = (
            store,
            profiles,
            routines,
            workspaces,
        )
        self.now = now
        self._auto_cards: Callable[[], frozenset[tuple[str, str]]] | None = None
        self._published_cards: Callable[[], frozenset[tuple[str, str]]] | None = None
        self._launch_check: Callable[[str], dict[str, str | None] | None] | None = None
        self._read_kanban: Callable[[str], frozenset[str]] | None = None

    def bind_launch_check(self, check: Callable[[str], dict[str, str | None] | None]) -> None:
        """Give each Bots-list row `launch`: `check(bot_id)` (`ProfileLaunchService.launch_check`,
        None when the Bot's profile can start a chat) for a Bot of the active vault, else None.
        Unbound: no `launch` key."""
        self._launch_check = check

    @staticmethod
    def _launch(
        check: Callable[[str], dict[str, str | None] | None], bot_id: str
    ) -> dict[str, str | None] | None:
        """`check(bot_id)`; a failure logs its type only and reads None, so the list still
        answers."""
        try:
            return check(bot_id)
        except Exception as error:
            _LOGGER.warning("bot launch check failed: %s", type(error).__name__)
            return None

    def bind_auto_cards(self, read: Callable[[], frozenset[tuple[str, str]]]) -> None:
        """Mark Bots-list runs of cards the card line started by itself; unbound reads empty."""
        self._auto_cards = read

    def _auto(self) -> frozenset[tuple[str, str]]:
        if self._auto_cards is None:
            return frozenset()
        try:
            return frozenset(self._auto_cards())
        except Exception:
            return frozenset()

    def bind_kanban(self, read: Callable[[str], frozenset[str]]) -> None:
        """Give `list(kanban=True)` the card refs Kanban shows for a workspace id."""
        self._read_kanban = read

    def _kanban_refs(self, workspace_id: str | None) -> frozenset[str]:
        """The vault's card refs; none while unbound, or unreadable, as Kanban is then."""
        if self._read_kanban is None or workspace_id is None:
            return frozenset()
        try:
            return self._read_kanban(workspace_id)
        except VaultError:
            return frozenset()

    def bind_published_cards(self, read: Callable[[], frozenset[tuple[str, str]]]) -> None:
        """Mark Bots-list runs of cards the card line published by itself; unbound reads empty."""
        self._published_cards = read

    def _published(self) -> frozenset[tuple[str, str]]:
        if self._published_cards is None:
            return frozenset()
        try:
            return frozenset(self._published_cards())
        except Exception:
            return frozenset()

    def _stamp(self) -> str:
        moment = self.now()
        if moment.tzinfo is None or moment.utcoffset() is None:
            raise BotError("unavailable")
        value = stamp(moment)
        try:
            parse_stamp(value)
        except ValueError:
            raise BotError("unavailable") from None
        return value

    @staticmethod
    def _one(connection: sqlite3.Connection, bot_id: str) -> dict[str, Any]:
        row = connection.execute("SELECT * FROM bots WHERE bot_id=?", (bot_id,)).fetchone()
        if row is None:
            raise BotError("not_found")
        return _record(row)

    @staticmethod
    def _registry(connection: sqlite3.Connection) -> list[dict[str, Any]]:
        rows = connection.execute(
            "SELECT * FROM bots ORDER BY created_at,bot_id LIMIT 65"
        ).fetchall()
        if len(rows) > MAX_BOTS:
            raise BotError("corrupt")
        return [_record(row) for row in rows]

    @staticmethod
    def _public_record(row: dict[str, Any]) -> dict[str, Any]:
        return {key: value for key, value in row.items() if key != "request_hash"}

    def record(self, bot_id: str) -> dict[str, Any]:
        bot_id = _id(bot_id)
        require_private_store(self.store)
        with self.store._connection() as connection:
            connection.row_factory = sqlite3.Row
            return self._public_record(self._one(connection, bot_id))

    def find(self, profile_id: str, workspace_id: str) -> dict[str, Any] | None:
        profile_id, workspace_id = _id(profile_id), _id(workspace_id)
        require_private_store(self.store)
        with self.store._connection() as connection:
            connection.row_factory = sqlite3.Row
            row = connection.execute(
                "SELECT * FROM bots WHERE profile_id=? AND workspace_id=?",
                (profile_id, workspace_id),
            ).fetchone()
            return None if row is None else self._public_record(_record(row))

    def _routine_rows(self, connection: sqlite3.Connection) -> list[dict[str, Any]]:
        rows = connection.execute(
            "SELECT r.routine_id,r.state,r.current_revision,r.state_revision,v.revision,v.format,"
            "v.schedule,v.body,v.body_bytes,v.body_sha256 FROM routines r "
            "LEFT JOIN routine_revisions v ON v.routine_id=r.routine_id "
            f"AND v.revision=r.current_revision WHERE {LISTED_ROUTINES} "
            "ORDER BY r.created_at,r.routine_id LIMIT 65"
        ).fetchall()
        if len(rows) > MAX_ROUTINES:
            raise BotError("corrupt")
        result = []
        for row in rows:
            current = dict(row)
            _id(current["routine_id"], code="corrupt")
            _revision(current["current_revision"], code="corrupt")
            _revision(current["state_revision"], code="corrupt")
            if current["revision"] != current["current_revision"]:
                raise BotError("corrupt")
            try:
                current["document"] = decode_revision(current)
            except RoutineError as error:
                raise BotError(error.code) from None
            result.append(current)
        return result

    def _project(self, rows: list[dict[str, Any]], *, kanban: bool = False) -> list[dict[str, Any]]:
        if not rows:
            return []
        try:
            active_id = self.workspaces.resolve_active().workspace.workspace_id
        except WorkspaceError:
            active_id = None
        with self.store._connection() as connection:
            connection.row_factory = sqlite3.Row
            routines = self._routine_rows(connection)
        refs = self._kanban_refs(active_id) if kanban else frozenset()
        result = []
        for row in rows:
            try:
                profile = self.profiles.get(row["profile_id"])
            except ProfileError as error:
                if error.code != "not_found":
                    raise BotError(error.code) from None
                profile = None
            with self.store._connection() as connection:
                connection.row_factory = sqlite3.Row
                workspace = connection.execute(
                    "SELECT * FROM workspaces WHERE workspace_id=?", (row["workspace_id"],)
                ).fetchone()
                projected_workspace = None
                if workspace is not None:
                    if workspace["kind"] != "vault":
                        raise BotError("corrupt")
                    projected_workspace = {
                        "name": workspace["name"],
                        "policy": workspace["policy"],
                        "active": active_id == row["workspace_id"],
                    }
                chat = self._chat(connection, row, workspace)
                latest = self._latest(connection, row["bot_id"])
                runs = rows_for_bot(
                    connection,
                    row["bot_id"],
                    auto=self._auto(),
                    published=self._published(),
                    kanban=refs if row["workspace_id"] == active_id else frozenset(),
                )
            pair = (row["profile_id"], row["workspace_id"])
            launch: dict[str, Any] = {}
            if (check := self._launch_check) is not None:
                launch["launch"] = (
                    self._launch(check, row["bot_id"]) if active_id == row["workspace_id"] else None
                )
            result.append(
                {
                    **self._public_record(row),
                    "profile": None
                    if profile is None
                    else {
                        "revision": profile["revision"],
                        "archived": profile["archived"],
                        "identity": profile["document"]["identity"],
                    },
                    "workspace": projected_workspace,
                    "chat": chat,
                    "routine_ids": [
                        item["routine_id"]
                        for item in routines
                        if (item["document"]["profile_id"], item["document"]["workspace_id"])
                        == pair
                    ],
                    "delivery": {"enabled": False, "available": False, "reason": "off"},
                    "latest_delivery": latest,
                    # This Bot's newest run per Kanban card, newest first (`rows_for_bot`).
                    "card_runs": runs,
                    **launch,
                }
            )
        return result

    @staticmethod
    def _chat(
        connection: sqlite3.Connection, row: dict[str, Any], workspace: sqlite3.Row | None
    ) -> dict[str, Any]:
        session = connection.execute(
            "SELECT origin FROM sessions WHERE session_id=?", (row["chat_session_id"],)
        ).fetchone()
        binding = connection.execute(
            "SELECT profile_id,profile_revision,workspace_id,native_started "
            "FROM session_profile_bindings WHERE session_id=?",
            (row["chat_session_id"],),
        ).fetchone()
        if (session is None) != (binding is None) or (
            session is not None and session["origin"] != "profile"
        ):
            raise BotError("corrupt")
        revision = None
        started = False
        if binding is not None:
            if (
                binding["profile_id"] != row["profile_id"]
                or binding["workspace_id"] != row["workspace_id"]
            ):
                raise BotError("corrupt")
            revision = _revision(binding["profile_revision"], code="corrupt")
            started = bool(binding["native_started"])
        archived = False
        if workspace is not None:
            scope = hashlib.sha256(workspace["canonical_key"].encode("utf-8")).hexdigest()
            metadata = connection.execute(
                "SELECT archived FROM session_metadata WHERE scope=? AND session_id=?",
                (scope, row["chat_session_id"]),
            ).fetchone()
            archived = metadata is not None and bool(metadata["archived"])
        return {"profile_revision": revision, "started": started, "archived": archived}

    def get(self, bot_id: str) -> dict[str, Any]:
        require_private_store(self.store)
        with self.store._connection() as connection:
            connection.row_factory = sqlite3.Row
            row = self._one(connection, _id(bot_id))
        return self._project([row])[0]

    def list(self, *, kanban: bool = False) -> list[dict[str, Any]]:
        """Every Bot. `kanban`: an active-vault Bot's `card_runs` also hold its run on every card
        Kanban shows, past the newest `MAX_BOT_ROWS`."""
        require_private_store(self.store)
        with self.store.shared_read():
            with self.store._connection() as connection:
                connection.row_factory = sqlite3.Row
                rows = self._registry(connection)
            return self._project(rows, kanban=kanban)

    def projects(self) -> list[dict[str, str]]:
        """Every registered project's folder id and slug, by slug, at most
        `MAX_LISTED_PROJECTS`: the slug map a Kanban card's tag resolves through."""
        require_private_store(self.store)
        return [
            {"workspace_id": project["workspace_id"], "slug": project["slug"]}
            for project in self.store.list_projects()[:MAX_LISTED_PROJECTS]
        ]

    def session_owners(self) -> dict[str, tuple[str, BotRole]]:
        """Every session a current Bot owns, as session id -> (bot id, role), older profile-pair
        chats included. A removed Bot's chats are not Bot chats, even when a new Bot takes its seat.

        The role is "main" for the Bot's own chat, "chat" for a session `threads` lists, and "run"
        for anything else it owns: a routine run, a shared-thread member, or a session owned by
        memory without an interactive binding on the Bot's profile and vault. A task thread of a
        Kanban card is a "chat".
        """
        require_private_store(self.store)
        with self.store._connection() as connection:
            rows = connection.execute(_OWNERS_SQL).fetchall()
        owners: dict[str, tuple[str, BotRole]] = {}
        for session_id, bot_id, role in rows:
            session_id = _id(session_id, code="corrupt")
            bot_id = _id(bot_id, code="corrupt")
            if role not in get_args(BotRole):
                raise BotError("corrupt")
            owners.setdefault(session_id, (bot_id, role))
        return owners

    def chat_session_ids(self) -> set[str]:
        """Chats a current Bot owns, by the owner rule `threads` uses, older profile-pair chats
        included. A removed Bot's chats are not Bot chats, even when a new Bot takes its seat.

        A Bot thread's member sessions are bound chats, so the memory and pair arms cover them.
        """
        return set(self.session_owners())

    def threads(self, bot_id: str) -> dict[str, Any]:
        """Chats for this Bot's profile and vault, unless owned by another Bot, a routine or a
        shared Bot thread.

        A known routine origin stays excluded after its attempts are pruned; an older binding
        of unknown origin keeps the attempt and owner filters without being called interactive.
        """
        require_private_store(self.store)
        with self.store._connection() as connection:
            connection.row_factory = sqlite3.Row
            bot = self._one(connection, _id(bot_id))
            workspace = connection.execute(
                "SELECT canonical_key FROM workspaces WHERE workspace_id=?",
                (bot["workspace_id"],),
            ).fetchone()
            if workspace is None:
                raise BotError("workspace_missing")
            scope = hashlib.sha256(workspace["canonical_key"].encode("utf-8")).hexdigest()
            rows = connection.execute(
                _THREADS_SQL, (scope, bot["bot_id"], MAX_BOT_THREADS + 1)
            ).fetchall()
        threads = []
        for row in rows[:MAX_BOT_THREADS]:
            _id(row["session_id"], code="corrupt")
            _revision(row["profile_revision"], code="corrupt")
            try:
                parse_stamp(row["created_at"])
            except ValueError:
                raise BotError("corrupt") from None
            title = row["title"]
            if not isinstance(title, str) or len(title) > 256 or any(ord(c) < 32 for c in title):
                raise BotError("corrupt")
            threads.append(
                {
                    "session_id": row["session_id"],
                    "profile_revision": row["profile_revision"],
                    "created_at": row["created_at"],
                    "started": bool(row["native_started"]),
                    "title": title,
                    "archived": bool(row["archived"]),
                }
            )
        return {
            "bot_id": bot["bot_id"],
            "threads": threads,
            "has_more": len(rows) > MAX_BOT_THREADS,
        }

    def require_chat_creation(self) -> None:
        """Refuse a chat's new Bot where `create` with `from_chat` would, before anything waits
        for the owner."""
        with self.store._connection() as connection:
            if landing_configured(connection):
                raise BotError("bot_creation_in_window")

    def create(
        self,
        bot_id: str,
        profile_id: str,
        expected_profile_revision: int,
        workspace_id: str,
        *,
        from_chat: bool = False,
    ) -> tuple[dict[str, Any], bool]:
        bot_id, profile_id, workspace_id = _id(bot_id), _id(profile_id), _id(workspace_id)
        expected_profile_revision = _revision(expected_profile_revision)
        request_hash = hashlib.sha256(
            json.dumps(
                {
                    "bot_id": bot_id,
                    "profile_id": profile_id,
                    "expected_profile_revision": expected_profile_revision,
                    "workspace_id": workspace_id,
                },
                sort_keys=True,
                separators=(",", ":"),
                ensure_ascii=True,
            ).encode("ascii")
        ).hexdigest()
        require_private_store(self.store)
        with self.store._connection() as connection:
            connection.row_factory = sqlite3.Row
            replay = connection.execute("SELECT * FROM bots WHERE bot_id=?", (bot_id,)).fetchone()
            if replay is not None:
                saved = _record(replay)
                if saved["request_hash"] != request_hash:
                    raise BotError("command_conflict")
                return self._project([saved])[0], True
        try:
            profile = self.profiles.get(profile_id)
        except ProfileError as error:
            raise BotError("profile_missing" if error.code == "not_found" else error.code) from None
        if profile["archived"]:
            raise BotError("profile_archived")
        if profile["current_revision"] != expected_profile_revision:
            raise BotError("profile_changed")
        try:
            workspace = self.workspaces.get(workspace_id)
        except WorkspaceError as error:
            raise BotError(
                "workspace_missing"
                if error.code == "unknown_workspace"
                else "workspace_unavailable"
            ) from None
        if not workspace.persistent or workspace.kind != "vault":
            raise BotError("workspace_unavailable")
        now, chat_id = self._stamp(), str(uuid.uuid4())
        replayed = False
        with self.store._connection(write=True) as connection:
            connection.row_factory = sqlite3.Row
            replay = connection.execute("SELECT * FROM bots WHERE bot_id=?", (bot_id,)).fetchone()
            if replay is not None:
                if _record(replay)["request_hash"] != request_hash:
                    raise BotError("command_conflict")
                replayed = True
            else:
                if from_chat and landing_configured(connection):
                    raise BotError("bot_creation_in_window")
                if connection.execute(
                    "SELECT 1 FROM session_bot_memory WHERE bot_id=? LIMIT 1", (bot_id,)
                ).fetchone():
                    # Historical bindings retain the removed Bot's identity and memory folder.
                    raise BotError("command_conflict")
                current = connection.execute(
                    "SELECT current_revision,archived FROM profiles WHERE profile_id=?",
                    (profile_id,),
                ).fetchone()
                if current is None:
                    raise BotError("profile_missing")
                if current["archived"]:
                    raise BotError("profile_archived")
                if current["current_revision"] != expected_profile_revision:
                    raise BotError("profile_changed")
                registered = connection.execute(
                    "SELECT revision,kind FROM workspaces WHERE workspace_id=?", (workspace_id,)
                ).fetchone()
                if registered is None:
                    raise BotError("workspace_missing")
                if registered["revision"] != workspace.revision or registered["kind"] != "vault":
                    raise BotError("workspace_unavailable")
                if connection.execute(
                    "SELECT 1 FROM bots WHERE profile_id=? AND workspace_id=?",
                    (profile_id, workspace_id),
                ).fetchone():
                    raise BotError("conflict")
                if connection.execute("SELECT count(*) FROM bots").fetchone()[0] >= MAX_BOTS:
                    raise BotError("capacity")
                # A stale window may have saved the old ID after removal. A newly
                # registered Bot must never inherit its previous owner's permissions.
                self._clear_agent_choices(connection, {bot_id}, now)
                connection.execute(
                    "INSERT INTO bots VALUES (?,?,?,?,?,1,?,?)",
                    (bot_id, profile_id, workspace_id, chat_id, request_hash, now, now),
                )
        return self.get(bot_id), replayed

    def _change(
        self, bot_id: str, expected_state_revision: int, *, new_chat: bool
    ) -> dict[str, Any]:
        bot_id, expected = _id(bot_id), _revision(expected_state_revision)
        now = self._stamp()
        require_private_store(self.store)
        with self.store._connection(write=True) as connection:
            connection.row_factory = sqlite3.Row
            row = self._one(connection, bot_id)
            if row["state_revision"] != expected:
                raise BotError("conflict")
            if expected == MAX_INTEGER:
                raise BotError("capacity")
            changed = connection.execute(
                "UPDATE bots SET state_revision=?,chat_session_id=?,updated_at=? "
                "WHERE bot_id=? AND state_revision=?",
                (
                    expected + 1,
                    str(uuid.uuid4()) if new_chat else row["chat_session_id"],
                    now,
                    bot_id,
                    expected,
                ),
            ).rowcount
            if changed != 1:
                raise BotError("conflict")
        return self.get(bot_id)

    def bump_revision(self, bot_id: str, expected_state_revision: int) -> dict[str, Any]:
        return self._change(bot_id, expected_state_revision, new_chat=False)

    def new_chat(self, bot_id: str, expected_state_revision: int) -> dict[str, Any]:
        return self._change(bot_id, expected_state_revision, new_chat=True)

    @staticmethod
    def _clear_agent_choices(connection: sqlite3.Connection, ids: set[str], now: str) -> None:
        try:
            forget_codex_bots(connection, ids, now)
        except SettingsError:
            raise BotError("settings_unavailable") from None

    def _forget(
        self, connection: sqlite3.Connection, rows: list[dict[str, Any]], now: str
    ) -> list[str]:
        if not rows:
            return []
        self._clear_agent_choices(connection, {row["bot_id"] for row in rows}, now)
        pairs = {(row["profile_id"], row["workspace_id"]) for row in rows}
        owned = [
            row
            for row in self._routine_rows(connection)
            if row["state"] == "enabled"
            and (row["document"]["profile_id"], row["document"]["workspace_id"]) in pairs
        ]
        for routine in owned:
            if routine["state_revision"] == MAX_INTEGER:
                raise BotError("capacity")
            changed = connection.execute(
                "UPDATE routines SET state='paused',state_revision=state_revision+1,"
                "enabled_since=NULL,updated_at=? WHERE routine_id=? "
                "AND current_revision=? AND state_revision=? AND state='enabled'",
                (
                    now,
                    routine["routine_id"],
                    routine["current_revision"],
                    routine["state_revision"],
                ),
            ).rowcount
            if changed != 1:
                raise BotError("conflict")
        for row in rows:
            connection.execute("DELETE FROM bot_deliveries WHERE bot_id=?", (row["bot_id"],))
            # Every chat copy of this Bot, main and task; a Bot thread's copy stays its group's.
            connection.execute(
                "UPDATE bot_code_copies SET state='released' "
                "WHERE bot_id=? AND state='bound' AND session_id IS NOT NULL",
                (row["bot_id"],),
            )
            # A code folder grant an older app recorded: nothing reads it.
            connection.execute("DELETE FROM bot_code_folders WHERE bot_id=?", (row["bot_id"],))
            # A removed Bot's verdict counts for nothing, and an older verdict its check had
            # superseded must not become the card's current proof again. Its other runs still
            # supersede: they stay.
            connection.execute(
                "UPDATE card_runs AS old SET verdict=NULL,reasons=NULL "
                "WHERE old.workspace_id=? AND old.verdict='PROVEN' AND EXISTS("
                "SELECT 1 FROM card_runs newer WHERE newer.bot_id=? AND newer.kind='check' "
                "AND newer.card_key=old.card_key AND newer.workspace_id=old.workspace_id "
                "AND newer.rowid>old.rowid)",
                (row["workspace_id"], row["bot_id"]),
            )
            connection.execute(
                "UPDATE card_runs SET verdict=NULL,"
                "reasons=CASE WHEN verdict='PROVEN' THEN ? END WHERE bot_id=?",
                (REMOVED_PROOF, row["bot_id"]),
            )
            end_removed_bot(connection, row["bot_id"], now)
            # The runs stay as history: they count toward a card's starts and hold a project
            # whose merge is not settled. Any other check with a proof leaves its review to
            # a new Verifier, unless the owner stopped it or its work has merged.
            connection.execute(
                "UPDATE card_runs SET interrupted=1 WHERE bot_id=? AND kind='check' "
                "AND proof_key IS NOT NULL AND owner_stopped IS NULL "
                "AND coalesce(landing,'') NOT IN ('merged','merged_other') "
                f"AND coalesce(landing,'') NOT IN {LANDING_HOLDS_SQL} "
                "AND (reasons=? OR NOT EXISTS(SELECT 1 FROM bot_episodes e "
                "WHERE e.session_id=card_runs.session_id))",
                (row["bot_id"], REMOVED_PROOF),
            )
            # What the Bot learned from and the proposals it left; approved records stay notes.
            for table in LEARNING_TABLES:
                if table in {"bot_session_taint", "bot_episodes"}:  # shared marks and card Stops
                    continue
                connection.execute(f"DELETE FROM {table} WHERE bot_id=?", (row["bot_id"],))
            changed = connection.execute(
                "DELETE FROM bots WHERE bot_id=? AND state_revision=?",
                (row["bot_id"], row["state_revision"]),
            ).rowcount
            if changed != 1:
                raise BotError("conflict")
        return [row["routine_id"] for row in owned]

    def remove(self, bot_id: str, expected_state_revision: int) -> dict[str, Any]:
        bot_id, expected = _id(bot_id), _revision(expected_state_revision)
        require_private_store(self.store)
        with self.store._connection(write=True) as connection:
            connection.row_factory = sqlite3.Row
            row = self._one(connection, bot_id)
            if row["state_revision"] != expected:
                raise BotError("conflict")
            paused = self._forget(connection, [row], self._stamp())
        return {"removed": True, "bot_id": bot_id, "paused_routine_ids": paused}

    def reset(self, workspace_id: str) -> dict[str, Any]:
        workspace_id = _id(workspace_id)
        require_private_store(self.store)
        with self.store._connection(write=True) as connection:
            connection.row_factory = sqlite3.Row
            rows = [
                row for row in self._registry(connection) if row["workspace_id"] == workspace_id
            ]
            paused = self._forget(connection, rows, self._stamp())
        return {
            "workspace_id": workspace_id,
            "removed_bot_ids": [row["bot_id"] for row in rows],
            "paused_routine_ids": paused,
        }

    def _attempt_owner(
        self, connection: sqlite3.Connection, attempt_id: str, row: dict[str, Any]
    ) -> None:
        attempt = connection.execute(
            "SELECT a.state,a.outcome,o.routine_id,o.revision,v.format,v.schedule,v.body,"
            "v.body_bytes,v.body_sha256 FROM task_attempts a "
            "LEFT JOIN routine_occurrences o ON o.occurrence_id=a.origin_id "
            "LEFT JOIN routine_revisions v ON v.routine_id=o.routine_id "
            "AND v.revision=o.revision WHERE a.attempt_id=?",
            (attempt_id,),
        ).fetchone()
        if attempt is None:
            raise BotError("not_found")
        if attempt["state"] != "done":
            raise BotError("conflict")
        if attempt["outcome"] is None or attempt["routine_id"] is None or attempt["format"] is None:
            raise BotError("corrupt")
        try:
            document = decode_revision(dict(attempt))
        except RoutineError as error:
            raise BotError(error.code) from None
        if (
            document["profile_id"] != row["profile_id"]
            or document["workspace_id"] != row["workspace_id"]
        ):
            raise BotError("conflict")

    def record_delivery(
        self,
        attempt_id: str,
        bot_id: str,
        *,
        attention: str,
        reason: str,
        state: str,
        delivery_reason: str,
    ) -> bool:
        attempt_id, bot_id = _id(attempt_id), _id(bot_id)
        _delivery_values(attention, reason, state, delivery_reason)
        require_private_store(self.store)
        with self.store._connection(write=True) as connection:
            connection.row_factory = sqlite3.Row
            row = self._one(connection, bot_id)
            self._attempt_owner(connection, attempt_id, row)
            if connection.execute(
                "SELECT 1 FROM bot_deliveries WHERE attempt_id=?", (attempt_id,)
            ).fetchone():
                return False
            now = self._stamp()
            connection.execute(
                "INSERT INTO bot_deliveries VALUES (?,?,?,?,?,?,?,?)",
                (attempt_id, bot_id, attention, reason, state, delivery_reason, now, now),
            )
        return True

    def update_delivery(
        self,
        attempt_id: str,
        *,
        expected_state: str,
        attention: str,
        reason: str,
        state: str,
        delivery_reason: str,
    ) -> bool:
        attempt_id = _id(attempt_id)
        _delivery_values(attention, reason, state, delivery_reason)
        if expected_state not in DELIVERY_STATES:
            raise BotError("invalid_input")
        require_private_store(self.store)
        with self.store._connection(write=True) as connection:
            connection.row_factory = sqlite3.Row
            receipt = connection.execute(
                "SELECT * FROM bot_deliveries WHERE attempt_id=?", (attempt_id,)
            ).fetchone()
            if receipt is None or receipt["state"] != expected_state:
                return False
            row = self._one(connection, receipt["bot_id"])
            self._attempt_owner(connection, attempt_id, row)
            return (
                connection.execute(
                    "UPDATE bot_deliveries SET attention=?,reason=?,state=?,delivery_reason=?,"
                    "updated_at=? WHERE attempt_id=? AND state=?",
                    (
                        attention,
                        reason,
                        state,
                        delivery_reason,
                        self._stamp(),
                        attempt_id,
                        expected_state,
                    ),
                ).rowcount
                == 1
            )

    def recover_deliveries(self) -> int:
        require_private_store(self.store)
        with self.store._connection(write=True) as connection:
            return connection.execute(
                "UPDATE bot_deliveries SET state='unknown',delivery_reason='send_unknown',"
                "updated_at=? WHERE state='sending'",
                (self._stamp(),),
            ).rowcount

    def _receipt(self, connection: sqlite3.Connection, receipt: sqlite3.Row) -> dict[str, Any]:
        result = dict(receipt)
        _id(result["attempt_id"], code="corrupt")
        _id(result["bot_id"], code="corrupt")
        try:
            _delivery_values(
                result["attention"], result["reason"], result["state"], result["delivery_reason"]
            )
            parse_stamp(result["created_at"])
            parse_stamp(result["updated_at"])
        except ValueError:
            raise BotError("corrupt") from None
        self._attempt_owner(
            connection, result["attempt_id"], self._one(connection, result["bot_id"])
        )
        return result

    def delivery(self, attempt_id: str) -> dict[str, Any] | None:
        attempt_id = _id(attempt_id)
        require_private_store(self.store)
        with self.store._connection() as connection:
            connection.row_factory = sqlite3.Row
            row = connection.execute(
                "SELECT * FROM bot_deliveries WHERE attempt_id=?", (attempt_id,)
            ).fetchone()
            return None if row is None else self._receipt(connection, row)

    def _latest(self, connection: sqlite3.Connection, bot_id: str) -> dict[str, Any] | None:
        receipt = connection.execute(
            "SELECT * FROM bot_deliveries WHERE bot_id=? "
            "ORDER BY created_at DESC,attempt_id DESC LIMIT 1",
            (bot_id,),
        ).fetchone()
        if receipt is None:
            return None
        result = self._receipt(connection, receipt)
        attempt = connection.execute(
            "SELECT a.session_id,a.outcome,o.routine_id FROM task_attempts a "
            "JOIN routine_occurrences o ON o.occurrence_id=a.origin_id WHERE a.attempt_id=?",
            (result["attempt_id"],),
        ).fetchone()
        if attempt is None:
            raise BotError("corrupt")
        _id(attempt["session_id"], code="corrupt")
        return {key: value for key, value in result.items() if key != "bot_id"} | dict(attempt)
