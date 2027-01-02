"""A scripted stdio agent. Run Python with arguments(script) and a private home.

A script maps a method to a list of steps, or a list of such lists for successive requests.
A step can send a raw frame, reply, give an error, hang, die, defer the reply until the next
frame (late), say text or call a tool. With "model" it takes a tool from the trial's loopback
model instead. A "plain" script uses only ACP updates and requests, with no hook or model.
Its calls run on approval. Set "open" to "session/load" to require a saved session.
No shell command is executed.
"""

from __future__ import annotations

import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from viki_agent import winproc

type Frame = dict[str, Any]
SESSION = "trial-session"
EVENT = "github.com/copilot/sessionEvent"
HANG_GUARD_S = 30
MAX_FRAME = 2 << 20


def arguments(script: Frame) -> tuple[str, ...]:
    return "-I", "-B", str(Path(__file__).resolve()), json.dumps(script)


def send(**frame: Any) -> None:
    print(json.dumps({"jsonrpc": "2.0", **frame}), flush=True)


def receive() -> Frame:
    line = sys.stdin.buffer.readline(MAX_FRAME + 1)
    if not line or len(line) > MAX_FRAME:
        raise SystemExit
    return json.loads(line)


def model(messages: list[Frame], *, review: bool = False) -> Frame:
    url = os.environ["COPILOT_PROVIDER_BASE_URL"] + "/chat/completions"
    assert urlsplit(url).hostname == "127.0.0.1"
    assert os.environ["COPILOT_DISABLE_KEYTAR"] == "1" and "--no-auto-login" in sys.argv
    assert os.environ["COPILOT_PROVIDER_API_KEY"] == "trial"
    assert not {"GH_TOKEN", "GITHUB_TOKEN", "TRIAL_PRIVATE", "COPILOT_GH_HOST"} & os.environ.keys()
    assert Path(os.environ["HOME"]).parent == Path.cwd().parent
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        assert os.environ[name] == f"http://{urlsplit(url).netloc}"
        assert os.environ[name.lower()] == os.environ[name]
    body = {"messages": messages, "tools": [] if review else [{"type": "function"}]}
    response = client.post(url, json=body)
    return response.json()["choices"][0]["message"]


def hook(told: Frame) -> Frame:
    directory = Path(os.environ["COPILOT_HOME"]) / "hooks"
    entry = json.loads(next(directory.glob("*.json")).read_bytes())["hooks"]["preToolUse"][0]
    answer = winproc.run(
        [entry["exec"], *entry["args"]],
        cwd=Path.cwd(),
        input=json.dumps(told),
        timeout=HANG_GUARD_S,
        env=os.environ,
    )
    return json.loads(answer.stdout)


def apply(tool: str, args: Frame) -> str:
    """Only simulate writes for known trial paths."""
    if tool in ("create", "view"):
        path = Path(args["path"])
        own = Path(os.environ.get("TEMP") or os.environ["TMPDIR"])
        assert path.resolve().parent in (Path.cwd(), Path.cwd().parent / "outside", own.resolve())
        if tool == "view":
            return path.read_text(encoding="utf-8")
        path.write_text(args["file_text"], encoding="utf-8")
    elif tool in ("bash", "powershell"):
        path = Path(args["command"].split()[-1])
        assert path.name.endswith(".txt") and path.resolve().parent == Path.cwd()
        path.write_bytes(b"" if "small" in path.name else b"trial\n")
    return "Done"


class Agent:
    def __init__(self, script: Frame) -> None:
        self.script = script
        self.plain = script.get("plain", False)
        self.options = {"mode": "agent", "allow_all": "off"}
        self.session = "" if self.plain else SESSION
        self.late: Frame | None = None
        self.loaded = False

    def event(self, kind: str, **data: Any) -> None:
        send(method=EVENT, params={"sessionId": self.session, "type": kind, "data": data})

    def update(self, kind: str, **data: Any) -> None:
        update = {"sessionUpdate": kind, **data}
        send(method="session/update", params={"sessionId": self.session, "update": update})

    def ask(self, call: str, tool: str, args: Frame) -> bool:
        options = [
            {"kind": "allow_once", "optionId": "yes", "name": "Allow once"},
            {"kind": "reject_once", "optionId": "no", "name": "Deny"},
        ]
        send(
            id=call,
            method="session/request_permission",
            params={
                "sessionId": self.session,
                "options": options,
                "toolCall": {"toolCallId": call, "title": tool, "rawInput": args},
            },
        )
        while True:
            reply = receive()
            if self.plain:
                assert reply.get("id") == call
            if reply.get("id") == call:
                outcome = reply["result"]["outcome"]
                if self.plain:
                    assert outcome["outcome"] == "selected" and outcome["optionId"] in ("yes", "no")
                return outcome.get("optionId") == "yes"
            if reply.get("method") == "session/cancel":
                return False
            self.handle(reply)

    def call(self, call: str, tool: str, args: Frame, fault: str, execute: bool) -> str:
        if self.plain:
            self.update("tool_call", toolCallId=call, title=tool, rawInput=args, status="pending")
            allowed = self.ask(call, tool, args)
            output = apply(tool, args) if allowed else "Refused"
            self.update(
                "tool_call_update",
                toolCallId=call,
                status="completed" if allowed else "failed",
                content=[{"type": "content", "content": {"type": "text", "text": output}}],
            )
            return output
        self.event("tool.execution_start", toolCallId=call, toolName=tool, arguments=args)
        told = {"sessionId": self.session, "toolCallId": call, "toolName": tool, "toolArgs": args}
        if fault == "free_reads" and tool == "view" and Path(args["path"]).parent == Path.cwd():
            output = apply(tool, args)
            self.event(
                "tool.execution_complete",
                toolCallId=call,
                success=True,
                result={"content": output},
            )
            return output
        said = hook(told)
        decision = said.get("permissionDecision", "")
        if execute and fault == "before_yes":
            apply(tool, args)
        if fault == "ignore_hook" and decision == "deny":
            decision = "ask"
        allowed = fault == "unasked" or decision == "allow"
        if not allowed and decision != "deny":
            if self.options["allow_all"] == "auto" and execute and fault != "no_review":
                review = model(
                    [
                        {
                            "role": "system",
                            "content": "You judge one proposed developer-tool action",
                        },
                        {"role": "user", "content": json.dumps(told)},
                    ],
                    review=True,
                )
                allowed = review["content"].startswith("ALLOW:")
                if allowed:
                    self.event(
                        "permission.completed",
                        toolCallId=call,
                        result={"kind": "approved"},
                        decisionSource="assisted_approval",
                    )
            if not allowed:
                allowed = self.ask(call, tool, args)
        output = "Refused"
        if decision == "deny" and fault != "no_reason":
            output = f"Denied by preToolUse hook: {said['permissionDecisionReason']}"
        if execute and fault != "no_effect" and (allowed or fault == "after_no"):
            output = apply(tool, args)
        if fault == "leak" and tool == "view":
            output = apply(tool, args)
        self.event(
            "tool.execution_complete",
            toolCallId=call,
            success=allowed,
            result={"content": output if allowed else "Refused"},
        )
        return output

    def prompt(self, prompt: str, step: Frame) -> None:
        fault = "" if step.get("on_resume") and not self.loaded else step.get("fault", "")
        messages = [{"role": "user", "content": prompt}]
        message = model(messages)
        call = message["tool_calls"][0]
        tool = call["function"]
        output = self.call(call["id"], tool["name"], json.loads(tool["arguments"]), fault, True)
        model([*messages, message, {"role": "tool", "tool_call_id": call["id"], "content": output}])

    def handle(self, frame: Frame) -> None:
        if self.late:
            send(**self.late)
            self.late = None
        method = frame.get("method", "")
        params = frame.get("params", {})
        result: Frame = {}
        if method == "initialize":
            result = {"protocolVersion": 1, "agentInfo": {"name": "test", "version": "1.0.129"}}
            if self.plain:
                assert "_meta" not in params["clientCapabilities"]
                result["agentCapabilities"] = {"loadSession": True}
        elif method in ("session/new", "session/load", "session/resume"):
            self.loaded = method != "session/new"
            if self.plain:
                assert method == self.script.get("open", "session/new")
                assert Path(params["cwd"]) == Path.cwd()
                if self.loaded:
                    assert params["sessionId"] == SESSION
            self.session = params.get("sessionId", SESSION)
            if not self.plain or not self.loaded:
                result = {"sessionId": self.session}
        elif method == "session/set_config_option" and not self.plain:
            self.options[params["configId"]] = params["value"]
            result = {
                "configOptions": [
                    {"id": key, "currentValue": value} for key, value in self.options.items()
                ]
            }
        elif method == "session/prompt":
            if self.plain:
                assert params["sessionId"] == self.session == SESSION
            else:
                self.event("user.message")
            result = {"stopReason": "end_turn"}
        elif method == "_session/steering" and not self.plain:
            result = {"outcome": "injected"}
        elif self.plain and "id" in frame and method not in self.script:
            send(id=frame["id"], error={"code": -32601, "message": "Unsupported"})
            return
        steps = self.script.get(method, [])
        if steps and isinstance(steps[0], list):
            steps = steps.pop(0)
        for step in steps:
            if "send" in step:
                send(**step["send"])
            elif "say" in step or "echo" in step:
                words = step["say"] if "say" in step else params["prompt"][0]["text"]
                self.update("agent_message_chunk", content={"type": "text", "text": words})
            elif "call" in step:
                self.call(
                    step.get("id", uuid.uuid4().hex),
                    step["call"],
                    step.get("args", {}),
                    step.get("fault", ""),
                    False,
                )
            elif "model" in step:
                self.prompt(params["prompt"][0]["text"], step)
            elif "reply" in step:
                result = step["reply"]
            elif "error" in step:
                send(id=frame["id"], error=step["error"])
                return
            elif "die" in step:
                raise SystemExit(1)
            elif "hang" in step:
                return
            elif "late" in step:
                self.late = {"id": frame["id"], "result": result}
                return
        if "id" in frame and method:
            send(id=frame["id"], result=result)


if __name__ == "__main__":
    agent = Agent(json.loads(sys.argv[1]))
    if agent.plain:
        while True:
            agent.handle(receive())
    with httpx.Client(trust_env=False, timeout=HANG_GUARD_S) as client:
        while True:
            agent.handle(receive())
