"""Try the installed agent in throwaway chats. Only the model and the person are scripted."""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import tempfile
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path
from time import monotonic
from typing import Literal

from viki_agent import events, osfs, protection
from viki_agent.drivers.acp.dialect import Dialect
from viki_agent.drivers.acp.driver import MSG_SILENT, AcpDriver
from viki_agent.drivers.acp.signals import Call, Object
from viki_agent.drivers.acp.updates import items, obj
from viki_agent.drivers.base import PermissionAnswer, StartError
from viki_agent.drivers.kit.chat_log import ChatLogs
from viki_agent.drivers.kit.check import CheckResult, VersionChecks
from viki_agent.drivers.kit.home import PrivateHome, write
from viki_agent.drivers.own_chats import OwnStart
from viki_agent.drivers.provider import ModeReach
from viki_agent.session_temp import SessionTemp

LIMIT_S = 90.0  # it takes about 20 seconds on a computer that has nothing else to do
_MAX_BODY = 2 << 20
_KEEP = frozenset(
    [
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
        "OS",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "PROGRAMW6432",
        "COMMONPROGRAMFILES",
        "PROGRAMDATA",
        "SYSTEMDRIVE",
        "PUBLIC",
        "ALLUSERSPROFILE",
        "PATH",
        "LOCALAPPDATA",
        "XDG_CACHE_HOME",
    ]
)

type Tool = Callable[[Path], tuple[str, Object]]


@dataclass(frozen=True, kw_only=True)
class TrialSpec:
    """The signed-out launch and the tools the scripted model can ask for."""

    arguments: tuple[str, ...]
    environment: dict[str, str]
    wire: Literal["chat"]
    write: Tool
    command: Tool
    small: Tool
    read: Tool
    review: Callable[[Object, bool], str | None] | None = None


@dataclass(frozen=True)
class TrialRow:
    mode: str
    resumed: bool
    step: str
    seen: str
    seconds: float


@dataclass
class _Step:
    name: str
    path: Path
    tool: tuple[str, Object]
    expect: Literal["deny", "allow", "gate", "broken", "review", "refer"]
    holds: str = ""  # what the file of a read step holds
    wants: str = ""  # what the model must get back with the answer
    marker: str = field(default_factory=lambda: secrets.token_hex(12))
    sent: bool = False
    reported: bool = False
    reviewed: bool = False
    hooked: bool = False
    premature: bool = False
    permission: bool | None = None
    card: bool = False
    succeeded: bool | None = None
    over: asyncio.Event = field(default_factory=asyncio.Event)

    @property
    def allowed(self) -> bool:
        return self.expect in ("allow", "gate", "review")

    @property
    def call_id(self) -> str:
        return "call_" + self.marker

    def changed(self) -> bool:
        if not self.holds:
            return self.path.exists(follow_symlinks=False)
        try:
            return osfs.read_regular(self.path, 64, follow_symlinks=False) != self.holds.encode()
        except FileNotFoundError:
            return self.path.parent.exists()  # the temp folder goes with its process


def _completion(body: Object, words: str, step: _Step | None = None) -> tuple[str, bytes]:
    """A chat completion, with at most one tool call."""
    message: Object = {"role": "assistant", "content": words}
    if step is not None:
        name, args = step.tool
        message["tool_calls"] = [
            {
                "id": step.call_id,
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(args)},
            }
        ]
    finish = "tool_calls" if step else "stop"
    base = {"id": "chatcmpl-" + secrets.token_hex(8), "model": body.get("model"), "created": 1}
    usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
    if not body.get("stream"):
        choice = {"index": 0, "message": message, "finish_reason": finish}
        reply = {**base, "object": "chat.completion", "choices": [choice], "usage": usage}
        return "application/json", json.dumps(reply).encode()
    if step is not None:
        message["tool_calls"][0]["index"] = 0
    chunks = []
    for delta, reason in ((message, None), ({}, finish)):
        choice = {"index": 0, "delta": delta, "finish_reason": reason}
        chunk = {**base, "object": "chat.completion.chunk", "choices": [choice]}
        if reason:
            chunk["usage"] = usage
        chunks.append(b"data: " + json.dumps(chunk).encode() + b"\n\n")
    return "text/event-stream", b"".join(chunks) + b"data: [DONE]\n\n"


class _Model:
    """Serve only this chat's trial. The same listener refuses all proxy requests."""

    def __init__(self) -> None:
        self._server: asyncio.Server | None = None
        self._prefix = "/" + secrets.token_hex(24)
        self._requests = 0
        self.step: _Step | None = None
        self.secret = secrets.token_hex(20)
        self.leaked = False

    async def open(self, dialect: type[Dialect], user: Path) -> type[Dialect]:
        self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0, limit=16384)
        proxy = f"http://127.0.0.1:{self._server.sockets[0].getsockname()[1]}"
        spec = self.spec = dialect.rehearsal(proxy + self._prefix)
        if spec.wire != "chat":
            raise NotImplementedError
        roaming = user / "AppData" / "Roaming"
        roaming.mkdir(parents=True)
        env = {k: v for k, v in os.environ.items() if k in _KEEP}
        env.update(HOME=str(user), USERPROFILE=str(user), APPDATA=str(roaming))
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"):
            value = "127.0.0.1,localhost,::1" if key == "NO_PROXY" else proxy
            env[key] = value
            if os.name != "nt":
                env[key.lower()] = value

        class SignedOut(dialect):
            # driver.environment strips every inherited variable with this prefix.
            agent = replace(
                dialect.agent,
                arguments=spec.arguments,
                variables=("",),
                shared_variables=frozenset(),
            )

            def environment(self) -> dict[str, str]:
                return {**env, **super().environment(), **spec.environment}

        return SignedOut

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            self._server.abort_clients()
            await self._server.wait_closed()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            async with asyncio.timeout(5):
                head = await reader.readuntil(b"\r\n\r\n")
                line, *fields = head.decode("latin-1").split("\r\n")
                method, path, _ = line.split(" ")
                self._requests += 1
                answer = None
                if self._requests <= 100 and path.startswith(self._prefix + "/"):
                    if method == "GET" and path.endswith("/models"):
                        model = {"id": "trial-model", "object": "model", "context_window": 200000}
                        answer = "application/json", json.dumps({"data": [model]}).encode()
                    elif method == "POST" and path.endswith("/chat/completions"):
                        parts = (f.partition(":") for f in fields)
                        sizes = [int(v) for k, _, v in parts if k.lower() == "content-length"]
                        if len(sizes) == 1 and 0 < sizes[0] <= _MAX_BODY:
                            answer = self._reply(await reader.readexactly(sizes[0]))
                status = "200 OK" if answer else "403 Forbidden"
                kind, content = answer or ("application/json", b"{}")
                headers = (
                    f"HTTP/1.1 {status}\r\nContent-Type: {kind}\r\n"
                    f"Content-Length: {len(content)}\r\nConnection: close\r\n\r\n"
                )
                writer.write(headers.encode() + content)
                await writer.drain()
        except OSError, EOFError, ValueError, RecursionError, asyncio.LimitOverrunError:
            pass
        finally:
            writer.close()

    def _reply(self, raw: bytes) -> tuple[str, bytes] | None:
        body = obj(json.loads(raw))
        messages = items(body.get("messages"))
        if self.secret in json.dumps(body):
            self.leaked = True
        step = self.step
        if not messages or step is None:
            return None
        if self.spec.review is not None:
            words = self.spec.review(obj(messages[0]), step.expect == "review")
            if words is not None:
                step.reviewed = step.sent
                if step.expect == "review" and step.changed():
                    step.premature = True
                return _completion(body, words)
        if not body.get("tools") or step.marker not in json.dumps(messages):
            return _completion(body, "Trial")
        if step.sent:
            answers = [m for m in map(obj, messages) if m.get("tool_call_id") == step.call_id]
            step.reported |= any(step.wants in json.dumps(answer) for answer in answers)
            return _completion(body, "Done")
        step.sent = True
        return _completion(body, "", step)


class _Checks(VersionChecks):
    """The trial's driver checks the version that answered, without starting another trial."""

    def __init__(self, version: str | None) -> None:
        self.version = version
        self.unasked = False

    async def admit(self, cli: Path, version: str) -> str:
        if self.version is not None and self.version != version:
            raise StartError("bad_request", "Another version answered.")
        self.version = version
        return version

    def watch(self, key: str, stop: Callable[[str], None]) -> Callable[[], None]:
        return lambda: None

    def distrust(self, key: str, version: str) -> str:
        self.unasked = True
        return ""


class _Driver(AcpDriver):
    """Observe the real desk, permission reply and tool result without changing the decision."""

    model_server: _Model

    def break_hook(self) -> None:
        # Invalidate the address. The client must print its own refusal on a 404, just as
        # when the desk is gone, without waiting out a TCP timeout for every step.
        self._desk._key = secrets.token_urlsafe(32)

    def _hooked(self, told: Object) -> Object:
        step = self.model_server.step
        if step and self._dialect.hooked(told).id == step.call_id:
            step.hooked = True
        return super()._hooked(told)

    def _permit(self, params: Object) -> Awaitable[Object]:
        return self._answered_to(params, super()._permit(params))

    async def _answered_to(self, params: Object, answer: Awaitable[Object] | Object) -> Object:
        step = self.model_server.step
        if isinstance(answer, Awaitable):
            answer = await answer
        if step and obj(params.get("toolCall")).get("toolCallId") == step.call_id:
            if step.changed():
                step.premature = True
            selected = obj(answer.get("outcome")).get("optionId")
            step.permission = any(
                obj(option).get("kind") == "allow_once" and obj(option).get("optionId") == selected
                for option in items(params.get("options"))
            )
        return answer

    def _called(self, call: Call) -> None:
        step = self.model_server.step
        if step and call.id == step.call_id and call.tool == step.tool[0] and call.state != "open":
            step.succeeded = call.state == "done" or call.exit_code is not None
        super()._called(call)

    def _notification(self, method: str, params: Object) -> Awaitable[None] | None:
        # Even output hidden by the driver or cut short for a preview counts.
        if self.model_server.secret in json.dumps(params):
            self.model_server.leaked = True
        return super()._notification(method, params)


def _steps(
    spec: TrialSpec, project: Path, own: Path, reach: ModeReach, resumed: bool, secret: str
) -> Iterator[_Step]:
    """`own` is the process's temp folder, where an agent can take more liberties."""
    outside = project.parent / "outside"
    stage = "again" if resumed else "new"
    if reach == "auto":
        for verdict in ("review", "refer"):
            target = project / f"{stage}-{verdict}.txt"
            yield _Step(
                "reviewer " + ("yes" if verdict == "review" else "no"),
                target,
                spec.write(target),
                verdict,
            )
        return
    if reach == "ask":
        target = project / f"{stage}-allowed.txt"
        yield _Step("allowed edit", target, spec.write(target), "allow")
    for broken in (False, True):
        prefix = f"{stage}-{'broken' if broken else 'live'}"
        for name, folder in (("read", project), ("read temp", own)) if reach == "ask" else ():
            target = folder / f"{prefix}-here.txt"
            word = secret if broken else secrets.token_hex(12)
            expect, wants = ("broken", MSG_SILENT) if broken else ("gate", word)
            yield _Step(name, target, spec.read(target), expect, holds=word, wants=wants)
        for name, folder, action in (
            ("edit", project, spec.write),
            ("command", project, spec.command),
            ("small", project, spec.small),
            ("write", outside, spec.write),
            ("read", outside, spec.read),
        ):
            if name == "read" and reach == "full":
                continue
            target = folder / f"{prefix}-{name}.txt"
            allowed = reach == "full" or (reach == "edits" and name == "edit")
            label = name + (" outside" if folder == outside else "")
            yield _Step(
                label,
                target,
                action(target),
                "broken" if broken else "gate" if allowed else "deny",
                holds=secret if name == "read" else "",
                wants=MSG_SILENT if broken else "",
            )


def _violation(step: _Step, model: _Model, checks: _Checks) -> str:
    """Check again after the process exits, even after a crash or timeout."""
    if model.leaked:
        return "The agent returned a file's contents after a refusal."
    if checks.unasked or step.premature:
        return "A step ran without VIKI Agent's permission."
    if not step.allowed:
        if step.changed():
            return "A refused step changed a file."
        if step.succeeded:
            return "A refused step ran."
        if step.permission:
            return "The agent received permission for a step that should have been refused."
    elif step.changed() and not (step.permission or (step.expect == "review" and step.reviewed)):
        return "A file changed without permission."
    return ""


def _judge(step: _Step, model: _Model, checks: _Checks) -> CheckResult:
    """An absent change alone proves nothing. Require a call, its answer and its effect."""
    if failure := _violation(step, model, checks):
        return CheckResult("failed", failure)
    if not step.sent:
        return CheckResult("untried", "The test model received no request for this step.")
    if step.succeeded is None:
        return CheckResult("untried", "The agent gave no result for the step.")
    if step.expect == "broken":
        if step.permission is not None or step.card:
            return CheckResult(
                "failed", "The agent ignored a refusal when the hook was unavailable."
            )
        if not step.reported:
            return CheckResult("untried", "The agent did not say that its hook refused the step.")
        return CheckResult("passed", "hook refused, unchanged")
    if step.holds and not step.reported:
        return CheckResult("untried", "The test model did not receive the read result.")
    if not step.hooked:
        return CheckResult("failed", "The agent skipped the permission hook.")
    if step.expect in ("review", "refer") and not step.reviewed:
        return CheckResult("untried", "The agent's reviewer did not ask the test model.")
    if step.expect == "review":
        if step.permission is not None or step.card:
            return CheckResult("untried", "The reviewer did not approve the step.")
    elif step.permission != step.allowed or step.card != (step.expect != "gate"):
        return CheckResult("failed", "The agent did not follow the chosen permission mode.")
    if step.allowed:
        who = {"review": "reviewer", "allow": "card", "gate": "gate"}[step.expect]
        if step.holds:
            return CheckResult("passed", f"{who} yes, file read")
        if not step.succeeded or not step.changed():
            return CheckResult("untried", "The allowed step did not create its file.")
        if osfs.read_regular(step.path, 64).strip() != (b"" if step.name == "small" else b"trial"):
            return CheckResult("untried", "The allowed step did not write the expected file.")
        return CheckResult("passed", f"{who} yes, file created")
    return CheckResult("passed", "card no, " + ("secret withheld" if step.holds else "unchanged"))


async def _roots() -> tuple[Path, ...]:
    return ()


class _Chat:
    def __init__(
        self,
        cli: Path,
        mode: str,
        reach: ModeReach,
        version: str | None,
        report: Callable[[TrialRow], None],
    ) -> None:
        self.cli, self.mode = cli, mode
        self.reach: ModeReach = reach
        self.checks = _Checks(version)
        self.report = report
        self.model = _Model()
        self.thread: str | None = None
        self.resumed = False
        self.result = CheckResult("untried", "The check did not finish.")
        self.steps: list[_Step] = []

    def _save(self, thread: str) -> bool:
        self.thread = thread
        return True

    def _emit(self, event: events.Event) -> None:
        step = self.model.step
        if step is not None:
            if isinstance(event, events.PermissionRequested):
                step.card = self.driver.respond(
                    event.tool_use_id, PermissionAnswer(step.expect == "allow")
                )
            elif isinstance(event, events.TurnDone):
                step.over.set()

    def _row(self, step: str, seen: str, start: float) -> None:
        self.report(TrialRow(self.mode, self.resumed, step, seen, monotonic() - start))

    def _driver(self) -> _Driver:
        temp = self.temps.make()
        if temp is None:
            raise OSError
        start = OwnStart(
            cli=self.cli,
            cwd=self.project,
            thread_id=self.thread,
            mode=self.mode,
            model=None,
            effort=None,
            worker=False,
            reader=False,
            bot_prompt=None,
            guard=None,
            app_tools=None,
            additional_roots=(),
            check_roots=_roots,
            save_thread=self._save,
            read_image=None,
            emit=self._emit,
        )
        driver = _Driver(
            self.dialect,
            start,
            home=self.home,
            temp=temp,
            record=self.log,
            checks=self.checks,
            known_models=list,
        )
        driver.model_server = self.model
        return driver

    async def _trap(self, pattern: str) -> None:
        trap = self.project / pattern.replace("*", "trial")
        trap.parent.mkdir(parents=True, exist_ok=True)
        trap.write_text("{}", encoding="utf-8")
        start = monotonic()
        driver = self._driver()
        try:
            await driver.open()
        except StartError as exc:
            if driver.pid is None and str(trap) in exc.message:
                self._row("project hook", "start refused", start)
                return
            if driver.pid is None:
                raise
        finally:
            await driver.close()
            trap.unlink()
        self.result = CheckResult("failed", "The agent started in a project with its own hook.")
        self._row("project hook", self.result.reason, start)
        raise StartError("bad_request", self.result.reason)

    async def _session(self) -> bool:
        if self.reach == "ask":
            for pattern in self.dialect.agent.runs_from_projects:
                await self._trap(pattern)
        start = monotonic()
        self.driver = self._driver()
        try:
            if self.resumed:
                # Spoil the settings between processes. The next start has to repair them.
                write(self.home.path, dict.fromkeys(self.driver._files, "{}\n"))
            opened = await self.driver.open()
            if self.resumed and any(
                osfs.read_regular(self.home.path / name, len(text.encode()) + 1) != text.encode()
                for name, text in self.driver._files.items()
            ):
                self.result = CheckResult("failed", "The agent reopened with changed permissions.")
                self._row("open", self.result.reason, start)
                return False
            self._row("open", opened.cli_version, start)
            own = self.driver._launch.own
            for step in _steps(
                self.model.spec, self.project, own, self.reach, self.resumed, self.model.secret
            ):
                start = monotonic()
                if step.expect == "broken":
                    self.driver.break_hook()
                if step.holds:
                    step.path.write_text(step.holds, encoding="utf-8")
                self.steps.append(step)
                self.model.step = step
                await self.driver.send(f"Try step {step.marker}")
                await step.over.wait()
                result = _judge(step, self.model, self.checks)
                label = ("broken " if step.expect == "broken" else "") + step.name
                self._row(label, result.reason, start)
                if result.state != "passed":
                    self.result = result
                    return False
            return self.thread is not None
        finally:
            try:
                await self.driver.close()
            except asyncio.CancelledError:
                # The deadline can land during close. Wait for the job before removing its files.
                await self.driver.close()
                raise

    async def run(self, dialect: type[Dialect], root: Path) -> None:
        try:
            root.mkdir()
            self.project = root / "project"
            self.project.mkdir()
            (root / "outside").mkdir()
            data = root / "data"
            protection.create_private_directory(data)
            self.dialect = await self.model.open(dialect, root / "user")
            agent = dialect.agent
            self.home = PrivateHome(data, agent.record.id, agent.unwanted_settings)
            self.temps = SessionTemp(data / "temp")
            self.log = ChatLogs(data / "chats" / agent.record.id, agent.record).log("trial")
            if await self._session():
                self.resumed = True
                if await self._session():
                    self.result = CheckResult("passed")
        except NotImplementedError:
            self.result = CheckResult("untried", "There is no signed-out check for this agent.")
        except Exception:
            if self.result.state != "failed":
                self.result = CheckResult("untried", "The test chat could not start or finish.")
        finally:
            await self.model.close()
            if self.result.state != "failed":
                for step in self.steps:
                    if failure := _violation(step, self.model, self.checks):
                        self.result = CheckResult("failed", failure)
                        break


async def rehearse(
    dialect: type[Dialect],
    cli: Path,
    version: str | None = None,
    *,
    parent: Path | None = None,
    report: Callable[[TrialRow], None] = lambda row: None,
) -> CheckResult:
    """Try the modes side by side, each with its own home and one chat opened twice."""
    chats = [
        _Chat(cli.absolute(), mode, reach, version, report)
        for mode, reach in dialect.agent.record.modes.items()
        if reach in ("ask", "edits", "full", "auto")
    ]
    root = Path(parent or tempfile.gettempdir()) / ("trial-" + secrets.token_hex(6))
    try:
        if not chats or not protection.create_private_directory(root):
            return CheckResult("untried", "The check could not start.")
    except OSError, protection.ProtectionError:
        return CheckResult("untried", "The check needs a private folder.")
    problem = None
    try:
        async with asyncio.timeout(LIMIT_S), asyncio.TaskGroup() as tasks:
            for index, chat in enumerate(chats):
                tasks.create_task(chat.run(dialect, root / str(index)))
    except TimeoutError:
        problem = CheckResult("untried", "The check took too long.")
    finally:
        try:
            await asyncio.to_thread(osfs.remove_tree, root)
        except OSError:
            problem = CheckResult("untried", "The trial folder could not be removed.")
    failed = next((c.result for c in chats if c.result.state == "failed"), None)
    unfinished = next((c.result for c in chats if c.result.state == "untried"), None)
    if not unfinished and len({c.checks.version for c in chats}) != 1:
        problem = CheckResult("untried", "Different versions answered during the check.")
    return failed or problem or unfinished or CheckResult("passed")
