"""Authenticated local HTTP APIs and the generation-scoped v2 session socket.

Host and Origin are admitted before a socket is accepted. Its first frame must carry the
launch token and protocol version within five seconds. Tokens, prompts and frame bodies
never reach logs. JSON uses ASCII escaping, including unpaired Unicode surrogates.

One bounded writer preserves each connection's emission order. Recovery captures replay or a
bounded snapshot, subscribes, then acknowledges synchronization without an intervening await.
Session events identify actor generation and subscription request; history has its own request
correlation. Mutations require the current actor generation and a command ID. Approval choices
also bind the captured runtime, request and turn. No disconnected mutation queue is replayed.
Socket receipts describe local invocation only. Each connection keeps up to 1,024 commands,
evicting the oldest answered ones first. A retransmit after eviction is dispatched again.
Durable turn acceptance is the separate command_api.py / command_runtime.py service.

Window slots are reserved after authentication. Pending handshakes have a separate limit
shared with voice. Per-connection and application task limits bound
admitted work; overflow or a failed/slow writer forces resynchronization. A history page the
catalog could not produce — busy, unreadable, missing under a session that should have a
transcript, or past its serialized response budget — returns a correlated error instead of
triggering a reconnect loop; a page read from a transcript's newest window carries its events
and says which budget cut it short. Disconnect detaches subscriptions; admitted mutations retain
application ownership. Shutdown closes command admission, cancels and joins owned socket work,
closes actors and drains storage.

Bearer-authenticated catalog and rails reads run off-loop, and the catalog routes answer with
the listing's or the search's own observation of itself: what it could not read is counted, not
silently dropped. A search query is length-bounded and its correlation id validated before any
file is opened. Draft and command APIs enforce their own bounded intake and Origin policy.
Static assets are public. OS openers accept only validated
web/mail links, in-vault files or catalog-derived transcripts.
"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import functools
import hashlib
import itertools
import json
import logging
import re
import secrets
import time
import unicodedata
import uuid
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, Never

import anyio
from anyio.to_thread import run_sync
from starlette.applications import Starlette
from starlette.datastructures import Headers, MutableHeaders
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import PlainTextResponse, Response
from starlette.routing import BaseRoute, Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from starlette.websockets import WebSocket, WebSocketDisconnect

from viki_agent import events, protection, rails, winproc
from viki_agent.accounts import ClaudeAccounts
from viki_agent.api_json import unique_object
from viki_agent.app import folder_dialog
from viki_agent.app.agent_api import agent_routes
from viki_agent.app.agent_changes import AgentChangeError, AgentChanges
from viki_agent.app.agent_grants import AgentGrants
from viki_agent.app.cli_updates import CliUpdates, cli_update_routes
from viki_agent.app.codex_login import CodexLogin, codex_login_routes
from viki_agent.app.data_api import LocationsService, ResetService, data_routes
from viki_agent.app.diagnostics import ProviderChecks, Readiness
from viki_agent.app.diagnostics_api import diagnostics_routes
from viki_agent.app.exports import ExportService
from viki_agent.app.handover_tools import (
    AgentCheck,
    AgentFacts,
    HandoverTools,
    claude_limit,
    codex_facts,
)
from viki_agent.app.imports import ImportService
from viki_agent.app.message_tools import Chat, ChatState, JoinedTools, MessageTools, chats_of
from viki_agent.app.provider_login import provider_login_routes
from viki_agent.app.settings import (
    McpOff,
    SettingsError,
    SettingsService,
    codex_bots,
    proof_commands,
)
from viki_agent.app.settings_api import settings_routes
from viki_agent.app.workspace_api import workspace_routes
from viki_agent.automation.card_runner import (
    FIRST_CARD,
    AuthorGone,
    CardRunner,
    clear_prompt,
    recorded_verdict,
    seats,
)
from viki_agent.automation.folder_changes import notes_changed
from viki_agent.automation.kanban import KANBAN_FOLDER, card_key, shown_cards, waiting_cards
from viki_agent.automation.routines import RoutineService, stamp
from viki_agent.automation.routines_api import routine_routes
from viki_agent.automation.scheduler import Clock, Scheduler, SystemClock
from viki_agent.automation.seat_host import SeatHost
from viki_agent.automation.tasks import Attempt, TaskRunner, TaskStore
from viki_agent.catalog import (
    HISTORY_PAGE_BYTES,
    QUERY_MAX_CHARS,
    Catalog,
    HistoryPage,
    project_dir,
)
from viki_agent.code.bot_code import BotCode
from viki_agent.code.card_line import CardLine, card_auto_approved
from viki_agent.code.card_line_api import card_line_routes
from viki_agent.code.card_publish import CardPublish
from viki_agent.code.check_runs import CheckRunner
from viki_agent.code.checks_api import check_routes
from viki_agent.code.code_api import code_routes, code_save_routes
from viki_agent.code.code_checkout import GitSettings
from viki_agent.code.code_checks import CheckService, CodeRunError, trusted_root
from viki_agent.code.code_commit import CodeCommitter
from viki_agent.code.code_files import CodeError, CodeFiles
from viki_agent.code.code_git import CodeGit
from viki_agent.code.code_health import CodeHealth
from viki_agent.code.code_integration import CodeIntegration
from viki_agent.code.code_review import CodeReview
from viki_agent.code.code_save import CodeSaver
from viki_agent.code.code_update import CodeUpdate
from viki_agent.code.handover_returns import AskingChat, HandoverReturns
from viki_agent.code.handovers import Handovers, asking_chats
from viki_agent.code.integration_api import integration_routes
from viki_agent.code.issues import IssueReader
from viki_agent.code.issues_api import issue_routes
from viki_agent.code.outside_worktrees import OutsideService
from viki_agent.code.pr_actions import PullActions
from viki_agent.code.pr_actions_api import pr_action_routes
from viki_agent.code.preview_windows import PreviewWindows
from viki_agent.code.previews import PreviewService
from viki_agent.code.previews_api import preview_routes
from viki_agent.code.projects import ProjectError, ProjectService
from viki_agent.code.proof_command import LandingPolicy
from viki_agent.code.pulls import PullIndex, PullReader
from viki_agent.code.pulls_api import pull_routes
from viki_agent.code.review_folders import ReviewFolders
from viki_agent.code.roots_api import root_routes
from viki_agent.code.session_roots import RootError, SessionRoots
from viki_agent.code.storage_api import storage_routes
from viki_agent.code.storage_sizes import StorageReport, StorageSizes
from viki_agent.code.terminal_socket import TerminalSocket
from viki_agent.code.terminals import TerminalService
from viki_agent.code.worker_chats import (
    CodexWorkers,
    WorkerChats,
    WorkerError,
    worker_row,
    worker_sessions,
)
from viki_agent.code.worktree_ready import WorktreeReady
from viki_agent.code.worktree_reclaim import Reclaimer
from viki_agent.code.worktrees import SWEEP_INTERVAL_S, WorktreeService, worktree_area
from viki_agent.config import Config
from viki_agent.conversations.approval_api import approval_routes
from viki_agent.conversations.approval_runtime import ApprovalDispatchRejected, ApprovalRunner
from viki_agent.conversations.approvals import (
    ApprovalError,
    ApprovalService,
    ChoiceInput,
    NativeRequest,
    PermissionChoice,
    QuestionChoice,
)
from viki_agent.conversations.artifact_details import ArtifactDetails
from viki_agent.conversations.between_chats import between_chats
from viki_agent.conversations.between_chats_api import between_chats_routes
from viki_agent.conversations.chat_archives import ConversationArchiveService
from viki_agent.conversations.chat_archives_api import conversation_archive_routes
from viki_agent.conversations.chat_parts import ChatLabels, ChatParts
from viki_agent.conversations.chat_reader import ChatReader
from viki_agent.conversations.codex import CodexConversations
from viki_agent.conversations.command_api import command_routes
from viki_agent.conversations.command_runtime import CommandRunner, storage_call
from viki_agent.conversations.commands import (
    CommandError,
    CommandInput,
    CommandRecord,
    CommandService,
)
from viki_agent.conversations.context_api import context_routes
from viki_agent.conversations.conversation_search import ConversationSearch
from viki_agent.conversations.conversation_search_api import routes as conversation_search_routes
from viki_agent.conversations.draft_api import draft_routes
from viki_agent.conversations.drafts import (
    DraftError,
    DraftService,
    draft_scope,
    require_private_store,
)
from viki_agent.conversations.handovers_api import handover_routes
from viki_agent.conversations.inventory_api import SkillQuery, inventory_routes
from viki_agent.conversations.limits_api import PlanLimits, limits_routes
from viki_agent.conversations.mcp_api import mcp_routes
from viki_agent.conversations.runs_api import run_routes
from viki_agent.conversations.session_metadata import SessionMetadataService
from viki_agent.conversations.session_metadata_api import session_metadata_routes
from viki_agent.conversations.session_prefs_api import session_prefs_routes
from viki_agent.conversations.session_windows_api import session_window_routes
from viki_agent.conversations.subagents_api import subagent_routes
from viki_agent.conversations.tool_sources import ToolSources
from viki_agent.daemon_thread import in_daemon_thread
from viki_agent.decision_loop import detectors
from viki_agent.decision_loop.agenda import DecisionAgenda
from viki_agent.decision_loop.api import decision_loop_routes
from viki_agent.decision_loop.app_look import AppLookReader
from viki_agent.decision_loop.card_reads import CardReads
from viki_agent.decision_loop.chat_watch import ChatWatch
from viki_agent.decision_loop.check_host import SavedCheckHost
from viki_agent.decision_loop.code_look import CodeLookReader
from viki_agent.decision_loop.contracts import (
    DecisionLoopError,
    DecisionSettings,
    ModelPort,
    WorkerChat,
    parse_settings,
)
from viki_agent.decision_loop.decision_notes import DecisionNotesReader
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.decision_loop.idea_runs import IdeaRuns
from viki_agent.decision_loop.inbox_host import SuggestionHost
from viki_agent.decision_loop.key_store import DecisionKeyStore
from viki_agent.decision_loop.missions import MissionService
from viki_agent.decision_loop.model import DecisionModel, TypeSafeHttp
from viki_agent.decision_loop.picture import links_of
from viki_agent.decision_loop.presence import PresenceTracker
from viki_agent.decision_loop.service import DecisionLoopService
from viki_agent.decision_loop.sight import Sight
from viki_agent.decision_loop.stats import DecisionLoopStats
from viki_agent.decision_loop.store import DecisionLoopStore
from viki_agent.decision_loop.vault_look import VaultLookReader
from viki_agent.domain import CanonicalRoot, Capabilities, StorageReadiness, Workspace
from viki_agent.drivers.base import StartError, StartFacts
from viki_agent.drivers.claude.control import EFFORTS, PERMISSION_MODES, Launch
from viki_agent.drivers.codex import CODEX_MODES, DEFAULT_CODEX_MODE
from viki_agent.drivers.codex.transport import valid_reasoning_effort
from viki_agent.drivers.provider import CHAT_AGENTS
from viki_agent.drivers.roster import provider as provider_record
from viki_agent.events import (
    ModelOption,
    OtherSession,
    SearchResult,
    SessionStarted,
    TextDone,
    VaultSessions,
)
from viki_agent.llm.api import connection_routes
from viki_agent.llm.connections import PREFIX, Connections
from viki_agent.llm.gateway import Gateway
from viki_agent.llm.magpie import Magpie
from viki_agent.llm.magpie_api import magpie_routes
from viki_agent.media.assets import AssetService, collect_scopes
from viki_agent.media.assets_api import asset_routes
from viki_agent.media.avatars import AvatarService
from viki_agent.media.avatars_api import avatar_routes
from viki_agent.messaging import card_claims, card_prompts, card_runs
from viki_agent.messaging.bot_fence import WriteFence, claude_code_homes
from viki_agent.messaging.bot_files import BotFiles
from viki_agent.messaging.bot_learning import BotLearning, LearningError
from viki_agent.messaging.bot_learning_api import bot_learning_routes
from viki_agent.messaging.bot_memory_api import BotMemoryArea, bot_memory_routes
from viki_agent.messaging.bot_records import app_records
from viki_agent.messaging.bot_reflect import AutoLearning, LearningRunner
from viki_agent.messaging.bot_runtime import BotRuntime
from viki_agent.messaging.bot_threads import BotThreadService
from viki_agent.messaging.bot_usage import BotUsage
from viki_agent.messaging.bot_usage_api import UsageViews, bot_usage_routes, turn_end_capture
from viki_agent.messaging.bot_usage_report import Names
from viki_agent.messaging.bots import BotError, BotService, unchecked_codex
from viki_agent.messaging.bots_api import bot_routes
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.messaging.discord_channel import DiscordChannel
from viki_agent.messaging.mattermost_bot import MattermostBot, RemoteBot
from viki_agent.messaging.mattermost_bot import MattermostBot as _MattermostBridge
from viki_agent.messaging.mattermost_config import MattermostConfig
from viki_agent.messaging.mattermost_http import MattermostHttp
from viki_agent.messaging.messaging_api import messaging_routes, messaging_settings_routes
from viki_agent.messaging.messaging_channel import Provider
from viki_agent.messaging.messaging_config import DiscordConfig, SlackConfig
from viki_agent.messaging.messaging_runtime import BridgeFactory, MessagingError, MessagingRuntime
from viki_agent.messaging.messaging_store import Config as MessagingConfig
from viki_agent.messaging.messaging_store import MessagingConfigStore, MessagingStoreError, Saved
from viki_agent.messaging.slack_channel import SlackChannel
from viki_agent.profiles.mcp_config import sweep_mcp_directory
from viki_agent.profiles.native_assets import (
    NativeAssetError,
    NativeAssetInspector,
    claude_user_root,
)
from viki_agent.profiles.native_assets_api import native_asset_routes
from viki_agent.profiles.profile_capabilities import (
    ADAPTER_VERSION,
    baseline,
    evidence_version,
    observed_models,
)
from viki_agent.profiles.profile_launch import START_CHECK_CODES, ProfileLaunchService
from viki_agent.profiles.profiles_api import profile_routes
from viki_agent.profiles.provider_catalogs import ProviderCatalogService
from viki_agent.profiles.service import ProfileError, ProfileService
from viki_agent.protection import ProtectionError
from viki_agent.session import (
    CodexScope,
    CommandDispatchRejected,
    Envelope,
    ReaderLaunch,
    SessionActor,
    SessionManager,
    WorkerLaunch,
    _finish_cleanup,
    now_iso,
)
from viki_agent.session_temp import SessionTemp
from viki_agent.state import MAX_MODEL_BYTES, MODEL_UNSPECIFIED, Prefs
from viki_agent.storage import (
    CodexSessionRow,
    SessionStore,
    StateError,
    check_file,
    patiently,
    patiently_on_loop,
)
from viki_agent.turn_input import TurnInput
from viki_agent.vault_storage import VaultBootstrap
from viki_agent.vaults.capture_api import capture_routes
from viki_agent.vaults.capture_suggest import CaptureSuggester
from viki_agent.vaults.captures import CaptureService
from viki_agent.vaults.decision_api import decision_routes
from viki_agent.vaults.decisions import DecisionService
from viki_agent.vaults.memory import MemoryService
from viki_agent.vaults.proposal_api import proposal_routes
from viki_agent.vaults.proposals import ProposalService
from viki_agent.vaults.skill_proposal_api import skill_proposal_routes
from viki_agent.vaults.skill_proposals import SkillProposalService
from viki_agent.vaults.suggestion_memory import SuggestionMemory
from viki_agent.vaults.vault import VaultError, VaultService
from viki_agent.vaults.vault_api import vault_routes
from viki_agent.vaults.vault_attachments import VaultAttachmentService
from viki_agent.vaults.vault_backup import VaultBackupService
from viki_agent.vaults.vault_bookmark_api import bookmark_routes
from viki_agent.vaults.vault_bookmarks import BookmarkService
from viki_agent.vaults.vault_knowledge_api import vault_knowledge_routes
from viki_agent.vaults.vault_lifecycle import VaultLifecycleService
from viki_agent.vaults.vault_mutation import MutationCoordinator, MutationError
from viki_agent.vaults.vault_operations import OperationJournal, RecoveryStore
from viki_agent.vaults.vault_ops_api import vault_ops_routes
from viki_agent.vaults.vault_publication import PublicationJournal, VaultPublicationService
from viki_agent.vaults.vault_restore import BackupRestoreService
from viki_agent.vaults.vault_write_api import vault_write_routes
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver, admits_note_writes
from viki_agent.voice.dictation_setup import DictationSetup
from viki_agent.voice.voice_api import voice_routes
from viki_agent.voice.voice_engine import WORKER as VOICE_WORKER
from viki_agent.voice.voice_pack_service import VoicePack
from viki_agent.voice.voice_service import VoiceService
from viki_agent.voice.voicebox import Voicebox
from viki_agent.window import MAX_WINDOWS, Spawn, WindowManager
from viki_agent.window_host import (
    UPDATE_EVERY_S,
    UPDATE_FIRST_S,
    WindowHost,
    run_update_checks,
)
from viki_agent.workspaces import WorkspaceError, WorkspaceService

# The four data services `data_routes` needs, in its own argument order.
DataServices = tuple[LocationsService, ExportService, ImportService, ResetService]

ALLOWED_HOSTS = frozenset({"127.0.0.1:8765", "localhost:8765"})
ORIGINS = frozenset({"http://127.0.0.1:8765", "http://localhost:8765"})
DEV_ORIGINS = frozenset({"http://127.0.0.1:5173", "http://localhost:5173"})
CSP = (
    "default-src 'self'; script-src 'self'; img-src 'self' data: blob:; connect-src 'self'; "
    "font-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; "
    "base-uri 'none'; form-action 'none'"
)
SECURITY_HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}
# The approval refusals that mean the record itself could not be written. The socket
# receipt names them all `storage_unavailable`, the reason the browser already reads as "nothing
# was saved, so nothing was handed over". Every other refusal reports its own code, including
# the `StateError` codes (`busy`, `incompatible`, `recovery_required`) that reach this seam
# through ApprovalService._access: they name a definite refusal that recorded nothing, and
# folding them into a storage reason would say less than the ledger knows.
STORAGE_REFUSALS = frozenset({"protection", "corrupt", "unsafe_path", "unavailable", "internal"})
UNAUTHORIZED = 4401  # WebSocket close code for a missing or wrong token; the client gives up
POLICY_VIOLATION = 1008  # WebSocket close code for a foreign Host/Origin, refused before accept
AUTH_TIMEOUT_S = 5.0
VAULT_POLL_S = 5.0
KANBAN_POLL_S = 1.0
# How long a vault's kanban/ folder stays quiet after a change before the card line releases
# the copies of cards that read done or cancelled: longer than Kanban's 10 s Undo
# (frontend useCardAnswer.ts UNDO_MS), so an Approve or Cancel the owner undoes keeps its
# worktree, and an Undo, itself a change, starts the wait again.
KANBAN_SETTLE_S = 15.0
ASSET_POLL_S = 3600.0
WS_MAX_SIZE = 1 << 20
PROTOCOL_MISMATCH = 4406
RESYNC_REQUIRED = 4410
MAX_SOCKET_CONNECTIONS = MAX_WINDOWS
MAX_PENDING_SOCKETS = 16
MAX_SOCKET_COMMANDS = 32
# In-flight `session.open` and `history.more` tasks per socket, checked against this alone and
# left out of MAX_SOCKET_COMMANDS and MAX_APP_SOCKET_COMMANDS: on each connect a window
# re-subscribes every chat it tracks at once (`socket.ts` `dial`) and asks each chat with no
# history yet for its first page as it syncs (`state/viki.ts`), and `chat.max_live_sessions`
# goes up to 999.
MAX_SOCKET_OPENS = 1024
MAX_APP_SOCKET_COMMANDS = 64
MAX_SOCKET_RECEIPTS = 1024
MAX_OUTBOUND_BYTES = 4 << 20
MAX_HISTORY_BYTES = HISTORY_PAGE_BYTES
MAX_CODEX_BINDINGS = 4096
RAILS_WAIT_S = 20.0
PLAN_READING_S = 3.0  # what a handover may wait for a launch's first plan reading
SOCKET_WRITE_TIMEOUT_S = 5.0
# Every bounded vault-lease wait: the vault clients abort at 15 s, so a lease refused at
# 10 s reaches the user as a typed `vault_locked`, not a timeout over a write that may land.
VAULT_LEASE_WAIT_S = 10.0

logger = logging.getLogger(__name__)


class SecurityMiddleware:
    """Refuses a foreign Host (HTTP 400, WebSocket closed before accept) and a foreign
    WebSocket Origin; adds SECURITY_HEADERS and Cache-Control: no-store to admitted HTTP
    responses. Plain ASGI so it also sees the websocket scope; BaseHTTPMiddleware does not.
    """

    def __init__(self, app: ASGIApp, *, dev: bool) -> None:
        self.app = app
        self.origins = ORIGINS | (DEV_ORIGINS if dev else frozenset[str]())

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if headers.get("host", "") not in ALLOWED_HOSTS:
            await self._refuse(scope, receive, send)
            return
        if scope["type"] == "websocket":
            if headers.get("origin") not in self.origins:
                await send({"type": "websocket.close", "code": POLICY_VIOLATION, "reason": ""})
                return
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                out = MutableHeaders(raw=message["headers"])
                for key, value in SECURITY_HEADERS.items():
                    out[key] = value
                out["cache-control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_with_headers)

    async def _refuse(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": POLICY_VIOLATION, "reason": ""})
        else:
            response = PlainTextResponse(
                "Bad Host header", status_code=400, headers=SECURITY_HEADERS
            )
            await response(scope, receive, send)


async def _server_error(_request: Request, _exc: Exception) -> Response:
    """Starlette's 500 comes from ServerErrorMiddleware, outside SecurityMiddleware, so it
    carries the security headers itself."""
    headers = {**SECURITY_HEADERS, "Cache-Control": "no-store"}
    return PlainTextResponse("Internal Server Error", status_code=500, headers=headers)


_UUID_FIELDS = frozenset(
    {
        "session_id",
        "fork_id",
        "before_uuid",
        "generation",
        "request_id",
        "command_id",
        "turn_id",
        "workspace_id",
        "worktree_id",
    }
)


def _is_canonical_uuid(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        return False
    return str(parsed) == value


def _valid_field(name: str, value: Any) -> bool:
    if name in _UUID_FIELDS:
        return _is_canonical_uuid(value)
    if name == "v":
        return type(value) is int and value == events.VERSION
    if name == "native_request":
        return (
            isinstance(value, dict)
            and set(value) == {"runtime_id", "request_id", "turn_id"}
            and all(_is_canonical_uuid(v) for v in value.values())
        )
    if name == "after_seq":
        return type(value) is int and 0 <= value <= (1 << 53) - 1
    if name == "line":
        return type(value) is int and 1 <= value <= 9_999_999
    if name in {"allow", "existing_only"}:
        return isinstance(value, bool)
    if name == "provider":
        return value in CHAT_AGENTS
    if name == "expected_effort":
        return valid_reasoning_effort(value)
    if name == "ui":  # a window's nonce, as `window_host.WindowHost.spawn` records it
        return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value) is not None
    if name == "expected_model":
        if value is None:
            return True
        if not isinstance(value, str) or not value:
            return False
        try:
            return len(value.encode("utf-8")) <= MAX_MODEL_BYTES
        except UnicodeError:
            return False
    if name == "answers":
        return isinstance(value, dict) and all(
            isinstance(k, str) and isinstance(v, str) for k, v in value.items()
        )
    return isinstance(value, str)


def _validate(raw: Any) -> tuple[str, dict[str, Any]] | None:
    """A structurally valid client message: a JSON object whose `type` is a known
    events.CLIENT_MESSAGES key and whose required (and present optional) fields have the right
    shape. A message with any other key is refused."""
    if not isinstance(raw, dict):
        return None
    type_ = raw.get("type")
    if not isinstance(type_, str) or type_ not in events.CLIENT_MESSAGES:
        return None
    allowed = {"type", *(name.removeprefix("?") for name in events.CLIENT_MESSAGES[type_])}
    if not set(raw) <= allowed:
        return None
    for spec in events.CLIENT_MESSAGES[type_]:
        optional = spec.startswith("?")
        name = spec[1:] if optional else spec
        if name not in raw:
            if optional:
                continue
            return None
        if not _valid_field(name, raw[name]):
            return None
    return type_, raw


def _log_dropped(raw: Any) -> None:
    type_ = raw.get("type") if isinstance(raw, dict) else None
    # isinstance before the membership test, the same order _validate uses: `{"type": {}}` is
    # valid JSON, and `{} in <dict>` raises TypeError — from the line whose whole job is to keep
    # a bad message from killing the socket.
    shown = type_ if isinstance(type_, str) and type_ in events.CLIENT_MESSAGES else "?"
    logger.warning("dropped invalid client message: type=%s", shown)


class SessionTargetUnavailable(Exception):
    """A window target lacks a current transcript or eligible prepared profile binding."""


def _refuse_unbranched(provider: Never) -> Never:
    """The end of a branch per provider. A new provider fails the type check at the call, and an
    app built without its branch answers the window that the chat is unavailable."""
    raise SessionTargetUnavailable


def existing_session_source(
    store: SessionStore,
    catalog: Catalog,
    profile_launch: ProfileLaunchService | None,
    session_id: str,
) -> tuple[bool, bool]:
    """Off-loop proof for a source-backed target: (transcript exists, profile origin).

    Window handoff and existing-only subscription share this check. A source changing during
    its reads is refused; a later explicit request can observe its new state.
    """
    origin = store.session_origin(session_id)
    exists = catalog.exists(session_id)
    profile = origin == "profile"
    if profile:
        if profile_launch is None:
            raise SessionTargetUnavailable
        try:
            profile_launch.reopenable(session_id, exists)
        except ProfileError:
            raise SessionTargetUnavailable from None
    elif not exists or (origin is None and store.reserved_session(session_id)):
        raise SessionTargetUnavailable
    if store.session_origin(session_id) != origin or catalog.exists(session_id) != exists:
        raise SessionTargetUnavailable
    if profile:
        assert profile_launch is not None
        try:
            profile_launch.reopenable(session_id, exists)
        except ProfileError:
            raise SessionTargetUnavailable from None
    return exists, profile


def _log_task_exception(task: asyncio.Task[None]) -> None:
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        logger.warning("client command failed: %s", type(exc).__name__)


_URL_SCHEMES = ("http://", "https://", "mailto:")


def _valid_open_url(value: str) -> bool:
    """Whether this is a URL we open. Markdown.tsx decides whether to draw the link at all, and
    the two must not disagree: a link the user can click that then silently does nothing is the
    worst shape a mismatch can take. The scheme is compared case-insensitively because the
    renderer lowercases it before its own check; whitespace stays rejected outright, and the
    renderer refuses to draw those too rather than this side being loosened to match."""
    if not value or any(ch.isspace() or unicodedata.category(ch) == "Cc" for ch in value):
        return False
    return value.lower().startswith(_URL_SCHEMES)


_BEARER_PREFIX = "Bearer "  # case-sensitive scheme, exactly one space; nothing else is accepted


def _bearer_ok(request: Request, token: str) -> bool:
    """Whether the request's Authorization header is exactly `Bearer <token>`, compared with
    secrets.compare_digest. Nothing else authenticates a REST call: not a query-string token,
    not a cookie. The header value is never logged."""
    header = request.headers.get("authorization", "")
    if not header.startswith(_BEARER_PREFIX):
        return False
    candidate = header[len(_BEARER_PREFIX) :]
    return secrets.compare_digest(candidate.encode(), token.encode())


def _unauthorized() -> Response:
    return Response(
        _dumps({"error": "unauthorized"}), status_code=401, media_type="application/json"
    )


def _bad_request(reason: str) -> Response:
    """A refused query parameter. `reason` names the parameter and what is wrong with it; the
    value itself never travels back (or into a log), since it is the user's search text."""
    return Response(_dumps({"error": reason}), status_code=400, media_type="application/json")


def _dumps(obj: Any) -> str:
    """The one encoder for every JSON payload the server sends. Starlette's websocket.send_json
    uses ensure_ascii=False, so a lone UTF-16 surrogate (a driver frame's text cut mid-pair)
    survives into the str; uvicorn's websockets-sansio then raises UnicodeEncodeError encoding
    it to bytes for the wire, which kills the writer task while the socket stays open and silent.
    ensure_ascii=True (the default, kept here) escapes it as \\udXXX instead, which the
    browser's JSON.parse turns into U+FFFD."""
    return json.dumps(obj, separators=(",", ":"))


def _history_data(page: HistoryPage, *, expects_transcript: bool) -> dict[str, Any]:
    """The `data` of one history.page frame. A page the catalog could not produce
    names why, so the conversation can say which of them happened instead of showing an empty
    history: `busy` (another read holds the parse permit, and the note offers a reload — never
    an automatic retry), `unavailable` (unreadable), `transcript_missing` (the file is gone from
    under a session that should have one) and `too_large` (over the serialized budget; the
    readers fit their pages to it, so this is the last guard). A `partial` page carries its
    events like any other and adds the note that older turns are beyond the tail budget;
    `omitted_steps` counts the steps left out of a turn too large for a page.

    `expects_transcript` is the actor's own knowledge: for a brand-new session the CLI writes
    the file on the first turn, so "no file" is an empty history and not a loss."""
    if page.status == "busy":
        return {"events": [], "next_before_uuid": None, "error": "busy"}
    if page.status == "unreadable":
        return {"events": [], "next_before_uuid": None, "error": "unavailable"}
    if page.status == "missing" and expects_transcript:
        return {"events": [], "next_before_uuid": None, "error": "transcript_missing"}
    data: dict[str, Any] = {
        "events": [events.history_item(e) for e in page.events],
        "next_before_uuid": page.next_before_uuid,
    }
    if page.status == "partial":
        # The one partiality a page has, and the only value protocol.ts admits:
        # the chain was built from a transcript's newest window, so it ends at that window.
        data["partial"] = "tail_budget"
    if page.omitted_steps:
        data["omitted_steps"] = page.omitted_steps
    if len(_dumps(data).encode("utf-8")) > MAX_HISTORY_BYTES:
        return {"events": [], "next_before_uuid": None, "error": "too_large"}
    return data


def _log_history_error(code: str) -> None:
    """One line for a history page that did not load: a code, never an id or text."""
    logger.warning("a history page did not load: code=%s", code)


class _VaultHub:
    """The single vault.sessions poller's current view, and every socket listening for
    changes to it. `live` (this app's own live sessions) is read fresh for every snapshot, so
    a reloaded page sees them at once; changes to either list go out at the next poll.

    The same sockets get kanban.changed from the Kanban watch, under the same generation and
    numbered by its own `kanban_seq`; a socket that connects gets no kanban.changed of its own."""

    def __init__(self, live: Callable[[], list[str]]) -> None:
        self.others: list[OtherSession] = []
        self._live = live
        self.generation = str(uuid.uuid4())
        self.seq = 0
        self.kanban_seq = 0
        self._last: Envelope = self.snapshot()
        self._broadcast = self._last
        self._subscribers: set[Callable[[Envelope], None]] = set()

    def snapshot(self) -> Envelope:
        data = VaultSessions(others=self.others, live=self._live()).data()
        if hasattr(self, "_last") and data != self._last["data"]:
            self.seq += 1
        envelope = {
            "v": 2,
            "type": "vault.sessions",
            "session_id": "",
            "generation": self.generation,
            "request_id": "",
            "seq": self.seq,
            "data": data,
        }
        self._last = envelope
        return envelope

    def subscribe(self, subscriber: Callable[[Envelope], None]) -> Callable[[], None]:
        self._subscribers.add(subscriber)
        return lambda: self._subscribers.discard(subscriber)

    def update(self, others: list[OtherSession]) -> None:
        self.others = others
        envelope = self.snapshot()
        # A connect snapshot records its change in _last without broadcasting it, so comparing
        # data with the last broadcast misses a later change back to that data; seq does not.
        if envelope["seq"] == self._broadcast["seq"]:
            return
        self._broadcast = envelope
        for subscriber in list(self._subscribers):
            subscriber(envelope)

    def kanban_changed(self, workspace_id: str) -> None:
        self.kanban_seq += 1
        envelope = {
            **events.KanbanChanged(workspace_id=workspace_id).envelope(
                "", self.kanban_seq, self.generation
            ),
            "request_id": "",
        }
        for subscriber in list(self._subscribers):
            subscriber(envelope)


async def _poll_vault_once(hub: _VaultHub, manager: SessionManager) -> None:
    others = await asyncio.to_thread(manager.others_in_vault)
    hub.update(others)


async def _poll_vault_loop(hub: _VaultHub, manager: SessionManager, poll_s: float) -> None:
    while True:
        await asyncio.sleep(poll_s)
        try:
            await _poll_vault_once(hub, manager)
        except Exception:  # a bad registry file must not end the poller
            logger.warning("vault session poll failed")


async def _watch_kanban_loop(
    hub: _VaultHub,
    reader: VaultService,
    workspace_id: str,
    poll_s: float,
    on_settled: Callable[[str], Awaitable[None]] | None = None,
    settle_s: float = KANBAN_SETTLE_S,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    """Stamp the vault's `kanban/` folder, passes `poll_s` apart, and send kanban.changed when the
    stamp differs from the last pass's; the first pass only records it. Once the folder has been
    quiet for `settle_s` after a change it awaits `on_settled` (the card line's release of finished
    cards' copies); a later change moves that moment on. A folder the reader refuses (missing,
    linked or unreadable) or a vault it cannot resolve has no stamp, so its coming or going is one
    change. Any other failure keeps the last stamp and logs one warning a streak."""
    last, seen, failing, hook_failing = None, False, False, False
    due: float | None = None
    while True:
        try:
            try:
                current = await asyncio.to_thread(reader.folder_stamp, workspace_id, KANBAN_FOLDER)
            except VaultError:
                current = None
            if seen and current != last:
                hub.kanban_changed(workspace_id)
                if on_settled is not None:
                    due = clock() + settle_s
            last, seen, failing = current, True, False
        except Exception:  # an unexpected failure must not end the watch
            if not failing:
                logger.warning("kanban watch failed")
            failing = True
        if on_settled is not None and due is not None and clock() >= due:
            due = None
            try:
                await on_settled(workspace_id)
                hook_failing = False
            except Exception:  # a failed hook must not end the watch
                if not hook_failing:
                    logger.warning("kanban change hook failed")
                hook_failing = True
        await asyncio.sleep(poll_s)


def transcripts_in(homes: Callable[[], Sequence[Path]]) -> Callable[[Path], bool]:
    """`WorktreeService`'s `has_transcripts`: whether any Claude account home, in `homes()`, has
    a transcript folder keyed to `path` (`catalog.project_dir`). A folder that cannot be read
    counts as having one, and nothing raises; blocking, so the service asks it off the loop."""

    def has_transcripts(path: Path) -> bool:
        try:
            return any(project_dir(home, path).exists() for home in homes())
        except OSError, ValueError:
            return True

    return has_transcripts


def admitting(admit: Callable[[str], object]) -> Callable[[Path], bool]:
    """`OutsideService`'s `admit_adopt` from `ProjectService.admit_adopt`: True when it admits the
    path, False for any refusal or failure, never raising."""

    def admits(path: Path) -> bool:
        try:
            admit(str(path))
        except Exception:
            return False
        return True

    return admits


def worktree_origins(store: SessionStore) -> Callable[[Sequence[str]], dict[str, str]]:
    """`root_routes`' `origin_of`: each known worktree id's origin, in one store read."""

    def origins(worktree_ids: Sequence[str]) -> dict[str, str]:
        return {
            worktree_id: detail["origin"]
            for worktree_id, detail in store.worktree_details(worktree_ids).items()
        }

    return origins


def worktree_cards(
    store: SessionStore,
) -> Callable[[Sequence[str]], dict[str, dict[str, str]]]:
    """`root_routes`' `card_of`: each linked worktree id's card (`vault_id`, `ref`), in one
    store read."""

    def cards(worktree_ids: Sequence[str]) -> dict[str, dict[str, str]]:
        return {
            worktree_id: {"vault_id": link["vault_id"], "ref": link["card_ref"]}
            for worktree_id, link in store.worktree_cards(worktree_ids).items()
        }

    return cards


def storage_readiness(
    store: SessionStore | None, data_dir: Path, *, refusal: str = "recovery_required"
) -> StorageReadiness:
    """What the app store can do right now: a trivial read proves it answers, and the data
    directory's own ACL is the same check the diagnostics document reports.

    One function so that `/api/v2/capabilities` and the diagnostics document never disagree
    about the store in the same launch. `None` is recovery mode: the store is what failed, and
    `refusal` is the code of the StateError the launcher caught. `recovery_required` names one
    refusal, the hot rollback journal the troubleshooting guide walks through; a corrupt, newer
    or busy store has its own code and its own procedure, so the shell must not call every
    failure a recovery.
    """
    if store is None:
        return StorageReadiness(state="unavailable", reason=refusal, private=None)
    try:
        store.get_settings()
    except StateError as exc:
        return StorageReadiness(state="unavailable", reason=exc.code, private=None)
    try:
        protection.require_private_directory(data_dir)
    except protection.ProtectionError:
        return StorageReadiness(state="read_only", reason="insecure_permissions", private=False)
    return StorageReadiness(state="ready", reason=None, private=True)


# The handlers among `create_app`'s `vault_workers` that copy or check out a whole folder. The
# rest are short, and a vault switch waits for them while it closes.
_FOLDER_MAKERS = frozenset(
    {
        "vault_knowledge_routes.<locals>.backup_run",
        "vault_knowledge_routes.<locals>.restore_apply",
        "root_routes.<locals>.create_worktree",
        "root_routes.<locals>.restore_worktree",
        "card_line_routes.<locals>.start",
    }
)


def _makes_folder(worker: asyncio.Task[Any]) -> bool:
    return getattr(worker.get_coro(), "__qualname__", None) in _FOLDER_MAKERS


# A profile or Bot chat keeps the revision it was prepared with, so the way on is a new one.
PROFILE_WAY_ON = (
    "Check its profile in Bot settings on the Bots page, then start a new conversation from the "
    "Bot. For a profile without a Bot, choose Use as Bot there first."
)
MSG_WORKERS_UNAVAILABLE = (
    "Worker chats aren't available in this launch, so this worker chat can't start. "
    "Restart VIKI Agent, then open it again."
)


def worker_row_refuses(store: SessionStore, session_id: str) -> None:
    """The spawn check without the worker service: a `worker_chats` row names a worker, which
    cannot run without its hooks, so its spawn is refused (`StartError`); no row lets the chat
    spawn as it is. A store failure raises its StateError, which refuses the spawn too."""
    if worker_row(store, session_id) is not None:
        raise StartError("bad_request", MSG_WORKERS_UNAVAILABLE)


class DecisionWorkers:
    """Decision's port to the worker chats (`contracts.WorkerStops`): the running workers with
    their worktree's display name and project, read on the caller's thread, and the owner's
    stops passed through. A worker whose tree is gone shows the tree's id and no project; a chat
    that was handed work has no tree and shows where it runs. Stop all also ends the replies the app
    started for work that came back."""

    def __init__(
        self, chats: WorkerChats, trees: WorktreeService, returns: HandoverReturns
    ) -> None:
        self._chats = chats
        self._trees = trees
        self._returns = returns

    def running(self) -> list[WorkerChat]:
        found: list[WorkerChat] = []
        for row in self._chats.running():
            tree = row.worktree_id
            view = None if tree is None else self._trees.view(tree)
            place = "the asking chat's folder"
            if row.role == "review":
                place = f"a copy of {place}"
            found.append(
                WorkerChat(
                    row.session_id,
                    view.name if view is not None else tree or place,
                    None if view is None else view.project,
                    row.created_at,
                )
            )
        return found

    def started_since(self, since: datetime) -> list[str]:
        return self._chats.started_since(since)

    async def stop_owner(self, session_id: str) -> bool:
        return await self._chats.stop_owner(session_id)

    async def stop_all(self) -> int:
        stopped, _ = await asyncio.gather(self._chats.stop_all(), self._returns.stop_all())
        return stopped


def create_app(
    *,
    config: Config,
    token: str,
    manager: SessionManager,
    catalog: Catalog,
    static_dir: Path | None,
    dev: bool = False,
    opener: Callable[[str], None] = winproc.open_external,
    auth_timeout_s: float = AUTH_TIMEOUT_S,
    vault_poll_s: float = VAULT_POLL_S,
    kanban_poll_s: float = KANBAN_POLL_S,
    kanban_settle_s: float = KANBAN_SETTLE_S,
    asset_poll_s: float = ASSET_POLL_S,
    worktree_sweep_s: float = SWEEP_INTERVAL_S,
    windows: WindowManager | None = None,
    settings: SettingsService | None = None,
    workspaces: WorkspaceService | None = None,
    agent_cli: Path | None = None,
    bootstrap: VaultBootstrap | None = None,
    readiness: Readiness | None = None,
    checks: ProviderChecks | None = None,
    diagnostics_document: Callable[[], dict[str, object]] | None = None,
    data: DataServices | None = None,
    owner: str | None = None,
    routine_clock: Clock | None = None,
    denied_roots: Callable[[], Sequence[Path]] | None = None,
    app_version: str = "",
    preview_spawn: Spawn | None = None,
    voice_worker: Path | None = None,
    voice_pack: VoicePack | None = None,
    dictation_setup: DictationSetup | None = None,
    decision_model: ModelPort | None = None,
    decision_clock: Clock | None = None,
    window_host: WindowHost | None = None,
    update_check_s: tuple[float, float] = (UPDATE_FIRST_S, UPDATE_EVERY_S),
    accounts: ClaudeAccounts | None = None,
    codex_login: CodexLogin | None = None,
    cli_updates: CliUpdates | None = None,
    switch_vault: Callable[[], None] | None = None,
) -> Starlette:
    """The app. The services for settings, workspaces and bootstrap, readiness, checks,
    diagnostics and data are optional and keyword-only, and each registers its route list only
    when supplied. The session routes, the route lists for commands, approvals, drafts,
    conversation search and artifacts, assets, avatars, session metadata, archives,
    inventory and profiles, and the routine routes always register; the native-asset list and
    the vault read and write lists register with `workspaces`, and the knowledge list
    (attachments, memory, backup, restore) with `workspaces` and `denied_roots`, the folders an
    export, backup or restore never writes into. The Decision routes and loop come with
    `workspaces` too: the loop asks `decision_model`, by default `DecisionModel(TypeSafeHttp())`,
    and runs on `decision_clock`, by default the system clock: not `routine_clock`, which the
    scheduler waits on. The agent surface and the window's Apply routes register together with
    `agent_cli` and `settings` (ADR-086); every ordinary chat's spawn then carries a grant into
    that surface (`manager.bind_agent_cli`), and the worker check, bound in every launch
    (`manager.bind_workers`), gives a worker chat's spawn its hooks and no grant. With
    `window_host` and `settings`, the lifespan
    runs `run_update_checks` on `update_check_s` (first, every) seconds. With `accounts`, every
    spawn runs on the Claude account `accounts.ClaudeAccounts` resolves
    (`manager.bind_accounts`), a new chat's prefs route takes its account, a sign-in can name
    one, and the capabilities list them. `codex_login` and `workspaces` enable Codex for the
    window's ordinary chats. `cli_updates` registers the Update all routes."""
    if config.vault is None:
        # The launcher replaces `vault` with the active workspace's working directory before it
        # gets here, and every scope, transcript folder and rails read is derived from it. No
        # working directory means there is nothing to serve, not a half-built app.
        raise ValueError("create_app needs a resolved working directory")
    if data is not None and owner is None:
        # The data routes carry the reset, and a ResetService whose owner matches no row deletes
        # exactly the in-flight rows the narrowing exists to keep — and reports them as deleted.
        # Failing to build the app is the only safe answer; a minted fallback would be silent.
        raise ValueError("create_app needs the launch owner when it serves the data routes")
    if data is not None and owner != data[3].owner:
        # A caller that built its ResetService for one owner and then named a different one here
        # would stamp the command/approval ledgers with `owner`, while the reset it serves
        # narrows on the other: the same `DELETE ... WHERE owner<>?` that is supposed to spare
        # every row this launch just wrote would instead take them, and report them deleted.
        # "The launch owner" is one fact, not two arguments that happen to agree.
        raise ValueError("create_app's owner must match the owner its ResetService was built with")
    vault = config.vault
    # Claude Code's own homes, which every Bot session's and worker chat's fence and guard keep.
    claude_homes = claude_code_homes(config.claude_home, accounts.extra_homes if accounts else ())
    magpie = Magpie(config.data_dir, host=window_host, opener=opener)
    codex_enabled = codex_login is not None and workspaces is not None
    codex_history = CodexConversations(config.data_dir)
    hub = _VaultHub(live=lambda: [actor.session_id for actor in manager.live()])
    background: set[asyncio.Task[None]] = set()
    # Bot learning (ADR-087, ADR-088): built with the vault services below, when there are any.
    bot_learning: BotLearning | None = None
    auto_learning: AutoLearning | None = None
    learning_runner: LearningRunner | None = None
    learning_tasks: set[asyncio.Task[Any]] = set()
    opening: set[asyncio.Task[None]] = set()  # every socket's MAX_SOCKET_OPENS tasks, also here
    socket_slots = anyio.CapacityLimiter(MAX_SOCKET_CONNECTIONS)
    pending: OrderedDict[int, anyio.CancelScope] = OrderedDict()
    socket_ids = itertools.count()
    draft_workers: set[asyncio.Task[Any]] = set()
    command_workers: set[asyncio.Task[Any]] = set()
    approval_workers: set[asyncio.Task[Any]] = set()
    settings_workers: set[asyncio.Task[Any]] = set()
    workspace_workers: set[asyncio.Task[Any]] = set()
    diagnostics_workers: set[asyncio.Task[Any]] = set()
    data_workers: set[asyncio.Task[Any]] = set()
    asset_workers: set[asyncio.Task[Any]] = set()
    avatar_workers: set[asyncio.Task[Any]] = set()
    metadata_workers: set[asyncio.Task[Any]] = set()
    window_workers: set[asyncio.Task[Any]] = set()
    archive_workers: set[asyncio.Task[Any]] = set()
    conversation_workers: set[asyncio.Task[Any]] = set()
    vault_workers: set[asyncio.Task[Any]] = set()
    profile_workers: set[asyncio.Task[Any]] = set()
    routine_workers: set[asyncio.Task[Any]] = set()
    bot_workers: set[asyncio.Task[Any]] = set()
    voice_workers: set[asyncio.Task[Any]] = set()
    agent_workers: set[asyncio.Task[Any]] = set()

    def read_voice_settings() -> Mapping[str, object]:
        return settings.read().effective if settings is not None else {}

    voice = VoiceService(
        config.data_dir, read_settings=read_voice_settings, worker=voice_worker or VOICE_WORKER
    )
    pack = voice_pack or VoicePack.create(config.data_dir)
    voicebox = Voicebox(read_voice_settings, pack=pack)
    setup = dictation_setup or DictationSetup.create(config.data_dir)
    profiles = ProfileService(manager.app_state.store)
    provider_catalogs = ProviderCatalogService(manager.app_state.store)
    model_connections = Connections(settings) if settings is not None else None
    profile_launch: ProfileLaunchService | None = None
    publications: VaultPublicationService | None = None
    session_roots: SessionRoots | None = None
    review_folders: ReviewFolders | None = None
    worktree_service: WorktreeService | None = None
    worktree_ready: WorktreeReady | None = None
    outside_service: OutsideService | None = None
    code_health: CodeHealth | None = None
    code_update: CodeUpdate | None = None
    project_service: ProjectService | None = None
    storage_sizes: StorageSizes | None = None
    storage_report: StorageReport | None = None
    # Built with the worktree service, after Decision's engine; the worker spawn check, bound
    # with the CLI keys, reads it at each spawn.
    worker_chats: WorkerChats | None = None
    handovers: Handovers | None = None
    message_tools: MessageTools | None = None
    check_runner: CheckRunner | None = None
    terminals: TerminalService | None = None
    preview_windows: PreviewWindows | None = None
    previews: PreviewService | None = None
    lifecycle: VaultLifecycleService | None = None
    recovery: RecoveryStore | None = None
    coordinator: MutationCoordinator | None = None
    resolve_root: WorkspaceMutationResolver | None = None
    code_files: CodeFiles | None = None
    memory_area: BotMemoryArea | None = None
    decision_client: ModelPort | None = None
    decision_missions: MissionService | None = None
    decision_engine: DecisionLoopEngine | None = None
    decision_watch: ChatWatch | None = None
    inbox_host: SuggestionHost | None = None
    idea_runs: IdeaRuns | None = None
    kanban_watch: tuple[VaultService, str] | None = None
    scope = draft_scope(vault)
    assets = AssetService(config.data_dir / "assets", manager.app_state.store, scope)
    avatars = AvatarService(config.data_dir / "assets" / "avatars", manager.app_state.store, assets)
    manager.bind_assets(assets.resolve)
    plan_limits = PlanLimits()
    manager.bind_limits(plan_limits.observe)

    def plan_account(workspace_id: str | None, bot_id: str | None) -> str | None:
        """The account `resolve_account` below gives a new chat in that project (None: this
        launch's own folder) or of that Bot, "" for the default one. None while that account is
        gone or can't be read. Reads the settings."""
        if accounts is None:
            return ""
        if workspace_id is None and workspaces is not None:
            workspace_id = workspaces.resolve_active().workspace.workspace_id
        try:
            home = accounts.for_new(None, bot_id, workspace_id)
        except StartError, SettingsError:
            return None
        return "" if home == accounts.default_home else str(home)

    def plan_reading(workspace_id: str | None, bot_id: str | None) -> Mapping[str, object] | None:
        """`PlanReading`: the newest reading of that account. None holds VIKI's own starts."""
        account = plan_account(workspace_id, bot_id)
        return None if account is None else plan_limits.latest_of(account or None)

    def first_card(workspace_id: str | None, bot_id: str | None) -> bool:
        """Whether this start is the card runner's one try on an account with no reading yet."""
        spent = FIRST_CARD.get()
        if spent is None:
            return False
        account = plan_account(workspace_id, bot_id)
        return account is not None and account not in spent

    def plan_actor(session_id: str) -> SessionActor | None:
        """The open chat, when its agent spends the plan that the readings are about."""
        actor = manager.get(session_id)
        return actor if actor is not None and provider_record(actor.provider).plan_pause else None

    def plan_home(session_id: str) -> str | None:
        """The Claude home (None: the default) that chat runs on, or for a chat of another agent
        the one a Claude chat in its folder would."""
        if accounts is None:
            return None
        actor = plan_actor(session_id)
        if actor is not None and actor.live:
            return actor.account_home
        home = catalog.transcript_home(session_id)
        if home is None:
            root = manager.app_state.store.get_session_root(session_id)
            workspace_id = None if root is None else root["workspace_id"]
            if workspace_id is None and workspaces is not None:
                workspace_id = workspaces.resolve_active().workspace.workspace_id
            home = accounts.for_new(None, None, workspace_id)
        return None if home == accounts.default_home else str(home)

    def plan_of(session_id: str) -> Mapping[str, object] | None:
        """The newest reading of `plan_home`'s account; None while that is gone or unreadable."""
        try:
            return plan_limits.latest_of(plan_home(session_id))
        except StartError, StateError, SettingsError:
            return None

    # Every Claude process's private `CLAUDE_CODE_TMPDIR`; the names an earlier run left are
    # noted here and purged by the lifespan, while new folders never reuse one of them.
    session_temp_root = config.data_dir / "session-tmp"
    session_temp = SessionTemp(session_temp_root)
    manager.bind_session_temp(session_temp)
    if settings is not None:
        manager.bind_max_live(settings.max_live_sessions)
    catalog.bind_history_media(assets.find_by_digest)
    catalog.bind_artifacts()

    def conversation_source(session_id: str) -> tuple[str, str | None]:
        actor = manager.get(session_id)
        return (actor.history_source, actor.since) if actor is not None else (session_id, None)

    def with_history(sessions: set[str]) -> set[str]:
        """Those a chat can go on in, asked in a worker thread: one that had a turn in this launch,
        or whose history its agent keeps. Without Codex its chats are not listed either."""
        store = manager.app_state.store
        found = {sid for sid in sessions if (held := manager.get(sid)) is not None and held.turns}
        claude: list[str] = []
        with store.shared_read():
            for session_id in sessions - found:
                binding = store.codex_session(session_id)
                if binding is None:
                    claude.append(session_id)
                elif codex_enabled and binding["scope"] == scope and binding["thread_id"]:
                    found.add(session_id)
        return found | {sid for sid, path in catalog.paths_for(claude).items() if path.is_file()}

    chat_parts = ChatParts(manager.app_state.store, scope, with_history)
    conversation_search = ConversationSearch(catalog, conversation_source)
    # One owner per launch, shared by both ledgers: "this launch" is one fact, and the reset
    # service is handed the same value so it can tell a live in-flight row from a dead launch's.
    # This launch-local default keeps the reset guard from seeing an unset owner.
    ledger_owner = owner if owner is not None else str(uuid.uuid4())
    commands = CommandRunner(
        CommandService(manager.app_state, vault, owner=ledger_owner),
        manager,
        ChatReader(catalog, codex_history),
        chat_parts,
    )
    assets.bind_history_metadata(commands.service.attachment_metadata)
    messaging_runtime: MessagingRuntime
    bridge_workspace_id: str | None = None
    messaging_workers: set[asyncio.Task[Any]] = set()
    approvals = ApprovalRunner(
        ApprovalService(manager.app_state, vault, owner=ledger_owner), manager
    )
    clock = routine_clock or SystemClock()
    admission_lock = windows.admission_lock if windows is not None else asyncio.Lock()

    def attended() -> bool:
        # A routine runs only while a window is open; a test app without windows is attended.
        return windows is None or (windows.count > 0 and not windows.closing)

    routines = RoutineService(
        manager.app_state.store, profiles, settings, workspaces, now=clock.wall
    )
    bots = (
        BotService(manager.app_state.store, profiles, routines, workspaces, now=clock.wall)
        if workspaces is not None
        else None
    )
    # Bot token usage: the dashboard's views over the active vault's Bot chats, and the hook that
    # schedules a capture at each chat turn's end (`observe`, below); a capture logs Bot chats only.
    usage: BotUsage | None = None
    usage_views: UsageViews | None = None
    schedule_capture: Callable[[str], None] | None = None
    if bots is not None and workspaces is not None:

        def usage_names() -> Names:
            """The names the usage views show: every profile's, the current Bots' ids and the
            model connections'. A connection list that cannot be read names no connection."""
            connections: dict[str, str] = {}
            if model_connections is not None:
                with contextlib.suppress(Exception):
                    connections = {row.id: row.name for row in model_connections.read()[1]}
            return Names(
                profiles={
                    profile["profile_id"]: profile["identity"]["name"]
                    for archived in (False, True)
                    for profile in profiles.list(archived)
                },
                bots=frozenset(bot["bot_id"] for bot in bots.list()),
                connections=connections,
            )

        usage = BotUsage(manager.app_state.store, catalog, now=clock.wall)
        usage_views = UsageViews(
            usage,
            manager.app_state.store,
            active=lambda: workspaces.resolve_active().workspace.workspace_id,
            names=usage_names,
            now=clock.wall,
        )
        schedule_capture = turn_end_capture(usage_views, bot_workers)

    def mattermost_bridge() -> MattermostBot | None:
        current = messaging_runtime.bridge("mattermost")
        return current if isinstance(current, _MattermostBridge) else None

    decision_store = DecisionLoopStore(manager.app_state.store)
    bot_runtime = (
        BotRuntime(
            bots,
            decision_store,
            bridge=mattermost_bridge,
            bridge_workspace=lambda: bridge_workspace_id,
            attended=attended,
            now=clock.wall,
        )
        if bots is not None
        else None
    )
    bot_admission_closed = False

    def close_bots() -> None:
        nonlocal bot_admission_closed
        bot_admission_closed = True
        if bot_runtime is not None:
            bot_runtime.close()

    if bot_runtime is not None:
        manager.bind_settle(bot_runtime.revoke_all)

    # Kanban card runs (`messaging.card_runs`): one watch ends, reopens and settles each live run
    # bound to a chat, and tells the run's vault of every change it writes. One writer per card
    # copy: a card session's process is closed before its task, check or fix run's end is written.
    # Once written, that end retries a card release refused while the card was busy (`CardLine`,
    # made with the routes below). A fresh check claim notes the card copy's head for the card's
    # automatic Publish (`CardPublish.note_check`, made with the same routes).
    team_runner: CardRunner | None = None
    team_started = False  # whether it runs, so the window knows who starts cards

    def landing_changed(vault_id: str) -> None:
        if card_memo:
            card_memo.invalidate()
        hub.kanban_changed(vault_id)

    def hold_released(vault_id: str) -> None:
        landing_changed(vault_id)
        if team_runner:
            team_runner.follow()

    card_memo: CardReads | None = None
    card_line: CardLine | None = None
    card_publisher: CardPublish | None = None

    async def card_run_ended(run_id: str) -> None:
        if card_memo:
            card_memo.invalidate()
        if card_line is not None:
            await card_line.run_ended(run_id)
        if team_runner:
            team_runner.follow()

    async def card_kanban_changed(workspace_id: str) -> None:
        if card_line is not None:
            await card_line.release_finished(workspace_id)
        if team_runner:
            team_runner.wake()

    card_watch = (
        CardRunWatch(
            manager.app_state.store,
            notify=hub.kanban_changed,
            now=lambda: stamp(clock.wall()),
            before_end=manager.close,
            after_end=card_run_ended,
            monotonic=clock.monotonic,
            reader=VaultService(workspaces) if workspaces is not None else None,
            check_head=lambda vault_id, ref: (
                card_publisher.check_head(vault_id, ref) if card_publisher else None
            ),
        )
        if bots is not None
        else None
    )

    async def begin_attempt(attempt: Attempt, document: dict[str, Any]) -> None:
        """A routine run bound to a Kanban card waits in the card-run watch for its first turn;
        then the Bot runtime's own begin."""
        if card_watch is not None and attempt.card is not None:
            card_watch.pend(
                attempt.session_id, document["workspace_id"], document["profile_id"], attempt.card
            )
        if bot_runtime is not None:
            await bot_runtime.begin_attempt(attempt, document)

    async def card_run(
        bot_id: str, raw: dict[str, Any], *, automatic: bool = False
    ) -> dict[str, Any]:
        """The Bots API's `card-run` action: bind the Bot's chat (`thread`, `task`) to a Kanban
        card, or claim a fresh session for a check or fix run on one before its thread starts,
        and watch the live run. A replayed bind first reopens its row, which app start or the
        chat's last turn may have ended, unless another live run now holds the card
        (`card_held`); a replayed claim is not watched again. A fresh task bind (the window binds
        before its first message) ends unless its session starts a turn within `CLAIM_START_S`,
        as a claim does; a thread bind and a replayed bind are not timed. A check or fix claim,
        the window Verifier launcher's automatic start, waits out Stop all and the plan pause
        (`auto_held` while Decision's `starts_held` holds). It is refused with the launch check's
        code while the Bot's profile can't start a chat, as a card's Start is, so nothing is
        claimed for a chat that cannot open. Without a bound project copy, it
        needs the owner's Start (`auto_unapproved`). A thread bind attaches an existing run."""
        if card_watch is None:
            raise BotError("not_found")
        watch, kind, now = card_watch, raw["kind"], stamp(clock.wall())
        claimed = kind in ("check", "fix")
        # A check or fix names no thread; a thread or task bind has no review key.
        if (raw["thread_id"] if claimed else raw["review_key"]) is not None:
            raise card_runs.CardRunError("invalid_input")
        engine = decision_engine  # assigned below in create_app, before any route serves

        admitted = engine.stop_alls() if automatic and engine else None

        def write() -> tuple[str, bool, str]:
            stops = 0 if engine is None else engine.stop_alls()  # read before the hold is
            # `starts_held` reads the settings on the calling thread, so in this worker thread.
            if (
                claimed
                and engine is not None
                and (
                    engine.starts_held(None, bot_id, probe=automatic and first_card(None, bot_id))
                    or (automatic and watch.resolving_stop())
                )
            ):
                raise card_runs.CardRunError("auto_held")
            if claimed and (launches := profile_launch) is not None:
                refusal = launches.launch_check(bot_id, card=True)
                # A Bot that is gone is the claim's own refusal.
                if refusal is not None and refusal["reason"] != "not_found":
                    raise card_runs.CardRunError(refusal["code"] or "launch_blocked")
            replace_run = (
                card_claims.unanswered_check(
                    manager.app_state.store, reader, bot_id, raw["ref"], raw["review_key"]
                )
                if kind == "check" and workspaces is not None
                else None
            )
            with manager.app_state.store._connection(write=True) as connection:
                if kind == "check" and bots is not None:
                    workspace = connection.execute(
                        "SELECT workspace_id FROM bots WHERE bot_id=?", (bot_id,)
                    ).fetchone()
                    if (
                        workspace
                        and connection.execute(
                            "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? "
                            "AND proof_key IS NOT NULL LIMIT 1",
                            (workspace[0], card_key(workspace[0], card_runs.card_ref(raw["ref"]))),
                        ).fetchone()
                    ):
                        verifier = seats(connection, workspace[0]).get("verifier")
                        if not verifier or verifier["bot_id"] != bot_id:
                            raise card_runs.CardRunError("self_check")
                if claimed:
                    run_id, replayed = card_claims.claim_run(
                        connection,
                        automatic=automatic,
                        bot_id=bot_id,
                        session_id=raw["session_id"],
                        ref=raw["ref"],
                        kind=kind,
                        review_key=raw["review_key"],
                        reader=VaultService(workspaces) if workspaces is not None else None,
                        now=now,
                        replace_run=replace_run,
                    )
                    if automatic and not replayed:
                        connection.execute(
                            "UPDATE card_runs SET auto_kind=? WHERE run_id=?", (kind, run_id)
                        )
                else:
                    seat = None
                    if kind == "thread":
                        vault_row = connection.execute(
                            "SELECT workspace_id FROM bots WHERE bot_id=?", (bot_id,)
                        ).fetchone()
                        if vault_row:
                            seat = next(
                                (
                                    role
                                    for role, worker in seats(connection, vault_row[0]).items()
                                    if worker["bot_id"] == bot_id
                                ),
                                None,
                            )
                    run_id, replayed = card_runs.bind_run(
                        connection,
                        bot_id=bot_id,
                        session_id=raw["session_id"],
                        ref=raw["ref"],
                        kind=kind,
                        thread_id=raw["thread_id"],
                        seat=seat,
                        reader=VaultService(workspaces) if workspaces is not None else None,
                        now=now,
                    )
                    if replayed and not card_runs.set_live(connection, run_id, True, now):
                        raise card_runs.CardRunError("card_held")
                row = connection.execute(
                    "SELECT workspace_id FROM bots WHERE bot_id=?", (bot_id,)
                ).fetchone()
                if claimed and not card_auto_approved(
                    connection, row[0], card_key(row[0], raw["ref"]), copy_at=now
                ):
                    raise card_runs.CardRunError("auto_unapproved")
            # Committed, and before the window gets the answer that starts the Verifier's thread:
            # the head noted is the one the check starts from. A replay notes nothing again.
            if kind == "check" and not replayed and card_publisher is not None:
                card_publisher.note_check(row[0], raw["ref"], run_id, raw["session_id"])
            # `follow_review` below covers an automatic claim.
            if claimed and not (replayed or automatic) and engine and card_line is not None:
                card_line.note_claim(row[0], raw["ref"], raw["session_id"], stops)
            return run_id, replayed, row[0]

        def watched(result: tuple[str, bool, str]) -> None:
            run_id, replayed, workspace_id = result
            if card_memo:
                card_memo.invalidate()
            if admitted is not None and card_line is not None and claimed and not replayed:
                card_line.follow_review(workspace_id, raw["ref"], raw["session_id"], admitted)
            if not (claimed and replayed):  # `track` tells the vault itself
                watch.track(
                    raw["session_id"],
                    run_id=run_id,
                    workspace_id=workspace_id,
                    kind=kind,
                    # The window binds a task run before its first message, so a fresh one
                    # is on the claim-start timer too; a replayed bind is not re-armed.
                    claimed=claimed or (kind == "task" and not replayed),
                )

        # The watch takes the run once it is committed, even if this call's waiter is cancelled.
        run_id, replayed, _workspace_id = await storage_call(write, watched)
        return {"run_id": run_id, "replayed": replayed}

    def _track(task: asyncio.Task[None]) -> None:
        background.add(task)
        task.add_done_callback(lambda t: (background.discard(t), _log_task_exception(t)))

    async def release_copies() -> None:
        service = worktree_service
        if service is not None:
            await service.release_copies()  # logs, never raises

    def copies_released() -> None:
        """On the loop, once a deletion or reset that may have released Bot code copies has
        committed: settle them now, outside that transaction. A copy still in use, or one the
        settle cannot finish, stays released for the next sweep's retry."""
        _track(asyncio.create_task(release_copies()))

    def capabilities() -> Capabilities:
        if readiness is None:
            # Unreachable: the only route that calls this is registered with the same object.
            raise ValueError("capabilities needs readiness")
        active = None
        available = True
        if workspaces is not None:
            # The launch keeps the workspace it resolved, but the selection is read fresh, as
            # the workspaces listing reads it: a choice made in this window must show here as
            # `restart_required` too, or the two routes disagree about the same store.
            active = dataclasses.replace(
                workspaces.resolve_active(), selected_id=workspaces.selected_id()
            )
            # The scratch workspace's root lives under the data directory, which the deny set
            # refuses on purpose, so only a persisted registration is re-canonicalised here.
            if active.workspace.persistent:
                available = workspaces.current_root(active.workspace) is not None
        caps = readiness.capabilities(
            active,
            storage_readiness(manager.app_state.store, config.data_dir),
            root_available=available,
        )
        if window_host is not None:
            # The desktop app checks for updates, so only a hosted window offers the check.
            caps = dataclasses.replace(caps, features={**caps.features, "updates": True})
        if codex_enabled:
            caps = dataclasses.replace(caps, features={**caps.features, "codex": True})
        if accounts is not None:
            # The accounts chats can run on, with no path: one stat per account folder.
            claude = dataclasses.replace(caps.provider["claude"], accounts=tuple(accounts.views()))
            caps = dataclasses.replace(caps, provider={**caps.provider, "claude": claude})
        return caps

    if settings is not None and workspaces is not None and readiness is not None:
        assert model_connections is not None
        profile_launch = ProfileLaunchService(
            profiles,
            settings,
            workspaces,
            provider_catalogs,
            lambda: capabilities().provider["claude"],
            vault,
            catalog.exists,
            last_cli_version=catalog.last_cli_version,
            connections=model_connections,
            route_can_start=lambda: (
                readiness.may_spawn()
                and not readiness.billing_preflight_blocked
                and storage_readiness(manager.app_state.store, config.data_dir).state == "ready"
            ),
        )
        profile_launch.transcript_gone = lambda session_id: (
            not catalog.has_transcript_for_cleanup(session_id)
        )
        launch_service = profile_launch
        if bots is not None:  # each Bots-list row says whether its Bot can start a chat now
            bots.bind_launch_check(profile_launch.launch_check)

        async def guard_profile(session_id: str, prefs: Prefs) -> None:
            try:
                await asyncio.to_thread(launch_service.validate_launch, session_id, prefs)
            except ProfileError as error:
                way_on = {
                    "provider_unavailable": "Check Settings, then send again.",
                    "workspace_unavailable": "Check the vault in Settings, then send again.",
                    "connection_missing": "Choose an available model connection in Providers.",
                    "connections_unavailable": "Check model connections in Providers.",
                    "connection_invalid": "Choose a valid model connection in Providers.",
                    "connection_bot_only": "Start this profile from its Bot.",
                    "auto_off": "Bots work on their own is off for this card's project or vault, "
                    "so this auto-mode chat can't continue. Turn it back on in the project's "
                    "Settings, or start the card again.",
                }.get(error.code, PROFILE_WAY_ON)
                raise StartError(
                    "bad_request",
                    f"Profile launch refused ({error.code}). {way_on}",
                ) from None
            except ProtectionError:
                raise StartError("internal", "Profile storage is unavailable.") from None

        async def initialized_profile(session_id: str, facts: StartFacts | None = None) -> None:
            try:
                await storage_call(lambda: launch_service.native_initialized(session_id, facts))
            except ProfileError as error:
                if error.code in START_CHECK_CODES:
                    raise StartError(
                        "bad_request",
                        f"Profile launch refused ({error.code}). Claude Code did not confirm "
                        "this profile's settings when it started, so nothing was sent. "
                        f"{PROFILE_WAY_ON}",
                    ) from None
                if error.code == "capability_changed":
                    raise StartError(
                        "bad_request",
                        f"Profile launch refused (capability_changed). {PROFILE_WAY_ON}",
                    ) from None
                raise StartError("internal", "The profile launch could not be recorded.") from None
            except ProtectionError:
                raise StartError("internal", "The profile launch could not be recorded.") from None

        async def observe_profile_catalog(started: SessionStarted) -> None:
            label = evidence_version(readiness.version)
            if evidence_version(started.cli_version) != label:
                # A spawn's version and the readiness check's can fall in different evidence
                # classes: the CLI moves between the two reads. Only the readiness version
                # starts a prepared session, so an observation labelled with the other one
                # would, once the retained catalogs are all bound, take a prepared session's
                # catalog as the only row of another label — and that session would answer
                # `capability_changed`. The next start at an agreed version observes it.
                return
            await asyncio.to_thread(
                provider_catalogs.observe,
                "claude",
                ADAPTER_VERSION,
                label,
                baseline(readiness.version, models_observed=bool(started.models)),
                observed_models(started),
            )

        async def unsent_profile(session_id: str) -> None:
            await storage_call(lambda: launch_service.native_unsent(session_id))

        manager.bind_profiles(
            guard_profile,
            observe_profile_catalog,
            initialized=initialized_profile,
            unsent=unsent_profile,
        )

    def attach_profile(
        session_id: str, exists: bool, provider: events.AgentProvider | None = None
    ) -> SessionActor:
        held = manager.get(session_id)
        if held is not None:
            if (
                not held._profile
                or held.history_source != session_id
                or (provider is not None and provider != held.provider)
            ):
                raise SessionTargetUnavailable
            return held
        # Also cover a concurrent Bot preparation after the socket's initial binding read.
        binding = manager.app_state.store.codex_session(session_id)
        runtime = "codex" if binding is not None else "claude"
        if provider is not None and provider != runtime:
            raise SessionTargetUnavailable
        if binding is not None:
            return _attach_codex(binding)
        return (
            manager.open(session_id, profile=True)
            if exists
            else manager.attach_prepared(session_id, profile=True)
        )

    async def prepare_profile(
        profile_id: str,
        raw: dict[str, Any],
        *,
        admitted: Callable[[], bool] | None = None,
        launch_origin: Literal["interactive", "routine"] = "interactive",
    ) -> dict[str, Any]:
        """`launch_origin` is this server's own fact, never a body field: every chat the user
        prepares (public, Bot or Bot-thread) is `interactive`; only `prepare_routine` passes
        `routine`. A Bot code copy is made only for an interactive one."""
        if profile_launch is None:
            raise ProfileError("provider_unavailable")
        session_id = raw["session_id"]
        if isinstance(session_id, str) and manager.get(session_id) is not None:
            origin = await asyncio.to_thread(manager.app_state.store.session_origin, session_id)
            # Re-check after the await: a close can have dropped the actor in between.
            if manager.get(session_id) is not None and origin != "profile":
                raise ProfileError("session_exists")
        # A body key of the same name is a duplicate keyword here, never an override.
        result = await asyncio.to_thread(
            profile_launch.prepare, profile_id, **raw, launch_origin=launch_origin
        )
        if admitted is not None and not admitted():
            raise BotError("app_closing")
        if "session_id" in result:
            # A result that names the session is its committed profile binding.
            exists = await asyncio.to_thread(catalog.exists, session_id)
            await asyncio.to_thread(profile_launch.reopenable, session_id, exists)

            def attach() -> SessionActor:
                if admitted is not None and not admitted():
                    raise BotError("app_closing")
                return attach_profile(session_id, exists, result["runtime"])

            try:
                actor = await patiently_on_loop(manager.app_state.store, attach)
            except SessionTargetUnavailable:
                raise ProfileError("provider_unavailable") from None
            result["generation"] = actor.generation
        return result

    async def prepare_routine(profile_id: str, raw: dict[str, Any]) -> dict[str, Any]:
        if profile_launch is not None:
            bot_id = await asyncio.to_thread(
                profile_launch.bot_for, profile_id, raw["workspace_id"]
            )
            if bot_id is not None:
                raw = {**raw, "bot_id": bot_id}
        return await prepare_profile(profile_id, raw, launch_origin="routine")

    tasks = TaskRunner(
        TaskStore(manager.app_state.store, scope, ledger_owner),
        routines,
        commands,
        manager,
        DraftService(manager.app_state, vault),
        profiles,
        prepare=prepare_routine if profile_launch is not None else None,
        clock=clock,
        attended=attended,
        admission_lock=admission_lock,
        begin_attempt=begin_attempt if bot_runtime is not None else None,
        observe_attempt=bot_runtime.observe_attempt if bot_runtime is not None else None,
        attempt_finished=bot_runtime.attempt_finished if bot_runtime is not None else None,
        discard_attempt=bot_runtime.discard_attempt if bot_runtime is not None else None,
    )
    scheduler = Scheduler(
        routines,
        tasks,
        clock,
        attended,
        admission_lock=admission_lock,
        waiting_cards=functools.partial(waiting_cards, VaultService(workspaces))
        if workspaces is not None
        else None,
        notes_changed=functools.partial(notes_changed, VaultService(workspaces))
        if workspaces is not None
        else None,
    )
    seat_host = SeatHost(tasks, scheduler, manager)

    def provider_view(provider: str, action: str) -> dict[str, Any]:
        if provider != "claude" or action not in {"models", "capabilities"}:
            raise ProfileError("not_found")
        # The version capabilities() would report, read without its workspace, storage and
        # account checks: every model menu waits on this route.
        assert readiness is not None  # the route is registered only with readiness
        version = readiness.version
        observed = (
            provider_catalogs.latest(provider, ADAPTER_VERSION, evidence_version(version))
            if version
            else None
        )
        common = {
            "provider": provider,
            "adapter_version": ADAPTER_VERSION,
            "native_version": version or None,
            "observed_at": observed["observed_at"] if observed else None,
            "catalog_key": observed["catalog_key"] if observed else None,
        }
        if action == "models":
            models = observed["models"] if observed else []
            return {**common, "status": "supported" if models else "unverified", "models": models}
        return {
            **common,
            "capabilities": observed["capabilities"] if observed else baseline(version),
        }

    def image_input() -> dict[str, str | None]:
        # The baseline's verdict for the CLI version this launch observed. Reads readiness's
        # observed version directly: capabilities() also reads the workspace store, which a
        # committing writer can hold past this route's budget.
        version = readiness.version if readiness is not None else ""
        row = next(row for row in baseline(version) if row["id"] == "image_input")
        return {"status": row["status"], "reason": row["reason"]}

    def inspect_profile_session(session_id: str) -> dict[str, Any]:
        if (
            profile_launch is None
            or manager.app_state.store.session_origin(session_id) != "profile"
        ):
            raise ProfileError("not_found")
        result = profile_launch.inspect_session(session_id)
        actor = manager.get(session_id)
        result["generation"] = actor.generation if actor is not None else None
        return result

    def require_bot_chat(bot: dict[str, Any], *, completion: bool = False) -> None:
        if bot_admission_closed or (not completion and not attended()):
            raise BotError("app_closing")
        if profile_launch is None:
            raise BotError("provider_unavailable")
        if bot["profile"] is None:
            raise BotError("profile_missing")
        if bot["profile"]["archived"]:
            raise BotError("profile_archived")
        if bot["workspace"] is None:
            raise BotError("workspace_missing")
        if bot["chat"]["archived"]:
            raise BotError("profile_blocked")

    async def bot_chat_source(
        bot: dict[str, Any], *, completion: bool = False
    ) -> tuple[dict[str, Any], bool, SessionActor | None]:
        require_bot_chat(bot, completion=completion)
        assert profile_launch is not None
        session_id = bot["chat_session_id"]
        held = manager.get(session_id)
        preview = await asyncio.to_thread(profile_launch.inspect_session, session_id)
        if (
            preview["profile_id"] != bot["profile_id"]
            or preview["workspace_id"] != bot["workspace_id"]
            or preview["profile_revision"] != bot["chat"]["profile_revision"]
        ):
            raise BotError("corrupt")
        try:
            exists, profile = await asyncio.to_thread(
                existing_session_source,
                manager.app_state.store,
                catalog,
                profile_launch,
                session_id,
            )
        except SessionTargetUnavailable:
            # The first native process can initialize before its first transcript write. Only
            # that still-held profile actor is a source; its UUID cannot create a replacement.
            if (
                preview["started"]
                and held is not None
                and manager.get(session_id) is held
                and held._profile
                and held.history_source == session_id
                and held.live
                and not held.transcript_expected
            ):
                return preview, False, held
            raise BotError(
                "transcript_missing" if preview["started"] else "session_exists"
            ) from None
        if not profile:
            raise BotError("corrupt")
        return preview, exists, None

    async def prepare_bot_chat(bot: dict[str, Any], *, completion: bool = False) -> dict[str, Any]:
        require_bot_chat(bot, completion=completion)
        session_id = bot["chat_session_id"]
        if bot["chat"]["profile_revision"] is None:
            result = await prepare_profile(
                bot["profile_id"],
                {
                    "command_id": session_id,
                    "session_id": session_id,
                    "expected_profile_revision": bot["profile"]["revision"],
                    "workspace_id": bot["workspace_id"],
                    "bot_id": bot["bot_id"],
                },
                admitted=lambda: not bot_admission_closed and (completion or attended()),
            )
            return result
        preview, exists, source_actor = await bot_chat_source(bot, completion=completion)

        def attach() -> SessionActor:
            require_bot_chat(bot, completion=completion)
            actor = manager.get(session_id)
            if source_actor is not None and actor is not source_actor:
                raise BotError("transcript_missing")
            if actor is not None and (not actor._profile or actor.history_source != session_id):
                raise BotError("session_exists")
            return attach_profile(session_id, exists, preview["runtime"])

        try:
            actor = await patiently_on_loop(manager.app_state.store, attach)
        except SessionTargetUnavailable:
            raise BotError("provider_unavailable") from None
        preview["generation"] = actor.generation
        return preview

    async def bot_chat_status(bot: dict[str, Any]) -> dict[str, Any]:
        if bot["chat"]["archived"]:
            return {"state": "archived", "blockers": []}
        try:
            require_bot_chat(bot)
            if bot["chat"]["profile_revision"] is None:
                if await asyncio.to_thread(catalog.exists, bot["chat_session_id"]):
                    raise BotError("session_exists")
                if not bot["workspace"]["active"]:
                    raise BotError("workspace_restart_required")
                return {"state": "unprepared", "blockers": []}
            preview, _exists, _held = await bot_chat_source(bot)
            # A model field blocked by its connection sends that reason, which has a sentence,
            # in place of the field name.
            reason = next(
                (
                    field["reason"]
                    for field in preview["fields"]
                    if field["field"] == "runtime.model"
                    and field["reason"]
                    in {"connection_missing", "connections_unavailable", "connection_invalid"}
                ),
                None,
            )
            blockers = list(
                dict.fromkeys(
                    reason if blocker == "runtime.model" and reason else blocker
                    for blocker in preview["blockers"]
                )
            )
            return {
                "state": (
                    "blocked"
                    if not preview["launchable"]
                    else "reopenable"
                    if preview["started"]
                    else "prepared"
                ),
                "blockers": blockers,
            }
        except (BotError, ProfileError) as error:
            if error.code == "transcript_missing":
                state = "transcript_missing"
            elif error.code in {
                "profile_archived",
                "workspace_restart_required",
                "workspace_unavailable",
                "profile_blocked",
                "launch_blocked",
                "launch_changed",
                "capability_changed",
                "auto_off",
            }:
                state = "blocked"
            else:
                state = "unavailable"
            return {"state": state, "blockers": [error.code]}

    def bot_chat_busy(session_id: str) -> bool:
        actor = manager.get(session_id)
        return actor is not None and (actor.busy or actor.waiting or actor.agents > 0)

    # Registers with the profile launch service: a profile session's every spawn writes its
    # pinned app MCP servers' config after the guard; an ordinary chat never calls this.
    if profile_launch is not None:
        mcp_service = profile_launch
        mcp_service.bind_mcp_directory(config.data_dir / "mcp")
        mcp_service.bind_bot_settings_directory(config.data_dir / "bot-memory-settings")

        async def resolve_bot_memory(session_id: str) -> str | None:
            try:
                return await asyncio.to_thread(mcp_service.bot_memory_settings_path, session_id)
            except ProfileError:
                raise StartError(
                    "bad_request",
                    "Bot memory is unavailable. Check the Bot's folder and memory folder.",
                ) from None
            except ProtectionError, OSError:
                raise StartError("internal", "Bot memory settings are unavailable.") from None

        manager.bind_bot_memory(resolve_bot_memory)

        async def resolve_bot_prompt(session_id: str) -> str | None:
            try:
                return await asyncio.to_thread(mcp_service.bot_system_prompt, session_id)
            except ProfileError:
                raise StartError(
                    "bad_request",
                    "This Bot's instructions are unavailable. Open the Bot and start again.",
                ) from None
            except ProtectionError, OSError:
                raise StartError("internal", "Profile storage is unavailable.") from None

        manager.bind_bot_prompt(resolve_bot_prompt)

        async def resolve_profile_mcp(session_id: str) -> str | None:
            try:
                return await asyncio.to_thread(mcp_service.mcp_config_path, session_id)
            except ProfileError as error:
                way_on = {
                    # Sending again clears a failed write, since the writer removes a file it
                    # started and could not finish; a restart's sweep clears a generated name
                    # another writer left; the rest is the folder's own privacy.
                    "mcp_config_unavailable": (
                        "Send again. If it fails again, restart VIKI Agent; if it still fails, "
                        "check that the data folder's mcp folder is private to you."
                    ),
                    # The pinned revision cannot bring back a server the user has since
                    # removed or edited (ProfileLaunchService._require_unrevoked).
                    "mcp_revoked": (
                        "This chat started with an MCP server that was since removed or "
                        "changed. Start a new chat."
                    ),
                }.get(error.code, PROFILE_WAY_ON)
                raise StartError(
                    "bad_request",
                    f"Profile launch refused ({error.code}). {way_on}",
                ) from None
            except ProtectionError, OSError:
                raise StartError("internal", "Profile storage is unavailable.") from None

        manager.bind_mcp(resolve_profile_mcp)

    # Registers with the manager: every spawn asks which Claude account it runs on. A resume or a
    # fork runs on the home holding its (source) transcript; a new chat on its chosen account,
    # its Bot's pick, its folder's pick or the default, refusing an account that is gone.
    if accounts is not None:
        claude_accounts = accounts
        active_workspace_id = (
            None if workspaces is None else workspaces.resolve_active().workspace.workspace_id
        )

        def account_home(session_id: str, launch: Launch, account: str | None) -> Path:
            source = launch.fork_of or (session_id if launch.resume else None)
            if source is not None:
                return catalog.transcript_home(source) or claude_accounts.default_home
            bot_id = None if profile_launch is None else profile_launch.session_bot(session_id)
            if bot_id is None and learning_runner is not None:
                bot_id = learning_runner.session_bot(session_id)
            # A chat that reads a copy has no root: the asking chat's folder has the pick.
            store = manager.app_state.store
            row = worker_row(store, session_id)
            rooted = row.parent_session if row is not None and row.role == "review" else session_id
            root = store.get_session_root(rooted)
            workspace_id = active_workspace_id if root is None else root["workspace_id"]
            return claude_accounts.for_new(account, bot_id, workspace_id)

        async def resolve_account(
            session_id: str, launch: Launch, account: str | None
        ) -> str | None:
            try:
                home = await asyncio.to_thread(account_home, session_id, launch, account)
            except ProfileError, ProtectionError, OSError:
                raise StartError("internal", "Profile storage is unavailable.") from None
            # The default home leaves the spawn's environment as it is.
            return None if home == claude_accounts.default_home else str(home)

        manager.bind_accounts(claude_accounts.extra, resolve_account)

    # Registers with `workspaces`: the read-only native inspector. Its `claude:user` root is
    # resolved once, before serving, from the Claude home the CLI reads (CLAUDE_CONFIG_DIR when
    # set), and is None while that variable is unusable.
    native_inspector: NativeAssetInspector | None = None
    native_home = None
    if workspaces is not None:
        native_home = claude_user_root(
            config.claude_home, config_dir_invalid=config.claude_config_dir_invalid
        )
        native_inspector = NativeAssetInspector(workspaces, claude_home=native_home)

    def native_sources() -> list[dict[str, str]]:
        sources = []
        if native_home is not None:
            sources.append({"source_id": "claude:user", "provider": "claude", "scope": "user"})
        if workspaces is not None:
            active = workspaces.resolve_active()
            if (
                not active.chat_only
                and active.workspace.kind == "vault"
                and active.workspace.persistent
            ):
                source_id = f"claude:workspace:{active.workspace.workspace_id}"
                sources.append({"source_id": source_id, "provider": "claude", "scope": "workspace"})
        return sources

    if workspaces is not None:
        # One coordinator and one resolver for every vault writer: with two coordinators a save
        # and an operation could hold the same note at once.
        coordinator = MutationCoordinator()
        resolve_root = WorkspaceMutationResolver(
            workspaces,
            git_available=lambda: readiness is not None and readiness.git_state == "ready",
        )
        publication_journal = PublicationJournal(manager.app_state.store)
        operations_journal = OperationJournal(manager.app_state.store)
        recovery = RecoveryStore(config.data_dir / "vault-recovery", operations_journal)
        lifecycle = VaultLifecycleService(
            operations_journal,
            recovery,
            resolve_root,
            coordinator,
            lease_wait_s=VAULT_LEASE_WAIT_S,
            publications=publication_journal,
        )
        # A `recovery_required` operation refuses every save to its workspace.
        # A journal row does not record its root's kind, so startup recovery must resolve a vault
        # or a code folder; `save` and `save_code` each refuse the other kind's root before any
        # reservation. Every other writer keeps the vault-only `resolve_root`.
        publications = VaultPublicationService(
            publication_journal,
            functools.partial(resolve_root, kind=None),
            coordinator,
            workspace_gate=lifecycle.require_writable,
        )

    async def listed_sessions() -> tuple[events.SessionsResult, bool]:
        """The window's list: the rows in the catalog's order, one for a chat whose agent changed
        (`chat_parts`), with the listing's own observation. The second value is False when a
        store read failed, so that the rows may not say what they are."""
        whole = True
        listing = await asyncio.to_thread(catalog.list_sessions)
        if codex_enabled:
            try:
                bindings = await run_sync(
                    manager.app_state.store.codex_sessions, scope, MAX_CODEX_BINDINGS + 1
                )
            except StateError:
                whole = False
                if listing.state == "ready":
                    listing = dataclasses.replace(listing, state="error", reason="read_failed")
            else:
                codex_rows = await codex_history.listing(bindings[:MAX_CODEX_BINDINGS])
                if codex_rows:
                    ids = {row.session_id for row in codex_rows}
                    listing = dataclasses.replace(
                        listing,
                        sessions=sorted(
                            [row for row in listing.sessions if row.session_id not in ids]
                            + codex_rows,
                            key=lambda row: row.modified,
                            reverse=True,
                        ),
                    )
                if len(bindings) > MAX_CODEX_BINDINGS and listing.state == "ready":
                    listing = dataclasses.replace(
                        listing, state="partial", reason="scan_budget", omitted=1
                    )
        try:
            automatic = await run_sync(manager.app_state.store.automatic_sessions)
        except StateError:
            whole = False
            if listing.state == "ready":
                listing = dataclasses.replace(listing, state="error", reason="read_failed")
        else:
            listing = dataclasses.replace(
                listing,
                sessions=[
                    dataclasses.replace(row, automatic=row.automatic or row.session_id in automatic)
                    for row in listing.sessions
                ],
            )
        try:
            chats = await run_sync(chat_parts.rows, listing.sessions)
        except StateError:
            whole = False
            if listing.state == "ready":
                listing = dataclasses.replace(listing, state="error", reason="read_failed")
        else:
            listing = dataclasses.replace(listing, sessions=chats)
        if bots is not None:
            try:
                owners = await storage_call(bots.session_owners)
            except StateError:
                whole = False
                if listing.state == "ready":
                    listing = dataclasses.replace(listing, state="error", reason="read_failed")
            else:
                listing = dataclasses.replace(
                    listing,
                    sessions=[
                        dataclasses.replace(
                            row,
                            bot=owner is not None,
                            bot_id=owner[0] if owner else None,
                            bot_role=owner[1] if owner else None,
                        )
                        for row in listing.sessions
                        for owner in [owners.get(row.session_id)]
                    ],
                )
        try:
            askers = await storage_call(functools.partial(asking_chats, manager.app_state.store))
        except StateError:
            whole = False
            if listing.state == "ready":
                listing = dataclasses.replace(listing, state="error", reason="read_failed")
        else:
            listing = dataclasses.replace(
                listing,
                sessions=[
                    dataclasses.replace(row, asked_by=askers.get(row.session_id))
                    for row in listing.sessions
                ],
            )
        return listing, whole

    async def sessions(request: Request) -> Response:
        """GET /api/sessions → the SessionsResult as JSON: the rows of `listed_sessions`, plus the
        listing's own observation: `state`, the `reason` that stopped it and the number of
        transcripts it could not read; 401 {"error": "unauthorized"} without the Bearer token. The
        observation travels with the rows so the browser can say "incomplete" instead of painting
        an unknown count as zero.
        Every JSON body goes through _dumps."""
        if not _bearer_ok(request, token):
            return _unauthorized()
        listing, _whole = await listed_sessions()
        return Response(
            _dumps(dataclasses.asdict(listing)), status_code=200, media_type="application/json"
        )

    # Search re-reads transcripts for each query. Serialize scans to bound memory and avoid
    # concurrent disk and CPU work stalling the event loop; a frontend gate would not cover
    # requests from another window.
    search_gate = asyncio.Lock()
    search_labels = SessionMetadataService(manager.app_state.store, scope)

    def scan(q: str) -> SearchResult:
        try:
            names = {row["session_id"]: row["title"] for row in search_labels.list()}
        except StateError, ProtectionError:
            names = {}  # search goes on with the chats' own titles
        return catalog.run_search(q, titles=names, chats=chat_names)

    def chat_names(rows: list[events.SessionRow]) -> dict[str, tuple[str, str]]:
        try:
            return chat_parts.names(rows)
        except StateError:
            return {}  # each session then stands for itself

    def newest_parts() -> dict[str, str]:
        try:
            return chat_parts.newest()
        except StateError:
            return {}

    async def search(request: Request) -> Response:
        """GET /api/search?q=<text>[&request_id=<canonical uuid>] → the SearchResult as JSON
        from catalog.run_search(q) and the saved chat names, run in a thread, q untouched, with
        `request_id` echoed back so a late answer can be told from the current one ("" when the
        client sent none). 400 {"error": "q is required"} when q is missing or blank,
        {"error": "q is too long"} above QUERY_MAX_CHARS, {"error": "request_id is invalid"}
        for a non-canonical id — all after the 401 and before any read. One scan at a time,
        with each admitted query receiving its own result. The query text never enters a log
        line or an error body."""
        if not _bearer_ok(request, token):
            return _unauthorized()
        q = request.query_params.get("q", "")
        if not q.strip():
            return _bad_request("q is required")
        if len(q) > QUERY_MAX_CHARS:
            # Code points of the raw q, refused before the catalog opens a single file: the
            # palette's own maxLength is a courtesy, and a pasted page would otherwise be
            # carried through every transcript in the vault as a byte pattern that cannot match.
            return _bad_request("q is too long")
        request_id = request.query_params.get("request_id", "")
        if request_id and not _is_canonical_uuid(request_id):
            # Echoed into the response, so it is admitted on the same terms as every other
            # identifier the client sends over the socket.
            return _bad_request("request_id is invalid")
        async with search_gate:
            result = await asyncio.to_thread(scan, q)
        body = dataclasses.asdict(dataclasses.replace(result, request_id=request_id))
        return Response(_dumps(body), status_code=200, media_type="application/json")

    rails_inflight: asyncio.Task[bytes] | None = None
    rails_last: bytes | None = None

    def read_rails() -> bytes:
        # project_dir resolves symlinks on macOS and Linux, so it runs in the thread too.
        homes = (config.claude_home, *(accounts.extra_homes if accounts else ()))
        data = rails.rails_read(vault, *(project_dir(home, vault) for home in homes))
        payload = dataclasses.asdict(data)
        if data.counts_state == "unknown":
            payload.pop("counts_state")
        if data.changes is None:
            payload.pop("changes")  # absent, not null: the frozen wire shape has no such key
        return _dumps(payload).encode()

    def rails_finished(task: asyncio.Task[bytes]) -> None:
        # Keep a late answer and observe any exception even if every poll has timed out.
        nonlocal rails_inflight, rails_last
        rails_inflight = None
        if not task.cancelled() and task.exception() is None:
            rails_last = task.result()

    async def rails_route(request: Request) -> Response:
        """GET /api/rails shares one vault walk across windows."""
        nonlocal rails_inflight
        if not _bearer_ok(request, token):
            return _unauthorized()
        if rails_inflight is None:
            rails_inflight = asyncio.create_task(asyncio.to_thread(read_rails))
            rails_inflight.add_done_callback(rails_finished)
        task = rails_inflight
        # wait leaves the shared read running on timeout or disconnect. A TimeoutError
        # from the read itself still belongs to the caller, like any other read failure.
        done, _ = await asyncio.wait((task,), timeout=RAILS_WAIT_S)
        body = task.result() if done else rails_last
        if body is None:
            return Response(
                _dumps({"error": "unavailable"}), status_code=503, media_type="application/json"
            )
        return Response(body, status_code=200, media_type="application/json")

    def launch_root(workspace_service: WorkspaceService) -> Path:
        active = workspace_service.resolve_active()
        workspace = active.workspace
        if active.cwd != vault:
            raise StartError("bad_request", "This Codex chat's folder has changed.")
        try:
            if active.chat_only:
                protection.require_private_directory(active.cwd)
                info = active.cwd.stat()
                if f"{info.st_dev}:{info.st_ino}" == workspace.root.physical_id:
                    return active.cwd
            else:
                current = (
                    workspace_service.get(workspace.workspace_id)
                    if workspace.persistent
                    else workspace
                )
                if workspace_service.current_root(current) == workspace.root:
                    return active.cwd
        except OSError, ProtectionError, WorkspaceError:
            pass
        raise StartError("bad_request", "This Codex chat's folder is unavailable.")

    def _attach_codex(binding: CodexSessionRow) -> SessionActor:
        if not codex_enabled or workspaces is None or binding["scope"] != scope:
            raise SessionTargetUnavailable
        workspace_service = workspaces
        active_workspace = workspace_service.resolve_active()
        registered = active_workspace.workspace
        prefs = manager.app_state.store.get(binding["session_id"])
        if prefs is None:
            raise SessionTargetUnavailable
        # Old Claude-style modes and grants don't imply consent to unrestricted execution.
        mode = prefs["mode"] if prefs["mode"] in CODEX_MODES else "ask"

        profile = manager.app_state.store.session_origin(binding["session_id"]) == "profile"
        worker = worker_row(manager.app_state.store, binding["session_id"])
        if worker is not None and (
            worker_chats is None
            or profile
            or (not binding["rooted"] and worker.worktree_id is not None)
            or prefs["mode"] not in ("ask", "auto_review")
        ):
            raise SessionTargetUnavailable
        reader = worker is not None and worker.role == "review"
        own_tree = None if worker is None else worker.worktree_id
        if profile and (
            profile_launch is None or binding["rooted"] or prefs["mode"] not in CODEX_MODES
        ):
            raise SessionTargetUnavailable

        async def folders(session_id: str) -> tuple[Path, ...]:
            if profile or reader or own_tree is not None or session_roots is None:
                return ()
            return await session_roots.codex_folders(session_id)

        async def resolve(session_id: str) -> Path:
            if reader:
                if worker_chats is None:
                    raise StartError("bad_request", MSG_WORKERS_UNAVAILABLE)
                return await worker_chats.reading(session_id)
            if not binding["rooted"]:
                return await asyncio.to_thread(launch_root, workspace_service)
            if session_roots is not None:
                row = await run_sync(manager.app_state.store.get_session_root, session_id)
                if row is not None:
                    root = await session_roots.resolve(session_id)
                    if root is not None:
                        return root
            raise StartError("bad_request", "Codex needs this chat's trusted project or worktree.")

        def fingerprint(session_id: str, cwd: Path, extra: tuple[Path, ...]) -> CodexScope:
            # Resolve registrations independently of the launch paths. A path list alone misses
            # a replaced checkout, an in-place policy change, or a changed share at the same path.
            store = manager.app_state.store
            record = store.codex_session(session_id)
            row = store.get_session_root(session_id)
            if (
                record is None
                or record["scope"] != scope
                or record["rooted"] != binding["rooted"]
                or binding["rooted"] != (row is not None)
            ):
                raise StartError("bad_request", "This Codex chat's roots have changed.")
            if worker is not None:
                # One handed work gets the folders of the chat that asked, or the one that chat
                # named for it. One in a worktree of its own gets that alone.
                if worker_chats is None or (
                    own_tree is not None
                    and (row is None or row.get("worktree_id") != own_tree or extra)
                ):
                    raise StartError("bad_request", MSG_WORKERS_UNAVAILABLE)
                worker_chats.check_codex(worker, mode)
            places = workspace_service.protected_places()
            pins: list[tuple[object, ...]] = []
            inside: list[tuple[object, ...]] = []  # the worktrees within a shared folder
            admitted: list[Path] = []
            worktree_ids: list[str] = []
            excluded: list[Path] = []

            def pin(
                workspace: Workspace,
                path: Path,
                tree_id: str | None = None,
                *,
                work_home: bool = False,
                nested: bool = False,
            ) -> None:
                folder = workspace_service.canonicalise(str(path))
                if (
                    workspace.policy != "ordinary"
                    or not workspace.persistent
                    or workspace.bootstrap == "pending"
                    or workspace_service.current_root(workspace) != workspace.root
                    or folder.aliased
                    or Path(folder.display) != path
                    or (tree_id is None and not work_home and folder != workspace.root)
                ):
                    raise StartError(
                        "bad_request", "This Codex chat's folder is no longer trusted."
                    )
                try:
                    workspace_service.refuse_protected_overlap(
                        folder.key, physical_id=folder.physical_id, search=path, places=places
                    )
                except WorkspaceError as exc:
                    raise StartError(
                        "bad_request",
                        exc.message
                        if exc.code == "protected_unresolved"
                        else "The folder overlaps a protected vault.",
                    ) from None
                created = None
                if tree_id is not None:
                    tree = store.get_worktree(tree_id)
                    if (
                        tree is None
                        or tree["state"] != "ready"
                        or tree["workspace_id"] != workspace.workspace_id
                        or Path(tree["path"]) != path
                    ):
                        raise StartError(
                            "bad_request", "This Codex chat's worktree is unavailable."
                        )
                    created = tree["created_at"]
                    worktree_ids.append(tree_id)
                if not nested:
                    admitted.append(path)
                (inside if nested else pins).append(
                    (
                        workspace.workspace_id,
                        workspace.root.key,
                        workspace.root.physical_id,
                        workspace.created_at,
                        workspace.policy_revision,
                        folder.key,
                        folder.physical_id,
                        tree_id,
                        created,
                    )
                )

            if reader:
                # Its own copy and nothing else: no workspace, no share, no protected place. A
                # root only names the folder that is copied.
                info = cwd.stat()
                admitted.append(cwd)
                pins.append((str(cwd), info.st_dev, info.st_ino))
            elif row is not None:
                # SessionRoots checks the recorded identities and removal holds for the
                # whole selection. Check each worktree against the actual launch as well.
                entries = (row, *row.get("additional_roots", []))
                if len(entries) != 1 + len(extra) or Path(row["display_root"]) != cwd:
                    raise StartError("bad_request", "This Codex chat's roots have changed.")
                for entry, path in zip(entries, (cwd, *extra), strict=True):
                    project = workspace_service.get(entry["workspace_id"], kind="code")
                    pin(project, path, entry.get("worktree_id"))
            else:
                # launch_root already verified the active vault or private chat-only folder.
                current = (
                    workspace_service.get(registered.workspace_id, kind="vault")
                    if registered.persistent
                    else registered
                )
                if current.root != registered.root or current.bootstrap == "pending":
                    raise StartError("bad_request", "This Codex chat's folder has changed.")
                admitted.append(cwd)
                pins.append(
                    (current.workspace_id, current.root.physical_id, current.policy_revision)
                )
                # A project shares its registered root and, when admitted by ProjectService,
                # its work-home folder. Pin ready checkouts inside it without adding any
                # folder to the launch. A replacement invalidates a pending review.
                shared = settings is not None and not profile and own_tree is None
                selected = settings.workspace_ids() if shared and settings is not None else ()
                # The launch leaves out a share that is gone or no longer trusted (`folders`).
                shares = map(session_roots.share, selected) if session_roots is not None else ()
                homes: list[tuple[Workspace, Path]] = []
                for project in shares:
                    if project is None:
                        continue
                    pin(project, Path(project.root.display))
                    home = (
                        project_service.shared_folder(project.workspace_id)
                        if project_service
                        else None
                    )
                    if home is not None:
                        pin(project, home, work_home=True)
                        homes.append((project, home))
                if homes:
                    for tree in store.worktrees_in_states(
                        ("creating", "ready", "removing", "kept")
                    ):
                        path = Path(tree["path"])
                        for project, home in homes:
                            if not path.is_relative_to(home):
                                continue
                            # An unrelated, unavailable or kept checkout must neither
                            # inherit this share nor prevent review in its ready siblings.
                            tree_id = tree["worktree_id"]
                            if (
                                tree["workspace_id"] == project.workspace_id
                                and tree["state"] == "ready"
                            ):
                                try:
                                    pin(project, path, tree_id, nested=True)
                                    continue
                                except WorkspaceError, StartError:
                                    pass
                            excluded.append(path)
                            inside.append((tree_id, tree["workspace_id"], tree["state"], str(path)))
            if admitted != [cwd, *extra]:
                raise StartError("bad_request", "This Codex chat's trusted folders have changed.")
            if profile:
                assert profile_launch is not None
                try:
                    owner = profile_launch.codex_bot_owner(session_id, registered.workspace_id)
                except ProfileError, ProtectionError:
                    raise StartError("bad_request", "This Codex Bot is unavailable.") from None
                pins.append((owner,))
            return CodexScope(
                cwd,
                extra,
                hashlib.sha256(_dumps([pins, inside]).encode()).hexdigest(),
                hashlib.sha256(_dumps(pins).encode()).hexdigest(),
                tuple(worktree_ids),
                tuple(excluded),
            )

        async def resolve_scope(session_id: str) -> CodexScope:
            try:
                cwd = await resolve(session_id)
                extra = await folders(session_id)
                candidate = await asyncio.to_thread(fingerprint, session_id, cwd, extra)
                # A removal takes this hold on the event loop before changing the row.
                if session_roots is not None and any(
                    session_roots.blocked(tree_id) for tree_id in candidate.worktree_ids
                ):
                    raise StartError("bad_request", "This Codex chat's worktree is unavailable.")
                return candidate
            except StateError, WorkspaceError, WorkerError, OSError:
                raise StartError(
                    "bad_request", "This Codex chat's folder is unavailable."
                ) from None

        return manager.open_codex(
            binding,
            root=resolve,
            home=config.data_dir / "codex",
            folders=folders,
            mode=mode,
            resolve_scope=resolve_scope,
            profile=profile,
            worker=worker is not None,
            reader=reader,
        )

    async def _actor_for(
        session_id: str,
        *,
        start_if_new: bool,
        existing_only: bool = False,
        expected_model: object = MODEL_UNSPECIFIED,
        provider: events.AgentProvider | None = None,
        expected_effort: str | None = None,
    ) -> SessionActor:
        def check_provider(actor: SessionActor) -> SessionActor:
            if provider is not None and provider != actor.provider:
                raise SessionTargetUnavailable
            return actor

        # Each attachment looks for a held actor itself, so it may be made again after a wait.
        attach = functools.partial(patiently_on_loop, manager.app_state.store)
        actor = manager.get(session_id)
        if actor is not None:
            return check_provider(actor)
        if workspaces is not None:
            binding = await run_sync(manager.app_state.store.codex_session, session_id)
            if binding is not None:
                if provider not in (None, "codex"):
                    raise SessionTargetUnavailable
                return await attach(functools.partial(_attach_codex, binding))
        if provider == "codex" and not codex_enabled:
            raise SessionTargetUnavailable
        # Only Claude Code keeps a chat this app holds no binding for.
        if existing_only and provider not in (None, "claude"):
            raise SessionTargetUnavailable
        if existing_only:
            try:
                exists, profile = await asyncio.to_thread(
                    existing_session_source,
                    manager.app_state.store,
                    catalog,
                    profile_launch,
                    session_id,
                )
            except Exception:
                # An ordinary open may have admitted a held actor during the source read.
                actor = manager.get(session_id)
                if actor is not None:
                    return check_provider(actor)
                raise
            # The worker made the complete source proof; no await separates this held-actor
            # recheck from allocation, and neither attachment starts a provider.
            if profile:
                return await attach(functools.partial(attach_profile, session_id, exists, provider))
            actor = manager.get(session_id)
            if actor is not None:
                return check_provider(actor)
            return manager.open(session_id, profile=False, agent_cli=True)
        exists = await asyncio.to_thread(catalog.exists, session_id)
        # An id with any label row (pinned, titled, archived, or an all-default row left by an
        # unpin) whose transcript is gone is a missing source, not a new chat: starting a fresh
        # process under it would fabricate a conversation the label never described. Read before
        # the re-check below, so no await separates that re-check from the new actor.
        labelled = (
            not exists
            and await asyncio.to_thread(
                manager.app_state.store.get_session_metadata, scope, session_id
            )
            is not None
        )
        # Preparation commits a profile and its label together. Read the origin last so a
        # newly committed Bot label cannot be mistaken for a missing Claude transcript.
        origin = await asyncio.to_thread(manager.app_state.store.session_origin, session_id)
        # A resume has no registration write to catch an id reserved by an unprepared Bot.
        if (
            origin is None
            and (exists or labelled)
            and await asyncio.to_thread(manager.app_state.store.reserved_session, session_id)
        ):
            raise SessionTargetUnavailable
        # Re-check: another command for the same new session id can have run manager.create()
        # while this one was awaiting catalog.exists() (dispatch runs each message as its own
        # task). manager.create() is not idempotent, so without this check two commands for one
        # unknown id would each make their own actor, and the second silently orphans the first.
        actor = manager.get(session_id)
        if actor is not None:
            return check_provider(actor)
        if origin == "profile":
            if profile_launch is None:
                raise StateError("corrupt")
            try:
                await asyncio.to_thread(profile_launch.reopenable, session_id, exists)
            except ProfileError:
                raise StateError("corrupt") from None
            return await attach(functools.partial(attach_profile, session_id, exists, provider))
        if provider == "codex":
            if exists or origin is not None or labelled:
                raise SessionTargetUnavailable
            model = expected_model if isinstance(expected_model, str) else None
            if model and model.startswith(PREFIX):
                raise SessionTargetUnavailable
            mode = DEFAULT_CODEX_MODE
            if settings is not None:
                # In a thread, since it answers "ask" for a store that is busy too.
                mode = await run_sync(settings.codex_mode)
            store = manager.app_state.store
            try:
                binding = await patiently(
                    store.create_codex_session,
                    session_id,
                    scope,
                    model,
                    now_iso(),
                    effort=expected_effort,
                    mode=mode,
                )
            except StateError as exc:
                # Another window can have made this chat while this one waited.
                binding = (
                    await run_sync(store.codex_session, session_id)
                    if exc.code == "conflict"
                    else None
                )
                if binding is None:
                    raise
            return await attach(functools.partial(_attach_codex, binding))
        if provider not in (None, "claude"):
            _refuse_unbranched(provider)
        if exists:
            return manager.open(session_id, profile=False, agent_cli=True)
        if labelled:
            # A resume actor that never starts here: its history answers transcript_missing,
            # and a send reaches the CLI's own "no conversation found".
            return manager.open(session_id, profile=False, agent_cli=True)
        actor = await manager.create_patiently(
            session_id, expected_model=expected_model, agent_cli=True
        )
        if start_if_new:
            await actor.start()
        return actor

    async def window_target_available(session_id: str) -> bool:
        def read() -> None:
            require_private_store(manager.app_state.store)
            manager.app_state.store.get_settings()  # prove the admitted store still answers
            if workspaces is not None:
                row = manager.app_state.store.codex_session(session_id)
                if row is not None:
                    if row["scope"] != scope:
                        raise SessionTargetUnavailable
                    return
            existing_session_source(manager.app_state.store, catalog, profile_launch, session_id)

        try:
            await run_sync(read)
        except SessionTargetUnavailable:
            # A held actor is a target even before its first transcript appears. Recheck after
            # the source read so closing that actor cannot admit an invented replacement.
            return manager.get(session_id) is not None
        return True

    async def ws_endpoint(websocket: WebSocket) -> None:
        await websocket.accept()
        if not await _authenticate(websocket):
            return
        try:
            socket_slots.acquire_nowait()
        except anyio.WouldBlock:
            await websocket.close(code=1013)
            return
        try:
            await connected_socket(websocket)
        finally:
            socket_slots.release()

    async def connected_socket(websocket: WebSocket) -> None:
        queue: asyncio.Queue[tuple[str, int] | None] = asyncio.Queue()
        space_available = asyncio.Event()
        queued_bytes = 0
        closed = False
        overflow = False
        subs: dict[str, Callable[[], None]] = {}
        subscriptions: dict[str, str] = {}
        local_tasks: set[asyncio.Task[None]] = set()
        open_tasks: set[asyncio.Task[None]] = set()
        receipts: OrderedDict[str, tuple[str, Envelope | None]] = OrderedDict()

        def require_resync() -> None:
            nonlocal queued_bytes, overflow
            if overflow:
                return
            overflow = True
            space_available.set()
            while not queue.empty():
                item = queue.get_nowait()
                if item is not None:
                    queued_bytes -= item[1]
            queue.put_nowait(None)

        def enqueue_encoded(encoded: str, size: int) -> None:
            nonlocal queued_bytes
            if queued_bytes + size > MAX_OUTBOUND_BYTES:
                require_resync()
                return
            queued_bytes += size
            queue.put_nowait((encoded, size))

        def enqueue(envelope: Envelope) -> None:
            if closed or overflow:
                return
            try:
                encoded = _dumps(envelope)
            except TypeError, ValueError, RecursionError:
                # Subscriber callbacks must not unwind the provider's emitter. A broken
                # frame closes this view; another view and the actor retain their ownership.
                require_resync()
                return
            enqueue_encoded(encoded, len(encoded))  # _dumps emits ASCII only

        enqueue(hub.snapshot())
        unsub_vault = hub.subscribe(enqueue)
        terminal_socket = TerminalSocket(terminals, enqueue) if terminals is not None else None

        def receipt(
            msg: dict[str, Any], status: str, reason: str = "", target: SessionActor | None = None
        ) -> Envelope:
            result: Envelope = {
                "v": 2,
                "type": "control.receipt",
                "session_id": msg["session_id"],
                "generation": msg["generation"],
                "command_id": msg["command_id"],
                "data": {"status": status, "reason": reason},
            }
            if target is not None:
                result["data"]["target"] = {
                    "session_id": target.session_id,
                    "generation": target.generation,
                }
            return result

        async def session_open(msg: dict[str, Any]) -> None:
            sid, request_id = msg["session_id"], msg["request_id"]
            existing_only = msg.get("existing_only", False)
            expected_model = msg.get("expected_model", MODEL_UNSPECIFIED)
            subscriptions[sid] = request_id
            old = subs.pop(sid, None)
            if old:
                old()

            def refuse(
                reason: Literal["unavailable", "storage_unavailable", "model_review_required"],
            ) -> None:
                if not closed and not overflow and subscriptions.get(sid) == request_id:
                    enqueue(
                        {
                            **events.SessionOpenRefused(reason=reason).envelope(sid, 0),
                            "request_id": request_id,
                        }
                    )

            try:
                actor = await _actor_for(
                    sid,
                    start_if_new=not bool(msg.get("generation")),
                    existing_only=existing_only,
                    expected_model=expected_model,
                    provider=msg.get("provider"),
                    expected_effort=msg.get("expected_effort"),
                )
                if expected_model is not MODEL_UNSPECIFIED:
                    await actor.register_preview(expected_model)
            except SessionTargetUnavailable:
                refuse("unavailable")
                return
            except ProtectionError:
                if expected_model is not MODEL_UNSPECIFIED:
                    refuse("model_review_required")
                    return
                if existing_only:
                    refuse("storage_unavailable")
                    return
                raise
            except StateError as exc:
                if exc.code == "conflict":
                    refuse("unavailable")
                    return
                if msg.get("provider") == "codex":
                    refuse("storage_unavailable")
                    return
                if expected_model is not MODEL_UNSPECIFIED:
                    refuse("model_review_required")
                    return
                if existing_only:
                    refuse("storage_unavailable")
                    return
                actor = manager.get(sid)
                if actor is None:
                    refuse("storage_unavailable")
                    return
                if msg.get("provider") not in (None, actor.provider):
                    refuse("unavailable")
                    return
                actor.report_state_error(exc)
            except Exception:
                if existing_only:
                    refuse("storage_unavailable")
                    return
                raise
            # Several recovered sessions share one writer. Wait before the final capture,
            # rather than overflowing a healthy connection with simultaneous snapshots.
            # Re-capture after every wait: live events may have changed the actor meanwhile.
            try:
                with anyio.fail_after(SOCKET_WRITE_TIMEOUT_S):
                    while True:
                        if closed or overflow or subscriptions.get(sid) != request_id:
                            return
                        if manager.get(sid) is not actor:
                            # This current request never subscribed, so it could not observe
                            # the old actor's close. Refuse explicitly instead of leaving the
                            # browser waiting forever for a barrier that cannot arrive.
                            if existing_only:
                                refuse("unavailable")
                            else:
                                require_resync()
                            return
                        synced: Envelope = {
                            "v": 2,
                            "type": "session.synced",
                            "session_id": sid,
                            "generation": actor.generation,
                            "request_id": request_id,
                            "seq": actor.seq,
                            "data": {},
                        }
                        if actor.provider == "codex":
                            store = manager.app_state.store
                            try:
                                model, effort = store.codex_preferences(sid)
                            except StateError as exc:
                                if exc.code != "busy":
                                    raise
                                await asyncio.to_thread(store.wait_until_free)
                                continue
                            synced["data"] = {
                                "provider": "codex",
                                "model": model,
                            }
                            if actor.codex_worker:
                                synced["data"]["worker"] = True
                            if effort is not None:
                                synced["data"]["effort"] = effort
                        if (saved_mode := actor.mode_for_sync()) is not None:
                            synced["data"]["mode"] = saved_mode
                        recovery = actor.recovery(msg.get("generation"), msg.get("after_seq", 0))
                        frames = [{**env, "request_id": request_id} for env in recovery] + [synced]
                        size = sum(len(_dumps(frame)) for frame in frames)
                        if size > MAX_OUTBOUND_BYTES:
                            # Replay retention exceeds a connection's output budget. Sending
                            # that same suffix on every reconnect would never advance its cursor.
                            recovery = actor.recovery(None, 0)
                            frames = [{**env, "request_id": request_id} for env in recovery] + [
                                synced
                            ]
                            size = sum(len(_dumps(frame)) for frame in frames)
                        if size > MAX_OUTBOUND_BYTES:
                            require_resync()
                            return
                        if queued_bytes + size <= MAX_OUTBOUND_BYTES:
                            break
                        space_available.clear()
                        await space_available.wait()
            except StateError:
                refuse("storage_unavailable")
                return
            except TimeoutError, TypeError, ValueError, RecursionError:
                require_resync()
                return

            # No await from the successful capture through subscription and its barrier.
            def forward(envelope: Envelope) -> None:
                if subscriptions.get(sid) == request_id:
                    enqueue({**envelope, "request_id": request_id})

            for frame in frames:
                enqueue(frame)
            subs[sid] = actor.subscribe(forward)

        async def history_more(msg: dict[str, Any]) -> None:
            actor = manager.get(msg["session_id"])
            if actor is None or actor.generation != msg["generation"]:
                return
            subscription = subscriptions.get(actor.session_id)
            if subscription is None:
                return
            data: dict[str, Any]
            try:
                if actor.provider == "codex":
                    page = await codex_history.page(
                        actor.codex_history_thread,
                        actor.generation,
                        before_uuid=msg.get("before_uuid"),
                        until=actor.since or now_iso(),
                    )
                else:
                    page = await asyncio.to_thread(
                        catalog.history,
                        actor.history_source,
                        before_uuid=msg.get("before_uuid"),
                        until=actor.since,
                    )
                data = _history_data(page, expects_transcript=actor.transcript_expected)
                error = data.get("error")
                # `busy` is a wait, not a failure; a reader that names its failure logged it.
                if error and error != "busy" and not page.failure:
                    _log_history_error(error)
                del page
            except Exception as exc:
                _log_history_error(type(exc).__name__)
                data = {"events": [], "next_before_uuid": None, "error": "unavailable"}
            try:
                encoded = _dumps(
                    {
                        "v": 2,
                        "type": "history.page",
                        "session_id": actor.session_id,
                        "generation": actor.generation,
                        "request_id": msg["request_id"],
                        "data": data,
                    }
                )
                del data  # keep only the encoded page while waiting for the writer
                size = len(encoded)
                with anyio.fail_after(SOCKET_WRITE_TIMEOUT_S):
                    while True:
                        if (
                            closed
                            or overflow
                            or manager.get(actor.session_id) is not actor
                            or subscriptions.get(actor.session_id) != subscription
                        ):
                            return
                        if size > MAX_OUTBOUND_BYTES:
                            require_resync()
                            return
                        if queued_bytes + size <= MAX_OUTBOUND_BYTES:
                            enqueue_encoded(encoded, size)
                            return
                        space_available.clear()
                        await space_available.wait()
            except TimeoutError, TypeError, ValueError, RecursionError:
                require_resync()

        async def answer_card(msg: dict[str, Any], kind: str, generation: str) -> Envelope:
            """Record the user's choice, deliver it once, and report what the ledger holds.

            Every refusal is converted here. The generic dispatch fallback turns an unrecognised
            exception into `unknown`, which means "possibly delivered" — and an answer that was
            refused before anything was written was certainly not.
            """
            value = ChoiceInput(
                choice_id=msg["command_id"],
                session_id=msg["session_id"],
                generation=generation,
                tool_use_id=msg["tool_use_id"],
                native=NativeRequest(**msg["native_request"]),
                choice=(
                    QuestionChoice(answers=msg["answers"], response=msg.get("response", ""))
                    if kind == "question.answer"
                    else PermissionChoice(allow=msg["allow"])
                ),
            )
            try:
                summary, _created = await approvals.decide(value)
            except ApprovalDispatchRejected as exc:
                return receipt(msg, "rejected", exc.code)
            except ApprovalError as exc:
                return receipt(
                    msg,
                    "rejected",
                    "storage_unavailable" if exc.code in STORAGE_REFUSALS else exc.code,
                )
            except Exception:
                # decide() raises only when nothing was recorded, so an exception it does not
                # type itself is still a definite refusal here, never the generic dispatch
                # fallback's `unknown/internal`, which would claim "possibly delivered".
                return receipt(msg, "rejected", "storage_unavailable")
            if summary.state == "delivered_locally":
                return receipt(msg, "applied")
            if summary.state == "unknown":
                return receipt(msg, "unknown", summary.reason)
            return receipt(msg, "rejected", summary.reason)

        async def mutate(msg: dict[str, Any]) -> Envelope:
            sid, kind = msg["session_id"], msg["type"]
            actor = manager.get(sid)
            if actor is None:
                return receipt(msg, "rejected", "no_target")
            generation = msg["generation"]
            if actor.generation != generation:
                return receipt(msg, "rejected", "stale_generation")

            def current() -> bool:
                return manager.get(sid) is actor

            if kind in {"session.set_mode", "session.fork"}:
                row = await run_sync(worker_row, manager.app_state.store, sid)
                if row is not None and row.role == "review":
                    actor.report_reader_only()
                    reason = "invalid_mode" if kind == "session.set_mode" else "invalid_command"
                    return receipt(msg, "rejected", reason)
            guard: dict[str, Any] = {"expected_generation": generation, "current": current}
            if actor.provider == "codex" and kind == "session.set_mode":
                reason = await actor.set_codex_mode(msg["mode"], **guard)
                return receipt(msg, "rejected", reason) if reason else receipt(msg, "applied")
            if actor.provider == "codex" and kind == "session.fork":
                return receipt(msg, "rejected", "invalid_command")
            if actor.provider == "codex" and kind in {"session.set_model", "session.set_effort"}:
                choice = "model" if kind == "session.set_model" else "effort"
                value = msg[choice]
                if choice == "effort" and not valid_reasoning_effort(value):
                    return receipt(msg, "rejected", "invalid_effort")

                async def read_models() -> list[ModelOption]:
                    if codex_login is None:
                        return []
                    status = await codex_login.status()
                    return status.models if status.state == "ready" else []

                reason = await actor.set_codex_preference(
                    choice, value, read_models=read_models, **guard
                )
                return receipt(msg, "rejected", reason) if reason else receipt(msg, "applied")
            if kind == "session.fork":
                exists = await asyncio.to_thread(catalog.exists, msg["fork_id"])
                if workspaces is not None and await run_sync(
                    manager.app_state.store.reserved_session, msg["fork_id"]
                ):
                    return receipt(msg, "rejected", "conflict")
                origin = await asyncio.to_thread(manager.app_state.store.session_origin, sid)
                if (
                    not current()
                    or actor.generation != generation
                    or actor.command_context()["closed"]
                ):
                    return receipt(msg, "rejected", "stale_generation")
                if exists or manager.get(msg["fork_id"]) is not None:
                    return receipt(msg, "rejected", "conflict")
                if session_roots is not None:
                    # After the re-check, so an existing session never takes the source's root,
                    # and synchronous, like manager.fork's own store write: no await between.
                    try:
                        session_roots.copy_for_fork(sid, msg["fork_id"])
                    except StateError as exc:
                        if exc.code == "conflict":
                            return receipt(msg, "rejected", "conflict")
                        raise
                try:
                    fork = manager.fork(
                        sid, msg["fork_id"], source_profile=origin == "profile", agent_cli=True
                    )
                except StateError as exc:
                    # A refused registration may keep no fork: the source is the chat on screen.
                    (manager.get(msg["fork_id"]) or actor).report_state_error(exc)
                    raise
                return receipt(msg, "applied", target=fork)
            if kind == "turn.send":
                handed_off = await actor.send(msg["text"], **guard)
                if handed_off is False:
                    return receipt(msg, "rejected", "not_sent")
                return receipt(msg, "applied" if handed_off else "unknown", "native_unconfirmed")
            if kind == "turn.interrupt":
                await actor.interrupt(**guard)
                # A routine run that waits for its agents has no turn to interrupt.
                seat_host.runner.stop_waiting(sid)
                return receipt(msg, "unknown", "native_unconfirmed")
            if kind in {"question.answer", "permission.respond"}:
                # These two messages are a compatibility transport now: the same seam the REST
                # route uses records the choice and commits its delivery intent first, so no
                # transport can hand the driver a user choice that leaves no trace.
                return await answer_card(msg, kind, generation)
            if kind == "session.set_model":
                await actor.set_model(msg["model"], **guard)
                return receipt(msg, "unknown", "native_unconfirmed")
            if kind == "session.set_effort":
                if msg["effort"] not in EFFORTS:
                    return receipt(msg, "rejected", "invalid_effort")
                saved = await actor.set_effort(msg["effort"], **guard)
                return receipt(
                    msg, "applied" if saved else "unknown", "" if saved else "storage_unavailable"
                )
            if kind == "session.set_mode":
                if msg["mode"] not in PERMISSION_MODES:
                    return receipt(msg, "rejected", "invalid_mode")
                await actor.set_mode(msg["mode"], **guard)
                return receipt(msg, "unknown", "native_unconfirmed")
            if kind == "session.close":
                await manager.close(sid, expected_turn_id=msg.get("turn_id"), **guard)
                old = subs.pop(sid, None)
                if old:
                    old()
                subscriptions.pop(sid, None)
                return receipt(msg, "applied")
            return receipt(msg, "rejected", "invalid_command")

        async def dispatch(type_: str, msg: dict[str, Any]) -> None:
            result = None
            try:
                if type_ == "session.open":
                    await session_open(msg)
                elif type_ == "session.detach":
                    sid = msg["session_id"]
                    if subscriptions.get(sid) == msg["request_id"]:
                        subscriptions.pop(sid, None)
                        old = subs.pop(sid, None)
                        if old:
                            old()
                elif type_ == "history.more":
                    await history_more(msg)
                elif "command_id" in msg:
                    result = await mutate(msg)
                elif type_ == "open.url":
                    if _valid_open_url(msg["url"]):
                        await asyncio.to_thread(opener, msg["url"])
                elif type_ == "updates.check":
                    if window_host is not None:
                        window_host.ask_update_check(msg["ui"], manual=True)
                elif type_ in {"open.vault", "open.code", "open.bot_memory", "open.transcript"}:
                    # An older window may still send these. Never hand local files to an editor.
                    return
            except CommandDispatchRejected as exc:
                if "command_id" in msg:
                    result = receipt(msg, "rejected", exc.code)
            except StateError:
                if "command_id" in msg:
                    result = receipt(msg, "unknown", "storage_unavailable")
            except asyncio.CancelledError:
                if "command_id" in msg:
                    result = receipt(msg, "unknown", "cancelled")
                raise
            except Exception:
                if "command_id" in msg:
                    result = receipt(msg, "unknown", "internal")
                else:
                    logger.warning("socket read failed")
            finally:
                if result is not None:
                    command_id = msg["command_id"]
                    receipts[command_id] = (receipts[command_id][0], result)
                    enqueue(result)

        async def writer() -> None:
            nonlocal queued_bytes
            try:
                while True:
                    item = await queue.get()
                    if item is None:
                        await websocket.close(code=RESYNC_REQUIRED)
                        return
                    encoded, size = item
                    try:
                        with anyio.fail_after(SOCKET_WRITE_TIMEOUT_S):
                            await websocket.send_text(encoded)
                    finally:
                        queued_bytes -= size
                        space_available.set()
            except WebSocketDisconnect:
                pass
            except Exception:
                with contextlib.suppress(Exception):
                    await websocket.close(code=RESYNC_REQUIRED)

        writer_task = asyncio.create_task(writer())
        try:
            while True:
                message = await websocket.receive()
                if message["type"] == "websocket.disconnect":
                    break
                raw = None
                text = message.get("text")
                try:
                    if text is None or len(text.encode("utf-8")) > WS_MAX_SIZE:
                        raise ValueError
                    raw = json.loads(text, object_pairs_hook=unique_object)
                except ValueError, RecursionError:
                    _log_dropped(None)
                    continue
                if terminal_socket is not None and terminal_socket.handle(raw):
                    continue
                parsed = _validate(raw)
                if parsed is None or parsed[0] == "auth":
                    _log_dropped(raw)
                    continue
                type_, msg = parsed
                if "command_id" in msg:
                    command_id = msg["command_id"]
                    fingerprint = hashlib.sha256(
                        json.dumps(msg, sort_keys=True, ensure_ascii=True).encode()
                    ).hexdigest()
                    previous = receipts.get(command_id)
                    if previous is not None:
                        old_hash, old_receipt = previous
                        if old_hash != fingerprint:
                            enqueue(receipt(msg, "rejected", "conflict"))
                        elif old_receipt is not None:
                            enqueue(old_receipt)
                        else:
                            enqueue(receipt(msg, "unknown", "in_progress"))
                        continue
                    while len(receipts) >= MAX_SOCKET_RECEIPTS:
                        answered = next(
                            (key for key, (_, reply) in receipts.items() if reply is not None),
                            None,
                        )
                        if answered is None:
                            await websocket.close(code=RESYNC_REQUIRED)
                            return
                        del receipts[answered]
                    receipts[command_id] = (fingerprint, None)
                # A connect's burst of opens and first history asks passes MAX_SOCKET_COMMANDS
                # once many chats run, so both have their own bound (MAX_SOCKET_OPENS).
                syncing = type_ in ("session.open", "history.more")
                if syncing:
                    tasks, full = open_tasks, len(open_tasks) >= MAX_SOCKET_OPENS
                else:
                    tasks = local_tasks
                    full = (
                        len(local_tasks) >= MAX_SOCKET_COMMANDS
                        or len(background) - len(opening) >= MAX_APP_SOCKET_COMMANDS
                    )
                if full:
                    if "command_id" in msg:
                        result = receipt(msg, "rejected", "overloaded")
                        receipts[msg["command_id"]] = (receipts[msg["command_id"]][0], result)
                        enqueue(result)
                    else:
                        await websocket.close(code=RESYNC_REQUIRED)
                        break
                    continue
                task = asyncio.create_task(dispatch(type_, msg))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
                if syncing:
                    opening.add(task)
                    task.add_done_callback(opening.discard)
                _track(task)
        finally:
            closed = True
            space_available.set()
            unsub_vault()
            if terminal_socket is not None:
                terminal_socket.close()
            for unsub in subs.values():
                unsub()
            writer_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await writer_task

    async def _authenticate(websocket: WebSocket) -> bool:
        # Make room for a new handshake without taking a slot from an authenticated window.
        if len(pending) >= MAX_PENDING_SOCKETS:
            _, oldest = pending.popitem(last=False)
            oldest.cancel()
        socket_id = next(socket_ids)
        message = None
        with anyio.CancelScope() as waiting:
            pending[socket_id] = waiting
            try:
                with anyio.fail_after(auth_timeout_s):
                    message = await websocket.receive()
            except TimeoutError:
                pass
            finally:
                pending.pop(socket_id, None)
        if waiting.cancel_called:
            await websocket.close(code=1013, reason="try again")
            return False
        if message is None:
            await websocket.close(code=UNAUTHORIZED)
            return False
        if message["type"] == "websocket.disconnect":
            return False
        ok = False
        raw = None
        text = message.get("text")
        if text is not None:
            try:
                raw = json.loads(text, object_pairs_hook=unique_object)
            except ValueError, RecursionError:
                raw = None
            if isinstance(raw, dict) and raw.get("type") == "auth":
                candidate = raw.get("token")
                if isinstance(candidate, str):  # bytes: str compare_digest rejects non-ASCII
                    try:
                        ok = secrets.compare_digest(candidate.encode(), token.encode())
                    except UnicodeEncodeError:
                        ok = False
        if not ok:
            await websocket.close(code=UNAUTHORIZED)
            return False
        if not isinstance(raw, dict) or type(raw.get("v")) is not int or raw["v"] != events.VERSION:
            await websocket.close(code=PROTOCOL_MISMATCH)
            return False
        return True

    @contextlib.asynccontextmanager
    async def lifespan(_app: Starlette):
        nonlocal team_started
        # Before serving: an earlier launch's generated MCP config files go. Logs, never raises.
        await asyncio.to_thread(sweep_mcp_directory, config.data_dir / "mcp")
        await asyncio.to_thread(sweep_mcp_directory, config.data_dir / "bot-memory-settings")

        async def purge_session_temp() -> None:
            try:
                await in_daemon_thread(session_temp.purge_leftovers)
            except Exception:
                logger.warning("session temp purge unavailable")

        if handovers is not None:
            # No chat outlives its launch: work an earlier one left open ended with it.
            await asyncio.to_thread(handovers.recover)
            await asyncio.to_thread(chat_parts.recover)
        if review_folders is not None:
            review_folders.sweep()
        # Beside the first launches: a new folder never takes a name this purge deletes.
        session_temp_purge = asyncio.create_task(purge_session_temp())
        try:
            # A launch that was killed leaves its Magpie running on macOS and Linux.
            await magpie.reap_leftover()
        except Exception:
            logger.warning("magpie leftover check unavailable")
        if publications is not None:
            try:
                await publications.recover_pending()
            except Exception:
                logger.warning("vault publication recovery unavailable")
        if lifecycle is not None:
            try:
                await lifecycle.reconcile()
            except Exception:
                logger.warning("vault operation recovery unavailable")
        if recovery is not None:
            try:
                # Like the assets folder, the recovery folder exists only after a first delete:
                # a sweep would create it, so a launch with nothing kept writes nothing.
                if await asyncio.to_thread(recovery.root.exists):
                    await asyncio.to_thread(recovery.sweep, datetime.now(UTC))
            except Exception:
                logger.warning("vault recovery sweep unavailable")
        worktree_sweep_task: asyncio.Task[None] | None = None
        if worktree_service is not None:
            try:
                await worktree_service.recover()
            except Exception:
                logger.warning("worktree recovery unavailable")
            worktree_sweep_task = asyncio.create_task(worktree_service.run_sweeps(worktree_sweep_s))
        # After recovery, so its first pass reads the rows recovery settled.
        storage_sizes_task = (
            asyncio.create_task(storage_sizes.run()) if storage_sizes is not None else None
        )
        if check_runner is not None:
            try:
                await check_runner.recover()
            except Exception:
                logger.warning("check recovery unavailable")
        if preview_windows is not None:
            try:
                await asyncio.to_thread(preview_windows.sweep)
            except Exception:
                logger.warning("preview profile sweep unavailable")
        if decision_missions is not None and decision_engine is not None:
            # VIKI's chats an earlier launch left open end before the engine can start any.
            try:
                await decision_missions.reconcile()
            except Exception:
                logger.warning("decision mission recovery unavailable")
            decision_engine.start()
        if card_watch is not None:
            # No chat outlives its launch: an earlier one's live card runs end before any binds.
            try:
                await card_watch.reconcile()
            except Exception:
                logger.warning("card run recovery unavailable")
        if team_runner:
            # Safe without that recovery: a run it could not end stays live, and a card with a
            # live run is left alone.
            try:
                team_runner.start()
                team_started = True
            except Exception:
                logger.warning("card runner unavailable")
        if card_line is not None:
            # After the card runs are ended: copies of cards done or cancelled whose release the
            # window could not make. Vault reads, so beside the launch, not before serving.
            _track(asyncio.create_task(card_line.release_finished()))

        async def recover_routines() -> None:
            if bots is not None:
                await storage_call(bots.recover_deliveries)
            await tasks.reconcile()

        try:
            try:
                await recover_routines()
            except StateError as exc:
                if exc.code != "busy":
                    raise
                await recover_routines()  # once more: each try waits out SQLite's busy timeout
        except Exception:
            # Without a reconciled ledger a dead launch's open attempt could hold a slot, so
            # nothing is scheduled or run this launch.
            logger.warning("routine recovery unavailable")
        else:
            scheduler.start()
        if bot_learning is not None:
            try:
                await asyncio.to_thread(bot_learning.proposals.end_running, stamp(clock.wall()))
            except Exception:
                logger.warning("Bot learning recovery unavailable")
        if auto_learning is not None:
            auto_learning.start()
        try:
            await _poll_vault_once(hub, manager)
        except Exception:  # a bad registry file must not stop the app from starting
            logger.warning("vault session poll failed")
        poll_task = asyncio.create_task(_poll_vault_loop(hub, manager, vault_poll_s))
        kanban_task = (
            asyncio.create_task(
                _watch_kanban_loop(
                    hub,
                    *kanban_watch,
                    kanban_poll_s,
                    on_settled=card_kanban_changed,
                    settle_s=kanban_settle_s,
                )
            )
            if kanban_watch is not None
            else None
        )
        update_task: asyncio.Task[None] | None = None
        if window_host is not None and settings is not None:
            update_task = asyncio.create_task(
                run_update_checks(
                    window_host,
                    functools.partial(settings.flag, "updates.check"),
                    first_s=update_check_s[0],
                    every_s=update_check_s[1],
                )
            )

        async def collect_assets() -> None:
            services: dict[str, AssetService] = {}
            cursor = ""
            while True:
                # A fresh text-only installation has no media to collect. Keep its
                # startup read-only until the first deliberate upload creates storage.
                if await asyncio.to_thread((config.data_dir / "assets").exists):
                    try:
                        await assets.collect_due()
                    except Exception:
                        logger.warning("asset retention pass unavailable")
                    # Like the assets folder, the avatars folder exists only after a first save.
                    if await asyncio.to_thread((config.data_dir / "assets" / "avatars").exists):
                        try:
                            await avatars.collect_due()
                        except Exception:
                            logger.warning("avatar retention pass unavailable")
                    try:
                        cursor = await collect_scopes(
                            config.data_dir / "assets",
                            manager.app_state.store,
                            services,
                            cursor,
                            skip=scope,
                        )
                    except Exception:
                        logger.warning("asset retention pass unavailable")
                await asyncio.sleep(asset_poll_s)

        asset_collection_task = asyncio.create_task(collect_assets())
        try:
            if windows is not None:
                await windows.start()
                scheduler.wake()  # the loop's first turn saw no window, and nothing else wakes it
                if decision_engine is not None:
                    decision_engine.wake("app_open")  # its first cycle saw no window either
            reconnect_saved()
            yield
        finally:
            # First, the Bot usage capture: a running one stops before its next write
            # transaction, and one started from here returns at once.
            if usage is not None:
                usage.stop()
            # Next, before any await: on macOS and Linux a stop that is killed part-way leaves
            # Magpie running, and from here no closing chat may start it again.
            magpie.stop()
            close_bots()
            messaging_runtime.disarm_all()

            async def cleanup() -> None:
                # An update may still need its closing grace: it runs beside the other closes.
                updates_closing = (
                    None if cli_updates is None else asyncio.create_task(cli_updates.close())
                )
                if message_tools is not None:
                    await message_tools.close()
                if handovers is not None:
                    # Before any chat closes: work still running is the next launch's to mark.
                    await handovers.close()
                if team_runner:
                    await team_runner.close()
                if decision_engine is not None:
                    # First, so no cycle starts one of VIKI's chats while the chats close.
                    await decision_engine.stop()
                if inbox_host is not None:
                    # The engine's stop leaves a suggestion start in flight (it is shielded):
                    # cancel it here, before close_all(), so it creates no chat during shutdown.
                    await inbox_host.close()
                if idea_runs is not None:
                    # Likewise: no idea run starts from here, and the one in flight is cancelled.
                    await idea_runs.close()
                if decision_client is not None:
                    try:
                        await decision_client.close()
                    except Exception:
                        logger.warning("decision model cleanup unavailable")
                try:
                    await messaging_runtime.close()
                except Exception:
                    logger.warning("messaging cleanup unavailable (unavailable)")
                if windows is not None:
                    await windows.stop()
                for task in list(window_workers):
                    task.cancel()
                if window_workers:
                    await asyncio.gather(*window_workers, return_exceptions=True)
                await voice.close()
                await pack.close()
                await setup.close()
                if terminals is not None:
                    await terminals.shutdown()
                if check_runner is not None:
                    await check_runner.close()
                if previews is not None:
                    await previews.close()
                if preview_windows is not None:
                    await preview_windows.close_all()
                poll_task.cancel()
                asset_collection_task.cancel()
                if kanban_task is not None:
                    kanban_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await kanban_task
                if update_task is not None:
                    update_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await poll_task
                with contextlib.suppress(asyncio.CancelledError):
                    await asset_collection_task
                if update_task is not None:
                    with contextlib.suppress(asyncio.CancelledError):
                        await update_task
                await scheduler.close()
                if auto_learning is not None:
                    await auto_learning.close()
                await commands.close()
                # Before close_all() denies the cards that are left: a choice already recorded must
                # reach its own finalization rather than racing an app-generated denial.
                await approvals.close()
                for task in list(background):
                    task.cancel()
                if background:
                    await asyncio.gather(*background, return_exceptions=True)
                if worktree_sweep_task is not None:
                    worktree_sweep_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await worktree_sweep_task
                if storage_sizes_task is not None:
                    storage_sizes_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await storage_sizes_task
                if card_watch is not None:
                    # Before the chats close: their live card runs end at the next start.
                    await card_watch.close()
                try:
                    await manager.close_all()
                finally:
                    try:
                        if updates_closing is not None:
                            await updates_closing
                        if codex_login is not None:
                            await codex_login.close()
                    finally:
                        await magpie.close()
                if review_folders is not None:
                    await review_folders.close()
                await tasks.close()
                session_temp_purge.cancel()  # what it has not deleted is the next launch's
                await asyncio.gather(session_temp_purge, return_exceptions=True)
                if draft_workers:
                    await asyncio.gather(*draft_workers, return_exceptions=True)
                for pending in (
                    command_workers,
                    approval_workers,
                    settings_workers,
                    workspace_workers,
                    diagnostics_workers,
                    data_workers,
                    asset_workers,
                    avatar_workers,
                    metadata_workers,
                    archive_workers,
                    conversation_workers,
                    vault_workers,
                    profile_workers,
                    routine_workers,
                    voice_workers,
                    messaging_workers,
                    bot_workers,
                    agent_workers,
                ):
                    if pending:
                        await asyncio.gather(*pending, return_exceptions=True)

            await _finish_cleanup(cleanup())

    routes: list[BaseRoute] = [
        Route("/api/sessions", sessions, methods=["GET"]),
        Route("/api/search", search, methods=["GET"]),
        Route("/api/rails", rails_route, methods=["GET"]),
        WebSocketRoute("/ws", ws_endpoint),
    ]
    routes.extend(
        command_routes(
            commands,
            authorized=lambda request: _bearer_ok(request, token),
            origins=ORIGINS | (DEV_ORIGINS if dev else frozenset()),
            workers=command_workers,
        )
    )
    routes.extend(
        approval_routes(
            approvals,
            authorized=lambda request: _bearer_ok(request, token),
            origins=ORIGINS | (DEV_ORIGINS if dev else frozenset()),
            workers=approval_workers,
        )
    )
    routes.extend(
        draft_routes(
            DraftService(manager.app_state, vault),
            authorized=lambda request: _bearer_ok(request, token),
            origins=ORIGINS | (DEV_ORIGINS if dev else frozenset()),
            workers=draft_workers,
        )
    )

    def authorized(request: Request) -> bool:
        return _bearer_ok(request, token)

    origins = ORIGINS | (DEV_ORIGINS if dev else frozenset())
    routes.extend(magpie_routes(magpie, authorized=authorized, origins=origins))
    if codex_enabled and codex_login is not None:
        routes.extend(codex_login_routes(codex_login, authorized=authorized, origins=origins))
    if cli_updates is not None:
        routes.extend(cli_update_routes(cli_updates, authorized=authorized, origins=origins))

    def own_transcript(session_id: str) -> tuple[str, str | None]:
        """The tool-sources lookup's resolver. The chips ask about the open chat's own turns,
        this launch's included, so there is no `until` cut: the session's own transcript,
        or a fork's source while the fork's own file does not exist yet."""
        actor = manager.get(session_id)
        if actor is None or catalog.exists(session_id):
            return (session_id, None)
        return (actor.history_source, None)

    routes.extend(
        conversation_search_routes(
            conversation_search,
            authorized=authorized,
            origins=origins,
            workers=conversation_workers,
            artifacts=ArtifactDetails(catalog, conversation_source),
            tool_sources=ToolSources(catalog, own_transcript),
        )
    )
    routes.extend(
        subagent_routes(
            catalog, manager, authorized=authorized, origins=origins, workers=conversation_workers
        )
    )
    routes.extend(
        between_chats_routes(
            lambda: between_chats(catalog, newest_parts()),
            authorized=authorized,
            origins=origins,
            workers=conversation_workers,
        )
    )
    routes.extend(run_routes(manager, authorized=authorized, origins=origins))
    routes.extend(
        asset_routes(
            assets,
            authorized=authorized,
            origins=origins,
            workers=asset_workers,
            image_input=image_input,
        )
    )
    routes.extend(
        avatar_routes(avatars, authorized=authorized, origins=origins, workers=avatar_workers)
    )
    routes.extend(
        session_metadata_routes(
            ChatLabels(
                manager.app_state.store,
                scope,
                chat_parts,
                transcript_exists=catalog.has_transcript_for_cleanup,
            ),
            authorized=authorized,
            origins=origins,
            workers=metadata_workers,
            copies_released=copies_released,
        )
    )
    routes.extend(
        session_window_routes(
            windows,
            available=window_target_available,
            authorized=authorized,
            origins=origins,
            workers=window_workers,
        )
    )
    routes.extend(
        conversation_archive_routes(
            ConversationArchiveService(manager.app_state.store, scope, assets.inspect_bytes),
            authorized=authorized,
            origins=origins,
            workers=archive_workers,
        )
    )

    async def menu_folder(session_id: str, project_id: str | None) -> CanonicalRoot:
        """Resolve a draft without preparing a session, creating a worktree or accepting paths."""
        assert session_roots is not None and workspaces is not None
        store = manager.app_state.store
        path = await session_roots.resolve(session_id)
        if project_id is not None:
            if path is not None or manager.get(session_id) is not None:
                raise WorkspaceError("root_unavailable")
            # A draft's Work in choice has no worktree until the first Send.
            path = await run_sync(trusted_root, store, workspaces, project_id, None)
        if path is None:
            await run_sync(launch_root, workspaces)
            return workspaces.resolve_active().workspace.root
        folder = await run_sync(workspaces.canonicalise, str(path))
        if folder.aliased or Path(folder.display) != path:
            raise WorkspaceError("root_unavailable")
        return folder

    async def menu_home(session_id: str, query: SkillQuery, actor: SessionActor | None) -> Path:
        """An open chat owns its account. A draft can still choose one before Send."""
        assert workspaces is not None
        if accounts is None:
            if query.account not in (None, "default"):
                raise NativeAssetError("source_unavailable")
            return config.claude_home
        if actor is not None:
            directory = await actor.claude_config_dir()
            return Path(directory) if directory else accounts.default_home
        if accounts.extra:
            existing = await run_sync(catalog.transcript_home, session_id)
            if existing is not None:
                return existing
        root = await run_sync(manager.app_state.store.get_session_root, session_id)
        workspace_id = (
            root["workspace_id"]
            if root
            else query.project_id or workspaces.resolve_active().workspace.workspace_id
        )
        return await run_sync(accounts.for_new, query.account, None, workspace_id)

    async def menu_skills(session_id: str, query: SkillQuery) -> dict[str, object] | None:
        if workspaces is None or session_roots is None or native_inspector is None:
            return None
        agent, project_id = query.agent, query.project_id
        actor = manager.get(session_id)
        if actor is not None and (
            actor.provider != agent or project_id is not None or query.account is not None
        ):
            return None
        if agent == "codex" and actor is not None and actor.live:
            # A live thread owns its permission and folder checks. A failed check must
            # not fall through to a separate Codex process.
            document = await actor.inventory(skills_only=True)
            return document if manager.get(session_id) is actor else None
        try:
            binding = await run_sync(manager.app_state.store.codex_session, session_id)
            if binding is not None and (
                agent != "codex" or binding["scope"] != scope or project_id is not None
            ):
                return None
            folder = await menu_folder(session_id, project_id)
            active = workspaces.resolve_active()
            rooted = folder != active.workspace.root
            if binding is not None and binding["rooted"] != rooted:
                return None
            if agent == "codex":
                if not codex_enabled:
                    return None
                result = await codex_history.preview_skills(Path(folder.display))
            else:
                inspector = native_inspector
                home = await menu_home(session_id, query, actor)
                if home != config.claude_home or native_home is None:
                    personal = await asyncio.to_thread(
                        claude_user_root, home, config_dir_invalid=config.claude_config_dir_invalid
                    )
                    inspector = NativeAssetInspector(workspaces, claude_home=personal)
                # Chat-only scratch and transient vaults aren't native catalog sources.
                scan = rooted or active.workspace.persistent
                result = await run_sync(inspector.menu_skills, folder if scan else None)
            if (
                folder == await menu_folder(session_id, project_id)
                and manager.get(session_id) is actor
            ):
                return result
        except CodeRunError, NativeAssetError, StartError, StateError, WorkspaceError, OSError:
            pass
        return None

    routes.extend(
        inventory_routes(
            manager,
            authorized=authorized,
            origins=origins,
            workers=profile_workers,
            skills=menu_skills,
        )
    )
    routes.extend(
        mcp_routes(manager, authorized=authorized, origins=origins, workers=profile_workers)
    )
    routes.extend(
        context_routes(manager, authorized=authorized, origins=origins, workers=profile_workers)
    )

    async def chat_limit(session_id: str | None, bot_id: str | None) -> Mapping[str, object] | None:
        """The newest reading of the Claude account that chat runs on, or for a Codex chat of the
        one a Claude chat in its folder would; else of a new chat of that Bot. None while
        that account is gone or cannot be read."""
        if accounts is None or not accounts.extra:
            return plan_limits.latest()
        if session_id is None:
            return await run_sync(plan_reading, None, bot_id)
        actor = plan_actor(session_id)
        if actor is None:
            return await run_sync(plan_of, session_id)
        try:
            return plan_limits.latest_of(await actor.claude_config_dir())
        except StartError, StateError:
            return None

    routes.extend(
        limits_routes(plan_limits, authorized=authorized, origins=origins, reading=chat_limit)
    )
    routes.extend(
        session_prefs_routes(
            manager.app_state,
            manager,
            catalog.exists,
            authorized=authorized,
            origins=origins,
            workers=profile_workers,
            accounts=accounts,
            choose_account=manager.choose_account,
        )
    )
    issue_reader: IssueReader | None = None
    pull_reader: PullReader | None = None
    if native_inspector is not None:
        routes.extend(
            native_asset_routes(
                native_inspector,
                native_sources,
                authorized=authorized,
                origins=origins,
                workers=profile_workers,
            )
        )
    routes.extend(
        profile_routes(
            profiles,
            authorized=authorized,
            origins=origins,
            workers=profile_workers,
            start_preview=prepare_profile if profile_launch is not None else None,
            provider_view=provider_view if readiness is not None else None,
            inspect_session=inspect_profile_session if profile_launch is not None else None,
        )
    )
    agent_changes: AgentChanges | None = None  # once the agent routes are built

    def routine_turned_on(routine_id: str) -> None:
        if agent_changes is not None:
            agent_changes.resume(routine_id)

    routes.extend(
        routine_routes(
            routines,
            tasks,
            scheduler,
            authorized=authorized,
            origins=origins,
            workers=routine_workers,
            turned_on=routine_turned_on,
        )
    )
    bot_files: BotFiles | None = None
    if bots is not None and bot_runtime is not None:
        assert workspaces is not None
        bot_files = BotFiles(
            bots,
            catalog,
            active_vault=lambda: workspaces.resolve_active().workspace.workspace_id,
        )
        routes.extend(
            bot_routes(
                bots,
                authorized=authorized,
                origins=origins,
                workers=bot_workers,
                admission_lock=admission_lock,
                prepare_chat=prepare_bot_chat,
                chat_status=bot_chat_status,
                busy=bot_chat_busy,
                scheduler_status=scheduler.status,
                card_runner=lambda: team_started,
                kanban_runs=lambda: team_runner.kanban() if team_runner else [],
                kanban_waiting=lambda: team_runner.waiting_approval() if team_runner else [],
                delivery_status=bot_runtime.delivery_status,
                set_delivery=bot_runtime.set_delivery,
                revoke=bot_runtime.revoke,
                wake=scheduler.wake,
                copies_released=copies_released,
                card_run=card_run,
                files=bot_files.read,
            )
        )
    if usage_views is not None:
        routes.extend(
            bot_usage_routes(
                usage_views, authorized=authorized, origins=origins, workers=bot_workers
            )
        )

    async def storage_answer() -> dict[str, Any]:
        """A chat's `viki-agent storage show`: the window's own storage reply, built below with
        the worktree service."""
        if storage_report is None:
            raise AgentChangeError("unavailable", 503, "Storage isn't available.")
        return await storage_report.answer()

    async def codex_worker_ready() -> bool:
        return codex_login is not None and (await codex_login.status()).state == "ready"

    async def worker_history(session_id: str) -> HistoryPage:
        # The agent route verifies parent ownership before asking for a transcript.
        binding = await run_sync(manager.app_state.store.codex_session, session_id)
        if binding is None:
            return await run_sync(catalog.history, session_id)
        if not codex_enabled or binding["scope"] != scope:
            return HistoryPage([], None, "unreadable")
        return await codex_history.page(
            binding["thread_id"], session_id, before_uuid=None, until=None
        )

    async def last_message(session_id: str) -> str:
        page = await worker_history(session_id)
        texts = (event.text for event in reversed(page.events) if isinstance(event, TextDone))
        return next(texts, "")

    def account_of(session_id: str) -> str | None:
        actor = manager.get(session_id)
        return None if accounts is None or actor is None else accounts.id_at(actor.account_home)

    async def claude_facts(session_id: str, fresh: bool) -> AgentFacts:
        actor = plan_actor(session_id)
        try:
            if actor is None or actor.live:
                home = await run_sync(plan_home, session_id)
            else:  # about to start, on an account of its own choice too
                home = await actor.claude_config_dir()
        except StartError, StateError, SettingsError:
            return AgentFacts()  # its account is gone or cannot be read: no chat starts on it
        if fresh and actor is not None:
            # A Claude Code chat reports the plan right after its reply that holds this call. No
            # reading yet would hold the start as the plan pause does.
            await plan_limits.known(PLAN_READING_S, home)
        models: list[dict[str, str]] = []
        if readiness is not None:
            with contextlib.suppress(Exception):  # an unread catalog only leaves the models out
                models = (await run_sync(provider_view, "claude", "models"))["models"]
        until = claude_limit(plan_limits.latest_of(home))
        # As at a chat's start: the environment's billing choices that only the default account
        # reads do not stop another one.
        blocked = (
            readiness is not None
            and readiness.billing == "blocked"
            and (home is None or readiness.billing_preflight_blocked)
        )
        return AgentFacts(
            ready=readiness is None or (readiness.may_spawn() and not blocked),
            models=[model["value"] for model in models],
            efforts=("low", "medium", "high", "xhigh", "max"),
            limited=until is not None,
            resets_at=until,
        )

    async def resolve_worker(session_id: str) -> WorkerLaunch | ReaderLaunch | None:
        # The worker service is looked up at each spawn, so it may be built below; without it
        # a worker row alone refuses, so no worker spawns without its hooks.
        service = worker_chats
        if service is not None:
            return await service.launch(session_id)
        await asyncio.to_thread(worker_row_refuses, manager.app_state.store, session_id)
        return None

    async def leave_worktree(worktree_id: str) -> None:
        if worker_chats is not None:
            await worker_chats.leave(worktree_id)

    # In every launch, with or without the keys, the settings or the CLI binary: a worker row's
    # spawn is always guarded, and until a worker check is bound no chat gets a key.
    manager.bind_workers(resolve_worker)

    if settings is not None:
        assert model_connections is not None
        model_gateway = Gateway(before_request=magpie.ensure_connection)
        manager.bind_model_connections(model_connections, model_gateway)
        routes.extend(model_gateway.routes())
        routes.extend(
            connection_routes(
                model_connections,
                model_gateway,
                authorized=authorized,
                origins=origins,
            )
        )
        routes.extend(
            settings_routes(
                settings, authorized=authorized, origins=origins, workers=settings_workers
            )
        )
        if agent_cli is not None:
            assert workspaces is not None
            grants = AgentGrants(agent_cli)
            changes = agent_changes = AgentChanges(grants.live)
            manager.bind_agent_cli(grants)
            routes.extend(
                agent_routes(
                    grants,
                    changes,
                    settings=settings,
                    routines=routines,
                    runner=tasks,
                    scheduler=scheduler,
                    bots=bots,
                    profiles=profiles,
                    workspaces=workspaces,
                    admission_lock=admission_lock,
                    app_version=app_version,
                    workers=agent_workers,
                    usage=usage_views,
                    bootstrap=bootstrap,
                    dictation=setup,
                    issues=lambda: issue_reader,
                    pulls=lambda: pull_reader,
                    projects=lambda: project_service,
                    worktrees=lambda: worktree_service,
                    ready=lambda: worktree_ready,
                    outside=lambda: outside_service,
                    code_health=lambda: code_health,
                    code_update=lambda: code_update,
                    bot_files=bot_files.read if bot_files is not None else None,
                    storage=storage_answer,
                    chats=lambda: worker_chats,
                    history=worker_history,
                    chat_busy=bot_chat_busy,
                    revoke_bot=bot_runtime.revoke if bot_runtime is not None else None,
                    copies_released=copies_released,
                )
            )
            routes.extend(
                changes.routes(authorized=authorized, origins=origins, workers=agent_workers)
            )

    def bind_bot_learning(learning: BotLearning, runner: LearningRunner) -> None:
        """Every Bot session's write fence and episodes, its recall, the learning routes, and
        the automatic runs the two `bots.auto_*` settings turn on."""
        nonlocal auto_learning, learning_runner
        learning_runner = runner

        # Without a settings store the owner cannot have switched anything off; without profile
        # launches no session has app servers of its own.
        mcp_off: Callable[[str], McpOff] = (
            settings.bot_mcp_off
            if settings is not None
            else lambda _bot_id: McpOff(all=False, names=frozenset())
        )
        launches = profile_launch
        own: Callable[[str], frozenset[str]] = (
            launches.app_server_names if launches is not None else lambda _sid: frozenset()
        )

        async def resolve_fence(session_id: str) -> WriteFence | None:
            try:
                return await asyncio.to_thread(learning.fence, session_id, mcp_off=mcp_off, own=own)
            except LearningError:
                raise StartError(
                    "bad_request", "This Bot's vault is unavailable. Open it and start again."
                ) from None
            except StateError, OSError, ProtectionError:
                raise StartError("internal", "Bot memory settings are unavailable.") from None

        manager.bind_bot_fence(resolve_fence)
        if profile_launch is not None:
            profile_launch.bind_recall(learning.recall_text)
        routes.extend(
            bot_learning_routes(
                learning,
                runner,
                busy=bot_chat_busy,
                authorized=authorized,
                origins=origins,
                workers=bot_workers,
            )
        )

        def learning_settings() -> Mapping[str, object] | None:
            if settings is None:
                return None
            try:
                effective = settings.read()
            except SettingsError:
                return None
            return None if effective.document.read_only else effective.effective

        auto_learning = AutoLearning(
            runner,
            learning,
            learning_settings,
            held=lambda bot_id: (
                decision_engine is not None and decision_engine.starts_held(None, bot_id)
            ),
        )

    if workspaces is not None:
        reader = VaultService(workspaces)
        # Bound once, here: the active workspace is resolved once per launch and a session reads
        # the pair when it is created, so without this every turn with excerpt parts is refused.
        manager.bind_excerpts(reader, workspaces.resolve_active().workspace.workspace_id)
        if bots is not None:
            bots.bind_kanban(functools.partial(shown_cards, reader))
        # The Kanban watch follows the same once-per-launch active workspace: a registered vault
        # only, since the reader resolves no other.
        watched = workspaces.resolve_active().workspace
        if watched.kind == "vault" and watched.persistent:
            kanban_watch = (reader, watched.workspace_id)
        # The proposals come first: the decision inbox lists the vault and skill proposals they
        # produce.
        proposals = ProposalService(workspaces, manager.app_state.store, reader)
        # `native_inspector` is always set here too (both follow the same `workspaces is not
        # None` launch check, above); the guard only tells the type checker so.
        skill_proposals: SkillProposalService | None = None
        if native_inspector is not None:
            skill_proposals = SkillProposalService(
                workspaces, manager.app_state.store, native_inspector
            )

        def proposal_items() -> list[dict[str, Any]]:
            items = list(proposals.inbox_items())
            if skill_proposals is not None:
                items.extend(skill_proposals.inbox_items())
            # Then the active workspace's question wording proposals, its vault-change proposals
            # and its offers to save an action, kept by the Decision engine built below, before
            # any request can read this inbox. While one family cannot be read (a
            # `DecisionLoopError`) the rest is still listed.
            if decision_engine is not None:
                scope = workspaces.resolve_active().workspace.workspace_id
                with contextlib.suppress(DecisionLoopError):
                    items.extend(decision_engine.proposals.inbox_items(scope))
                with contextlib.suppress(DecisionLoopError):
                    items.extend(decision_engine.changes.inbox_items(scope))
                with contextlib.suppress(DecisionLoopError):
                    items.extend(decision_engine.saved_offers.inbox_items(scope))
            return items

        decisions = DecisionService(workspaces, proposal_items=proposal_items)
        captures = CaptureService(workspaces, reader)
        suggestion_memory = SuggestionMemory(manager.app_state.store)
        suggester = CaptureSuggester(manager, captures, tasks=background, memory=suggestion_memory)
        # Decision's cycle and its Suggest destinations route start the user's own suggestion run
        # through this one suggester, so the run lock and the kept suggestions are shared.
        inbox_host = SuggestionHost(suggester, memory=suggestion_memory)
        routes.extend(
            vault_routes(
                reader,
                authorized=authorized,
                origins=origins,
                workers=vault_workers,
            )
        )
        # The Bot memory Claude Code keeps under the data folder for non-ordinary vaults.
        memory_area = BotMemoryArea(workspaces, config.data_dir)
        routes.extend(
            bot_memory_routes(
                memory_area, authorized=authorized, origins=origins, workers=vault_workers
            )
        )
        code_files = CodeFiles(workspaces)
        # The one CodeGit: every app Git call checks a code folder's Bot-copy baseline.
        code_git = CodeGit(
            workspaces,
            code_files,
            git_available=lambda: readiness is not None and readiness.git_state == "ready",
            bot_code_store=manager.app_state.store,
        )
        routes.extend(
            code_routes(
                code_files, code_git, authorized=authorized, origins=origins, workers=vault_workers
            )
        )
        # The frozen copies that reviewing chats read. No chat outlives its launch, so whatever is
        # there at the next one is swept.
        review_folders = ReviewFolders(config.data_dir / "review-runs", code_git)
        # The one ProjectService: a vault chat's spawn asks it for each ticked project's work-home
        # folder, and the worktree and outside services below place and adopt through it. It
        # fences the data folder and the Bot copy area out of the folders it shares.
        project_service = ProjectService(
            manager.app_state.store,
            workspaces,
            configured=lambda: settings.work_home() if settings is not None else None,
            fenced=(config.data_dir, worktree_area(config.data_dir)),
        )
        session_roots = SessionRoots(
            manager.app_state.store,
            workspaces,
            exists=lambda sid: (
                catalog.exists(sid) or manager.app_state.store.codex_session(sid) is not None
            ),
            actor=manager.get,
            ticked=settings.workspace_ids if settings is not None else tuple,
            shared_folder=project_service.shared_folder,
            copies=review_folders.folder,
        )
        manager.bind_roots(
            session_roots.resolve, context=session_roots.context, folders=session_roots.folders
        )
        catalog.bind_roots(session_roots)
        check_runner = CheckRunner(manager.app_state.store, workspaces, code_git, session_roots)
        terminals = TerminalService(
            manager.app_state.store, workspaces, session_roots, app_version=app_version
        )
        # Decision starts saved checks through the routes' own runner, so the root gate and the
        # run limit are the Checks tab's.
        check_host = SavedCheckHost(manager.app_state.store, workspaces, code_git, check_runner)
        # List, create and start pass the root gate (`code_checks.trusted_root`) first.
        routes.extend(
            check_routes(
                CheckService(manager.app_state.store, workspaces),
                check_runner,
                authorized=authorized,
                origins=origins,
                workers=vault_workers,
            )
        )
        preview_windows = PreviewWindows(
            config.edge, config.data_dir, spawn=preview_spawn or winproc.spawn
        )
        previews = PreviewService(
            manager.app_state.store, workspaces, session_roots, preview_windows
        )
        workspaces.add_live_check("preview", previews.in_workspace)
        workspaces.add_live_check("check", check_runner.in_workspace)
        workspaces.add_live_check("terminal", terminals.in_workspace)
        routes.extend(
            preview_routes(previews, authorized=authorized, origins=origins, workers=vault_workers)
        )
        if coordinator is not None and resolve_root is not None:
            issue_reader = IssueReader(manager.app_state.store, code_git)
            # One pull request index over the issue reader's `gh` (one run limit for all reads):
            # each sweep, done, list or outside removal makes its own run from it.
            pull_index = PullIndex(issue_reader.gh, code_git)
            worktree_service = WorktreeService(
                manager.app_state.store,
                workspaces,
                code_git,
                coordinator,
                resolve_root,
                session_roots,
                area=worktree_area(config.data_dir),
                # A Bot copy's driver counts until its own close completes, even once a deletion
                # erased the membership `live_in` reads (SessionManager.code_copy_in_use).
                in_use=lambda worktree_id: (
                    check_runner.in_worktree(worktree_id)
                    or previews.in_worktree(worktree_id)
                    or manager.code_copy_in_use(worktree_id)
                    or terminals.in_worktree(worktree_id)
                ),
                leave=leave_worktree,
                pr_index=pull_index.run,
                enabled=lambda: (
                    settings is not None and settings.flag("workbench.worktree_cleanup") is True
                ),
                project_folder=project_service.place_for,
                admit_adopt=project_service.admit_adopt,
                has_transcripts=transcripts_in(
                    lambda: (config.claude_home, *(accounts.extra_homes if accounts else ()))
                ),
            )
            worktree_ready = WorktreeReady(
                manager.app_state.store, workspaces, code_git, check_runner
            )
            outside_service = OutsideService(
                manager.app_state.store,
                workspaces,
                code_git,
                admit_adopt=admitting(project_service.admit_adopt),
                pr_index=pull_index.run,
            )
            # The Bot-copy spawn hook: makes a card's copy when its Start claims it (`make_card`)
            # and rechecks a bound copy before every spawn, with this one worktree service.
            bot_code = BotCode(
                manager.app_state.store,
                workspaces,
                session_roots,
                profiles,
                BotThreadService(manager.app_state.store, workspaces),
                actor=manager.get,
                area=worktree_area(config.data_dir),
                worktrees=worktree_service,
                copy_held=manager.code_copy_held_by,
            )
            manager.bind_bot_code(bot_code.resolve)
            # The spawn check (`SessionRoots.resolve`, at every spawn) decides where a session
            # runs; the session-roots POST only records the user's choice.
            routes.extend(
                root_routes(
                    session_roots,
                    worktree_service,
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                    describe=bot_code.describe,
                    git_settings=GitSettings(
                        workspaces,
                        manager.app_state.store,
                        code_git,
                        coordinator,
                        resolve_root,
                        admission_lock=admission_lock,
                    ),
                    # As a spawn admits (`SessionManager`'s `admit`): one more live session.
                    can_start=lambda: len(manager.live()) < manager.max_live(),
                    outside=outside_service,
                    origin_of=worktree_origins(manager.app_state.store),
                    ready=worktree_ready,
                    card_of=worktree_cards(manager.app_state.store),
                    place=project_service.place_for,
                    require_space=project_service.require_space,
                )
            )
            review = CodeReview(manager.app_state.store, code_git)
            # Trust first, as the review route (`checkout`), before any Git call or `gh` run.
            routes.extend(issue_routes(issue_reader, authorized=authorized, origins=origins))
            # The issue reader's `gh`, so issue and pull request reads share one run limit.
            pull_reader = PullReader(issue_reader.gh)
            routes.extend(pull_routes(pull_reader, authorized=authorized, origins=origins))
            # The owner's pull request writes: the window's token only, the same `gh` run limit
            # as the reads, and a merge's cleanup through this one worktree service.
            pull_actions = PullActions(
                issue_reader.gh,
                pull_reader,
                manager.app_state.store,
                code_git,
                resolve_root,
                finish=worktree_service.finish_merged,
            )
            routes.extend(
                pr_action_routes(
                    pull_actions,
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                )
            )
            # Storage: the sizes the lifespan's task measures, the reply over them (a chat's
            # `viki-agent storage show` reads the same one), and the owner's reclaim, a window
            # gate like the pull request writes. A reclaim measures again at once.
            places = project_service

            def admitted_home() -> Path | None:
                try:
                    return places.work_home()
                except ProjectError, WorkspaceError, ProtectionError, StateError, OSError:
                    return None

            def budget_gb() -> int | None:
                if settings is None:
                    return None
                try:
                    effective = settings.read()
                except SettingsError, StateError:
                    return None
                if effective.document.read_only:
                    return None
                value = effective.effective.get("code.storage_budget_gb")
                return value if isinstance(value, int) and not isinstance(value, bool) else None

            sizes = StorageSizes(
                manager.app_state.store, work_home=admitted_home, session_temp=session_temp_root
            )
            storage_sizes = sizes
            storage_report = StorageReport(
                sizes, manager.app_state.store, work_home=admitted_home, budget_gb=budget_gb
            )
            routes.extend(
                storage_routes(
                    storage_report,
                    Reclaimer(
                        worktree_service, code_git, reclaimed=lambda: sizes.nudge(force=True)
                    ),
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                )
            )

            def turn_running(session_id: str) -> bool:
                """A turn runs, or agents it started still write in the folder after it."""
                actor = manager.get(session_id)
                return actor is not None and (actor.busy or actor.agents > 0)

            code_health = CodeHealth(manager.app_state.store, code_git)
            code_update = CodeUpdate(
                code_git,
                manager.app_state.store,
                coordinator,
                resolve_root,
                busy=turn_running,
            )
            code_integration = CodeIntegration(
                code_git,
                manager.app_state.store,
                coordinator,
                resolve_root,
                busy=turn_running,
            )
            # Every route resolves trust first (`CodeGit.repository`), before any Git call.
            routes.extend(
                integration_routes(
                    review,
                    CodeCommitter(
                        review,
                        code_git,
                        manager.app_state.store,
                        coordinator,
                        resolve_root,
                        busy=turn_running,
                    ),
                    code_integration,
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                    sync=(code_health, code_update),
                )
            )
            if card_watch is not None:

                def actor_live(session_id: str) -> bool:
                    """Memory only, never the store: Start's release asks it inside the store's
                    write transaction. A driver in a Bot code copy still closing counts too."""
                    actor = manager.get(session_id)
                    return (actor is not None and actor.live) or manager.code_copy_held_by(
                        session_id
                    )

                async def interrupt_card(session_id: str) -> bool:
                    """Stop a card session's work: interrupt its running turn, then close the chat
                    when an agent or a background command still runs, which would go on and wake
                    it. Whether it stopped any: a missing or idle session is left alone, and a
                    failure is logged."""
                    actor = manager.get(session_id)
                    if actor is None:
                        return False
                    stopped = False
                    if actor.busy:
                        try:
                            await actor.interrupt()
                            stopped = True
                        except Exception as exc:
                            logger.warning("card chat interrupt failed: %s", type(exc).__name__)
                    if actor.background:
                        try:
                            await manager.close(session_id)
                            stopped = True
                        except Exception as exc:
                            stopped = False
                            logger.warning("card chat close failed: %s", type(exc).__name__)
                    return stopped

                # The owner's Kanban code-card writes, window gates like the pull request writes:
                # Start and Release of the card's Bot copy, and Publish through the same push and
                # the same pull request writes as the window's own. Its automatic Starts' hold
                # (Decision's `starts_held`) is bound below, before any route serves.
                card_line = CardLine(
                    manager.app_state.store,
                    workspaces,
                    reader,
                    bot_code,
                    card_watch,
                    live=actor_live,
                    copies_released=copies_released,
                    now=lambda: stamp(clock.wall()),
                    settings=settings,
                    interrupt=interrupt_card,
                )
                if profile_launch is not None:
                    # Start and its dry run refuse a Bot whose profile can't start a chat, by
                    # the code the Bots list shows.
                    card_launches = profile_launch

                    def launch_code(bot_id: str) -> str | None:
                        refusal = card_launches.launch_check(bot_id, card=True)
                        return None if refusal is None else refusal["code"]

                    card_line.bind_launch(launch_code)

                def landing_policy(vault_id: str, folder_id: str) -> LandingPolicy:
                    if (
                        team_runner is not None and team_runner.closing
                    ) or workspaces.resolve_active().workspace.workspace_id != vault_id:
                        raise CodeError("auto_held")
                    if settings is None or card_line is None:
                        raise CodeError("auto_off")
                    card_line.require_landing(folder_id)
                    document = settings.read()
                    if document.document.read_only:
                        raise CodeError("auto_off")
                    picks = codex_bots(document.effective["bots.codex"])
                    with manager.app_state.store._connection() as connection:
                        if picks is None or unchecked_codex(connection, vault_id):
                            raise CodeError("unguarded")
                    policy = proof_commands(document.effective["bots.proof_commands"]).get(
                        folder_id
                    )
                    if policy is None:
                        raise CodeError("no_proof_command")
                    return LandingPolicy(
                        tuple(policy["command"]),
                        policy["timeout_s"],
                        policy["workflows"],
                        generation=decision_engine.stop_alls() if decision_engine else 0,
                    )

                card_publisher = CardPublish(
                    manager.app_state.store,
                    code_git,
                    reader,
                    resolve_root,
                    code_integration,
                    pull_actions,
                    area=worktree_area(config.data_dir),
                    live=actor_live,
                    landing_policy=landing_policy,
                    now=lambda: stamp(clock.wall()),
                    auto_gate=card_line.require_auto,  # the automatic Start's switch and hold
                )
                routes.extend(
                    card_line_routes(
                        card_line,
                        card_publisher,
                        changed=hold_released,
                        authorized=authorized,
                        origins=origins,
                        workers=vault_workers,
                    )
                )
        routes.extend(
            bookmark_routes(
                BookmarkService(manager.app_state, workspaces),
                authorized=authorized,
                origins=origins,
                workers=vault_workers,
            )
        )
        routes.extend(
            decision_routes(
                decisions, authorized=authorized, origins=origins, workers=vault_workers
            )
        )
        routes.extend(
            proposal_routes(
                proposals, authorized=authorized, origins=origins, workers=vault_workers
            )
        )
        if skill_proposals is not None:
            routes.extend(
                skill_proposal_routes(
                    skill_proposals, authorized=authorized, origins=origins, workers=vault_workers
                )
            )
        routes.extend(
            capture_routes(
                captures, suggester, authorized=authorized, origins=origins, workers=vault_workers
            )
        )
        loop_clock = decision_clock or SystemClock()

        def read_decision_settings() -> DecisionSettings:
            return parse_settings(settings.read().effective if settings is not None else {})

        decision_client = (
            decision_model if decision_model is not None else DecisionModel(TypeSafeHttp())
        )
        decision_agenda = DecisionAgenda(manager.app_state.store)
        decision_keys = DecisionKeyStore(manager.app_state.store, now=loop_clock.wall)
        decision_presence = PresenceTracker(monotonic=loop_clock.monotonic)
        look_roots = session_roots

        async def look_root(session_id: str, workspace_id: str) -> bool:
            # A Look chat runs only in a code folder the user trusted; an untrusted, moved or
            # unreadable one is a refusal the mission reports, not an error.
            try:
                await look_roots.prepare(session_id, workspace_id, None)
            except RootError, StateError:
                return False
            return True

        decision_missions = MissionService(
            manager.app_state.store,
            manager,
            read_decision_settings,
            wall=loop_clock.wall,
            roots=look_root,
            reader=reader,
        )
        vault_look = (
            VaultLookReader(
                PublicationJournal(manager.app_state.store),
                OperationJournal(manager.app_state.store),
                recovery,
                manager.app_state.store,
                reader,
            )
            if recovery is not None
            else None
        )
        # On the presence tracker's clock, so "opened since it finished" compares one clock.
        decision_watch = ChatWatch(monotonic=loop_clock.monotonic)
        # The picture's other reads: git health, a folder's pull requests through a `gh` slot it
        # never waits for (a busy `gh` is tried again on a later pass), the waiting cards' bodies
        # in the vault and the open terminals.
        pulls_now = pull_reader
        card_memo = CardReads(
            lambda ws, ref: reader.read(ws, ref).source,
            lambda ws, ref, source: recorded_verdict(manager.app_state.store, ws, ref, source),
        )
        decision_sight = Sight(
            health=code_health.read if code_health is not None else None,
            pulls=(lambda ws: pulls_now.project(ws, wait=0.0)) if pulls_now is not None else None,
            cards=card_memo,
            terminals=terminals.rows,
        )

        def idea_run_ended() -> None:
            if decision_engine is not None:
                decision_engine.wake("mission")

        # Decision's idea runs: one contained read-only run at a time in its own empty folder
        # under the data folder; the engine decides when one may start, and its end wakes it.
        idea_runs = IdeaRuns(manager, decision_store, config.data_dir, wake=idea_run_ended)
        decision_engine = DecisionLoopEngine(
            decision_store,
            decision_agenda,
            decision_keys,
            decision_client,
            decision_missions,
            decision_presence,
            read_decision_settings,
            functools.partial(
                detectors.gather,
                workspaces,
                reader,
                decisions,
                catalog=native_inspector.inspect if native_inspector is not None else None,
                look=vault_look.read if vault_look is not None else None,
                decision_notes=DecisionNotesReader(reader).read,
            ),
            detectors.detect,
            clock=loop_clock,
            attended=attended,
            plan_reading=plan_reading,
            seats=seat_host,
            looks=AppLookReader(
                manager, commands.service, messaging=lambda: messaging_runtime.status()
            ),
            code=CodeLookReader(workspaces, code_git),
            checks=check_host,
            inbox=inbox_host,
            chats=decision_watch,
            worktrees=(
                lambda: links_of(
                    worktree_service.views()[0],
                    manager.app_state.store.list_session_roots(256)[0],
                )
            )
            if worktree_service is not None
            else None,
            sight=decision_sight,
            ideas=idea_runs,
        )
        wake_decision = functools.partial(decision_engine.wake, "change")
        decision_watch.bind_wake(wake_decision)
        tasks.bind_cards(wake_decision)

        card_engine = decision_engine

        def card_held(workspace_id: str | None, bot_id: str | None) -> bool:
            return bool(card_watch and card_watch.resolving_stop()) or card_engine.starts_held(
                workspace_id, bot_id, probe=first_card(workspace_id, bot_id)
            )

        if card_line is not None:
            # Automatic starts wait out Stop all and the plan pause.
            card_line.bind_hold(card_held, decision_engine.stop_alls, decision_engine.landing_held)
            if bots is not None:
                bots.bind_auto_cards(card_line.auto_cards)
                if card_publisher is not None:  # and the cards published by themselves
                    bots.bind_published_cards(card_publisher.published_cards)
        if (
            card_line is not None
            and card_publisher is not None
            and card_watch is not None
            and bots is not None
            and settings is not None
            and profile_launch is not None
        ):
            watch, team_line = card_watch, card_line
            manager.bind_retain(
                lambda sid: team_line.completing(sid) or watch.retained(sid),
                between=lambda: watch.draining() or bool(team_runner and team_runner.retaining()),
            )
            team_bots, team_engine, publisher = bots, card_engine, card_publisher
            card_drafts = DraftService(manager.app_state, vault)

            async def recover_silent() -> None:
                for session_id in watch.stalled():
                    await manager.close(
                        session_id,
                        reason="stalled",
                        current=lambda sid=session_id: sid in watch.stalled(),
                    )

            async def finish_card(vault_id: str, run: str, ref: str, number: int) -> bool:
                # The author's main chat survives disposal of the merged checkout.
                # A deterministic outbox id prevents a duplicate send after a restart.
                text = card_prompts.merged(ref, number)

                def charge(receipt: CommandRecord) -> bool:
                    # Acceptance snapshots the text, including in the crash
                    # recovery path. The draft revision no longer owns the send.
                    if receipt.turn_input == TurnInput(text):
                        clear_prompt(card_drafts, receipt.session_id, receipt.draft_revision)
                    at = receipt.created_at
                    with manager.app_state.store._connection(write=True) as db:
                        return (
                            db.execute(
                                "UPDATE card_runs SET completion_at=? WHERE run_id=? AND "
                                "workspace_id=? AND (completion_at IS NULL OR completion_at<?)",
                                (at, run, vault_id, at),
                            ).rowcount
                            == 1
                        )

                command_id = ""
                attempt = 0
                for attempt in range(1, card_runs.MAX_CLOSINGS + 1):
                    command_id = card_runs.completion_id(run, attempt)
                    try:
                        previous = await commands.get(command_id)
                    except CommandError as error:
                        if error.code != "not_found":
                            raise
                        break
                    # Repair the narrow crash window after durable acceptance.
                    charged = await storage_call(lambda sent=previous: charge(sent))
                    if charged or team_line.finishing(command_id):
                        return False
                else:
                    return False
                again = attempt > 1  # its first message already spent this run's stamp

                def author() -> dict[str, Any] | None:
                    with manager.app_state.store._connection() as db:
                        row = db.execute(
                            "SELECT a.bot_id FROM card_runs a JOIN card_runs r "
                            "ON a.workspace_id=r.workspace_id AND a.card_key=r.card_key "
                            "WHERE r.run_id=? AND r.workspace_id=? AND r.ref=? AND a.rowid<r.rowid "
                            f"AND {card_runs.AUTHOR_SQL} ORDER BY a.rowid DESC LIMIT 1",
                            (run, vault_id, ref),
                        ).fetchone()
                    if row is None:
                        raise AuthorGone
                    try:
                        return team_bots.get(row[0])
                    except BotError as error:
                        if error.code == "not_found":
                            raise AuthorGone from None
                        raise

                if not await asyncio.to_thread(
                    publisher.can_finish, vault_id, run, ref, number, accepted=again
                ):
                    return False
                bot = await asyncio.to_thread(author)
                if (
                    not bot
                    or bot_chat_busy(bot["chat_session_id"])
                    or await asyncio.to_thread(card_held, None, bot["bot_id"])
                ):
                    return False
                session = bot["chat_session_id"]
                draft = await asyncio.to_thread(card_drafts.get, session)
                if draft.attachments or draft.parts or (draft.text and draft.text != text):
                    return False
                count = team_engine.stop_alls()
                prepared = await prepare_bot_chat(bot, completion=True)

                def available(accepted: bool = False) -> bool:
                    return (
                        not card_held(None, bot["bot_id"])
                        and workspaces.resolve_active().workspace.workspace_id == vault_id
                        and publisher.can_finish(
                            vault_id, run, ref, number, accepted=accepted or again
                        )
                        and team_engine.stop_alls() == count
                    )

                if not await asyncio.to_thread(available):
                    return False
                # Recover a saved but unsubmitted finish request after a restart.
                saved = (
                    draft
                    if draft.text
                    else await asyncio.to_thread(
                        card_drafts.save, session, draft.revision, TurnInput(text)
                    )
                )

                async def withdraw() -> None:
                    if not draft.text:
                        with contextlib.suppress(DraftError):
                            await asyncio.to_thread(
                                clear_prompt, card_drafts, session, saved.revision
                            )

                if not await asyncio.to_thread(available):
                    await withdraw()
                    return False

                def admitted() -> bool:
                    # Runs under the actor's send lock. Never steer a busy owner
                    # turn or register it as a completion Stop all can interrupt.
                    return (
                        not bot_admission_closed
                        and not bot_chat_busy(session)
                        and team_engine.stop_alls() == count
                        and team_line.begin_completion(session, command_id, count)
                    )

                def release() -> None:
                    team_line.end_completion(session, command_id)

                try:
                    receipt, created = await commands.submit(
                        CommandInput(command_id, session, prepared["generation"], saved.revision),
                        admitted=admitted,
                        revalidate=available,
                        finished=lambda status: release() if status == "not_dispatched" else None,
                    )
                except CommandDispatchRejected:
                    release()
                    await withdraw()
                    return False
                except Exception:
                    release()
                    raise
                if not created:
                    release()
                await storage_call(lambda: charge(receipt))
                account = await asyncio.to_thread(plan_account, None, bot["bot_id"])
                if account is not None and team_runner is not None:  # its turn brings the reading
                    team_runner.probed.add(account)
                return True

            def team_held(bot_id: str | None) -> bool:
                if bot_id is None:
                    return watch.resolving_stop() or team_engine.landing_held()
                return card_held(None, bot_id)

            team_runner = CardRunner(
                store=manager.app_state.store,
                reader=VaultService(workspaces),
                settings=settings,
                line=card_line,
                publisher=card_publisher,
                active=lambda: workspaces.resolve_active().workspace.workspace_id,
                held=team_held,
                account=lambda bot_id: plan_account(None, bot_id),
                stops=team_engine.stop_alls,
                now=clock.wall,
                claim=lambda bot, raw: card_run(bot, raw, automatic=True),
                prepare=prepare_profile,
                drafts=card_drafts,
                commands=commands,
                recover=recover_silent,
                finish=finish_card,
                notify=landing_changed,
            )
        if worktree_service is not None and settings is not None:
            worker_chats = WorkerChats(
                manager.app_state.store,
                workspaces,
                session_roots,
                manager,
                manager.app_state,
                worktree_service,
                settings,
                config.data_dir,
                exists=catalog.exists,
                codex=CodexWorkers(scope, codex_worker_ready, _attach_codex)
                if codex_enabled
                else None,
                claude_homes=claude_homes,
                account_of=account_of,
                copies=review_folders,
            )
        decision_workers: DecisionWorkers | None = None
        if worker_chats is not None and worktree_service is not None and settings is not None:
            # A worker's start and send wait out Stop all and the plan pause, as a card's
            # automatic Start does, and Decision lists and stops the running workers.
            worker_chats.bind_hold(
                decision_engine.starts_held,
                decision_engine.stop_alls,
                plan_of,
            )
            worker_settings = settings
            engine = decision_engine

            def hand_over_setting() -> str:
                return str(worker_settings.read().effective["chat.worker_mode"])

            def asking_chat(session_id: str) -> AskingChat | None:
                actor = manager.get(session_id)
                if actor is None or actor.closed:
                    return None
                return AskingChat(
                    agent=actor.provider,
                    generation=actor.generation,
                    live=actor.live,
                    busy=actor.busy,
                    waiting=actor.waiting,
                    interrupts=actor.interrupts,
                    mode=actor.mode,
                    send=actor.send,
                    interrupt=actor.interrupt,
                    tools=actor.has_app_tools,
                )

            returns = HandoverReturns(
                chat=asking_chat,
                # The chat's last reply ended well, so a plan never reported is not at its limit.
                held=lambda session_id, plan: (
                    hand_over_setting() == "off"
                    or engine.starts_held(
                        plan=plan and plan_of(session_id) is not None,
                        reading=functools.partial(plan_of, session_id),
                    )
                ),
                stops=engine.stop_alls,
                attended=attended,
            )
            decision_workers = DecisionWorkers(worker_chats, worktree_service, returns)
            handovers = Handovers(manager.app_state.store, worker_chats, last_message, returns)
            commands.bind_handovers(handovers)
            agents: dict[events.AgentProvider, AgentCheck] = {"claude": claude_facts}
            if codex_enabled and codex_login is not None:
                agents["codex"] = functools.partial(codex_facts, codex_login)

            async def chats_to_message() -> list[Chat]:
                listing, whole = await listed_sessions()
                if not whole or listing.state == "error":
                    # A row that does not say it is a Bot's could be one.
                    raise StateError("busy")
                labels = await run_sync(search_labels.list)
                workers = await run_sync(worker_sessions, manager.app_state.store)

                def state(session_id: str) -> ChatState:
                    actor = manager.get(session_id)
                    if actor is None or actor.closed:
                        return "closed"
                    return "at work" if actor.busy else "idle"

                return chats_of(listing.sessions, labels, workers, state)

            async def chat_to_message(chat: Chat) -> SessionActor:
                return await _actor_for(chat.session_id, start_if_new=False, existing_only=True)

            async def went_on(chat: Chat) -> bool:
                return await run_sync(chat_parts.left, chat.session_id)

            message_tools = MessageTools(chats_to_message, chat_to_message, went_on)
            manager.bind_app_tools(
                JoinedTools(HandoverTools(handovers, agents, hand_over_setting), message_tools)
            )
            routes.extend(
                handover_routes(
                    handovers,
                    manager.app_state.store,
                    authorized=authorized,
                    origins=origins,
                    workers=conversation_workers,
                )
            )
        routes.extend(
            decision_loop_routes(
                DecisionLoopService(
                    workspaces,
                    decision_engine,
                    decision_store,
                    decision_agenda,
                    DecisionLoopStats(manager.app_state.store),
                    decision_keys,
                    decision_missions,
                    decision_presence,
                    read_decision_settings,
                    now=loop_clock.wall,
                    plan_reading=plan_reading,
                    seats=seat_host,
                    checks=check_host,
                    inbox=inbox_host,
                    cards=card_line,
                    workers=decision_workers,
                    ideas=idea_runs,
                ),
                authorized=authorized,
                origins=origins,
                workers=vault_workers,
            )
        )
        if publications is not None and lifecycle is not None and recovery is not None:
            # A note save waits for the lease as long as every other vault writer does.
            routes.extend(
                vault_write_routes(
                    publications,
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                    lease_wait_s=VAULT_LEASE_WAIT_S,
                )
            )
            routes.extend(
                code_save_routes(
                    CodeSaver(workspaces, publications),
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                )
            )
            routes.extend(
                vault_ops_routes(
                    lifecycle,
                    recovery,
                    publications,
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                    lease_wait_s=VAULT_LEASE_WAIT_S,
                )
            )
        if (
            publications is not None
            and coordinator is not None
            and resolve_root is not None
            and denied_roots is not None
        ):

            @contextlib.asynccontextmanager
            async def backup_lease(workspace: Workspace) -> AsyncIterator[object]:
                # A backup copies a whole vault, so in a vault a save, an operation, a keep
                # or a memory write can reach it holds the whole root (no refs) on the shared
                # coordinator, with the same deadline, and no note changes mid-copy. Every one of
                # those writers passes the same stored gate and resolver, so a vault the gate
                # does not admit, or the resolver refuses `ordinary_workspace_required` (one
                # sharing identity with a protected vault), takes no app write: there is nothing
                # to wait for, and it is copied unleased under every policy. Any other
                # refusal, `workspace_changed` or the lease's `vault_locked`, is the backup's.
                root = None
                if admits_note_writes(workspace):
                    try:
                        root = await asyncio.to_thread(
                            resolve_root,
                            workspace.workspace_id,
                            workspace.policy_revision,
                            workspace.root.physical_id,
                        )
                    except MutationError as exc:
                        if exc.code != "ordinary_workspace_required":
                            raise
                if root is None:
                    yield None
                    return
                async with coordinator.lease(root, (), wait_s=VAULT_LEASE_WAIT_S) as lease:
                    yield lease

            memories = MemoryService(
                workspaces,
                manager.app_state.store,
                reader,
                publications,
                proposals,
                lease_wait_s=VAULT_LEASE_WAIT_S,
            )
            if bots is not None:
                bot_learning = BotLearning(
                    manager.app_state.store,
                    workspaces,
                    bots,
                    memories,
                    reader,
                    config.data_dir,
                    tasks=learning_tasks,
                    app_records=app_records(
                        workspaces, manager.app_state.store, config.data_dir, proposals
                    ),
                    now=clock.wall,
                    claude_homes=claude_homes,
                )
                bot_learning.skills = skill_proposals
                learning_runner = LearningRunner(
                    manager, bot_learning, catalog.paths_for, tasks=learning_tasks
                )
                bind_bot_learning(bot_learning, learning_runner)
            routes.extend(
                vault_knowledge_routes(
                    VaultAttachmentService(
                        workspaces,
                        assets,
                        publications,
                        resolve_root,
                        coordinator,
                        lease_wait_s=VAULT_LEASE_WAIT_S,
                    ),
                    memories,
                    VaultBackupService(
                        workspaces,
                        lease=backup_lease,
                        denied_roots=denied_roots,
                        app_version=app_version,
                    ),
                    BackupRestoreService(workspaces, denied_roots=denied_roots),
                    authorized=authorized,
                    origins=origins,
                    workers=vault_workers,
                )
            )
    if workspaces is not None and bootstrap is not None:
        routes.extend(
            workspace_routes(
                workspaces,
                bootstrap,
                authorized=authorized,
                origins=origins,
                workers=workspace_workers,
                # The dialog belongs to the app window the user is in, when one is open.
                pick=lambda title, multiple: folder_dialog.pick(
                    title,
                    multiple,
                    folder_dialog.owner_window(windows.holds() if windows is not None else ()),
                ),
                picker_status=folder_dialog.status,
                switch_vault=switch_vault,
                switch_busy=lambda: (
                    windows is None
                    or windows.admitted_count != 1
                    or any(
                        actor.busy or actor.waiting or actor.background for actor in manager.live()
                    )
                    or bool(background or command_workers or draft_workers or approval_workers)
                    or bool(window_workers or data_workers or settings_workers)
                    or any(_makes_folder(worker) for worker in vault_workers)
                    or (terminals is not None and terminals.has_live_work())
                    or (previews is not None and previews.has_live_work())
                    or (check_runner is not None and check_runner.has_live_work())
                ),
            )
        )
    if checks is not None and readiness is not None and diagnostics_document is not None:
        routes.extend(
            diagnostics_routes(
                checks,
                capabilities=capabilities,
                document=diagnostics_document,
                authorized=authorized,
                origins=origins,
                workers=diagnostics_workers,
            )
        )
    if readiness is not None:
        ready = readiness  # the narrowed type, for the lambda
        # The sign-in console starts the CLI, so each click asks the spawn predicate before it does.
        routes.extend(
            provider_login_routes(
                cli=lambda: config.cli if ready.may_spawn() else None,
                authorized=authorized,
                origins=origins,
                workers=diagnostics_workers,
                accounts=accounts,
            )
        )
    if data is not None:
        routes.extend(
            data_routes(
                *data,
                authorized=authorized,
                origins=origins,
                workers=data_workers,
                copies_released=copies_released,
            )
        )
    routes.extend(
        voice_routes(
            voice,
            authorized=authorized,
            origins=origins,
            workers=voice_workers,
            authenticate=_authenticate,
            voicebox=voicebox,
            pack=pack,
            setup=setup,
            opener=opener,
        )
    )

    def invalidate_messaging_root() -> None:
        messaging_runtime.invalidate("mattermost")
        messaging_runtime.invalidate("slack")
        messaging_runtime.invalidate("discord")

    def pinned_root() -> Path:
        raise StartError("bad_request", "The startup vault is unavailable. Restart VIKI Agent.")

    async def create_bot_actor() -> SessionActor:
        invalidate_messaging_root()
        raise StartError("bad_request", "The startup vault is unavailable. Restart VIKI Agent.")

    root_available = False
    if workspaces is not None:
        spaces = workspaces
        captured = spaces.resolve_active().workspace

        def pinned_root() -> Path:
            try:
                if vault != Path(captured.root.display):
                    raise WorkspaceError("root_unavailable")
                current = (
                    spaces.get(captured.workspace_id, kind=None)
                    if captured.persistent
                    else captured
                )
                if (
                    current.kind != captured.kind
                    or current.policy != captured.policy
                    or current.policy_revision != captured.policy_revision
                    or current.revision != captured.revision
                    or current.root != captured.root
                ):
                    raise WorkspaceError("root_unavailable")
                if captured.kind == "scratch":
                    check_file(vault / ".mattermost-root-check")
                    info = vault.stat()
                    if (
                        not vault.is_dir()
                        or f"{info.st_dev}:{info.st_ino}" != captured.root.physical_id
                    ):
                        raise WorkspaceError("root_unavailable")
                elif spaces.current_root(current) != captured.root:
                    raise WorkspaceError("root_unavailable")
                return vault
            except WorkspaceError, StateError, OSError:
                raise StartError(
                    "bad_request", "The startup vault is unavailable. Restart VIKI Agent."
                ) from None

        async def resolve_bot_root(session_id: str) -> Path:
            try:
                return await asyncio.to_thread(pinned_root)
            except StartError:
                # The root guard reads in a worker; authority is revoked here on the event loop.
                invalidate_messaging_root()
                raise

        async def create_bot_actor() -> SessionActor:
            session_id = str(uuid.uuid4())
            try:
                await asyncio.to_thread(pinned_root)
                # auto lets Claude Code's classifier review actions instead of DM cards; requests
                # it still makes reach the DM, and where auto is unavailable Claude Code starts in
                # Manual.
                await asyncio.to_thread(
                    manager.app_state.remember, session_id, new_session=True, mode="auto"
                )
                await resolve_bot_root(session_id)
                return manager.create(session_id, root_resolver=resolve_bot_root)
            except BaseException as error:
                if isinstance(error, StartError):
                    invalidate_messaging_root()
                await _finish_cleanup(manager.close(session_id))
                raise

        try:
            pinned_root()
        except StartError:
            pass
        else:
            bridge_workspace_id = captured.workspace_id
            root_available = True

    def require_messaging_root() -> None:
        try:
            pinned_root()
        except StartError:
            invalidate_messaging_root()
            raise

    def bridge_factory(provider_config: MessagingConfig) -> BridgeFactory:
        def make(on_disarm: Callable[[], None]) -> RemoteBot:
            require_messaging_root()
            match provider_config:
                case MattermostConfig():
                    return MattermostBot(
                        provider_config,
                        MattermostHttp(provider_config),
                        manager,
                        approvals,
                        create_actor=create_bot_actor,
                        on_disarm=on_disarm,
                    )
                case SlackConfig():
                    return RemoteBot(
                        SlackChannel(provider_config),
                        manager,
                        approvals,
                        create_actor=create_bot_actor,
                        on_disarm=on_disarm,
                    )
                case DiscordConfig():
                    return RemoteBot(
                        DiscordChannel(provider_config),
                        manager,
                        approvals,
                        create_actor=create_bot_actor,
                        on_disarm=on_disarm,
                    )

        return make

    messaging_settings = MessagingConfigStore(manager.app_state.store)

    def load_saved(provider: Provider) -> Saved | None:
        try:
            return messaging_settings.load(provider)
        except MessagingStoreError as error:
            logger.warning("%s saved settings unavailable (%s)", provider, error.code)
            return None

    saved: dict[Provider, Saved | None] = {
        provider: load_saved(provider) for provider in ("mattermost", "slack", "discord")
    }
    factories = {
        provider: bridge_factory(entry.config) if entry is not None else None
        for provider, entry in saved.items()
    }

    async def remember(provider: Provider, on: bool) -> None:
        """Store the startup workspace on Enable and clear it on Disable."""
        if on and bridge_workspace_id is None:
            raise RuntimeError("no_startup_workspace")
        await asyncio.to_thread(
            messaging_settings.remember, provider, bridge_workspace_id if on else None
        )

    def reconnected(provider: Provider, task: asyncio.Task[Any]) -> None:
        messaging_workers.discard(task)
        error = None if task.cancelled() else task.exception()
        if isinstance(error, MessagingError):
            logger.warning("%s reconnect unavailable (%s)", provider, error.code)

    def reconnect_saved() -> None:
        """A bot saved as on in this startup workspace reconnects through the normal Enable
        path; startup does not await it, and a refusal leaves the saved flag as it was."""
        for provider, entry in saved.items():
            if (
                entry is not None
                and bridge_workspace_id is not None
                and entry.enabled_workspace == bridge_workspace_id
            ):
                task = asyncio.create_task(messaging_runtime.set_enabled(provider, True))
                messaging_workers.add(task)
                task.add_done_callback(functools.partial(reconnected, provider))

    def cooldown_until(provider: Provider, bot: RemoteBot) -> float:
        if provider == "mattermost":
            return getattr(getattr(bot, "http", None), "cooldown_until", 0.0)
        if provider == "slack" and isinstance(bot.channel, SlackChannel):
            return bot.channel.http.cooldown_until
        if provider == "discord" and isinstance(bot.channel, DiscordChannel):
            return bot.channel.http.cooldown_until
        raise ValueError("invalid_messaging_channel")

    messaging_runtime = MessagingRuntime(
        mattermost=factories["mattermost"],
        slack=factories["slack"],
        discord=factories["discord"],
        revoke_mattermost=bot_runtime.revoke_all if bot_runtime is not None else lambda: None,
        cooldown_until=cooldown_until,
        remember=remember,
    )
    if not root_available:
        invalidate_messaging_root()

    decision_watch_failed = False  # its one log line per launch is written

    def observe(actor: SessionActor, envelope: Envelope) -> None:
        """The manager's one observer: every envelope goes to the messaging runtime first, then
        to Decision's chat watch, Bot learning, the card-run watch, the card line, the card
        publisher and the handovers, and a turn's end schedules a Bot usage capture of its
        chat, even when the runtime or the chat watch raised."""
        nonlocal decision_watch_failed
        try:
            messaging_runtime.observe(actor, envelope)
        finally:
            if decision_watch is not None:
                try:
                    decision_watch.observe(actor.session_id, actor.own_run, envelope)
                except Exception:
                    if not decision_watch_failed:  # the code only: no envelope content
                        decision_watch_failed = True
                        logger.warning("decision chat watch failed")
            if bot_learning is not None:
                bot_learning.observe(actor.session_id, envelope)
            if card_watch is not None:
                card_watch.observe(actor.session_id, envelope)
            if card_line is not None:  # a Stop all since a self-started card was admitted
                card_line.observe(actor.session_id, envelope)
            if handovers is not None:
                handovers.observe(actor.session_id, envelope, closing=actor.closed)
            if review_folders is not None and envelope["type"] == "session.closed":
                review_folders.closed(actor.session_id)
            if schedule_capture is not None and envelope["type"] == "turn.done":
                schedule_capture(actor.session_id)

    manager.bind_settle(messaging_runtime.disarm_all)
    manager.bind_observer(observe)
    routes.extend(
        messaging_routes(
            runtime=messaging_runtime,
            authorized=authorized,
            origins=origins,
            workers=messaging_workers,
        )
    )
    routes.extend(
        messaging_settings_routes(
            runtime=messaging_runtime,
            authorized=authorized,
            origins=origins,
            workers=messaging_workers,
            settings=messaging_settings,
            factory_for=bridge_factory,
        )
    )
    if static_dir is not None:
        routes.append(Mount("/", app=StaticFiles(directory=static_dir, html=True), name="static"))

    app = Starlette(
        routes=routes,
        middleware=[Middleware(SecurityMiddleware, dev=dev)],
        exception_handlers={Exception: _server_error},
        lifespan=lifespan,
    )
    app.state.commands = commands
    app.state.routines = routines
    app.state.routine_tasks = tasks
    app.state.bots = bots
    app.state.bot_runtime = bot_runtime
    app.state.messaging_runtime = messaging_runtime
    app.state.scheduler = scheduler
    app.state.approvals = approvals
    app.state.voice = voice
    # The lifespan's own stop runs only after the server has drained its connections;
    # `magpie.stop()` awaits nothing, so a stop that begins earlier can call it here.
    app.state.magpie = magpie
    return app


def create_recovery_app(
    *,
    config: Config,
    token: str,
    readiness: Readiness,
    checks: ProviderChecks,
    diagnostics_document: Callable[[], dict[str, object]],
    static_dir: Path | None,
    dev: bool = False,
    windows: WindowManager | None = None,
    storage_refusal: str = "recovery_required",
) -> Starlette:
    """The read-only shell served when the app store cannot be opened.

    A damaged or newer store is not an empty first run and never starts a session, so this app
    has no manager, catalog or socket; it serves the built frontend when supplied and exposes
    readiness and diagnostics routes. Writing that
    document out is an export, and an export needs the store this app could not open.
    `app.mode` is "recovery", which is how the shell knows to say so, and `storage_refusal` is
    the StateError code that refused the store, which is how it knows what to say.
    """
    workers: set[asyncio.Task[Any]] = set()

    def capabilities() -> Capabilities:
        return readiness.capabilities(
            None,
            storage_readiness(None, config.data_dir, refusal=storage_refusal),
            mode="recovery",
        )

    @contextlib.asynccontextmanager
    async def lifespan(_app: Starlette):
        if windows is not None:
            await windows.start()
        try:
            yield
        finally:
            if windows is not None:
                await windows.stop()
            if workers:
                await asyncio.gather(*workers, return_exceptions=True)

    routes: list[BaseRoute] = [
        *diagnostics_routes(
            checks,
            capabilities=capabilities,
            document=diagnostics_document,
            authorized=lambda request: _bearer_ok(request, token),
            origins=ORIGINS | (DEV_ORIGINS if dev else frozenset()),
            workers=workers,
        ),
    ]
    if static_dir is not None:
        routes.append(
            Mount(
                "/",
                routes=[Route("/{path:path}", StaticFiles(directory=static_dir, html=True))],
                name="static",
            )
        )
    return Starlette(
        routes=routes,
        middleware=[Middleware(SecurityMiddleware, dev=dev)],
        exception_handlers={Exception: _server_error},
        lifespan=lifespan,
    )
