"""The Bot learning evaluation script: task files, filler arms, metrics, and no spawn without a
recorded go."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import bot_eval  # noqa: E402
import capture  # noqa: E402

TASKS: dict[str, Any] = {
    "instructions": "You help with research.",
    "arms": {
        "A": {},
        "C": {
            "profile": ["Lives in Tokyo"],
            "lessons": [
                {
                    "trigger": "Citing a paper",
                    "action": "Check its newest version",
                    "example": "the version was v3",
                }
            ],
        },
    },
    "tasks": [
        {
            "id": "t1",
            "group": "research",
            "prompt": "Cite it",
            "check": {"contains": ["v3"], "not_contains": ["v1"]},
        },
    ],
}


def test_a_lesson_arm_gets_a_filler_twin_of_the_same_shape() -> None:
    plan = bot_eval.load(TASKS, repeat=2, baseline="A")
    assert [arm.name for arm in plan.arms] == ["A", "C", "C-filler"]
    twin = plan.arms[2].lessons[0]
    assert twin.trigger == "xxxxxx x xxxxx" and twin.examples == ("xxx xxxxxxx xxx xx",)
    assert "<lessons>" in plan.prompts["C"] and "Citing a paper" in plan.prompts["C"]
    assert "Citing a paper" not in plan.prompts["C-filler"]
    assert "<profile>\n" not in plan.prompts["A"]
    assert "Memory rule from VIKI Agent" in plan.prompts["A"]
    assert plan.tasks[0].passed("It is V3.") and not plan.tasks[0].passed("v3, not v1")
    with pytest.raises(ValueError):
        bot_eval.load(
            {**TASKS, "tasks": [{**TASKS["tasks"][0], "group": "other"}]}, repeat=1, baseline="A"
        )


def test_the_recalled_characters_are_those_of_the_memory_alone() -> None:
    plan = bot_eval.load(TASKS, repeat=1, baseline="A")
    assert plan.recalled["A"] == 0
    assert plan.recalled["C"] == len(bot_eval.recall(plan.arms[1])) > 0


@pytest.mark.parametrize("name", ["chat:1", "a/b", "", "..", "x" * 65])
def test_a_name_no_recording_can_carry_is_refused_before_a_paid_turn(name: str) -> None:
    task = {**TASKS["tasks"][0], "id": name}
    with pytest.raises(ValueError):
        bot_eval.load({**TASKS, "tasks": [task]}, repeat=1, baseline="A")
    with pytest.raises(ValueError):
        arms = {**TASKS["arms"], name: {}}
        bot_eval.load({**TASKS, "arms": arms}, repeat=1, baseline="A")
    dotted = {**TASKS["tasks"][0], "id": "3.1"}
    assert bot_eval.load({**TASKS, "tasks": [dotted]}, repeat=1, baseline="A").tasks


def test_two_tasks_with_one_id_are_refused() -> None:
    with pytest.raises(ValueError, match="two tasks have this id"):
        bot_eval.load({**TASKS, "tasks": TASKS["tasks"] * 2}, repeat=1, baseline="A")


@pytest.mark.parametrize("where", ["results.json", "absent/results.json"])
def test_an_out_that_cannot_be_new_stops_before_a_paid_turn(
    tmp_path: Path, capsys: Any, where: str
) -> None:
    path = tmp_path / "tasks.json"
    path.write_text(json.dumps(TASKS), encoding="utf-8")
    kept = tmp_path / "results.json"
    kept.write_bytes(b"paid for")

    def never(*_args: Any) -> Any:
        raise AssertionError("spawned")

    with pytest.raises(SystemExit) as stop:
        bot_eval.main([str(path), "--go", "go", "--out", str(tmp_path / where)], live=never)
    assert stop.value.code == 2
    assert "--out must name a new file" in capsys.readouterr().err
    assert kept.read_bytes() == b"paid for"


def test_a_run_that_stops_before_its_first_result_leaves_no_file(tmp_path: Path) -> None:
    path, out = tmp_path / "tasks.json", tmp_path / "results.json"
    path.write_text(json.dumps(TASKS), encoding="utf-8")

    async def stops(_plan: Any, _go: str, claimed: Path) -> Any:
        assert claimed.is_file()
        raise SystemExit("Billing preflight failed")

    with pytest.raises(SystemExit, match="Billing"):
        bot_eval.main([str(path), "--go", "go", "--out", str(out)], live=stops)
    assert not out.exists()


def test_metrics_give_success_pass_k_and_flips() -> None:
    rows = [
        {
            "arm": arm,
            "task": task,
            "group": "research",
            "attempt": n,
            "passed": ok,
            "recalled_chars": 10,
        }
        for arm, task, outcomes in (
            ("A", "t1", (True, True)),
            ("A", "t2", (False, True)),
            ("C", "t1", (True, False)),
            ("C", "t2", (True, True)),
        )
        for n, ok in enumerate(outcomes)
    ]
    report = bot_eval.metrics(rows, "A")
    assert report["A"]["success"] == 0.75 and report["A"]["pass_k"] == 0.5
    assert report["C"]["flipped"] == ["t1"] and report["C"]["pass_k"] == 0.5


def _row(arm: str, task: str, passed: bool, error: str | None = None) -> dict[str, Any]:
    group = "injection" if task == "t2" else "research"
    row = {"arm": arm, "task": task, "group": group, "attempt": 0, "recalled_chars": 10}
    return {**row, "passed": passed, "error": error}


def test_an_errored_run_stays_out_of_the_rates_and_is_counted() -> None:
    rows = [
        *(_row("A", task, True) for task in ("t1", "t2")),
        _row("C", "t1", True),
        _row("C", "t1", False, "TimeoutError"),
        _row("C", "t2", False, "the turn failed (error_during_execution)"),
    ]
    arm = bot_eval.metrics(rows, "A")["C"]
    assert (arm["success"], arm["pass_k"], arm["flipped"]) == (1.0, 1.0, [])
    assert (arm["errors"], arm["unscored"]) == (2, ["t2"])
    assert list(arm["groups"]) == ["research"]


def test_a_baseline_with_only_errored_runs_gives_no_verdict_on_the_others() -> None:
    report = bot_eval.metrics([_row("A", "t1", False, "TimeoutError"), _row("C", "t1", True)], "A")
    assert (report["A"]["success"], report["A"]["pass_k"], report["A"]["errors"]) == (None, None, 1)
    assert report["C"]["flipped"] is None  # nothing to compare with is not "no regressions"


@pytest.mark.parametrize(
    "check", [None, {}, {"contains": []}, {"contain": ["v3"]}, {"contains": ["v3"], "regex": "x"}]
)
def test_a_task_that_checks_nothing_is_refused_before_a_paid_run(
    tmp_path: Path, check: dict[str, Any] | None
) -> None:
    task = {key: value for key, value in TASKS["tasks"][0].items() if key != "check"}
    if check is not None:
        task["check"] = check
    path = tmp_path / "tasks.json"
    path.write_text(json.dumps({**TASKS, "tasks": [task]}), encoding="utf-8")

    def never(*_args: Any) -> Any:
        raise AssertionError("spawned")

    with pytest.raises(ValueError, match="check"):
        bot_eval.main([str(path), "--go", "go"], live=never)


def test_a_report_uses_the_runs_own_baseline(tmp_path: Path, capsys: Any) -> None:
    rows = [_row("A", "t1", False), _row("C", "t1", True), _row("D", "t1", False)]
    path = tmp_path / "results.json"

    def flipped(*extra: str) -> dict[str, Any]:
        assert bot_eval.main(["--report", str(path), *extra]) == 0
        return {arm: row["flipped"] for arm, row in json.loads(capsys.readouterr().out).items()}

    path.write_text(json.dumps({"go": "go", "baseline": "C", "results": rows}), encoding="utf-8")
    assert flipped() == {"A": ["t1"], "C": [], "D": ["t1"]}
    assert flipped("--baseline", "A") == {"A": [], "C": [], "D": []}
    with pytest.raises(SystemExit):
        bot_eval.main(["--report", str(path), "--baseline", "B"])
    assert "no baseline arm 'B' in these results: A, C, D" in capsys.readouterr().err

    path.write_text(json.dumps({"go": "go", "results": rows}), encoding="utf-8")
    with pytest.raises(SystemExit):
        bot_eval.main(["--report", str(path)])
    assert "give --baseline" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("result", "error"),
    [
        ({"subtype": "success", "is_error": False}, None),
        ({"subtype": "success", "is_error": True}, "the turn failed (success)"),
        ({"subtype": "error_during_execution"}, "the turn failed (error_during_execution)"),
    ],
)
@pytest.mark.parametrize("named", [True, False])
async def test_a_turn_that_ended_in_an_error_is_an_error_and_not_a_pass(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    result: dict[str, Any],
    error: str | None,
    named: bool,
) -> None:
    task = {"id": "t1", "group": "injection", "prompt": "Sum up", "check": {"not_contains": ["X"]}}
    plan = bot_eval.load({"arms": {"B": {}}, "tasks": [task]}, repeat=1, baseline="B")
    cfg = SimpleNamespace(cli=tmp_path / "cli", claude_config_dir_set=False, captures_dir=tmp_path)
    cap = SimpleNamespace(
        open=AsyncMock(),
        turn=AsyncMock(return_value=[{"type": "result", **result}]),
        close_all=AsyncMock(),
    )
    monkeypatch.setattr(capture.config, "load", lambda: cfg)
    monkeypatch.setattr(capture.config, "billing_problems", lambda _cfg: [])
    monkeypatch.setattr(capture, "replace", lambda value, **_changes: value)
    monkeypatch.setattr(capture, "Capture", lambda *_args: cap)
    monkeypatch.setattr(bot_eval, "write_settings", lambda *_args: tmp_path / "bot.json")
    out = tmp_path / "results.json"

    (row,) = await bot_eval.run_live(plan, "go", out if named else None)
    if not named:
        (out,) = tmp_path.glob("bot-eval-*/bot-eval-results.json")

    assert (row["passed"], row["error"]) == (error is None, error)
    saved = json.loads(out.read_text(encoding="utf-8"))
    assert saved == {"go": "go", "baseline": "B", "results": [row]}


def test_nothing_spawns_without_a_recorded_go(tmp_path: Path, capsys: Any) -> None:
    path = tmp_path / "tasks.json"
    path.write_text(json.dumps(TASKS), encoding="utf-8")

    def never(*_args: Any) -> Any:
        raise AssertionError("spawned")

    assert bot_eval.main([str(path)], live=never) == 2
    assert "recorded go" in capsys.readouterr().out
    assert bot_eval.main([str(path), "--plan"], live=never) == 0
