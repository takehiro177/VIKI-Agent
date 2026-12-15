"""One local MCP tool for journalled note saves in an ordinary Codex vault chat."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from anyio.to_thread import run_sync
from starlette.requests import ClientDisconnect, Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response, unique_object
from viki_agent.domain import Workspace
from viki_agent.events import (
    Event,
    PermissionRequested,
    RequestAnswered,
    RequestCancelled,
    VaultEditPreview,
)
from viki_agent.storage import StateError
from viki_agent.vaults.vault import VaultError, VaultService
from viki_agent.vaults.vault_mutation import MAX_PUBLICATION_BYTES, MutationError, note_ref
from viki_agent.vaults.vault_publication import (
    REQUEST_LEASE_WAIT_S,
    PublicationError,
    VaultPublicationService,
)
from viki_agent.vaults.workspace_mutation import admits_note_writes
from viki_agent.workspaces import WorkspaceError, WorkspaceService

SERVER_NAME = "viki_vault"
TOOL_NAME = "edit_note"
VAULT_MODES = ("auto", "acceptEdits", "default", "plan")
PATH = "/api/codex/vault-mcp"
MAX_EDIT_BYTES = 32 << 10
STARTUP_TIMEOUT_S = 5
APPROVAL_TIMEOUT_S = 240
_MAX_BODY_BYTES = 12 * MAX_EDIT_BYTES + 8192
_PROTOCOL_VERSIONS = ("2025-03-26", "2025-06-18", "2025-11-25")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_UNCONFIRMED_SAVE = "VIKI could not confirm the save. Check the note before trying again."
_TOOL = {
    "name": TOOL_NAME,
    "description": (
        "Save one Markdown note in the current VIKI vault. "
        "To edit an existing note, read it first and give the exact text to replace. "
        "To create a note or a Markdown project skill under .agents/skills/, set old_text "
        "to null and give the entire new file. A create may add missing parent folders. "
        "Use this tool for vault writes. VIKI handles review when needed. Check the result."
    ),
    "inputSchema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["ref", "old_text", "new_text"],
        "properties": {
            "ref": {"type": "string", "description": "Exact vault-relative Markdown path."},
            "old_text": {
                "type": ["string", "null"],
                "description": "Exact text occurring once in the note, or null for create-only.",
            },
            "new_text": {"type": "string", "description": "Replacement or new file content."},
        },
    },
}
_log = logging.getLogger(__name__)


class _Refused(Exception):
    """A fixed or publication-specific message safe to send to Codex."""


@dataclass(frozen=True)
class _Edit:
    ref: str
    preview: VaultEditPreview
    content: bytes
    expected_sha256: str | None

    def needs_review(self) -> bool:
        # Installing instructions for future turns or changing memory deserves a review even
        # in Auto. The publication service independently denies excluded names and Bot memory.
        parts = self.ref.casefold().split("/")
        return (
            any(part.startswith(".") for part in parts)
            or parts[-1] == "skill.md"
            or parts[0] == "memory"
            or parts[:2] == ["system", "memory"]
        )


@dataclass
class _Approval:
    tool_use_id: str
    turn: object
    answer: asyncio.Future[bool | None]


def _result(message: str, *, failed: bool = True) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": message}], "isError": failed}


def _encode_text(value: str) -> bytes:
    try:
        content = value.encode("utf-8")
    except UnicodeError:
        raise _Refused("The edit must contain valid UTF-8 text.") from None
    if len(content) > MAX_EDIT_BYTES or _CONTROL.search(value):
        raise _Refused("Each edit fragment must be at most 32 KiB and contain valid note text.")
    return content


def _prepare(vault: VaultService, workspace_id: str, args: object) -> _Edit:
    if not isinstance(args, dict) or set(args) != {"ref", "old_text", "new_text"}:
        raise _Refused("Supply ref, old_text and new_text.")
    ref, old, new = args["ref"], args["old_text"], args["new_text"]
    if not isinstance(ref, str) or not isinstance(new, str):
        raise _Refused("Supply a Markdown ref, text to save, and exact old text or null.")
    note_ref(ref)
    _encode_text(ref)
    content = _encode_text(new)
    if old is None:
        return _Edit(ref, VaultEditPreview(old_text=None, new_text=new), content, None)
    if not isinstance(old, str) or not old:
        raise _Refused("Supply nonempty exact old text or null.")
    _encode_text(old)
    note = vault.read(workspace_id, ref)
    start = note.source.find(old)
    if start < 0 or note.source.find(old, start + 1) >= 0:
        raise _Refused("The old text must match exactly once. Read the note and narrow the edit.")
    if old == new:
        raise _Refused("The replacement is identical to the old text.")
    content = (note.source[:start] + new + note.source[start + len(old) :]).encode("utf-8")
    if len(content) > MAX_PUBLICATION_BYTES:
        raise _Refused("The edited note would exceed the vault's save size limit.")
    return _Edit(ref, VaultEditPreview(old_text=old, new_text=new), content, note.sha256)


class VaultEditTools:
    def __init__(
        self,
        workspaces: WorkspaceService,
        vault: VaultService,
        publications: VaultPublicationService,
        workers: set[asyncio.Task[Any]],
        *,
        port: int,
    ) -> None:
        self._workspaces = workspaces
        self._vault = vault
        self._publications = publications
        self._workers = workers
        self._connections: dict[str, VaultEditConnection] = {}
        self.url = f"http://127.0.0.1:{port}{PATH}"

    def _workspace(self, cwd: Path) -> Workspace | None:
        active = self._workspaces.resolve_active()
        if active.chat_only or active.cwd != cwd or active.workspace.kind != "vault":
            return None
        current = self._workspaces.get(active.workspace.workspace_id, kind="vault")
        if (
            admits_note_writes(current)
            and current.root == active.workspace.root
            and self._workspaces.current_root(current) == current.root
        ):
            return current
        return None

    async def grant(
        self,
        cwd: Path,
        emit: Callable[[Event], None],
        turn: Callable[[], object | None],
        *,
        mode: str,
    ) -> VaultEditConnection | None:
        if mode not in ("auto", "acceptEdits", "default"):
            return None
        try:
            workspace = await run_sync(self._workspace, cwd)
        except WorkspaceError, StateError, OSError:
            return None
        if workspace is None:
            return None
        token = secrets.token_urlsafe(32)
        connection = VaultEditConnection(
            self, workspace, token, emit, turn, auto=mode in ("auto", "acceptEdits")
        )
        self._connections[token] = connection
        return connection

    async def publish(self, workspace: Workspace, edit: _Edit) -> dict[str, Any]:
        # Once authorized, the journalled save owns its lifetime, as for the editor.
        task = asyncio.create_task(self._publish(workspace, edit))
        self._workers.add(task)
        task.add_done_callback(self._workers.discard)
        return await asyncio.shield(task)

    async def _publish(self, workspace: Workspace, edit: _Edit) -> dict[str, Any]:
        try:
            outcome = await self._publications.save(
                workspace.workspace_id,
                workspace.policy_revision,
                workspace.root.physical_id,
                edit.ref,
                edit.content,
                expected_sha256=edit.expected_sha256,
                create_folders=edit.expected_sha256 is None,
                wait_s=REQUEST_LEASE_WAIT_S,
            )
        except (PublicationError, MutationError) as error:
            if error.code == "recovery_required":
                return _result(_UNCONFIRMED_SAVE)
            return _result(f"VIKI could not save this note ({error.code}).")
        except Exception as error:
            _log.warning("Codex vault save failed (%s)", type(error).__name__)
            return _result(_UNCONFIRMED_SAVE)
        if outcome.status == "saved":
            return _result(f"Saved {edit.ref} in the vault.", failed=False)
        return _result(
            "The note changed or already exists. Read it before requesting another edit."
        )

    def prepare(self, workspace: Workspace, args: object) -> _Edit:
        current = self._workspace(Path(workspace.root.display))
        if (
            current is None
            or current.workspace_id != workspace.workspace_id
            or current.policy_revision != workspace.policy_revision
            or current.root != workspace.root
        ):
            raise _Refused("This chat's vault access changed. Reopen the chat before editing.")
        return _prepare(self._vault, workspace.workspace_id, args)

    def routes(self) -> list[Route]:
        return [Route(PATH, self._mcp, methods=["GET", "POST"])]

    async def _mcp(self, request: Request) -> Response:
        headers = {"Cache-Control": "no-store"}
        if "origin" in request.headers or request.url.query:
            return Response(status_code=403, headers=headers)
        auth = request.headers.getlist("authorization")
        authorization = auth[0] if len(auth) == 1 else ""
        key = authorization.removeprefix("Bearer ")
        connection = self._connections.get(key) if key != authorization else None
        if connection is None:
            return Response(status_code=401, headers=headers)
        if request.method != "POST":
            return Response(status_code=405, headers=headers | {"Allow": "POST"})
        if (
            request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            != "application/json"
            or request.headers.get("content-encoding", "identity").lower() != "identity"
            or request.headers.get("mcp-protocol-version", _PROTOCOL_VERSIONS[0])
            not in _PROTOCOL_VERSIONS
        ):
            return Response(status_code=400, headers=headers)
        try:
            body = bytearray()
            async with asyncio.timeout(5):
                async for chunk in request.stream():
                    if len(body) + len(chunk) > _MAX_BODY_BYTES:
                        return Response(status_code=413, headers=headers)
                    body.extend(chunk)
            message = json.loads(body.decode("utf-8"), object_pairs_hook=unique_object)
        except ValueError, RecursionError, ClientDisconnect, TimeoutError:
            return Response(status_code=400, headers=headers)
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
            return Response(status_code=400, headers=headers)
        method, params = message.get("method"), message.get("params", {})
        if not isinstance(params, dict):
            return Response(status_code=400, headers=headers)
        if "id" not in message and method in (
            "notifications/initialized",
            "notifications/cancelled",
        ):
            if method == "notifications/cancelled":
                connection.cancel_call(params.get("requestId"))
            return Response(status_code=202, headers=headers)
        request_id = message.get("id")
        if isinstance(request_id, bool) or not isinstance(request_id, (str, int)):
            return Response(status_code=400, headers=headers)
        reply: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id}
        if method == "initialize":
            version = params.get("protocolVersion")
            reply["result"] = {
                "protocolVersion": version
                if version in _PROTOCOL_VERSIONS
                else _PROTOCOL_VERSIONS[-1],
                "capabilities": {"tools": {}},
                "serverInfo": {"name": SERVER_NAME, "version": "1.0"},
            }
        elif method == "ping":
            reply["result"] = {}
        elif method == "tools/list":
            connection.mark_listed()
            reply["result"] = {"tools": [_TOOL]}
        elif method == "tools/call" and params.get("name") == TOOL_NAME:
            call = asyncio.create_task(connection.edit(request_id, params.get("arguments")))
            disconnect = asyncio.ensure_future(request.receive())
            try:
                await asyncio.wait((call, disconnect), return_when=asyncio.FIRST_COMPLETED)
                if not call.done():
                    return Response(status_code=400, headers=headers)
                reply["result"] = call.result()
            finally:
                call.cancel()
                disconnect.cancel()
                await asyncio.gather(call, disconnect, return_exceptions=True)
        else:
            reply["error"] = {"code": -32601, "message": "Method not available."}
        response = json_response(reply)
        response.headers.update(headers)
        return response


class VaultEditConnection:
    """A capability owned by one Codex process. A pending edit belongs to one active turn."""

    def __init__(
        self,
        tools: VaultEditTools,
        workspace: Workspace,
        token: str,
        emit: Callable[[Event], None],
        turn: Callable[[], object | None],
        *,
        auto: bool,
    ) -> None:
        self._tools = tools
        self._workspace = workspace
        self.token = token
        self._listed = asyncio.Event()
        self._emit = emit
        self._turn = turn
        self._auto = auto
        self._call_id: str | int | None = None
        self._cancelled = False
        self._closed = False
        self._approval: _Approval | None = None

    def mark_listed(self) -> None:
        self._listed.set()

    async def wait_for_listing(self) -> bool:
        # thread/start and thread/resume can return before an optional server is discovered.
        try:
            async with asyncio.timeout(STARTUP_TIMEOUT_S + 1):
                await self._listed.wait()
        except TimeoutError:
            return False
        return not self._closed

    def pending(self) -> list[str]:
        approval = self._approval
        return [approval.tool_use_id] if approval is not None and not approval.answer.done() else []

    def respond(self, tool_use_id: str, allow: bool) -> bool:
        approval = self._approval
        if (
            approval is None
            or not self._current(approval.turn)
            or approval.tool_use_id != tool_use_id
            or approval.answer.done()
        ):
            return False
        approval.answer.set_result(allow)
        self._emit(RequestAnswered(tool_use_id=tool_use_id))
        return True

    def cancel(self) -> None:
        self._cancelled = True
        approval = self._approval
        if approval is not None and not approval.answer.done():
            approval.answer.set_result(None)
            self._emit(RequestCancelled(tool_use_id=approval.tool_use_id))

    def cancel_call(self, request_id: object) -> None:
        if self._call_id is not None and request_id == self._call_id:
            self.cancel()

    def close(self) -> None:
        self._closed = True
        self._listed.set()
        self._tools._connections.pop(self.token, None)
        self.cancel()

    def _current(self, turn: object) -> bool:
        return not self._closed and not self._cancelled and self._turn() is turn

    async def edit(self, request_id: str | int, args: object) -> dict[str, Any]:
        turn = self._turn()
        if self._closed or turn is None:
            return _result("A vault edit must be requested during an active Codex turn.")
        if self._call_id is not None:
            return _result("One vault edit is already in progress. Wait for its result.")
        self._call_id = request_id
        self._cancelled = False
        try:
            try:
                edit = await run_sync(self._tools.prepare, self._workspace, args)
            except _Refused as error:
                return _result(str(error))
            except (VaultError, MutationError) as error:
                return _result(f"VIKI could not prepare this note edit ({error.code}).")
            except WorkspaceError, StateError, OSError:
                return _result("VIKI could not read this chat's vault for review.")
            if not self._current(turn):
                return _result("The vault edit request ended.")
            if self._auto and not edit.needs_review():
                return await self._tools.publish(self._workspace, edit)
            approval = _Approval(
                str(uuid.uuid4()), turn, asyncio.get_running_loop().create_future()
            )
            self._approval = approval
            creating = edit.expected_sha256 is None
            self._emit(
                PermissionRequested(
                    tool_use_id=approval.tool_use_id,
                    kind="tool",
                    tool="Create note" if creating else "Edit note",
                    summary=edit.ref,
                    question=(
                        "Create this note in the vault?" if creating else "Save this vault edit?"
                    ),
                    vault_edit=edit.preview,
                )
            )
            try:
                async with asyncio.timeout(APPROVAL_TIMEOUT_S):
                    allow = await asyncio.shield(approval.answer)
            except TimeoutError:
                return _result("The vault edit was not approved in time.")
            finally:
                if not approval.answer.done():
                    self.cancel()
                self._approval = None
            if not self._current(turn):
                return _result("The vault edit request ended.")
            if not allow:
                return _result("The user declined this vault edit.")
            return await self._tools.publish(self._workspace, edit)
        finally:
            self._call_id = None
