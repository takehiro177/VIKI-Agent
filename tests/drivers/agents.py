"""The chat agents as fakes that share one small vocabulary, for chat and account tests.

A test says what the agent does with a prompt (`Turn`) and how its chat starts (`Chat`). Each
class here turns that into its own agent's frames and builds the real driver over them, so only
the process is fake (`replay.FakeSpawner`). A new chat provider adds one class to `AGENTS`.
"""

from __future__ import annotations

import asyncio
import itertools
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, ClassVar, Literal

import anyio
import pytest
from claude_agent_sdk import ClaudeSDKError

from tests.app import test_codex_account as account_frames
from tests.conversations.test_session import interrupt_ack, interrupt_in
from tests.drivers import test_claude_app_tools as claude_tools
from tests.drivers import test_codex_app_tools as codex_tools
from tests.drivers.acp import test_driver as copilot_frames
from viki_agent import protection, winproc
from viki_agent.app.settings import McpOff
from viki_agent.drivers import setup
from viki_agent.drivers.account import AccountWindow, AskedAccount
from viki_agent.drivers.acp import driver as acp_driver
from viki_agent.drivers.acp.account import AcpAccount
from viki_agent.drivers.acp.dialect import AUTH_REQUIRED
from viki_agent.drivers.acp.driver import AcpDriver
from viki_agent.drivers.app_tools import AppTools
from viki_agent.drivers.base import (
    AgentDriver,
    ContextDriver,
    InventoryDriver,
    McpControlDriver,
    ModeDriver,
    PermissionDetailsDriver,
    RunsDriver,
    SendError,
    SkillsDriver,
    StartFactsDriver,
    SteerDriver,
    TurnChoiceDriver,
    TurnInputDriver,
)
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import AUTH_FAILED, ClaudeDriver, DriverConfig
from viki_agent.drivers.codex import account as codex_account
from viki_agent.drivers.codex import driver as codex_driver
from viki_agent.drivers.codex import transport as codex_transport
from viki_agent.drivers.codex.driver import CodexDriver
from viki_agent.drivers.copilot.dialect import COPILOT_AGENT, CopilotDialect
from viki_agent.drivers.images import ReadImage
from viki_agent.drivers.kit import rpc
from viki_agent.drivers.kit.chat_log import ChatLogs
from viki_agent.drivers.kit.check import CheckResult, VersionChecks
from viki_agent.drivers.kit.home import PrivateHome
from viki_agent.drivers.own_chats import OwnStart
from viki_agent.drivers.setup import provider_account
from viki_agent.events import (
    AgentProvider,
    CodexModelOption,
    Event,
    Question,
    SessionStarted,
    TurnDone,
)
from viki_agent.messaging.bot_fence import FenceRoots, WriteFence
from viki_agent.session_temp import SessionTemp

from replay import (
    SID,
    Entry,
    FakeArgs,
    FakeChild,
    FakeSpawner,
    Frame,
    expect,
    init_frame,
    out,
    permission_response_in,
    result_frame,
    text_delta,
    user_in,
)

SOON_S = 0.05  # how long a driver waits for a silent agent after `Agent.hurry`
CHAT = SID
COPY = "44444444-4444-4444-8444-444444444444"
STEER = "22222222-2222-4222-8222-222222222222"
RESETS_AT = 1_800_000_000
LATE = out({"type": "fake.sleep", "s": SOON_S})

Gap = Literal[
    "record", "failure reason", "copy", "question", "bots", "work", "app tools", "reset time"
]
Heard = Literal[
    "targets turn", "prompt", "answer", "choice", "result", "stop", "model", "chat", "folder"
]
Tool = Literal["command", "edit", "web", "MCP"]


@dataclass(frozen=True)
class Turn:
    """What the agent does with one prompt: it says something, and it may then call an app tool,
    use a tool of its own without asking, ask to run a command or ask the owner a question, and
    meet a message sent while it works, before it ends. `late`: it takes a moment to pick the
    prompt up. It ends `unchecked` when it runs a command it never asked about, which stops a
    checked Bot's turn."""

    says: str = "Done."
    follow_up: str | None = None  # a reply the agent starts when its background work ends
    late: bool = False
    asks: str | None = None
    question: Question | None = None
    uses: Tool | None = None
    calls: Literal["hand_over"] | None = None
    steer: Literal["takes", "refuses"] | None = None
    ends: Literal[
        "done", "failed", "signed out", "limit", "stopped", "ignores stop", "unchecked", "never"
    ] = "done"

    @property
    def waits_for_answer(self) -> bool:
        asked = self.asks is not None or self.question is not None
        return asked and self.ends not in ("stopped", "never")

    def question_input(self) -> Frame:
        assert self.question
        return {
            "header": self.question.header,
            "question": self.question.question,
            "options": [
                {"label": o.label, "description": o.description} for o in self.question.options
            ],
        }


@dataclass(frozen=True)
class Chat:
    """How a chat starts. `gone`: the agent no longer has the saved chat. `silent`: it never
    answers the handshake. With `stays` its process ignores a closed input. `tools` are the app's
    own, and `check_roots` is what an agent that pins its folders asks before it sends."""

    turns: tuple[Turn, ...] = ()
    start: Literal["new", "saved", "copy", "gone", "silent"] = "new"
    folder: Path | None = None
    stays: bool = False
    change_model: bool = False
    tools: AppTools | None = None
    read_image: ReadImage | None = None
    check_roots: Callable[[], Awaitable[tuple[Path, ...]]] | None = None


class Run:
    """One chat: the real driver, every event it emitted and everything its agent heard."""

    driver: AgentDriver
    begun: SessionStarted
    started_in: Path

    def __init__(self, agent: Agent, script: Iterator[Entry], **options: Any) -> None:
        self.agent = agent
        self.script = list(script)
        self.events: list[Event] = []
        self.sent = 0
        self.overdue: list[str] = []  # requests still waiting when a turn ended
        self._spawner = FakeSpawner(self.script, **options)
        self._changed = asyncio.Event()
        self.paused = asyncio.Event()

    def emit(self, event: Event) -> None:
        self.events.append(event)
        if isinstance(event, TurnDone):
            self.overdue += self.driver.pending()
        self._changed.set()

    def of[E: Event](self, kind: type[E]) -> list[E]:
        return [event for event in self.events if isinstance(event, kind)]

    async def until[E: Event](self, kind: type[E], count: int = 1) -> E:
        while len(found := self.of(kind)) < count:
            self._changed.clear()
            await self._changed.wait()
        return found[count - 1]

    async def open(self) -> None:
        self.begun = await self.driver.open()

    async def send(self, text: str) -> None:
        await self.driver.send(text)
        self.sent += 1

    async def spawn(self, argv: Sequence[str], cwd: Path, env: Mapping[str, str]) -> FakeChild:
        self.started_in = cwd
        child = await self._spawner(argv, cwd, env)

        def pause(_seconds: float, resume: Callable[[], None]) -> None:
            # Let the test press Stop between the prompt and the first reply frame.
            self.paused.set()
            asyncio.get_running_loop().call_soon(resume)

        child.process.replayer._schedule = pause
        return child

    @property
    def child(self) -> FakeChild:
        (child,) = self._spawner.children
        return child

    @property
    def received(self) -> list[Frame]:
        return self.child.process.replayer.seen

    def heard(self, kind: Heard) -> list[Any]:
        said = [fact for frame in self.received for fact in self.agent.heard(frame)]
        return [value for name, value in said if name == kind]


AccountScript = Literal["no CLI", "signed out", "ready", "signs in"]


@dataclass(frozen=True)
class Account:
    """The real service, what its process reports and the sign-in it was asked to start."""

    service: AskedAccount
    version: str
    models: list[CodexModelOption]
    windows: list[AccountWindow] | None
    opened: list[str]
    login_started: Callable[[], bool]
    complete: Callable[[], None]
    wait_closed: Callable[[], Awaitable[object]]
    closed: Callable[[], bool]


class Agent(ABC):
    name: ClassVar[AgentProvider]
    follows_up: ClassVar[bool] = False  # background work can start another reply
    mode: ClassVar[str]  # the permission mode in which it asks before a command
    offers: ClassVar[frozenset[type]]  # the optional protocols of `drivers/base.py`
    gaps: ClassVar[Mapping[Gap, str]]  # what it cannot do, and why
    gone: ClassVar[type[Exception]]  # what a send raises once its process has ended

    def __init__(self, monkeypatch: pytest.MonkeyPatch, root: Path) -> None:
        self._patch = monkeypatch
        self._root = root
        self.folder = root / "project"
        self.folder.mkdir()

    @abstractmethod
    def account(self, says: AccountScript) -> Account | None:
        """The agent's own account over a scripted process, if it has one."""

    @abstractmethod
    def start(self, chat: Chat) -> Run:
        """The chat, ready to open."""

    @abstractmethod
    def hurry(self) -> None:
        """From now on, stop waiting for a silent agent after `SOON_S`."""

    @abstractmethod
    def heard(self, frame: Frame) -> Iterator[tuple[Heard, Any]]:
        """What one frame told the agent."""

    @abstractmethod
    def chat_id(self, run: Run) -> str:
        """The chat the agent was started for."""

    @abstractmethod
    def folders(self, run: Run) -> list[str | Path]:
        """Every folder the agent was told to work in."""

    def copied_from(self, run: Run) -> str | None:
        """The chat this one starts as a copy of."""
        return None

    def misheard(self, run: Run) -> list[Frame]:
        """What the driver sent although the script names something else. The replay engine tells
        Claude Code's frames apart itself."""
        return []


class ClaudeAgent(Agent):
    name = "claude"
    mode = "default"
    offers = frozenset(
        {
            ContextDriver,
            InventoryDriver,
            McpControlDriver,
            ModeDriver,
            PermissionDetailsDriver,
            RunsDriver,
            StartFactsDriver,
            SteerDriver,
            TurnInputDriver,
        }
    )
    gaps = {
        "record": "the app picks the chat's id and saves it before the start",
        "failure reason": "Claude Code writes the reason into its reply",
    }
    gone = ClaudeSDKError  # the SDK's own; a new driver raises SendError

    def account(self, says: AccountScript) -> None:
        assert provider_account(self.name, self._root) is None

    def start(self, chat: Chat) -> Run:
        saved_chats = self._root / "no chats" if chat.start == "gone" else None
        run = Run(self, self._script(chat), ignore_eof=chat.stays, state_dir=saved_chats)
        folder = chat.folder or self.folder
        if chat.start == "copy":
            launch = Launch(COPY, fork_of=CHAT, cwd=folder)
        else:
            launch = Launch(CHAT, resume=chat.start in ("saved", "gone"), cwd=folder)
        self._driver = run.driver = ClaudeDriver(
            launch,
            mode=self.mode,
            effort="low",
            model=None,
            config=DriverConfig(
                cli=("claude.exe",),
                vault=self._root,
                env={},
                cli_version="2.1.358",
                spawner=run.spawn,
                resolve_attachment=chat.read_image,
                grace_s=SOON_S,
                poll_s=SOON_S,
                app_tools=chat.tools,
            ),
            emit=run.emit,
        )
        return run

    def hurry(self) -> None:
        if self._driver.alive:
            self._driver._control._timeout = SOON_S
            return
        # The SDK alone bounds the handshake: at least 60 s, whatever the caller asks for.
        bounded = anyio.fail_after
        self._patch.setattr(anyio, "fail_after", lambda _seconds: bounded(SOON_S))

    def heard(self, frame: Frame) -> Iterator[tuple[Heard, Any]]:
        if frame["type"] == "user":
            yield "prompt", frame["message"]["content"]
            yield "chat", frame["session_id"]
            if frame.get("uuid") == STEER:
                # A queued user message names the command, without a turn id.
                assert frame["priority"] == "next"
                yield "targets turn", False
        elif frame["type"] == "control_response":
            reply = frame["response"]["response"]
            if frame["response"]["request_id"].startswith("call-"):
                result = reply["mcp_response"]["result"]
                yield "result", (result["content"][0]["text"], not result["isError"])
            elif "answers" in reply.get("updatedInput", {}):
                updated = reply["updatedInput"]
                yield "choice", updated["answers"][updated["questions"][0]["question"]]
            elif "behavior" in reply:
                yield "answer", reply["behavior"] == "allow"
        elif frame["request"]["subtype"] == "interrupt":
            yield "stop", None
        elif frame["request"]["subtype"] == "set_model":
            yield "model", frame["request"]["model"]

    def chat_id(self, run: Run) -> str:
        chat = FakeArgs.parse(run.child.argv).live_session_id
        assert chat is not None
        return chat

    def folders(self, run: Run) -> list[str | Path]:
        return [run.started_in]

    def copied_from(self, run: Run) -> str | None:
        argv = run.child.argv
        return FakeArgs.parse(argv).resume if "--fork-session" in argv else None

    def _script(self, chat: Chat) -> Iterator[Entry]:
        if chat.start == "silent":
            request = {"subtype": "initialize"}
            yield expect({"type": "control_request", "request_id": "hello", "request": request})
        for number, turn in enumerate(chat.turns, 1):
            if turn.calls:
                yield from claude_tools.BEGIN[:-1]  # _turn sends init
            else:
                yield user_in()
            yield from self._turn(turn, f"msg_{number}", f"ask_{number}")

    def _turn(self, turn: Turn, message: str, ask: str) -> Iterator[Entry]:
        if turn.late:
            yield LATE
        yield out(init_frame())
        start = {"type": "message_start", "message": {"id": message}}
        yield out({"type": "stream_event", "event": start, "session_id": SID})
        yield out(text_delta(turn.says))
        if turn.calls:
            yield claude_tools.block()
            yield claude_tools.call()
            yield claude_tools.reply("call-toolu_1")
        if turn.uses:
            name, data = {
                "command": ("Bash", {"command": "git status"}),
                "edit": ("Edit", {"file_path": "note.md", "old_string": "a", "new_string": "b"}),
                "web": ("WebSearch", {"query": "notes"}),
                "MCP": ("mcp__notes__list", {}),
            }[turn.uses]
            use = {"type": "tool_use", "id": f"toolu_{ask}", "name": name, "input": data}
            block = {"id": message, "role": "assistant", "content": [use]}
            yield out(
                {
                    "type": "assistant",
                    "message": block,
                    "parent_tool_use_id": None,
                    "session_id": SID,
                }
            )
        if turn.asks is not None or turn.question:
            request = {
                "subtype": "can_use_tool",
                "tool_name": "AskUserQuestion" if turn.question else "Bash",
                "input": {"questions": [turn.question_input() | {"multiSelect": False}]}
                if turn.question
                else {"command": turn.asks},
                "tool_use_id": f"toolu_{ask}",
            }
            yield out({"type": "control_request", "request_id": ask, "request": request})
        if turn.waits_for_answer:
            yield permission_response_in(ask)
        if turn.steer is not None:
            yield user_in()
            state = "started" if turn.steer == "takes" else "refused"
            yield out({"type": "command_lifecycle", "command_uuid": STEER, "state": state})
        if turn.ends in ("stopped", "ignores stop"):
            yield interrupt_in()
        if turn.ends in ("ignores stop", "never"):
            return
        if turn.ends == "stopped":
            yield interrupt_ack()
            if turn.asks is not None or turn.question:
                yield out({"type": "control_cancel_request", "request_id": ask})
            stopped = result_frame(subtype="error_during_execution")
            yield out({**stopped, "is_error": True, "terminal_reason": "aborted_streaming"})
            return
        if turn.ends == "limit":
            limit = {"status": "rejected", "resetsAt": RESETS_AT, "rateLimitType": "five_hour"}
            yield out({"type": "rate_limit_event", "rate_limit_info": limit, "session_id": SID})
        reply = {
            "type": "assistant",
            "message": {"id": message, "content": [{"type": "text", "text": turn.says}]},
            "parent_tool_use_id": None,
            "session_id": SID,
        }
        if turn.ends != "done":
            flags = {"signed out": AUTH_FAILED, "limit": "rate_limit", "failed": "server_error"}
            reply["error"] = flags[turn.ends]
        yield out(reply)
        yield out({**result_frame(), "is_error": turn.ends != "done"})


THREAD = "018d1234-7777-7999-8aaa-123456789012"


class ThreadAgent(Agent):
    """An agent that gives the app a thread to save and takes numbered requests."""

    gone = SendError
    disk_full = False

    @abstractmethod
    def _script(self, chat: Chat) -> Iterator[Entry]: ...

    def play(self, chat: Chat) -> Run:
        self.records: list[str] = []
        self._numbers = itertools.count(1)
        run = Run(self, self._script(chat), ignore_eof=chat.stays)
        self._patch.setattr(winproc, "spawn", run.spawn)
        return run

    def save(self, thread: str) -> bool:
        if self.disk_full:
            raise OSError("synthetic: the disk is full")
        self.records.append(thread)
        return True

    def misheard(self, run: Run) -> list[Frame]:
        # Frames have no `type`, so the replay engine lets any of them pass for the next.
        wanted = [entry["frame"] for entry in run.script if entry["dir"] == "in"]
        pairs = itertools.zip_longest(run.received, wanted)
        return [got for got, want in pairs if got is not None and not _holds(got, want)]

    def _call(self, method: str, *reply: Entry | Frame, **params: object) -> Iterator[Entry]:
        """A call with at least these parameters, then whole entries or the numbered answer."""
        number = next(self._numbers)
        yield expect({"id": number, "method": method, **({"params": params} if params else {})})
        for item in reply:
            yield item if "dir" in item else out({"id": number, **item})


class CodexAgent(ThreadAgent):
    name = "codex"
    mode = "ask"
    offers = frozenset(
        {
            InventoryDriver,
            PermissionDetailsDriver,
            SkillsDriver,
            SteerDriver,
            TurnChoiceDriver,
            TurnInputDriver,
        }
    )
    gaps = {
        "copy": "the app copies only Claude Code chats",
    }
    policy = "on-request"

    def account(self, says: AccountScript) -> Account:
        script = account_frames.Script(
            None if says == "no CLI" else self._root / "codex.exe",
            signed_in=says == "ready",
            usage={
                "rateLimits": {"primary": account_frames.SHORT, "secondary": account_frames.WEEKLY}
            },
        )
        self._patch.setattr(codex_account, "find_cli", lambda: script.exe)
        self._patch.setattr(codex_account, "CodexRPC", script.spawn)
        self._patch.setattr(winproc, "open_external", script.opened.append)
        data = self._root / "data"
        protection.create_private_directory(data)
        service = provider_account(self.name, data)
        assert service is not None
        model = CodexModelOption(
            value="gpt-example",
            label="GPT Example",
            reasoning_efforts=("medium",),
            default_reasoning_effort="medium",
            is_default=True,
        )
        return Account(
            service=service,
            version=account_frames.FakeRPC.version,
            models=[model],
            windows=[
                {
                    "id": "five_hour",
                    "utilization": 0.75,
                    "resets_at": account_frames.RESET_S,
                },
                {
                    "id": "seven_day",
                    "utilization": 0.0,
                    "resets_at": account_frames.RESET_S,
                },
            ],
            opened=script.opened,
            login_started=lambda: any(
                method == "account/login/start"
                for rpc in script.instances
                for method, _ in rpc.calls
            ),
            complete=lambda: script.instances[-1].complete(),
            wait_closed=lambda: script.instances[-1].closed.wait(),
            closed=lambda: all(rpc.closed.is_set() for rpc in script.instances),
        )

    def as_bot(self, folder: Path) -> dict[str, Any]:
        """What the driver is given besides, for a Bot."""
        return {}

    def start(self, chat: Chat) -> Run:
        self.home = self._root / "data" / self.name
        protection.create_private_directory(self.home.parent)
        folder = chat.folder or self.folder
        run = self.play(chat)
        run.driver = CodexDriver(
            self._root / "codex.exe",
            folder,
            home=self.home,
            model=None,
            thread_id=THREAD if chat.start in ("saved", "gone") else None,
            save_thread=self.save,
            emit=run.emit,
            mode=self.mode,
            app_tools=chat.tools,
            check_roots=chat.check_roots,
            read_image=chat.read_image,
            **self.as_bot(folder),
        )
        return run

    def hurry(self) -> None:
        self._patch.setattr(codex_driver, "CALL_TIMEOUT_S", SOON_S)
        self._patch.setattr(codex_transport, "CALL_TIMEOUT_S", SOON_S)
        self._patch.setattr(codex_transport, "CLOSE_GRACE_S", SOON_S)

    def heard(self, frame: Frame) -> Iterator[tuple[Heard, Any]]:
        method = frame.get("method")
        params = frame.get("params", {})
        if method in ("turn/start", "turn/steer"):
            yield "prompt", params["input"][0]["text"]
            yield "chat", params["threadId"]
        if method == "turn/steer":
            yield "targets turn", "expectedTurnId" in params
        if "model" in params:
            yield "model", params["model"]
        if "cwd" in params:
            yield "folder", params["cwd"]
        if method == "turn/interrupt":
            yield "stop", None
        if method is None:
            result = frame["result"]
            if "answers" in result:
                (choice,) = result["answers"]["pick"]["answers"]
                yield "choice", choice
            elif "contentItems" in result:
                yield "result", (result["contentItems"][0]["text"], result["success"])
            else:
                yield "answer", result["decision"] == "accept"

    def chat_id(self, run: Run) -> str:
        return THREAD

    def folders(self, run: Run) -> list[str | Path]:
        return run.heard("folder")

    def _script(self, chat: Chat) -> Iterator[Entry]:
        if chat.start == "silent":
            yield from self._call("initialize")
            return
        server = {
            "userAgent": f"viki-agent/{codex_transport.MIN_VERSION}",
            "codexHome": str(self.home),
        }
        yield from self._call("initialize", {"result": server})
        yield expect({"method": "initialized"})
        account = {"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}
        yield from self._call("account/read", {"result": account})
        models = {"data": [{"model": "gpt-x"}, {"model": "gpt-y"}], "nextCursor": None}
        yield from self._call("model/list", {"result": models})
        if chat.start == "gone":
            missing = {"code": -32600, "message": "synthetic"}
            yield from self._call("thread/read", {"error": missing}, threadId=THREAD)
            return
        folder = str(self.folder)  # Codex names the real folder, whichever link led to it
        thread = {"id": THREAD, "cwd": folder}
        if chat.start == "saved":
            yield from self._call("thread/read", {"result": {"thread": thread}}, threadId=THREAD)
        begun = {
            "thread": thread,
            "cwd": folder,
            "model": "gpt-x",
            "approvalPolicy": self.policy,
            "approvalsReviewer": "user",
            "sandbox": {
                "type": "workspaceWrite",
                "writableRoots": [],
                "networkAccess": False,
                "excludeTmpdirEnvVar": True,
                "excludeSlashTmp": True,
            },
        }
        if chat.start == "saved":
            yield from self._call("thread/resume", {"result": begun}, threadId=THREAD)
        else:
            yield from self._call("thread/start", {"result": begun})
        if isinstance(self, CodexBotAgent):
            yield from self._call("mcpServerStatus/list", {"result": {"data": []}})
        for number, turn in enumerate(chat.turns, 1):
            yield from self._turn(turn, number)

    def _turn(self, turn: Turn, number: int) -> Iterator[Entry]:
        def tell(method: str, **params: object) -> Entry:
            return out({"method": method, "params": {"threadId": THREAD, **params}})

        native, message, ask = f"turn-{number}", f"msg-{number}", f"ask-{number}"
        begins = [LATE] if turn.late else []
        begins.append(tell("turn/started", turn={"id": native}))
        begun = {"result": {"turn": {"id": native}}}
        yield from self._call("turn/start", *begins, begun, threadId=THREAD)
        for earlier in range(1, number):  # an old end, told again, must not end this one
            yield tell("turn/completed", turn={"id": f"turn-{earlier}", "status": "completed"})
        yield tell("item/agentMessage/delta", turnId=native, itemId=message, delta=turn.says)
        if turn.calls:
            call_id = f"call-{number}"
            yield tell("item/started", turnId=native, item=codex_tools.item(call_id))
            params = {
                "threadId": THREAD,
                "turnId": native,
                "callId": call_id,
                "namespace": None,
                "tool": turn.calls,
                "arguments": claude_tools.TASK,
                "supportedResultFormat": "structuredContent",
            }
            yield out({"id": ask, "method": "item/tool/call", "params": params})
            yield expect({"id": ask})
        if turn.uses:
            tool = {
                "command": {"type": "commandExecution", "command": "git status"},
                "edit": {"type": "fileChange", "changes": [{"path": "note.md"}]},
                "web": {"type": "webSearch", "query": "notes"},
                "MCP": {"type": "mcpToolCall", "server": "notes", "tool": "list"},
            }[turn.uses]
            yield tell("item/started", turnId=native, item={"id": f"tool-{number}", **tool})
        if turn.question:
            question = turn.question_input() | {"id": "pick", "isOther": True, "isSecret": False}
            params = {
                "threadId": THREAD,
                "turnId": native,
                "itemId": f"question-{number}",
                "questions": [question],
            }
            yield out({"id": ask, "method": "item/tool/requestUserInput", "params": params})
        if turn.asks is not None:
            request = {
                "threadId": THREAD,
                "turnId": native,
                "itemId": f"cmd-{number}",
                "command": turn.asks,
                "cwd": str(self.folder),
            }
            method = "item/commandExecution/requestApproval"
            yield out({"id": ask, "method": method, "params": request})
        if turn.waits_for_answer:
            yield expect({"id": ask})
        if turn.steer is not None:
            taken = {"result": {"turnId": native}}
            refused = {"error": {"code": -32602, "message": "synthetic"}}
            answer = taken if turn.steer == "takes" else refused
            yield from self._call("turn/steer", answer, threadId=THREAD, expectedTurnId=native)
        if turn.ends == "never":
            return
        if turn.ends == "ignores stop":
            yield from self._call("turn/interrupt", threadId=THREAD, turnId=native)
            return
        end: Frame = {"id": native, "status": "completed"}
        if turn.ends == "unchecked":
            ran = {"type": "commandExecution", "id": f"cmd-{number}", "status": "completed"}
            yield tell("item/completed", turnId=native, item=ran)
        if turn.ends in ("stopped", "unchecked"):
            yield from self._call("turn/interrupt", {"result": {}}, threadId=THREAD, turnId=native)
            end["status"] = "interrupted"
        elif turn.ends == "done":
            item = {"type": "agentMessage", "id": message, "text": turn.says}
            yield tell("item/completed", turnId=native, item=item)
        else:
            reasons = {
                "failed": "contextWindowExceeded",
                "signed out": "unauthorized",
                "limit": "usageLimitExceeded",
            }
            error = {"codexErrorInfo": reasons[turn.ends], "message": "raw provider detail"}
            end |= {"status": "failed", "error": error}
        if turn.ends == "limit":  # Codex names no thread here: its process serves one chat
            primary = {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": RESETS_AT}
            week = {"usedPercent": 40, "windowDurationMins": 10080, "resetsAt": RESETS_AT + 400_000}
            limits = {"limitId": "codex", "primary": primary, "secondary": week}
            yield out({"method": "account/rateLimits/updated", "params": {"rateLimits": limits}})
        yield tell("turn/completed", turn=end)


def _holds(got: Any, want: Any) -> bool:
    """`got` has everything `want` names."""
    if isinstance(got, dict) and isinstance(want, dict):
        return all(key in got and _holds(got[key], value) for key, value in want.items())
    return got == want


class CodexBotAgent(CodexAgent):
    """The same agent run for a Bot, whose requests VIKI Agent's checks judge before the owner."""

    policy = "untrusted"

    def as_bot(self, folder: Path) -> dict[str, Any]:
        rules = self._root / "system" / "rules"
        self._patch.setattr(codex_transport, "_system_rules", lambda: rules)
        fence = WriteFence(
            FenceRoots(folder, folder, self._root / "data" / "bot-memory"),
            tainted=lambda: False,
            mark=lambda _: None,
            mcp_off=lambda: McpOff(all=False, names=frozenset()),
            own=frozenset(),
        )
        return {"bot_prompt": "Review notes.", "guard": fence}


class CopilotAgent(ThreadAgent):
    name = "copilot"
    follows_up = True
    mode = "ask"
    offers = frozenset({TurnInputDriver, TurnChoiceDriver, PermissionDetailsDriver, SteerDriver})
    gaps = {
        "bots": "the driver cannot apply a Bot's prompt and write fence",
        "work": "the driver refuses both workers and read-only checks",
        "app tools": "the app has no tool server on Copilot's pipe",
        "copy": "Copilot can load a session but the app cannot fork it",
        "reset time": "the monthly quota error gives no reset time",
    }
    version = "1.0.129"

    def __init__(self, monkeypatch: pytest.MonkeyPatch, root: Path) -> None:
        super().__init__(monkeypatch, root)
        for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CACHE_HOME"):
            monkeypatch.setenv(key, str(root / "unused"))

    def account(self, says: AccountScript) -> Account:
        data = self._root / "data"
        protection.create_private_directory(data)
        cli = None if says == "no CLI" else self._root / "copilot.exe"
        self._patch.setattr(setup, "find_copilot", lambda: cli)
        service = provider_account(self.name, data)
        assert isinstance(service, AcpAccount)
        opened: list[str] = []
        self._patch.setattr(winproc, "open_external", opened.append)
        children: list[FakeChild] = []
        login: list[FakeChild] = []

        async def spawn(
            argv: list[str], *, cwd: Path, env: Mapping[str, str], pipes: bool = True
        ) -> FakeChild:
            assert cli and argv[0] == str(cli) and env["COPILOT_HOME"] == str(data / self.name)
            if pipes:
                assert tuple(argv[1:]) == COPILOT_AGENT.arguments
                ready = says == "ready" or (bool(login) and login[-1].process.returncode == 0)
                child = FakeChild(list(self._probe(ready)), argv, cwd=cwd)
            else:
                assert argv[1:] == ["login", "--web-flow"]
                # Copilot itself opens the browser.
                opened.append(argv[-1])
                child = FakeChild([], argv, cwd=cwd)
                login.append(child)
            children.append(child)
            return child

        async def wait_closed() -> None:
            if service._login is not None:
                await service._login

        self._patch.setattr(winproc, "spawn", spawn)
        return Account(
            service=service,
            version=self.version,
            models=[
                CodexModelOption(value="auto", label="Auto", is_default=True),
                CodexModelOption(value="large", label="Large"),
            ],
            windows=None,
            opened=opened,
            login_started=lambda: bool(login),
            complete=lambda: login[-1].process.exit(0),
            wait_closed=wait_closed,
            closed=lambda: all(child.released for child in children),
        )

    def _probe(self, ready: bool) -> Iterator[Entry]:
        self._numbers = itertools.count(1)
        yield from self._hello()
        if not ready:
            yield from self._call(
                "session/new", {"error": {"code": AUTH_REQUIRED, "message": "Sign in"}}
            )
            return
        session = {"sessionId": copilot_frames.SESSION, **self._options()}
        yield from self._call("session/new", {"result": session})
        for model in copilot_frames.MODELS:
            yield from self._set("model", model["value"])

    def start(self, chat: Chat) -> Run:
        run = self.play(chat)
        data = self._root / "data"
        protection.create_private_directory(data)
        temp = SessionTemp(data / "temp").make()
        assert temp is not None
        cli = self._root / "copilot.exe"
        cli.touch()
        start = OwnStart(
            cli=cli,
            cwd=chat.folder or self.folder,
            thread_id=copilot_frames.SESSION if chat.start in ("saved", "gone") else None,
            model=None,
            effort=None,
            mode=self.mode,
            worker=False,
            reader=False,
            bot_prompt=None,
            guard=None,
            app_tools=chat.tools,
            additional_roots=(),
            check_roots=chat.check_roots or _folders,
            save_thread=self.save,
            read_image=chat.read_image,
            emit=run.emit,
        )
        run.driver = AcpDriver(
            CopilotDialect,
            start,
            home=PrivateHome(data, self.name, COPILOT_AGENT.unwanted_settings),
            temp=temp,
            record=ChatLogs(data / "chats" / self.name, COPILOT_AGENT.record).log(CHAT),
            checks=VersionChecks(data / "checks.json", _passed, lambda: False),
            known_models=list,
        )
        return run

    def hurry(self) -> None:
        self._patch.setattr(acp_driver, "START_TIMEOUT_S", SOON_S)
        self._patch.setattr(acp_driver, "STOP_WAIT_S", SOON_S)
        self._patch.setattr(rpc, "CLOSE_GRACE_S", SOON_S)

    def chat_id(self, run: Run) -> str:
        return copilot_frames.SESSION

    def folders(self, run: Run) -> list[str | Path]:
        return [run.started_in, *run.heard("folder")]

    def heard(self, frame: Frame) -> Iterator[tuple[Heard, Any]]:
        method, params = frame.get("method"), frame.get("params", {})
        if "sessionId" in params:
            yield "chat", params["sessionId"]
        if "cwd" in params:
            yield "folder", params["cwd"]
        if method in ("session/prompt", "_session/steering"):
            yield "prompt", params["prompt"][0]["text"]
        if method == "_session/steering":
            # It names no turn. Copilot adds the message to the open prompt or refuses it.
            yield "targets turn", True
        if method == "session/set_config_option" and params["configId"] == "model":
            yield "model", params["value"]
        if method == "session/cancel":
            yield "stop", None
        if method is None:
            result = frame["result"]
            if "content" in result:
                assert result["action"] == "accept"
                yield "choice", result["content"]["pick"]
            elif result["outcome"]["outcome"] == "selected":
                option = result["outcome"]["optionId"]
                assert option in ("allow_once", "reject_once")
                yield "answer", option == "allow_once"

    def _hello(self) -> Iterator[Entry]:
        hello = {"protocolVersion": 1, "agentInfo": {"version": self.version}}
        yield from self._call("initialize", {"result": hello}, protocolVersion=1)

    def _options(self) -> Frame:
        return {
            "configOptions": [
                {
                    "id": "mode",
                    "currentValue": "https://agentclientprotocol.com/protocol/session-modes#agent",
                },
                {"id": "allow_all", "currentValue": "off"},
                {"id": "model", "currentValue": "auto", "options": copilot_frames.MODELS},
            ]
        }

    def _set(self, key: str, value: str) -> Iterator[Entry]:
        options = self._options()
        for option in options["configOptions"]:
            if option["id"] == key:
                option["currentValue"] = value
        yield from self._call(
            "session/set_config_option",
            {"result": options},
            configId=key,
            value=value,
            sessionId=copilot_frames.SESSION,
        )

    def _script(self, chat: Chat) -> Iterator[Entry]:
        if chat.start == "silent":
            yield from self._call("initialize")
            return
        yield from self._hello()
        session = copilot_frames.SESSION
        if chat.start == "gone":
            missing = {"code": -32602, "message": "No such session"}
            yield from self._call("session/load", {"error": missing}, sessionId=session)
            return
        if chat.start == "saved":
            yield from self._call("session/load", {"result": self._options()}, sessionId=session)
        else:
            yield from self._call(
                "session/new", {"result": {"sessionId": session, **self._options()}}
            )
        for option in self._options()["configOptions"][:2]:
            yield from self._set(option["id"], option["currentValue"])
        if chat.change_model:
            yield from self._set("model", "large")
        for number, turn in enumerate(chat.turns, 1):
            yield from self._turn(turn, f"ask-{number}")

    def _turn(self, turn: Turn, ask: str) -> Iterator[Entry]:
        session = copilot_frames.SESSION

        def event(kind: str, **data: object) -> Entry:
            params = {"sessionId": session, "type": kind, "data": data}
            return out({"method": copilot_frames.EVENT, "params": params})

        def say(text: str) -> Entry:
            content = {"type": "text", "text": text}
            update = {"sessionUpdate": "agent_message_chunk", "content": content}
            return out(
                {"method": "session/update", "params": {"sessionId": session, "update": update}}
            )

        prompt = next(self._numbers)
        yield expect({"method": "session/prompt", "id": prompt, "params": {"sessionId": session}})
        if turn.late:
            yield LATE
        yield event("user.message")
        yield event("assistant.turn_start")
        yield say(turn.says)
        if turn.uses or turn.asks is not None:
            tool, arguments = {
                "command": ("powershell", {"command": turn.asks or "git status"}),
                "edit": ("edit", {"path": "note.md", "old_str": "a", "new_str": "b"}),
                "web": ("web_search", {"query": "notes"}),
                "MCP": ("list", {}),
            }[turn.uses or "command"]
            server = {"mcpServerName": "notes"} if turn.uses == "MCP" else {}
            yield event(
                "tool.execution_start", toolCallId=ask, toolName=tool, arguments=arguments, **server
            )
        if turn.asks is not None:
            options = [{"kind": k, "optionId": k} for k in ("allow_once", "reject_once")]
            params = {"sessionId": session, "toolCall": {"toolCallId": ask}, "options": options}
            yield out({"id": ask, "method": "session/request_permission", "params": params})
        if question := turn.question:
            field = {
                "title": question.header,
                "type": "string",
                "oneOf": [
                    {"const": o.label, "title": o.label, "description": o.description}
                    for o in question.options
                ],
            }
            form = {
                "sessionId": session,
                "mode": "form",
                "message": question.question,
                "requestedSchema": {
                    "type": "object",
                    "properties": {"pick": field},
                    "required": ["pick"],
                },
            }
            yield out({"id": ask, "method": "elicitation/create", "params": form})
        if turn.waits_for_answer:
            yield expect({"id": ask})
        if turn.steer:
            outcome = "injected" if turn.steer == "takes" else "promptRequired"
            yield from self._call(
                "_session/steering", {"result": {"outcome": outcome}}, sessionId=session
            )
        if turn.ends in ("stopped", "ignores stop"):
            yield expect({"method": "session/cancel", "params": {"sessionId": session}})
            if turn.asks is not None:
                yield expect({"id": ask, "result": {"outcome": {"outcome": "cancelled"}}})
        if turn.ends in ("never", "ignores stop"):
            return
        if turn.ends in ("failed", "signed out", "limit"):
            kind = {"failed": "query", "signed out": "authentication", "limit": "quota"}
            yield event("session.error", errorType=kind[turn.ends], message="raw provider detail")
        if turn.follow_up:
            yield event("assistant.idle")
            yield event("assistant.turn_start")
            yield say(turn.follow_up)
        yield out(
            {
                "id": prompt,
                "result": {"stopReason": "cancelled" if turn.ends == "stopped" else "end_turn"},
            }
        )


async def _folders() -> tuple[Path, ...]:
    return ()


async def _passed(cli: Path, version: str) -> CheckResult:
    assert version == CopilotAgent.version
    return CheckResult("passed")


AGENTS: tuple[type[Agent], ...] = (ClaudeAgent, CodexAgent, CopilotAgent)
KINDS = (*AGENTS, CodexBotAgent)
