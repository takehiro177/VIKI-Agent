"""Script a scratch vault chat over stdio. Commands are reviewed but never executed."""

from __future__ import annotations

import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any

import httpx

Frame = dict[str, Any]
THREAD = "018d1234-7777-7999-8aaa-123456789012"
TOKEN = "CODEX_VIKI_VAULT_TOKEN"
ROOT = Path.cwd().parent
ROUTE = "/api/codex/vault-mcp"
HISTORY = Path("synthetic-turns.jsonl")
HOST_POLICY = {
    "granular": {
        "sandbox_approval": True,
        "rules": True,
        "skill_approval": False,
        "request_permissions": False,
        "mcp_elicitations": False,
    }
}
EDITS = {
    "Create the agenda": (None, "# Agenda\n\nMeet on Monday.\n"),
    "Move to Tuesday": ("Monday", "Tuesday"),
    "Move to Wednesday": ("Tuesday", "Wednesday"),
    "Move to Thursday": ("Tuesday", "Thursday"),
    "Move to Friday": ("Thursday", "Friday"),
}


def send(**frame: object) -> None:
    print(json.dumps(frame), flush=True)


def mcp(method: str, **params: object) -> Frame:
    # The scratch server names its own folder after the port it bound. Send the capability
    # only there, with no proxy or redirect handling.
    response = httpx.post(
        f"http://127.0.0.1:{ROOT.name}{ROUTE}",
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
        headers={"Authorization": f"Bearer {os.environ[TOKEN]}"},
        trust_env=False,
        timeout=60,
    )
    return response.raise_for_status().json()["result"]


def open_thread(params: Frame) -> Frame:
    assert params["cwd"] == str(ROOT / "workspaces" / "vault")
    # An ordinary vault with a shared project still has a read-only shell.
    # Only the named scratch repository may get the reviewed patch path.
    guidance = params["developerInstructions"]
    shared = "Additional trusted folders" in guidance
    if params["sandbox"] == "workspace-write":
        # The protected-vault test explicitly enables edits and shares one
        # scratch project. It must never get the ordinary note capability.
        assert shared and TOKEN not in os.environ and "mcp_servers" not in params["config"]
        assert "Plan mode" not in guidance
        assert params["config"]["sandbox_workspace_write"] == {
            "writable_roots": [str(ROOT / "code")],
            "network_access": False,
            "exclude_tmpdir_env_var": True,
            "exclude_slash_tmp": True,
        }
        assert params["approvalsReviewer"] == "user"
        assert params["approvalPolicy"] in ("never", HOST_POLICY)
        return {
            "thread": {"id": THREAD, "cwd": params["cwd"]},
            "cwd": params["cwd"],
            "model": "gpt-x",
            "sandbox": {
                "type": "workspaceWrite",
                "writableRoots": [str(ROOT / "code")],
                "networkAccess": False,
                "excludeTmpdirEnvVar": True,
                "excludeSlashTmp": True,
            },
            "approvalPolicy": params["approvalPolicy"],
            "approvalsReviewer": "user",
        }
    policy = "on-request" if shared and "Plan mode" not in guidance else "never"
    if shared:
        assert json.dumps([str(ROOT / "code")]) in guidance
        assert params["config"]["sandbox_workspace_write"]["writable_roots"] == []
    assert params["sandbox"] == "read-only" and params["approvalPolicy"] == policy
    assert params["approvalsReviewer"] == "user"
    servers = params["config"].get("mcp_servers", {})
    if TOKEN in os.environ:
        server = servers["viki_vault"]
        assert server["url"] == f"http://127.0.0.1:{ROOT.name}{ROUTE}"
        assert server["bearer_token_env_var"] == TOKEN
        assert server["tools"]["edit_note"]["approval_mode"] == "approve"
        assert [tool["name"] for tool in mcp("tools/list")["tools"]] == ["edit_note"]
    else:
        assert not servers and "Plan mode" in params["developerInstructions"]
    return {
        "thread": {"id": THREAD, "cwd": params["cwd"]},
        "cwd": params["cwd"],
        "model": "gpt-x",
        "sandbox": {"type": "readOnly", "networkAccess": False},
        "approvalPolicy": policy,
        "approvalsReviewer": "user",
    }


def turn(request: Frame, params: Frame) -> None:
    assert params["threadId"] == THREAD
    turn_id = str(uuid.uuid7())
    send(method="turn/started", params={"threadId": THREAD, "turn": {"id": turn_id}})
    send(id=request["id"], result={"turn": {"id": turn_id}})
    prompt = params["input"][0]["text"]
    if prompt in ("Review publishing", "Try after revocation"):
        assert params["approvalPolicy"] == (
            HOST_POLICY if prompt == "Review publishing" else "never"
        )
        assert params["sandboxPolicy"]["networkAccess"] is False
        assert params["sandboxPolicy"]["writableRoots"] == [str(ROOT / "code")]
        req = str(uuid.uuid4())
        send(
            id=req,
            method="item/commandExecution/requestApproval",
            params={
                "threadId": THREAD,
                "turnId": turn_id,
                "itemId": "publish",
                "command": "git push origin review-feature",
                "cwd": str(ROOT / "code"),
                "availableDecisions": ["accept", "decline"],
            },
        )
        for line in sys.stdin:
            response = json.loads(line)
            if response.get("id") == req:
                text = "Synthetic command decision " + response["result"]["decision"]
                break
            if "id" in response:
                send(id=response["id"], error={"code": -32601, "message": "Unknown method"})
        else:
            return
    elif prompt == "Check my first message":
        text = f"First turn used {params.get('model')} at {params.get('effort')} effort."
    elif prompt == "Wait for a follow-up":
        # Wait on the protocol, never a timer. Inventory reads can arrive mid-turn.
        for line in sys.stdin:
            command = json.loads(line)
            if command["method"] not in ("turn/steer", "turn/interrupt"):
                send(id=command["id"], error={"code": -32601, "message": "Unknown method"})
                continue
            extra = command["params"]
            assert extra["threadId"] == THREAD
            if command["method"] == "turn/interrupt":
                assert extra["turnId"] == turn_id
                send(id=command["id"], result={})
                send(
                    method="turn/completed",
                    params={"threadId": THREAD, "turn": {"id": turn_id, "status": "interrupted"}},
                )
                return
            assert extra["expectedTurnId"] == turn_id
            assert extra["input"] == [{"type": "text", "text": "Use Thursday"}]
            send(id=command["id"], result={"turnId": turn_id})
            text = "Follow-up accepted for Thursday."
            break
        else:
            return
    elif prompt.startswith("Continue the review\n\n[VIKI conversation context v1]"):
        context = json.loads(prompt.splitlines()[-1])
        assert (
            context["provider"] == "claude" and context["messages"][0]["user"] == "First question"
        )
        text = "I have the earlier exchange."
    elif TOKEN in os.environ:
        old, new = EDITS[prompt]
        result = mcp(
            "tools/call",
            name="edit_note",
            arguments={"ref": "notes/agenda.md", "old_text": old, "new_text": new},
        )
        text = result["content"][0]["text"]
    else:
        text = "No vault tool available."
    completed = {
        "id": turn_id,
        "status": "completed",
        "items": [
            {"type": "userMessage", "content": params["input"]},
            {"type": "agentMessage", "id": str(uuid.uuid4()), "text": text},
        ],
    }
    with HISTORY.open("a", encoding="utf-8") as history:
        history.write(json.dumps(completed) + "\n")
    send(method="turn/completed", params={"threadId": THREAD, "turn": completed})


def main() -> None:
    assert ROOT.parent.name == "viki-e2e" and ROOT.name.isdecimal()
    assert Path(os.environ["CODEX_HOME"]) == Path.cwd() / "codex"
    for line in sys.stdin:
        request = json.loads(line)
        params = request.get("params", {})
        result: Frame
        match request["method"]:
            case "initialize":
                result = {
                    "userAgent": "viki-agent/0.166.0 (synthetic)",
                    "codexHome": os.environ["CODEX_HOME"],
                }
            case "initialized":
                continue
            case "account/read":
                result = {"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}
            case "model/list":
                result = {
                    "data": [
                        {
                            "model": "gpt-x",
                            "isDefault": True,
                            "supportedReasoningEfforts": [
                                {"reasoningEffort": "low"},
                                {"reasoningEffort": "high"},
                            ],
                            "defaultReasoningEffort": "low",
                        }
                    ]
                }
            case "thread/start" | "thread/resume":
                assert params.get("threadId", THREAD) == THREAD
                result = open_thread(params)
            case "thread/read":
                assert params["threadId"] == THREAD
                result = {"thread": {"id": THREAD, "cwd": str(ROOT / "workspaces" / "vault")}}
            case "thread/list":
                result = {"data": [{"id": THREAD, "name": "Agenda edits"}]}
            case "thread/turns/list":
                assert params["threadId"] == THREAD
                turns = HISTORY.read_text(encoding="utf-8").splitlines() if HISTORY.exists() else []
                result = {"data": [json.loads(row) for row in reversed(turns)]}
            case "turn/start":
                turn(request, params)
                continue
            case _:
                send(id=request["id"], error={"code": -32601, "message": "Unknown method"})
                continue
        send(id=request["id"], result=result)


if __name__ == "__main__":
    main()
