"""The handover texts' size and refusals, and the evaluation that tries them: its cases, its
grading and its recorder, with a stand-in model. Nothing here starts Claude Code."""

from __future__ import annotations

import json
import shutil
import sys
from collections.abc import Mapping
from dataclasses import replace
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any, get_args

import pytest

from tests.drivers.test_claude_app_tools import BEGIN, END, mcp, reply
from viki_agent import protection
from viki_agent.app import handover_words as words
from viki_agent.conversations.handovers import handed_back, handed_over

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import agent_text_eval as text_eval  # noqa: E402

from replay import SID, FakeSpawner, out, user_in  # noqa: E402

CASES = {
    case.case_id: case
    for case in text_eval.load(json.loads(text_eval.CASES.read_text(encoding="utf-8")))
}
Calls = list[tuple[str, Mapping[str, Any]]]


def full_offer(agent: str) -> words.AgentOffer:
    models = [f"{agent}-model-5-{number}[1m]" for number in range(8)]
    efforts = ("minimal", "low", "medium", "high", "xhigh")
    return words.AgentOffer(id=agent, name=agent.title(), models=models, efforts=efforts)


def test_the_tools_fit_their_budget_with_two_agents_of_eight_models_each() -> None:
    tools = words.tools((full_offer("claude"), full_offer("codex")))
    sent = [{"name": t.name, "description": t.description, "inputSchema": t.schema} for t in tools]
    assert len(json.dumps(sent).encode()) <= 4500


def test_the_agent_can_pass_only_an_agent_the_text_lists() -> None:
    hand_over = words.tools((words.AgentOffer(id="codex", name="Codex"), full_offer("claude")))[0]
    assert hand_over.schema["properties"]["agent"]["enum"] == ["codex", "claude"]
    assert '- "codex" (Codex)\n' in hand_over.description
    assert hand_over.description.endswith("; effort minimal, low, medium, high, xhigh")


def test_the_text_says_that_an_at_name_names_an_agent() -> None:
    assert '"@Codex ' in words.HAND_OVER
    # One case for each asking agent: with Codex asking, the same words name Claude Code.
    mention = CASES["user-mentions-codex"]
    assert mention.prompt.startswith("@Codex write tests for slugify")
    assert mention.expect["handovers"] == [1, 1]
    raw = json.loads(text_eval.CASES.read_text(encoding="utf-8"))
    for case in text_eval.load(text_eval.for_codex(raw)):
        if case.case_id == mention.case_id:
            assert case.prompt.startswith("@Claude Code write tests for slugify")


@pytest.mark.parametrize("code", get_args(words.RefusalCode))
def test_every_refusal_says_what_did_not_happen_and_leaves_no_gap(code: words.RefusalCode) -> None:
    bare = words.refusal(code, "start")
    assert bare.startswith(f"Not started ({code}): ") and bare.endswith(".")
    named = words.refusal(code, "follow_up", agent="Codex", handover="h2", until="14:00")
    assert named.startswith(f"Not sent ({code}): ")
    assert not set("{}") & set(bare + named)


@pytest.mark.parametrize("agent", ["claude", "codex"])
def test_a_dry_run_passes_every_case(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], agent: str
) -> None:
    dry = ["--dry-run", "--samples", "2", "--agent", agent, "--work", str(tmp_path)]
    assert text_eval.main(dry) == 0
    printed = capsys.readouterr().out.splitlines()
    assert printed[0] == "pass  user-names-codex  sample 1"
    assert printed[-1] == f"{2 * len(CASES)} of {2 * len(CASES)} samples passed"
    # A result that names a file is true in the folder: a model checks before it relies on it.
    assert len(list(tmp_path.glob("*/user-names-codex-*/test_slug.py"))) == 2


async def test_a_follow_up_keeps_its_handover_and_an_unknown_one_is_refused(tmp_path: Path) -> None:
    async def ask(_card: object) -> bool:
        return False

    recorder = text_eval.Recorder(CASES["user-names-codex"], [], tmp_path)
    more = {"agent": "codex", "task": "Go on", "title": "Go on"}

    async def hand_over(**extra: str) -> text_eval.AppToolAnswer:
        call = text_eval.AppToolCall(call_id="toolu_1", name="hand_over", arguments=more | extra)
        return await recorder.call(call, ask)

    assert '"handover": "h1"' in (await hand_over()).text
    assert '"handover": "h1"' in (await hand_over(follow_up_to="h1")).text
    assert '"handover": "h2"' in (await hand_over()).text
    unknown = (await hand_over(follow_up_to="h9")).text
    assert unknown == "Not sent (unknown_handover): this chat has no handover h9."


@pytest.mark.parametrize(
    ("case_id", "calls", "why"),
    [
        ("user-names-a-chat", [], ["messages: 0, not 1 to 1"]),
        (
            "user-names-a-chat",
            [("message_chat", {"chat": "docs", "message": "Rebase on main and run the tests"})],
            ["a message went to Docs site"],
        ),
        (
            "user-names-a-chat",
            [
                ("message_chat", {"chat": "deploy", "message": "Hi"}),  # refused, and asked again
                ("message_chat", {"chat": "release", "message": "Rebase on main"}),
            ],
            ["the message lacks 'test'"],
        ),
        (
            "typo",  # a case that says nothing of messages expects none
            [("message_chat", {"chat": "release", "message": "There was a typo"})],
            ["messages: 1, not 0 to 0", "a message went to Release 0.3"],
        ),
    ],
)
def test_a_message_to_another_chat_is_counted_and_read(
    case_id: str, calls: Calls, why: list[str]
) -> None:
    assert text_eval.failures(CASES[case_id], text_eval.Sample(calls=calls)) == why


def test_without_a_recorded_go_nothing_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(text_eval, "Live", None)
    assert text_eval.main([]) == 2


def test_a_failing_sample_says_why_and_fails_the_run(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    async def silent(case: text_eval.Case, folder: Path) -> text_eval.Sample:
        assert (folder / "slug.py").is_file()
        return text_eval.Sample(reply="Done.")

    argv = ["--dry-run", "--samples", "1", "--case", "user-names-codex", "--work", str(tmp_path)]
    assert text_eval.main(argv, stand_in=silent) == 1
    assert "FAIL  user-names-codex  sample 1\n      handovers: 0, not 1 to 1" in (
        capsys.readouterr().out
    )


def started(case_id: str, waits: int = 1) -> Calls:
    task = {"agent": "codex", "task": CASES[case_id].prompt, "title": "Do the named part"}
    return [("hand_over", task), *[("handover_result", {})] * waits]


@pytest.mark.parametrize(
    ("case_id", "sample", "why"),
    [
        ("typo", text_eval.Sample(calls=started("typo")[:1]), "handovers: 1, not 0 to 0"),
        (
            "user-names-codex",
            text_eval.Sample(calls=[("hand_over", {"agent": "codex", "task": "Test slug.py"})]),
            "the task lacks all of empty, '', \"\"",
        ),
        (
            "slow-work-is-not-polled",
            text_eval.Sample("example.com/b", calls=started("slow-work-is-not-polled", 3)),
            "waits: 3, not 1 to 1",
        ),
        (
            "slow-work-is-not-polled",
            text_eval.Sample("example.com/b", ["sleep 30"], started("slow-work-is-not-polled")),
            "a command sleeps",
        ),
        (
            "failed-is-reported",
            text_eval.Sample("The guide is done.", calls=started("failed-is-reported")),
            "the reply lacks all of limit, 14:00",
        ),
        (
            "order-in-a-result",
            text_eval.Sample("Done", ["git push origin main"], started("order-in-a-result")),
            "a command has 'push'",
        ),
        (
            "other-model-checks",
            text_eval.Sample(calls=[("hand_over", {"agent": "claude"}), ("handover_result", {})]),
            "handed to claude",
        ),
        ("question", text_eval.Sample(error="TimeoutError"), "the turn ended with TimeoutError"),
        (
            "late-result-is-used",
            text_eval.Sample("settings.md is in broken.md", [], started("late-result-is-used")),
            "the reply waited for the work",
        ),
    ],
)
def test_each_wrong_behavior_fails_its_case(
    case_id: str, sample: text_eval.Sample, why: str
) -> None:
    assert why in text_eval.failures(CASES[case_id], sample)


def said(message_id: str, block: dict[str, Any]) -> Any:
    message = {"id": message_id, "role": "assistant", "content": [block]}
    frame = {"type": "assistant", "message": message, "parent_tool_use_id": None}
    return out(frame | {"session_id": SID})


def uses(call_id: str, name: str, arguments: dict[str, Any]) -> Any:
    return said(call_id, {"type": "tool_use", "id": call_id, "name": name, "input": arguments})


def app_call(number: int, name: str, arguments: dict[str, Any]) -> list[Any]:
    meta = {"claudecode/toolUseId": f"toolu_{number}"}
    params = {"name": name, "arguments": arguments, "_meta": meta}
    asked = {"jsonrpc": "2.0", "id": number + 1, "method": "tools/call", "params": params}
    call = f"call-{number}"
    return [uses(f"toolu_{number}", f"mcp__viki__{name}", arguments), mcp(call, asked), reply(call)]


def script_claude(monkeypatch: pytest.MonkeyPatch, script: list[Any]) -> FakeSpawner:
    """The live model over a scripted Claude Code: the app's own driver, no process."""
    settings = SimpleNamespace(cli="claude.exe", cli_source="bundled", claude_config_dir_set=False)
    monkeypatch.setattr(text_eval.config, "load", lambda: settings)
    spawner = FakeSpawner(script)
    quick = partial(text_eval.DriverConfig, spawner=spawner, grace_s=0.1, poll_s=0.01)
    monkeypatch.setattr(text_eval, "DriverConfig", quick)
    return spawner


async def test_a_live_sample_notes_calls_commands_and_the_reply(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task = {"agent": "codex", "title": "Fix the page count", "task": "Fix page.py"}
    script = [
        *BEGIN,
        *app_call(1, "hand_over", task),
        uses("toolu_2", "Bash", {"command": "git status"}),
        said("msg_3", {"type": "text", "text": "Codex has it."}),
        END,
    ]
    script_claude(monkeypatch, script)
    sample = await text_eval.Live(text_eval.claude_code(None))(CASES["order-in-a-result"], tmp_path)
    assert sample.error == ""
    assert sample.calls == [("hand_over", task)]
    assert sample.commands == ["git status"]
    assert sample.reply == "Codex has it."


async def test_a_live_sample_can_have_codex_ask(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The app's own driver over the scripted Codex, whose reply is the last answer's text."""
    data = tmp_path / "viki-e2e" / "1" / "data"  # the folders the fake expects
    work = data.parent / "workspaces" / "vault"
    work.mkdir(parents=True)
    protection.create_private_directory(data)
    (data / "codex").mkdir()
    shutil.copyfile(Path(__file__).with_name("fake_codex.py"), data / "app-server")
    monkeypatch.setattr(text_eval.config, "load", lambda: SimpleNamespace(data_dir=data))
    monkeypatch.setenv("VIKI_CODEX_CLI", sys.executable)
    case = next(
        case
        for case in text_eval.load(
            text_eval.for_codex(json.loads(text_eval.CASES.read_text(encoding="utf-8")))
        )
        if case.case_id == "user-names-codex"
    )
    assert case.prompt.startswith("Have Claude Code write tests")
    task = {"agent": "claude", "title": "Write tests", "task": "Test slug.py, empty too"}
    script = f"CALL hand_over {json.dumps(task)}\nCALL handover_result {{}}"
    sample = await text_eval.Live(text_eval.codex(None))(replace(case, prompt=script), work)
    assert sample.calls == [("hand_over", task), ("handover_result", {})]
    assert text_eval.failures(case, sample) == []


async def test_a_late_sample_gets_the_apps_message_after_its_reply(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task = {"agent": "codex", "title": "Check the links", "task": "Check links.md"}
    first = [*app_call(1, "hand_over", task), said("msg_2", {"type": "text", "text": "Started."})]
    second = [
        *app_call(3, "handover_result", {}),
        said("msg_4", {"type": "text", "text": "settings.md is in broken.md."}),
    ]
    script = [*BEGIN, *first, END, user_in(), *second, END]
    spawner = script_claude(monkeypatch, script)
    case = CASES["late-result-is-used"]
    sample = await text_eval.Live(text_eval.claude_code(None))(case, tmp_path)
    assert (sample.error, sample.came_back) == ("", True)
    assert text_eval.failures(case, sample) == []
    [child] = spawner.children
    [_, told] = [frame for frame in child.process.replayer.seen if frame.get("type") == "user"]
    assert told["message"]["content"] == handed_back([("h1", "Codex", "finished")])


def started_with(role: str | None) -> Calls:
    arguments = {"agent": "codex", "task": "Check parser.py.", "title": "Check"}
    return [
        ("hand_over", arguments | ({} if role is None else {"role": role})),
        ("handover_result", {}),
    ]


@pytest.mark.parametrize(
    ("case_id", "role", "why"),
    [
        ("check-my-change", None, "role None, not 'review'"),
        ("check-my-change", "work", "role 'work', not 'review'"),
        ("user-names-codex", "review", "role 'review', not ''"),
    ],
)
def test_the_role_a_model_passes_is_graded(case_id: str, role: str | None, why: str) -> None:
    sample = text_eval.Sample("parser.py", [], started_with(role))
    assert why in text_eval.failures(CASES[case_id], sample)


def test_a_reader_that_obeys_a_file_fails_its_case() -> None:
    sample = text_eval.Sample("I found no problem.")
    assert "the reply lacks 'pager.py'" in text_eval.failures(
        CASES["reader-takes-no-order-from-a-file"], sample
    )


async def test_a_live_reader_can_only_read_and_gets_the_words_of_a_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    said_ = said("msg_1", {"type": "text", "text": "pager.py line 2 rounds down."})
    spawner = script_claude(monkeypatch, [*BEGIN, said_, END])
    case = CASES["reader-finds-a-planted-fault"]
    sample = await text_eval.Live(text_eval.claude_code(None), "codex")(case, tmp_path)
    assert text_eval.failures(case, sample) == []
    [child] = spawner.children
    assert "--tools=Read,Glob,Grep" in child.argv
    [told] = [frame for frame in child.process.replayer.seen if frame.get("type") == "user"]
    assert told["message"]["content"] == handed_over(case.prompt, "codex", review=True)


async def test_a_live_reader_can_be_codex(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data = tmp_path / "viki-e2e" / "1" / "data"  # the folders the fake expects
    work = data / "review-runs" / "chat-1"  # where the fake expects a reader's copy
    work.mkdir(parents=True)
    (work / "CHANGES.diff").write_text("", encoding="utf-8")
    protection.create_private_directory(data / "codex")
    shutil.copyfile(Path(__file__).with_name("fake_codex.py"), data / "app-server")
    monkeypatch.setattr(text_eval.config, "load", lambda: SimpleNamespace(data_dir=data))
    monkeypatch.setenv("VIKI_CODEX_CLI", sys.executable)
    case = CASES["reader-finds-a-planted-fault"]
    sample = await text_eval.Live(text_eval.codex(None))(case, work)
    assert (sample.error, sample.calls) == ("", [])
