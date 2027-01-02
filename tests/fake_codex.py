"""Script a scratch vault chat over stdio. Commands are reviewed but never executed."""

from __future__ import annotations

import json
import os
import sys
import time
import uuid
from pathlib import Path
from typing import Any

Frame = dict[str, Any]
THREAD = "018d1234-7777-7999-8aaa-123456789012"
ROOT = Path.cwd().parent
HISTORY = Path("synthetic-turns.jsonl")
PROJECT_CWD = Path("synthetic-project-cwd.txt")
# A thread from before item pages: thread/items/list is refused while this file exists.
NO_ITEM_PAGES = Path("synthetic-no-item-pages")
# What the account's usage is, as `account/rateLimits/read` answers it; refused without the file.
LIMITS = Path("synthetic-limits.json")
# Each name the thread was given, a line each; `thread/name/set` is refused while NO_NAMES exists.
NAMES = Path("synthetic-names.txt")
NO_NAMES = Path("synthetic-no-names")
# The app's own tools the thread was started with, `[]` for none.
TOOLS = Path("synthetic-tools.json")
# How Codex writes out a command it asks to run: the shell, its options and the script, quoted.
COMMAND = (
    r'"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command '
    if sys.platform == "win32"
    else "/bin/bash -lc "
) + "'git push origin review-feature'"


def send(**frame: object) -> None:
    print(json.dumps(frame), flush=True)


def saved_turns() -> list[Frame]:
    rows = HISTORY.read_text(encoding="utf-8").splitlines() if HISTORY.exists() else []
    return [json.loads(row) for row in rows]


def first() -> str:
    """What the CLI previews of a thread: its first message as it was sent."""
    turns = saved_turns()
    return turns[0]["items"][0]["content"][0].get("text", "") if turns else ""


def page_of(rows: list[Any], params: Frame) -> Frame:
    start = int(params.get("cursor") or 0)
    end = start + params["limit"]
    return {"data": rows[start:end], "nextCursor": str(end) if end < len(rows) else None}


def view_of(turn: Frame, view: str) -> Frame:
    items = turn["items"]
    if view == "notLoaded":
        items = []
    elif view == "summary":
        replies = [item for item in items if item["type"] == "agentMessage"]
        items = [item for item in items if item["type"] == "userMessage"][:1] + replies[-1:]
    return {**turn, "items": items, "itemsView": view}


def open_thread(params: Frame) -> Frame:
    cwd = Path(params["cwd"])
    # A chat that checks another's work runs in its own copy of that chat's folder.
    reads = cwd.parent == Path.cwd() / "review-runs"
    if reads:
        assert (cwd / "CHANGES.diff").is_file()
        PROJECT_CWD.write_text(str(cwd), encoding="utf-8")
    elif cwd.parent == ROOT / "home" / "viki-work" / "code":
        assert cwd.name.startswith("chat-") and (cwd / ".git").is_file()
        PROJECT_CWD.write_text(str(cwd), encoding="utf-8")
    elif cwd == ROOT / "code":
        PROJECT_CWD.write_text(str(cwd), encoding="utf-8")
    else:
        assert cwd == ROOT / "workspaces" / "vault"
    assert "CODEX_VIKI_VAULT_TOKEN" not in os.environ
    # Only a Bot gets this setting. Codex asks before it runs anything for one, in every mode.
    bot = "project_doc_max_bytes" in params["config"]
    if bot:
        assert params["config"]["project_doc_max_bytes"] == 0
        assert params["config"]["features"]["apps"] is False
        assert params["config"]["mcp_servers"] == {}
        assert "You are a Bot in VIKI Agent" in params["developerInstructions"]
        assert "model" not in params or params["model"] == "gpt-x"
    elif reads or "You are a worker." in params["developerInstructions"]:
        assert params["config"]["mcp_servers"] == {}
    else:
        assert "mcp_servers" not in params["config"]
    reviewer = params["approvalsReviewer"]
    sandbox: Frame
    if reads:
        assert params["sandbox"] == "read-only" and "dynamicTools" not in params
        assert (params["approvalPolicy"], reviewer) == ("never", "user")
        assert "This folder is a frozen copy" in params["developerInstructions"]
        sandbox = {"type": "readOnly", "networkAccess": False}
    elif params["sandbox"] == "danger-full-access":
        assert params["approvalPolicy"] == ("untrusted" if bot else "never")
        assert reviewer == "user"
        assert "sandbox_workspace_write" not in params["config"]
        sandbox = {"type": "dangerFullAccess"}
    else:
        assert params["sandbox"] == "workspace-write"
        assert params["approvalPolicy"] == ("untrusted" if bot else "on-request")
        assert reviewer in ("user", "auto_review")
        # The project the chats share and, when it has one, the folder of its worktrees.
        shared = (ROOT / "code", ROOT / "home" / "viki-work" / "code")
        named = "Additional trusted folders" in params["developerInstructions"]
        roots = [str(path) for path in shared if path.is_dir()] if named else []
        assert params["config"]["sandbox_workspace_write"] == {
            "writable_roots": roots,
            "network_access": False,
            "exclude_tmpdir_env_var": True,
            "exclude_slash_tmp": True,
        }
        sandbox = {
            "type": "workspaceWrite",
            "writableRoots": roots,
            "networkAccess": False,
            "excludeTmpdirEnvVar": True,
            "excludeSlashTmp": True,
        }
    return {
        "thread": {"id": THREAD, "cwd": params["cwd"]},
        "cwd": params["cwd"],
        "model": "gpt-x",
        "sandbox": sandbox,
        "approvalPolicy": params["approvalPolicy"],
        "approvalsReviewer": reviewer,
    }


def turn(request: Frame, params: Frame, launched: Frame) -> None:
    assert params["threadId"] == THREAD
    assert params["cwd"] == launched["cwd"]
    assert params["approvalPolicy"] == launched["approvalPolicy"]
    assert params["approvalsReviewer"] == launched["approvalsReviewer"]
    assert params["sandboxPolicy"] == launched["sandbox"]
    turn_id = str(uuid.uuid7())
    send(method="turn/started", params={"threadId": THREAD, "turn": {"id": turn_id}})
    send(id=request["id"], result={"turn": {"id": turn_id}})
    # A handed-over task arrives with the app's guidance under it.
    words = next((item["text"] for item in params["input"] if item["type"] == "text"), "")
    prompt = words.split("\n\n[VIKI handover v1]\n")[0]
    if prompt == "Reach the usage limit":
        reach_usage_limit(turn_id, params)
        return
    script = [
        line for line in prompt.splitlines() if line in ("HOLD", "LATE") or line.startswith("CALL ")
    ]
    if script:
        make_calls(turn_id, params, script)
        return
    if prompt.startswith(("READ ", "WRITE ")):
        text = "\n".join(
            touch(turn_id, params, *line.split(" ", 1)) for line in prompt.splitlines()
        )
    elif prompt == "Describe the dot":
        _, image = params["input"]
        assert image["type"] == "image" and image["url"].startswith("data:image/png;base64,iVBORw")
        text = "Received a PNG."
    elif prompt == "Review publishing":
        assert params["approvalPolicy"] == "on-request" and params["approvalsReviewer"] == "user"
        assert params["sandboxPolicy"]["writableRoots"] == [str(ROOT / "code")]
        req = str(uuid.uuid4())
        send(
            id=req,
            method="item/commandExecution/requestApproval",
            params={
                "threadId": THREAD,
                "turnId": turn_id,
                "itemId": "publish",
                "command": COMMAND,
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
    elif prompt == "Run the tests":
        req = str(uuid.uuid4())
        send(
            id=req,
            method="item/commandExecution/requestApproval",
            params={
                "threadId": THREAD,
                "turnId": turn_id,
                "itemId": "tests",
                "command": "npm test -- settings",
                "cwd": params["cwd"],
                "availableDecisions": ["accept", "decline"],
            },
        )
        for line in sys.stdin:
            response = json.loads(line)
            if response.get("id") == req:
                if response["result"]["decision"] == "decline":
                    continue  # Stop declines the command first; its interrupt comes next
                text = "Codex used ask."
                break
            if response.get("method") == "turn/interrupt":
                send(id=response["id"], result={})
                finish({"id": turn_id, "status": "interrupted", "items": []})
                return
            if "id" in response:
                answer_other(response)
        else:
            return
    elif prompt.strip() == "$plan-review":
        text = "Received the plan review mention."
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
    elif prompt.startswith("Continue the review\n\n[VIKI conversation context v2]\n"):
        first = json.loads(prompt.split("\n")[4])["messages"][0]
        assert (first["agent"], first["user"]) == ("claude", "First question")
        text = "I have the earlier exchange."
    else:
        if params["sandboxPolicy"]["type"] == "dangerFullAccess":
            mode = "full_access"
        else:
            mode = "auto_review" if params["approvalsReviewer"] == "auto_review" else "ask"
        text = f"Codex used {mode}."
    completed = {
        "id": turn_id,
        "status": "completed",
        "items": [
            {"type": "userMessage", "content": params["input"]},
            {"type": "agentMessage", "id": str(uuid.uuid4()), "text": text},
        ],
    }
    finish(completed)


def touch(turn_id: str, params: Frame, verb: str, name: str) -> str:
    """What one line of a message comes to: `READ notes.txt` or `WRITE C:/folder/new.txt`. A write
    that this turn's sandbox stops is asked for, as a command outside the sandbox is."""
    path = Path(params["cwd"], name)
    if verb == "READ":
        return path.read_text(encoding="utf-8").strip() if path.is_file() else "not there"
    sandbox = params["sandboxPolicy"]
    may_write = [params["cwd"], *sandbox.get("writableRoots", [])]
    if sandbox["type"] == "readOnly" or (
        sandbox["type"] == "workspaceWrite"
        and not any(Path(root) in path.parents for root in may_write)
    ):
        req = str(uuid.uuid4())
        ids = {"threadId": THREAD, "turnId": turn_id, "itemId": f"write-{req}"}
        ask = {"command": f"write {name}", "cwd": params["cwd"]}
        send(id=req, method="item/commandExecution/requestApproval", params={**ids, **ask})
        answer = wait_for(req, turn_id, [])
        if answer is None or answer.get("result") != {"decision": "accept"}:
            return "refused"
    path.write_text("changed", encoding="utf-8")
    return "written"


def finish(ended: Frame, **told: object) -> None:
    """Keep the turn and tell its end, with `told` in place of what is kept."""
    with HISTORY.open("a", encoding="utf-8") as history:
        history.write(json.dumps(ended) + "\n")
    send(method="turn/completed", params={"threadId": THREAD, "turn": {**ended, **told}})


def make_calls(turn_id: str, params: Frame, script: list[str]) -> None:
    """Call the app's tools in order (`CALL <tool> <json arguments>`), then say what the last one
    answered. At `HOLD` the model still writes: a message joins the turn, and the model is not given
    it yet. The turn ends early at `LATE`, with the call above it still waiting, or at a Stop. As
    the real Codex does, it then ends that call's item as failed and never names its request."""

    def tell(method: str, item: Frame) -> None:
        send(method=method, params={"threadId": THREAD, "turnId": turn_id, "item": item})

    def end(status: str) -> None:
        finish({"id": turn_id, "status": status, "items": items}, items=[])

    def say(text: str) -> None:
        items.append({"type": "agentMessage", "id": str(uuid.uuid4()), "text": text})
        tell("item/completed", items[-1])

    items: list[Frame] = [{"type": "userMessage", "content": params["input"]}]
    text = ""
    for line, following in zip(script, [*script[1:], ""], strict=True):
        if line == "HOLD":
            tell("item/started", {"type": "reasoning", "id": "synthetic-hold"})
            steer = json.loads(sys.stdin.readline())
            send(id=steer["id"], result={"turnId": turn_id})
            continue
        _, tool, arguments = line.split(" ", 2)
        call: Frame = {"tool": tool, "arguments": json.loads(arguments), "namespace": None}
        item = {"type": "dynamicToolCall", "id": f"exec-{uuid.uuid4()}", **call}
        failed = {**item, "status": "failed", "contentItems": [], "success": False}
        tell("item/started", {**item, "status": "inProgress"})
        ids = {"threadId": THREAD, "turnId": turn_id, "callId": item["id"]}
        send(id=item["id"], method="item/tool/call", params={**ids, **call})
        if following == "LATE":
            say("I went on without the answer.")
            items.append(failed)
            end("completed")
            tell("item/completed", failed)
            return
        reply = wait_for(item["id"], turn_id, items)
        if reply is None:
            return
        if "method" in reply:
            items.append(failed)
            tell("item/completed", failed)
            send(id=reply["id"], result={})
            end("interrupted")
            return
        answer = reply["result"]
        items.append({**item, "status": "completed" if answer["success"] else "failed", **answer})
        tell("item/completed", items[-1])
        text = answer["contentItems"][0]["text"]
    say(text)
    end("completed")


def wait_for(request_id: str, turn_id: str, items: list[Frame]) -> Frame | None:
    """The app's answer, or its Stop; None when it has gone. A message meanwhile joins the turn."""
    for line in sys.stdin:
        frame = json.loads(line)
        if frame.get("method") == "turn/interrupt" or frame["id"] == request_id:
            return frame
        if frame.get("method") == "turn/steer":
            items.append({"type": "userMessage", "content": frame["params"]["input"]})
            send(id=frame["id"], result={"turnId": turn_id})
        elif "method" in frame:
            answer_other(frame)
    return None


def name_thread(params: Frame) -> None:
    assert params["threadId"] == THREAD
    with NAMES.open("a", encoding="utf-8") as names:
        names.write(params["name"] + "\n")


def answer_other(frame: Frame) -> None:
    """A request while a turn waits: the real Codex takes a name then too."""
    if frame.get("method") == "thread/name/set" and not NO_NAMES.exists():
        name_thread(frame["params"])
        send(id=frame["id"], result={})
    else:
        send(id=frame["id"], error={"code": -32601, "message": "Unknown method"})


def reach_usage_limit(turn_id: str, params: Frame) -> None:
    now = int(time.time())
    primary = {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": now + 3600}
    secondary = {"usedPercent": 40, "windowDurationMins": 10080, "resetsAt": now + 400_000}
    limits = {"limitId": "codex", "limitName": None, "primary": primary, "secondary": secondary}
    limits |= {"credits": None, "rateLimitReachedType": None}
    send(method="account/rateLimits/updated", params={"rateLimits": limits})
    error = {"codexErrorInfo": "usageLimitExceeded", "message": "Synthetic usage limit"}
    send(
        method="error",
        params={"threadId": THREAD, "turnId": turn_id, "willRetry": False, "error": error},
    )
    items = [{"type": "userMessage", "content": params["input"]}]
    finish({"id": turn_id, "status": "failed", "error": error, "items": items})


def main() -> None:
    launched: Frame = {}
    experimental = False
    assert ROOT.parent.name == "viki-e2e" and ROOT.name.isdecimal()
    assert Path(os.environ["CODEX_HOME"]) == Path.cwd() / "codex"
    for line in sys.stdin:
        request = json.loads(line)
        if "method" not in request:
            continue  # an answer after its turn: Codex ignores it
        params = request.get("params", {})
        result: Frame
        match request["method"]:
            case "initialize":
                experimental = params.get("capabilities", {}).get("experimentalApi") is True
                result = {
                    "userAgent": "viki-agent/0.166.0 (synthetic)",
                    "codexHome": os.environ["CODEX_HOME"],
                }
            case "initialized":
                continue
            case "account/read":
                result = {"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}
            case "account/rateLimits/read" if LIMITS.exists():
                result = json.loads(LIMITS.read_text(encoding="utf-8"))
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
            case "thread/start" if "dynamicTools" in params and not experimental:
                refusal = "thread/start.dynamicTools requires experimentalApi capability"
                send(id=request["id"], error={"code": -32600, "message": refusal})
                continue
            case "thread/start" | "thread/resume":
                assert params.get("threadId", THREAD) == THREAD
                launched = open_thread(params)
                if request["method"] == "thread/start":
                    TOOLS.write_text(json.dumps(params.get("dynamicTools", [])), encoding="utf-8")
                result = launched
            case "mcpServerStatus/list":
                assert params["threadId"] == THREAD
                result = {"data": [], "nextCursor": None}
            case "skills/list":
                (cwd,) = params["cwds"]
                assert cwd == launched.get("cwd", str(ROOT / "workspaces" / "vault"))
                names = [*(f"draft-{i}" for i in range(32)), "plan-review"]
                skills = [{"name": name, "enabled": True, "scope": "repo"} for name in names]
                result = {"data": [{"cwd": cwd, "skills": skills}]}
            case "thread/read":
                assert params["threadId"] == THREAD
                cwd = (
                    PROJECT_CWD.read_text(encoding="utf-8")
                    if PROJECT_CWD.exists()
                    else str(ROOT / "workspaces" / "vault")
                )
                result = {"thread": {"id": THREAD, "cwd": cwd}}
            case "thread/name/set" if not NO_NAMES.exists():
                name_thread(params)
                result = {}
            case "thread/list":
                # No native title for project tasks. The UI can still label the live turn.
                names = NAMES.read_text(encoding="utf-8").splitlines() if NAMES.exists() else []
                name = names[-1] if names else "Agenda edits"
                named = {"id": THREAD, "name": name, "preview": first()}
                result = {"data": [] if PROJECT_CWD.exists() else [named]}
            case "thread/turns/list":
                assert params["threadId"] == THREAD
                order = -1 if params["sortDirection"] == "desc" else 1
                result = page_of(saved_turns()[::order], params)
                result["data"] = [view_of(row, params["itemsView"]) for row in result["data"]]
            case "thread/items/list" if not NO_ITEM_PAGES.exists():
                assert params["threadId"] == THREAD
                (found,) = [row for row in saved_turns() if row["id"] == params["turnId"]]
                items = found["items"][:: -1 if params["sortDirection"] == "desc" else 1]
                result = page_of([{"turnId": found["id"], "item": item} for item in items], params)
            case "turn/start":
                turn(request, params, launched)
                continue
            case _:
                send(id=request["id"], error={"code": -32601, "message": "Unknown method"})
                continue
        send(id=request["id"], result=result)


if __name__ == "__main__":
    main()
