"""Prepare visible profile drafts and revalidate their immutable launch binding."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Sequence
from dataclasses import asdict, replace
from dataclasses import fields as dataclass_fields
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, cast

from viki_agent import protection
from viki_agent.app.settings import (
    EffectiveSettings,
    SettingsError,
    SettingsService,
    auto_project_ids,
    bot_agent_models,
    bot_agents,
    vault_switched_off,
)
from viki_agent.conversations.drafts import (
    MAX_DRAFT_KEYS,
    MAX_NONEMPTY_DRAFTS,
    MAX_SCOPE_BYTES,
    decode_draft,
    draft_scope,
    require_private_store,
)
from viki_agent.domain import CARD_VAULT_POLICIES, ProviderReadiness, Workspace
from viki_agent.drivers.base import StartFacts
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import PROVIDERS, lookup, provider
from viki_agent.llm.connections import PREFIX, ConnectionError, Connections
from viki_agent.messaging import bot_memory_rule, bot_team
from viki_agent.messaging.bot_memory import app_memory_directory, memory_ref, write_settings
from viki_agent.profiles.mcp_config import (
    McpConfigError,
    canonical_servers,
    config_bytes,
    config_path,
    write_config,
)
from viki_agent.profiles.profile_capabilities import (
    ADAPTER_VERSION,
    PROVEN_VERSIONS,
    START_CHECK_EVIDENCE,
    START_CHECK_VERSION,
    UNREVIEWED,
    _numbers,
    baseline,
    evidence_version,
    label_baseline,
    proven_evidence,
    same_evidence_class,
)
from viki_agent.profiles.profile_document import evaluate_profile, parse_profile_document
from viki_agent.profiles.provider_catalogs import ProviderCatalogService, evaluation_catalog
from viki_agent.profiles.service import (
    ProfileError,
    ProfileService,
    _avatar_ref,
    _decode,
    _id,
    _one,
    _revision,
)
from viki_agent.state import Prefs, bot_prefs
from viki_agent.storage import (
    MAX_SESSION_METADATA,
    StateError,
    decode_effort,
    encode_effort,
)
from viki_agent.turn_input import TurnInput
from viki_agent.workspaces import WorkspaceError, WorkspaceService

MAX_BINDINGS = 4096
MAX_TITLES = MAX_SESSION_METADATA
# How long a routine run's chat keeps its place at the least, and how many places one `prepare` at
# a cap frees, so the next ones need not look again.
SPENT_AFTER = timedelta(days=30)
SPENT_BATCH = 64
# Cleanup deletes, so it takes only runs whose transcript `transcript_gone` can judge: an agent
# that runs the profile itself. A chat with its own agent's row stays as well.
_JUDGED = ",".join(f"'{record.id}'" for record in PROVIDERS if record.profiles)
# The routine runs of one vault that nothing can need again once their transcript is gone. A run
# that took a card, holds a Bot worktree or sits in a Bot thread keeps its row: the card line reads
# it as the proof that a session was used.
_SPENT = (
    "FROM session_profile_bindings b "
    "JOIN session_metadata m ON m.session_id=b.session_id AND m.scope=? "
    "WHERE b.launch_origin='routine' AND b.created_at<? AND m.pinned=0 "
    f"AND b.runtime IN ({_JUDGED}) "
    "AND NOT EXISTS (SELECT 1 FROM provider_sessions p WHERE p.session_id=b.session_id) "
    "AND NOT EXISTS (SELECT 1 FROM task_attempts t "
    "WHERE t.session_id=b.session_id AND t.state<>'done') "
    "AND NOT EXISTS (SELECT 1 FROM card_runs c WHERE c.session_id=b.session_id) "
    "AND NOT EXISTS (SELECT 1 FROM bot_code_copies k WHERE k.session_id=b.session_id) "
    "AND NOT EXISTS (SELECT 1 FROM bot_thread_sessions r WHERE r.session_id=b.session_id) "
    "AND NOT EXISTS (SELECT 1 FROM bots o WHERE o.chat_session_id=b.session_id)"
)
# native_initialized's refusals when Claude Code's start-up report does not confirm a launch.
START_CHECK_CODES = frozenset(
    {"start_unconfirmed", "plan_mode_unconfirmed", "model_unconfirmed", "mcp_config_unconfirmed"}
)
LAUNCH_ORIGINS = ("unknown", "interactive", "routine")


def _hash(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(",", ":")).encode()
    ).hexdigest()


def _plain(value: Any) -> Any:
    if isinstance(value, dict) or hasattr(value, "items"):
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [_plain(item) for item in value]
    return value


def _runs_profile(runtime: object) -> bool:
    record = lookup(runtime)
    if record is None:
        raise ProfileError("corrupt")
    return record.profiles


def _own_launch(settings: EffectiveSettings, bot_id: str) -> tuple[AgentProvider, Prefs] | None:
    """The new chat's agent and choices, or None to run the profile itself."""
    selected = bot_agents(settings.effective["bots.agents"])
    if selected is None:
        raise ProfileError("settings_unavailable")
    agent = selected.get(bot_id)
    if agent is None:
        return None
    picks = bot_agent_models(settings.effective["bots.agent_models"])
    if picks is None:
        raise ProfileError("settings_unavailable")
    prefs = bot_prefs(agent)
    pick = picks.get(bot_id, {}).get(agent)
    if pick is None:
        return agent, prefs
    # Hash the stored representation, including the tag distinguishing an explicit
    # agent choice from a legacy placeholder. Keep the original default for old chats.
    return agent, replace(
        prefs,
        model=pick["model"],
        effort=encode_effort(agent, pick["effort"]) or prefs.effort,
    )


def _connection_refusal(error: ConnectionError) -> str:
    """The profile refusal for a pinned connection that does not resolve: read-only settings
    are an unreadable store, and every other failure but a missing ref is an invalid one."""
    return {
        "connection_missing": "connection_missing",
        "connections_unavailable": "connections_unavailable",
        "read_only": "connections_unavailable",
    }.get(error.code, "connection_invalid")


def _require_replay(
    prior: dict[str, Any], request_hash: str, session_id: str, launch_origin: str
) -> None:
    """An exact retry returns its committed binding, origin included: it never promotes an
    unknown origin, and a different known origin is another command."""
    if (
        prior["request_hash"] != request_hash
        or prior["session_id"] != session_id
        or (
            "unknown" not in (launch_origin, prior["launch_origin"])
            and launch_origin != prior["launch_origin"]
        )
    ):
        raise ProfileError("command_conflict")


class _SettingsMoved(ProfileError):
    """`prepare`'s write found that only the settings revision moved since its read."""

    def __init__(self) -> None:
        super().__init__("conflict")


# The window's `botsApi.ts` refuses a launch string past 256 code points, which fails the whole
# Bots list.
MAX_LAUNCH_TEXT = 256


def closest_model(pinned: str, observed: Sequence[str]) -> str | None:
    """The listed model `pinned` most likely means, or None. A trailing `[...]` suffix (a context
    window such as `[1m]`) is dropped; then the value itself, else its first `-`-separated part
    that is listed (`claude-opus-4-1-20250805` reads as `opus`)."""
    base = re.sub(r"\[[^\]]*\]$", "", pinned)
    return next((part for part in (base, *base.split("-")) if part in observed), None)


_PROVEN_EVIDENCE = frozenset(proven_evidence(version) for version in PROVEN_VERSIONS)


def _reviewed(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """`rows` without the UNREVIEWED ones, every proven version's evidence id read as one: the
    proven versions' captures prove the same rows."""
    return [
        {**row, "evidence": "proven"} if row["evidence"] in _PROVEN_EVIDENCE else row
        for row in rows
        if row["id"] not in UNREVIEWED
    ]


class ProfileLaunchService:
    def __init__(
        self,
        profiles: ProfileService,
        settings: SettingsService,
        workspaces: WorkspaceService,
        catalogs: ProviderCatalogService,
        readiness: Callable[[], ProviderReadiness],
        vault: Path,
        transcript_exists: Callable[[str], bool],
        *,
        last_cli_version: Callable[[str], str | None],
        connections: Connections,
        route_can_start: Callable[[], bool],
    ) -> None:
        self.profiles, self.settings, self.workspaces = profiles, settings, workspaces
        self.catalogs, self.readiness = catalogs, readiness
        self.store, self.scope = profiles.store, draft_scope(vault)
        self.transcript_exists = transcript_exists
        # Whether a chat's transcript is surely gone; an OSError or StateError means unknown. The
        # server binds the catalog's strict read.
        self.transcript_gone: Callable[[str], bool] = lambda _session_id: False
        self.last_cli_version = last_cli_version
        self.connections, self.route_can_start = connections, route_can_start
        self.mcp_directory: Path | None = None
        self.bot_settings_directory: Path | None = None
        self._recall: Callable[[str, str, str], str] | None = None

    def bind_mcp_directory(self, directory: Path) -> None:
        """Name the folder that holds generated `--mcp-config` files (`<data>/mcp`)."""
        self.mcp_directory = directory

    def bind_bot_settings_directory(self, directory: Path) -> None:
        self.bot_settings_directory = directory

    def _workspace(self, workspace_id: str) -> Workspace:
        active = self.workspaces.resolve_active()
        if workspace_id != active.workspace.workspace_id:
            raise ProfileError("workspace_restart_required")
        # The first consumer binds registered vaults. Scratch has no durable policy row.
        try:
            workspace = self.workspaces.get(workspace_id)
        except WorkspaceError:
            raise ProfileError("workspace_unavailable") from None
        if not workspace.persistent or workspace.kind != "vault":
            raise ProfileError("workspace_unavailable")
        root = self.workspaces.current_root(workspace)
        if root is None or root.physical_id != active.workspace.root.physical_id:
            raise ProfileError("workspace_unavailable")
        return replace(workspace, root=root)

    def _catalog(
        self,
        *,
        connection_route: bool = False,
        observe: bool = True,
        readiness: ProviderReadiness | None = None,
    ) -> dict[str, Any]:
        """The catalog a launch is judged against. `observe=False` previews a missing or stale one
        instead of storing it, so a read-only caller writes nothing."""
        readiness = readiness or self.readiness()
        if connection_route:
            if not self._route_ready(readiness):
                raise ProfileError("provider_unavailable")
        elif not readiness.can_start:
            raise ProfileError("provider_unavailable")
        # Every newer 2.x shares one label, so its catalog and model menu outlive an update.
        label = evidence_version(readiness.version)
        catalog = self.catalogs.latest("claude", ADAPTER_VERSION, label)
        # Static or start-check evidence can support inherited settings without a discovery
        # session. It adds no model values; only successful initialization supplies those. A
        # catalog an earlier build stored is re-observed with this build's rows, keeping its models.
        models = catalog["models"] if catalog else []
        rows = baseline(readiness.version, models_observed=bool(models))
        if catalog is None or catalog["capabilities"] != rows:
            # A full store makes room by evicting the oldest unbound catalog, then a bound one
            # of another label, then the oldest bound one of this label, whose sessions answer
            # `capability_changed` at their next start. So `capacity` remains only for an
            # observation over its size bound, and the stored rows are still no fallback.
            write = self.catalogs.observe if observe else self.catalogs.preview
            catalog = write("claude", ADAPTER_VERSION, label, rows, models)
        return catalog

    def _route_ready(self, readiness: ProviderReadiness) -> bool:
        checked_version = re.fullmatch(r"[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}", readiness.version)
        return (
            self.route_can_start()
            and readiness.cli == "ready"
            and checked_version is not None
            and _numbers(readiness.version) >= _numbers(PROVEN_VERSIONS[0])
        )

    def _fixed_catalog(self, agent: AgentProvider) -> dict[str, Any]:
        # A fixed contract, checked at each driver start. No model or Claude capability
        # observation, and no eviction of a saved menu from the bounded catalog store.
        return self.catalogs.preview(agent, "bot-v1", "app-server", [], [])

    def _bound_catalog(self, binding: dict[str, Any]) -> dict[str, Any] | None:
        if not _runs_profile(binding["runtime"]):
            catalog = self._fixed_catalog(binding["runtime"])
            return catalog if binding["capability_key"] == catalog["catalog_key"] else None
        return self.catalogs.get(binding["capability_key"])

    def _evaluation(
        self,
        document: dict[str, Any],
        catalog: dict[str, Any] | None,
        workspace: Workspace,
        prefs: Prefs,
        bot_id: str | None = None,
    ) -> dict[str, Any]:
        evaluation = evaluate_profile(
            parse_profile_document(document),
            evaluation_catalog(catalog) if catalog is not None else None,
        )
        fields = [
            {item.name: _plain(getattr(field, item.name)) for item in dataclass_fields(field)}
            for field in evaluation.fields
        ]
        if (
            catalog is not None
            and not _runs_profile(catalog["provider"])
            and provider(catalog["provider"]).bots is not None
        ):
            # The shared profile retains its Claude runtime and app MCP servers for
            # other sessions. Only the common restrictions apply on the Bot's own agent.
            fields = [
                field
                for field in fields
                if not field["field"].startswith("runtime.")
                and field["field"] != "tools.mcp_configuration"
            ]
        for field in fields:
            if (
                field["field"] == "runtime.model"
                and field["reason"] == "connection_resolution_required"
            ):
                if bot_id is None:
                    field.update(status="unsupported", reason="connection_bot_only")
                else:
                    try:
                        self.connections.resolve(document["runtime"]["model"])
                    except ConnectionError as error:
                        field.update(status="unsupported", reason=_connection_refusal(error))
                    else:
                        field.update(status="supported", reason=None)
            if field["field"] == "workspace.allowed_workspace_ids":
                allowed = document["workspace"]["allowed_workspace_ids"]
                permitted = not allowed or workspace.workspace_id in allowed
                field.update(
                    status="supported" if permitted else "unsupported",
                    reason=None if permitted else "workspace_not_allowed",
                )
            # A plain profile chat launches app MCP servers only in an ordinary workspace: it has
            # no write fence and no taint. A Bot-bound session launches them under every policy,
            # as its fence, taint and permission cards still cover each call (hard rule 4).
            if (
                field["field"] == "tools.mcp_configuration"
                and field["status"] == "supported"
                and field["source"] == "profile"
                and workspace.policy != "ordinary"
                and bot_id is None
            ):
                field.update(status="unsupported", reason="mcp_policy_blocked")
            key = {"runtime.model": "model", "runtime.permission_mode": "mode"}.get(field["field"])
            if key and field["source"] == "inherited":
                field["effective_value"] = getattr(prefs, key)
        blockers = [field["field"] for field in fields if field["status"] != "supported"]
        return {"fields": fields, "blockers": blockers, "launchable": not blockers}

    @staticmethod
    def _launch_document(document: dict[str, Any], prefs: Prefs) -> dict[str, Any]:
        model = document["runtime"]["model"]
        if isinstance(model, str) and model.startswith(PREFIX) and prefs.model != model:
            return {**document, "runtime": {**document["runtime"], "model": None}}
        return document

    @staticmethod
    def _spec(
        profile_id: str,
        revision: int,
        document: dict[str, Any],
        prefs: Prefs,
        workspace: Workspace,
        settings_revision: int,
        catalog: dict[str, Any],
        bot_id: str | None = None,
    ) -> dict[str, Any]:
        return {
            "profile_id": profile_id,
            "profile_revision": revision,
            "document_hash": _hash(document),
            "prefs": asdict(prefs),
            "workspace_id": workspace.workspace_id,
            "workspace_revision": workspace.revision,
            "physical_id": workspace.root.physical_id,
            "policy": workspace.policy,
            "policy_revision": workspace.policy_revision,
            "settings_revision": settings_revision,
            "runtime": catalog["provider"],
            "capability_key": catalog["catalog_key"],
            "adapter_version": catalog["adapter_version"],
            "native_version": catalog["native_version"],
            **({"bot_id": bot_id} if bot_id is not None else {}),
        }

    def prepare(
        self,
        profile_id: str,
        command_id: str,
        session_id: str,
        expected_profile_revision: int,
        workspace_id: str,
        bot_id: str | None = None,
        *,
        launch_origin: Literal["unknown", "interactive", "routine"] = "unknown",
    ) -> dict[str, Any]:
        """Commit a new profile session's binding and draft, or return an exact retry's.

        `launch_origin` comes only from the server's own control flow, never a request body:
        `interactive` for a chat the user prepares, `routine` for a routine run. It is stamped
        in the transaction that creates the binding, and no method here changes it after; a
        code copy needs `interactive` (`_code_copy`).

        Any settings save, the window's tab layout (`layout.panes`) included, moves the one
        settings revision. When only that revision moved between the read and the write, the
        prepare runs once more on a fresh read; a second miss, or a profile, workspace, catalog
        or session change, refuses `conflict`.
        """
        args = (profile_id, command_id, session_id, expected_profile_revision, workspace_id, bot_id)
        try:
            return self._prepare(*args, launch_origin=launch_origin)
        except _SettingsMoved:
            return self._prepare(*args, launch_origin=launch_origin)

    def _prepare(
        self,
        profile_id: str,
        command_id: str,
        session_id: str,
        expected_profile_revision: int,
        workspace_id: str,
        bot_id: str | None = None,
        *,
        launch_origin: Literal["unknown", "interactive", "routine"] = "unknown",
    ) -> dict[str, Any]:
        profile_id, command_id, session_id, workspace_id = map(
            _id, (profile_id, command_id, session_id, workspace_id)
        )
        revision = _revision(expected_profile_revision)
        if launch_origin not in LAUNCH_ORIGINS:
            raise ProfileError("invalid_input")
        if bot_id is not None:
            bot_id = _id(bot_id)
        request_hash = _hash(
            [profile_id, command_id, session_id, revision, workspace_id]
            + ([bot_id] if bot_id is not None else [])
        )
        require_private_store(self.store)
        # An exact retry uses its committed snapshot, even after a new profile revision is saved.
        with self.store._connection() as connection:
            prior = _one(
                connection,
                "SELECT * FROM session_profile_bindings WHERE command_id=?",
                (command_id,),
            )
        if prior:
            _require_replay(prior, request_hash, session_id, launch_origin)
            return self.inspect_session(session_id)
        if self.transcript_exists(session_id):
            raise ProfileError("session_exists")
        profile = self.profiles.get(profile_id, revision)
        if profile["archived"] or profile["current_revision"] != revision:
            raise ProfileError("conflict")
        document = profile["document"]
        settings = self.settings.read()
        if settings.document.read_only:
            raise ProfileError("settings_unavailable")
        runtime = document["runtime"]
        own_launch = None
        with self.store._connection() as connection:
            routine = (
                connection.execute(
                    "SELECT 1 FROM task_attempts WHERE session_id=?", (session_id,)
                ).fetchone()
                is not None
            )
            if bot_id is not None:
                owner = connection.execute(
                    "SELECT profile_id,workspace_id FROM bots WHERE bot_id=?", (bot_id,)
                ).fetchone()
                if owner != (profile_id, workspace_id):
                    raise ProfileError("conflict")
            if (
                bot_id is not None
                and launch_origin == "interactive"
                and not routine
                and not connection.execute(
                    "SELECT 1 FROM card_runs WHERE session_id=?", (session_id,)
                ).fetchone()
            ):
                own_launch = _own_launch(settings, bot_id)
        workspace = self._workspace(workspace_id)
        if own_launch is not None:
            agent, prefs = own_launch
            launch_document, catalog = document, self._fixed_catalog(agent)
        else:
            connection_ref = isinstance(runtime["model"], str) and runtime["model"].startswith(
                PREFIX
            )
            launch_document = document
            if routine and connection_ref:
                launch_document = {**document, "runtime": {**runtime, "model": None}}
            mode = runtime["permission_mode"] or str(settings.effective["chat.default_mode"])
            # A Bot's Kanban card task, check or fix run starts in auto mode while its project's
            # Bots work on their own; the spec hash freezes it and validate_launch rechecks it.
            if (
                bot_id is not None
                and not routine
                and launch_origin == "interactive"
                and runtime["permission_mode"] is None
                and self._auto_card(session_id, bot_id, settings)
            ):
                mode = "auto"
            prefs = Prefs(
                mode=mode,
                effort=runtime["effort"],
                model=launch_document["runtime"]["model"]
                or self.settings.native_chat_model(
                    cast(str | None, settings.effective["chat.default_model"])
                ),
            )
            resolved_route = False
            if connection_ref and bot_id is not None and not routine:
                try:
                    self.connections.resolve(runtime["model"])
                except ConnectionError:
                    pass  # _evaluation returns the specific, path-free refusal.
                else:
                    resolved_route = True
            if (
                connection_ref
                and not routine
                and not resolved_route
                and not self.readiness().can_start
            ):
                evaluation = self._evaluation(launch_document, None, workspace, prefs, bot_id)
                return {**evaluation, "profile_id": profile_id, "profile_revision": revision}
            catalog = self._catalog(connection_route=True) if resolved_route else self._catalog()
        evaluation = self._evaluation(launch_document, catalog, workspace, prefs, bot_id)
        if not evaluation["launchable"]:
            return {**evaluation, "profile_id": profile_id, "profile_revision": revision}
        spec = self._spec(
            profile_id,
            revision,
            document,
            prefs,
            workspace,
            settings.document.revision,
            catalog,
            bot_id,
        )
        # A Bot-bound session's instructions are in every spawn's system prompt instead
        # (bot_system_prompt), so its draft starts empty.
        text = document["instructions"] if bot_id is None else ""
        turn = TurnInput(text)
        cipher = (
            protection.protect(
                turn.encode(),
                context=f"VIKI draft v2\0{self.scope}\0{session_id}\0{1}".encode("ascii"),
            )
            if text
            else None
        )
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        if self.transcript_exists(session_id):
            raise ProfileError("session_exists")
        spent = self._spent_runs()
        with self.store._connection(write=True) as connection:
            if bot_id is not None:
                owner = connection.execute(
                    "SELECT profile_id,workspace_id FROM bots WHERE bot_id=?", (bot_id,)
                ).fetchone()
                if owner != (profile_id, workspace_id):
                    raise ProfileError("conflict")
            prior = _one(
                connection,
                "SELECT * FROM session_profile_bindings WHERE command_id=?",
                (command_id,),
            )
            if prior:
                _require_replay(prior, request_hash, session_id, launch_origin)
            else:
                if connection.execute(
                    "SELECT 1 FROM sessions WHERE session_id=?", (session_id,)
                ).fetchone() or (
                    # A routine's session is never an interactive one.
                    launch_origin == "interactive"
                    and connection.execute(
                        "SELECT 1 FROM task_attempts WHERE session_id=?", (session_id,)
                    ).fetchone()
                ):
                    raise ProfileError("conflict")
                current = connection.execute(
                    "SELECT current_revision,archived FROM profiles WHERE profile_id=?",
                    (profile_id,),
                ).fetchone()
                saved = _one(
                    connection,
                    "SELECT * FROM profile_revisions WHERE profile_id=? AND revision=?",
                    (profile_id, revision),
                )
                effective_revision = connection.execute("SELECT revision FROM settings").fetchone()
                current_workspace = _one(
                    connection, "SELECT * FROM workspaces WHERE workspace_id=?", (workspace_id,)
                )
                saved_catalog = (
                    own_launch is not None
                    or connection.execute(
                        "SELECT 1 FROM provider_catalogs WHERE catalog_key=?",
                        (catalog["catalog_key"],),
                    ).fetchone()
                )
                if (
                    current != (revision, 0)
                    or saved is None
                    or _decode(saved) != document
                    or current_workspace is None
                    or any(
                        current_workspace[key] != value
                        for key, value in {
                            "revision": workspace.revision,
                            "physical_id": workspace.root.physical_id,
                            "policy": workspace.policy,
                            "policy_revision": workspace.policy_revision,
                        }.items()
                    )
                    or not saved_catalog
                ):
                    raise ProfileError("conflict")
                # Raised before any write: closing the connection rolls back, nothing commits.
                if (
                    effective_revision[0] if effective_revision else 0
                ) != settings.document.revision:
                    raise _SettingsMoved()
                for run in spent:
                    if connection.execute(
                        f"SELECT 1 {_SPENT} AND b.session_id=?",
                        (self.scope, self._spent_before(), run),
                    ).fetchone():
                        for table in (
                            "session_bot_memory",
                            "session_profile_bindings",
                            "session_metadata",
                        ):
                            connection.execute(f"DELETE FROM {table} WHERE session_id=?", (run,))
                if (
                    connection.execute("SELECT count(*) FROM session_profile_bindings").fetchone()[
                        0
                    ]
                    >= MAX_BINDINGS
                ):
                    raise ProfileError("capacity")
                if (
                    connection.execute(
                        "SELECT count(*) FROM session_metadata WHERE scope=?", (self.scope,)
                    ).fetchone()[0]
                    >= MAX_TITLES
                ):
                    raise ProfileError("capacity")
                if cipher:
                    counts = connection.execute(
                        "SELECT count(*),coalesce(sum(text_bytes>0),0),"
                        "coalesce(sum(text_bytes),0) FROM drafts WHERE scope=?",
                        (self.scope,),
                    ).fetchone()
                    if (
                        counts[0] >= MAX_DRAFT_KEYS
                        or counts[1] >= MAX_NONEMPTY_DRAFTS
                        or counts[2] + turn.text_bytes > MAX_SCOPE_BYTES
                    ):
                        raise ProfileError("capacity")
                connection.execute(
                    "INSERT INTO sessions(session_id,mode,effort,model,origin) "
                    "VALUES (?,?,?,?,'profile')",
                    (session_id, prefs.mode, prefs.effort, prefs.model),
                )
                if own_launch is not None:
                    if connection.execute(
                        "SELECT 1 FROM card_runs WHERE session_id=? "
                        "UNION ALL SELECT 1 FROM session_roots WHERE session_id=? "
                        "UNION ALL SELECT 1 FROM bot_code_copies "
                        "WHERE session_id=? AND state='bound'",
                        (session_id, session_id, session_id),
                    ).fetchone():
                        raise ProfileError("conflict")
                    connection.execute(
                        "INSERT INTO provider_sessions "
                        "(session_id,provider,scope,rooted,created_at) "
                        "VALUES (?,?,?,0,?)",
                        (session_id, own_launch[0], self.scope, now),
                    )
                connection.execute(
                    "INSERT INTO session_profile_bindings "
                    "(session_id,command_id,request_hash,profile_id,profile_revision,workspace_id,"
                    "workspace_revision,policy,policy_revision,settings_revision,runtime,"
                    "capability_key,launch_spec_hash,created_at,launch_origin) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        session_id,
                        command_id,
                        request_hash,
                        profile_id,
                        revision,
                        workspace_id,
                        workspace.revision,
                        workspace.policy,
                        workspace.policy_revision,
                        settings.document.revision,
                        spec["runtime"],
                        catalog["catalog_key"],
                        _hash(spec),
                        now,
                        launch_origin,
                    ),
                )
                if bot_id is not None:
                    connection.execute(
                        "INSERT INTO session_bot_memory(session_id,bot_id) VALUES (?,?)",
                        (session_id, bot_id),
                    )
                connection.execute(
                    "INSERT INTO session_metadata "
                    "(scope,session_id,revision,title,pinned,archived) VALUES (?,?,1,?,0,0)",
                    (self.scope, session_id, document["identity"]["name"]),
                )
                if cipher:
                    connection.execute(
                        "INSERT INTO drafts(scope,key,revision,body,format,text_bytes,saved_at) "
                        "VALUES (?,?,1,?,2,?,?)",
                        (self.scope, session_id, cipher, turn.text_bytes, now),
                    )
        return self.inspect_session(session_id)

    @staticmethod
    def _spent_before() -> str:
        moment = datetime.now(UTC) - SPENT_AFTER
        return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")

    def _spent_runs(self) -> list[str]:
        """The oldest finished routine runs of this vault whose place can go to a new chat, at
        most SPENT_BATCH; none while there is room. A run whose transcript is gone can never be
        opened again (`reopenable`). Drafts of chats that never sent make room in their table."""
        with self.store._connection() as connection:
            bindings, titles, drafts = connection.execute(
                "SELECT (SELECT count(*) FROM session_profile_bindings),"
                "(SELECT count(*) FROM session_metadata WHERE scope=?),"
                "(SELECT count(*) FROM drafts WHERE scope=?)",
                (self.scope, self.scope),
            ).fetchone()
            runs = (
                []
                if bindings < MAX_BINDINGS and titles < MAX_TITLES
                else connection.execute(
                    f"SELECT b.session_id {_SPENT} ORDER BY b.created_at,b.session_id",
                    (self.scope, self._spent_before()),
                ).fetchall()
            )
        if drafts >= MAX_DRAFT_KEYS:
            self.store.reclaim_drafts(self.scope, max_keys=MAX_DRAFT_KEYS)
        spent: list[str] = []
        for (run,) in runs:
            try:
                if self.transcript_gone(run):
                    spent.append(run)
            except OSError, StateError:
                continue
            if len(spent) == SPENT_BATCH:
                break
        return spent

    def launch_check(self, bot_id: str, *, card: bool = False) -> dict[str, str | None] | None:
        """None when `prepare` of a fresh interactive task session of this Bot (on its profile's
        current revision) would launch; else why not: `{code, field, reason, model, closest}`.

        `code` is `provider_unavailable`, `model_unlisted` (the profile pins a model the observed
        menu lacks; `model` is the pin, `closest` the listed model it most likely means, or None),
        `models_unread` (no menu stored for this Claude Code yet) or `launch_blocked` (`field` is
        the first blocking profile field, or None with `reason` the refusal code). It reads the
        stores, the settings and the Claude Code state the server already holds, and spawns
        nothing, makes no network call and writes nothing, a missing or stale catalog being
        previewed rather than stored. A failure that is not a refusal propagates.
        Card runs use the Claude profile even when new interactive chats select Codex."""
        try:
            return self._launch_check(bot_id, card=card)
        except (ProfileError, SettingsError) as error:
            return {
                "code": "provider_unavailable"
                if error.code == "provider_unavailable"
                else "launch_blocked",
                "field": None,
                "reason": error.code,
                "model": None,
                "closest": None,
            }

    def _launch_check(self, bot_id: str, *, card: bool) -> dict[str, str | None] | None:
        bot_id = _id(bot_id)
        with self.store._connection() as connection:
            owner = connection.execute(
                "SELECT profile_id,workspace_id FROM bots WHERE bot_id=?", (bot_id,)
            ).fetchone()
        if owner is None:
            raise ProfileError("not_found")
        profile = self.profiles.get(owner[0])
        if profile["archived"]:
            raise ProfileError("profile_archived")
        settings = self.settings.read()
        if settings.document.read_only:
            raise ProfileError("settings_unavailable")
        document, workspace = profile["document"], self._workspace(owner[1])
        model = document["runtime"]["model"]
        own_launch = None if card else _own_launch(settings, bot_id)
        if own_launch is not None:
            agent, prefs = own_launch
            catalog = self._fixed_catalog(agent)
        else:
            prefs = Prefs()
            connection_ref = isinstance(model, str) and model.startswith(PREFIX)
            resolved = False
            if connection_ref:
                try:
                    self.connections.resolve(model)
                except ConnectionError:
                    pass  # _evaluation returns the specific, path-free refusal.
                else:
                    resolved = True
            catalog = (
                None
                if connection_ref and not resolved and not self.readiness().can_start
                else self._catalog(connection_route=resolved, observe=False)
            )
        evaluation = self._evaluation(document, catalog, workspace, prefs, bot_id)
        if evaluation["launchable"]:
            return None
        blocker = next(field for field in evaluation["fields"] if field["status"] != "supported")
        answer: dict[str, str | None] = {
            "code": "launch_blocked",
            "field": blocker["field"],
            "reason": blocker["reason"],
            "model": None,
            "closest": None,
        }
        if blocker["field"] != "runtime.model":
            return answer
        observed = [item["value"] for item in catalog["models"]] if catalog else []
        if blocker["reason"] == "model_unobserved":
            return {
                **answer,
                "code": "model_unlisted",
                "model": model[:MAX_LAUNCH_TEXT],
                "closest": closest[:MAX_LAUNCH_TEXT]
                if (closest := closest_model(model, observed))
                else None,
            }
        if blocker["reason"] == "evidence_unavailable" and not observed:
            return {**answer, "code": "models_unread"}
        return answer

    def _card_project(self, session_id: str) -> str | None:
        """The code folder of the Kanban card copy `session_id` reaches
        (`card_copy_for_session`), or None. Raises the store's StateError."""
        copy = self.store.card_copy_for_session(session_id)
        return copy["workspace_id"] if copy is not None else None

    def _trusted(self, project: str) -> bool:
        """Whether `project` is still a trusted (`ordinary`), persistent code folder: a trust
        change outside Project settings leaves its id in `bots.auto_projects`."""
        try:
            folder = self.workspaces.get(project, kind="code")
        except WorkspaceError:
            return False
        return folder.policy == "ordinary" and folder.persistent

    def _vault_run(self, session_id: str) -> tuple[str, str] | None:
        """(Bot id, vault id) of the task, check or fix run of `session_id` on a card worked in
        its vault, or None: no Bot worktree link the session reaches, bound to it or linked at or
        before its run started, in any copy state. Raises the store's StateError."""
        with self.store._connection() as connection:
            row = connection.execute(
                "SELECT r.bot_id,r.workspace_id FROM card_runs r WHERE r.session_id=? "
                "AND r.kind IN ('task','check','fix') AND NOT EXISTS "
                "(SELECT 1 FROM worktree_cards l "
                "JOIN bot_code_copies c ON c.worktree_id=l.worktree_id "
                "WHERE l.vault_id=r.workspace_id AND l.card_key=r.card_key "
                "AND (c.session_id=r.session_id OR r.started_at>=l.linked_at))",
                (session_id,),
            ).fetchone()
        return (row[0], row[1]) if row is not None else None

    def _card_vault(self, vault_id: str) -> bool:
        """Whether `vault_id` is still a persistent vault whose policy runs card sessions: a
        policy change outside Settings leaves a vault that no longer runs them."""
        try:
            vault = self.workspaces.get(vault_id)
        except WorkspaceError:
            return False
        return vault.policy in CARD_VAULT_POLICIES and vault.persistent

    def _auto_card(self, session_id: str, bot_id: str, settings: EffectiveSettings) -> bool:
        """Whether `session_id` is `bot_id`'s own and reaches a card copy whose trusted project
        `settings` lets its Bots work on their own (`bots.auto_projects`), or, with no copy, is
        `bot_id`'s own run on a card worked in its vault, a card vault that is not in
        `bots.manual_vaults` (its Bots work on their own; an unreadable list keeps every vault
        off). Its own: the session's card run (task,
        check or fix) is `bot_id`'s, and so is the copy when it is bound to this session. A
        Verifier's check run reaches the Engineer's copy, so the copy's Bot alone does not
        decide. A copy or
        run that cannot be read is not auto."""
        try:
            copy = self.store.card_copy_for_session(session_id)
            if copy is None:
                run = self._vault_run(session_id)
                return (
                    run is not None
                    and run[0] == bot_id
                    and not vault_switched_off(settings.effective["bots.manual_vaults"], run[1])
                    and self._card_vault(run[1])
                )
            with self.store._connection() as connection:
                run = connection.execute(
                    "SELECT bot_id FROM card_runs WHERE session_id=?", (session_id,)
                ).fetchone()
        except StateError:
            return False
        owners = {run[0]} if run is not None else set()
        if copy["session_id"] == session_id:
            owners.add(copy["bot_id"])
        if owners != {bot_id}:
            return False
        project = copy["workspace_id"]
        return project in auto_project_ids(
            settings.effective["bots.auto_projects"]
        ) and self._trusted(project)

    def _require_auto_allowed(
        self, binding: dict[str, Any], document: dict[str, Any], prefs: Prefs
    ) -> None:
        """Raise `auto_off` when an unpinned Bot session bound in auto mode reaches a card copy
        whose project, or a card worked in its vault whose vault, no longer lets its Bots work
        on their own or is no longer trusted, unless the default mode is auto now, or when the
        settings cannot be read; `launch_changed` when the copy or run cannot. A vault card session
        whose card run is no longer on record (pruned) is not rechecked; it keeps the mode it was
        prepared with."""
        if (
            prefs.mode != "auto"
            or binding["bot_id"] is None
            or document["runtime"]["permission_mode"] is not None
        ):
            return
        try:
            project = self._card_project(binding["session_id"])
            run = self._vault_run(binding["session_id"]) if project is None else None
            if project is None and run is None:
                return
        except StateError:
            raise ProfileError("launch_changed") from None
        try:
            settings = self.settings.read()
        except SettingsError:
            raise ProfileError("auto_off") from None
        if project is not None:
            switched = project in auto_project_ids(
                settings.effective["bots.auto_projects"]
            ) and self._trusted(project)
        else:
            switched = (
                run is not None
                and not vault_switched_off(settings.effective["bots.manual_vaults"], run[1])
                and self._card_vault(run[1])
            )
        if settings.document.read_only or (
            not switched and settings.effective["chat.default_mode"] != "auto"
        ):
            raise ProfileError("auto_off")

    def inspect_session(self, session_id: str) -> dict[str, Any]:
        binding, document, prefs = self._binding(session_id)
        workspace = self._workspace(binding["workspace_id"])
        catalog = self._bound_catalog(binding)
        warnings: list[str] = []
        try:
            catalog = self._validate_launch(session_id, prefs, write=False)
        except ProfileError as error:
            warnings.append(error.code)
        evaluation = (
            {"fields": [], "blockers": [], "launchable": False}
            if catalog is None
            else self._evaluation(
                self._launch_document(document, prefs),
                catalog,
                workspace,
                prefs,
                binding["bot_id"],
            )
        )
        own = not _runs_profile(binding["runtime"])
        # A launch blocker must not hide a revoked server or expose its preview.
        try:
            self._require_unrevoked(
                binding["profile_id"], None if own else document["tools"]["mcp_configuration"]
            )
        except ProfileError as error:
            if error.code not in warnings:
                warnings.append(error.code)
        try:
            code_copy = self._code_copy(binding, workspace)
        except ProfileError as error:
            code_copy = None
            if error.code not in warnings:
                warnings.append(error.code)
        if warnings:
            evaluation = {
                **evaluation,
                "launchable": False,
                "blockers": list(dict.fromkeys([*evaluation["blockers"], *warnings])),
            }
        record = self.store.get_draft(self.scope, session_id)
        draft = decode_draft(self.scope, session_id, record) if record else None
        with self.store._connection() as connection:
            avatar_asset_id = _avatar_ref(
                connection, binding["profile_id"], binding["profile_revision"], document
            )
        identity = document["identity"]
        if own:
            prefs = replace(
                prefs,
                effort=decode_effort(binding["runtime"], prefs.effort)
                or bot_prefs(binding["runtime"]).effort,
            )
        return {
            **evaluation,
            "session_id": session_id,
            "profile_id": binding["profile_id"],
            "profile_revision": binding["profile_revision"],
            "prefs": asdict(prefs),
            "workspace_id": binding["workspace_id"],
            "workspace_revision": binding["workspace_revision"],
            "policy": binding["policy"],
            "policy_revision": binding["policy_revision"],
            "settings_revision": binding["settings_revision"],
            "runtime": binding["runtime"],
            "capability_key": binding["capability_key"],
            "started": bool(binding["native_started"]),
            "identity": {
                "name": identity["name"],
                "avatar_asset_id": avatar_asset_id,
                "accent": identity["accent"],
                "shape": identity["shape"],
                "profile_revision": binding["profile_revision"],
            },
            "warnings": warnings,
            "draft": {
                "key": session_id,
                "revision": draft.revision if draft else 0,
                "text": draft.text if draft else "",
                "saved_at": draft.saved_at if draft else None,
                "attachments": [item.data() for item in draft.attachments] if draft else [],
            },
            "mcp_config": None if own or "mcp_revoked" in warnings else self._mcp_preview(document),
            **self._bot_memory_preview(binding),
            **({"code_copy": code_copy} if code_copy is not None else {}),
        }

    def _bot_memory_preview(self, binding: dict[str, Any]) -> dict[str, Any]:
        """The Bot memory folder a start names: a vault ref for a session prepared in an
        ordinary vault, else the absolute folder under the app's data folder (none while the
        settings folder is unbound). `routine` says the chat is one of the Bot's routine runs,
        which carry the same binding as its task threads."""
        bot_id = binding["bot_id"]
        if bot_id is None:
            return {}
        routine = binding["routine"]
        if binding["policy"] == "ordinary":
            return {"bot_memory": {"bot_id": bot_id, "ref": memory_ref(bot_id), "routine": routine}}
        if self.bot_settings_directory is None:
            return {}
        data = self.bot_settings_directory.parent
        path = app_memory_directory(data, binding["workspace_id"], bot_id)
        return {"bot_memory": {"bot_id": bot_id, "path": str(path), "routine": routine}}

    def _code_copy(
        self, binding: dict[str, Any], workspace: Workspace
    ) -> dict[str, str | None] | None:
        """The code copy bound to this session that a Bot's chat works in: its folder and
        branch. None when there is no such copy (a first send makes none; a card's Start does),
        the vault is neither ordinary nor protected, or the copy is not ready or its folder is no
        longer a trusted, persistent code folder. A copy bound under other provenance or to
        another Bot raises `launch_changed`: its start refuses (`BotCode.resolve`) rather than
        fall back."""
        session_id, bot_id = binding["session_id"], binding["bot_id"]
        with self.store._connection() as connection:
            bound = connection.execute(
                "SELECT c.bot_id,c.workspace_id,w.state,w.branch FROM bot_code_copies c "
                "LEFT JOIN worktrees w ON w.worktree_id=c.worktree_id "
                "WHERE c.session_id=? AND c.state='bound'",
                (session_id,),
            ).fetchone()
            routine = connection.execute(
                "SELECT 1 FROM task_attempts WHERE session_id=?", (session_id,)
            ).fetchone()
        if bound is None:
            return None
        if not _runs_profile(binding["runtime"]):
            raise ProfileError("launch_changed")
        bot, folder_id, worktree_state, branch = bound
        interactive = binding["launch_origin"] == "interactive" and routine is None
        if not interactive or bot_id is None or bot != bot_id:
            raise ProfileError("launch_changed")
        if (
            binding["policy"] not in CARD_VAULT_POLICIES
            or workspace.policy not in CARD_VAULT_POLICIES
            or worktree_state != "ready"
        ):
            return None
        try:
            folder = self.workspaces.get(folder_id, kind="code")
        except WorkspaceError:
            return None
        if folder.policy != "ordinary" or not folder.persistent:
            return None
        return {"workspace_id": folder_id, "name": folder.name, "branch": branch}

    def _mcp_preview(self, document: dict[str, Any]) -> dict[str, str] | None:
        """The exact file and argv element a start would pass; nothing is written."""
        pinned = document["tools"]["mcp_configuration"]
        if pinned is None or self.mcp_directory is None:
            return None
        try:
            data = config_bytes(pinned)
        except McpConfigError:
            return None
        return {
            "json": data.decode("ascii"),
            "argv_element": f"--mcp-config={config_path(self.mcp_directory, data)}",
        }

    def _require_unrevoked(self, profile_id: str, pinned: object) -> None:
        """Raise `mcp_revoked` when a pinned server is revoked; writes nothing.

        A server is revoked when the profile is archived or its current revision no longer
        holds that exact server (any change to it, its note included): the pinned revision
        cannot bring back a server the user has since removed or edited.
        """
        if pinned is None:
            return
        current = self.profiles.get(profile_id)
        try:
            allowed = set(canonical_servers(current["document"]["tools"]["mcp_configuration"]))
        except McpConfigError:
            allowed = set()  # no conforming servers in the current revision
        if current["archived"] or not allowed:
            raise ProfileError("mcp_revoked")
        try:
            servers = set(canonical_servers(pinned))
        except McpConfigError:
            return  # a pinned value outside the schema is the caller's to refuse
        if not servers <= allowed:
            raise ProfileError("mcp_revoked")

    def mcp_config_path(self, session_id: str) -> str | None:
        """Write the pinned revision's MCP config file and return its absolute path, or None
        when the pinned revision lists no servers. Runs after the launch guard, on every spawn,
        and refuses a revoked server (`_require_unrevoked`).
        """
        binding, document, _prefs = self._binding(session_id)
        if not _runs_profile(binding["runtime"]):
            return None
        pinned = document["tools"]["mcp_configuration"]
        if pinned is None:
            return None
        if self.mcp_directory is None:
            raise ProfileError("mcp_config_unavailable")
        self._require_unrevoked(binding["profile_id"], pinned)
        try:
            data = config_bytes(pinned)
        except McpConfigError:
            raise ProfileError("mcp_config_unavailable") from None
        try:
            return str(write_config(self.mcp_directory, data))
        except OSError, protection.ProtectionError:
            raise ProfileError("mcp_config_unavailable") from None

    def app_server_names(self, session_id: str) -> frozenset[str]:
        """The names Claude Code knows this session's app MCP servers by (`viki_<name>`, as the
        generated `--mcp-config` file holds them), read from the pinned revision, so a revoked
        server stays named for the process it started with. Empty for a session without app
        servers, an unknown one, or a pinned value outside the schema. Writes nothing, and each
        store read opens its own connection, so a worker thread may call it."""
        try:
            binding, document, _prefs = self._binding(session_id)
        except ProfileError:
            return frozenset()
        if not _runs_profile(binding["runtime"]):
            return frozenset()
        pinned = document["tools"]["mcp_configuration"]
        if pinned is None:
            return frozenset()
        try:
            return frozenset(json.loads(config_bytes(pinned))["mcpServers"])
        except McpConfigError:
            return frozenset()

    def _binding(self, session_id: str) -> tuple[dict[str, Any], dict[str, Any], Prefs]:
        require_private_store(self.store)
        with self.store._connection() as connection:
            session = _one(
                connection, "SELECT * FROM sessions WHERE session_id=?", (_id(session_id),)
            )
            binding = _one(
                connection,
                "SELECT b.*,c.provider,c.scope AS provider_scope,c.rooted,c.thread_id "
                "FROM session_profile_bindings b LEFT JOIN provider_sessions c "
                "ON c.session_id=b.session_id "
                "WHERE b.session_id=?",
                (session_id,),
            )
            if session is None or session["origin"] != "profile" or binding is None:
                raise ProfileError("corrupt")
            row = _one(
                connection,
                "SELECT * FROM profile_revisions WHERE profile_id=? AND revision=?",
                (binding["profile_id"], binding["profile_revision"]),
            )
            if row is None:
                raise ProfileError("corrupt")
            owner = connection.execute(
                "SELECT bot_id FROM session_bot_memory WHERE session_id=?", (session_id,)
            ).fetchone()
            binding["bot_id"] = owner[0] if owner else None
            # The same test the Bot's thread listing applies, so a client past that listing's
            # cap can still tell a routine run, which carries the same memory binding, from a
            # task thread.
            binding["routine"] = binding["launch_origin"] == "routine" or (
                connection.execute(
                    "SELECT 1 FROM task_attempts WHERE session_id=? LIMIT 1", (session_id,)
                ).fetchone()
                is not None
            )
            own = not _runs_profile(binding["runtime"])
            if binding["provider"] != (binding["runtime"] if own else None):
                raise ProfileError("corrupt")
            if own and provider(binding["runtime"]).bots is None:
                raise ProfileError("launch_changed")
            if own and (
                binding["bot_id"] is None
                or binding["launch_origin"] != "interactive"
                or binding["routine"]
                or binding["provider_scope"] != self.scope
                or binding["rooted"]
                or connection.execute(
                    # A relay or task can be linked to a card after preparation by bind_run.
                    # That link keeps its original Bot and grants no new permissions.
                    "SELECT 1 FROM card_runs WHERE session_id=? AND "
                    "(kind NOT IN ('task','thread') OR bot_id<>? OR workspace_id<>?) "
                    "UNION ALL SELECT 1 FROM session_roots WHERE session_id=? "
                    "UNION ALL SELECT 1 FROM bot_code_copies WHERE session_id=? AND state='bound'",
                    (
                        session_id,
                        binding["bot_id"],
                        binding["workspace_id"],
                        session_id,
                        session_id,
                    ),
                ).fetchone()
            ):
                raise ProfileError("launch_changed")
        document = _decode(row)
        if not own and binding["runtime"] != document["runtime"]["provider"]:
            raise ProfileError("corrupt")
        if binding["request_hash"] != _hash(
            [
                _id(binding["profile_id"]),
                _id(binding["command_id"]),
                session_id,
                _revision(binding["profile_revision"]),
                _id(binding["workspace_id"]),
            ]
            + ([binding["bot_id"]] if binding["bot_id"] is not None else [])
        ):
            raise ProfileError("corrupt")
        return binding, document, Prefs(session["mode"], session["effort"], session["model"])

    def session_bot(self, session_id: str) -> str | None:
        """The Bot a session is bound to (its Bot memory binding, as `_binding` reads it), or
        None; a session of any origin may ask."""
        require_private_store(self.store)
        with self.store._connection() as connection:
            owner = connection.execute(
                "SELECT bot_id FROM session_bot_memory WHERE session_id=?", (_id(session_id),)
            ).fetchone()
        return owner[0] if owner else None

    def bot_memory_settings_path(self, session_id: str) -> str | None:
        binding, _document, _prefs = self._binding(session_id)
        if binding["bot_id"] is None or not _runs_profile(binding["runtime"]):
            return None
        workspace = self._bot_workspace(binding)
        directory = self.bot_settings_directory
        if directory is None:
            raise ProfileError("launch_changed")
        # The session runs in the vault at every policy, so every file names the vault's
        # instruction files for Claude Code to skip. Outside an ordinary vault a workspace id puts
        # the memory folder under the app's data folder, the settings folder's parent, never in
        # the vault.
        workspace_id = None if binding["policy"] == "ordinary" else binding["workspace_id"]
        try:
            return write_settings(
                directory, Path(workspace.root.display), binding["bot_id"], workspace_id
            )
        except OSError, ValueError, protection.ProtectionError:
            raise ProfileError("bot_memory_unavailable") from None

    def bot_system_prompt(self, session_id: str) -> str | None:
        """Pinned instructions, rules and team on every Bot start and resume. Claude Code
        also gets memory recall (ADR-087). Keep vault file contents out of other agents' developer
        instructions."""
        binding, document, _prefs = self._binding(session_id)
        if binding["bot_id"] is None:
            return None
        workspace = self._bot_workspace(binding)
        own = not _runs_profile(binding["runtime"])
        if own:
            text = bot_memory_rule.own_bot_prompt(
                document["instructions"], provider(binding["runtime"])
            )
        else:
            text = bot_memory_rule.bot_system_prompt(
                document["instructions"],
                kanban=bot_memory_rule.kanban_skill_present(Path(workspace.root.display)),
            )
        text = bot_team.append_team(
            text,
            bot_team.team_text(
                self.store, self.profiles, binding["workspace_id"], binding["bot_id"]
            ),
        )
        # The approved memory this Bot recalls (ADR-087), as data after the rules; none until
        # the server binds recall, and none when the vault's records can't be read now.
        if not own and self._recall is not None:
            recalled = self._recall(binding["workspace_id"], binding["bot_id"], session_id)
            if recalled:
                text = f"{text}\n\n{recalled}"
        return text

    def bind_recall(self, recall: Callable[[str, str, str], str]) -> None:
        """Install the recall `bot_system_prompt` appends: (workspace id, Bot id, session id)
        to its tagged blocks, or ""."""
        self._recall = recall

    def _bot_workspace(self, binding: dict[str, Any]) -> Workspace:
        workspace = self._workspace(binding["workspace_id"])
        self._require_bot(binding)
        if (
            workspace.revision != binding["workspace_revision"]
            or workspace.policy != binding["policy"]
            or workspace.policy_revision != binding["policy_revision"]
        ):
            raise ProfileError("launch_changed")
        return workspace

    def _require_bot(self, binding: dict[str, Any]) -> None:
        if binding["bot_id"] is None:
            return
        with self.store._connection() as connection:
            owner = connection.execute(
                "SELECT profile_id,workspace_id FROM bots WHERE bot_id=?", (binding["bot_id"],)
            ).fetchone()
        if owner != (binding["profile_id"], binding["workspace_id"]):
            raise ProfileError("launch_changed")

    def own_bot_owner(self, agent: AgentProvider, session_id: str, workspace_id: str) -> str:
        """Recheck the live Bot for dispatch. Historical bindings outlast Bot removal."""
        binding, _, _ = self._binding(session_id)
        if (
            binding["runtime"] != agent
            or _runs_profile(binding["runtime"])
            or binding["workspace_id"] != workspace_id
        ):
            raise ProfileError("launch_changed")
        self._require_bot(binding)
        return binding["bot_id"]

    def bot_for(self, profile_id: str, workspace_id: str) -> str | None:
        with self.store._connection() as connection:
            row = connection.execute(
                "SELECT bot_id FROM bots WHERE profile_id=? AND workspace_id=?",
                (_id(profile_id), _id(workspace_id)),
            ).fetchone()
        return row[0] if row else None

    def _require_unchanged(
        self,
        binding: dict[str, Any],
        document: dict[str, Any],
        prefs: Prefs,
        workspace: Workspace,
        catalog: dict[str, Any],
    ) -> None:
        spec = self._spec(
            binding["profile_id"],
            binding["profile_revision"],
            document,
            prefs,
            workspace,
            binding["settings_revision"],
            catalog,
            binding["bot_id"],
        )
        if _hash(spec) != binding["launch_spec_hash"] or any(
            spec[key] != binding[key] for key in ("workspace_revision", "policy", "policy_revision")
        ):
            raise ProfileError("launch_changed")

    def validate_launch(self, session_id: str, prefs: Prefs) -> None:
        self._validate_launch(session_id, prefs, write=True)

    def _validate_launch(self, session_id: str, prefs: Prefs, *, write: bool) -> dict[str, Any]:
        binding, document, stored_prefs = self._binding(session_id)
        self._require_bot(binding)
        if prefs != stored_prefs:
            raise ProfileError("launch_changed")
        if not _runs_profile(binding["runtime"]):
            if prefs.mode not in provider(binding["runtime"]).modes or (
                prefs.model and prefs.model.startswith(PREFIX)
            ):
                raise ProfileError("launch_changed")
            self._require_own_source(binding, self.transcript_exists(session_id))
            workspace = self._workspace(binding["workspace_id"])
            catalog = self._bound_catalog(binding)
            if catalog is None:
                raise ProfileError("capability_changed")
            # The header may change this chat's permission between turns. Verify
            # the original launch hash with its initial mode and all other values intact.
            initial = replace(prefs, mode=bot_prefs(binding["runtime"]).mode)
            self._require_unchanged(binding, document, initial, workspace, catalog)
            if not self._evaluation(document, catalog, workspace, prefs, binding["bot_id"])[
                "launchable"
            ]:
                raise ProfileError("launch_blocked")
            return catalog
        runtime_model = document["runtime"]["model"]
        connection_ref = isinstance(runtime_model, str) and runtime_model.startswith(PREFIX)
        if not connection_ref and prefs.model and prefs.model.startswith(PREFIX):
            raise ProfileError("launch_blocked")
        launch_document = self._launch_document(document, stored_prefs)
        connection_route = connection_ref and launch_document is document
        if binding["native_started"] == 0 and self.transcript_exists(session_id):
            raise ProfileError("session_exists")
        workspace, readiness = self._workspace(binding["workspace_id"]), self.readiness()
        catalog = self.catalogs.get(binding["capability_key"])
        if not (self._route_ready(readiness) if connection_route else readiness.can_start):
            raise ProfileError("provider_unavailable")
        label = evidence_version(readiness.version)
        # An update is newer than the proven version this chat was bound on, which a later
        # proven version may already have passed, or proven itself, for a chat bound on an
        # unproven one. An evicted catalog's version is found below.
        bound = (
            (*PROVEN_VERSIONS, START_CHECK_VERSION)
            if catalog is None
            else (catalog["native_version"],)
        )
        older = []
        if label == START_CHECK_VERSION and readiness.version != label:
            older = [
                version
                for version in bound
                if version in PROVEN_VERSIONS and _numbers(version) < _numbers(readiness.version)
            ]
        elif (
            label in PROVEN_VERSIONS
            and START_CHECK_VERSION in bound
            and self._last_ran_by(session_id, readiness.version)
        ):
            older = [START_CHECK_VERSION]
        update = bool(older)
        if catalog is None and update:
            # A catalog can be evicted. The original launch hash still has to match
            # every bound field, including the label of an older version.
            for version in older:
                previous = {
                    "provider": binding["runtime"],
                    "adapter_version": ADAPTER_VERSION,
                    "native_version": version,
                    "catalog_key": binding["capability_key"],
                }
                try:
                    self._require_unchanged(binding, document, prefs, workspace, previous)
                except ProfileError:
                    continue
                break
            else:
                raise ProfileError("capability_changed")
        else:
            if (
                catalog is None
                or catalog["provider"] != binding["runtime"]
                or catalog["adapter_version"] != ADAPTER_VERSION
                or (not update and not same_evidence_class(catalog["native_version"], label))
                or _reviewed(catalog["capabilities"])
                != _reviewed(
                    label_baseline(
                        catalog["native_version"], models_observed=bool(catalog["models"])
                    )
                    if update
                    else baseline(readiness.version, models_observed=bool(catalog["models"]))
                )
            ):
                raise ProfileError("capability_changed")
            self._require_unchanged(binding, document, prefs, workspace, catalog)
        self._require_auto_allowed(binding, document, stored_prefs)
        if connection_route:
            with self.store._connection() as connection:
                routine = connection.execute(
                    "SELECT 1 FROM task_attempts WHERE session_id=?", (session_id,)
                ).fetchone()
            if binding["bot_id"] is None or routine is not None:
                raise ProfileError("launch_blocked")
            try:
                self.connections.resolve(runtime_model)
            except ConnectionError as error:
                raise ProfileError(_connection_refusal(error)) from None
        if update:
            return self._rebind_after_update(
                binding,
                document,
                prefs,
                workspace,
                readiness,
                connection_route=connection_route,
                write=write,
            )
        if catalog is None:
            raise ProfileError("capability_changed")
        if not self._evaluation(launch_document, catalog, workspace, prefs, binding["bot_id"])[
            "launchable"
        ]:
            raise ProfileError("launch_blocked")
        return catalog

    def _last_ran_by(self, session_id: str, version: str) -> bool:
        """Whether the chat's transcript shows its last run on proven `version` or an older one.

        A "2.x" binding does not keep its exact version, so without a transcript an update and
        a downgrade look the same, and the answer is no."""
        last = self.last_cli_version(session_id)
        if last is None or not (last in PROVEN_VERSIONS or evidence_version(last) != last):
            return False
        return _numbers(last) <= _numbers(version)

    def _rebind_after_update(
        self,
        binding: dict[str, Any],
        document: dict[str, Any],
        prefs: Prefs,
        workspace: Workspace,
        readiness: ProviderReadiness,
        *,
        connection_route: bool,
        write: bool,
    ) -> dict[str, Any]:
        """Review a bound launch on a newer CLI. A preview changes neither stored row."""
        catalog = self._catalog(
            connection_route=connection_route, observe=write, readiness=readiness
        )
        launch = self._launch_document(document, prefs)
        if not self._evaluation(launch, catalog, workspace, prefs, binding["bot_id"])["launchable"]:
            raise ProfileError("capability_changed")
        if write:
            spec = self._spec(
                binding["profile_id"],
                binding["profile_revision"],
                document,
                prefs,
                workspace,
                binding["settings_revision"],
                catalog,
                binding["bot_id"],
            )
            with self.store._connection(write=True) as connection:
                changed = connection.execute(
                    "UPDATE session_profile_bindings SET capability_key=?, launch_spec_hash=? "
                    "WHERE session_id=? AND capability_key=? AND launch_spec_hash=?",
                    (
                        catalog["catalog_key"],
                        _hash(spec),
                        binding["session_id"],
                        binding["capability_key"],
                        binding["launch_spec_hash"],
                    ),
                ).rowcount
                if not changed:
                    raise ProfileError("launch_changed")
        return catalog

    def native_initialized(self, session_id: str, facts: StartFacts | None = None) -> None:
        """Mandatory post-initialize checkpoint before any profile text can be submitted.

        `facts` is what Claude Code itself reported when this process started. Every refusal
        raises before `native_started` is set: `capability_changed` for a missing bound catalog
        or a reported version of another evidence class than the bound catalog's; for
        start-checked rows, one of START_CHECK_CODES for a missing or unconfirming report; and,
        whenever `facts` is given, `model_unconfirmed` for a pinned native model or a routine's
        native preference absent from its menu, for a static binding too, which otherwise needs
        no report at all. Connection refs do not require a native-menu entry.
        """
        binding, document, prefs = self._binding(session_id)
        if not _runs_profile(binding["runtime"]):
            # The agent persists its thread only on first send. bind_provider_thread
            # records native_started in that same transaction.
            self.validate_launch(session_id, prefs)
            return
        if binding["bot_id"] is not None:
            self._bot_workspace(binding)
        catalog = self.catalogs.get(binding["capability_key"])
        if catalog is None:
            raise ProfileError("capability_changed")
        if (
            facts is not None
            and facts.version is not None
            and not same_evidence_class(evidence_version(facts.version), catalog["native_version"])
        ):
            raise ProfileError("capability_changed")
        self._require_unchanged(
            binding, document, prefs, self._workspace(binding["workspace_id"]), catalog
        )
        launch_document = self._launch_document(document, prefs)
        model = prefs.model if launch_document is not document else document["runtime"]["model"]
        if isinstance(model, str) and model.startswith(PREFIX):
            model = None
        if any(row["evidence"] == START_CHECK_EVIDENCE for row in catalog["capabilities"]):
            self._require_confirmed(launch_document, prefs, facts, model=model)
        elif facts is not None and model is not None and model not in facts.models:
            # A static binding needs no report, but baseline()'s model_selection row only needs
            # a non-empty menu, never the pinned model's presence in it: check that here too.
            raise ProfileError("model_unconfirmed")
        with self.store._connection(write=True) as connection:
            changed = connection.execute(
                "UPDATE session_profile_bindings SET native_started=1 WHERE session_id=? "
                "AND native_started IN (0,1) AND EXISTS "
                "(SELECT 1 FROM sessions WHERE session_id=? AND origin='profile')",
                (session_id, session_id),
            ).rowcount
            if changed != 1:
                raise ProfileError("corrupt")

    def native_unsent(self, session_id: str) -> None:
        """Take `native_started` back for a Claude Code chat whose process ended with nothing sent:
        it left no transcript, so the chat opens again as a prepared one."""
        if self.transcript_exists(session_id):
            return
        with self.store._connection(write=True) as connection:
            connection.execute(
                "UPDATE session_profile_bindings SET native_started=0 WHERE session_id=?",
                (session_id,),
            )

    @staticmethod
    def _require_confirmed(
        document: dict[str, Any], prefs: Prefs, facts: StartFacts | None, *, model: str | None
    ) -> None:
        """Raise one of START_CHECK_CODES unless `facts` confirm the bound launch: its plan
        mode, its native model and every pinned app server (`viki_<name>`)."""
        if facts is None:
            raise ProfileError("start_unconfirmed")
        if prefs.mode == "plan" and facts.mode != "plan":
            raise ProfileError("plan_mode_unconfirmed")
        if model is not None and model not in facts.models:
            raise ProfileError("model_unconfirmed")
        pinned = document["tools"]["mcp_configuration"]
        if pinned is None:
            return
        try:
            names = set(json.loads(config_bytes(pinned))["mcpServers"])
        except McpConfigError:
            raise ProfileError("mcp_config_unconfirmed") from None
        if facts.mcp_servers is None or not names <= set(facts.mcp_servers):
            raise ProfileError("mcp_config_unconfirmed")

    @staticmethod
    def _require_own_source(binding: dict[str, Any], exists: bool) -> None:
        # The Claude transcript index must not claim another agent's Bot session id.
        if exists:
            raise ProfileError("session_exists")
        if bool(binding["native_started"]) != (binding["thread_id"] is not None):
            raise ProfileError(
                "transcript_missing" if binding["native_started"] else "session_exists"
            )

    def reopenable(self, session_id: str, exists: bool) -> None:
        binding, _document, _prefs = self._binding(session_id)
        if not _runs_profile(binding["runtime"]):
            self._require_own_source(binding, exists)
            return
        if bool(binding["native_started"]) != exists:
            raise ProfileError("session_exists" if exists else "transcript_missing")
