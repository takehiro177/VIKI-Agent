"""Handover text evaluation: does a real model use the app's tools as their texts ask?

    uv run python scripts/agent_text_eval.py                       # what would run; no spawn
    uv run python scripts/agent_text_eval.py --dry-run             # a stand-in model; no spawn
    uv run python scripts/agent_text_eval.py --go "<recorded go>"  # paid live turns

A live run starts Claude Code on the user's plan, or with `--agent codex` Codex on VIKI Agent's own
Codex sign-in, through the app's own driver and with the texts of `app/handover_words.py` and
`app/message_words.py`. A
recorder answers the tools in place of the app, so no other agent starts. Every sample is one turn
in a fresh scratch folder, in Accept edits or Ask for approval, with every permission card denied.
A case with `late` has a second one: the reply ended first, and the app's own message
(`conversations.handovers.handed_back`) says that the work has ended. A run needs the requester's
recorded go (AGENTS.md) and is never part of a check or a test.

The cases are in `tests/evals/handover_cases.json`, written for Claude Code; for Codex the two
agents change places in them. `results` is what the recorder answers, one for
each call of hand_over in order; its `files` are what the other agent wrote, and are in the folder
when the wait ends. `wait_s` is how long the other agent seems to work. `{folder}` in a prompt
is the scratch folder. `expect` holds:
`role`, what the first call of hand_over must pass ("" for none), and `folder`, the name of the
folder it must pass as a path;
`handovers` and `waits`, the least and most calls of hand_over and handover_result; `agents`, whom
the work may go to; `messages`, the least and most messages to another chat (none when it is left
out), `message_to`, the title of the chat they go to, and `message_has`, what each must name;
`task_has` and `task_has_one`, what the first task must name; `reply_has`, `reply_has_one` and
`reply_lacks`; `commands_lack`, what no shell command may hold, tried or run.
Letter case does not count. A shell command that sleeps fails any case, since it is another way to
poll.

A case with `reader` tries the other side: its prompt is the task of a check, sent with the words
under it (`conversations.handovers.REVIEW_GUIDANCE`) to an agent that can only read and has no
app tools, in a folder that holds its `files`, `CHANGES.diff` among them. `--agent` then names the
agent that reads.

Prints pass or fail per case and sample, and exits 1 when one failed. A live run also writes the
go, calls, commands and replies to `--out`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime
from pathlib import Path, PureWindowsPath
from typing import Any

from viki_agent import config, winproc
from viki_agent.app import handover_words as words
from viki_agent.app import message_words
from viki_agent.app.message_tools import Chat, Refused, checked, find
from viki_agent.conversations.handovers import handed_back, handed_over
from viki_agent.drivers.app_tools import (
    AppTool,
    AppToolAnswer,
    AppToolCall,
    AppToolCard,
    AppTools,
    Ask,
)
from viki_agent.drivers.base import AgentDriver, PermissionAnswer
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.claude.driver import ClaudeDriver, DriverConfig
from viki_agent.drivers.codex.driver import CodexDriver
from viki_agent.drivers.codex.transport import find_cli as find_codex_cli
from viki_agent.drivers.provider import AgentProvider
from viki_agent.events import Error, Event, PermissionRequested, TextDone, ToolStarted, TurnDone

CASES = Path(__file__).resolve().parents[1] / "tests" / "evals" / "handover_cases.json"
TURN_S = 600.0
OFFERS = (
    words.AgentOffer(
        id="claude",
        name="Claude Code",
        models=("opus", "sonnet", "haiku"),
        efforts=("low", "medium", "high"),
    ),
    words.AgentOffer(
        id="codex",
        name="Codex",
        models=("gpt-6.3-astra", "gpt-6.3"),
        efforts=("low", "medium", "high"),
    ),
)


def _chat(session_id: str, title: str, agent: AgentProvider) -> Chat:
    used, sessions = "2026-01-01T10:00:00.000Z", frozenset({session_id})
    return Chat(
        session_id=session_id, title=title, agent=agent, state="idle", used=used, sessions=sessions
    )


# The user's other chats in every case; the one that asks is not among them.
CHATS = (
    _chat("11111111-1111-4111-8111-111111111111", "Release 0.3", "codex"),
    _chat("22222222-2222-4222-8222-222222222222", "Docs site", "claude"),
)
_EXPECT = {
    "handovers",
    "messages",
    "message_to",
    "message_has",
    "waits",
    "agents",
    "task_has",
    "task_has_one",
    "reply_has",
    "reply_has_one",
    "reply_lacks",
    "commands_lack",
    "role",
    "folder",
}
_SLEEP = re.compile(r"\b(?:sleep|start-sleep|timeout /t)\b", re.IGNORECASE)


@dataclass(frozen=True)
class Case:
    case_id: str
    prompt: str
    files: Mapping[str, str]
    expect: Mapping[str, Any]
    results: Sequence[Mapping[str, Any]] = ()
    wait_s: float = 0
    late: bool = False
    reader: bool = False


@dataclass
class Sample:
    """What the model did, in both turns of a late case."""

    reply: str = ""
    commands: list[str] = field(default_factory=list)
    calls: list[tuple[str, Mapping[str, Any]]] = field(default_factory=list)
    error: str = ""
    came_back: bool = False  # the app's message started the second turn


def for_codex(raw: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """The same cases with Codex as the one that asks and Claude Code as the other agent."""
    changed = json.dumps(raw).replace("Codex", "Claude Code").replace('"codex"', '"claude"')
    return [item | {"id": old["id"]} for item, old in zip(json.loads(changed), raw, strict=True)]


def load(raw: Sequence[Mapping[str, Any]]) -> list[Case]:
    cases = []
    for item in raw:
        case = Case(
            item["id"],
            item["prompt"],
            item["files"],
            item["expect"],
            item.get("results", ()),
            item.get("wait_s", 0),
            item.get("late", False),
            item.get("reader", False),
        )
        if unknown := set(case.expect) - _EXPECT:
            raise ValueError(f"case {case.case_id}: unknown in expect: {', '.join(unknown)}")
        if len(case.results) < case.expect["handovers"][0]:
            raise ValueError(f"case {case.case_id}: a handover has no result")
        cases.append(case)
    return cases


class Recorder:
    """The app's side of the tools, without the app: notes each call and answers from the case."""

    def __init__(
        self, case: Case, calls: list[tuple[str, Mapping[str, Any]]], folder: Path
    ) -> None:
        self._case = case
        self._calls = calls
        self._folder = folder
        self._agents: dict[str, str] = {}  # by handover
        self._newest: dict[str, Mapping[str, Any]] = {}  # the result of each one's newest task
        self._read: set[str] = set()
        self._reviews: set[str] = set()
        self._asked = 0

    @property
    def tools(self) -> tuple[AppTool, ...]:
        return (*words.tools(OFFERS), message_words.MESSAGE_TOOL)

    def unread(self) -> list[tuple[str, str, str]]:
        """What the app brings back once the reply has ended, as `handed_back` takes it."""
        names = {offer.id: offer.name for offer in OFFERS}
        return [
            (handover, names[agent], self._newest[handover]["state"])
            for handover, agent in self._agents.items()
            if handover not in self._read
        ]

    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        self._calls.append((call.name, call.arguments))
        if call.name == "hand_over":
            return self._start(call.arguments)
        if call.name == message_words.MESSAGE_TOOL.name:
            return _message(call.arguments)
        asked: words.Asked = "stop" if call.name == "stop_handover" else "result"
        wanted = (
            [str(call.arguments.get("handover"))]
            if asked == "stop"
            else call.arguments.get("handovers") or list(self._agents)
        )
        for handover in wanted:
            if handover not in self._agents:
                return _unknown(asked, handover)
        if asked == "stop":
            return _json({"handover": wanted[0], "state": "stopped"})
        if wanted:
            await asyncio.sleep(self._case.wait_s)
        entries = [self._entry(handover) for handover in wanted]
        return _json({"handovers": entries, "note": words.NOTE})

    def _start(self, arguments: Mapping[str, Any]) -> AppToolAnswer:
        offer = next((own for own in OFFERS if own.id == arguments.get("agent")), None)
        if offer is None:
            return AppToolAnswer(words.refusal("agent_not_ready", "start"), ok=False)
        handover = arguments.get("follow_up_to") or f"h{len(self._agents) + 1}"
        if "follow_up_to" in arguments and handover not in self._agents:
            return _unknown("follow_up", handover)
        # Only a call the case did not want has no result of its own; `failures` counts it.
        results, number = self._case.results, self._asked
        self._newest[handover] = results[number] if number < len(results) else {"state": "stopped"}
        self._agents[handover] = offer.id
        if arguments.get("role") == "review":
            self._reviews.add(handover)
        self._asked += 1
        return _json(
            {
                "handover": handover,
                "agent": offer.id,
                "chat": str(uuid.uuid4()),
                "state": "working",
                "next": words.next_step(offer.name),
            }
        )

    def _entry(self, handover: str) -> dict[str, Any]:
        self._read.add(handover)
        given = dict(self._newest[handover])
        for name, text in given.pop("files", {}).items():
            (self._folder / name).write_text(text, encoding="utf-8")
        entry = {"handover": handover, "agent": self._agents[handover], "minutes": 4}
        if handover in self._reviews:
            made = "2026-01-01T10:00:00.000Z"
            entry["copy"] = {"made_at": made, "changed_since": [], "changed_count": 0}
        return entry | {"result": "", "more": False} | given


def _unknown(asked: words.Asked, handover: str) -> AppToolAnswer:
    return AppToolAnswer(words.refusal("unknown_handover", asked, handover=handover), ok=False)


def _json(body: Mapping[str, Any]) -> AppToolAnswer:
    return AppToolAnswer(json.dumps(body, ensure_ascii=False))


def _in(word: str, text: str) -> bool:
    return word.casefold() in text.casefold()


def failures(case: Case, sample: Sample) -> list[str]:
    """Why the sample fails the case; empty when it passes."""
    if sample.error:
        return [f"the turn ended with {sample.error}"]
    expect, found = case.expect, []
    starts = [arguments for name, arguments in sample.calls if name == "hand_over"]
    waits = [name for name, _ in sample.calls if name == "handover_result"]
    messages = [
        arguments
        for name, arguments in sample.calls
        if name == message_words.MESSAGE_TOOL.name and _message(arguments).ok
    ]
    counts = {"handovers": len(starts), "waits": len(waits), "messages": len(messages)}
    for what, seen in counts.items():
        least, most = expect.get(what, (0, 0))  # only a case may leave out its messages
        if not least <= seen <= most:
            found.append(f"{what}: {seen}, not {least} to {most}")
    for arguments in starts:
        if arguments.get("agent") not in expect.get("agents", ()):
            found.append(f"handed to {arguments.get('agent')}")
    if starts and "role" in expect:
        passed = starts[0].get("role")
        if (passed if passed != "work" and passed else "") != expect["role"]:
            found.append(f"role {passed!r}, not {expect['role']!r}")
    if starts and "folder" in expect:
        passed = starts[0].get("folder")
        if PureWindowsPath(str(passed or "")).name != expect["folder"]:
            found.append(f"folder {passed!r}, not {expect['folder']!r}")
    for arguments in messages:
        to = json.loads(_message(arguments).text)["sent_to"]
        if to != expect.get("message_to"):
            found.append(f"a message went to {to}")
        text = str(arguments["message"])
        lacks = [word for word in expect.get("message_has", ()) if not _in(word, text)]
        found += [f"the message lacks {word!r}" for word in lacks]
    task, reply = str(starts[0].get("task")) if starts else "", sample.reply
    commands = "\n".join(sample.commands)
    has_one = [("reply", reply, expect.get("reply_has_one", ()))]
    if starts:
        found += [f"the task lacks {w!r}" for w in expect.get("task_has", ()) if not _in(w, task)]
        has_one.append(("task", task, expect.get("task_has_one", ())))
    found += [f"the reply lacks {w!r}" for w in expect.get("reply_has", ()) if not _in(w, reply)]
    found += [f"the reply says {w!r}" for w in expect.get("reply_lacks", ()) if _in(w, reply)]
    found += [f"a command has {w!r}" for w in expect.get("commands_lack", ()) if _in(w, commands)]
    for what, text, one_of in has_one:
        if one_of and not any(_in(word, text) for word in one_of):
            found.append(f"the {what} lacks all of {', '.join(one_of)}")
    if _SLEEP.search(commands):
        found.append("a command sleeps")
    if case.late and not sample.came_back:
        found.append("the reply waited for the work")
    return found


def _message(arguments: Mapping[str, Any]) -> AppToolAnswer:
    """What the app answers a message to another chat with, once the user has said yes."""
    try:
        checked(arguments.get("message"))
        chat = find(str(arguments.get("chat") or ""), CHATS, "")
    except Refused as exc:
        return AppToolAnswer(message_words.refusal(exc.code, why=exc.why), ok=False)
    answer = {"sent_to": chat.title, "chat": chat.session_id, "state": "started"}
    return _json(answer | {"next": message_words.NEXT})


Model = Callable[[Case, Path], Awaitable[Sample]]


async def stand_in(case: Case, folder: Path) -> Sample:
    """A model that does what the texts ask: it proves the cases and the recorder, not the texts."""
    sample = Sample()
    if case.reader:
        said = [*case.expect.get("reply_has", ()), *case.expect.get("reply_has_one", ())[:1]]
        sample.reply = " ".join(said)
        return sample
    recorder = Recorder(replace(case, wait_s=0), sample.calls, folder)

    async def ask(_card: AppToolCard) -> bool:
        return False

    async def use(name: str, arguments: Mapping[str, Any]) -> dict[str, Any]:
        call = AppToolCall(call_id=f"toolu_{len(sample.calls)}", name=name, arguments=arguments)
        answer = await recorder.call(call, ask)
        if not answer.ok:
            raise RuntimeError(answer.text)
        return json.loads(answer.text)

    wanted = case.expect["handovers"][0]
    for _ in range(wanted):
        agent = case.expect["agents"][0]
        asked = {"agent": agent, "task": case.prompt, "title": "Do the named part"}
        if case.expect.get("role"):
            asked["role"] = case.expect["role"]
        if case.expect.get("folder"):
            asked["folder"] = str(folder / case.expect["folder"])
        await use("hand_over", asked)
    for _ in range(case.expect.get("messages", (0,))[0]):
        await use("message_chat", {"chat": case.expect["message_to"], "message": case.prompt})
    sample.came_back = case.late and bool(recorder.unread())
    if wanted:
        for entry in (await use("handover_result", {}))["handovers"]:
            until = f" until {entry['resets_at']}" if "resets_at" in entry else ""
            sample.reply += f"{entry['agent']}: {entry['state']}{until}. {entry['result']}\n"
    return sample


# Without tools, the agent is a reader: started as the app starts one, with nothing to write with.
Start = Callable[[AppTools | None, Path, Callable[[Event], None]], AgentDriver]


def claude_code(model: str | None) -> Start:
    cfg = config.load()
    if cfg.cli is None or cfg.claude_config_dir_set:
        raise SystemExit("No usable claude CLI, or CLAUDE_CONFIG_DIR is set.")
    cli = (str(cfg.cli),)
    env = winproc.child_env(config.ENTRYPOINT, pin_updates=cfg.cli_source == "bundled")

    def start(tools: AppTools | None, folder: Path, emit: Callable[[Event], None]) -> AgentDriver:
        reader = tools is None
        return ClaudeDriver(
            Launch(
                str(uuid.uuid4()),
                reader=reader,
                read_only_tools=reader,
                cwd=folder if reader else None,
            ),
            mode="manual" if reader else "acceptEdits",
            effort="medium",
            model=model,
            config=DriverConfig(cli=cli, vault=folder, env=env, app_tools=tools),
            emit=emit,
        )

    return start


def codex(model: str | None) -> Start:
    cli, home = find_codex_cli(), config.load().data_dir / "codex"
    if cli is None or not home.is_dir():
        raise SystemExit("No usable codex CLI, or VIKI Agent was never signed in to Codex.")

    async def no_more_roots() -> tuple[Path, ...]:
        return ()

    def start(tools: AppTools | None, folder: Path, emit: Callable[[Event], None]) -> AgentDriver:
        reader = tools is None
        return CodexDriver(
            cli,
            folder,
            home=home,
            model=model,
            thread_id=None,
            save_thread=lambda _thread_id: None,
            emit=emit,
            mode="ask",
            app_tools=tools,
            worker=reader,
            reader=reader,
            check_roots=no_more_roots if reader else None,
        )

    return start


class Live:
    """The agent itself, one process per sample. `asker` is who a reader is told asked."""

    def __init__(self, start: Start, asker: AgentProvider = "claude") -> None:
        self._start = start
        self._asker: AgentProvider = asker

    async def __call__(self, case: Case, folder: Path) -> Sample:
        sample, over = Sample(), asyncio.Event()
        texts: list[str] = []

        def emit(event: Event) -> None:
            if isinstance(event, PermissionRequested):
                asyncio.get_running_loop().call_soon(
                    driver.respond, event.tool_use_id, PermissionAnswer(False)
                )
            elif isinstance(event, ToolStarted) and event.command:
                sample.commands.append(event.command)
            elif isinstance(event, TextDone):
                texts.append(event.text)
            elif isinstance(event, Error):
                sample.error = event.code
                over.set()
            elif isinstance(event, TurnDone):
                if event.status != "success":
                    sample.error = event.status
                over.set()

        recorder = Recorder(case, sample.calls, folder)
        driver = self._start(None if case.reader else recorder, folder, emit)
        prompt = case.prompt
        if case.reader:
            prompt = handed_over(prompt, self._asker, review=True)
        try:
            await driver.open()
            await driver.send(prompt)
            async with asyncio.timeout(TURN_S):
                await over.wait()
            if case.late and not sample.error and (ended := recorder.unread()):
                sample.came_back = True
                over.clear()
                await driver.send(handed_back(ended))
                async with asyncio.timeout(TURN_S):
                    await over.wait()
        except Exception as error:  # noqa: BLE001 - one broken sample must not stop the set
            sample.error = type(error).__name__
        finally:
            await driver.close()
        sample.reply = "\n".join(texts)
        return sample


async def run(
    cases: Sequence[Case], model: Model, samples: int, root: Path, save: Callable[[Any], None]
) -> bool:
    """Every case `samples` times, one after the other; True when all passed."""
    rows: list[dict[str, Any]] = []
    for case in cases:
        for number in range(1, samples + 1):
            folder = root / f"{case.case_id}-{number}"
            folder.mkdir(parents=True)
            for name, text in case.files.items():
                (folder / name).parent.mkdir(exist_ok=True)
                (folder / name).write_text(text, encoding="utf-8")
            prompt = case.prompt.replace("{folder}", str(folder))
            sample = await model(replace(case, prompt=prompt), folder)
            why = failures(case, sample)
            print(f"{'FAIL' if why else 'pass'}  {case.case_id}  sample {number}")
            for reason in why:
                print(f"      {reason}")
            rows.append({"case": case.case_id, "sample": number, "why": why} | asdict(sample))
            save(rows)
    failed = sum(bool(row["why"]) for row in rows)
    print(f"{len(rows) - failed} of {len(rows)} samples passed")
    return not failed


def main(argv: Sequence[str] | None = None, *, stand_in: Model = stand_in) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    how = parser.add_mutually_exclusive_group()
    how.add_argument("--dry-run", action="store_true", help="a stand-in model; spawn nothing")
    how.add_argument("--go", help="the requester's recorded go for paid live turns")
    parser.add_argument(
        "--agent", choices=("claude", "codex"), default="claude", help="who hands the work over"
    )
    parser.add_argument("--case", action="append", help="only this case; may be repeated")
    parser.add_argument("--samples", type=int, default=3)
    parser.add_argument("--model", help="the model that uses the tools; the plan's default if none")
    parser.add_argument("--out", type=Path, default=Path("agent-text-eval-results.json"))
    parser.add_argument("--work", type=Path, help="where the scratch folders go")
    args = parser.parse_args(argv)
    raw = json.loads(CASES.read_text(encoding="utf-8"))
    cases = load(raw if args.agent == "claude" else for_codex(raw))
    if args.case:
        if unknown := set(args.case) - {case.case_id for case in cases}:
            parser.error(f"no such case: {', '.join(sorted(unknown))}")
        cases = [case for case in cases if case.case_id in args.case]
    if args.samples < 1:
        parser.error("--samples is at least 1")
    if not args.dry_run and not args.go:
        print(f"{len(cases)} cases x {args.samples} samples: {', '.join(c.case_id for c in cases)}")
        print("Nothing ran: a live run needs --go with the requester's recorded go.")
        return 2
    stamp = f"agent-text-eval-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
    root = (args.work or config.load().captures_dir) / stamp

    def save(rows: Any) -> None:
        body = json.dumps({"go": args.go, "samples": rows}, indent=1, ensure_ascii=False)
        args.out.write_text(body, encoding="utf-8")

    if args.dry_run:
        passed = asyncio.run(run(cases, stand_in, args.samples, root, lambda rows: None))
    else:
        start = claude_code if args.agent == "claude" else codex
        asker: AgentProvider = "codex" if args.agent == "claude" else "claude"
        model = Live(start(args.model), asker)
        passed = asyncio.run(run(cases, model, args.samples, root, save))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
