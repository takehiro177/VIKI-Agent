"""Exercise the native tool boundary, window approval and journal over disposable vaults."""

from __future__ import annotations

import hashlib
import json
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from starlette.testclient import TestClient

from tests.conversations.test_codex_sessions import NATIVE_ID, _client, _mutate, _open
from tests.profiles.test_profile_launch_api import HANG_GUARD_S, TOKEN, Rig, authed, ident, recv
from tests.test_codex_driver import TURN, _call, _hello, _notify, _reply, _spawn, _start_result
from viki_agent import session
from viki_agent.drivers.codex.transport import VAULT_TOKEN_ENV, CodexRPC, Object
from viki_agent.drivers.codex.vault_edits import PATH
from viki_agent.vault_storage import VaultBootstrap
from viki_agent.vaults.vault_publication import (
    REQUEST_LEASE_WAIT_S,
    PublicationOutcome,
    VaultPublicationService,
)
from viki_agent.workspaces import WorkspaceError

BASE = "http://127.0.0.1:8765"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
SKILL = ".agents/skills/sample/SKILL.md"


def _ordinary(tmp_path: Path) -> Rig:
    rig = Rig(tmp_path)
    starter = tmp_path / "starter"
    vaults = tmp_path / "vaults"
    starter.mkdir()
    vaults.mkdir()
    (starter / "welcome.en.md").write_text("# Hello\n", encoding="utf-8")
    bootstrap = VaultBootstrap(rig.workspaces, resources=starter, home=rig.home)
    workspace, _, _ = bootstrap.create(ident(), "Scratch", str(vaults), None, "en", False)
    rig.workspaces.select(ident(), workspace.workspace_id)
    rig.workspace_id = workspace.workspace_id
    rig.vault = Path(workspace.root.display)
    rig.config = replace(rig.config, vault=rig.vault)
    rig.settings.patch(ident(), 0, {"chat.default_mode": "auto"})
    return rig


def _proposal(ref: str, old: str | None, new: str, request_id: int = 30) -> Object:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "tools/call",
        "params": {
            "name": "edit_note",
            "arguments": {"ref": ref, "old_text": old, "new_text": new},
        },
    }


class _Native:
    def __init__(
        self,
        client: TestClient,
        rig: Rig,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        *,
        resume: bool = False,
    ) -> None:
        self.client = client
        self.tokens: list[str] = []
        self.params: list[Object] = []
        setup = [
            *_hello(tmp_path),
            _call(2, "account/read"),
            _reply(2, {"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}),
            _call(3, "model/list"),
            _reply(3, {"data": [{"model": "gpt-x"}]}),
        ]
        if resume:
            setup += [_call(4, "thread/read"), _reply(4, _start_result(rig.vault))]
        index = 5 if resume else 4
        self.spawner = _spawn(
            monkeypatch,
            [
                *setup,
                _call(index, "thread/resume" if resume else "thread/start"),
                _reply(index, _start_result(rig.vault)),
                _call(index + 1, "turn/start"),
                _notify("turn/started", threadId=NATIVE_ID, turn={"id": TURN}),
                _reply(index + 1, {"turn": {"id": TURN}}),
                _call(index + 2, "turn/interrupt"),
                _reply(index + 2, {}),
                _notify(
                    "turn/completed", threadId=NATIVE_ID, turn={"id": TURN, "status": "interrupted"}
                ),
            ],
            tmp_path,
        )

        original_open, original_call = CodexRPC.open, CodexRPC.call

        async def open_native(
            rpc: CodexRPC, *, vault_token: str | None = None, experimental: bool = False
        ) -> None:
            assert not experimental
            if vault_token is not None:
                self.tokens.append(vault_token)
            await original_open(rpc, vault_token=vault_token)

        async def call(rpc: CodexRPC, method: str, params: Object | None = None) -> Object:
            if method in ("thread/start", "thread/resume"):
                assert params is not None
                self.params.append(params)
                if self.tokens:
                    listing = await self.request(
                        {"jsonrpc": "2.0", "id": 4, "method": "tools/list"}
                    )
                    assert listing.json()["result"]["tools"][0]["name"] == "edit_note"
            return await original_call(rpc, method, params)

        monkeypatch.setattr(session, "find_codex_cli", lambda: tmp_path / "codex.exe")
        monkeypatch.setattr(CodexRPC, "open", open_native)
        monkeypatch.setattr(CodexRPC, "call", call)

    async def request(self, body: Object) -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.client.app), base_url=BASE
        ) as client:
            return await client.post(
                PATH, json=body, headers={"Authorization": f"Bearer {self.tokens[-1]}"}
            )

    def result(self, body: Object) -> Object:
        assert self.client.portal is not None
        request = self.client.portal.start_task_soon(self.request, body)
        return request.result(HANG_GUARD_S).json()["result"]


def _approve(client: TestClient, frame: Object, *, allow: bool = True) -> str:
    choice_id = ident()
    response = client.post(
        "/api/v2/approvals",
        headers={**AUTH, "Origin": BASE},
        json={
            "choice_id": choice_id,
            "session_id": frame["session_id"],
            "generation": frame["generation"],
            "tool_use_id": frame["data"]["tool_use_id"],
            "native_request": frame["native_request"],
            "choice": {"kind": "permission", "allow": allow},
        },
    )
    assert response.is_success, response.text
    assert response.json()["state"] == "delivered_locally"
    return choice_id


@pytest.mark.parametrize("writable_at_launch", [True, False], ids=["disabled", "enabled"])
def test_new_codex_chat_uses_the_vault_policy_at_creation(
    tmp_path: Path, writable_at_launch: bool
) -> None:
    rig = _ordinary(tmp_path)
    workspaces, wid = rig.workspaces, rig.workspace_id

    def set_writable(enabled: bool) -> None:
        policy = workspaces.inspect_policy(wid)
        workspaces.set_policy(
            ident(),
            wid,
            policy.policy_revision,
            "ordinary" if enabled else "existing_readonly",
            policy.acknowledgements_required,
        )

    if not writable_at_launch:
        set_writable(False)
    workspaces.resolve_active()  # The launch keeps its folder while Settings changes policy.
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        set_writable(not writable_at_launch)
        opened = _open(ws, sid, provider="codex")
        assert opened["data"].get("mode") == (None if writable_at_launch else "auto")

    if writable_at_launch:
        set_writable(True)
    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        # A chat created while read-only must not inherit Auto after writes return.
        assert reopened["data"]["mode"] == ("default" if writable_at_launch else "auto")


@pytest.mark.parametrize("unavailable", [False, True], ids=["root_changed", "unavailable"])
def test_codex_does_not_default_to_auto_without_a_matching_vault(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, unavailable: bool
) -> None:
    rig = _ordinary(tmp_path)
    registered = rig.workspaces.resolve_active().workspace
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        with monkeypatch.context() as patch:
            lookup = Mock(
                return_value=replace(registered, root=replace(registered.root, physical_id="other"))
            )
            if unavailable:
                lookup.side_effect = WorkspaceError("unknown_workspace")
            patch.setattr(rig.workspaces, "get", lookup)
            opened = _open(ws, sid, provider="codex")
        assert "mode" not in opened["data"]
        native = _Native(client, rig, monkeypatch, tmp_path)
        frames = _mutate(ws, opened, "turn.send", text="Read a note")
        assert frames[0]["data"]["mode"] == "read-only" and not native.tokens
        saved = rig.state.store.get(sid)
        assert saved is not None and saved["mode"] == "default"


def test_auto_edits_use_the_note_publisher_without_review_and_fail_closed_on_policy_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _ordinary(tmp_path)
    original = b"\xef\xbb\xbf# Title\r\n\r\nBefore\r\n"
    (rig.vault / "note.md").write_bytes(original)
    workspace = rig.workspaces.get(rig.workspace_id)
    save = AsyncMock(return_value=PublicationOutcome(ident(), "saved"))
    monkeypatch.setattr(VaultPublicationService, "save", save)
    with _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, monkeypatch, tmp_path)
        opened = _open(ws, ident(), provider="codex")
        assert opened["data"]["mode"] == "auto"
        frames = _mutate(ws, opened, "turn.send", text="Update my notes")
        assert frames[0]["data"]["mode"] == "auto"
        assert native.params[0]["sandbox"] == "read-only"
        assert native.params[0]["approvalPolicy"] == "never"
        assert "VIKI" in native.params[0]["developerInstructions"]
        assert "AGENTS.md" in native.params[0]["developerInstructions"]
        assert native.params[0]["config"]["projects"][str(rig.vault)] == {
            "trust_level": "untrusted"
        }
        for ref in ("AGENTS.md", ".git/file.md", "../outside.md", "bot-memory/test.md"):
            assert native.result(_proposal(ref, None, "No"))["isError"]
        save.assert_not_called()
        assert not native.result(_proposal("note.md", "Before", "After"))["isError"]
        save.assert_awaited_once_with(
            workspace.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            "note.md",
            original.replace(b"Before", b"After"),
            expected_sha256=hashlib.sha256(original).hexdigest(),
            create_folders=False,
            wait_s=REQUEST_LEASE_WAIT_S,
        )
        save.return_value = PublicationOutcome(ident(), "conflict")
        create = _proposal("notes/new.md", None, "# New")
        assert native.result(create)["isError"]
        save.assert_awaited_with(
            workspace.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            "notes/new.md",
            b"# New",
            expected_sha256=None,
            create_folders=True,
            wait_s=REQUEST_LEASE_WAIT_S,
        )
        rig.workspaces.set_policy(
            ident(), workspace.workspace_id, workspace.policy_revision, "existing_readonly", ()
        )
        assert native.result(create)["isError"]
        assert save.await_count == 2


def test_auto_keeps_skills_hidden_paths_and_memory_under_review(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _ordinary(tmp_path)
    save = AsyncMock()
    monkeypatch.setattr(VaultPublicationService, "save", save)
    with _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, monkeypatch, tmp_path)
        opened = _open(ws, ident(), provider="codex")
        _mutate(ws, opened, "turn.send", text="Inspect the proposed changes")
        assert client.portal is not None
        for ref in (SKILL, "nested/.settings/file.md", "Memory/A.md", "system/memory/name.md"):
            waiting = client.portal.start_task_soon(native.request, _proposal(ref, None, "Change"))
            card = recv(ws, HANG_GUARD_S)
            assert card["type"] == "permission.requested" and card["data"]["summary"] == ref
            _approve(client, card, allow=False)
            assert waiting.result(HANG_GUARD_S).json()["result"]["isError"]
            assert recv(ws, HANG_GUARD_S)["type"] == "request.answered"
        save.assert_not_called()


def test_plan_retires_auto_capability_and_resumes_without_a_write_tool(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _ordinary(tmp_path)
    sid = ident()
    with monkeypatch.context() as patched, _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, patched, tmp_path)
        opened = _open(ws, sid, provider="codex", expected_effort="high")
        accepted = _mutate(ws, opened, "session.set_mode", mode="acceptEdits")
        assert accepted[-1]["data"]["status"] == "applied"
        _mutate(ws, opened, "turn.send", text="Read the note")
        token = native.tokens[-1]
        busy = _mutate(ws, opened, "session.set_mode", mode="plan")
        assert busy[-1]["data"] == {"status": "rejected", "reason": "turn_running"}
        _mutate(ws, opened, "turn.interrupt")
        changed = _mutate(ws, opened, "session.set_mode", mode="plan")
        assert changed[-1]["data"]["status"] == "applied"
        assert any(f["type"] == "status" and f["data"]["mode"] == "plan" for f in changed)
        assert rig.state.store.codex_preferences(sid) == (None, "high")
        assert client.post(PATH, headers={"Authorization": f"Bearer {token}"}).status_code == 401
    with monkeypatch.context() as patched, _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, patched, tmp_path, resume=True)
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["mode"] == "plan"
        frames = _mutate(ws, reopened, "turn.send", text="Plan the revision")
        assert frames[0]["data"]["mode"] == "plan"
        assert "vault_edits" not in frames[0]["data"]
        assert native.params[0]["threadId"] == NATIVE_ID
        assert "Plan mode" in native.params[0]["developerInstructions"]
        assert "AGENTS.md" in native.params[0]["developerInstructions"]
        assert native.params[0]["sandbox"] == "read-only"
        assert not native.tokens and "mcp_servers" not in native.params[0]["config"]


def test_changing_mode_retires_host_approval_and_keeps_the_saved_mode(tmp_path: Path) -> None:
    rig = _ordinary(tmp_path)
    sid = ident()
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert opened["data"]["mode"] == "auto"
        assert opened["data"]["host_access"] == {"root": None}
        manual = _mutate(ws, opened, "session.set_mode", mode="default")
        assert manual[-1]["data"]["status"] == "applied"
        host = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert host[-2]["data"] == {"root": str(rig.vault)}
        changed = _mutate(ws, opened, "session.set_mode", mode="plan")
        assert changed[-1]["data"]["status"] == "applied"
        assert any(
            frame["type"] == "session.codex_host_access" and frame["data"]["root"] is None
            for frame in changed
        )
        refused = _mutate(ws, opened, "session.set_host_access", allow=True)
        assert refused[-1]["data"]["reason"] == "invalid_command"

    with _client(rig) as client, authed(client) as ws:
        reopened = _open(ws, sid, existing_only=True)
        assert reopened["data"]["mode"] == "plan"
        assert reopened["data"]["host_access"] == {"root": None}


def test_codex_asks_before_installing_a_skill_and_reopens_with_the_same_tool(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _ordinary(tmp_path)
    sid = ident()
    target = rig.vault / SKILL
    content = "---\nname: sample\ndescription: Synthetic example.\n---\n\nOriginal text\n"
    with monkeypatch.context() as patched, _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, patched, tmp_path)
        opened = _open(ws, sid, provider="codex", expected_model="gpt-x")
        frames = _mutate(ws, opened, "turn.send", text="Install this skill")
        assert frames[0]["data"]["vault_edits"] is True
        assert frames[0]["data"]["mode"] == "auto"
        assert native.params[0]["sandbox"] == "read-only"
        assert native.params[0]["approvalPolicy"] == "never"
        config = native.params[0]["config"]
        server = config["mcp_servers"]["viki_vault"]
        assert server["bearer_token_env_var"] == VAULT_TOKEN_ENV
        assert server["enabled_tools"] == ["edit_note"]
        assert server["tools"] == {"edit_note": {"approval_mode": "approve"}}
        assert config["shell_environment_policy"]["exclude"] == [VAULT_TOKEN_ENV]
        token = native.tokens[-1]
        assert token not in json.dumps(config)
        proposal = _proposal(SKILL, None, content)
        assert client.post(PATH, json=proposal, headers=AUTH).status_code == 401
        assert (
            client.post(
                PATH,
                json=proposal,
                headers={
                    "Authorization": f"Bearer {token}",
                    "Origin": BASE,
                },
            ).status_code
            == 403
        )

        assert client.portal is not None
        waiting = client.portal.start_task_soon(native.request, proposal)
        card = recv(ws, HANG_GUARD_S)
        assert card["type"] == "permission.requested" and card["data"]["summary"] == SKILL
        assert card["data"]["vault_edit"] == {"old_text": None, "new_text": content}
        assert not target.parent.exists()
        choice = _approve(client, card)
        response = waiting.result(HANG_GUARD_S)
        assert response.json()["result"]["isError"] is False
        assert target.read_bytes() == content.encode()
        receipt = client.get(f"/api/v2/approvals/{choice}/choice", headers=AUTH).json()
        assert receipt["request"]["data"]["summary"] == SKILL
        assert "vault_edit" not in receipt["request"]["data"]
    with monkeypatch.context() as patched, _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, patched, tmp_path, resume=True)
        reopened = _open(ws, sid, existing_only=True)
        frames = _mutate(ws, reopened, "turn.send", text="Update the skill")
        assert frames[0]["data"]["resumed"] is True and frames[0]["data"]["vault_edits"] is True
        assert native.params[0]["threadId"] == NATIVE_ID
        assert native.tokens[-1] != token
        assert (
            client.post(
                PATH, json=proposal, headers={"Authorization": f"Bearer {token}"}
            ).status_code
            == 401
        )
        assert client.portal is not None
        waiting = client.portal.start_task_soon(
            native.request, _proposal(SKILL, "Original text", "Edited text")
        )
        card = recv(ws, HANG_GUARD_S)
        assert card["data"]["vault_edit"] == {
            "old_text": "Original text",
            "new_text": "Edited text",
        }
        target.write_bytes((content + "external change\n").encode())
        _approve(client, card)
        assert waiting.result(HANG_GUARD_S).json()["result"]["isError"] is True
        assert target.read_bytes() == (content + "external change\n").encode()


@pytest.mark.parametrize("stop", [False, True], ids=["denied", "stopped"])
def test_codex_refuses_protected_refs_and_leaves_unapproved_notes_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, stop: bool
) -> None:
    rig = _ordinary(tmp_path)
    with _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, monkeypatch, tmp_path)
        opened = _open(ws, ident(), provider="codex")
        choice = _mutate(ws, opened, "session.set_mode", mode="default")
        assert choice[-1]["data"]["status"] == "applied"
        frames = _mutate(ws, opened, "turn.send", text="Edit a note")
        assert frames[0]["data"]["mode"] == "default"
        assert client.portal is not None
        for ref in ("AGENTS.md", "a/../escape.md", ".git/file.md", "bot-memory/example.md"):
            response = client.portal.start_task_soon(native.request, _proposal(ref, None, "No"))
            assert response.result(HANG_GUARD_S).json()["result"]["isError"] is True
        target = rig.vault / "note.md"
        target.write_bytes(b"\xef\xbb\xbf# Title\r\n\r\nOriginal text\r\n")
        request = _proposal("note.md", "Original text", "Other text")
        waiting = client.portal.start_task_soon(native.request, request)
        card = recv(ws, HANG_GUARD_S)
        assert card["type"] == "permission.requested"
        if stop:
            frames = _mutate(ws, opened, "turn.interrupt")
            assert any(frame["type"] == "request.cancelled" for frame in frames)
        else:
            _approve(client, card, allow=False)
        assert waiting.result(HANG_GUARD_S).json()["result"]["isError"] is True
        assert target.read_bytes() == b"\xef\xbb\xbf# Title\r\n\r\nOriginal text\r\n"


def test_an_approved_replacement_preserves_unedited_bytes_and_rechecks_policy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _ordinary(tmp_path)
    target = rig.vault / "note.md"
    original = b"\xef\xbb\xbf# Title\r\n\r\nOriginal text\r\n"
    target.write_bytes(original)
    with _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, monkeypatch, tmp_path)
        opened = _open(ws, ident(), provider="codex")
        _mutate(ws, opened, "session.set_mode", mode="default")
        _mutate(ws, opened, "turn.send", text="Edit a note")
        assert client.portal is not None
        waiting = client.portal.start_task_soon(
            native.request, _proposal("note.md", "Original text", "Edited text")
        )
        card = recv(ws, HANG_GUARD_S)
        _approve(client, card)
        assert waiting.result(HANG_GUARD_S).json()["result"]["isError"] is False
        saved = original.replace(b"Original text", b"Edited text")
        assert target.read_bytes() == saved
        assert recv(ws, HANG_GUARD_S)["type"] == "request.answered"

        waiting = client.portal.start_task_soon(
            native.request, _proposal("note.md", "Edited text", "Second edit", request_id=31)
        )
        card = recv(ws, HANG_GUARD_S)
        workspace = rig.workspaces.get(rig.workspace_id)
        rig.workspaces.set_policy(
            ident(), workspace.workspace_id, workspace.policy_revision, "existing_readonly", ()
        )
        _approve(client, card)
        assert waiting.result(HANG_GUARD_S).json()["result"]["isError"] is True
        assert target.read_bytes() == saved


@pytest.mark.parametrize("protected", [False, True], ids=["read-only", "protected"])
def test_nonwritable_vault_has_no_codex_write_tool(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, protected: bool
) -> None:
    rig = Rig(tmp_path)
    if protected:
        workspace = rig.workspaces.get(rig.workspace_id)
        rig.workspaces.set_policy(
            ident(), workspace.workspace_id, workspace.policy_revision, "protected", ()
        )
    with _client(rig) as client, authed(client) as ws:
        native = _Native(client, rig, monkeypatch, tmp_path)
        opened = _open(ws, ident(), provider="codex")
        if protected:
            assert not opened["data"]["vault_access"]["enabled"]
            assert opened["data"]["mode"] == "default"
            changed = _mutate(ws, opened, "session.set_mode", mode="auto")
            assert changed[-1]["data"]["status"] == "applied"
            binding = rig.state.store.codex_session(opened["session_id"])
            assert binding is not None and binding["vault_write_identity"] is None
        else:
            assert "mode" not in opened["data"]
            denied = _mutate(ws, opened, "session.set_mode", mode="auto")
            assert denied[-1]["data"] == {"status": "rejected", "reason": "invalid_command"}
        frames = _mutate(ws, opened, "turn.send", text="Read the vault")
        assert frames[0]["data"]["mode"] == "read-only" and "vault_edits" not in frames[0]["data"]
        assert not native.tokens and "mcp_servers" not in native.params[0]["config"]
