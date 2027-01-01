"""One chat process: what it is started with, what runs in it, and how a reply ends.

The agent at the other end of the pipes is played here, with GitHub Copilot's frames. Its hook, its
private folder, the gate and the cards are the real ones.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable, Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import pytest

from viki_agent import protection
from viki_agent.drivers.acp import driver as driver_module
from viki_agent.drivers.acp.dialect import AUTH_REQUIRED
from viki_agent.drivers.acp.driver import AcpDriver
from viki_agent.drivers.base import (
    PermissionAnswer,
    QuestionAnswer,
    SendError,
    StartError,
    SteerRefused,
)
from viki_agent.drivers.cards import MAX_PENDING_CARDS
from viki_agent.drivers.copilot.dialect import COPILOT_AGENT, CopilotDialect
from viki_agent.drivers.kit import hook_client
from viki_agent.drivers.kit.home import PrivateHome
from viki_agent.drivers.kit.rpc import Object, RpcError, Serve, Then
from viki_agent.drivers.own_chats import OwnStart
from viki_agent.events import (
    BackgroundChanged,
    CommandsChanged,
    Error,
    Event,
    PermissionRequested,
    QuestionAsked,
    RequestAnswered,
    RequestCancelled,
    SessionStarted,
    SteerEnded,
    TextDone,
    ToolDone,
    ToolStarted,
    TurnDone,
    TurnStarted,
)
from viki_agent.session_temp import SessionTemp
from viki_agent.turn_input import Attachment, TurnInput

HANG_GUARD_S = 30
SESSION = "0f61e587-6bc6-4705-bec7-4a2137125b23"
EVENT = "github.com/copilot/sessionEvent"
MODELS = [{"value": "auto", "name": "Auto"}, {"value": "large", "name": "Large"}]
IMAGE = Attachment("00000000-0000-4000-8000-000000000011", "image/png", 4, 1, 1, "a.png")


class Agent:
    """The agent's process, in place of the driver's `Rpc`."""

    def __init__(
        self,
        *,
        on_notification: Callable[[str, Object], Any],
        on_request: Serve,
        on_exit: Callable[[], None],
    ) -> None:
        self._on_notification, self._on_request, self._on_exit = (
            on_notification,
            on_request,
            on_exit,
        )
        self.active = False
        self.pid = 4321
        self.argv: list[str] = []
        self.cwd = Path()
        self.env: dict[str, str] = {}
        self.calls: list[tuple[str, Object]] = []
        self.prompts: list[Then] = []
        self.version = "1.0.129"
        self.answers: dict[str, Any] = {}
        self.settings = {"mode": "", "allow_all": "off", "model": "auto"}
        self.opens_with: list[Object] = []  # what it reads out while it opens a saved chat

    async def start(self, argv: list[str], *, cwd: Path, env: dict[str, str]) -> None:
        self.argv, self.cwd, self.env, self.active = list(argv), cwd, dict(env), True

    async def call(self, method: str, params: Object | None = None, *, timeout_s: float = 1) -> Any:
        given = params or {}
        self.calls.append((method, given))
        if not self.active:
            raise RpcError("closed")
        if method in self.answers:
            answer = self.answers[method]
            answer = await answer(given) if callable(answer) else answer
            if isinstance(answer, RpcError):
                raise answer
            return answer
        if method == "initialize":
            return {"protocolVersion": 1, "agentInfo": {"version": self.version}}
        if method == "session/set_config_option":
            self.settings[given["configId"]] = given["value"]
        if method == "session/load":
            for update in self.opens_with:
                self.update(**update)
            return self.options()
        if method == "_session/steering":
            return {"outcome": "injected"}
        return {"sessionId": SESSION, **self.options()}

    def options(self) -> Object:
        listed = {"model": MODELS}
        return {
            "configOptions": [
                {
                    "id": name,
                    "category": name,
                    "currentValue": now,
                    "options": listed.get(name, [{"value": now}]),
                }
                for name, now in self.settings.items()
            ]
        }

    async def ask(self, method: str, params: Object, then: Then) -> None:
        self.calls.append((method, params))
        if not self.active:
            raise RpcError("closed")
        self.prompts.append(then)

    async def notify(self, method: str, params: Object) -> None:
        self.calls.append((method, params))

    async def close(self) -> None:
        self.active = False

    # What it does by itself.

    def event(self, kind: str, *, agent: str = "", session: str = SESSION, **data: Any) -> None:
        params = {"sessionId": session, "type": kind, "data": data}
        self._on_notification(EVENT, {**params, "agentId": agent} if agent else params)

    def update(self, **update: Any) -> None:
        self._on_notification("session/update", {"sessionId": SESSION, "update": update})

    def say(self, text: str, message: str = "m") -> None:
        content = {"type": "text", "text": text}
        self.update(sessionUpdate="agent_message_chunk", content=content, messageId=message)

    def answer(self, stop: str = "end_turn", *, prompt: int = -1) -> None:
        self.prompts[prompt]({"stopReason": stop})

    def begin(self, call: str, tool: str, *, agent: str = "", **given: Any) -> None:
        about = {"toolCallId": call, "toolName": tool, "arguments": given}
        self.event("tool.execution_start", agent=agent, **about)

    def finish(self, call: str, *, ok: bool = True, output: str = "") -> None:
        self.event(
            "tool.execution_complete", toolCallId=call, success=ok, result={"content": output}
        )

    async def hook(self, call: str, tool: str, **given: Any) -> str:
        """What the agent's hook prints about a step."""
        told = {"sessionId": SESSION, "toolCallId": call, "toolName": tool, "toolArgs": given}
        answer = await asyncio.to_thread(
            hook_client.ask, self.env["VIKI_HOOK"], json.dumps(told).encode()
        )
        return json.loads(answer).get("permissionDecision", "")

    def permission(self, call: str, *kinds: str) -> asyncio.Task[Any]:
        options = [
            {"optionId": kind, "kind": kind} for kind in kinds or ("allow_once", "reject_once")
        ]
        asked = {"sessionId": SESSION, "toolCall": {"toolCallId": call}, "options": options}
        return self.request("session/request_permission", asked)

    def request(self, method: str, params: Object) -> asyncio.Task[Any]:
        answer = self._on_request("request", method, params)
        assert answer is not None

        async def wait() -> Any:
            return await answer if not isinstance(answer, dict) else answer

        return asyncio.ensure_future(wait())

    async def step(self, call: str, tool: str, *, agent: str = "", **given: Any) -> Any:
        """A whole step up to the answer to its permission request."""
        self.begin(call, tool, agent=agent, **given)
        if await self.hook(call, tool, **given) == "deny":
            self.finish(call, ok=False, output="Denied")
            return "denied by the hook"
        return (await self.permission(call))["outcome"].get("optionId", "cancelled")

    def die(self) -> None:
        self.active = False
        self._on_exit()


class Record:
    def __init__(self, story: list[str]) -> None:
        self._story = story
        self.events: list[Event] = []
        self.sent: list[tuple[str, int]] = []
        self.failed = False
        self.refuses = False

    async def sending(self, text: str, images: int) -> None:
        if self.refuses:
            raise OSError
        self._story.append("recorded")
        self.sent.append((text, images))

    def refused(self) -> None:
        self.sent.pop()

    def note(self, event: Event) -> None:
        self.events.append(event)

    def full(self) -> None:
        return None

    async def flush(self) -> None:
        self._story.append("flushed")


class Checks:
    def __init__(self) -> None:
        self.admitted: list[str] = []
        self.distrusted: list[tuple[str, str]] = []
        self.refusal: StartError | None = None

    async def admit(self, cli: Path, version: str) -> None:
        self.admitted.append(version)
        if self.refusal is not None:
            raise self.refusal

    def distrust(self, cli: Path, version: str, tool: str) -> None:
        self.distrusted.append((version, tool))


@dataclass
class Chat:
    """A chat process over the played agent."""

    root: Path
    agent: Agent = field(init=False)
    driver: AcpDriver = field(init=False)
    events: list[Event] = field(default_factory=list)
    story: list[str] = field(default_factory=list)
    threads: list[str] = field(default_factory=list)
    left_out: tuple[Path, ...] = ()
    yes: bool | None = None  # the answer to every card; None leaves it open
    binds: bool = True

    def __post_init__(self) -> None:
        self.project, self.outside = self.root / "project", self.root / "outside"
        self.data = self.root / "data"
        for folder in (self.project, self.outside):
            folder.mkdir()
        protection.create_private_directory(self.data)
        (self.project / "a.txt").write_text("a", encoding="utf-8")
        self.record, self.checks = Record(self.story), Checks()
        self.home = PrivateHome(self.data, "copilot", COPILOT_AGENT.unwanted_settings)
        self.start = OwnStart(
            cli=self.root / "copilot.exe",
            cwd=self.project,
            thread_id=None,
            model=None,
            effort=None,
            mode="ask",
            worker=False,
            reader=False,
            bot_prompt=None,
            guard=None,
            app_tools=None,
            additional_roots=(),
            check_roots=self._folders,
            save_thread=self._bind,
            read_image=self._image,
            emit=self._emit,
        )

    async def _folders(self) -> tuple[Path, ...]:
        return self.left_out

    def _bind(self, thread: str) -> bool:
        self.story.append("bound" if self.binds else "busy")
        self.threads.append(thread)
        return self.binds

    async def _image(self, attachment: Attachment) -> bytes:
        return b"\x89PNG"

    def _emit(self, event: Event) -> None:
        self.events.append(event)
        if isinstance(event, PermissionRequested) and self.yes is not None:
            answer = PermissionAnswer(self.yes)
            asyncio.get_running_loop().call_soon(self.driver.respond, event.tool_use_id, answer)

    def make(self, **start: Any) -> AcpDriver:
        temp = SessionTemp(self.data / "session-tmp").make()
        assert temp is not None
        self.driver = AcpDriver(
            CopilotDialect,
            replace(self.start, **start),
            home=self.home,
            temp=temp,
            record=self.record,  # type: ignore[arg-type]
            checks=self.checks,  # type: ignore[arg-type]
            known_models=lambda: [],
        )
        self.agent = self.driver._rpc  # type: ignore[assignment]
        self.agent.settings["mode"] = dict(self.driver._dialect.settings())["mode"]
        return self.driver

    async def open(self, **start: Any) -> SessionStarted:
        return await self.make(**start).open()

    async def send(self, text: str = "Hi") -> None:
        await self.driver.send(text)
        self.agent.event("user.message")

    def of[E: Event](self, kind: type[E]) -> list[E]:
        return [event for event in self.events if isinstance(event, kind)]

    async def until(self, test: Callable[[], object]) -> None:
        async with asyncio.timeout(HANG_GUARD_S):
            while not test():
                await asyncio.sleep(0.002)


@pytest.fixture(autouse=True)
def played(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(driver_module, "Rpc", Agent)
    monkeypatch.setattr(driver_module, "SETTLE_S", 0.02)
    monkeypatch.setenv("GH_TOKEN", "the user's")
    monkeypatch.setenv("COPILOT_MODEL", "the user's")
    yield


@pytest.fixture
async def chat(tmp_path: Path) -> AsyncIterator[Chat]:
    made = Chat(tmp_path.resolve())
    yield made
    if hasattr(made, "driver"):
        await made.driver.close()


# How it starts.


async def test_a_chat_starts_in_its_project_with_folders_and_an_address_of_its_own(
    chat: Chat,
) -> None:
    started = await chat.open()
    agent = chat.agent
    assert agent.argv == [str(chat.start.cli), *COPILOT_AGENT.arguments]
    assert agent.cwd == chat.project
    assert agent.env["COPILOT_HOME"] == str(chat.data / "copilot")
    own = Path(agent.env.get("TEMP") or agent.env["TMPDIR"])
    assert own.parent == chat.data / "session-tmp" and own.is_dir()
    assert "GH_TOKEN" not in agent.env and "COPILOT_MODEL" not in agent.env
    assert await agent.hook("c", "view", path="a.txt") == "ask"
    assert [method for method, _ in agent.calls] == [
        "initialize",
        "session/new",
        "session/set_config_option",
        "session/set_config_option",
    ]
    assert chat.checks.admitted == ["1.0.129"]
    assert (started.mode, started.model, started.cli_version) == ("ask", "auto", "1.0.129")
    assert not started.resumed and started.provider == "copilot"
    assert [model.value for model in started.models] == ["auto", "large"]
    assert chat.events == [] and chat.threads == []  # bound by its first message


async def test_a_saved_chat_opens_again_without_telling_its_past_as_new(chat: Chat) -> None:
    driver = chat.make(thread_id=SESSION, model="large")
    menu = [{"name": "plan", "description": "Plan"}, {"name": "allow-all", "description": "x"}]
    chat.agent.opens_with = [
        {"sessionUpdate": "agent_message_chunk", "content": {"text": "Old"}},
        {"sessionUpdate": "available_commands_update", "availableCommands": menu},
    ]
    started = await driver.open()
    assert started.resumed and started.model == "large"
    assert [command.name for command in started.commands] == ["plan"]
    assert ("session/load", SESSION) in [(m, p.get("sessionId")) for m, p in chat.agent.calls]
    assert chat.agent.settings["model"] == "large"
    assert chat.events == []


async def refused_start(chat: Chat) -> StartError:
    """Why a chat does not open, with everything of it gone."""
    with pytest.raises(StartError) as failure:
        await chat.driver.open()
    assert not chat.driver.alive and chat.events == []
    assert list((chat.data / "session-tmp").iterdir()) == []
    return failure.value


@pytest.mark.parametrize(
    ("method", "answer", "code", "words"),
    [
        ("initialize", {"agentInfo": {"version": "1.0.126"}}, "bad_request", "Update GitHub"),
        ("initialize", RpcError("closed"), "bad_request", "did not start as expected"),
        ("session/new", RpcError("refused", code=AUTH_REQUIRED), "not_logged_in", "Sign in"),
        ("session/new", {"sessionId": ""}, "bad_request", "did not start as expected"),
        ("session/set_config_option", {"configOptions": []}, "bad_request", "permissions"),
    ],
)
async def test_a_start_that_goes_wrong_says_why_and_leaves_nothing(
    chat: Chat, method: str, answer: object, code: str, words: str
) -> None:
    chat.make()
    chat.agent.answers[method] = answer
    if method == "session/set_config_option":
        del chat.agent.settings["allow_all"]
    failure = await refused_start(chat)
    assert failure.code == code and words in failure.message


async def test_a_chat_the_agent_has_lost_keeps_what_was_said(chat: Chat) -> None:
    chat.make(thread_id=SESSION)
    chat.agent.answers["session/load"] = RpcError("refused", code=-32602)
    failure = await refused_start(chat)
    assert failure.code == "transcript_missing" and "another agent" in failure.message


async def test_a_version_that_failed_its_check_starts_no_chat(chat: Chat) -> None:
    chat.make()
    chat.checks.refusal = StartError("bad_request", "This version failed.")
    assert (await refused_start(chat)).message == "This version failed."
    assert [method for method, _ in chat.agent.calls] == ["initialize"]


async def test_a_project_that_would_run_something_by_itself_starts_no_program(chat: Chat) -> None:
    hook = chat.project / ".github" / "hooks" / "x.json"
    hook.parent.mkdir(parents=True)
    hook.write_text("{}", encoding="utf-8")
    chat.make()
    assert str(hook) in (await refused_start(chat)).message
    assert chat.agent.argv == []


async def test_settings_of_someone_else_start_no_program(chat: Chat) -> None:
    await chat.open()
    await chat.driver.close()
    other = chat.data / "copilot" / "hooks" / "other.json"
    other.write_text("{}", encoding="utf-8")
    chat.make()
    assert str(other) in (await refused_start(chat)).message
    assert chat.agent.argv == []


async def test_a_model_the_agent_does_not_list_is_refused(chat: Chat) -> None:
    chat.make(model="gone")
    assert "current list" in (await refused_start(chat)).message


@pytest.mark.parametrize("more", [{"worker": True}, {"reader": True}, {"bot_prompt": "x"}])
async def test_work_for_others_is_not_taken_yet(chat: Chat, more: dict[str, Any]) -> None:
    with pytest.raises(StartError, match="can't take this work"):
        chat.make(**more)


# A message.


async def test_a_message_goes_out_when_all_before_it_is_done(chat: Chat) -> None:
    await chat.open()
    await chat.driver.send_turn(TurnInput("Look", (IMAGE,)))
    assert chat.story == ["bound", "recorded"] and chat.threads == [SESSION]
    assert chat.record.sent == [("Look", 1)]
    method, params = chat.agent.calls[-1]
    assert method == "session/prompt"
    assert params["prompt"] == [
        {"type": "text", "text": "Look"},
        {"type": "image", "mimeType": "image/png", "data": "iVBORw=="},
    ]
    assert chat.driver.busy
    with pytest.raises(SendError, match="still working"):
        await chat.driver.send("More")


async def test_a_changed_setting_is_put_right_before_the_next_message(chat: Chat) -> None:
    await chat.open()
    hook = chat.data / "copilot" / "hooks" / "viki-agent.json"
    hook.write_text("{}", encoding="utf-8")
    await chat.send()
    assert "preToolUse" in hook.read_text(encoding="utf-8")


@pytest.mark.parametrize("fault", ["store", "record", "folders"])
async def test_a_message_that_cannot_be_kept_is_not_sent(
    chat: Chat, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    monkeypatch.setattr(driver_module, "BIND_WAIT_S", 0.01)
    await chat.open()
    chat.binds = fault != "store"
    chat.record.refuses = fault == "record"
    if fault == "folders":

        async def changed() -> tuple[Path, ...]:
            raise StartError("bad_request", "The folders changed.")

        monkeypatch.setattr(chat.driver, "_start", replace(chat.start, check_roots=changed))
    with pytest.raises(SendError) as failure:
        await chat.driver.send("Hi")
    assert failure.value.unsent and not chat.driver.busy
    assert "session/prompt" not in [method for method, _ in chat.agent.calls]
    assert chat.driver.alive


async def test_a_message_that_was_kept_but_never_went_out_ends_in_the_record(
    chat: Chat, monkeypatch: pytest.MonkeyPatch
) -> None:
    await chat.open()
    keep = chat.record.sending

    async def kept(text: str, images: int) -> None:
        await keep(text, images)
        await asyncio.Event().wait()

    monkeypatch.setattr(chat.record, "sending", kept)
    sending = asyncio.create_task(chat.driver.send("Hi"))
    await chat.until(lambda: chat.record.sent)
    sending.cancel()
    with pytest.raises(asyncio.CancelledError):
        await sending
    await chat.driver.close()
    (end,) = chat.record.events
    assert isinstance(end, TurnDone) and end.status == "cancelled"
    assert chat.events == []  # whoever closed it tells the chat


async def test_a_new_model_is_set_once_before_the_message(chat: Chat) -> None:
    await chat.open()
    await chat.driver.set_model("large")
    await chat.send()
    chat.agent.answer()
    await chat.send("Again")
    writes = [p for m, p in chat.agent.calls if p.get("configId") == "model"]
    assert [params["value"] for params in writes] == ["large"]


@pytest.mark.parametrize("text", ["/allow-all on", "  /YOLO", "/login"])
async def test_a_command_that_changes_who_decides_is_not_passed_on(chat: Chat, text: str) -> None:
    await chat.open()
    await chat.driver.send(text)
    assert chat.agent.prompts == [] and not chat.driver.busy
    (done,), (error,) = chat.of(TurnDone), chat.of(Error)
    assert done.status == "error" and "doesn't pass" in error.message
    assert chat.events.index(done) < chat.events.index(error)
    await chat.send("/plan it")
    assert len(chat.agent.prompts) == 1


async def test_a_stop_while_a_message_is_prepared_sends_nothing(
    chat: Chat, monkeypatch: pytest.MonkeyPatch
) -> None:
    await chat.open()
    release = asyncio.Event()

    async def slow(attachment: Attachment) -> bytes:
        await release.wait()
        return b"\x89PNG"

    monkeypatch.setattr(chat.driver, "_start", replace(chat.start, read_image=slow))
    sending = asyncio.create_task(chat.driver.send_turn(TurnInput("Look", (IMAGE,))))
    await chat.until(lambda: chat.driver.busy)
    await chat.driver.interrupt()
    release.set()
    await sending
    assert [done.status for done in chat.of(TurnDone)] == ["cancelled"]
    assert chat.agent.prompts == [] and not chat.driver.busy


# Steps.


async def test_a_read_in_the_project_runs_and_all_else_asks(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.yes = True
    assert await chat.agent.step("r", "view", path="a.txt") == "allow_once"
    assert chat.of(PermissionRequested) == []
    assert await chat.agent.step("o", "view", path=str(chat.outside / "b.txt")) == "allow_once"
    assert await chat.agent.step("w", "create", path="b.txt", file_text="x") == "allow_once"
    assert await chat.agent.step("c", "powershell", command="git status") == "allow_once"
    read, write, command = chat.of(PermissionRequested)
    assert read.summary == str(chat.outside / "b.txt")
    assert write.file_change == "b.txt\n+x"
    assert command.host_command == "git status" and command.summary == str(chat.project)
    assert len(chat.of(RequestAnswered)) == 3
    for call in "rowc":
        chat.agent.finish(call, output="done")
    assert [done.summary for done in chat.of(ToolDone)] == ["Tool finished"] * 4
    assert chat.checks.distrusted == [] and chat.driver.alive


async def test_a_deny_refuses_the_step_and_the_reply_goes_on(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.yes = False
    assert await chat.agent.step("c", "powershell", command="del a.txt") == "reject_once"
    chat.agent.finish("c", ok=False, output="Denied by user")
    (done,) = chat.of(ToolDone)
    assert done.is_error and done.summary == "Not allowed"
    chat.agent.say("Then not.")
    chat.agent.answer()
    assert [d.status for d in chat.of(TurnDone)] == ["success"]


async def test_the_apps_own_data_is_refused_before_anyone_is_asked(chat: Chat) -> None:
    await chat.open(mode="full_access")
    await chat.send()
    settings = str(chat.data / "copilot" / "settings.json")
    assert await chat.agent.step("s", "create", path=settings) == "denied by the hook"
    assert chat.of(PermissionRequested) == []
    assert [done.summary for done in chat.of(ToolDone)] == ["Refused by VIKI Agent"]
    # A request that came without its hook ends the same.
    chat.agent.begin("t", "view", path=settings)
    assert await chat.agent.permission("t") == {
        "outcome": {"outcome": "selected", "optionId": "reject_once"}
    }


async def test_a_tool_this_app_does_not_take_is_refused_in_words(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    assert await chat.agent.hook("w", "run_dynamic_workflow", name="x") == "deny"


async def test_an_agent_that_offers_no_single_yes_gets_none(chat: Chat) -> None:
    await chat.open(mode="full_access")
    await chat.send()
    chat.agent.begin("c", "powershell", command="x")
    answer = await chat.agent.permission("c", "allow_always", "reject_once")
    assert answer["outcome"]["optionId"] == "reject_once"


@pytest.mark.parametrize("mode", ["ask", "accept_edits", "full_access"])
async def test_a_step_that_ran_without_a_yes_ends_the_process(chat: Chat, mode: str) -> None:
    await chat.open(mode=mode)
    await chat.send()
    chat.agent.begin("c", "powershell", command="New-Item x")
    chat.agent.finish("c")
    await chat.until(lambda: not chat.agent.active)
    assert chat.checks.distrusted == [("1.0.129", "powershell")]
    assert not chat.driver.alive and not chat.driver.busy
    assert [done.status for done in chat.of(TurnDone)] == ["error"]
    error = chat.events[-1]
    assert isinstance(error, Error) and "New-Item x" in error.message
    with pytest.raises(SendError):
        await chat.driver.send("More")


async def test_a_step_that_runs_against_a_deny_ends_the_process(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.yes = False
    await chat.agent.step("c", "powershell", command="x")
    chat.agent.finish("c")  # it ran against the user's word
    await chat.until(lambda: not chat.agent.active)
    assert chat.checks.distrusted == [("1.0.129", "powershell")]


async def test_in_auto_the_agents_reviewer_decides_first(chat: Chat) -> None:
    await chat.open(mode="auto")
    await chat.send()
    agent = chat.agent
    assert agent.settings["allow_all"] == "auto"
    assert await agent.hook("r", "view", path="a.txt") == ""
    assert await agent.hook("c", "powershell", command="x") == "ask"
    agent.begin("r", "view", path="a.txt")
    agent.finish("r")
    agent.begin("c", "powershell", command="x")
    agent.event(
        "permission.completed",
        toolCallId="c",
        result={"kind": "approved"},
        decisionSource="assisted_approval",
    )
    agent.finish("c")
    assert chat.of(PermissionRequested) == [] and chat.driver.alive
    chat.yes = True  # what the reviewer turns down comes to the user
    assert await agent.step("d", "create", path="b.txt", file_text="x") == "allow_once"
    assert chat.of(PermissionRequested)[0].file_change == "b.txt\n+x"
    agent.begin("e", "powershell", command="y")
    agent.finish("e")
    await chat.until(lambda: not chat.driver.alive)


async def test_a_folder_taken_away_while_a_card_is_open_still_counts(chat: Chat) -> None:
    await chat.open(mode="full_access")
    await chat.send()
    chat.left_out = (chat.project / "tree",)
    asked = asyncio.create_task(chat.agent.step("w", "create", path="tree/a.txt"))
    await chat.until(lambda: chat.of(PermissionRequested))
    chat.driver.respond(chat.of(PermissionRequested)[0].tool_use_id, PermissionAnswer(True))
    assert await asked == "allow_once"


async def test_nothing_runs_once_the_chats_folders_are_no_longer_its_own(
    chat: Chat, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def changed() -> tuple[Path, ...]:
        raise StartError("bad_request", "The folders changed.")

    await chat.open(mode="full_access")
    await chat.send()
    monkeypatch.setattr(chat.driver, "_start", replace(chat.start, check_roots=changed))
    assert await chat.agent.step("r", "view", path="a.txt") == "reject_once"
    assert chat.of(PermissionRequested) == [] and chat.driver.alive


async def test_too_many_cards_are_a_no(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    waiting = []
    for number in range(MAX_PENDING_CARDS):
        chat.agent.begin(f"c{number}", "powershell", command="x")
        waiting.append(chat.agent.permission(f"c{number}"))
    await chat.until(lambda: len(chat.driver.pending()) == MAX_PENDING_CARDS)
    chat.agent.begin("more", "powershell", command="x")
    answer = await chat.agent.permission("more")
    assert answer["outcome"]["optionId"] == "reject_once"
    await chat.driver.close()
    for asked in waiting:
        assert (await asked)["outcome"] == {"outcome": "cancelled"}


async def test_a_request_for_another_chat_or_after_the_reply_gets_nothing(chat: Chat) -> None:
    await chat.open()
    chat.agent.begin("c", "powershell", command="x")
    answer = await chat.agent.permission("c")
    assert answer["outcome"]["optionId"] == "reject_once"  # nobody asked it to work
    await chat.send()
    other = {"sessionId": "other", "toolCall": {"toolCallId": "c"}, "options": []}
    answer = await chat.agent.request("session/request_permission", other)
    assert answer == {"outcome": {"outcome": "cancelled"}}
    chat.agent.event("assistant.idle", session="other")
    assert chat.driver.busy and chat.of(PermissionRequested) == []


async def test_a_question_waits_for_the_user_in_full_access_too(chat: Chat) -> None:
    await chat.open(mode="full_access")
    await chat.send()
    assert await chat.agent.hook("q", "ask_user", message="Which?") == ""
    form = {
        "sessionId": SESSION,
        "mode": "form",
        "message": "Which?",
        "requestedSchema": {"properties": {"x": {"enum": ["a", "b"]}}, "required": ["x"]},
    }
    asked = chat.agent.request("elicitation/create", form)
    await chat.until(lambda: chat.of(QuestionAsked))
    (card,) = chat.of(QuestionAsked)
    assert chat.driver.pending() == [card.tool_use_id]
    assert chat.driver.permission_details(card.tool_use_id)
    assert not chat.driver.respond(card.tool_use_id, PermissionAnswer(True))
    assert chat.driver.respond(card.tool_use_id, QuestionAnswer(answers={"Which?": "b"}))
    assert await asked == {"action": "accept", "content": {"x": "b"}}
    assert not chat.driver.respond(card.tool_use_id, QuestionAnswer())
    unseen = await chat.agent.request("elicitation/create", {**form, "mode": "url"})
    assert "could not show" in unseen["content"]["answer"]


# How a reply ends.


async def test_a_reply_is_told_once_in_order(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    agent = chat.agent
    agent.say("One ")
    agent.say("two", "m")
    agent.begin("r", "view", path="a.txt")
    agent.say("Three", "n")
    agent.event("assistant.usage", inputTokens=9, outputTokens=2)
    agent.event("assistant.idle")
    agent.event("session.idle")
    agent.answer()
    await asyncio.sleep(0.04)  # past the wait for an end that comes alone
    kinds = [type(event) for event in chat.events if event.TYPE != "text.delta"]
    assert kinds == [TextDone, ToolStarted, TextDone, ToolDone, TurnDone]
    assert [text.text for text in chat.of(TextDone)] == ["One two", "Three"]
    (done,) = chat.of(TurnDone)
    assert done.status == "success"
    assert (done.usage.input_tokens, done.usage.output_tokens) == (9, 2)
    assert chat.of(ToolDone)[0].summary == "No result received"
    assert chat.record.events == chat.events
    assert not chat.driver.busy


async def test_work_that_goes_on_counts_before_the_reply_ends(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    agent = chat.agent
    agent.say("Started it")
    agent.event("assistant.idle")
    await chat.until(lambda: chat.of(TurnDone))
    assert [type(event) for event in chat.events[-2:]] == [BackgroundChanged, TurnDone]
    assert chat.of(BackgroundChanged)[0].agents == 1
    # The next message goes out at once, and the first one's answer means nothing then.
    await chat.send("Next")
    agent.answer("cancelled", prompt=0)
    assert chat.driver.busy and len(chat.of(TurnDone)) == 1
    agent.event("assistant.turn_start")
    agent.say("Next one")
    agent.event("assistant.idle")
    await chat.until(lambda: len(chat.of(TurnDone)) == 2)
    # The work ends: the agent starts a reply by itself, and then nothing runs.
    agent.event("assistant.turn_start")
    assert chat.driver.busy and len(chat.of(TurnStarted)) == 1
    agent.say("It is done")
    agent.event("assistant.idle")
    agent.answer()
    assert [done.status for done in chat.of(TurnDone)] == ["success"] * 3
    assert [event.agents for event in chat.of(BackgroundChanged)] == [1, 0]
    assert isinstance(chat.events[-1], BackgroundChanged) and not chat.driver.busy


async def test_what_came_before_a_message_was_read_is_not_its_end(chat: Chat) -> None:
    await chat.open()
    await chat.driver.send("Hi")
    chat.agent.event("assistant.idle")  # of what the agent did until now
    await asyncio.sleep(0.04)
    assert chat.driver.busy and chat.of(TurnDone) == []
    chat.agent.event("user.message")
    chat.agent.answer()
    assert not chat.driver.busy


async def test_a_reply_that_fails_says_why_after_its_end(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.agent.event("session.error", errorType="capacity", message="Bad model")
    chat.agent.answer()
    done, error = chat.events[-2:]
    assert isinstance(done, TurnDone) and done.status == "error"
    assert isinstance(error, Error) and "busy" in error.message
    assert chat.driver.alive
    await chat.send("Again")
    chat.agent.prompts[-1](RpcError("refused", code=AUTH_REQUIRED))
    last = chat.events[-1]
    assert isinstance(last, Error) and last.code == "not_logged_in"


async def test_a_stop_asks_the_agent_and_takes_the_cards_back(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.agent.begin("c", "powershell", command="x")
    asked = chat.agent.permission("c")
    await chat.until(lambda: chat.of(PermissionRequested))
    stopping = asyncio.create_task(chat.driver.interrupt())
    await chat.until(lambda: chat.agent.calls[-1][0] == "session/cancel")
    assert (await asked)["outcome"] == {"outcome": "cancelled"}
    assert len(chat.of(RequestCancelled)) == 1
    chat.agent.say("Info: Operation cancelled", "")
    chat.agent.say("late words")
    chat.agent.answer("cancelled")
    async with asyncio.timeout(HANG_GUARD_S):
        await stopping
    assert [done.status for done in chat.of(TurnDone)] == ["cancelled"]
    assert chat.of(TextDone) == [] and chat.driver.alive
    assert [done.summary for done in chat.of(ToolDone)] == ["Tool stopped"]
    await chat.driver.interrupt()  # nothing is left to stop


async def test_an_agent_that_does_not_stop_is_ended(
    chat: Chat, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(driver_module, "STOP_WAIT_S", 0.02)
    await chat.open()
    await chat.send()
    await asyncio.gather(chat.driver.interrupt(), chat.driver.interrupt())
    assert not chat.driver.alive
    assert [done.status for done in chat.of(TurnDone)] == ["cancelled"]
    (error,) = chat.of(Error)
    assert error.code == "forced_stop"


async def test_a_message_joins_the_reply_it_was_written_for(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    hold = asyncio.Event()

    async def slow(params: Object) -> Object:
        await hold.wait()
        return {"outcome": "injected"}

    chat.agent.answers["_session/steering"] = slow
    joining = asyncio.create_task(chat.driver.steer(TurnInput("And this"), "steer-1"))
    await chat.until(lambda: chat.agent.calls[-1][0] == "_session/steering")
    assert chat.record.sent[-1] == ("And this", 0)  # before the agent has it
    chat.agent.answer()  # the reply ends while the message is on its way
    assert chat.driver.busy
    hold.set()
    await joining
    (joined,), (done,) = chat.of(SteerEnded), chat.of(TurnDone)
    assert joined.outcome == "started"
    assert chat.events.index(joined) < chat.events.index(done)
    assert chat.record.sent[-1] == ("And this", 0)


@pytest.mark.parametrize("why", ["disk", "stop"])
async def test_a_message_goes_nowhere_when_it_is_not_kept_or_stopped_meanwhile(
    chat: Chat, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    await chat.open()
    await chat.send()
    keep = chat.record.sending

    async def kept(text: str, images: int) -> None:
        if why == "disk":
            raise OSError
        await keep(text, images)
        stopping = asyncio.create_task(chat.driver.interrupt())
        await chat.until(lambda: chat.agent.calls[-1][0] == "session/cancel")
        chat.agent.answer("cancelled")
        await stopping

    monkeypatch.setattr(chat.record, "sending", kept)
    with pytest.raises(SendError if why == "disk" else SteerRefused):
        await chat.driver.steer(TurnInput("And this"), "steer-1")
    assert "_session/steering" not in [method for method, _ in chat.agent.calls]
    assert chat.record.sent == [("Hi", 0)] and chat.of(SteerEnded) == []


@pytest.mark.parametrize("why", ["idle", "image", "command", "late", "refused"])
async def test_a_message_that_cannot_join_waits_for_the_next_turn(chat: Chat, why: str) -> None:
    await chat.open()
    message = TurnInput("And this", (IMAGE,) if why == "image" else ())
    if why != "idle":
        await chat.send()
    if why == "command":
        message = TurnInput("/plan")
    if why == "late":
        chat.agent.answers["_session/steering"] = {"outcome": "promptRequired"}
    if why == "refused":
        chat.agent.answers["_session/steering"] = RpcError("refused")
    with pytest.raises(SteerRefused):
        await chat.driver.steer(message, "steer-1")
    assert chat.of(SteerEnded) == [] and len(chat.record.sent) == (0 if why == "idle" else 1)


# How the process ends.


async def test_a_crash_ends_the_reply_and_says_so_last(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.agent.begin("c", "powershell", command="x")
    asked = chat.agent.permission("c")
    await chat.until(lambda: chat.driver.pending())
    chat.agent.die()
    assert (await asked)["outcome"] == {"outcome": "cancelled"}
    kinds = [type(event) for event in chat.events[-4:]]
    assert kinds == [RequestCancelled, ToolDone, TurnDone, Error]
    assert chat.of(ToolDone)[0].summary == "No result received"
    assert chat.of(TurnDone)[0].status == "error" and chat.of(Error)[0].code == "crashed"
    await chat.until(lambda: not list((chat.data / "session-tmp").iterdir()))
    with pytest.raises(SendError, match="disconnected"):
        await chat.driver.send("More")


async def test_a_crash_while_work_goes_on_ends_no_second_reply(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.agent.event("assistant.idle")
    await chat.until(lambda: chat.of(TurnDone))
    chat.agent.die()
    assert len(chat.of(TurnDone)) == 1 and chat.of(Error)[0].code == "crashed"


async def test_a_close_is_no_crash(chat: Chat) -> None:
    """Whoever closes a chat knows how its reply ended, so only the record is told."""
    await chat.open()
    await chat.send()
    chat.agent.say("So far")
    await chat.driver.close()
    await chat.driver.close()
    assert not chat.of(TextDone) and not chat.of(TurnDone) and not chat.of(Error)
    kept = [event for event in chat.record.events if isinstance(event, TextDone | TurnDone)]
    assert [getattr(event, "text", "") for event in kept][:2] == ["So far", ""]
    assert {event.status for event in kept if isinstance(event, TurnDone)} == {"cancelled"}
    assert chat.story[-1] == "flushed" and not chat.driver.busy
    assert list((chat.data / "session-tmp").iterdir()) == []


async def test_a_record_that_the_disk_refuses_ends_the_chat(chat: Chat) -> None:
    await chat.open()
    await chat.send()
    chat.record.failed = True
    chat.agent.say("Lost words")
    (error,) = chat.of(Error)
    assert "record" in error.message and not chat.driver.alive
    await chat.until(lambda: not chat.agent.active)


async def test_the_menu_leaves_out_what_this_chat_refuses(chat: Chat) -> None:
    await chat.open()
    menu = [{"name": "Permissions"}, {"name": "compact", "description": "Make room"}]
    chat.agent.update(sessionUpdate="available_commands_update", availableCommands=menu)
    (changed,) = chat.of(CommandsChanged)
    assert [command.name for command in changed.commands] == ["compact"]
