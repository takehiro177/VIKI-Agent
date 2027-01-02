"""Claude Code's chats in one launch: its own transcripts, read through the catalog."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

from anyio.to_thread import run_sync

from viki_agent.accounts import ClaudeAccounts
from viki_agent.catalog import Catalog, HistoryPage
from viki_agent.config import Config
from viki_agent.conversations.inventory_api import SkillQuery
from viki_agent.domain import CanonicalRoot
from viki_agent.drivers.claude.control import EFFORTS, PERMISSION_MODES
from viki_agent.events import Event, SessionsResult
from viki_agent.profiles.native_assets import (
    NativeAssetError,
    NativeAssetInspector,
    claude_user_root,
)
from viki_agent.session import SessionActor, SessionManager
from viki_agent.workspaces import WorkspaceService


class ClaudeChats:
    def __init__(
        self,
        manager: SessionManager,
        catalog: Catalog,
        config: Config,
        *,
        accounts: ClaudeAccounts | None,
        workspaces: WorkspaceService | None,
        inspector: Callable[[], NativeAssetInspector | None],
        personal: Callable[[], CanonicalRoot | None],
    ) -> None:
        self._manager, self._catalog, self._config = manager, catalog, config
        self._accounts, self._workspaces = accounts, workspaces
        self._inspector, self._personal = inspector, personal

    async def rows(self) -> SessionsResult:
        return await asyncio.to_thread(self._catalog.list_sessions)

    async def page(self, chat: SessionActor, before_uuid: str | None) -> HistoryPage:
        return await asyncio.to_thread(
            self._catalog.history, chat.history_source, before_uuid=before_uuid, until=chat.since
        )

    async def last_page(self, session_id: str) -> HistoryPage:
        return await run_sync(self._catalog.history, session_id)

    async def whole(
        self, chat: SessionActor, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage:
        async with asyncio.timeout(seconds):
            # Past the time its thread goes on, and the next try finds what it parsed.
            return await asyncio.to_thread(self._whole, chat)

    def _whole(self, chat: SessionActor) -> HistoryPage:
        if self._catalog.exists(chat.session_id):
            return self._catalog.whole_history(chat.session_id)
        # A fork before its first turn: its source, as far as the window shows it.
        return self._catalog.whole_history(chat.history_source, until=chat.since)

    async def choose(
        self,
        chat: SessionActor,
        kind: Literal["mode", "model", "effort"],
        value: str,
        *,
        expected_generation: str,
        current: Callable[[], bool],
    ) -> tuple[str, str]:
        if kind == "effort":
            if value not in EFFORTS:
                return "rejected", "invalid_effort"
            saved = await chat.set_effort(
                value, expected_generation=expected_generation, current=current
            )
            return ("applied", "") if saved else ("unknown", "storage_unavailable")
        if kind == "mode":
            if value not in PERMISSION_MODES:
                return "rejected", "invalid_mode"
            await chat.set_mode(value, expected_generation=expected_generation, current=current)
        else:
            await chat.set_model(value, expected_generation=expected_generation, current=current)
        return "unknown", "native_unconfirmed"

    def attach(
        self, session_id: str, *, profile: bool | None = None, exists: bool = True
    ) -> SessionActor:
        if profile and not exists:
            return self._manager.attach_prepared(session_id, profile=True)
        return self._manager.open(session_id, profile=profile, agent_cli=not profile)

    async def create(
        self, session_id: str, *, model: object, effort: str | None, start: bool
    ) -> SessionActor:
        actor = await self._manager.create_patiently(
            session_id, expected_model=model, agent_cli=True
        )
        if start:
            await actor.start()
        return actor

    def sync_data(self, chat: SessionActor) -> dict[str, Any]:
        return {}

    async def _menu_home(
        self, session_id: str, query: SkillQuery, actor: SessionActor | None
    ) -> Path:
        """An open chat owns its account. A draft can still choose one before Send."""
        workspaces, accounts = self._workspaces, self._accounts
        assert workspaces is not None
        if accounts is None:
            if query.account not in (None, "default"):
                raise NativeAssetError("source_unavailable")
            return self._config.claude_home
        if actor is not None:
            directory = await actor.claude_config_dir()
            return Path(directory) if directory else accounts.default_home
        if accounts.extra:
            existing = await run_sync(self._catalog.transcript_home, session_id)
            if existing is not None:
                return existing
        root = await run_sync(self._manager.app_state.store.get_session_root, session_id)
        workspace_id = (
            root["workspace_id"]
            if root
            else query.project_id or workspaces.resolve_active().workspace.workspace_id
        )
        return await run_sync(accounts.for_new, query.account, None, workspace_id)

    async def skills(
        self,
        session_id: str,
        query: SkillQuery,
        folder: CanonicalRoot,
        *,
        rooted: bool,
        chat: SessionActor | None,
    ) -> dict[str, object] | None:
        workspaces, inspector = self._workspaces, self._inspector()
        if workspaces is None or inspector is None:
            return None
        active = workspaces.resolve_active()
        home = await self._menu_home(session_id, query, chat)
        if home != self._config.claude_home or self._personal() is None:
            personal = await asyncio.to_thread(
                claude_user_root, home, config_dir_invalid=self._config.claude_config_dir_invalid
            )
            inspector = NativeAssetInspector(workspaces, claude_home=personal)
        # Chat-only scratch and transient vaults aren't native catalog sources.
        scan = rooted or active.workspace.persistent
        return await run_sync(inspector.menu_skills, folder if scan else None)

    async def close(self) -> None:
        return
