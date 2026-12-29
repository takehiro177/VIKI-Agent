"""Slash skills stay in the chat while Codex receives its native mention syntax."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock, Mock, call

import pytest

from tests.conversations.test_session import watch
from tests.profiles.test_profile_launch_api import Rig, ident
from tests.test_codex_driver import (
    THREAD,
    TURN,
    WORKSPACE,
    _call,
    _notify,
    _reply,
    _setup,
    _spawn,
    _start_result,
    _worker,
)
from viki_agent.conversations.drafts import draft_scope
from viki_agent.drivers.base import SendError, StartError, SteerRefused, WorktreesMoved
from viki_agent.drivers.codex import chats
from viki_agent.drivers.codex.driver import CodexDriver, WorkerSendStopped, history_events
from viki_agent.drivers.codex.transport import CodexRPC, CodexRPCError
from viki_agent.events import Event, TurnDone, UserMessage
from viki_agent.turn_input import TurnInput

from replay import out


def _skills(cwd: Path, *names: str) -> dict:
    rows = [{"name": name, "enabled": True, "path": "private"} for name in names]
    rows.append({"name": "disabled", "enabled": False})
    return {"data": [{"cwd": str(cwd), "skills": rows}]}


async def test_only_codex_receives_mentions_on_send_and_steer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    extra = tmp_path / "extra"
    extra.mkdir()
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(rig.vault)),
            _call(5, "skills/list"),
            _reply(5, _skills(rig.vault, "plan-review", "Fix_2")),
            _call(6, "turn/start"),
            _reply(6, {"turn": {"id": TURN}}),
            _call(7, "skills/list"),
            _reply(7, _skills(rig.vault, "Fix_2")),
            _call(8, "turn/steer"),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
            _reply(8, {"turnId": TURN}),
        ],
        tmp_path,
    )
    binding = rig.state.store.create_provider_session(
        "codex", ident(), draft_scope(rig.vault), None, "2000", mode="full_access"
    )
    actor = chats.open_codex(
        rig.manager(),
        binding,
        root=AsyncMock(return_value=rig.vault),
        folders=AsyncMock(return_value=(extra,)),
        home=rig.data / "codex",
    )
    events = watch(actor)
    prompt = "/plan-review  \t/Fix_2\t/PLAN-review arg /Fix_2 $HOME  "
    follow_up = "/Fix_2 /plan-review\n[vault excerpt] note.md\n/Fix_2"
    try:
        for text in (prompt, follow_up):
            result = await actor.send_command(
                expected_generation=actor.generation,
                accept=AsyncMock(return_value=TurnInput(text)),
                dispatch_intent=AsyncMock(),
            )
            assert result.reason == "native_unconfirmed"
        assert [e["data"]["text"] for e in events if e["type"] == "user.message"] == [
            prompt,
            follow_up,
        ]
        assert [e["data"]["text"] for e in events if e["type"] == "steer.pending"] == [follow_up]
    finally:
        await actor.close()
    calls = spawner.children[0].process.replayer.seen
    assert json.dumps([str(extra)]) in calls[4]["params"]["developerInstructions"]
    assert (
        calls[5]["params"] == calls[7]["params"] == {"cwds": [str(rig.vault)], "forceReload": True}
    )
    assert calls[6]["params"]["input"] == [
        {
            "type": "text",
            "text": "$plan-review  \t$Fix_2\t/PLAN-review arg /Fix_2 $HOME  ",
        }
    ]
    assert calls[8]["params"]["input"] == [
        {"type": "text", "text": "$Fix_2 /plan-review\n[vault excerpt] note.md\n/Fix_2"}
    ]


@pytest.mark.parametrize("websocket", [False, True])
async def test_worker_resolves_window_skills_but_keeps_parent_follow_ups_literal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, websocket: bool
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, {**_start_result(rig.vault, WORKSPACE), "approvalPolicy": "on-request"}),
            _call(5, "mcpServerStatus/list"),
            _reply(5, {"data": []}),
            _call(6, "turn/start"),
            _notify("turn/completed", threadId=THREAD, turn={"id": TURN, "status": "completed"}),
            _reply(6, {"turn": {"id": TURN}}),
            _call(7, "skills/list"),
            _reply(7, _skills(rig.vault, "review")),
            _call(8, "turn/start"),
            _reply(8, {"turn": {"id": "second"}}),
            _call(9, "skills/list"),
            _reply(9, _skills(rig.vault, "review")),
            _call(10, "turn/steer"),
            _reply(10, {"turnId": "second"}),
        ],
        tmp_path,
    )
    binding = rig.state.store.create_provider_session(
        "codex", ident(), draft_scope(rig.vault), None, "2000", mode="ask"
    )
    actor = chats.open_codex(
        rig.manager(),
        binding,
        root=AsyncMock(return_value=rig.vault),
        home=rig.data / "codex",
        mode="ask",
        worker=True,
    )
    try:
        # WorkerChats.send forwards follow-ups without the first turn's preface.
        assert await actor.send("/review")
        for text in ("/review", "/review again"):
            if websocket and text == "/review":
                assert await actor.send(text, expected_generation=actor.generation)
                continue
            result = await actor.send_command(
                expected_generation=actor.generation,
                accept=AsyncMock(return_value=TurnInput(text)),
                dispatch_intent=AsyncMock(),
            )
            assert result.reason == "native_unconfirmed"
    finally:
        await actor.close()
    calls = spawner.children[0].process.replayer.seen
    assert calls[6]["params"]["input"] == [{"type": "text", "text": "/review"}]
    assert calls[8]["params"]["input"] == [{"type": "text", "text": "$review"}]
    assert calls[10]["params"]["input"] == [{"type": "text", "text": "$review again"}]


async def test_worker_stop_during_skill_lookup_wins_over_revoked_access(tmp_path: Path) -> None:
    events: list[Event] = []
    driver = _worker(
        tmp_path,
        thread_id=THREAD,
        emit=events.append,
        check_roots=AsyncMock(side_effect=[(), StartError("bad_request", "Revoked")]),
    )
    driver._started = True
    driver._rpc = rpc = Mock(spec=CodexRPC, active=True)

    async def stop(method: str, params: dict) -> dict:
        assert method == "skills/list"
        await driver.interrupt()
        return _skills(tmp_path, "review")

    rpc.call.side_effect = stop
    with pytest.raises(WorkerSendStopped):
        await driver.send("/review")
    assert [e.TYPE for e in events] == ["turn.done"]
    assert isinstance(events[0], TurnDone) and events[0].status == "cancelled"
    assert not driver.busy


async def test_disconnect_during_discovery_closes_the_visible_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(rig.vault)),
            _call(5, "skills/list"),
            out({"type": "fake.exit", "code": 1}),
        ],
        tmp_path,
    )
    binding = rig.state.store.create_provider_session(
        "codex", ident(), draft_scope(rig.vault), None, "2000", mode="full_access"
    )
    actor = chats.open_codex(
        rig.manager(), binding, root=AsyncMock(return_value=rig.vault), home=rig.data / "codex"
    )
    events = watch(actor)
    try:
        await actor.send_command(
            expected_generation=actor.generation,
            accept=AsyncMock(return_value=TurnInput("/review")),
            dispatch_intent=AsyncMock(),
        )
        assert not actor.busy and not actor.live
        assert spawner.children[0].process.replayer.seen[-1]["method"] == "skills/list"
        assert events.types[-3:] == ["turn.started", "turn.done", "error"]
        assert events[-2]["data"]["status"] == "error"
    finally:
        await actor.close()


@pytest.fixture
def opened(tmp_path: Path) -> tuple[CodexDriver, Mock]:
    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "profile",
        model=None,
        thread_id=THREAD,
        save_thread=lambda _: pytest.fail("already bound"),
        emit=lambda _: None,
    )
    driver._rpc = rpc = Mock(spec=CodexRPC, active=True)
    driver._started = True
    return driver, rpc


@pytest.mark.parametrize(
    "text",
    [
        "Use /review",
        " /review\n\n[VIKI conversation context v1]\n/review",
        "\t/review",
        "\n/review",
        "$review /review",
        "/review/subfolder /review",
        "/review.md",
        "/review,",
        "//review",
        "/",
        "/" + "a" * 65,
        "[VIKI conversation context v1]\n/review",
    ],
)
async def test_non_candidates_skip_discovery(opened, text: str) -> None:
    driver, rpc = opened
    rpc.call.return_value = {"turn": {"id": TURN}}
    await driver.send(text)
    rpc.call.assert_awaited_once()
    method, params = rpc.call.await_args.args
    assert method == "turn/start" and params["input"] == [{"type": "text", "text": text}]


@pytest.mark.parametrize(
    "tail",
    [
        " /unknown /review",
        " /disabled /review",
        " /Review /review",
        " /review/file /review",
        "\n/review",
        " \t\r\n/review",
        " $review /review",
    ],
)
async def test_only_contiguous_enabled_skills_on_the_first_line_change(
    opened, tmp_path: Path, tail: str
) -> None:
    driver, rpc = opened
    rpc.call.side_effect = [_skills(tmp_path, "review"), {"turn": {"id": TURN}}]
    await driver.send("/review" + tail)
    assert rpc.call.await_args.args[1]["input"] == [{"type": "text", "text": "$review" + tail}]


@pytest.mark.parametrize("failure", ["timeout", "refused", "other_folder", "malformed"])
async def test_unverified_slash_stays_literal(opened, tmp_path: Path, failure: str) -> None:
    driver, rpc = opened
    problem = {
        "timeout": CodexRPCError("timeout"),
        "refused": CodexRPCError("refused"),
        "other_folder": _skills(tmp_path.parent, "review"),
        "malformed": {"data": [{"cwd": str(tmp_path), "skills": "review"}]},
    }[failure]
    rpc.call.side_effect = [problem, {"turn": {"id": TURN}}]
    await driver.send("/review")
    scan, sent = rpc.call.await_args_list
    assert scan == call("skills/list", {"cwds": [str(tmp_path)], "forceReload": True})
    assert sent.args[1]["input"] == [{"type": "text", "text": "/review"}]


@pytest.mark.parametrize("steer", [False, True])
async def test_revoked_access_during_discovery_blocks_dispatch(
    opened, tmp_path: Path, steer: bool
) -> None:
    driver, rpc = opened
    if steer:
        rpc.call.return_value = {"turn": {"id": TURN}}
        await driver.send("First")
        rpc.call.reset_mock()
    driver._check_roots = AsyncMock(side_effect=[(), StartError("bad_request", "Revoked")])
    rpc.call.return_value = _skills(tmp_path, "review")
    with pytest.raises(SendError, match="Revoked") as refusal:
        if steer:
            await driver.steer(TurnInput("/review"), "follow-up")
        else:
            await driver.send("/review")
    assert refusal.value.unsent
    rpc.call.assert_awaited_once_with("skills/list", {"cwds": [str(tmp_path)], "forceReload": True})


async def test_a_steer_after_a_worktree_moved_leaves_the_reply_running(opened) -> None:
    driver, rpc = opened
    rpc.call.return_value = {"turn": {"id": TURN}}
    await driver.send("First")
    rpc.call.reset_mock()
    driver._check_roots = AsyncMock(side_effect=WorktreesMoved("bad_request", "Changed"))
    with pytest.raises(SteerRefused):
        await driver.steer(TurnInput("Check the dates too"), "follow-up")
    rpc.call.assert_not_awaited()
    assert driver.busy and driver.alive


async def test_stop_while_listing_skills_prevents_the_first_send(opened, tmp_path: Path) -> None:
    driver, rpc = opened
    events: list[Event] = []
    driver._emit = events.append
    driver._saved = False

    async def stop(method: str, params: dict) -> dict:
        assert method == "skills/list" and driver.busy
        await driver.interrupt()
        return _skills(tmp_path, "review")

    rpc.call.side_effect = stop
    await driver.send("/review")
    assert not driver.busy and not driver._saved
    assert [e.status for e in events if isinstance(e, TurnDone)] == ["cancelled"]


async def test_stop_and_disconnect_during_discovery_end_the_turn_once(opened) -> None:
    driver, rpc = opened
    events: list[Event] = []
    driver._emit = events.append

    async def disconnect(method: str, params: dict) -> dict:
        assert method == "skills/list"
        await driver.interrupt()
        rpc.active = False
        driver._exit()
        raise CodexRPCError("closed")

    rpc.call.side_effect = disconnect
    await driver.send("/review")
    assert [e.TYPE for e in events] == ["turn.done", "error"]
    assert isinstance(events[0], TurnDone) and events[0].status == "cancelled"


async def test_completion_during_discovery_drops_the_steer(opened, tmp_path: Path) -> None:
    driver, rpc = opened
    rpc.call.return_value = {"turn": {"id": TURN}}
    await driver.send("First")

    async def complete(method: str, params: dict) -> dict:
        assert method == "skills/list"
        driver._notification(
            "turn/completed", {"threadId": THREAD, "turn": {"id": TURN, "status": "completed"}}
        )
        return _skills(tmp_path, "review")

    rpc.call.side_effect = complete
    with pytest.raises(SteerRefused):
        await driver.steer(TurnInput("/review"), "follow-up")
    assert not driver.busy


def test_native_history_does_not_guess_which_dollar_mentions_were_slashes() -> None:
    text = "$review $HOME /review"
    item = {"type": "userMessage", "content": [{"type": "text", "text": text}]}
    events = history_events([{"id": TURN, "status": "completed", "items": [item]}])
    assert [e.text for e in events if isinstance(e, UserMessage)] == [text]
