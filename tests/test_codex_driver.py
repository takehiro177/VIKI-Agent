"""The Codex adapter over VIKI's in-process replay pipe, without a provider account."""

from __future__ import annotations

import asyncio
import importlib.metadata
import json
import re
import sys
import threading
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest

from tests.conversations.test_session import setup, watch
from tests.messaging import test_push_guard as pushes
from tests.messaging import test_shell_paths as shell
from tests.messaging.test_bot_fence import CARD_RUN_PLACES, NOTHING_OFF
from viki_agent import protection, session, winproc
from viki_agent.conversations.drafts import draft_scope
from viki_agent.drivers.base import (
    PermissionAnswer,
    QuestionAnswer,
    SendError,
    StartError,
    SteerDriver,
    SteerRefused,
)
from viki_agent.drivers.codex import chats, transport
from viki_agent.drivers.codex import driver as codex_driver
from viki_agent.drivers.codex.driver import CodexDriver, history_events
from viki_agent.drivers.codex.transport import (
    CHUNK,
    MIN_VERSION,
    CodexRPC,
    CodexRPCError,
    find_cli,
    list_models,
    read_account,
)
from viki_agent.events import (
    ContextUpdated,
    Error,
    Event,
    PermissionRequested,
    Question,
    QuestionAsked,
    QuestionOption,
    RateLimit,
    RequestAnswered,
    RequestCancelled,
    SteerEnded,
    TextDelta,
    TextDone,
    ThinkingDelta,
    ThinkingDone,
    ToolDone,
    ToolStarted,
    TurnDone,
)
from viki_agent.messaging.bot_fence import FenceRoots, WriteFence
from viki_agent.messaging.push_guard import MSG_PUSH, push_reason
from viki_agent.messaging.shell_paths import vault_reason
from viki_agent.turn_input import TurnInput

from replay import SID, Entry, FakeChild, FakeSpawner, Frame, expect, out

HANG_GUARD_S = 30
QUESTION_GUIDANCE = (
    "When you need the owner to choose or to answer before you go on, ask with the "
    "request_user_input tool; VIKI Agent shows it as a card and waits for the answer."
)
THREAD = "018d1234-7777-7999-8aaa-123456789012"
TURN = "018d1234-7777-7999-8aaa-123456789013"
WORKSPACE = {
    "type": "workspaceWrite",
    "writableRoots": [],
    "networkAccess": False,
    "excludeTmpdirEnvVar": True,
    "excludeSlashTmp": True,
}


def _spawn(monkeypatch: pytest.MonkeyPatch, script: list[Entry], root: Path) -> FakeSpawner:
    spawner = FakeSpawner(script)
    private_parent = root / "data"
    protection.create_private_directory(private_parent)

    async def start(argv: Sequence[str], *, cwd: Path, env: Mapping[str, str]) -> FakeChild:
        assert list(argv) == [str(root / "codex.exe"), "app-server"]
        assert cwd == private_parent
        assert env["CODEX_HOME"] == str(private_parent / "codex")
        assert "VIKI_AGENT_KEY" not in env
        assert "OPENAI_API_KEY" not in {name.upper() for name in env}
        assert "CODEX_ACCESS_TOKEN" not in {name.upper() for name in env}
        protection.require_private_directory(private_parent / "codex")
        return await spawner(argv, cwd, env)

    monkeypatch.setenv("VIKI_AGENT_KEY", "inherited-test-key")
    monkeypatch.setenv("openai_api_key", "inherited-test-key")
    monkeypatch.setenv("CODEX_ACCESS_TOKEN", "inherited-test-key")
    monkeypatch.setenv("CODEX_HOME", str(root / "ignored"))
    monkeypatch.setattr(transport, "_system_rules", lambda: root / "system" / "rules")
    monkeypatch.setattr(winproc, "spawn", start)
    return spawner


def _reply(id: int, result: Frame) -> Entry:
    return out({"id": id, "result": result})


def _call(id: int, method: str) -> Entry:
    return expect({"id": id, "method": method})


def _notify(method: str, **params: object) -> Entry:
    return out({"method": method, "params": params})


def _hello(root: Path, version: str = MIN_VERSION) -> list[Entry]:
    return [
        _call(1, "initialize"),
        _reply(
            1,
            {
                "userAgent": f"viki-agent/{version} (synthetic)",
                "codexHome": str(root / "data" / "codex"),
            },
        ),
        expect({"method": "initialized"}),
    ]


def _setup(root: Path) -> list[Entry]:
    return [
        *_hello(root),
        _call(2, "account/read"),
        _reply(2, {"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}),
        _call(3, "model/list"),
        _reply(3, {"data": [{"model": "gpt-x"}, {"model": "gpt-y"}], "nextCursor": None}),
    ]


def _start_result(cwd: Path, sandbox: Frame | None = None) -> Frame:
    return {
        "thread": {"id": THREAD, "cwd": str(cwd)},
        "cwd": str(cwd),
        "model": "gpt-x",
        "sandbox": {"type": "dangerFullAccess"} if sandbox is None else sandbox,
        "approvalsReviewer": "user",
        "approvalPolicy": "never",
    }


_CHOICE = {
    "id": "color",
    "header": "Color",
    "question": "Which color?",
    "isOther": True,
    "isSecret": False,
    "options": [{"label": "Blue", "description": "Cool"}, {"label": "Red", "description": "Warm"}],
}
_SECOND = {**_CHOICE, "id": "trim", "question": "Which trim?"}


_DISMISSED = {
    "color": {
        "answers": ["The owner did not choose an answer. Do not assume an answer; ask in the chat."]
    }
}
_REFUSED = {
    "id": "ask",
    "result": {
        "answers": {
            "color": {
                "answers": [
                    "VIKI Agent could not show the question card. "
                    "Do not assume an answer; ask in plain text."
                ]
            }
        }
    },
}
_UNSUPPORTED = {"id": "ask", "error": {"code": -32601, "message": "Request is unsupported."}}


def _question(**overrides: object) -> Entry:
    return out(
        {
            "id": "ask",
            "method": "item/tool/requestUserInput",
            "params": {
                "threadId": THREAD,
                "turnId": TURN,
                "itemId": "native-question",
                "isBlocking": False,
                "questions": [_CHOICE],
                **overrides,
            },
        }
    )


@pytest.mark.parametrize("resume", [False, True])
async def test_codex_unknown_question_feature_falls_back_to_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, resume: bool
) -> None:
    result = _start_result(tmp_path)
    steps = _setup(tmp_path)
    if resume:
        steps.extend([_call(4, "thread/read"), _reply(4, {"thread": result["thread"]})])
    index = 5 if resume else 4
    method = "thread/resume" if resume else "thread/start"
    spawner = _spawn(
        monkeypatch,
        [
            *steps,
            _call(index, method),
            out(
                {
                    "id": index,
                    "error": {
                        "code": -32600,
                        "message": "Unknown feature default_mode_request_user_input",
                    },
                }
            ),
            _call(index + 1, method),
            _reply(index + 1, result),
            _call(index + 2, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _notify(
                "item/agentMessage/delta",
                threadId=THREAD,
                turnId=TURN,
                itemId="text",
                delta="Which color?",
            ),
            _reply(index + 2, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD if resume else None,
        save_thread=lambda _: None,
        emit=events.append,
    )
    try:
        await driver.open()
        await driver.send("Choose colors")
        seen = spawner.children[0].process.replayer.seen
        first, fallback = (frame["params"] for frame in seen[index : index + 2])
        assert first["config"]["features"].pop("default_mode_request_user_input") is True
        assert (
            first.pop("developerInstructions")
            == fallback.pop("developerInstructions") + " " + QUESTION_GUIDANCE
        )
        assert first == fallback
        assert any(
            isinstance(event, TextDelta) and event.text == "Which color?" for event in events
        )
        assert not driver.pending()
    finally:
        await driver.close()


def _question_turn(
    root: Path, monkeypatch: pytest.MonkeyPatch, steps: list[Entry], emit: Callable[[Event], None]
) -> tuple[CodexDriver, FakeSpawner]:
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(root),
            _call(4, "thread/start"),
            _reply(4, _start_result(root)),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(5, {"turn": {"id": TURN}}),
            *steps,
        ],
        root,
    )
    return CodexDriver(
        root / "codex.exe",
        root,
        home=root / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _: None,
        emit=emit,
    ), spawner


@pytest.mark.parametrize(
    "answer,expected",
    [
        (
            QuestionAnswer({"Which trim?": "Red", "Which color?": "Blue"}),
            {"color": {"answers": ["Blue"]}, "trim": {"answers": ["Red"]}},
        ),
        (
            QuestionAnswer(response="Use the existing colors"),
            {"color": {"answers": ["Use the existing colors"]}},
        ),
        (QuestionAnswer(), _DISMISSED),
        (QuestionAnswer({"Unknown": "Blue"}), _DISMISSED),
        (PermissionAnswer(allow=False), _DISMISSED),
        (
            PermissionAnswer(allow=False, message="Card queue full."),
            {"color": {"answers": ["Card queue full."]}},
        ),
    ],
)
async def test_codex_question_waits_for_one_answer(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    answer: QuestionAnswer | PermissionAnswer,
    expected: Frame,
) -> None:
    events: asyncio.Queue[Event] = asyncio.Queue()
    driver, spawner = _question_turn(
        tmp_path,
        monkeypatch,
        [
            _question(questions=[_CHOICE, _SECOND], autoResolutionMs=1),
            expect({"id": "ask", "result": {"answers": expected}}),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        ],
        events.put_nowait,
    )
    try:
        await driver.open()
        launch = spawner.children[0].process.replayer.seen[4]["params"]
        assert QUESTION_GUIDANCE in launch["developerInstructions"]
        assert launch["config"]["features"]["default_mode_request_user_input"] is True
        await driver.send("Choose colors")
        async with asyncio.timeout(HANG_GUARD_S):
            while not isinstance(card := await events.get(), QuestionAsked):
                assert not isinstance(card, (TurnDone, Error))
            assert card.questions == [
                Question(
                    header="Color",
                    question=text,
                    options=[
                        QuestionOption(label="Blue", description="Cool"),
                        QuestionOption(label="Red", description="Warm"),
                    ],
                    multi_select=False,
                )
                for text in ("Which color?", "Which trim?")
            ]
            key = card.tool_use_id
            assert driver.pending() == [key]
            assert not driver.respond(key, PermissionAnswer(allow=True))
            assert driver.respond(key, answer)
            assert not driver.pending() and not driver.respond(key, answer)
            assert await events.get() == RequestAnswered(tool_use_id=key)
            done = await events.get()
            assert isinstance(done, TurnDone) and done.status == "success"
            assert spawner.children[0].process.replayer.seen[-1] == {
                "id": "ask",
                "result": {"answers": expected},
            }
    finally:
        await driver.close()


async def test_codex_question_without_blocking_flag_accepts_a_pick(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    question = _question()
    del question["frame"]["params"]["isBlocking"]
    expected = {"id": "ask", "result": {"answers": {"color": {"answers": ["Red"]}}}}
    done = asyncio.Event()

    def emit(event: Event) -> None:
        if isinstance(event, QuestionAsked):
            assert driver.respond(event.tool_use_id, QuestionAnswer({"Which color?": "Red"}))
        elif isinstance(event, TurnDone):
            done.set()

    driver, spawner = _question_turn(
        tmp_path,
        monkeypatch,
        [
            question,
            expect(expected),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        ],
        emit,
    )
    try:
        await driver.open()
        await driver.send("Choose colors")
        await asyncio.wait_for(done.wait(), HANG_GUARD_S)
        assert spawner.children[0].process.replayer.seen[-1] == expected
    finally:
        await driver.close()


async def test_codex_question_refuses_invalid_or_foreign_requests(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    steps: list[Entry] = []
    for invalid in (
        {"threadId": "subagent"},
        {"turnId": "past"},
        {"itemId": ""},
        {"isBlocking": 1},
        {"isBlocking": None},
        {"questions": [_CHOICE] * 4},
        {"questions": [_CHOICE, {**_SECOND, "isSecret": True}]},
        {"questions": [{**_CHOICE, "isSecret": 0}]},
        {"questions": [_CHOICE, {**_SECOND, "question": "Which color?"}]},
        {"questions": [_CHOICE, {**_SECOND, "id": "color"}]},
        {"questions": [{**_CHOICE, "header": "x" * 49152}]},
        {"questions": [{**_CHOICE, "options": []}]},
        {"questions": [{**_CHOICE, "options": [{"label": "Blue", "description": 5}]}]},
    ):
        steps.extend([_question(**invalid), expect(_REFUSED)])
    for questions in ([], [None], [{"id": " "}], [{"id": 4}, _CHOICE], [{"id": "x" * 49153}]):
        steps.extend([_question(questions=questions), expect(_UNSUPPORTED)])
    steps.append(
        _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"})
    )
    events: list[Event] = []
    done = asyncio.Event()

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, TurnDone | QuestionAsked):
            done.set()

    driver, spawner = _question_turn(tmp_path, monkeypatch, steps, emit)
    try:
        await driver.open()
        await driver.send("Choose colors")
        await asyncio.wait_for(done.wait(), HANG_GUARD_S)
        assert isinstance(events[-1], TurnDone) and events[-1].status == "success"
        assert not driver.pending() and not any(isinstance(e, QuestionAsked) for e in events)
        replies = spawner.children[0].process.replayer.seen[6:]
        assert replies == [step["frame"] for step in steps if step["dir"] == "in"]
    finally:
        await driver.close()


@pytest.mark.parametrize("end", ["interrupt", "close", "exit", "resolved", "completed"])
async def test_codex_question_cancelled_with_request(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, end: str
) -> None:
    steps = [_question(isBlocking=True)]
    if end == "interrupt":
        steps.extend(
            [
                _call(6, "turn/interrupt"),
                _reply(6, {}),
                _notify(
                    "turn/completed", threadId=THREAD, turn={"id": TURN, "status": "interrupted"}
                ),
            ]
        )
    if end == "resolved":
        steps.append(_notify("serverRequest/resolved", threadId=THREAD, requestId="ask"))
    if end == "completed":
        steps.append(
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"})
        )
    events: list[Event] = []
    asked, cancelled = asyncio.Event(), asyncio.Event()

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, QuestionAsked):
            asked.set()
        if isinstance(event, RequestCancelled):
            cancelled.set()

    driver, spawner = _question_turn(tmp_path, monkeypatch, steps, emit)
    try:
        await driver.open()
        await driver.send("Choose colors")
        await asyncio.wait_for(asked.wait(), HANG_GUARD_S)
        (card,) = [event for event in events if isinstance(event, QuestionAsked)]
        if end == "interrupt":
            await driver.interrupt()
        elif end == "close":
            await driver.close()
        elif end == "exit":
            spawner.children[0].process.exit(1)
        await asyncio.wait_for(cancelled.wait(), HANG_GUARD_S)
        assert not driver.pending()
        assert not driver.respond(card.tool_use_id, QuestionAnswer(response="Late"))
        assert events.count(RequestCancelled(tool_use_id=card.tool_use_id)) == 1
        assert not any(isinstance(event, RequestAnswered) for event in events)
    finally:
        await driver.close()


def _command_request(cwd: Path | str, request_id: str = "command", **overrides: object) -> Entry:
    return out(
        {
            "id": request_id,
            "method": "item/commandExecution/requestApproval",
            "params": {
                "threadId": THREAD,
                "turnId": TURN,
                "itemId": "native-command",
                "kind": "command",
                "command": "docker version",
                "cwd": str(cwd),
                **overrides,
            },
        }
    )


@pytest.mark.parametrize(
    "allow,keep_scope,changed",
    [(True, True, False), (False, True, False), (True, False, False), (True, True, True)],
)
async def test_codex_requested_edits_are_reviewed_once_in_the_authorized_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, allow: bool, keep_scope: bool, changed: bool
) -> None:
    root = tmp_path / "project"
    root.mkdir()
    report = {
        **_start_result(root, WORKSPACE),
        "approvalPolicy": "on-request",
        "approvalsReviewer": "user",
    }

    def change(key: str, path: Path) -> Entry:
        return _notify(
            "item/started",
            threadId=THREAD,
            turnId=TURN,
            item={
                "id": key,
                "type": "fileChange",
                "status": "inProgress",
                "changes": [{"path": str(path), "kind": {"type": "add"}, "diff": "+New text"}],
            },
        )

    def ask(key: str, **extra: object) -> Entry:
        return out(
            {
                "id": key,
                "method": "item/fileChange/requestApproval",
                "params": {"itemId": key, "threadId": THREAD, "turnId": TURN, **extra},
            }
        )

    decision = "accept" if allow and keep_scope and not changed else "decline"
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, report),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(5, {"turn": {"id": TURN}}),
            ask("unknown"),
            expect({"id": "unknown", "result": {"decision": "decline"}}),
            change("excluded", root / "unavailable" / "draft.md"),
            ask("excluded"),
            expect({"id": "excluded", "result": {"decision": "decline"}}),
            change("outside", tmp_path / "other.md"),
            ask("outside"),
            expect({"id": "outside", "result": {"decision": "decline"}}),
            change("broad", root / "ok.md"),
            ask("broad", grantRoot=str(tmp_path)),
            expect({"id": "broad", "result": {"decision": "decline"}}),
            change("inside", root / "notes.md"),
            ask("inside"),
            expect({"id": "inside", "result": {"decision": decision}}),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        ],
        tmp_path,
    )
    trusted = True

    async def check_scope() -> tuple[Path, ...]:
        if not trusted:
            raise StartError("bad_request", "Changed project")
        return (root / "unavailable",)

    cards: list[PermissionRequested] = []
    waiting, done = asyncio.Event(), asyncio.Event()

    def emit(event: Event) -> None:
        if isinstance(event, PermissionRequested):
            cards.append(event)
            waiting.set()
        if isinstance(event, TurnDone):
            done.set()

    driver = CodexDriver(
        tmp_path / "codex.exe",
        root,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _id: None,
        emit=emit,
        mode="ask",
        check_roots=check_scope,
    )
    try:
        assert (await driver.open()).mode == "ask"
        await driver.send("Edit the note")
        await asyncio.wait_for(waiting.wait(), HANG_GUARD_S)
        (card,) = cards
        assert "notes.md" in card.summary and "+New text" not in card.summary
        assert (
            card.file_change and "notes.md" in card.file_change and "+New text" in card.file_change
        )
        if changed:
            (root / "notes.md").write_text("Someone else's note", encoding="utf-8")
        trusted = keep_scope
        assert driver.respond(card.tool_use_id, PermissionAnswer(allow=allow))
        assert not driver.respond(card.tool_use_id, PermissionAnswer(allow=True))
        await asyncio.wait_for(done.wait(), HANG_GUARD_S)
        assert not driver.pending()
    finally:
        await driver.close()


@pytest.mark.parametrize(
    "mode,policy,reviewer,sandbox",
    [
        ("ask", "on-request", "user", "workspace-write"),
        ("auto_review", "on-request", "auto_review", "workspace-write"),
        ("full_access", "never", "user", "danger-full-access"),
    ],
)
@pytest.mark.parametrize("resume", [False, True])
async def test_native_codex_permissions_on_start_resume_and_turn(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
    policy: str,
    reviewer: str,
    sandbox: str,
    resume: bool,
) -> None:
    root, extra = tmp_path / "main folder", tmp_path / "共有プロジェクト"
    root.mkdir()
    extra.mkdir()
    rules = tmp_path / "system" / "rules"
    rules.mkdir(parents=True)
    (rules / "ordinary.rules").touch()
    permissions = (
        {"type": "dangerFullAccess"}
        if mode == "full_access"
        else {**WORKSPACE, "writableRoots": [str(extra)]}
    )
    steps = _setup(tmp_path)
    if resume:
        steps.extend(
            [
                _call(4, "thread/read"),
                _reply(4, {"thread": {"id": THREAD, "cwd": str(root)}}),
            ]
        )
    index = 5 if resume else 4
    result = {
        **_start_result(root, permissions),
        "approvalPolicy": policy,
        "approvalsReviewer": reviewer,
    }
    spawner = _spawn(
        monkeypatch,
        [
            *steps,
            _call(index, "thread/resume" if resume else "thread/start"),
            _reply(index, result),
            _call(index + 1, "turn/start"),
            _reply(index + 1, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    driver = CodexDriver(
        tmp_path / "codex.exe",
        root,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD if resume else None,
        save_thread=lambda _id: None,
        emit=lambda _event: None,
        mode=mode,
        additional_roots=(str(extra),),
    )
    try:
        assert (await driver.open()).mode == mode
        await driver.send("Check the other folder")
        seen = spawner.children[0].process.replayer.seen
        launch, turn = (frame["params"] for frame in seen[index : index + 2])
        assert launch["sandbox"] == sandbox
        assert turn["sandboxPolicy"] == permissions
        for request in (launch, turn):
            assert request["approvalPolicy"] == policy
            assert request["approvalsReviewer"] == reviewer
        config = launch["config"]
        assert config["notify"] == []
        assert "mcp_servers" not in config
        if mode == "full_access":
            assert "sandbox_workspace_write" not in config and "windows" not in config
        else:
            assert config["sandbox_workspace_write"]["writable_roots"] == [str(extra)]
            assert ("windows" in config) == (sys.platform == "win32")
            if sys.platform == "win32":
                assert config["windows"] == {"sandbox": "unelevated"}
                assert config["features"]["prefer_mxc"] is True
    finally:
        await driver.close()


@pytest.mark.parametrize(
    "override",
    [
        {"bot_prompt": " "},
        {"additional_roots": ("other",)},
        {"model": "viki-llm/connection"},
        {"effort": "high"},
        {"app_tools": Mock()},
    ],
)
def test_codex_bot_requires_an_isolated_launch(tmp_path: Path, override: Frame) -> None:
    kwargs: Frame = {"mode": "full_access", "bot_prompt": "Review.", "model": None, **override}
    with pytest.raises(StartError, match="Invalid Codex Bot launch"):
        CodexDriver(
            tmp_path / "codex",
            tmp_path,
            home=tmp_path / "profile",
            thread_id=None,
            save_thread=lambda _: None,
            emit=lambda _: None,
            **kwargs,
        )


def _fence(
    root: Path,
    *,
    card_run: bool = False,
    mark: Callable[[str], None] = lambda _: None,
    roots: FenceRoots | None = None,
) -> WriteFence:
    return WriteFence(
        roots or FenceRoots(root, root, root / "data" / "bot-memory", (root / "provider",)),
        tainted=lambda: False,
        mark=mark,
        mcp_off=lambda: NOTHING_OFF,
        own=frozenset(),
        card_run=lambda: card_run,
    )


def _bot(root: Path, **overrides: object) -> CodexDriver:
    kwargs: Frame = {
        "bot_prompt": "Review notes.",
        "guard": _fence(root),
        "model": None,
        "thread_id": None,
        "save_thread": lambda _: None,
        "emit": lambda _: None,
        **overrides,
    }
    return CodexDriver(root / "codex.exe", root, home=root / "data" / "codex", **kwargs)


@pytest.mark.parametrize("mode", ["full_access", "ask", "auto_review"])
def test_codex_bot_requires_its_guard(tmp_path: Path, mode: str) -> None:
    with pytest.raises(StartError, match="safety checks") as error:
        _bot(tmp_path, guard=None, mode=mode)
    assert error.value.code == "bad_request"


@pytest.mark.parametrize(("model", "effort"), [("claude", None), ("gpt-y", "high")])
async def test_codex_bot_refuses_missing_model_or_effort_before_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, model: str, effort: str | None
) -> None:
    spawner = _spawn(monkeypatch, _setup(tmp_path), tmp_path)
    driver = _bot(
        tmp_path,
        model=model,
        effort=effort,
        save_thread=lambda _: pytest.fail("Unlisted selection started a thread"),
    )
    with pytest.raises(StartError, match="model|reasoning"):
        await driver.open()
    assert spawner.children[0].process.replayer.seen[-1]["method"] == "model/list"


@pytest.mark.parametrize("resume", [False, True])
@pytest.mark.parametrize("mode", ["full_access", "ask", "auto_review"])
async def test_codex_bot_keeps_its_prompt_and_permissions_on_start_resume_and_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, resume: bool, mode: str
) -> None:
    full = mode == "full_access"
    permissions = {"type": "dangerFullAccess"} if full else WORKSPACE
    policy = "untrusted"
    reviewer = "auto_review" if mode == "auto_review" else "user"
    steps = _setup(tmp_path)
    if resume:
        steps.extend(
            [
                _call(4, "thread/read"),
                _reply(4, {"thread": {"id": THREAD, "cwd": str(tmp_path)}}),
            ]
        )
    index = 5 if resume else 4
    spawner = _spawn(
        monkeypatch,
        [
            *steps,
            _call(index, "thread/resume" if resume else "thread/start"),
            _reply(
                index,
                {
                    **_start_result(tmp_path, permissions),
                    "approvalPolicy": policy,
                    "approvalsReviewer": reviewer,
                },
            ),
            _call(index + 1, "mcpServerStatus/list"),
            _reply(index + 1, {"data": [], "nextCursor": None}),
            _call(index + 2, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(index + 2, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    saved: list[str] = []
    prompt = "You are the editor. Suggest edits here."
    driver = _bot(
        tmp_path,
        thread_id=THREAD if resume else None,
        save_thread=saved.append,
        mode=mode,
        bot_prompt=prompt,
    )
    try:
        assert (await driver.open()).mode == mode
        await driver.send("Review the draft")
        assert saved == ([] if resume else [THREAD])
    finally:
        await driver.close()
    seen = spawner.children[0].process.replayer.seen
    launch, inventory, turn = (frame["params"] for frame in seen[index : index + 3])
    assert launch["developerInstructions"] == prompt + " " + QUESTION_GUIDANCE
    assert launch["config"]["features"]["default_mode_request_user_input"] is True
    assert launch["sandbox"] == ("danger-full-access" if full else "workspace-write")
    assert inventory["threadId"] == THREAD
    assert turn["input"] == [{"type": "text", "text": "Review the draft"}]
    assert turn["sandboxPolicy"] == permissions
    for request in (launch, turn):
        assert request["approvalPolicy"] == policy and request["approvalsReviewer"] == reviewer
        assert "model" not in request
    config = launch["config"]
    assert config["notify"] == []
    assert config["project_doc_max_bytes"] == 0
    assert config["projects"][str(tmp_path)] == {"trust_level": "untrusted"}
    if full:
        assert "sandbox_workspace_write" not in config and "windows" not in config
    else:
        assert config["sandbox_workspace_write"]["writable_roots"] == []
    assert config["mcp_servers"] == {}
    for name in (
        "apps",
        "hooks",
        "plugins",
        "memories",
        "multi_agent",
        "skill_mcp_dependency_install",
    ):
        assert config["features"][name] is False


@pytest.mark.parametrize(
    "override,inventory",
    [
        ({"sandbox": WORKSPACE}, None),
        ({"sandbox": {"type": "readOnly", "networkAccess": False}}, None),
        ({"sandbox": {}}, None),
        ({"approvalPolicy": "on-request"}, None),
        ({"approvalPolicy": "never"}, None),
        ({"approvalsReviewer": "auto_review"}, None),
        ({"approvalsReviewer": None}, None),
        ({}, {"data": [{"name": "inherited"}]}),
        ({}, {"data": [], "nextCursor": "second"}),
        ({}, {}),
    ],
)
async def test_codex_bot_refuses_unconfirmed_permissions_or_mcp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, override: Frame, inventory: Frame | None
) -> None:
    steps = [
        *_setup(tmp_path),
        _call(4, "thread/start"),
        _reply(4, {**_start_result(tmp_path), "approvalPolicy": "untrusted", **override}),
    ]
    if inventory is not None:
        steps.extend([_call(5, "mcpServerStatus/list"), _reply(5, inventory)])
    spawner = _spawn(monkeypatch, steps, tmp_path)
    driver = _bot(tmp_path, save_thread=lambda _: pytest.fail("unexpected thread binding"))
    with pytest.raises(StartError, match="permissions" if inventory is None else "MCP"):
        await driver.open()
    assert spawner.children[0].released


@pytest.mark.parametrize(("mode", "wrong"), [("ask", "auto_review"), ("auto_review", "user")])
async def test_codex_bot_requires_the_chosen_reviewer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, wrong: str
) -> None:
    reply = {
        **_start_result(tmp_path, WORKSPACE),
        "approvalPolicy": "untrusted",
        "approvalsReviewer": wrong,
    }
    _spawn(monkeypatch, [*_setup(tmp_path), _call(4, "thread/start"), _reply(4, reply)], tmp_path)
    with pytest.raises(StartError, match="permissions"):
        await _bot(tmp_path, mode=mode).open()


def _step(method: str, **params: object) -> Entry:
    return _notify(method, threadId=THREAD, turnId=TURN, **params)


def _edit(key: str, path: str = "note.md", *, count: int = 1, **move: str) -> Entry:
    change = {"path": path, "diff": "+hello", "kind": {"type": "update", **move}}
    return _step(
        "item/started", item={"id": key, "type": "fileChange", "changes": [change] * count}
    )


def _ask_edit(key: str, **params: object) -> Entry:
    return out(
        {
            "id": key,
            "method": "item/fileChange/requestApproval",
            "params": {"threadId": THREAD, "turnId": TURN, "itemId": key, **params},
        }
    )


async def _guarded_turn(
    root: Path,
    monkeypatch: pytest.MonkeyPatch,
    steps: list[Entry],
    *,
    mode: str = "full_access",
    guard: WriteFence | None = None,
    worker: bool = False,
    stopped: bool = False,
    allow: bool = True,
) -> tuple[list[Event], dict[str, str]]:
    report = {
        **_start_result(root, None if mode == "full_access" else WORKSPACE),
        "approvalPolicy": "on-request" if worker else "untrusted",
        "approvalsReviewer": "auto_review" if mode == "auto_review" else "user",
    }
    status = "interrupted" if stopped else "completed"
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(root),
            _call(4, "thread/start"),
            _reply(4, report),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": []}),
            _call(6, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(6, {"turn": {"id": TURN}}),
            *steps,
            *([_call(7, "turn/interrupt"), _reply(7, {})] if stopped else []),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": status}),
        ],
        root,
    )
    events: list[Event] = []
    done = asyncio.Event()

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, PermissionRequested):
            assert driver.respond(event.tool_use_id, PermissionAnswer(allow=allow))
        if isinstance(event, TurnDone):
            done.set()

    driver = (
        _worker(root, mode=mode, emit=emit)
        if worker
        else _bot(root, guard=guard or _fence(root), mode=mode, emit=emit)
    )
    try:
        await driver.open()
        await driver.send("Review")
        await asyncio.wait_for(done.wait(), HANG_GUARD_S)
        assert not driver.pending()
    finally:
        await driver.close()
    seen = spawner.children[0].process.replayer.seen
    interrupts = [f["params"] for f in seen if f.get("method") == "turn/interrupt"]
    assert interrupts == ([{"threadId": THREAD, "turnId": TURN}] if stopped else [])
    return events, {f["id"]: f["result"]["decision"] for f in seen if "result" in f}


def _quoted(word: str) -> str:
    """One word as Codex writes it: `Quoter::quote` of Rust's shlex 1.3.0. Each chunk is the
    longest text one quoting style can hold, unquoted if possible, then `'`, then `"`."""
    out = "" if word else "''"
    while word:
        styles, size = ("", "'", '"'), 0
        if word[0] == "^":
            styles, size = ("'",), 1
        while size < len(word):
            char = word[size]
            left = [style for style in styles if _style_holds(style, char)]
            if not left:
                break
            styles, size = tuple(left), size + 1
        chunk, word = word[:size], word[size:]
        if styles[0] == '"':
            chunk = re.sub(r'(["\\])', r"\\\1", chunk)
        out += styles[0] + chunk + styles[0]
    return out


def _style_holds(style: str, char: str) -> bool:
    if not style:
        return char.isascii() and (char.isalnum() or char in "+-./:@]_")
    return char not in ("'^\\" if style == "'" else "`$!^")


def _rendered(*argv: str) -> str:
    return " ".join(map(_quoted, argv))


# The shells Codex runs a script with, as it finds them on each system.
_WRAPPERS = [
    (r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe", "-Command"),
    (r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe", "-NoProfile", "-Command"),
    (r"C:\Program Files\PowerShell\7\pwsh.exe", "-Command"),
    (r"C:\Program Files\PowerShell\7\pwsh.exe", "-NoProfile", "-Command"),
    ("powershell.exe", "-Command"),
    ("/usr/local/bin/pwsh", "-NoProfile", "-Command"),
    ("/bin/zsh", "-lc"),
    ("/bin/bash", "-lc"),
    ("/bin/bash", "-c"),
    ("/bin/sh", "-c"),
    ("sh", "-c"),
    (r"C:\Program Files\Git\bin\bash.exe", "-lc"),
    (r"C:\WINDOWS\system32\cmd.exe", "/c"),
    ("cmd", "/c"),
]
_POWERSHELL = _rendered(*_WRAPPERS[0]) + " "
# Codex starts a PowerShell script with this line when it runs it, after the approval.
_ENCODING = "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n"
_ALLOWED_SCRIPTS = [
    _ENCODING + "git status",
    "git status",
    "gh pr view 1",
    'git commit -m "it\'s done"',
    "git commit -m 'costs $5 \"now\"'",
    r"type C:\notes\a.md",
    "echo `date` $HOME",
    "echo a^b!",
    "^echo ok",
    "git status\ngit diff",
    "git status\r\ngit diff",
    "echo 日本語 > notes/メモ.md",
    "Get-ChildItem | Where-Object { $_.Name -like '*.md' }",
    "# git\n  ",
]
_REFUSED_SCRIPTS = [
    _ENCODING + "git push",
    "git push",
    "gh pr create --fill",
    "git 'push'",
    'git "push" origin',
    "git $x push",
    "git status\ngit push",
    "git status\r\ngit push",
    "echo 日本語; git push",
    "echo ok ^& git push!",
    "echo `git push`",
]
_KEPT_SCRIPTS = ["cat memory/メモ.md", r"type memory\a.md", "cat 'bot-memory/a.md'"]


@pytest.mark.parametrize(
    "word,text",
    [
        ("", "''"),
        ("foobar", "foobar"),
        ("foo bar", "'foo bar'"),
        ("'\"", r'''"'\""'''),
        (r"C:\a b", r'"C:\\a b"'),
        ("^a^", "'^a''^'"),
        ("it's $5", """"it's "'$5\'"""),
        ("メモ", "'メモ'"),
    ],
)
def test_the_quoting_helper_follows_the_rules_of_rusts_shlex(word: str, text: str) -> None:
    assert _quoted(word) == text


@pytest.mark.parametrize("command", [" ", "'", "git status", "it's done", "/usr/bin/git status"])
def test_text_that_starts_no_shell_is_judged_as_it_is(command: str) -> None:
    assert codex_driver._guard_command(command) == command


@pytest.mark.parametrize("wrapper", _WRAPPERS, ids=" ".join)
async def test_codex_commands_get_the_answer_their_script_gets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, wrapper: tuple[str, ...]
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    for role in ("Bot", "worker"):
        driver = _approving_worker(tmp_path)
        if role == "Bot":
            driver = _bot(tmp_path, thread_id=THREAD)
        for script in (*_ALLOWED_SCRIPTS, *_REFUSED_SCRIPTS, *_KEPT_SCRIPTS):
            refused = script in _REFUSED_SCRIPTS or (role == "Bot" and script in _KEPT_SCRIPTS)
            for command in (script, _rendered(*wrapper, script)):
                got = await _answer(driver, tmp_path, command)
                assert got == ("decline" if refused else "accept"), (role, command)


@pytest.mark.parametrize("state", ["plain", "card", "web", "unreadable"])
async def test_codex_bot_reads_vault_skills_until_the_session_is_marked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    guard = _fence(tmp_path, card_run=state == "card")
    if state == "web":
        guard.note("web")
    if state == "unreadable":
        monkeypatch.setattr(guard, "_tainted", Mock(side_effect=OSError("store")))
    driver = _bot(tmp_path, guard=guard, thread_id=THREAD)
    expected = "decline" if state in ("web", "unreadable") else "accept"
    for wrapper in (_WRAPPERS[1], _WRAPPERS[7]):
        read = _rendered(*wrapper, "cat .agents/skills/x/SKILL.md")
        assert await _answer(driver, tmp_path, read) == expected
        listing = _rendered(*wrapper, "ls")
        assert await _answer(driver, tmp_path / ".agents" / "skills", listing) == expected
        assert await _answer(driver, tmp_path, listing) == "accept"


async def test_codex_bot_rechecks_a_pending_command_after_a_web_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    guard = _fence(tmp_path)

    def emit(event: Event) -> None:
        if isinstance(event, PermissionRequested):
            guard.note("web")
        _allow(driver, event)

    driver = _bot(tmp_path, mode="ask", guard=guard, thread_id=THREAD, emit=emit)
    assert await _answer(driver, tmp_path, "cat .agents/skills/x/SKILL.md") == "decline"
    assert driver._turn is not None and driver._turn.refusals == 1 and not driver._turn.reviewed


def _allow(driver: CodexDriver, event: Event) -> None:
    if isinstance(event, PermissionRequested):
        assert driver.respond(event.tool_use_id, PermissionAnswer(allow=True))


def _approving_worker(root: Path) -> CodexDriver:
    driver = _worker(root, thread_id=THREAD, emit=lambda e: _allow(driver, e))
    return driver


async def _answer(driver: CodexDriver, cwd: Path | str, command: str) -> str:
    """The decision on one command, in a turn of its own."""
    driver._turn = codex_driver._Turn(id=TURN)
    request = _command_request(cwd, command=command)["frame"]
    reply = driver._request(request["id"], request["method"], request["params"])
    assert callable(reply)
    answer = await reply()
    assert answer is not None
    return answer["decision"]


@pytest.mark.parametrize(
    "command",
    [
        "powershell.exe",
        "powershell.exe -NoExit -Command 'git status'",
        "powershell.exe -Command git status",
        "powershell.exe -Command 'git status",
        _rendered("powershell.exe", "-Command", ""),
        "bash notes.sh",
        "bash -lc 'git status' extra",
        "bash -C 'git status'",
        "./bash -lc 'git status'",
        "cmd /k 'git status'",
        r"C:\Windows\powershell.exe -Command 'git status'",
        "<command included NUL byte>",
    ],
)
async def test_a_shell_in_a_shape_codex_never_writes_is_refused_for_a_bot_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, command: str
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    assert await _answer(_bot(tmp_path, thread_id=THREAD), tmp_path, command) == "decline"
    worker = _approving_worker(tmp_path)
    assert await _answer(worker, tmp_path, command) == "accept"
    assert await _answer(worker, tmp_path, command + " git push") == "decline"


@pytest.mark.parametrize("mode", ["full_access", "ask"])
@pytest.mark.parametrize(
    "folder,refused",
    [
        ("memory", True),
        ("bot-memory/b1", True),
        ("system/memory", True),
        ("data", True),
        ("data/bot-memory/w1", True),
        ("provider/hooks", True),
        (".claude", True),
        (".agents/skills", False),
        (".codex", False),
        ("data/session-tmp/ab12cd34", False),
        ("notes", False),
        (".", False),
    ],
)
async def test_codex_bot_commands_are_refused_in_a_protected_working_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, folder: str, refused: bool
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    cwd = tmp_path / folder
    cwd.mkdir(parents=True, exist_ok=True)
    cards: list[Event] = []

    def emit(event: Event) -> None:
        cards.append(event)
        _allow(driver, event)

    driver = _bot(tmp_path, mode=mode, thread_id=THREAD, emit=emit)
    assert await _answer(driver, cwd, "git status") == ("decline" if refused else "accept")
    assert driver._turn is not None and driver._turn.refusals == refused
    assert bool(cards) == (mode == "ask" and not refused)


@pytest.mark.parametrize("mode", ["ask", "full_access"])
async def test_codex_bot_command_approvals_run_the_push_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    push = {"type": "commandExecution", "id": "p", "command": "git -C . push origin HEAD"}
    read = {"type": "commandExecution", "id": "r", "command": _POWERSHELL + "'git status'"}
    events, answers = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [
            _step("item/started", item=push),
            _command_request(tmp_path, "push", itemId="p", command=push["command"]),
            expect({"id": "push"}),
            _step("item/completed", item={**push, "status": "declined"}),
            _step("item/started", item=read),
            _command_request(tmp_path, "read", itemId="r", command=read["command"]),
            expect({"id": "read"}),
            _step("item/commandExecution/outputDelta", itemId="r", delta="output"),
            _step("item/completed", item={**read, "status": "completed"}),
        ],
        mode=mode,
    )
    assert answers == {"push": "decline", "read": "accept"}
    cards = [e.host_command for e in events if isinstance(e, PermissionRequested)]
    assert cards == ([read["command"]] if mode == "ask" else [])
    assert not any(isinstance(e, Error) for e in events)
    summaries = [e.summary for e in events if isinstance(e, ToolDone)]
    assert summaries == [MSG_PUSH[:119] + "…", "Tool finished"]


async def test_codex_bot_forwards_the_same_commands_as_the_shared_guards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", shell.U)
    monkeypatch.setenv("USERPROFILE", shell.U)
    monkeypatch.setattr(CodexRPC, "active", True)

    async def compare(roots: FenceRoots, command: str, cwd: str | None) -> None:
        driver = _bot(tmp_path, guard=_fence(tmp_path, roots=roots), thread_id=THREAD)
        folder = cwd or str(roots.cwd)
        reason = push_reason(command) or vault_reason(command, roots, folder, tainted=False)
        rendered = _POWERSHELL + _quoted(command)
        got = await _answer(driver, folder, rendered)
        assert got == ("decline" if reason else "accept"), command

    for command in pushes.ALLOWED + pushes.PUSH + pushes.GITHUB:
        await compare(shell.WIN_ROOTS, command, shell.WIN)
    for table in (
        shell.WIN_DENIED,
        shell.WIN_ALLOWED,
        shell.WIN_DATA_DENIED,
        shell.WIN_DATA_ALLOWED,
    ):
        for command, cwd in table:
            await compare(shell.WIN_ROOTS, command, cwd)
    for command, cwd in shell.POSIX_DENIED + shell.POSIX_ALLOWED:
        await compare(shell.POSIX_ROOTS, command, cwd)
    for cwd in (shell.HOME_TREE, shell.HOME_VAULT):
        for command, _ in shell.HOME_DENIED:
            await compare(shell._home_roots(cwd), command, cwd)
    for command in shell.HOME_ALLOWED:
        await compare(shell._home_roots(shell.HOME_TREE), command, shell.HOME_TREE)


async def test_codex_bot_refusals_share_one_limit_per_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events, answers = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [
            _command_request(tmp_path, "wrapper", command=_POWERSHELL + "'unterminated"),
            expect({"id": "wrapper"}),
            _edit("move", move_path="memory/note.md"),
            _ask_edit("move"),
            expect({"id": "move"}),
            _command_request(tmp_path, "push", command=_POWERSHELL + "'git push'"),
            expect({"id": "push"}),
        ],
    )
    assert answers == {"wrapper": "decline", "move": "decline", "push": "cancel"}
    (error,) = [e for e in events if isinstance(e, Error)]
    assert error.recoverable and error.code == "bad_request"
    assert error.message.endswith(MSG_PUSH)


async def test_codex_bot_each_turn_starts_without_approvals_or_refusals(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, {**_start_result(tmp_path), "approvalPolicy": "untrusted"}),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": []}),
            _call(6, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(6, {"turn": {"id": TURN}}),
            _command_request(tmp_path, "one", command="git push", itemId="a"),
            expect({"id": "one"}),
            _command_request(tmp_path, "two", command="git push", itemId="b"),
            expect({"id": "two"}),
            _command_request(tmp_path, "read", command="git status", itemId="c"),
            expect({"id": "read"}),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
            _call(7, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": "next"}),
            _reply(7, {"turn": {"id": "next"}}),
            _command_request(tmp_path, "three", command="git push", turnId="next"),
            expect({"id": "three"}),
            _notify(
                "item/commandExecution/outputDelta",
                threadId=THREAD,
                turnId="next",
                itemId="c",
                delta="output",
            ),
            _call(8, "turn/interrupt"),
            _reply(8, {}),
            _notify(
                "turn/completed", threadId=THREAD, turn={"id": "next", "status": "interrupted"}
            ),
        ],
        tmp_path,
    )
    done = asyncio.Event()
    driver = _bot(tmp_path, emit=lambda e: done.set() if isinstance(e, TurnDone) else None)
    try:
        await driver.open()
        for _ in range(2):
            done.clear()
            await driver.send("Review")
            await asyncio.wait_for(done.wait(), HANG_GUARD_S)
    finally:
        await driver.close()
    seen = spawner.children[0].process.replayer.seen
    assert [f["result"]["decision"] for f in seen if "result" in f] == [
        "decline",
        "decline",
        "accept",
        "decline",
    ]
    assert seen[-1]["method"] == "turn/interrupt" and seen[-1]["params"]["turnId"] == "next"


async def test_codex_bot_rechecks_a_pending_edit_after_a_web_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)

    def emit(event: Event) -> None:
        if isinstance(event, PermissionRequested):
            driver._notification(
                "item/started",
                {"threadId": THREAD, "turnId": TURN, "item": {"id": "search", "type": "webSearch"}},
            )
            assert driver.respond(event.tool_use_id, PermissionAnswer(allow=True))

    driver = _bot(tmp_path, mode="ask", thread_id=THREAD, emit=emit)
    driver._turn = codex_driver._Turn(id=TURN)
    driver._notification("item/started", _edit("edit", "CLAUDE.md")["frame"]["params"])
    request = _ask_edit("edit")["frame"]
    reply = driver._request("edit", request["method"], request["params"])
    assert callable(reply)
    assert await reply() == {"decision": "decline"}
    assert driver._turn.refusals == 1 and not driver._turn.reviewed


@pytest.mark.parametrize("failure", ["raise", "deadline"])
async def test_codex_bot_guard_errors_decline_before_any_card(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    guard = _fence(tmp_path)
    check = AsyncMock(return_value=None)
    if failure == "raise":
        check.side_effect = RuntimeError("test failure")
    else:
        monkeypatch.setattr(codex_driver, "GUARD_DEADLINE_S", 0)
    monkeypatch.setattr(guard, "check_command", check)
    monkeypatch.setattr(guard, "check_write", check)
    events, answers = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [
            _command_request(tmp_path, command=_POWERSHELL + "pwsh"),
            expect({"id": "command"}),
            _edit("move", movePath="new.md"),
            _ask_edit("move"),
            expect({"id": "move"}),
        ],
        mode="ask",
        guard=guard,
    )
    assert answers == {"command": "decline", "move": "decline"}
    assert not any(isinstance(e, PermissionRequested) for e in events)
    assert check.await_args_list[0].args == ("pwsh", str(tmp_path))
    paths, sid = check.await_args_list[1].args
    assert list(paths) == [str(tmp_path / "note.md"), str(tmp_path / "new.md")]
    assert sid is None


@pytest.mark.parametrize("mode", ["full_access", "ask"])
async def test_codex_bot_checks_every_edit_and_keeps_the_request_limits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    steps: list[Entry] = []
    for name, params in [
        ("stdin", {"kind": "writeStdin"}),
        ("network", {"networkApprovalContext": {}}),
        ("extra", {"additionalPermissions": {}}),
        ("empty", {"command": ""}),
        ("long", {"command": "x" * 8193}),
        ("stale", {"turnId": "earlier"}),
        ("choice", {"availableDecisions": ["decline"]}),
    ]:
        steps.extend([_command_request(tmp_path, name, **params), expect({"id": name})])
    events, answers = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [
            *steps,
            _ask_edit("missing"),
            expect({"id": "missing"}),
            _edit("many", count=33),
            _ask_edit("many"),
            expect({"id": "many"}),
            _edit("grant"),
            _ask_edit("grant", grantRoot=str(tmp_path)),
            expect({"id": "grant"}),
            _edit("move", movePath="bot-memory/note.md"),
            _ask_edit("move"),
            expect({"id": "move"}),
            _step(
                "item/completed", item={"id": "move", "type": "fileChange", "status": "declined"}
            ),
            _edit("ordinary"),
            _ask_edit("ordinary"),
            expect({"id": "ordinary"}),
            _step(
                "item/completed",
                item={"id": "ordinary", "type": "fileChange", "status": "completed"},
            ),
        ],
        mode=mode,
    )
    assert answers.pop("ordinary") == "accept"
    assert len(answers) == len(steps) // 2 + 4 and set(answers.values()) == {"decline"}
    cards = [e.tool for e in events if isinstance(e, PermissionRequested)]
    assert cards == (["Edit"] if mode == "ask" else [])
    assert not any(isinstance(e, Error) for e in events)


@pytest.mark.parametrize("state", ["plain", "web", "mcp", "card"])
async def test_codex_bot_file_requests_use_the_same_fence_including_new_marks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    marked = asyncio.Event()
    loop = asyncio.get_running_loop()
    stored: list[str] = []

    def mark(source: str) -> None:
        stored.append(source)
        loop.call_soon_threadsafe(marked.set)

    guard = _fence(tmp_path, card_run=state == "card", mark=mark)
    driver = _bot(tmp_path, guard=guard, thread_id=THREAD)
    blocked = ["memory/m.md", "bot-memory/m.md", "data/file", "provider/file"]
    for name in [*CARD_RUN_PLACES, *blocked, "notes/draft.md"]:
        driver._turn = codex_driver._Turn(id=TURN)
        if state in ("web", "mcp"):
            kind = "webSearch" if state == "web" else "mcpToolCall"
            driver._notification(
                "item/started",
                _step("item/started", item={"id": "read", "type": kind})["frame"]["params"],
            )
        driver._notification("item/started", _edit("edit", name)["frame"]["params"])
        request = _ask_edit("edit")["frame"]
        reply = driver._request("edit", request["method"], request["params"])
        assert callable(reply)
        denied = name in blocked or (name in CARD_RUN_PLACES and state != "plain")
        assert await reply() == {"decision": "decline" if denied else "accept"}, name
    if state in ("web", "mcp"):
        await asyncio.wait_for(marked.wait(), HANG_GUARD_S)
        assert stored == [state]
    else:
        assert stored == []


_REVIEW = "item/autoApprovalReview/started"
_TERMINAL = "item/commandExecution/terminalInteraction"


async def test_codex_bot_stops_when_its_terminal_check_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    guard = _fence(tmp_path)
    check = AsyncMock(side_effect=RuntimeError("test failure"))
    monkeypatch.setattr(guard, "check_command", check)
    events, _ = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [_step(_TERMINAL, itemId="c", stdin="git status\n")],
        guard=guard,
        stopped=True,
    )
    check.assert_awaited_once()
    assert len([event for event in events if isinstance(event, Error)]) == 1


@pytest.mark.parametrize(
    "hit",
    [
        _step(
            "item/completed", item={"id": "c", "type": "commandExecution", "status": "completed"}
        ),
        _step("item/commandExecution/outputDelta", itemId="c", delta="result"),
        _step("item/completed", item={"id": "edit", "type": "fileChange", "status": "completed"}),
        _step(_REVIEW, action={"type": "command", "command": "git status"}),
        _step(_TERMINAL, itemId="c", stdin="git push\n"),
    ],
    ids=["command", "output", "edit", "review", "terminal"],
)
@pytest.mark.parametrize("mode", ["full_access", "ask"])
async def test_codex_bot_stops_the_current_turn_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, hit: Entry, mode: str
) -> None:
    events, _ = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [_step("item/started", item={"id": "c", "type": "commandExecution"}), hit, hit],
        mode=mode,
        stopped=True,
    )
    (error,) = [e for e in events if isinstance(e, Error)]
    assert error.recoverable and error.code == "bad_request"
    assert "hadn't checked" in error.message


async def test_codex_bot_ignores_other_reviews_and_checks_terminal_input(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    guard = _fence(tmp_path)
    check = AsyncMock(return_value=None)
    monkeypatch.setattr(guard, "check_command", check)
    events, _ = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [
            _notify(_REVIEW, threadId=THREAD, turnId="previous"),
            _notify(_REVIEW, threadId="other", turnId=TURN),
            _step(_TERMINAL, itemId="c", stdin="git status\n"),
            _step(
                "item/completed", item={"id": "d", "type": "commandExecution", "status": "declined"}
            ),
        ],
        guard=guard,
    )
    check.assert_awaited_once_with("git status\n", str(tmp_path), judge_cwd=True)
    assert not any(isinstance(e, Error) for e in events)


@pytest.mark.parametrize(
    "typed,stopped",
    [
        ([("c", "git"), ("c", " push\n")], True),
        ([("c", "git status\ngit"), ("c", " pu"), ("c", "sh\n")], True),
        # A continued line is one line, and a chunk of its own is judged alone too.
        ([("c", "git \\\n"), ("c", "push\n")], True),
        ([("c", "y"), ("c", "git push\n")], True),
        # Text typed into a program is not a command Codex wrote out for a shell.
        ([("c", "powershell.exe\n"), ("c", "'git' status\n")], False),
        ([("c", "git\n"), ("c", "echo push\n")], False),
        ([("c", "git"), ("other", " push\n")], False),
        ([("c", "x" * 5000 + "\n"), ("c", "x" * 5000 + "\n")], False),
        ([("c", "x" * 5000), ("c", "x" * 5000)], True),
    ],
)
async def test_codex_bot_judges_a_typed_line_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, typed: list[tuple[str, str]], stopped: bool
) -> None:
    events, _ = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [_step(_TERMINAL, itemId=item, stdin=text) for item, text in typed],
        stopped=stopped,
    )
    assert len([e for e in events if isinstance(e, Error)]) == stopped


@pytest.mark.parametrize("ended", [False, True])
async def test_codex_bot_judges_a_line_typed_over_two_turns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ended: bool
) -> None:
    driver = _bot(tmp_path, thread_id=THREAD)
    stops: list[object] = []
    monkeypatch.setattr(driver, "_stop_unreviewed", stops.append)

    async def typed(turn_id: str, text: str) -> None:
        driver._turn = codex_driver._Turn(id=turn_id)
        params = {"threadId": THREAD, "turnId": turn_id, "itemId": "c", "stdin": text}
        judged = driver._notification(_TERMINAL, params)
        assert judged is not None
        await judged

    await typed("first", "git")
    if ended:  # the program's own end arrives under the turn that started it
        item = {"id": "c", "type": "commandExecution", "status": "completed"}
        driver._turn = codex_driver._Turn(id="second")
        done = {"threadId": THREAD, "turnId": "first", "item": item}
        assert driver._notification("item/completed", done) is None
    await typed("second", " push\n")
    assert len(stops) == 1


async def test_codex_bot_stops_past_its_limit_of_unfinished_lines(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    driver = _bot(tmp_path, thread_id=THREAD)
    turn = driver._turn = codex_driver._Turn(id=TURN)
    stops: list[object] = []
    monkeypatch.setattr(driver, "_stop_unreviewed", stops.append)
    for number in range(codex_driver._MAX_TYPED_PROGRAMS):
        await driver._typed_text(turn, str(number), "y")
    assert stops == []
    await driver._typed_text(turn, "one more", "y")
    assert stops == [turn]


async def test_codex_bot_input_reported_after_its_program_ended_uses_no_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    driver = _bot(tmp_path, thread_id=THREAD)
    turn = driver._turn = codex_driver._Turn(id=TURN)
    stops: list[object] = []
    monkeypatch.setattr(driver, "_stop_unreviewed", stops.append)
    for number in range(codex_driver._MAX_ENDED_PROGRAMS + 100):
        item = {"id": str(number), "type": "commandExecution", "status": "completed"}
        driver._notification("item/completed", {"threadId": THREAD, "turnId": "old", "item": item})
        await driver._typed_text(turn, str(number), "q")
    assert stops == []
    assert len(driver._typed) == len(driver._ended) == codex_driver._MAX_ENDED_PROGRAMS
    # Late input is still judged as one line.
    last = next(reversed(driver._ended))
    await driver._typed_text(turn, last, "\ngit")
    await driver._typed_text(turn, last, " push\n")
    assert stops == [turn]


async def test_a_folder_replaced_during_the_last_check_declines_an_allowed_command(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    guard = _fence(tmp_path)
    folder = [1]
    checks: list[str] = []

    async def check(command: str, cwd: str, **_: object) -> None:
        checks.append(command)
        if len(checks) == 2:  # after Allow
            folder[0] = 2

    driver = _bot(
        tmp_path, mode="ask", guard=guard, thread_id=THREAD, emit=lambda e: _allow(driver, e)
    )
    monkeypatch.setattr(guard, "check_command", check)
    monkeypatch.setattr(driver, "_command_in_scope", AsyncMock(side_effect=lambda _: folder[0]))
    async with asyncio.timeout(HANG_GUARD_S):
        assert await _answer(driver, tmp_path, "git status") == "decline"
    assert len(checks) == 2


@pytest.mark.parametrize("when", ["before", "checking", "asking"])
@pytest.mark.parametrize("mode", ["full_access", "ask"])
async def test_codex_edits_that_change_after_they_were_shown_are_declined(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, when: str
) -> None:
    monkeypatch.setattr(CodexRPC, "active", True)
    guard = _fence(tmp_path)
    changed = _step("item/fileChange/patchUpdated", itemId="edit", changes=[])["frame"]
    events: list[Event] = []

    def change() -> None:
        driver._notification(changed["method"], changed["params"])

    async def check(paths: Sequence[str], session_id: str | None) -> None:
        if when == "checking":
            change()

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, PermissionRequested):
            if when == "asking":
                change()
            driver.respond(event.tool_use_id, PermissionAnswer(allow=True))

    monkeypatch.setattr(guard, "check_write", check)
    driver = _bot(tmp_path, mode=mode, guard=guard, thread_id=THREAD, emit=emit)
    driver._turn = codex_driver._Turn(id=TURN)
    driver._notification("item/started", _edit("edit")["frame"]["params"])
    if when == "before":
        change()
    request = _ask_edit("edit")["frame"]
    reply = driver._request("edit", request["method"], request["params"])
    async with asyncio.timeout(HANG_GUARD_S):
        answer = await reply() if callable(reply) else reply
    shown = [type(e) for e in events if not isinstance(e, ToolStarted)]
    if when == "asking" and mode == "full_access":
        assert answer == {"decision": "accept"}  # nothing was shown, so nothing changed
        return
    assert answer == {"decision": "decline"} and not driver.pending()
    assert shown == ([PermissionRequested, RequestCancelled] if when == "asking" else [])


@pytest.mark.parametrize("first", ["checks", "owner"])
async def test_codex_stops_of_one_turn_share_one_interrupt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, first: str
) -> None:
    calls: list[str] = []

    async def call(_rpc: CodexRPC, method: str, _params: Frame | None = None) -> Frame:
        calls.append(method)
        return {}

    monkeypatch.setattr(CodexRPC, "active", True)
    monkeypatch.setattr(CodexRPC, "call", call)
    events: list[Event] = []
    driver = _bot(tmp_path, thread_id=THREAD, emit=events.append)
    turn = driver._turn = codex_driver._Turn(id=TURN)
    turn.registered.set()
    if first == "checks":
        ran = _step("item/commandExecution/outputDelta", itemId="c", delta="result")["frame"]
        driver._notification(ran["method"], ran["params"])
    stops = [asyncio.create_task(driver.interrupt()) for _ in range(3)]
    for _ in range(3):
        await asyncio.sleep(0)
    stops[0].cancel()  # a wait given up leaves the interrupt to the others
    await asyncio.sleep(0)
    assert not any(stop.done() for stop in stops[1:])
    driver._notification(
        "turn/completed", {"threadId": THREAD, "turn": {"id": TURN, "status": "interrupted"}}
    )
    async with asyncio.timeout(HANG_GUARD_S):
        await asyncio.gather(*stops[1:])
    assert calls == ["turn/interrupt"]
    assert [e.status for e in events if isinstance(e, TurnDone)] == ["cancelled"]


class _HeldChecks:
    """A Bot's fence whose command checks wait until the test lets them go."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, count: int) -> None:
        self.guard = _fence(root)
        self.waiting, self.release = asyncio.Event(), asyncio.Event()
        self.commands: list[str] = []
        judge = self.guard.check_command

        async def check(command: str, cwd: str, *, judge_cwd: bool = False) -> str | None:
            self.commands.append(command)
            if len(self.commands) == count:
                self.waiting.set()
            await self.release.wait()
            return await judge(command, cwd, judge_cwd=judge_cwd)

        monkeypatch.setattr(self.guard, "check_command", check)


async def test_codex_bot_checks_two_commands_at_once_each_on_its_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    held = _HeldChecks(tmp_path, monkeypatch, 2)
    monkeypatch.setattr(CodexRPC, "active", True)
    driver = _bot(tmp_path, guard=held.guard, thread_id=THREAD)
    turn = driver._turn = codex_driver._Turn(id=TURN)
    replies = []
    for item, command in (("a", "git push"), ("b", "git status")):
        request = _command_request(tmp_path, item, itemId=item, command=command)["frame"]
        reply = driver._request(request["id"], request["method"], request["params"])
        assert callable(reply)
        replies.append(asyncio.ensure_future(reply()))
    async with asyncio.timeout(HANG_GUARD_S):
        await held.waiting.wait()
        assert not any(reply.done() for reply in replies)
        held.release.set()
        assert await asyncio.gather(*replies) == [{"decision": "decline"}, {"decision": "accept"}]
    assert turn.reviewed == {"b"} and turn.refusals == 1 and list(turn.refusal_reasons) == ["a"]


@pytest.mark.parametrize("mode", ["full_access", "ask"])
@pytest.mark.parametrize("end", ["stop", "exit"])
async def test_codex_bot_turn_that_ends_during_a_check_approves_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, end: str
) -> None:
    held = _HeldChecks(tmp_path, monkeypatch, 1)
    report = _start_result(tmp_path, None if mode == "full_access" else WORKSPACE)
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, {**report, "approvalPolicy": "untrusted"}),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": []}),
            _call(6, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(6, {"turn": {"id": TURN}}),
            _command_request(tmp_path, command="git status"),
            _call(7, "turn/interrupt"),
            _reply(7, {}),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "interrupted"}),
            expect({"id": "command"}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    ended = asyncio.Event()

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, TurnDone):
            ended.set()

    driver = _bot(tmp_path, mode=mode, guard=held.guard, emit=emit)
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            await driver.open()
            await driver.send("Review")
            await held.waiting.wait()
            (child,) = spawner.children
            reviews = list(driver._rpc._replies.values())
            if end == "stop":
                await driver.interrupt()
            else:
                child.process.exit(3)
            await ended.wait()
            held.release.set()
            await asyncio.gather(*reviews, return_exceptions=True)
        assert not driver.busy and not driver.pending()
    finally:
        await driver.close()
    answers = [f["result"]["decision"] for f in child.process.replayer.seen if "result" in f]
    assert answers == (["decline"] if end == "stop" else [])
    assert not any(isinstance(e, PermissionRequested) for e in events)
    assert [e.status for e in events if isinstance(e, TurnDone)] == [
        "cancelled" if end == "stop" else "error"
    ]
    assert [e.code for e in events if isinstance(e, Error)] == (
        [] if end == "stop" else ["crashed"]
    )


async def test_codex_bot_auto_review_leaves_decisions_to_codex_and_still_notes_web(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    guard = _fence(tmp_path)
    command, write = AsyncMock(return_value=MSG_PUSH), AsyncMock(return_value=MSG_PUSH)
    monkeypatch.setattr(guard, "check_command", command)
    monkeypatch.setattr(guard, "check_write", write)
    events, answers = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [
            _step(_REVIEW, action={"type": "command", "command": "git push"}),
            _step(_TERMINAL, itemId="c", stdin="git push\n"),
            _step(
                "item/completed",
                item={"id": "c", "type": "commandExecution", "status": "completed"},
            ),
            _step("item/started", item={"id": "web", "type": "webSearch"}),
            _command_request(tmp_path),
            expect({"id": "command"}),
            _edit("edit"),
            _ask_edit("edit"),
            expect({"id": "edit"}),
        ],
        mode="auto_review",
        guard=guard,
        allow=False,
    )
    assert answers == {"command": "decline", "edit": "decline"}
    assert [e.tool for e in events if isinstance(e, PermissionRequested)] == [
        "Codex command",
        "Edit",
    ]
    assert not any(isinstance(e, Error) for e in events)
    assert guard.is_tainted()
    command.assert_not_awaited()
    write.assert_not_awaited()


@pytest.mark.parametrize("command,stopped", [("git push", True), ("git status", False)])
async def test_codex_worker_checks_command_reviews_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, command: str, stopped: bool
) -> None:
    checked: list[tuple[str, int]] = []

    def check(text: str) -> str | None:
        checked.append((text, threading.get_ident()))
        return push_reason(text)

    monkeypatch.setattr(codex_driver, "push_reason", check)
    events, _ = await _guarded_turn(
        tmp_path,
        monkeypatch,
        [
            _step(_REVIEW, action={"type": "networkAccess"}),
            _step(_TERMINAL, itemId="c", stdin="git push\n"),
            _step(
                "item/completed",
                item={"id": "c", "type": "commandExecution", "status": "completed"},
            ),
            _step(_REVIEW, action={"type": "command", "command": _POWERSHELL + f"'{command}'"}),
        ],
        mode="auto_review",
        worker=True,
        stopped=stopped,
    )
    assert len(checked) == 1 and checked[0][0] == command
    assert checked[0][1] != threading.get_ident()
    assert any(isinstance(e, Error) for e in events) == stopped


@pytest.mark.parametrize("role", ["full_access", "ask", "auto_review", "worker"])
@pytest.mark.parametrize(
    "location,name", [("home", "x.rules"), ("system", "X.RULES"), ("home", None)]
)
async def test_codex_checks_rules_before_spawning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, role: str, location: str, name: str | None
) -> None:
    spawner = _spawn(monkeypatch, [], tmp_path)
    home = tmp_path / "data" / "codex"
    protection.create_private_directory(home)
    folder = (home if location == "home" else tmp_path / "system") / "rules"
    if name:
        folder.mkdir(parents=True)
        (folder / name).touch()
    else:
        folder.touch()  # Exists but cannot be read as a directory.
    driver = _worker(tmp_path) if role == "worker" else _bot(tmp_path, mode=role)
    with pytest.raises(StartError) as error:
        await driver.open()
    assert error.value.code == "bad_request" and str(folder) in error.value.message
    assert ("this worker" if role == "worker" else "this Bot") in error.value.message
    assert not spawner.children


@pytest.mark.parametrize("name", [None, "notes.txt"])
async def test_codex_bot_allows_empty_and_unrelated_rules_folders(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str | None
) -> None:
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, {**_start_result(tmp_path), "approvalPolicy": "untrusted"}),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": []}),
        ],
        tmp_path,
    )
    home = tmp_path / "data" / "codex"
    protection.create_private_directory(home)
    folder = home / "rules"
    folder.mkdir()
    if name:
        (folder / name).touch()
    driver = _bot(tmp_path)
    try:
        await driver.open()
        assert driver.alive
    finally:
        await driver.close()


def test_codex_system_rules_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PROGRAMDATA", str(tmp_path))
    if sys.platform == "win32":
        assert transport._system_rules() == tmp_path / "OpenAI" / "Codex" / "rules"
        monkeypatch.delenv("PROGRAMDATA")
        assert transport._system_rules() == Path("C:/ProgramData/OpenAI/Codex/rules")
    else:
        assert transport._system_rules() == Path("/etc/codex/rules")


def _worker(tmp_path: Path, **overrides: object) -> CodexDriver:
    async def check_roots() -> tuple[Path, ...]:
        return ()

    kwargs: Frame = {
        "worker": True,
        "mode": "ask",
        "check_roots": check_roots,
        "model": None,
        "thread_id": None,
        "save_thread": lambda _: None,
        "emit": lambda _: None,
        **overrides,
    }
    return CodexDriver(tmp_path / "codex.exe", tmp_path, home=tmp_path / "data" / "codex", **kwargs)


@pytest.mark.parametrize(
    "override",
    [
        {"mode": "full_access"},
        {"mode": "auto"},
        {"bot_prompt": "Review."},
        {"check_roots": None},
        {"model": "viki-llm/connection"},
        {"app_tools": Mock()},
    ],
)
def test_codex_worker_requires_an_isolated_checked_launch(tmp_path: Path, override: Frame) -> None:
    with pytest.raises(StartError):
        _worker(tmp_path, **override)


@pytest.mark.parametrize("resume", [False, True])
@pytest.mark.parametrize("mode,reviewer", [("ask", "user"), ("auto_review", "auto_review")])
@pytest.mark.parametrize("beside", [(), ("shared",)])
async def test_codex_worker_uses_only_its_folders_on_start_resume_and_turn(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    resume: bool,
    mode: str,
    reviewer: str,
    beside: tuple[str, ...],
) -> None:
    roots = [str(tmp_path / name) for name in beside]
    for root in roots:
        Path(root).mkdir()
    sandbox = {**WORKSPACE, "writableRoots": roots}
    steps = _setup(tmp_path)
    result = {
        **_start_result(tmp_path, sandbox),
        "approvalPolicy": "on-request",
        "approvalsReviewer": reviewer,
    }
    if resume:
        steps.extend([_call(4, "thread/read"), _reply(4, {"thread": result["thread"]})])
    index = 5 if resume else 4
    spawner = _spawn(
        monkeypatch,
        [
            *steps,
            _call(index, "thread/resume" if resume else "thread/start"),
            _reply(index, result),
            _call(index + 1, "mcpServerStatus/list"),
            _reply(index + 1, {"data": [], "nextCursor": None}),
            _call(index + 2, "turn/start"),
            _reply(index + 2, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    saved: list[str] = []
    driver = _worker(
        tmp_path,
        mode=mode,
        thread_id=THREAD if resume else None,
        save_thread=saved.append,
        additional_roots=tuple(roots),
    )
    try:
        assert (await driver.open()).mode == mode
        await driver.send("Check this branch")
        assert saved == ([] if resume else [THREAD])
    finally:
        await driver.close()
    seen = spawner.children[0].process.replayer.seen
    launch, inventory, turn = (frame["params"] for frame in seen[index : index + 3])
    assert inventory["threadId"] == THREAD
    assert launch["sandbox"] == "workspace-write"
    assert turn["sandboxPolicy"] == sandbox
    for request in (launch, turn):
        assert request["cwd"] == str(tmp_path)
        assert request["approvalPolicy"] == "on-request"
        assert request["approvalsReviewer"] == reviewer
    guidance = launch["developerInstructions"]
    assert "AGENTS.md" in guidance and "Work only in the folders you can write" in guidance
    assert QUESTION_GUIDANCE in guidance
    assert launch["config"]["features"]["default_mode_request_user_input"] is True
    assert "push" in guidance and "publish" in guidance
    assert (f"as JSON paths: {json.dumps(roots)}" in guidance) == bool(roots)
    config = launch["config"]
    assert config["notify"] == []
    assert "project_doc_max_bytes" not in config
    assert config["projects"][str(tmp_path)] == {"trust_level": "untrusted"}
    assert config["sandbox_workspace_write"] == {
        "writable_roots": roots,
        "network_access": False,
        "exclude_tmpdir_env_var": True,
        "exclude_slash_tmp": True,
    }
    assert config["mcp_servers"] == {}
    for name in ("multi_agent", "multi_agent_v2", "skill_mcp_dependency_install"):
        assert config["features"][name] is False


READ_ONLY: Frame = {"type": "readOnly", "networkAccess": False}


@pytest.mark.parametrize(
    "override", [{"worker": False}, {"mode": "auto_review"}, {"additional_roots": ("other",)}]
)
def test_a_codex_reader_is_a_worker_in_ask_with_one_folder(tmp_path: Path, override: Frame) -> None:
    with pytest.raises(StartError):
        _worker(tmp_path, reader=True, **override)


@pytest.mark.parametrize("resume", [False, True])
async def test_a_codex_reader_can_only_read_on_start_resume_and_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, resume: bool
) -> None:
    """Under `never` Codex asks for nothing. A request that comes all the same is refused at once,
    with no card."""
    result = _start_result(tmp_path, READ_ONLY)
    read = [_call(4, "thread/read"), _reply(4, {"thread": result["thread"]})] if resume else []
    index = 5 if resume else 4
    ids = {"threadId": THREAD, "turnId": TURN, "itemId": "grant"}
    grant = {**ids, "permissions": {"network": {"enabled": True}}}
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            *read,
            _call(index, "thread/resume" if resume else "thread/start"),
            _reply(index, result),
            _call(index + 1, "mcpServerStatus/list"),
            _reply(index + 1, {"data": [], "nextCursor": None}),
            _call(index + 2, "turn/start"),
            _reply(index + 2, {"turn": {"id": TURN}}),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _command_request(tmp_path),
            expect({"id": "command", "result": {"decision": "decline"}}),
            _edit("edit"),
            _ask_edit("edit"),
            expect({"id": "edit", "result": {"decision": "decline"}}),
            out({"id": "grant", "method": "item/permissions/requestApproval", "params": grant}),
            expect({"id": "grant", "result": {"permissions": {}}}),
            _question(),
            expect(_REFUSED),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    done = asyncio.Event()

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, TurnDone):
            done.set()

    driver = _worker(tmp_path, reader=True, thread_id=THREAD if resume else None, emit=emit)
    try:
        assert (await driver.open()).mode == "ask"
        await driver.send("Check this change")
        await asyncio.wait_for(done.wait(), HANG_GUARD_S)
    finally:
        await driver.close()
    assert not [event for event in events if isinstance(event, PermissionRequested | QuestionAsked)]
    seen = spawner.children[0].process.replayer.seen
    launch, _, turn = (frame["params"] for frame in seen[index : index + 3])
    assert seen[-1] == _REFUSED
    assert launch["sandbox"] == "read-only" and turn["sandboxPolicy"] == READ_ONLY
    for request in (launch, turn):
        assert request["cwd"] == str(tmp_path)
        assert (request["approvalPolicy"], request["approvalsReviewer"]) == ("never", "user")
    assert "dynamicTools" not in launch
    guidance = launch["developerInstructions"]
    assert "frozen copy" in guidance and "CHANGES.diff" in guidance
    assert QUESTION_GUIDANCE not in guidance
    assert launch["config"]["features"]["default_mode_request_user_input"] is False
    config = launch["config"]
    assert config["mcp_servers"] == {} and config["features"]["multi_agent"] is False
    assert config["project_doc_fallback_filenames"] == []  # whatever the user's settings name
    if sys.platform == "win32":
        assert config["windows"] == {"sandbox": "unelevated"}
        assert config["features"]["prefer_mxc"] is True


@pytest.mark.parametrize(
    "answer",
    [
        {"sandbox": WORKSPACE},
        {"sandbox": {"type": "dangerFullAccess"}},
        {"sandbox": {"type": "readOnly"}},
        {"sandbox": {"type": "readOnly", "networkAccess": True}},
        {"sandbox": {}},
        {"approvalPolicy": "on-request"},
        {"approvalsReviewer": "auto_review"},
    ],
    ids=str,
)
async def test_a_codex_reader_starts_under_nothing_but_read_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, answer: Frame
) -> None:
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, {**_start_result(tmp_path, READ_ONLY), **answer}),
        ],
        tmp_path,
    )
    driver = _worker(tmp_path, reader=True, save_thread=lambda _: pytest.fail("saved"))
    with pytest.raises(StartError, match="permissions"):
        await driver.open()
    assert spawner.children[0].released


@pytest.mark.parametrize(
    "override,inventory",
    [
        ({"sandbox": {"type": "dangerFullAccess"}}, None),
        ({"sandbox": {**WORKSPACE, "networkAccess": True}}, None),
        ({"sandbox": {**WORKSPACE, "writableRoots": ["extra"]}}, None),
        ({"thread": {"id": THREAD, "cwd": "other"}}, None),
        ({"approvalPolicy": "never"}, None),
        ({"approvalsReviewer": "auto_review"}, None),
        ({}, {"data": [{"name": "inherited"}]}),
        ({}, {"data": [], "nextCursor": "second"}),
        ({}, {}),
    ],
)
async def test_codex_worker_refuses_unconfirmed_permissions_or_mcp_on_resume(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, override: Frame, inventory: Frame | None
) -> None:
    result = {**_start_result(tmp_path, WORKSPACE), "approvalPolicy": "on-request", **override}
    steps = [
        *_setup(tmp_path),
        _call(4, "thread/read"),
        _reply(4, {"thread": {"id": THREAD, "cwd": str(tmp_path)}}),
        _call(5, "thread/resume"),
        _reply(5, result),
    ]
    if inventory is not None:
        steps.extend([_call(6, "mcpServerStatus/list"), _reply(6, inventory)])
    spawner = _spawn(monkeypatch, steps, tmp_path)
    driver = _worker(tmp_path, thread_id=THREAD)
    with pytest.raises(StartError, match="permissions" if inventory is None else "MCP"):
        await driver.open()
    assert spawner.children[0].released


@pytest.mark.parametrize("command", [False, True])
@pytest.mark.parametrize("invalidated", [False, True])
async def test_codex_worker_stopped_during_folder_check_reports_unsent(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, command: bool, invalidated: bool
) -> None:
    manager, _ = setup(tmp_path, [])
    binding = manager._state.store.create_provider_session(
        "codex", SID, draft_scope(tmp_path), None, "2000-01-01", mode="ask"
    )
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, {**_start_result(tmp_path, WORKSPACE), "approvalPolicy": "on-request"}),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": []}),
            _call(6, "turn/start"),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
            _reply(6, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    checking, release = asyncio.Event(), asyncio.Event()

    async def root(_sid: str) -> Path:
        if actor.busy:
            checking.set()
            await asyncio.wait_for(release.wait(), HANG_GUARD_S)
            if invalidated:
                raise StartError("bad_request", "The worktree changed.")
        return tmp_path

    actor = chats.open_codex(
        manager, binding, root=root, home=tmp_path / "data" / "codex", mode="ask", worker=True
    )
    events = watch(actor)
    try:
        async with asyncio.TaskGroup() as group:
            attempt = group.create_task(
                actor.send_command(
                    expected_generation=actor.generation,
                    accept=AsyncMock(return_value="Stop before dispatch"),
                    dispatch_intent=AsyncMock(),
                )
                if command
                else actor.send("Stop before dispatch")
            )
            await asyncio.wait_for(checking.wait(), HANG_GUARD_S)
            await actor.interrupt()
            release.set()
        assert [e["data"]["status"] for e in events if e["type"] == "turn.done"] == ["cancelled"]
        assert "error" not in events.types
        assert actor.live and not actor.busy and actor.native_id is None
        frames = spawner.children[0].process.replayer.seen
        assert all(frame.get("method") != "turn/start" for frame in frames)
        if command:
            assert attempt.result() == session.CommandDispatchResult("not_dispatched", "cancelled")
        else:
            assert attempt.result() is False
        if invalidated:
            # The next attempt must check the worktree again and surface the refusal.
            assert await actor.send("Second message") is False
            assert [e["data"]["message"] for e in events if e["type"] == "error"] == [
                "The worktree changed."
            ]
            assert all(frame.get("method") != "turn/start" for frame in frames)
            assert actor.native_id is None
        else:
            assert await actor.send("Second message")
            assert actor.native_id == THREAD
    finally:
        release.set()
        await actor.close()


async def test_codex_worker_cannot_send_before_resume_checks_finish(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = {**_start_result(tmp_path, WORKSPACE), "approvalPolicy": "on-request"}
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/read"),
            _reply(4, {"thread": report["thread"]}),
            _call(5, "thread/resume"),
            _reply(5, report),
            _call(6, "mcpServerStatus/list"),
            _reply(6, {"data": [{"name": "inherited"}]}),
        ],
        tmp_path,
    )
    original = CodexRPC.call
    checking, finish = asyncio.Event(), asyncio.Event()

    async def call(rpc: CodexRPC, method: str, params: Frame | None = None) -> Frame:
        if method == "turn/start":
            pytest.fail("Worker turn started before MCP inventory was checked")
        if method == "mcpServerStatus/list":
            checking.set()
            await finish.wait()
        return await original(rpc, method, params)

    monkeypatch.setattr(CodexRPC, "call", call)
    driver = _worker(tmp_path, thread_id=THREAD)
    opening = asyncio.create_task(driver.open())
    try:
        await asyncio.wait_for(checking.wait(), HANG_GUARD_S)
        with pytest.raises(SendError) as error:
            await driver.send("Too soon")
        assert error.value.unsent
    finally:
        finish.set()
        with pytest.raises(StartError, match="MCP"):
            await asyncio.wait_for(opening, HANG_GUARD_S)


@pytest.mark.parametrize(
    "mode,expire,already_ready",
    [
        pytest.param("ask", False, False, id="ask-False"),
        pytest.param("auto_review", False, False, id="auto_review-False"),
        pytest.param("ask", True, False, id="ask-True"),
        pytest.param("ask", True, True, id="ask-True-ready"),
    ],
)
async def test_codex_worker_blocks_push_and_github_writes_before_showing_command_cards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, expire: bool, already_ready: bool
) -> None:
    report = {
        **_start_result(tmp_path, WORKSPACE),
        "approvalPolicy": "on-request",
        "approvalsReviewer": "user" if mode == "ask" else "auto_review",
    }
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, report),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": []}),
            _call(6, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(6, {"turn": {"id": TURN}}),
            _command_request(tmp_path, "push", command="git -C . push origin HEAD"),
            expect({"id": "push", "result": {"decision": "decline"}}),
            _command_request(tmp_path, "publish", command="gh pr create --fill"),
            expect({"id": "publish", "result": {"decision": "decline"}}),
            _command_request(tmp_path, "error", command="git status"),
            expect({"id": "error", "result": {"decision": "decline"}}),
            _command_request(tmp_path, "read", command="gh pr view 1"),
            expect({"id": "read", "result": {"decision": "decline" if expire else "accept"}}),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        ],
        tmp_path,
    )
    original = codex_driver.push_reason
    threads: list[int] = []

    def guard(command: str) -> str | None:
        threads.append(threading.get_ident())
        if command == "git status":
            raise RuntimeError("Synthetic guard failure")
        return original(command)

    monkeypatch.setattr(codex_driver, "push_reason", guard)
    if expire:
        monkeypatch.setattr(codex_driver, "_WORKER_GUARD_DEADLINE_S", 0)
    if already_ready:
        # The executor can finish before the await suspends. Model that order
        # deterministically, so the timeout callback has not run yet.
        to_thread = asyncio.to_thread

        async def completed(fn: Callable[..., object], *args: object, **kwargs: object) -> object:
            if fn is guard:
                return fn(*args, **kwargs)
            return await to_thread(fn, *args, **kwargs)

        monkeypatch.setattr(asyncio, "to_thread", completed)
    cards: list[PermissionRequested] = []
    done = asyncio.Event()

    def emit(event: Event) -> None:
        if isinstance(event, PermissionRequested):
            cards.append(event)
            assert driver.respond(event.tool_use_id, PermissionAnswer(allow=True))
        if isinstance(event, TurnDone):
            done.set()

    driver = _worker(tmp_path, mode=mode, emit=emit)
    try:
        await driver.open()
        await driver.send("Check the PR")
        await asyncio.wait_for(done.wait(), HANG_GUARD_S)
        if expire:
            assert not cards
        else:
            assert [c.host_command for c in cards] == ["gh pr view 1"]
            assert len(threads) == 4 and threading.get_ident() not in threads
        assert not driver.pending()
    finally:
        await driver.close()


def test_reviewed_edits_are_bounded_by_native_roots_on_every_platform(tmp_path: Path) -> None:
    root = tmp_path / "Project with spaces"
    shared = tmp_path / "共有"
    root.mkdir()
    shared.mkdir()
    driver = CodexDriver(
        tmp_path / "codex",
        root,
        home=tmp_path / "profile",
        model=None,
        thread_id=None,
        save_thread=lambda _id: None,
        emit=lambda _event: None,
        mode="ask",
        additional_roots=(str(shared),),
    )
    original = shared / "original.md"
    original.write_text("Only one name", encoding="utf-8")
    (root / "alias.md").hardlink_to(original)
    for name in ("alias.md", str(shared)):
        assert (
            driver._edit_preview([{"kind": {"type": "update"}, "path": name, "diff": "+draft"}])
            is None
        )
    for name in ("work.md", str(shared / "予定.md")):
        assert driver._edit_preview([{"kind": {"type": "add"}, "path": name, "diff": "+draft"}])
    for name in (
        "../outside.md",
        str(tmp_path / "sibling.md"),
        ".git/config",
        ".codex/config.toml",
    ):
        assert (
            driver._edit_preview(
                [
                    {
                        "kind": {"type": "update", "move_path": name},
                        "path": "work.md",
                        "diff": "+draft",
                    }
                ]
            )
            is None
        )
    if sys.platform != "win32":
        link = root / "linked"
        link.symlink_to(tmp_path, target_is_directory=True)
        assert (
            driver._edit_preview(
                [{"kind": {"type": "add"}, "path": "linked/note.md", "diff": "+draft"}]
            )
            is None
        )
    else:
        assert (
            driver._edit_preview(
                [{"kind": {"type": "add"}, "path": "file.txt:stream", "diff": "+draft"}]
            )
            is None
        )


@pytest.mark.parametrize("method", ["turn/started", "turn/completed"])
async def test_codex_ignores_other_turns_and_stops_the_running_turn(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, method: str
) -> None:
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(tmp_path)),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _notify(method, threadId=THREAD, turn={"id": "other", "status": "completed"}),
            _reply(5, {"turn": {"id": TURN}}),
            _call(6, "turn/interrupt"),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "interrupted"}),
            _reply(6, {}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _: None,
        emit=events.append,
    )
    try:
        await driver.open()
        await driver.send("long task")
        assert not any(isinstance(event, TurnDone) for event in events)
        assert driver.busy
        await driver.interrupt()
        assert [event.status for event in events if isinstance(event, TurnDone)] == ["cancelled"]
        assert spawner.children[0].process.replayer.seen[-1]["params"]["turnId"] == TURN
    finally:
        await driver.close()


async def test_codex_streams_before_turn_start_reply_and_scopes_the_next_model(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = [
        *_setup(tmp_path),
        _call(4, "thread/start"),
        _reply(4, _start_result(tmp_path)),
        _call(5, "turn/start"),
        _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
        _notify(
            "item/agentMessage/delta", threadId="elsewhere", turnId=TURN, itemId="a", delta="wrong"
        ),
        _notify("item/agentMessage/delta", threadId=THREAD, turnId=TURN, itemId="a", delta="Hi"),
        _notify(
            "item/completed",
            threadId=THREAD,
            turnId=TURN,
            item={"type": "agentMessage", "id": "a", "text": "Hi there"},
        ),
        _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        _reply(5, {"turn": {"id": TURN}}),
        _call(6, "turn/start"),
        # A delayed final notification for the first reply must not register the next one.
        _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "interrupted"}),
        _notify("turn/completed", threadId=THREAD, turn={"id": "second", "status": "completed"}),
        _reply(6, {"turn": {"id": "second"}}),
    ]
    spawner = _spawn(monkeypatch, script, tmp_path)
    (tmp_path / "AGENTS.md").write_text("Synthetic workspace guidance", encoding="utf-8")
    saved: list[str] = []
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model="gpt-x",
        thread_id=None,
        save_thread=saved.append,
        emit=events.append,
    )
    try:
        started = await driver.open()
        assert started.model == "gpt-x"
        assert saved == []  # The CLI's new thread is not yet materialized.
        await driver.send("hello")
        assert saved == [THREAD]
        assert not driver.busy
        assert events[0] == TextDelta(block_id="a", text="Hi")
        assert events[1] == TextDone(block_id="a", text="Hi there")
        assert isinstance(events[2], TurnDone) and events[2].status == "success"
        with pytest.raises(StartError):
            await driver.set_model("invented-model")
        await driver.set_model("gpt-y")
        await driver.send("continue")
        assert isinstance(events[-1], TurnDone) and events[-1].status == "success"
    finally:
        await driver.close()
    child = spawner.children[0]
    seen = child.process.replayer.seen
    assert seen[4]["params"]["sandbox"] == "danger-full-access"
    guidance = seen[4]["params"]["developerInstructions"]
    assert "VIKI" in guidance and "AGENTS.md" in guidance
    assert "Synthetic workspace guidance" not in guidance
    assert seen[5]["params"]["input"] == [{"type": "text", "text": "hello"}]
    assert seen[4]["params"]["config"]["projects"][str(tmp_path)] == {"trust_level": "untrusted"}
    assert seen[4]["params"]["config"]["features"]["hooks"] is False
    assert seen[5]["params"]["model"] == "gpt-x"
    assert seen[5]["params"]["sandboxPolicy"] == {"type": "dangerFullAccess"}
    assert seen[6]["params"]["model"] == "gpt-y"
    assert child.released and not child.killed


async def test_codex_resume_checks_native_folder_before_it_can_run(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    different = tmp_path / "other"
    different.mkdir()
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/read"),
            _reply(4, {"thread": {"id": THREAD, "cwd": str(different)}}),
        ],
        tmp_path,
    )
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD,
        save_thread=lambda _id: pytest.fail("should not write"),
        emit=lambda _event: None,
    )
    with pytest.raises(StartError, match="different folder"):
        await driver.open()
    child = spawner.children[0]
    assert child.process.replayer.seen[-1]["method"] == "thread/read"
    assert child.released


async def test_codex_context_uses_latest_sample_and_preserves_unknown_on_resume(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def usage(turn_id: str, last: Frame, window: int | None, thread: str = THREAD) -> Entry:
        return _notify(
            "thread/tokenUsage/updated",
            threadId=thread,
            turnId=turn_id,
            tokenUsage={
                "last": last,
                "total": {"totalTokens": 500_000},
                "modelContextWindow": window,
            },
        )

    def start(turn_id: str) -> Entry:
        return _notify("turn/started", threadId=THREAD, turn={"id": turn_id})

    def done(turn_id: str) -> Entry:
        return _notify(
            "turn/completed", threadId=THREAD, turn={"id": turn_id, "status": "completed"}
        )

    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/read"),
            _reply(4, {"thread": {"id": THREAD, "cwd": str(tmp_path)}}),
            _call(5, "thread/resume"),
            usage("earlier", {"totalTokens": 37_000}, 100_000),
            _reply(5, _start_result(tmp_path)),
            _call(6, "turn/start"),
            start(TURN),
            usage(TURN, {"totalTokens": 20_000}, 100_000, thread="other"),
            usage("earlier", {"totalTokens": 20_000}, 100_000),
            usage(TURN, {}, 100_000),
            usage(TURN, {"totalTokens": 12_000}, None),
            done(TURN),
            _reply(6, {"turn": {"id": TURN}}),
            _call(7, "turn/start"),
            start("second"),
            usage("second", {"totalTokens": 0}, 100_000),
            done("second"),
            usage("second", {"totalTokens": 101_000}, 100_000),
            _reply(7, {"turn": {"id": "second"}}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD,
        save_thread=lambda _: pytest.fail("should not rebind"),
        emit=events.append,
    )
    try:
        await driver.open()
        assert events == [ContextUpdated(context_percent=37)]
        await driver.send("Check the file")
        await driver.send("Continue")
    finally:
        await driver.close()
    assert [event.context_percent for event in events if isinstance(event, ContextUpdated)] == [
        37,
        0,
        100,
    ]
    assert [event.context_percent for event in events if isinstance(event, TurnDone)] == [None, 0]


async def test_codex_shows_file_targets_and_native_limit_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    edit = {
        "type": "fileChange",
        "id": "change",
        "status": "declined",
        "changes": [{"path": "note.md", "kind": {"type": "update"}, "diff": "synthetic"}],
    }
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(tmp_path)),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _notify("item/completed", threadId=THREAD, turnId=TURN, item=edit),
            _notify(
                "turn/completed",
                threadId=THREAD,
                turn={
                    "id": TURN,
                    "status": "failed",
                    "error": {
                        "codexErrorInfo": "usageLimitExceeded",
                        "message": "raw provider detail",
                    },
                },
            ),
            _reply(5, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _: None,
        emit=events.append,
    )
    try:
        await driver.open()
        await driver.send("Update the note")
    finally:
        await driver.close()
    start, done, limit, turn, error = events
    assert isinstance(start, ToolStarted) and start.row.rest == "note.md"
    assert (
        isinstance(done, ToolDone) and done.is_error and done.preview == "update note.md\nsynthetic"
    )
    assert limit == _UNKNOWN
    assert isinstance(turn, TurnDone) and turn.status == "error"
    assert (
        isinstance(error, Error)
        and error.message == "This Codex account has reached its usage limit."
    )
    history = history_events([{"id": TURN, "status": "failed", "items": [edit]}])
    assert history[1:3] == [start, done]


async def test_codex_never_resumes_a_missing_saved_thread_as_new(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/read"),
            out({"id": 4, "error": {"code": -32600, "message": "provider detail"}}),
        ],
        tmp_path,
    )
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD,
        save_thread=lambda _id: pytest.fail("should not replace"),
        emit=lambda _event: None,
    )
    with pytest.raises(StartError) as raised:
        await driver.open()
    assert raised.value.code == "transcript_missing"
    assert "provider detail" not in raised.value.message
    assert spawner.children[0].process.replayer.seen[-1]["method"] == "thread/read"


@pytest.mark.parametrize(
    "scenario", ["unrestricted", "wrong_default", "outside_project", "missing_shared_folder"]
)
async def test_codex_refuses_an_unsafe_sandbox(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, scenario: str
) -> None:
    sandbox = (
        {"type": "dangerFullAccess"}
        if scenario == "unrestricted"
        else {
            "type": "workspaceWrite",
            "writableRoots": [str(tmp_path.parent)] if scenario == "outside_project" else [],
            "networkAccess": False,
            "excludeTmpdirEnvVar": True,
            "excludeSlashTmp": True,
        }
    )
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(
                4,
                {
                    **_start_result(tmp_path, sandbox),
                    "approvalPolicy": "never" if scenario == "wrong_default" else "on-request",
                },
            ),
        ],
        tmp_path,
    )
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _id: pytest.fail("should not write"),
        emit=lambda _: None,
        mode="full_access" if scenario == "wrong_default" else "ask",
        additional_roots=(str(tmp_path / "extra"),) if scenario == "missing_shared_folder" else (),
    )
    with pytest.raises(StartError, match="permissions"):
        await driver.open()
    assert spawner.children[0].released


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("writableRoots", None),
        ("networkAccess", True),
        ("excludeTmpdirEnvVar", False),
        ("excludeSlashTmp", False),
    ],
)
async def test_codex_refuses_to_resume_protected_vault_with_wider_permissions(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, field: str, value: object
) -> None:
    policy: Frame = {
        "type": "workspaceWrite",
        "writableRoots": [],
        "networkAccess": False,
        "excludeTmpdirEnvVar": True,
        "excludeSlashTmp": True,
    }
    policy[field] = [str(tmp_path.parent)] if field == "writableRoots" else value
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/read"),
            _reply(4, {"thread": {"id": THREAD, "cwd": str(tmp_path)}}),
            _call(5, "thread/resume"),
            _reply(
                5,
                {
                    **_start_result(tmp_path, policy),
                    "approvalPolicy": "on-request",
                    "approvalsReviewer": "auto_review",
                },
            ),
        ],
        tmp_path,
    )
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD,
        save_thread=lambda _id: pytest.fail("must keep the original binding"),
        emit=lambda _: None,
        mode="auto_review",
    )
    with pytest.raises(StartError, match="permissions"):
        await driver.open()
    assert spawner.children[0].released


def _window(used: object, minutes: object, resets: object) -> Frame:
    return {"usedPercent": used, "windowDurationMins": minutes, "resetsAt": resets}


def _limits(primary: object = None, secondary: object = None) -> Entry:
    limits = {"limitId": "codex", "primary": primary, "secondary": secondary}
    return _notify("account/rateLimits/updated", rateLimits=limits)


_HOUR, _WEEK = 1_900_000_000, 1_900_400_000
_SPENT_HOUR = _window(100, 300, _HOUR)
_SPENT_WEEK = _window(100, 10080, _WEEK)
_BY_HOUR = RateLimit(status="rejected", kind="five_hour", resets_at=_HOUR)
_BY_WEEK = RateLimit(status="rejected", kind="seven_day", resets_at=_WEEK)
_UNKNOWN = RateLimit(status="rejected")
_LIMIT = "usageLimitExceeded"


async def _turns(
    monkeypatch: pytest.MonkeyPatch, root: Path, *turns: tuple[list[Entry], str, object]
) -> list[list[Event]]:
    """Each turn's events. A turn is what Codex says before its end, the status, the reason."""
    script = [*_setup(root), _call(4, "thread/start"), _reply(4, _start_result(root))]
    for number, (before, status, reason) in enumerate(turns):
        native = f"turn-{number}"
        end: Frame = {"id": native, "status": status}
        if reason:
            end["error"] = {"codexErrorInfo": reason, "message": "raw provider detail"}
        script += [
            _call(5 + number, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": native}),
            *before,
            _notify("turn/completed", threadId=THREAD, turn=end),
            _limits(_SPENT_WEEK),  # no turn runs: ignored
            _reply(5 + number, {"turn": {"id": native}}),
        ]
    _spawn(monkeypatch, script, root)
    events: list[Event] = []
    driver = CodexDriver(
        root / "codex.exe",
        root,
        home=root / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _: None,
        emit=events.append,
    )
    told: list[list[Event]] = []
    try:
        await driver.open()
        for _ in turns:
            events.clear()
            await driver.send("Sum it up")
            told.append(list(events))
    finally:
        await driver.close()
    return told


@pytest.mark.parametrize(
    "before,limit",
    [
        pytest.param([_limits(_SPENT_HOUR, _window(40, 10080, _WEEK))], _BY_HOUR, id="5-hour"),
        pytest.param([_limits(_window(40, 300, _HOUR), _SPENT_WEEK)], _BY_WEEK, id="weekly"),
        pytest.param([_limits(_SPENT_HOUR, _SPENT_WEEK)], _BY_WEEK, id="both"),
        pytest.param([_limits(_window(97, 300, _HOUR))], _UNKNOWN, id="neither"),
        pytest.param([_limits()], _UNKNOWN, id="null"),
        pytest.param([_limits(_SPENT_WEEK), _limits(_SPENT_HOUR)], _BY_WEEK, id="two messages"),
        pytest.param(
            [
                _notify("account/rateLimits/updated"),
                _notify("account/rateLimits/updated", rateLimits=[]),
                _limits("full", [100]),
                _limits(_window("100", 300, _HOUR), _window(True, 10080, _WEEK)),
                _limits({"usedPercent": None}),
            ],
            _UNKNOWN,
            id="malformed windows",
        ),
        pytest.param(
            [
                _limits(_window(100, "300", "soon"), _window(100, [300], True)),
                _limits(_window(100, 60, -1), _window(100, {}, 10**18)),
            ],
            _UNKNOWN,
            id="malformed duration and reset",
        ),
        pytest.param(
            [_limits(_window(101, 300, 1.5))],
            RateLimit(status="rejected", kind="five_hour"),
            id="unknown reset",
        ),
    ],
)
async def test_codex_tells_the_spent_window_before_a_usage_limit_ends_the_turn(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, before: list[Entry], limit: RateLimit
) -> None:
    ((told, end, error),) = await _turns(monkeypatch, tmp_path, (before, "failed", _LIMIT))
    assert told == limit
    assert isinstance(end, TurnDone) and end.status == "error"
    assert error == Error(
        code="usage_limit",
        message="This Codex account has reached its usage limit.",
        recoverable=False,
    )


@pytest.mark.parametrize(
    "status,reason",
    [
        ("failed", {"responseTooManyFailedAttempts": {"httpStatusCode": 429}}),
        ("failed", "rateLimitExceeded"),
        ("completed", ""),
        ("interrupted", ""),
    ],
)
async def test_codex_tells_no_limit_unless_the_usage_limit_failed_the_turn(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, status: str, reason: object
) -> None:
    (events,) = await _turns(monkeypatch, tmp_path, ([_limits(_SPENT_HOUR)], status, reason))
    assert not [event for event in events if isinstance(event, RateLimit)]
    assert [event.code for event in events if isinstance(event, Error)] == (
        ["bad_request"] if status == "failed" else []
    )


async def test_codex_forgets_the_spent_window_with_its_turn(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    first, second = await _turns(
        monkeypatch,
        tmp_path,
        ([_limits(_SPENT_HOUR)], "failed", _LIMIT),
        ([], "failed", _LIMIT),
    )
    assert first[0] == _BY_HOUR and second[0] == _UNKNOWN


async def test_codex_steers_the_current_turn_even_when_completion_beats_the_receipt(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = [
        *_setup(tmp_path),
        _call(4, "thread/start"),
        _reply(4, _start_result(tmp_path)),
        _call(5, "turn/start"),
        _reply(5, {"turn": {"id": TURN}}),
        _call(6, "turn/steer"),
        out({"id": 6, "error": {"code": -32602, "message": "refused"}}),
        _call(7, "turn/steer"),
        _limits(_SPENT_HOUR),
        _notify(
            "turn/completed",
            threadId=THREAD,
            turn={"id": TURN, "status": "failed", "error": {"codexErrorInfo": _LIMIT}},
        ),
        _reply(7, {"turnId": TURN}),
    ]
    spawner = _spawn(monkeypatch, script, tmp_path)
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _id: None,
        emit=events.append,
    )
    assert isinstance(driver, SteerDriver)
    try:
        await driver.open()
        await driver.send("Review the plan")
        with pytest.raises(SteerRefused):
            await driver.steer(TurnInput("Rejected"), "first")
        assert driver.busy and driver.alive
        await driver.steer(TurnInput("Check the dates too"), "second")
        steered, limit, end, error = events[-4:]
        assert steered == SteerEnded(steer_id="second", outcome="started") and limit == _BY_HOUR
        assert isinstance(end, TurnDone) and isinstance(error, Error)
        assert not driver.busy
        with pytest.raises(SteerRefused):
            await driver.steer(TurnInput("Too late"), "third")
    finally:
        await driver.close()
    calls = spawner.children[0].process.replayer.seen
    assert calls[7]["params"] == {
        "threadId": THREAD,
        "expectedTurnId": TURN,
        "input": [{"type": "text", "text": "Check the dates too"}],
    }


async def test_codex_stops_by_native_turn_id_and_declines_escalation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    permissions = {"type": "dangerFullAccess"}
    script = [
        *_setup(tmp_path),
        _call(4, "thread/start"),
        _reply(4, _start_result(tmp_path, permissions)),
        _call(5, "turn/start"),
        _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
        _notify(
            "item/reasoning/summaryTextDelta",
            threadId=THREAD,
            turnId=TURN,
            itemId="reason",
            summaryIndex=0,
            delta="Check the folder first.",
        ),
        _notify(
            "item/started",
            threadId=THREAD,
            turnId=TURN,
            item={"id": "cmd", "type": "commandExecution", "command": "ls -a"},
        ),
        _notify(
            "item/commandExecution/outputDelta",
            threadId=THREAD,
            turnId=TURN,
            itemId="cmd",
            delta="partial",
        ),
        _command_request(tmp_path, "req"),
        expect({"id": "req", "result": {"decision": "decline"}}),
        _reply(5, {"turn": {"id": TURN}}),
        _call(6, "turn/interrupt"),
        _reply(6, {}),
        _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "interrupted"}),
    ]
    spawner = _spawn(monkeypatch, script, tmp_path)
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _id: None,
        emit=events.append,
    )
    try:
        await driver.open()
        await driver.send("check the folder")
        await driver.interrupt()
        assert driver.alive
        assert not driver.busy
        assert events[-3] == ThinkingDone(
            block_id="reason", text="Check the folder first.", duration_ms=None
        )
        assert events[-2] == ToolDone(
            block_id="cmd", is_error=True, summary="Tool stopped", preview="partial"
        )
        assert isinstance(events[-1], TurnDone) and events[-1].status == "cancelled"
    finally:
        await driver.close()
    seen = spawner.children[0].process.replayer.seen
    assert seen[5]["params"]["sandboxPolicy"] == permissions
    assert seen[5]["params"]["approvalPolicy"] == "never"
    assert "capabilities" not in seen[0]["params"]
    assert seen[6]["result"] == {"decision": "decline"}
    assert seen[7]["params"] == {"threadId": THREAD, "turnId": TURN}


@pytest.mark.parametrize("allow,scope_kept", [(True, True), (False, True), (True, False)])
async def test_codex_command_decision_checks_scope_and_replies_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, allow: bool, scope_kept: bool
) -> None:
    root = tmp_path / "workspace"
    cwd = root / "nested"
    cwd.mkdir(parents=True)
    accepted = allow and scope_kept
    reported = {
        **_start_result(root, WORKSPACE),
        "approvalPolicy": "on-request",
        "approvalsReviewer": "user",
    }
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, reported),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _command_request(cwd, "wrong-turn", turnId="earlier-turn"),
            expect({"id": "wrong-turn", "result": {"decision": "decline"}}),
            _command_request(tmp_path, "outside-root"),
            expect({"id": "outside-root", "result": {"decision": "decline"}}),
            _command_request(cwd, "stdin", kind="writeStdin"),
            expect({"id": "stdin", "result": {"decision": "decline"}}),
            _command_request(cwd, "network-rule", networkApprovalContext={"host": "example.org"}),
            expect({"id": "network-rule", "result": {"decision": "decline"}}),
            _reply(5, {"turn": {"id": TURN}}),
            _command_request(cwd),
            expect({"id": "command", "result": {"decision": "accept" if accepted else "decline"}}),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        ],
        tmp_path,
    )
    cards: list[PermissionRequested] = []
    events: list[Event] = []
    waiting, finished = asyncio.Event(), asyncio.Event()
    trusted = True

    async def check_scope() -> tuple[Path, ...]:
        if not trusted:
            raise StartError("bad_request", "The folder has changed.")
        return ()

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, PermissionRequested):
            cards.append(event)
            waiting.set()
        if isinstance(event, TurnDone):
            finished.set()

    driver = CodexDriver(
        tmp_path / "codex.exe",
        root,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _id: None,
        emit=emit,
        mode="ask",
        check_roots=check_scope,
    )
    try:
        await driver.open()
        await driver.send("Check the local Docker service")
        await asyncio.wait_for(waiting.wait(), HANG_GUARD_S)
        (card,) = cards
        assert card.host_command == "docker version" and card.summary == str(cwd)
        assert driver.pending() == [card.tool_use_id]
        trusted = scope_kept
        assert driver.respond(card.tool_use_id, PermissionAnswer(allow=allow))
        assert not driver.respond(card.tool_use_id, PermissionAnswer(allow=True))
        await asyncio.wait_for(finished.wait(), HANG_GUARD_S)
        assert not driver.pending()
        expected = RequestAnswered if scope_kept else RequestCancelled
        assert any(isinstance(event, expected) for event in events)
    finally:
        await driver.close()
    seen = spawner.children[0].process.replayer.seen
    assert "capabilities" not in seen[0]["params"]
    assert seen[4]["params"]["approvalPolicy"] == "on-request"
    assert seen[5]["params"]["approvalPolicy"] == "on-request"
    assert seen[5]["params"]["sandboxPolicy"] == WORKSPACE


@pytest.mark.parametrize("change", ["none", "shared", "vault", "folder"])
async def test_protected_vault_reviews_a_command_in_a_shared_checkout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    root, shared = tmp_path / "vault", tmp_path / "project"
    root.mkdir()
    cwd = shared / "checkout"
    cwd.mkdir(parents=True)
    outside = tmp_path / "project-other"
    outside.mkdir()
    kept = shared / "kept"
    (kept / "nested").mkdir(parents=True)
    command = "git push origin HEAD:refs/heads/example"
    sandbox = {**WORKSPACE, "writableRoots": [str(shared)]}
    accepted = change == "none"
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/read"),
            _reply(4, {"thread": {"id": THREAD, "cwd": str(root)}}),
            _call(5, "thread/resume"),
            _reply(
                5,
                {
                    **_start_result(root, sandbox),
                    "approvalPolicy": "on-request",
                    "approvalsReviewer": "user",
                },
            ),
            _call(6, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _reply(6, {"turn": {"id": TURN}}),
            _command_request(outside, "outside"),
            expect({"id": "outside", "result": {"decision": "decline"}}),
            _command_request(kept / "nested", "kept"),
            expect({"id": "kept", "result": {"decision": "decline"}}),
            _command_request(cwd, "broad", additionalPermissions={"network": {"enabled": True}}),
            expect({"id": "broad", "result": {"decision": "decline"}}),
            _command_request(cwd, command=command, availableDecisions=["accept", "decline"]),
            expect({"id": "command", "result": {"decision": "accept" if accepted else "decline"}}),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        ],
        tmp_path,
    )
    changed = ""
    events: list[Event] = []
    waiting, done = asyncio.Event(), asyncio.Event()

    async def check_roots() -> tuple[Path, ...]:
        if changed in {"vault", "shared"}:
            raise StartError("bad_request", "The folder has changed.")
        return (kept,)

    def emit(event: Event) -> None:
        events.append(event)
        if isinstance(event, PermissionRequested):
            waiting.set()
        if isinstance(event, TurnDone):
            done.set()

    driver = CodexDriver(
        tmp_path / "codex.exe",
        root,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD,
        save_thread=lambda _id: None,
        emit=emit,
        mode="ask",
        additional_roots=(str(shared),),
        check_roots=check_roots,
    )
    try:
        started = await driver.open()
        assert started.mode == "ask"
        await driver.send("Publish this branch")
        await asyncio.wait_for(waiting.wait(), HANG_GUARD_S)
        (card,) = [event for event in events if isinstance(event, PermissionRequested)]
        assert card.host_command == command
        assert card.summary == str(cwd)
        changed = change
        if changed == "folder":
            cwd.rename(shared / "previous")
            cwd.mkdir()
        assert driver.respond(card.tool_use_id, PermissionAnswer(allow=True))
        await asyncio.wait_for(done.wait(), HANG_GUARD_S)
        assert not driver.pending()
        replies = [
            frame["result"]
            for frame in spawner.children[0].process.replayer.seen
            if frame.get("id") == "command"
        ]
        assert replies == [{"decision": "accept" if accepted else "decline"}]
        result_type = RequestAnswered if accepted else RequestCancelled
        assert any(isinstance(event, result_type) for event in events)
    finally:
        await driver.close()
    seen = spawner.children[0].process.replayer.seen
    assert seen[5]["params"]["approvalPolicy"] == "on-request"
    assert "mcp_servers" not in seen[5]["params"]["config"]
    assert seen[6]["params"]["approvalPolicy"] == "on-request"
    assert seen[6]["params"]["sandboxPolicy"] == sandbox


@pytest.mark.parametrize("resume", [False, True])
async def test_codex_root_removed_during_lookup_prevents_thread_launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, resume: bool
) -> None:
    steps = [*_setup(tmp_path)]
    if resume:
        steps += [
            _call(4, "thread/read"),
            _reply(4, {"thread": {"id": THREAD, "cwd": str(tmp_path)}}),
        ]
    spawner = _spawn(monkeypatch, steps, tmp_path)

    async def check_scope() -> tuple[Path, ...]:
        if spawner.children and spawner.children[0].process.replayer.seen:
            raise StartError("bad_request", "The folder changed during discovery.")
        return ()

    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=THREAD if resume else None,
        save_thread=lambda _id: pytest.fail("A changed folder cannot bind a thread"),
        emit=lambda _event: None,
        mode="ask",
        check_roots=check_scope,
    )
    with pytest.raises(StartError, match="folder changed"):
        await driver.open()
    seen = spawner.children[0].process.replayer.seen
    assert not any(frame.get("method") in {"thread/start", "thread/resume"} for frame in seen)


@pytest.mark.parametrize(
    "reported",
    [
        {"approvalPolicy": "never"},
        {"approvalsReviewer": "auto_review"},
        {"sandbox": {"type": "dangerFullAccess"}},
    ],
)
async def test_codex_ask_requires_reported_user_review_and_sandbox(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, reported: Frame
) -> None:
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(
                4,
                {
                    **_start_result(tmp_path, WORKSPACE),
                    "approvalPolicy": "on-request",
                    "approvalsReviewer": "user",
                    **reported,
                },
            ),
        ],
        tmp_path,
    )

    async def check_scope() -> tuple[Path, ...]:
        return ()

    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _id: pytest.fail("Codex wrote an unconfirmed binding"),
        emit=lambda _event: None,
        mode="ask",
        check_roots=check_scope,
    )
    with pytest.raises(StartError, match="permissions"):
        await driver.open()
    assert spawner.children[0].released


async def test_codex_rpc_filters_account_and_walks_cli_catalog(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = [
        *_hello(tmp_path),
        _call(2, "account/read"),
        _reply(
            2, {"account": {"type": "chatgpt", "email": "synthetic"}, "requiresOpenaiAuth": True}
        ),
        _call(3, "model/list"),
        _reply(3, {"data": [{"model": "gpt-x", "displayName": "GPT X"}], "nextCursor": "more"}),
        _call(4, "model/list"),
        _reply(4, {"data": [{"model": "custom-model"}, {"model": "hidden", "hidden": True}]}),
    ]
    spawner = _spawn(monkeypatch, script, tmp_path)
    rpc = CodexRPC(tmp_path / "codex.exe", tmp_path / "data", home=tmp_path / "data" / "codex")
    try:
        await rpc.open()
        assert rpc.version == MIN_VERSION and rpc.active
        assert await read_account(rpc) == (True, "chatgpt")
        assert [(m.value, m.label) for m in await list_models(rpc)] == [
            ("gpt-x", "GPT X"),
            ("custom-model", "custom-model"),
        ]
    finally:
        await rpc.close()
    seen = spawner.children[0].process.replayer.seen
    assert seen[0]["params"]["clientInfo"]["version"] == importlib.metadata.version("viki-agent")
    assert seen[2]["params"] == {"refreshToken": False}
    assert seen[-1]["params"]["cursor"] == "more"


@pytest.mark.parametrize("installed", ["1.2.3", None])
async def test_codex_reports_the_package_version_or_a_source_checkout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, installed: str | None
) -> None:
    def version(name: str) -> str:
        assert name == "viki-agent"
        if installed is None:
            raise importlib.metadata.PackageNotFoundError(name)
        return installed

    monkeypatch.setattr(importlib.metadata, "version", version)
    spawner = _spawn(monkeypatch, _hello(tmp_path), tmp_path)
    rpc = CodexRPC(tmp_path / "codex.exe", tmp_path / "data", home=tmp_path / "data" / "codex")
    try:
        await rpc.open()
    finally:
        await rpc.close()
    request = spawner.children[0].process.replayer.seen[0]
    assert request["params"]["clientInfo"]["version"] == (installed or "0.0.0")


async def test_codex_rpc_rejects_older_cli(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    spawner = _spawn(monkeypatch, _hello(tmp_path, "0.90.0")[:-1], tmp_path)
    rpc = CodexRPC(tmp_path / "codex.exe", tmp_path / "data", home=tmp_path / "data" / "codex")
    with pytest.raises(CodexRPCError, match=MIN_VERSION):
        await rpc.open()
    assert not rpc.active and spawner.children[0].released


async def test_codex_rpc_bad_line_retires_process_without_frame_in_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = [
        *_hello(tmp_path),
        _call(2, "account/read"),
        out({"type": "fake.raw", "text": "secret\n" + "remaining output\n" * 5000}),
        out({"type": "fake.stderr", "text": "stderr must drain without being logged"}),
    ]
    spawner = _spawn(monkeypatch, script, tmp_path)
    exited = asyncio.Event()
    rpc = CodexRPC(
        tmp_path / "codex.exe",
        tmp_path / "data",
        home=tmp_path / "data" / "codex",
        on_exit=exited.set,
    )
    await rpc.open()
    try:
        with pytest.raises(CodexRPCError) as raised:
            await read_account(rpc)
        assert raised.value.reason == "protocol" and "secret" not in str(raised.value)
        await asyncio.wait_for(exited.wait(), HANG_GUARD_S)
    finally:
        await rpc.close()
    child = spawner.children[0]
    assert child.released
    assert child.process.stdout.at_eof() and child.process.stderr.at_eof()


# The smaller frame arrives in one chunk with its newline, the larger one over several chunks.
@pytest.mark.parametrize("size", [8 * 1024, 4 * CHUNK])
@pytest.mark.parametrize("larger", [False, True], ids=["default", "larger"])
async def test_codex_rpc_frame_limit_is_per_instance_and_bounds_only_reads(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, size: int, larger: bool
) -> None:
    monkeypatch.setattr("viki_agent.drivers.codex.transport.MAX_FRAME", size // 2)
    script = [*_hello(tmp_path), _call(2, "account/read"), _reply(2, {"text": "x" * size})]
    _spawn(monkeypatch, script, tmp_path)
    rpc = CodexRPC(
        tmp_path / "codex.exe",
        tmp_path / "data",
        home=tmp_path / "data" / "codex",
        frame_limit=2 * size if larger else None,
    )
    await rpc.open()
    try:
        if not larger:
            with pytest.raises(CodexRPCError) as raised:
                await rpc.call("account/read")
            assert raised.value.reason == "protocol"
            return
        assert await rpc.call("account/read") == {"text": "x" * size}
        with pytest.raises(CodexRPCError) as raised:
            await rpc.call("account/read", {"text": "x" * size})
        assert raised.value.reason == "protocol" and rpc.active
    finally:
        await rpc.close()


@pytest.mark.parametrize("value", ['["example", "--done"]', '"example"'])
async def test_codex_refuses_a_notify_program_before_start(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, value: str
) -> None:
    result = {**_start_result(tmp_path, WORKSPACE), "approvalPolicy": "on-request"}
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, result),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": [], "nextCursor": None}),
        ],
        tmp_path,
    )
    home = tmp_path / "data" / "codex"
    protection.create_private_directory(home)
    config = home / "config.toml"
    contents = f"notify = {value}\n"
    config.write_text(contents, encoding="utf-8")
    driver = _worker(tmp_path)
    try:
        with pytest.raises(StartError) as raised:
            await driver.open()
        assert raised.value.code == "bad_request"
        assert raised.value.message == (
            "Codex can't start: its settings file in VIKI Agent's data folder names a program "
            f"to run after each turn. Remove the notify line from {config}, then try again."
        )
        assert spawner.children == []
        assert config.read_text(encoding="utf-8") == contents
    finally:
        await driver.close()


@pytest.mark.parametrize(
    "contents", [b"notify = []", b'notify = ""', b'[other]\nnotify = ["example"]', b"[", b"\xff"]
)
async def test_codex_leaves_other_settings_to_the_cli(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, contents: bytes
) -> None:
    _spawn(monkeypatch, _hello(tmp_path), tmp_path)
    home = tmp_path / "data" / "codex"
    protection.create_private_directory(home)
    (home / "config.toml").write_bytes(contents)
    rpc = CodexRPC(tmp_path / "codex.exe", tmp_path / "data", home=home)
    try:
        await rpc.open()
        assert rpc.active
    finally:
        await rpc.close()


async def test_codex_rpc_refuses_a_profile_that_is_not_a_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    spawner = _spawn(monkeypatch, [], tmp_path)
    home = tmp_path / "data" / "codex"
    home.touch()
    rpc = CodexRPC(tmp_path / "codex.exe", tmp_path / "data", home=home)
    with pytest.raises(CodexRPCError) as raised:
        await rpc.open()
    assert raised.value.reason == "profile" and home.is_file()
    assert spawner.children == []


async def test_codex_rpc_refuses_when_cli_reports_a_different_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = [
        _call(1, "initialize"),
        _reply(1, {"userAgent": f"viki-agent/{MIN_VERSION}", "codexHome": str(tmp_path)}),
    ]
    spawner = _spawn(monkeypatch, script, tmp_path)
    rpc = CodexRPC(tmp_path / "codex.exe", tmp_path / "data", home=tmp_path / "data" / "codex")
    with pytest.raises(CodexRPCError) as raised:
        await rpc.open()
    assert raised.value.reason == "profile" and spawner.children[0].released
    assert len(spawner.children[0].process.replayer.seen) == 1


def test_codex_executable_override_requires_absolute_existing_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("VIKI_CODEX_CLI", "codex.exe")
    assert find_cli() is None
    executable = tmp_path / "codex.exe"
    executable.touch(mode=0o700)
    monkeypatch.setenv("VIKI_CODEX_CLI", str(executable))
    assert find_cli() == executable


async def test_codex_late_command_classification_corrects_one_live_row(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    scope = {"threadId": THREAD, "turnId": TURN}
    initial = {"type": "commandExecution", "id": "r", "command": "rg needle src"}
    final = {
        **initial,
        "commandActions": [{"type": "search", "query": "needle", "path": "src"}],
        "status": "completed",
        "exitCode": 0,
    }
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(tmp_path)),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _notify("item/started", **scope, item=initial),
            _notify("item/completed", **scope, item=final),
            _notify("item/completed", **scope, item=final),
            _reply(5, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _: None,
        emit=events.append,
    )
    try:
        await driver.open()
        await driver.send("Find needle")
        start, finish = events
        assert isinstance(start, ToolStarted) and start.row.head == "rg"
        assert start.command == "rg needle src"
        assert isinstance(finish, ToolDone) and finish.tool == "Search"
        assert finish.command is None
        saved = history_events([{"id": TURN, "items": [final]}])[1]
        assert isinstance(saved, ToolStarted) and finish.row == saved.row
    finally:
        await driver.close()


def test_codex_history_projects_the_same_text_and_tool_events() -> None:
    events = history_events(
        [
            {
                "id": TURN,
                "status": "completed",
                "startedAt": 1700000000,
                "items": [
                    {
                        "type": "userMessage",
                        "id": "u",
                        "content": [{"type": "text", "text": "check"}],
                    },
                    {
                        "type": "commandExecution",
                        "id": "c",
                        "command": "ls",
                        "status": "completed",
                        "aggregatedOutput": "test.txt",
                        "exitCode": 0,
                    },
                    {"type": "agentMessage", "id": "a", "text": "Done"},
                ],
            }
        ]
    )
    assert [event.TYPE for event in events] == [
        "user.message",
        "turn.started",
        "tool.started",
        "tool.done",
        "text.done",
        "turn.done",
    ]
    assert isinstance(events[2], ToolStarted) and events[2].command == "ls"
    assert isinstance(events[3], ToolDone) and events[3].preview == "test.txt"
    assert events[4] == TextDone(block_id="a", text="Done")


async def test_codex_replays_a_readable_turn_with_the_same_completed_history(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    scope = {"threadId": THREAD, "turnId": TURN}
    empty = {"type": "reasoning", "id": "no-summary", "summary": [], "content": []}
    thought = {
        "type": "reasoning",
        "id": "thought",
        "summary": ["Read the sample.", "Check the change."],
        "content": [],
    }
    read = {
        "type": "commandExecution",
        "id": "read",
        "command": "Get-Content sample.txt",
        "commandActions": [
            {
                "type": "read",
                "command": "Get-Content sample.txt",
                "path": "sample.txt",
                "name": "sample.txt",
            }
        ],
        "status": "completed",
        "exitCode": 0,
        "aggregatedOutput": "sample output",
    }
    edit = {
        "type": "fileChange",
        "id": "edit",
        "changes": [{"path": "sample.txt", "kind": {"type": "update"}, "diff": "-before\n+after"}],
        "status": "completed",
    }
    failed = {
        "type": "commandExecution",
        "id": "check",
        "command": "check sample.txt",
        "status": "failed",
        "exitCode": 1,
        "aggregatedOutput": None,
    }
    answer = {"type": "agentMessage", "id": "answer", "text": "I updated the sample."}
    turn = {
        "id": TURN,
        "status": "completed",
        "durationMs": 40_000,
        "items": [empty, thought, read, edit, failed, answer],
    }
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(tmp_path)),
            _call(5, "turn/start"),
            _notify("turn/started", threadId=THREAD, turn={"id": TURN}),
            _notify("item/started", **scope, item=empty),
            _notify("item/completed", **scope, item=empty),
            _notify(
                "item/reasoning/summaryTextDelta",
                **scope,
                itemId="thought",
                summaryIndex=0,
                delta="Read the sample.",
            ),
            _notify(
                "item/reasoning/summaryTextDelta",
                **scope,
                itemId="thought",
                summaryIndex=1,
                delta="Check the change.",
            ),
            _notify("item/completed", **scope, item=thought),
            _notify("item/started", **scope, item={**read, "status": "inProgress"}),
            _notify("item/commandExecution/outputDelta", **scope, itemId="read", delta="partial"),
            _notify("item/completed", **scope, item=read),
            _notify("item/completed", **scope, item=edit),
            _notify("item/started", **scope, item={**failed, "status": "inProgress"}),
            _notify("item/commandExecution/outputDelta", **scope, itemId="check", delta="check "),
            _notify("item/commandExecution/outputDelta", **scope, itemId="check", delta="failed"),
            _notify("item/completed", **scope, item=failed),
            _notify("item/agentMessage/delta", **scope, itemId="answer", delta="I updated"),
            _notify("item/completed", **scope, item=answer),
            _notify("turn/completed", threadId=THREAD, turn=turn),
            _reply(5, {"turn": {"id": TURN}}),
        ],
        tmp_path,
    )
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=lambda _: None,
        emit=events.append,
    )
    try:
        await driver.open()
        await driver.send("Update the sample")
    finally:
        await driver.close()

    assert events[:2] == [
        ThinkingDelta(block_id="no-summary", text=""),
        ThinkingDone(block_id="no-summary", text="", duration_ms=None),
    ]
    assert events[2:5] == [
        ThinkingDelta(block_id="thought", text="Read the sample."),
        ThinkingDelta(block_id="thought", text="\n\nCheck the change."),
        ThinkingDone(
            block_id="thought", text="Read the sample.\n\nCheck the change.", duration_ms=None
        ),
    ]
    tools = [event for event in events if isinstance(event, ToolStarted)]
    assert [(event.row.head, event.row.rest) for event in tools] == [
        ("Read", "sample.txt"),
        ("Edit", "sample.txt"),
        ("check", "sample.txt"),
    ]
    assert [e.command for e in tools] == ["Get-Content sample.txt", None, "check sample.txt"]
    results = [event for event in events if isinstance(event, ToolDone)]
    assert [event.preview for event in results] == [
        "sample output",
        "update sample.txt\n-before\n+after",
        "check failed",
    ]
    assert results[2].is_error and results[2].tail == "→ exit 1"
    assert events[-3:-1] == [
        TextDelta(block_id="answer", text="I updated"),
        TextDone(block_id="answer", text="I updated the sample."),
    ]
    assert isinstance(events[-1], TurnDone) and events[-1].duration_ms == 40_000
    # Native history can only supply the output Codex saved for each command.
    archived = {
        **turn,
        "items": [
            empty,
            thought,
            read,
            edit,
            {**failed, "aggregatedOutput": "check failed"},
            answer,
        ],
    }
    assert history_events([archived])[1:] == [
        event for event in events[2:] if not isinstance(event, ThinkingDelta | TextDelta)
    ]


@pytest.mark.parametrize(
    ("command", "actions", "head", "target"),
    [
        ("ls", [{"type": "listFiles", "command": "ls", "path": None}], "List", "/sample"),
        (
            "rg needle src",
            [{"type": "search", "command": "rg needle src", "query": "needle", "path": "src"}],
            "Search",
            "needle in src",
        ),
        (
            "ls | count",
            [
                {"type": "listFiles", "command": "ls", "path": None},
                {"type": "unknown", "command": "count"},
            ],
            "ls",
            "| count",
        ),
    ],
)
def test_codex_labels_only_single_recognized_actions(
    command: str, actions: list[Frame], head: str, target: str
) -> None:
    item = {
        "type": "commandExecution",
        "id": "command",
        "command": command,
        "cwd": "/sample",
        "commandActions": actions,
        "status": "completed",
    }
    _, started, done, _ = history_events([{"id": TURN, "status": "completed", "items": [item]}])
    assert isinstance(started, ToolStarted)
    assert (started.row.head, started.row.rest) == (head, target)
    assert started.command == command
    assert isinstance(done, ToolDone) and done.preview == ""


@pytest.mark.parametrize(
    ("result", "error", "expected"),
    [
        ({"content": [{"type": "text", "text": "A result"}]}, None, "A result"),
        ({"content": [], "structuredContent": {"count": 3}}, None, '{"count": 3}'),
        (None, {"message": "Search was unavailable"}, "Search was unavailable"),
    ],
)
def test_codex_mcp_rows_show_the_server_and_the_reported_result_or_error(
    result: Frame | None, error: Frame | None, expected: str
) -> None:
    item = {
        "type": "mcpToolCall",
        "id": "lookup",
        "server": "example",
        "tool": "search",
        "status": "failed" if error is not None else "completed",
        "result": result,
        "error": error,
    }
    _, started, done, _ = history_events([{"id": TURN, "status": "completed", "items": [item]}])
    assert isinstance(started, ToolStarted) and started.row.rest == "example/search"
    assert isinstance(done, ToolDone) and done.preview == expected
    assert done.is_error == (error is not None)


def test_codex_caps_diff_previews_by_utf8_bytes_and_lines() -> None:
    items = [
        {
            "type": "fileChange",
            "id": item_id,
            "changes": [{"path": "sample.txt", "kind": {"type": "update"}, "diff": diff}],
            "status": "completed",
        }
        for item_id, diff in (("wide", "+" + "\U0001f642" * 2_048), ("long", "+sample\n" * 100))
    ]
    events = history_events([{"id": TURN, "status": "completed", "items": items}])
    previews = [event.preview for event in events if isinstance(event, ToolDone)]
    assert len(previews) == 2
    for preview in previews:
        assert preview.startswith("update sample.txt\n+")
        assert preview.endswith("…")
        assert len(preview.encode("utf-8")) <= 2_048
        assert len(preview.splitlines()) <= 40


@pytest.mark.parametrize("mode", ["default", "acceptEdits", "auto", "plan", "unknown", "read_only"])
def test_driver_refuses_non_codex_permissions(tmp_path: Path, mode: str) -> None:
    with pytest.raises(StartError, match="permissions"):
        CodexDriver(
            tmp_path / "codex",
            tmp_path,
            home=tmp_path / "profile",
            model=None,
            thread_id=None,
            save_thread=lambda _: None,
            emit=lambda _: None,
            mode=mode,
        )


async def test_stop_during_folder_validation_prevents_turn_start_and_allows_next_send(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = [
        *_setup(tmp_path),
        _call(4, "thread/start"),
        _reply(4, _start_result(tmp_path)),
        _call(5, "turn/start"),
        _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
        _reply(5, {"turn": {"id": TURN}}),
    ]
    _spawn(monkeypatch, script, tmp_path)
    checking, release = asyncio.Event(), asyncio.Event()
    release.set()

    async def check() -> tuple[Path, ...]:
        if not release.is_set():
            checking.set()
            await asyncio.wait_for(release.wait(), HANG_GUARD_S)
        return ()

    saved: list[str] = []
    events: list[Event] = []
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model=None,
        thread_id=None,
        save_thread=saved.append,
        emit=events.append,
        check_roots=check,
    )
    try:
        await driver.open()
        release.clear()
        async with asyncio.TaskGroup() as group:
            group.create_task(driver.send("Stop before this can leave the app"))
            await asyncio.wait_for(checking.wait(), HANG_GUARD_S)
            assert driver.busy
            await driver.interrupt()
            await driver.interrupt()
            release.set()
        assert not driver.busy and not saved
        assert [e.status for e in events if isinstance(e, TurnDone)] == ["cancelled"]
        await driver.send("Second message")
        assert saved == [THREAD]
        assert [e.status for e in events if isinstance(e, TurnDone)] == ["cancelled", "success"]
    finally:
        release.set()
        await driver.close()


@pytest.mark.parametrize("end", ["saved", "stopped", "stopped as it saves", "busy", "moved"])
async def test_a_first_message_waits_for_a_busy_store_and_binds_nothing_without_a_turn(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, end: str
) -> None:
    """The thread's id is saved only right before its first turn: Codex can't resume a thread
    that never had one."""
    turn = {
        "saved": [
            _call(5, "turn/start"),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
            _reply(5, {"turn": {"id": TURN}}),
        ],
        "stopped as it saves": [
            _call(5, "turn/start"),
            _reply(5, {"turn": {"id": TURN}}),
            _call(6, "turn/interrupt"),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "interrupted"}),
            _reply(6, {}),
        ],
    }.get(end, [])
    script = [*_setup(tmp_path), _call(4, "thread/start"), _reply(4, _start_result(tmp_path))]
    spawner = _spawn(monkeypatch, [*script, *turn], tmp_path)
    monkeypatch.setattr(codex_driver, "BIND_RETRY_S", 0)
    monkeypatch.setattr(codex_driver, "BIND_WAIT_S", 0 if end == "busy" else HANG_GUARD_S)
    asked = asyncio.Event()
    tries: list[str] = []
    stops: list[asyncio.Task[None]] = []
    events: list[Event] = []

    def save(thread_id: str) -> bool:
        tries.append(thread_id)
        asked.set()
        if end == "stopped as it saves":
            stops.append(asyncio.create_task(driver.interrupt()))
            return True
        return end == "saved" and len(tries) == 3

    async def check_scope() -> tuple[Path, ...]:
        if end == "moved" and tries:
            raise StartError("bad_request", "The folder changed during the wait.")
        return ()

    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "data" / "codex",
        model="gpt-x",
        thread_id=None,
        save_thread=save,
        emit=events.append,
        check_roots=check_scope,
    )
    refused = {
        "busy": codex_driver.MSG_NOT_SAVED,
        "moved": "The folder changed during the wait.",
    }.get(end)
    try:
        await driver.open()
        sending = asyncio.create_task(driver.send("hello"))
        await asyncio.wait_for(asked.wait(), HANG_GUARD_S)
        if end == "stopped":
            assert driver.busy
            before = len(tries)
            await driver.interrupt()
            await asyncio.wait_for(sending, HANG_GUARD_S)
            assert len(tries) == before  # not one more try after Stop
        if refused:
            with pytest.raises(SendError) as failure:
                await asyncio.wait_for(sending, HANG_GUARD_S)
            assert failure.value.unsent and failure.value.message == refused
            assert events == [] and not driver.busy and tries == [THREAD]
        else:
            await asyncio.wait_for(asyncio.gather(sending, *stops), HANG_GUARD_S)
            [done] = [event for event in events if isinstance(event, TurnDone)]
            assert done.status == ("success" if end == "saved" else "cancelled")
        methods = [frame["method"] for frame in spawner.children[0].process.replayer.seen]
        assert methods.count("turn/start") == bool(turn)
    finally:
        await driver.close()
