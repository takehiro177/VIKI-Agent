"""A Codex chat hands work to Claude Code through the whole server, as the Claude Code chat of
`test_handovers_server.py` does to Codex: the window opens the chat, the scripted app-server process
(`fake_codex.py`) calls the app's tools for each `CALL` line of a message, and the reply's text is
what the last call answered. That Codex has one thread, so it hands no work to another Codex here;
`workspace_code/test_handovers.py` does that."""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_codex_sessions import _mutate, _open
from tests.conversations.test_session import watch
from tests.drivers.test_claude_app_tools import BEGIN, END
from tests.test_driver_background import agent
from tests.test_handovers_server import (
    ASKING,
    READING,
    TASK,
    TITLE,
    WORK,
    App,
    Stage,
    give,
    hand_over,
    read_result,
    says,
    stop_all,
    until_held,
)
from tests.test_server import authed
from viki_agent import server
from viki_agent.app.agent_grants import ENV_KEY
from viki_agent.code import handover_returns
from viki_agent.conversations.handovers import split
from viki_agent.drivers.claude.driver import MSG_CRASHED
from viki_agent.drivers.codex.driver import CodexDriver
from viki_agent.turn_input import TurnInput

from replay import (
    init_frame,
    out,
    permission_request,
    permission_response_in,
    result_frame,
    user_in,
)

DONE = "Claude Code ran the tests."
WAITS = [  # Claude Code asks the owner for a permission, then finishes
    user_in(),
    out(init_frame()),
    out(permission_request("req-1")),
    permission_response_in("req-1"),
    says(DONE),
    out(result_frame()),
]


def call(name: str, **arguments: Any) -> str:
    return f"CALL {name} {json.dumps(arguments)}"


HAND_OVER = {"agent": "claude", "task": TASK, "title": TITLE}
START, READ = call("hand_over", **HAND_OVER), call("handover_result")


class Chat:
    """The asking chat in the owner's window."""

    def __init__(self, app: App, write: Callable[[str], None]) -> None:
        self.app = app
        self._write = write

    def write(self, *lines: str) -> None:
        self._write("\n".join(lines))

    def reply(self, count: int = 1) -> str:
        """The `count`th reply, which ends its turn well."""
        assert self.app.event("turn.done", count)["status"] == "success"
        return self.app.event("text.done", count)["text"]

    def started(self) -> str:
        """The reply that asked has ended, and Claude Code waits for the owner; its chat."""
        self.write(START)
        self.app.allow_start()
        assert json.loads(self.reply())["handover"] == "h1"
        return self.app.until("needs_user")["session_id"]


@contextmanager
def codex_chat(app: App, mode: str = "ask", *, again: bool = False) -> Iterator[Chat]:
    """A new chat, or with `again` the one an earlier launch began."""
    revision = app.settings.read().document.revision
    app.settings.patch(str(uuid.uuid4()), revision, {"chat.codex_mode": mode})
    with authed(app.client) as ws:
        opened = _open(ws, ASKING, **{"existing_only": True} if again else {"provider": "codex"})
        assert opened["data"]["mode"] == mode
        app.seen[ASKING] = app.on_loop(watch, app.actor(ASKING))

        def write(text: str) -> None:
            sent = _mutate(ws, opened, "turn.send", text=text)
            assert sent[-1]["data"]["status"] == "applied", sent[-1]

        yield Chat(app, write)


@pytest.fixture
def stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Stage:
    return Stage(tmp_path, monkeypatch, "manual")


@pytest.fixture
def waits(monkeypatch: pytest.MonkeyPatch) -> None:
    """Claude Code asks the owner before it finishes, in each chat that a test does not script."""
    monkeypatch.setattr("tests.test_handovers_server.CHILD_TURN", WAITS)


@pytest.fixture
def join(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(handover_returns, "JOIN_S", 0.05)


@pytest.mark.usefixtures("waits")
@pytest.mark.parametrize("place", ["vault", "worktree"])
def test_claude_code_works_asks_and_its_result_is_in_the_same_reply(
    stage: Stage, place: str
) -> None:
    folder = stage.in_worktree() if place == "worktree" else stage.vault
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START, READ)
        app.allow_start()
        waiting = app.until("needs_user")
        child = waiting["session_id"]
        assert app.read(child) == {"handovers": [], "asked_by": ASKING, "role": "work"}
        app.answer(child, allow=True)
        [entry] = json.loads(chat.reply())["handovers"]
        assert (entry["agent"], entry["state"], entry["result"]) == ("claude", "finished", DONE)

        seen = app.seen[ASKING]
        assert seen.types.count("turn.started") == 1
        begun = [e["data"]["handover"] for e in seen if e["type"] == "tool.started"]
        ended = [e["data"]["handover"] for e in seen if e["type"] == "tool.done"]
        assert (begun[0]["agent"], begun[0]["title"]) == ("claude", TITLE)
        assert (ended[0]["handover"], ended[0]["chat"]) == ("h1", child)
        assert ended[1]["states"] == (("h1", "finished"),)
        assert app.handovers()[0]["given_at"] is not None

        [(sid, process, cwd, env)] = stage.children
        assert (sid, cwd, ENV_KEY in env) == (child, folder, False)
        assert process.argv[process.argv.index("--permission-mode") + 1] == "manual"
        frames = process.process.replayer.seen
        assert "sdkMcpServers" not in frames[0]["request"]  # no tools: one level
        [task] = [f["message"]["content"] for f in frames if f.get("type") == "user"]
        assert split(task) == (TASK, "codex", TITLE)
        for text in (TASK, TITLE, DONE):
            assert text not in app.stored_text()


@pytest.mark.usefixtures("waits")
@pytest.mark.parametrize(
    "script",
    [(START, READ), (START, "HOLD", READ), ("HOLD", START, READ)],
    ids=["while it waits", "before it waits", "before it hands over"],
)
def test_a_message_the_owner_adds_ends_the_wait(stage: Stage, script: tuple[str, ...]) -> None:
    async def accept() -> TurnInput:
        return TurnInput("Also the docs")

    async def intent() -> None: ...

    with stage.launch() as app, codex_chat(app) as chat:
        asking = app.actor(ASKING)
        chat.write(*script)
        if script[0] == START:
            app.allow_start()
            app.until("needs_user")
        if "HOLD" in script:
            app.event("thinking.delta")
        app.on_loop(
            lambda: asking.send_command(
                expected_generation=asking.generation, accept=accept, dispatch_intent=intent
            )
        )
        if script[0] != START:
            app.allow_start()
        body = json.loads(chat.reply())
        assert body["why"] == "The user wrote in this chat. Read that first."
        assert body["handovers"][0]["state"] == "needs_user"


def test_deny_starts_nothing_and_says_who_said_no(stage: Stage) -> None:
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START)
        app.event("permission.requested")
        app.answer(ASKING, allow=False)
        assert chat.reply().startswith("Not started (declined): the user said no")
        assert app.handovers() == [] and stage.children == []


def test_a_follow_up_goes_on_without_another_card(stage: Stage) -> None:
    again = call("hand_over", **{**HAND_OVER, "task": "And the docs", "follow_up_to": "h1"})
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START, READ, again, READ)
        app.allow_start()
        [entry] = json.loads(chat.reply())["handovers"]
        assert (entry["state"], entry["result"]) == ("finished", "Claude Code did it.")
        assert app.seen[ASKING].types.count("permission.requested") == 1
        first, second = app.handovers()
        assert first["session_id"] == second["session_id"]
        assert first["call_id"] != second["call_id"]


@pytest.mark.parametrize("mode", ["auto_review", "full_access"])
def test_under_auto_a_chat_that_asks_nothing_starts_without_a_card(stage: Stage, mode: str) -> None:
    with stage.launch("auto") as app, codex_chat(app, mode) as chat:
        chat.write(START, READ)
        assert json.loads(chat.reply())["handovers"][0]["state"] == "finished"
        assert "permission.requested" not in app.seen[ASKING].types
        [(_, process, _, _)] = stage.children
        assert process.argv[process.argv.index("--permission-mode") + 1] == "auto"


def test_the_folders_account_counts_since_codex_has_none(stage: Stage) -> None:
    stage.picks[f"workspace:{stage.vault_id}"] = WORK
    with stage.launch("auto") as app, codex_chat(app, "auto_review") as chat:
        chat.write(START, READ)
        app.allow_start()  # that account has not reported its plan yet
        assert json.loads(chat.reply())["handovers"][0]["state"] == "finished"
        [(_, _, _, env)] = stage.children
        assert env.get("CLAUDE_CONFIG_DIR") == str(stage.work)


def test_until_claude_code_reports_its_plan_the_owner_agrees_to_each_start(
    stage: Stage, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(server, "PLAN_READING_S", 0.05)
    with stage.launch("auto", None) as app, codex_chat(app, "full_access") as chat:
        chat.write(START, READ)
        app.allow_start()
        assert json.loads(chat.reply())["handovers"][0]["state"] == "finished"
        app.on_loop(app.read_plan, READING)
        chat.write(START, READ)
        assert json.loads(chat.reply(2))["handovers"][0]["handover"] == "h2"
        assert app.seen[ASKING].types.count("permission.requested") == 1

        used = {"utilization": 0.85, "resets_at": 4_000_000_000}
        app.on_loop(app.read_plan, {"status": "allowed", "windows": {"five_hour": used}})
        chat.write(START)
        assert chat.reply(3).startswith("Not started (held): ")


@pytest.mark.usefixtures("waits")
def test_stop_in_the_asking_chat_stops_claude_code(stage: Stage) -> None:
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START, READ)
        app.allow_start()
        child = app.until("needs_user")["session_id"]
        app.on_loop(app.actor(ASKING).interrupt)
        assert app.event("turn.done")["status"] == "cancelled"
        app.until("stopped")
        assert app.actor(child).interrupts == 1


@pytest.mark.usefixtures("waits")
def test_stop_all_ends_the_work_and_holds_the_next(stage: Stage) -> None:
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START, READ, START)
        app.allow_start()
        app.until("needs_user")
        stop_all(app)
        assert chat.reply().startswith("Not started (held): the user stopped all work")
        assert app.handovers()[0]["state"] == "stopped"


def test_a_call_left_over_from_an_ended_turn_starts_nothing(stage: Stage) -> None:
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START, "LATE")
        assert chat.reply() == "I went on without the answer."
        assert app.event("tool.done")["is_error"]
        chat.write("Go on")
        assert chat.reply(2) == "Codex used ask."
        assert app.handovers() == [] and stage.children == []
        assert app.actor(ASKING).waiting is False


@pytest.mark.usefixtures("waits", "join")
def test_work_that_ends_after_the_reply_comes_back_by_itself(stage: Stage) -> None:
    with stage.launch() as app, codex_chat(app) as chat:
        child = chat.started()
        assert app.handovers()[0]["held"] is False
        app.answer(child, allow=True)
        assert chat.reply(2) == "Codex used ask."  # to a message that no person wrote
        assert app.event("handover.returned")["ended"] == (("h1", "finished"),)
        assert app.seen[ASKING].types.count("user.message") == 1
        chat.write(READ)
        assert json.loads(chat.reply(3))["handovers"][0]["result"] == DONE


@pytest.mark.usefixtures("waits", "join")
def test_under_full_access_it_waits_for_the_button(stage: Stage) -> None:
    with stage.launch() as app, codex_chat(app, "full_access") as chat:
        app.answer(chat.started(), allow=True)
        until_held(app)
        assert "handover.returned" not in app.seen[ASKING].types
        assert give(app).status_code == 200
        assert chat.reply(2) == "Codex used full_access."
        assert app.seen[ASKING].types.count("handover.returned") == 1


@pytest.mark.usefixtures("waits", "join")
@pytest.mark.parametrize("mode", ["ask", "full_access"])
def test_a_stop_before_codex_gets_the_message_brings_the_button_back(
    stage: Stage, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    """Codex takes a turn that was stopped while it prepared as sent, though nothing was."""
    check, stops = CodexDriver._check_access, []  # pyright: ignore[reportPrivateUsage]

    async def stopped(driver: CodexDriver) -> None:
        if stops:
            await stops.pop()()
        await check(driver)

    monkeypatch.setattr(CodexDriver, "_check_access", stopped)
    with stage.launch() as app, codex_chat(app, mode) as chat:
        child = chat.started()
        stops.append(app.actor(ASKING).interrupt)
        app.answer(child, allow=True)
        if mode == "full_access":
            until_held(app)
            give(app)
        assert app.event("turn.done", 2)["status"] == "cancelled"
        until_held(app)
        assert app.handovers()[0]["given_at"] is None
        turns = (stage.data / "synthetic-turns.jsonl").read_text(encoding="utf-8").splitlines()
        assert len(turns) == 1 and not stops
        assert give(app).status_code == 200
        assert app.event("turn.done", 3)["status"] == "success"


def test_a_thread_keeps_its_tools_after_a_restart_even_with_the_setting_off(stage: Stage) -> None:
    """Codex lists what the thread was started with; the app refuses in words what is off now."""
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START, READ)
        app.allow_start()
        chat.reply()
    with stage.launch("off") as app, codex_chat(app, again=True) as chat:
        chat.write(READ)
        [entry] = json.loads(chat.reply())["handovers"]
        assert (entry["handover"], entry["state"]) == ("h1", "finished")
        chat.write(START)
        assert chat.reply(2).startswith("Not started (off): the user turned off handing work")
        assert len(app.handovers()) == 1 and len(stage.children) == 1


# Codex' process, which keeps each frame it is sent, its arguments and the names (never the values)
# of the variables that say something of the app.
RECORDED = """\
import json, os, runpy, sys
from pathlib import Path

class Frames:
    def __iter__(self):
        for line in sys.__stdin__:
            log.write(line)
            log.flush()
            yield line

log = Path(f"recorded-{os.getpid()}.jsonl").open("w", encoding="utf-8")
told = [name for name, value in os.environ.items() if any(w in f"{name}={value}" for w in WORDS)]
log.write(json.dumps({"argv": sys.argv, "told": told}) + "\\n")
sys.stdin = Frames()
runpy.run_path("fake", run_name="__main__")
"""


def chat_process(stage: Stage) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """What the one process with a thread was started with, its `initialize` and its thread."""
    found = []
    for path in stage.data.glob("recorded-*.jsonl"):
        started, *frames = map(json.loads, path.read_text(encoding="utf-8").splitlines())
        sent = {frame["method"]: frame.get("params") for frame in frames if "method" in frame}
        if "thread/start" in sent:
            found.append((started, sent["initialize"], sent["thread/start"]))
    [process] = found
    return process


def ordinary(_stage: Stage, app: App) -> None:
    with codex_chat(app) as chat:
        chat.write("Look around")
        chat.reply()


def handed_over(_stage: Stage, app: App) -> None:
    app.ask([*BEGIN, *hand_over(task="Look around"), *read_result(), END])
    app.event("permission.requested")
    app.answer(ASKING, allow=True)
    app.event("turn.done")


def worker(stage: Stage, app: App) -> None:
    """A Claude Code chat starts it with the `viki-agent` command, in a worktree it made."""
    stage.in_worktree()
    with app.state.store._connection(write=True) as connection:  # pyright: ignore[reportPrivateUsage]
        connection.execute("UPDATE worktrees SET origin='cli',owner_session=?", (ASKING,))
        [(tree_id,)] = connection.execute("SELECT worktree_id FROM worktrees").fetchall()
    revision = app.settings.read().document.revision
    app.settings.patch(str(uuid.uuid4()), revision, {"chat.worker_agent": "codex"})
    grants = app.manager._agent_grants  # pyright: ignore[reportPrivateUsage]
    grant = grants.issue(ASKING) if grants is not None else None
    assert grant is not None
    made = app.client.post(
        f"/api/agent/{grant.id}/chats",
        headers={"authorization": f"Bearer {grant.token}"},
        json={"worktree": tree_id, "message": "Look around"},
    )
    assert made.status_code == 201, made.text


@pytest.mark.parametrize("start", [ordinary, handed_over, worker])
def test_only_an_ordinary_codex_chat_gets_the_tools_and_none_learns_of_the_app(
    stage: Stage, monkeypatch: pytest.MonkeyPatch, start: Callable[[Stage, App], None]
) -> None:
    (stage.data / "app-server").rename(stage.data / "fake")
    words = ("VIKI_AGENT", "inherited-test-key", ":8765", str(stage.root / "viki-agent"))
    recorded = f"WORDS = {words!r}\n{RECORDED}"
    (stage.data / "app-server").write_text(recorded, encoding="utf-8")
    monkeypatch.setenv(ENV_KEY, "inherited-test-key")
    with stage.launch("auto") as app:
        start(stage, app)
    started, hello, thread = chat_process(stage)
    if start is ordinary:
        assert hello["capabilities"] == {"experimentalApi": True}
        named = [tool["name"] for tool in thread["dynamicTools"]]
        assert named == ["hand_over", "handover_result", "stop_handover", "message_chat"]
    else:
        assert "capabilities" not in hello and "dynamicTools" not in thread
    assert started == {"argv": ["app-server"], "told": []}


def test_the_asking_chat_hears_why_a_background_worker_failed(
    stage: Stage, monkeypatch: pytest.MonkeyPatch
) -> None:
    script = [
        user_in(),
        out(init_frame()),
        out(agent("a1", "blk1", is_backgrounded=True)),
        says("Still running."),
        out(result_frame()),
        out({"type": "fake.exit", "code": 1}),
    ]
    monkeypatch.setattr("tests.test_handovers_server.CHILD_TURN", script)
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(START, READ)
        app.allow_start()
        [entry] = json.loads(chat.reply())["handovers"]
        assert entry["state"] == "failed"
        assert entry["reason"] == MSG_CRASHED
