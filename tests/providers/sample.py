"""A synthetic provider with its own threads. No process starts or reads a real home."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Unpack
from uuid import uuid4

from viki_agent.catalog import HistoryPage
from viki_agent.drivers import own_chats
from viki_agent.drivers.account import AccountStatus
from viki_agent.drivers.app_tools import MSG_NOT_OFFERED, AppToolCall, AppToolCard, AppTools
from viki_agent.drivers.base import Answer, PermissionAnswer, SendError, StartError
from viki_agent.drivers.own_chats import OpenOptions, OwnChats, OwnStart
from viki_agent.drivers.provider import AgentProvider
from viki_agent.events import (
    CodexModelOption,
    Error,
    Event,
    ModelOption,
    PermissionRequested,
    Question,
    QuestionAsked,
    QuestionOption,
    RateLimit,
    RequestAnswered,
    SessionRow,
    SessionStarted,
    TextDone,
    TurnDone,
    TurnStatus,
    Usage,
    UserMessage,
)
from viki_agent.messaging.bot_fence import WriteFence
from viki_agent.session import SessionActor
from viki_agent.storage import ProviderSessionRow

MODELS: list[ModelOption] = [
    CodexModelOption(
        value="small",
        label="Small",
        reasoning_efforts=("low", "high"),
        default_reasoning_effort="low",
        is_default=True,
    ),
    CodexModelOption(
        value="large",
        label="Large",
        reasoning_efforts=("medium", "high"),
        default_reasoning_effort="medium",
    ),
]


class SampleCli:
    def find(self) -> Path | None:
        return None

    def update_argv(self, exe: str) -> list[str]:
        return [exe, "update"]

    def environment(self, env: dict[str, str], real: str) -> dict[str, str]:
        return env

    def updated(self, exe: Path | None, version: str) -> None:
        pass


class SampleAccount:
    refusals: Mapping[str, tuple[int, str]] = {}
    known: AccountStatus | None = None

    async def status(self) -> AccountStatus:
        self.known = AccountStatus("ready", models=MODELS, version="1.0.0")
        return self.known

    async def limits(self, session_id: str | None = None, bot_id: str | None = None) -> None:
        return None

    async def begin(self, account: str | None = None) -> None:
        pass

    async def cancel(self) -> None:
        pass

    async def close(self) -> None:
        pass


class SampleHistory:
    def __init__(self) -> None:
        self.threads: dict[str, list[Event]] = {}

    def append(self, thread: str, prompt: str, reply: TextDone) -> None:
        self.threads.setdefault(thread, []).extend([UserMessage(text=prompt), reply])

    async def listing(self, bindings: list[ProviderSessionRow]) -> list[SessionRow]:
        rows = []
        for row in bindings:
            events = self.threads.get(row["thread_id"] or "")
            first = events[0].text if events and isinstance(events[0], UserMessage) else ""
            rows.append(
                SessionRow(
                    session_id=row["session_id"],
                    provider=row["provider"],
                    title=first,
                    first_prompt=first,
                    entrypoint="viki-agent",
                    modified=row["created_at"],
                    cli_version="1.0.0",
                    other=False,
                )
            )
        return rows

    async def page(
        self,
        session_id: str,
        thread: str | None,
        generation: str,
        *,
        before_uuid: str | None,
        until: str | None,
    ) -> HistoryPage:
        if thread is None or thread not in self.threads:
            return HistoryPage([], None, "missing")
        return HistoryPage(list(self.threads[thread]), None)

    async def whole_history(
        self, session_id: str, thread: str, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage:
        return await self.page(session_id, thread, "", before_uuid=None, until=None)

    async def preview_skills(self, cwd: Path) -> None:
        return None


@dataclass(eq=False, kw_only=True)
class StubDriver:
    """One scripted turn at a time. A card stays open until the window answers or stops."""

    agent: AgentProvider
    history: SampleHistory
    cli: Path
    cwd: Path
    thread_id: str | None
    mode: str
    model: str | None
    effort: str | None
    worker: bool
    reader: bool
    bot_prompt: str | None
    guard: WriteFence | None
    additional_roots: tuple[str, ...]
    app_tools: AppTools | None
    check_roots: Callable[[], Awaitable[tuple[Path, ...]]] | None
    save_thread: Callable[[str], bool] | None
    emit: Callable[[Event], None]
    alive: bool = False
    busy: bool = False
    pid: int | None = None
    answers: list[Answer] = field(default_factory=list)
    _card: PermissionRequested | QuestionAsked | None = None
    _choice: asyncio.Future[bool] | None = None
    _call: asyncio.Task[None] | None = None

    @property
    def models(self) -> list[ModelOption]:
        return MODELS

    async def open(self) -> SessionStarted:
        if self.check_roots is not None:
            await self.check_roots()
        self.alive = True
        return SessionStarted(
            model=self.model or MODELS[0].value,
            mode=self.mode,
            effort=self.effort or "",
            commands=[],
            agents=[],
            models=self.models,
            cli_version="1.0.0",
            resumed=self.thread_id in self.history.threads,
            provider=self.agent,
            additional_folders=list(self.additional_roots),
        )

    def configure(self, model: str | None, effort: str | None) -> None:
        self.model, self.effort = model, effort

    async def set_model(self, model: str) -> None:
        self.model = model

    async def set_permission_mode(self, mode: str) -> None:
        self.mode = mode

    def _finish(self, status: TurnStatus) -> None:
        self.busy = False
        self.emit(TurnDone(status=status, usage=Usage()))

    def _reply(self, text: str, answer: str) -> None:
        assert self.thread_id is not None
        reply = TextDone(block_id=str(uuid4()), text=answer)
        self.history.append(self.thread_id, text, reply)
        self.emit(reply)
        self._finish("success")

    async def send(self, text: str, /) -> None:
        if self.check_roots is not None:
            try:
                await self.check_roots()
            except StartError as exc:
                raise SendError(exc.code, exc.message, unsent=True) from None
        if self.thread_id is None:
            thread = str(uuid4())
            assert self.save_thread is not None and self.save_thread(thread)
            self.thread_id = thread
        self.busy = True
        if text == "hold":
            return
        if text == "limit":
            self.emit(RateLimit(status="rejected", kind="five_hour", resets_at=2_000_000_000))
            self.emit(Error(code="usage_limit", message="Usage limit reached.", recoverable=True))
            self._finish("error")
        elif text == "run":
            self._card = PermissionRequested(
                tool_use_id=str(uuid4()),
                kind="tool",
                tool="Bash",
                summary="echo hello",
                host_command="echo hello",
            )
            self.emit(self._card)
        elif text == "ask":
            question = Question(
                header="Color",
                question="Which color?",
                options=[QuestionOption(label="Blue"), QuestionOption(label="Green")],
            )
            self._card = QuestionAsked(tool_use_id=str(uuid4()), questions=[question])
            self.emit(self._card)
        elif text.startswith("call "):
            self._call = asyncio.create_task(self._use_tool(text))
        else:
            self._reply(text, f"Received {text}")

    async def _use_tool(self, text: str) -> None:
        _, name, raw = text.split(" ", 2)
        if self.app_tools is None or not any(tool.name == name for tool in self.app_tools.tools):
            self._reply(text, MSG_NOT_OFFERED)
            return
        call = AppToolCall(call_id=str(uuid4()), name=name, arguments=json.loads(raw))

        async def ask(card: AppToolCard) -> bool:
            self._choice = asyncio.get_running_loop().create_future()
            self._card = PermissionRequested(
                tool_use_id=call.call_id,
                kind="tool",
                tool=card.label,
                question=card.question,
                summary=card.text,
                from_app=True,
            )
            self.emit(self._card)
            return await self._choice

        answer = await self.app_tools.call(call, ask)
        self._reply(text, answer.text)

    def pending(self) -> list[str]:
        return [self._card.tool_use_id] if self._card else []

    def permission_details(self, tool_use_id: str) -> dict[str, object] | None:
        if self._card is None or self._card.tool_use_id != tool_use_id:
            return None
        return self._card.data()

    def respond(self, tool_use_id: str, answer: Answer) -> bool:
        if tool_use_id not in self.pending():
            return False
        self.answers.append(answer)
        self._card = None
        self.emit(RequestAnswered(tool_use_id=tool_use_id))
        if self._choice is not None:
            self._choice.set_result(isinstance(answer, PermissionAnswer) and answer.allow)
            self._choice = None
        else:
            self._finish("success")
        return True

    async def interrupt(self) -> None:
        if self._call is not None:
            self._call.cancel()
            await asyncio.gather(self._call, return_exceptions=True)
            self._call = None
        self._card = self._choice = None
        if self.busy:
            self._finish("cancelled")

    async def close(self) -> None:
        await self.interrupt()
        self.alive = False


def driver(agent: AgentProvider, history: SampleHistory, start: OwnStart) -> StubDriver:
    return StubDriver(
        agent=agent,
        history=history,
        cli=start.cli,
        cwd=start.cwd,
        thread_id=start.thread_id,
        model=start.model,
        effort=start.effort,
        mode=start.mode,
        worker=start.worker,
        reader=start.reader,
        bot_prompt=start.bot_prompt,
        guard=start.guard,
        additional_roots=start.additional_roots,
        app_tools=start.app_tools,
        check_roots=start.check_roots,
        save_thread=start.save_thread,
        emit=start.emit,
    )


class SampleChats(OwnChats):
    def open(self, binding: ProviderSessionRow, **how: Unpack[OpenOptions]) -> SessionActor:
        history = self._history
        assert isinstance(history, SampleHistory)
        return own_chats.open_own(
            self._record,
            self._services.manager,
            binding,
            find_cli=SampleCli().find,
            driver=lambda start: driver(self._record.id, history, start),
            **how,
        )
