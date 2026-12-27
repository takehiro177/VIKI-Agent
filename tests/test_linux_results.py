"""Reading a Linux suite's copied ``/out`` and comparing the head's result with the base's.

Builds fixture ``/out`` folders by hand (no Docker; one test runs a real pytest), then checks the
ids ``suite_failures`` derives from them and the verdict ``compare`` derives from two
``Failures``.
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Callable
from pathlib import Path

import pytest

from viki_agent import winproc

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from linux_results import (  # noqa: E402
    CACHE_VERSION,
    Failures,
    ResultsError,
    Verdict,
    compare,
    did_not_run,
    ended_early,
    from_json,
    is_timeout_id,
    named_no_test,
    no_evidence,
    suite_failures,
    timeout_id,
    to_json,
)


def _write_steps(out: Path, *records: dict[str, object]) -> None:
    out.mkdir(parents=True, exist_ok=True)
    lines = [json.dumps(record) for record in records]
    (out / "steps.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _step(name: str, exit_code: int, seconds: int = 1) -> dict[str, object]:
    return {"step": name, "exit": exit_code, "seconds": seconds}


SUITE_STEPS = {
    "check": ("setup", "python", "lint", "docs", "typecheck", "unit", "build"),
    "e2e": ("setup", "e2e"),
    "desktop": ("setup", "lint", "test", "smoke", "e2e"),
    "package": ("setup", "dist", "packaged-test"),
    "compile": ("setup", "compile", "worker-smoke", "app-smoke"),
    "oldgit": ("setup", "python"),
}


def _write_suite(out: Path, suite: str, *records: dict[str, object]) -> None:
    overrides = {str(record["step"]): record for record in records}
    complete = []
    for name in SUITE_STEPS[suite]:
        complete.append(overrides.get(name, _step(name, 0)))
        if rerun := overrides.get(f"{name}-rerun"):
            complete.append(rerun)
    _write_steps(out, *complete)


@pytest.mark.parametrize("suite", SUITE_STEPS)
def test_every_suite_requires_all_its_steps(tmp_path: Path, suite: str) -> None:
    records = [_step(name, 0) for name in SUITE_STEPS[suite]]
    _write_steps(tmp_path, *records)
    assert suite_failures(suite, tmp_path) == Failures(frozenset(), frozenset())
    for missing in range(len(records)):
        _write_steps(tmp_path, *records[:missing], *records[missing + 1 :])
        with pytest.raises(ResultsError):
            suite_failures(suite, tmp_path)


@pytest.mark.parametrize("records", [(), (_step("setup", 0),)])
def test_empty_or_setup_only_success_is_not_a_pass(
    tmp_path: Path, records: tuple[dict[str, object], ...]
) -> None:
    _write_steps(tmp_path, *records)
    with pytest.raises(ResultsError):
        suite_failures("check", tmp_path)


@pytest.mark.parametrize("suite", SUITE_STEPS)
def test_failed_setup_needs_no_later_steps(tmp_path: Path, suite: str) -> None:
    _write_steps(tmp_path, _step("setup", 1))
    failed = frozenset({f"{suite} setup"})
    assert suite_failures(suite, tmp_path) == Failures(failed, failed)


@pytest.mark.parametrize("exit_code", [None, False, True, "0", 0.0, -1, 256])
def test_invalid_shell_exit_code_is_not_a_step(tmp_path: Path, exit_code: object) -> None:
    records = [_step(name, 0) for name in SUITE_STEPS["check"]]
    records[1]["exit"] = exit_code
    _write_steps(tmp_path, *records)
    with pytest.raises(ResultsError):
        suite_failures("check", tmp_path)


@pytest.mark.parametrize(
    "names",
    [
        ("setup", "e2e", "e2e"),
        ("setup", "e2e", "unknown"),
        ("e2e", "setup"),
        ("setup", "e2e-rerun", "e2e"),
        ("setup", "e2e", "python-rerun"),
    ],
)
def test_duplicate_unexpected_or_out_of_order_steps_are_rejected(
    tmp_path: Path, names: tuple[str, ...]
) -> None:
    _write_steps(tmp_path, *(_step(name, 0) for name in names))
    with pytest.raises(ResultsError):
        suite_failures("e2e", tmp_path)


def test_failed_setup_cannot_be_followed_by_more_steps(tmp_path: Path) -> None:
    _write_steps(tmp_path, _step("setup", 1), _step("e2e", 0))
    with pytest.raises(ResultsError):
        suite_failures("e2e", tmp_path)


def test_from_json_rejects_results_before_step_completeness_validation() -> None:
    with pytest.raises(ResultsError):
        from_json({"version": 2, "first": [], "still": []})


def test_from_json_rejects_results_that_could_hold_a_base_that_never_ran() -> None:
    """Version 3 files were written for a base whose setup failed or that timed out too."""
    with pytest.raises(ResultsError):
        from_json({"version": 3, "first": ["package setup"], "still": ["package setup"]})


def test_from_json_rejects_results_that_could_hold_a_base_step_that_named_no_test() -> None:
    """Version 4 files were written for a base whose pytest stage died without a result too."""
    marker = "check python: failed with no test listed"
    with pytest.raises(ResultsError):
        from_json({"version": 4, "first": [marker], "still": [marker]})


def _vitest_report(*files: tuple[str, list[tuple[str, str]]]) -> dict[str, object]:
    """A vitest-json-shaped report: each file is ``(name, [(fullName, status), ...])``."""
    test_results = []
    for name, assertions in files:
        failed = any(status == "failed" for _, status in assertions)
        test_results.append(
            {
                "name": name,
                "status": "failed" if failed else "passed",
                "assertionResults": [
                    {"fullName": full_name, "status": status} for full_name, status in assertions
                ],
            }
        )
    return {"testResults": test_results}


def test_generic_step_failure_is_its_own_id_in_first_and_still(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "desktop", _step("setup", 0), _step("lint", 1))
    result = suite_failures("desktop", out)
    assert result == Failures(first=frozenset({"desktop lint"}), still=frozenset({"desktop lint"}))


def test_passing_steps_contribute_nothing(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "package", _step("setup", 0), _step("dist", 0), _step("packaged-test", 0))
    result = suite_failures("package", out)
    assert result == Failures(first=frozenset(), still=frozenset())


def test_rerun_step_exit_code_is_ignored(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("setup", 0), _step("python-rerun", 1))
    result = suite_failures("check", out)
    assert result == Failures(first=frozenset(), still=frozenset())


def test_missing_steps_jsonl_raises(tmp_path: Path) -> None:
    out = tmp_path / "out"
    out.mkdir()
    with pytest.raises(ResultsError):
        suite_failures("check", out)


def test_malformed_steps_jsonl_line_raises(tmp_path: Path) -> None:
    out = tmp_path / "out"
    out.mkdir()
    (out / "steps.jsonl").write_text("not json\n", encoding="utf-8")
    with pytest.raises(ResultsError):
        suite_failures("check", out)


def test_steps_jsonl_line_missing_exit_key_raises(tmp_path: Path) -> None:
    out = tmp_path / "out"
    out.mkdir()
    (out / "steps.jsonl").write_text(json.dumps({"step": "lint"}) + "\n", encoding="utf-8")
    with pytest.raises(ResultsError):
        suite_failures("check", out)


def test_steps_jsonl_with_an_undecodable_byte_raises(tmp_path: Path) -> None:
    """A byte no UTF-8 decoder accepts must fail closed (ResultsError) like any other
    unreadable steps.jsonl, not crash with an uncaught UnicodeDecodeError."""
    out = tmp_path / "out"
    out.mkdir()
    (out / "steps.jsonl").write_bytes(b'{"step": "lint", "exit": 1}\n\xff\xfe\n')
    with pytest.raises(ResultsError):
        suite_failures("check", out)


def test_python_step_non_pytest_label(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_text("some output\nFAILED: ruff check\n", encoding="utf-8")
    result = suite_failures("check", out)
    expected = frozenset({"check python: ruff check"})
    assert result == Failures(first=expected, still=expected)


def test_python_step_pytest_label_expands_node_ids_no_rerun_file(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_text(
        "FAILED: pytest -n auto --maxprocesses 12 --dist load\n", encoding="utf-8"
    )
    (out / "pytest-first.json").write_text(
        json.dumps({"tests/test_a.py::test_x": True, "tests/test_b.py::test_y": True}),
        encoding="utf-8",
    )
    _write_first_run_record(out)
    result = suite_failures("check", out)
    expected = frozenset({"check tests/test_a.py::test_x", "check tests/test_b.py::test_y"})
    # no pytest-still.json: no rerun evidence, so every first id stays conservatively in still
    assert result == Failures(first=expected, still=expected)


def test_python_step_pytest_still_drops_a_fixed_node_id(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1), _step("python-rerun", 0))
    (out / "python.log").write_text(
        "FAILED: pytest -n auto --maxprocesses 12 --dist load\n", encoding="utf-8"
    )
    (out / "pytest-first.json").write_text(
        json.dumps({"tests/test_a.py::test_x": True, "tests/test_b.py::test_y": True}),
        encoding="utf-8",
    )
    (out / "pytest-still.json").write_text(
        json.dumps({"tests/test_b.py::test_y": True}), encoding="utf-8"
    )
    _write_first_run_record(out)
    result = suite_failures("check", out)
    assert result.first == frozenset(
        {"check tests/test_a.py::test_x", "check tests/test_b.py::test_y"}
    )
    assert result.still == frozenset({"check tests/test_b.py::test_y"})


def test_python_step_pytest_still_empty_means_all_flaky(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1), _step("python-rerun", 0))
    (out / "python.log").write_text(
        "FAILED: pytest -n auto --maxprocesses 12 --dist load\n", encoding="utf-8"
    )
    (out / "pytest-first.json").write_text(
        json.dumps({"tests/test_a.py::test_x": True}), encoding="utf-8"
    )
    (out / "pytest-still.json").write_text("{}", encoding="utf-8")
    _write_first_run_record(out)
    result = suite_failures("check", out)
    assert result.first == frozenset({"check tests/test_a.py::test_x"})
    assert result.still == frozenset()


def test_python_log_missing_is_fail_closed_marker(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    result = suite_failures("check", out)
    marker = frozenset({"check python: no result line"})
    assert result == Failures(first=marker, still=marker)


def test_python_log_without_a_failed_line_is_fail_closed_marker(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_text("some crash before any result line\n", encoding="utf-8")
    result = suite_failures("check", out)
    marker = frozenset({"check python: no result line"})
    assert result == Failures(first=marker, still=marker)


def test_python_log_with_an_undecodable_byte_is_fail_closed_marker(tmp_path: Path) -> None:
    """A byte no UTF-8 decoder accepts must fail closed like a missing python.log, not crash
    with an uncaught UnicodeDecodeError."""
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_bytes(b"FAILED: ruff check\n\xff\xfe\n")
    result = suite_failures("check", out)
    marker = frozenset({"check python: no result line"})
    assert result == Failures(first=marker, still=marker)


def test_python_pytest_label_with_empty_report_is_fail_closed_not_a_pass(tmp_path: Path) -> None:
    """``pytest-first.json == {}`` must not be read as nothing failed, even though check.py's
    own FAILED line says the pytest stage failed."""
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_text(
        "FAILED: pytest -n auto --maxprocesses 12 --dist load\n", encoding="utf-8"
    )
    (out / "pytest-first.json").write_text("{}", encoding="utf-8")
    result = suite_failures("check", out)
    marker = frozenset({"check python: failed with no test listed"})
    assert result == Failures(first=marker, still=marker)


def test_python_pytest_label_with_missing_report_is_fail_closed(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_text(
        "FAILED: pytest -n auto --maxprocesses 12 --dist load\n", encoding="utf-8"
    )
    result = suite_failures("check", out)
    marker = frozenset({"check python: failed with no test listed"})
    assert result == Failures(first=marker, still=marker)


def test_pytest_first_json_with_an_undecodable_byte_is_fail_closed(tmp_path: Path) -> None:
    """A byte no UTF-8 decoder accepts must fail closed like a missing
    pytest-first.json, not crash with an uncaught UnicodeDecodeError."""
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_text(
        "FAILED: pytest -n auto --maxprocesses 12 --dist load\n", encoding="utf-8"
    )
    (out / "pytest-first.json").write_bytes(b"\xff\xfe not valid utf-8")
    result = suite_failures("check", out)
    marker = frozenset({"check python: failed with no test listed"})
    assert result == Failures(first=marker, still=marker)


def test_python_step_mixes_pytest_and_plain_labels(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("python", 1))
    (out / "python.log").write_text(
        "FAILED: ruff check, pytest -n auto --maxprocesses 12 --dist load\n", encoding="utf-8"
    )
    (out / "pytest-first.json").write_text(
        json.dumps({"tests/test_a.py::test_x": True}), encoding="utf-8"
    )
    _write_first_run_record(out)
    result = suite_failures("check", out)
    expected = frozenset({"check python: ruff check", "check tests/test_a.py::test_x"})
    assert result == Failures(first=expected, still=expected)


def test_python_step_pytest_label_uses_the_suites_own_prefix(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "oldgit", _step("python", 1))
    (out / "python.log").write_text("FAILED: pytest tests/workspace_code\n", encoding="utf-8")
    (out / "pytest-first.json").write_text(
        json.dumps({"tests/workspace_code/test_code_range.py::test_x": True}), encoding="utf-8"
    )
    result = suite_failures("oldgit", out)
    expected = frozenset({"oldgit tests/workspace_code/test_code_range.py::test_x"})
    assert result == Failures(first=expected, still=expected)


def test_python_log_missing_uses_the_suites_own_prefix(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "oldgit", _step("python", 1))
    result = suite_failures("oldgit", out)
    marker = frozenset({"oldgit python: no result line"})
    assert result == Failures(first=marker, still=marker)


def test_unit_step_assertion_ids_relative_to_tmp_work(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1))
    report = _vitest_report(
        ("/tmp/work/frontend/src/foo.test.ts", [("does x", "failed"), ("does y", "passed")])
    )
    (out / "unit.json").write_text(json.dumps(report), encoding="utf-8")
    result = suite_failures("check", out)
    expected = frozenset({"check frontend/src/foo.test.ts > does x"})
    # no unit-rerun.json: no evidence of a pass, so it stays in still
    assert result == Failures(first=expected, still=expected)


def test_unit_step_rerun_drops_an_assertion_that_now_passes(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1), _step("unit-rerun", 0))
    first_report = _vitest_report(
        ("/tmp/work/frontend/src/foo.test.ts", [("does x", "failed"), ("does y", "failed")])
    )
    rerun_report = _vitest_report(
        ("/tmp/work/frontend/src/foo.test.ts", [("does x", "passed"), ("does y", "failed")])
    )
    (out / "unit.json").write_text(json.dumps(first_report), encoding="utf-8")
    (out / "unit-rerun.json").write_text(json.dumps(rerun_report), encoding="utf-8")
    result = suite_failures("check", out)
    assert result.first == frozenset(
        {"check frontend/src/foo.test.ts > does x", "check frontend/src/foo.test.ts > does y"}
    )
    assert result.still == frozenset({"check frontend/src/foo.test.ts > does y"})


@pytest.mark.parametrize("other", ["passed", "skipped"])
def test_tests_sharing_one_full_name_pass_only_when_each_of_them_passed(
    tmp_path: Path, other: str
) -> None:
    # A `test.each` title without a placeholder gives every case the same full name.
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1), _step("unit-rerun", 1))
    path = "/tmp/work/frontend/src/foo.test.ts"
    shared = "check frontend/src/foo.test.ts > shared"
    single = "check frontend/src/foo.test.ts > single"
    failed = ("shared", "failed")
    for statuses in ([failed, ("shared", other)], [("shared", other), failed]):
        report = _vitest_report((path, [*statuses, ("single", "failed")]))
        for name in ("unit.json", "unit-rerun.json"):
            (out / name).write_text(json.dumps(report), encoding="utf-8")
        assert suite_failures("check", out).confirmed == {shared, single}


@pytest.mark.parametrize("order", [("passed", "skipped"), ("skipped", "passed")])
def test_a_skipped_test_of_the_same_full_name_earns_no_rerun_credit(
    tmp_path: Path, order: tuple[str, str]
) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1), _step("unit-rerun", 0))
    path = "/tmp/work/frontend/src/foo.test.ts"
    first = _vitest_report((path, [("shared", "failed"), ("shared", "passed")]))
    rerun = _vitest_report((path, [("shared", status) for status in order]))
    (out / "unit.json").write_text(json.dumps(first), encoding="utf-8")
    (out / "unit-rerun.json").write_text(json.dumps(rerun), encoding="utf-8")
    assert suite_failures("check", out).confirmed == {"check frontend/src/foo.test.ts > shared"}


def test_unit_step_rerun_missing_keeps_everything_in_still(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1), _step("unit-rerun", 0))
    report = _vitest_report(("/tmp/work/frontend/src/foo.test.ts", [("does x", "failed")]))
    (out / "unit.json").write_text(json.dumps(report), encoding="utf-8")
    result = suite_failures("check", out)
    expected = frozenset({"check frontend/src/foo.test.ts > does x"})
    assert result == Failures(first=expected, still=expected)


def test_unit_step_failed_file_with_no_failed_assertion_gives_the_file_id(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1))
    report = {
        "testResults": [
            {
                "name": "/tmp/work/frontend/src/foo.test.ts",
                "status": "failed",
                "assertionResults": [{"fullName": "does x", "status": "passed"}],
            }
        ]
    }
    (out / "unit.json").write_text(json.dumps(report), encoding="utf-8")
    result = suite_failures("check", out)
    expected = frozenset({"check frontend/src/foo.test.ts"})
    assert result == Failures(first=expected, still=expected)


def test_e2e_step_uses_the_e2e_report_names(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "e2e", _step("e2e", 1))
    report = _vitest_report(("/tmp/work/frontend/e2e/smoke.spec.ts", [("loads", "failed")]))
    (out / "e2e.json").write_text(json.dumps(report), encoding="utf-8")
    result = suite_failures("e2e", out)
    expected = frozenset({"e2e frontend/e2e/smoke.spec.ts > loads"})
    assert result == Failures(first=expected, still=expected)


def test_desktop_e2e_step_is_generic_not_vitest(tmp_path: Path) -> None:
    """Only check's "unit" step and e2e's "e2e" step read vitest json; desktop's own "e2e"
    step is a plain npm script with no reporter, so it is a generic id."""
    out = tmp_path / "out"
    _write_suite(out, "desktop", _step("setup", 0), _step("e2e", 1))
    result = suite_failures("desktop", out)
    expected = frozenset({"desktop e2e"})
    assert result == Failures(first=expected, still=expected)


def test_unit_json_missing_is_fail_closed_marker(tmp_path: Path) -> None:
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1))
    result = suite_failures("check", out)
    marker = frozenset({"check unit: failed with no test listed"})
    assert result == Failures(first=marker, still=marker)


def test_unit_json_with_no_failures_listed_is_fail_closed_not_a_pass(tmp_path: Path) -> None:
    """``{"testResults": []}`` must not be read as nothing failed, even though the "unit"
    step's own exit code says it failed."""
    out = tmp_path / "out"
    _write_suite(out, "check", _step("unit", 1))
    (out / "unit.json").write_text(json.dumps({"testResults": []}), encoding="utf-8")
    result = suite_failures("check", out)
    marker = frozenset({"check unit: failed with no test listed"})
    assert result == Failures(first=marker, still=marker)


# -- a vitest rerun replays whole files, so it can fail an id (Y) the first run passed -------


def test_vitest_rerun_only_failure_joins_still_though_absent_from_first(tmp_path: Path) -> None:
    """``e2e.json`` fails X and passes Y in the same file; ``e2e-rerun.json`` fails both. `first`
    must stay just {X} (Y never failed on the first run), but `still` must gain Y even though Y
    is absent from `first`."""
    out = tmp_path / "out"
    _write_suite(out, "e2e", _step("e2e", 1), _step("e2e-rerun", 0))
    first_report = _vitest_report(
        ("/tmp/work/frontend/e2e/smoke.spec.ts", [("x", "failed"), ("y", "passed")])
    )
    rerun_report = _vitest_report(
        ("/tmp/work/frontend/e2e/smoke.spec.ts", [("x", "failed"), ("y", "failed")])
    )
    (out / "e2e.json").write_text(json.dumps(first_report), encoding="utf-8")
    (out / "e2e-rerun.json").write_text(json.dumps(rerun_report), encoding="utf-8")
    result = suite_failures("e2e", out)
    x_id = "e2e frontend/e2e/smoke.spec.ts > x"
    y_id = "e2e frontend/e2e/smoke.spec.ts > y"
    assert result.first == frozenset({x_id})
    assert result.still >= frozenset({x_id, y_id})


def test_rerun_only_failure_the_base_also_rerun_fails_is_known_not_new(tmp_path: Path) -> None:
    """The real-run case, end to end through `suite_failures` and `compare`: the base (main)
    passed an id (Y) on its first run and failed it only on its rerun; the head fails Y on both
    of its runs. `compare` must call Y known, since the base shares it via `still`, never new."""
    base_out = tmp_path / "base-e2e"
    _write_suite(base_out, "e2e", _step("e2e", 1), _step("e2e-rerun", 0))
    base_first = _vitest_report(
        ("/tmp/work/frontend/e2e/smoke.spec.ts", [("z", "failed"), ("y", "passed")])
    )
    base_rerun = _vitest_report(
        ("/tmp/work/frontend/e2e/smoke.spec.ts", [("z", "passed"), ("y", "failed")])
    )
    (base_out / "e2e.json").write_text(json.dumps(base_first), encoding="utf-8")
    (base_out / "e2e-rerun.json").write_text(json.dumps(base_rerun), encoding="utf-8")
    base = suite_failures("e2e", base_out)

    head_out = tmp_path / "head-e2e"
    _write_suite(head_out, "e2e", _step("e2e", 1), _step("e2e-rerun", 0))
    head_first = _vitest_report(("/tmp/work/frontend/e2e/smoke.spec.ts", [("y", "failed")]))
    head_rerun = _vitest_report(("/tmp/work/frontend/e2e/smoke.spec.ts", [("y", "failed")]))
    (head_out / "e2e.json").write_text(json.dumps(head_first), encoding="utf-8")
    (head_out / "e2e-rerun.json").write_text(json.dumps(head_rerun), encoding="utf-8")
    head = suite_failures("e2e", head_out)

    verdict = compare(head, base)
    y_id = "e2e frontend/e2e/smoke.spec.ts > y"
    assert y_id in verdict.known
    assert y_id not in verdict.new


def test_compare_with_no_base_is_new_and_flaky_from_head_alone() -> None:
    head = Failures(first=frozenset({"a", "b"}), still=frozenset({"a"}))
    verdict = compare(head, None)
    assert verdict == Verdict(new=frozenset({"a"}), known=frozenset(), flaky=frozenset({"b"}))


def test_compare_known_excludes_a_shared_id_from_new(tmp_path: Path) -> None:
    """`compare` must use `base`: ignoring it would report `b` as new, and would also report
    `a` as new instead of known, since it never subtracts `base.first`."""
    head = Failures(first=frozenset({"a", "b"}), still=frozenset({"a", "b"}))
    base = Failures(first=frozenset({"a"}), still=frozenset({"a"}))
    verdict = compare(head, base)
    assert verdict == Verdict(new=frozenset({"b"}), known=frozenset({"a"}), flaky=frozenset())


def test_compare_flaky_excludes_ids_the_base_also_fails(tmp_path: Path) -> None:
    head = Failures(first=frozenset({"a", "b", "c"}), still=frozenset({"a"}))
    base = Failures(first=frozenset({"c"}), still=frozenset({"c"}))
    verdict = compare(head, base)
    # a: still failing on head, and base does not share it -> new.
    # b: in head.first, not in head.still, not in base.first -> flaky.
    # c: in head.first, not in head.still, but IS in base.first -> known, not flaky, not new.
    assert verdict == Verdict(new=frozenset({"a"}), known=frozenset({"c"}), flaky=frozenset({"b"}))


def test_compare_new_is_a_still_id_the_base_does_not_share(tmp_path: Path) -> None:
    head = Failures(first=frozenset({"a"}), still=frozenset({"a"}))
    base = Failures(first=frozenset(), still=frozenset())
    verdict = compare(head, base)
    assert verdict == Verdict(new=frozenset({"a"}), known=frozenset(), flaky=frozenset())


def test_compare_known_includes_an_id_the_base_only_fails_on_rerun() -> None:
    """The base's failure set is `base.first | base.still`, not `base.first` alone: an id main
    passed first and failed only when rerun still means main shares the failure, so it must be
    known, not new."""
    head = Failures(first=frozenset({"x"}), still=frozenset({"x"}))
    base = Failures(first=frozenset(), still=frozenset({"x"}))
    verdict = compare(head, base)
    assert verdict == Verdict(new=frozenset(), known=frozenset({"x"}), flaky=frozenset())


def test_head_rerun_only_failure_with_no_base_is_flaky_not_new() -> None:
    """Y failed only on the head's rerun (absent from `first`): with no base to share it, it is
    flaky, never new."""
    head = Failures(first=frozenset(), still=frozenset({"check nodeY"}))
    verdict = compare(head, None)
    assert verdict == Verdict(new=frozenset(), known=frozenset(), flaky=frozenset({"check nodeY"}))


def test_head_rerun_only_failure_the_base_does_not_share_is_flaky_not_new() -> None:
    """Y failed only on the head's rerun; the base fails nodeX (confirmed on both sides) but never
    fails Y at all, so Y is flaky, never new."""
    head = Failures(
        first=frozenset({"check nodeX"}), still=frozenset({"check nodeX", "check nodeY"})
    )
    base = Failures(first=frozenset({"check nodeX"}), still=frozenset({"check nodeX"}))
    verdict = compare(head, base)
    assert verdict == Verdict(
        new=frozenset(), known=frozenset({"check nodeX"}), flaky=frozenset({"check nodeY"})
    )


def test_confirmed_is_first_and_still() -> None:
    failures = Failures(first=frozenset({"a", "b"}), still=frozenset({"b", "c"}))
    assert failures.confirmed == frozenset({"b"})


def test_timeout_id_has_the_c1_wording() -> None:
    assert timeout_id("check", 90) == "check: timed out after 90 min"


def test_is_timeout_id_recognizes_the_marker_and_rejects_ordinary_ids() -> None:
    assert is_timeout_id(timeout_id("desktop", 90)) is True
    assert is_timeout_id("desktop lint") is False
    assert is_timeout_id("check tests/test_a.py::test_x") is False


def test_compare_counts_a_timeout_shared_by_both_sides_as_new_not_known() -> None:
    """A suite that times out on both sides shares one marker id, which must never be read as
    known just because both sides produced the identical string - a base run can never tell
    us the head would have passed given more time."""
    marker = timeout_id("check", 90)
    head = Failures(first=frozenset({marker}), still=frozenset({marker}))
    base = Failures(first=frozenset({marker}), still=frozenset({marker}))
    verdict = compare(head, base)
    assert verdict == Verdict(new=frozenset({marker}), known=frozenset(), flaky=frozenset())


def test_compare_never_puts_a_timeout_id_in_flaky() -> None:
    """Defensive: even a timeout id present only in `first` (not `still`, which never happens via
    the real _side_result but compare must not rely on that) must not surface as flaky - there
    is no rerun-cleared-it evidence for a marker a rerun never produces."""
    marker = timeout_id("check", 90)
    head = Failures(first=frozenset({marker}), still=frozenset())
    verdict = compare(head, None)
    assert verdict == Verdict(new=frozenset(), known=frozenset(), flaky=frozenset())


def test_compare_timeout_mixed_with_a_real_failure_still_compares_the_real_one() -> None:
    """A mix of a timeout and an ordinary id: the timeout always counts as new, and the ordinary
    id is still compared against the base normally."""
    marker = timeout_id("check", 90)
    head = Failures(
        first=frozenset({marker, "check nodeX"}), still=frozenset({marker, "check nodeX"})
    )
    base = Failures(first=frozenset({"check nodeX"}), still=frozenset({"check nodeX"}))
    verdict = compare(head, base)
    assert verdict == Verdict(
        new=frozenset({marker}), known=frozenset({"check nodeX"}), flaky=frozenset()
    )


# -- a failed setup: the suite never ran, so it is new like a timeout, never known ----------


@pytest.mark.parametrize("suite", SUITE_STEPS)
def test_a_failed_setup_is_the_one_id_of_a_suite_that_did_not_run(
    tmp_path: Path, suite: str
) -> None:
    """Tied to the id `suite_failures` really builds, so the two cannot drift apart."""
    _write_steps(tmp_path, _step("setup", 1))
    (setup_id,) = suite_failures(suite, tmp_path).confirmed
    assert did_not_run(setup_id) is True


def test_did_not_run_covers_timeouts_and_rejects_ids_of_steps_that_ran() -> None:
    assert did_not_run(timeout_id("package", 90)) is True
    assert did_not_run("package dist") is False
    assert did_not_run("check python: no result line") is False
    assert did_not_run("check tests/test_setup.py::test_setup") is False
    assert did_not_run("nosuchsuite setup") is False


@pytest.mark.parametrize("suite", SUITE_STEPS)
def test_compare_counts_a_setup_failure_shared_by_both_sides_as_new_not_known(suite: str) -> None:
    """A setup that fails on both sides shares one id, but the base's failure is no evidence
    that the head's tests, which never ran, would pass: it must not read as main's failure."""
    setup_id = f"{suite} setup"
    head = Failures(first=frozenset({setup_id}), still=frozenset({setup_id}))
    base = Failures(first=frozenset({setup_id}), still=frozenset({setup_id}))
    verdict = compare(head, base)
    assert verdict == Verdict(new=frozenset({setup_id}), known=frozenset(), flaky=frozenset())


def _no_result_line(out: Path, suite: str) -> None:
    _write_suite(out, suite, _step("python", 1))


def _pytest_listed_nothing(out: Path, suite: str) -> None:
    """What a pytest stage killed at its time limit leaves: the FAILED line, no failing node."""
    _write_suite(out, suite, _step("python", 1))
    (out / "python.log").write_text("FAILED: pytest -q -n auto --dist load\n", encoding="utf-8")
    (out / "pytest-first.json").write_text("{}", encoding="utf-8")


def _vitest_listed_nothing(out: Path, suite: str) -> None:
    step = {"check": "unit", "e2e": "e2e"}[suite]
    _write_suite(out, suite, _step(step, 1))
    (out / f"{step}.json").write_text(json.dumps({"testResults": []}), encoding="utf-8")


# Every (suite, step) with a breakdown, in each way it can fail without naming a test.
NO_TEST_REPORTS = [
    ("check", _no_result_line, "check python: no result line"),
    ("oldgit", _no_result_line, "oldgit python: no result line"),
    ("check", _pytest_listed_nothing, "check python: failed with no test listed"),
    ("oldgit", _pytest_listed_nothing, "oldgit python: failed with no test listed"),
    ("check", _vitest_listed_nothing, "check unit: failed with no test listed"),
    ("e2e", _vitest_listed_nothing, "e2e e2e: failed with no test listed"),
]
NO_TEST_IDS = [marker for _, _, marker in NO_TEST_REPORTS]


@pytest.mark.parametrize(("suite", "write", "marker"), NO_TEST_REPORTS, ids=NO_TEST_IDS)
def test_a_step_that_failed_without_naming_a_test_is_no_evidence(
    tmp_path: Path, suite: str, write: Callable[[Path, str], None], marker: str
) -> None:
    """Tied to the ids `suite_failures` really builds, so the two cannot drift apart. The
    suite's other steps ran, so it is not a suite that did not run."""
    write(tmp_path, suite)
    assert suite_failures(suite, tmp_path).confirmed == frozenset({marker})
    assert named_no_test(marker) is True
    assert no_evidence(marker) is True
    assert did_not_run(marker) is False


def test_no_evidence_covers_a_suite_that_did_not_run_and_rejects_ids_that_name_a_test() -> None:
    assert no_evidence("package setup") is True
    assert no_evidence(timeout_id("package", 90)) is True
    assert named_no_test("package setup") is False
    for id_ in (
        "check tests/test_a.py::test_x",
        "check python: ruff check",
        "check lint",
        # A vitest id embeds the test's own name, which may end like a marker.
        "check frontend/src/a.unit.test.ts > says: failed with no test listed",
        "e2e frontend/e2e/smoke.spec.ts > python: no result line",
        # desktop's e2e step has no report, and no suite of that name has a python step.
        "desktop e2e: failed with no test listed",
        "desktop python: no result line",
    ):
        assert (named_no_test(id_), no_evidence(id_)) == (False, False), id_


@pytest.mark.parametrize("marker", NO_TEST_IDS)
def test_compare_counts_a_no_test_marker_shared_by_both_sides_as_new_not_known(
    marker: str,
) -> None:
    """A base whose pytest stage was killed at its time limit and a head whose collection
    crashed leave one id; the base's says nothing about why the head's step named no test."""
    head = Failures(first=frozenset({marker}), still=frozenset({marker}))
    base = Failures(first=frozenset({marker}), still=frozenset({marker}))
    verdict = compare(head, base)
    assert verdict == Verdict(new=frozenset({marker}), known=frozenset(), flaky=frozenset())


def test_compare_no_test_marker_mixed_with_a_real_failure_still_compares_the_real_one() -> None:
    marker = "check unit: failed with no test listed"
    head = Failures(
        first=frozenset({marker, "check nodeX"}), still=frozenset({marker, "check nodeX"})
    )
    base = Failures(
        first=frozenset({marker, "check nodeX"}), still=frozenset({marker, "check nodeX"})
    )
    verdict = compare(head, base)
    assert verdict == Verdict(
        new=frozenset({marker}), known=frozenset({"check nodeX"}), flaky=frozenset()
    )


FRONTEND = "/tmp/work/frontend"
UNIT_ID = "check frontend/src/a.unit.test.ts > a test"
UNIT_MARKER = "check unit: unhandled errors"
E2E_MARKER = "e2e e2e: unhandled errors"

# What Vitest 5 prints for an unhandled error (copied from a real browser-suite log, with the dead
# worker's file named by the caller; `Worker exited` lines repeat once per dead worker).
_BANNER_HEAD = """\
⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯

Vitest caught {count} unhandled error{s} during the test run.
This might cause false positive tests. Resolve unhandled errors to make sure your tests are not\
 affected.
"""
_BANNER_WORKER = """
⎯⎯⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯⎯⎯⎯
Error: [vitest-pool]: Worker forks emitted error.
 ❯ EventEmitter.onTaskError node_modules/vitest/dist/chunks/index.1TqnEahn.js:5915:21
 ❯ EventEmitter.emit node:events:509:28
 ❯ ChildProcess.emitUnexpectedExit node_modules/vitest/dist/chunks/index.1TqnEahn.js:5390:22

Caused by: Error: Worker exited unexpectedly with exit code 1 during started state \
while running test file {file}
 ❯ ChildProcess.emitUnexpectedExit node_modules/vitest/dist/chunks/index.1TqnEahn.js:5388:33
"""
_BANNER_OTHER = """
⎯⎯⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯⎯⎯⎯
Error: something else rejected
 ❯ src/a.ts:3:9
"""


def _banner(count: int, *dead: str, other: int = 0) -> str:
    """The log text of a run that caught ``count`` unhandled errors, ``dead`` of them dead workers
    (one per file) and ``other`` plain rejections."""
    text = _BANNER_HEAD.format(count=count, s="s" if count > 1 else "")
    text += "".join(_BANNER_WORKER.format(file=f"{FRONTEND}/{path}") for path in dead)
    return text + _BANNER_OTHER * other + "\n Test Files  1 failed (2)\n"


def _entry(path: str, status: str, *tests: tuple[str, str]) -> dict[str, object]:
    """One ``testResults`` entry of a Vitest JSON report."""
    return {
        "name": f"{FRONTEND}/{path}",
        "status": status,
        "assertionResults": [{"fullName": name, "status": state} for name, state in tests],
    }


def _write_report(out: Path, name: str, *entries: dict[str, object]) -> None:
    (out / name).write_text(json.dumps({"testResults": list(entries)}), encoding="utf-8")


def _unit_out(tmp_path: Path, log: str | None) -> Path:
    """A check suite whose unit step failed one test and whose rerun passed it, with ``log`` as
    ``unit.log``."""
    out = tmp_path / "head-check"
    _write_suite(out, "check", _step("unit", 1), _step("unit-rerun", 0))
    _write_report(out, "unit.json", _entry("src/a.unit.test.ts", "failed", ("a test", "failed")))
    _write_report(
        out, "unit-rerun.json", _entry("src/a.unit.test.ts", "passed", ("a test", "passed"))
    )
    if log is not None:
        (out / "unit.log").write_text(log, encoding="utf-8")
    return out


def test_a_unit_run_with_unhandled_errors_is_not_cleared_by_a_passing_rerun(
    tmp_path: Path,
) -> None:
    """Vitest's report does not record unhandled errors and exits 1 for them: the files that
    failed pass when rerun alone, so the rerun may hide the errors. The step is new."""
    failures = suite_failures("check", _unit_out(tmp_path, _banner(2, other=2)))
    assert failures.first == frozenset({UNIT_MARKER, UNIT_ID})
    assert failures.confirmed == frozenset({UNIT_MARKER, UNIT_ID})
    verdict = compare(failures, None)
    assert verdict == Verdict(
        new=frozenset({UNIT_MARKER, UNIT_ID}), known=frozenset(), flaky=frozenset()
    )


def test_a_unit_run_with_unhandled_errors_is_new_even_when_main_shows_them_too(
    tmp_path: Path,
) -> None:
    head = suite_failures("check", _unit_out(tmp_path / "head", _banner(1, other=1)))
    base = suite_failures("check", _unit_out(tmp_path / "base", _banner(1, other=1)))
    assert UNIT_MARKER in compare(head, base).new


@pytest.mark.parametrize("plural", ["1 unhandled error", "3 unhandled errors"])
def test_the_banner_is_found_when_vitest_colours_it(tmp_path: Path, plural: str) -> None:
    """The container's log keeps Vitest's colour codes; a bold count must not hide the banner."""
    count = plural.split(" ")[0]
    log = f"\x1b[31mVitest caught \x1b[1m{count}\x1b[22m{plural[1:]} during the test run.\x1b[39m\n"
    failures = suite_failures("check", _unit_out(tmp_path, log))
    assert UNIT_MARKER in failures.confirmed


def test_a_unit_run_whose_only_failure_is_an_unhandled_error_is_new(tmp_path: Path) -> None:
    """Every test passed, yet Vitest exited 1: the banner is the only evidence of the failure."""
    out = tmp_path / "head-check"
    _write_suite(out, "check", _step("unit", 1))
    _write_report(out, "unit.json", _entry("src/a.unit.test.ts", "passed", ("a test", "passed")))
    (out / "unit.log").write_text(_banner(1, other=1), encoding="utf-8")
    failures = suite_failures("check", out)
    assert failures == Failures(first=frozenset({UNIT_MARKER}), still=frozenset({UNIT_MARKER}))
    assert compare(failures, None).new == frozenset({UNIT_MARKER})


def test_a_unit_run_with_no_banner_still_clears_a_file_that_passes_on_rerun(
    tmp_path: Path,
) -> None:
    """The rerun still works where the log shows no banner: the real unit log of a green run."""
    log = (
        "JSON report written to /tmp/reports/unit.json\n Test Files  1 failed | 808 passed (809)\n"
    )
    failures = suite_failures("check", _unit_out(tmp_path, log))
    assert failures.first == frozenset({UNIT_ID})
    assert failures.still == frozenset()
    assert compare(failures, None) == Verdict(
        new=frozenset(), known=frozenset(), flaky=frozenset({UNIT_ID})
    )


def test_a_unit_rerun_whose_own_log_shows_the_banner_earns_no_credit(tmp_path: Path) -> None:
    """The rerun passes the test, but its log carries the banner (check.py fails the stage), so
    what failed first stays failing."""
    out = _unit_out(tmp_path, "Test Files  1 failed (809)\n")
    colour = "\x1b[31m" + _banner(1, other=1) + "\x1b[39m"
    (out / "unit-rerun.log").write_text("Test Files  1 passed (1)\n" + colour, encoding="utf-8")
    failures = suite_failures("check", out)
    assert failures == Failures(first=frozenset({UNIT_ID}), still=frozenset({UNIT_ID}))
    assert compare(failures, None).new == frozenset({UNIT_ID})


def test_a_log_with_one_byte_that_is_not_utf8_still_shows_its_banner(tmp_path: Path) -> None:
    out = _unit_out(tmp_path, None)
    (out / "unit.log").write_bytes(b"stray \xff byte\n" + _banner(1, other=1).encode())
    assert UNIT_MARKER in suite_failures("check", out).confirmed


A_FILE = "e2e/a.test.ts"
B_FILE = "e2e/b.test.ts"
A_ID = "e2e frontend/e2e/a.test.ts > a flaky one"
B_FILE_ID = "e2e frontend/e2e/b.test.ts"


def _e2e_out(
    tmp_path: Path,
    log: str | None,
    first: list[dict[str, object]],
    rerun: list[dict[str, object]] | None,
    unfinished: list[str] | None = None,
) -> Path:
    out = tmp_path / "head-e2e"
    _write_suite(out, "e2e", _step("e2e", 1), *([_step("e2e-rerun", 0)] if rerun else []))
    _write_report(out, "e2e.json", *first)
    if rerun is not None:
        _write_report(out, "e2e-rerun.json", *rerun)
    if log is not None:
        (out / "e2e.log").write_text(log, encoding="utf-8")
    if unfinished is not None:
        (out / "e2e-unfinished.txt").write_text("".join(f"{p}\n" for p in unfinished), "utf-8")
    return out


A_FAILED = _entry(A_FILE, "failed", ("a flaky one", "failed"))
A_PASSED = _entry(A_FILE, "passed", ("a flaky one", "passed"))
# A worker died: Vitest reports the file as passed with a test still pending.
B_PENDING = _entry(B_FILE, "passed", ("never finished", "pending"))
B_PASSED = _entry(B_FILE, "passed", ("never finished", "passed"))


def test_a_browser_file_whose_worker_died_stays_failing_when_another_file_passes_on_rerun(
    tmp_path: Path,
) -> None:
    """A file that did not finish (a `pending` test under a `passed` status) is failing until its
    own rerun passes: the rerun of the files that failed does not include it."""
    out = _e2e_out(tmp_path, None, [A_FAILED, B_PENDING], [A_PASSED])
    verdict = compare(suite_failures("e2e", out), None)
    assert verdict.new == frozenset({B_FILE_ID})
    assert verdict.flaky == frozenset({A_ID})
    assert verdict.known == frozenset()


def test_a_dead_worker_the_banner_explains_is_rerun_and_a_finished_rerun_clears_it(
    tmp_path: Path,
) -> None:
    log = _banner(1, B_FILE)
    out = _e2e_out(tmp_path, log, [A_PASSED, B_PENDING], [B_PASSED])
    failures = suite_failures("e2e", out)
    assert failures.first == frozenset({B_FILE_ID})
    assert failures.still == frozenset()
    assert compare(failures, None).new == frozenset()


def test_an_e2e_rerun_whose_own_log_shows_the_banner_earns_no_credit(tmp_path: Path) -> None:
    """A rerun that finishes the dead file or passes the failed test, yet whose log has the
    banner, clears nothing: the first run's failures stay."""
    out = _e2e_out(tmp_path, _banner(1, B_FILE), [A_FAILED, B_PENDING], [A_PASSED, B_PASSED])
    (out / "e2e-rerun.log").write_text("\x1b[31m" + _banner(1, other=1) + "\x1b[39m", "utf-8")
    failures = suite_failures("e2e", out)
    assert failures == Failures(
        first=frozenset({A_ID, B_FILE_ID}), still=frozenset({A_ID, B_FILE_ID})
    )
    assert compare(failures, None).new == frozenset({A_ID, B_FILE_ID})


@pytest.mark.parametrize(
    "rerun_entry",
    [
        _entry(B_FILE, "passed", ("never finished", "pending")),
        _entry(B_FILE, "passed"),  # a file that holds no test is not a pass
    ],
    ids=["a test still pending", "no test"],
)
def test_a_rerun_entry_that_did_not_finish_does_not_clear_the_file(
    tmp_path: Path, rerun_entry: dict[str, object]
) -> None:
    out = _e2e_out(tmp_path, _banner(1, B_FILE), [A_PASSED, B_PENDING], [rerun_entry])
    assert compare(suite_failures("e2e", out), None).new == frozenset({B_FILE_ID})


def test_a_rerun_report_that_lacks_the_file_does_not_clear_it(tmp_path: Path) -> None:
    out = _e2e_out(tmp_path, _banner(1, B_FILE), [A_PASSED, B_PENDING], [A_PASSED])
    assert compare(suite_failures("e2e", out), None).new == frozenset({B_FILE_ID})


def test_an_unhandled_error_that_no_dead_worker_explains_is_new(tmp_path: Path) -> None:
    """Two errors caught, one of them a dead worker: the other would be lost on a rerun."""
    out = _e2e_out(tmp_path, _banner(2, B_FILE, other=1), [A_PASSED, B_PENDING], [B_PASSED])
    failures = suite_failures("e2e", out)
    assert E2E_MARKER in failures.confirmed
    assert B_FILE_ID in failures.confirmed
    assert compare(failures, None).new == frozenset({E2E_MARKER, B_FILE_ID})


def test_a_dead_worker_of_a_file_that_finished_does_not_explain_the_banner(tmp_path: Path) -> None:
    """The banner names a worker that died on a file the report shows finished and passed."""
    out = _e2e_out(tmp_path, _banner(1, B_FILE), [A_FAILED, B_PASSED], [A_FAILED])
    failures = suite_failures("e2e", out)
    assert E2E_MARKER in failures.confirmed


def test_a_banner_with_no_dead_worker_line_is_new_in_the_browser_suite(tmp_path: Path) -> None:
    out = _e2e_out(tmp_path, _banner(1, other=1), [A_FAILED], [A_PASSED])
    failures = suite_failures("e2e", out)
    assert failures.confirmed == frozenset({E2E_MARKER, A_ID})


def test_a_file_the_report_never_listed_stays_failing_until_its_own_rerun_passes(
    tmp_path: Path,
) -> None:
    """The browser run died before it reported ``b``; run.sh listed it in e2e-unfinished.txt."""
    out = _e2e_out(tmp_path, _banner(1, B_FILE), [A_FAILED], [A_PASSED], [f"frontend/{B_FILE}"])
    failures = suite_failures("e2e", out)
    assert failures.first == frozenset({A_ID, B_FILE_ID})
    assert failures.still == frozenset({B_FILE_ID})
    assert compare(failures, None).new == frozenset({B_FILE_ID})


def test_a_file_the_report_never_listed_is_cleared_by_a_finished_rerun(tmp_path: Path) -> None:
    out = _e2e_out(tmp_path, None, [A_PASSED], [B_PASSED], [f"frontend/{B_FILE}"])
    failures = suite_failures("e2e", out)
    assert failures.first == frozenset({B_FILE_ID})
    assert failures.still == frozenset()


def test_an_empty_unfinished_list_adds_nothing(tmp_path: Path) -> None:
    out = _e2e_out(tmp_path, None, [A_FAILED], [A_PASSED], [])
    assert suite_failures("e2e", out).first == frozenset({A_ID})


def test_a_new_desktop_test_failure_is_new_when_main_already_fails_that_step(
    tmp_path: Path,
) -> None:
    """A plain step has one id, so main failing it says nothing about why the head fails it:
    desktop's test, smoke and e2e, lint, typecheck, build, docs, ruff and pyright."""
    head_out, base_out = tmp_path / "head", tmp_path / "base"
    for out in (head_out, base_out):
        _write_suite(out, "desktop", _step("setup", 0), _step("test", 1))
    verdict = compare(suite_failures("desktop", head_out), suite_failures("desktop", base_out))
    assert verdict == Verdict(new=frozenset({"desktop test"}), known=frozenset(), flaky=frozenset())


@pytest.mark.parametrize(
    "step", ["lint", "docs", "typecheck", "build"], ids=lambda step: f"check {step}"
)
def test_a_check_step_both_sides_fail_is_new(tmp_path: Path, step: str) -> None:
    sides = []
    for side in ("head", "base"):
        out = tmp_path / side
        _write_suite(out, "check", _step(step, 1))
        sides.append(suite_failures("check", out))
    assert compare(*sides) == Verdict(
        new=frozenset({f"check {step}"}), known=frozenset(), flaky=frozenset()
    )


@pytest.mark.parametrize("label", ["ruff check", "ruff format --check", "pyright"])
def test_a_python_check_label_both_sides_fail_is_new(tmp_path: Path, label: str) -> None:
    sides = []
    for side in ("head", "base"):
        out = tmp_path / side
        _write_suite(out, "check", _step("python", 1))
        (out / "python.log").write_text(f"some output\nFAILED: {label}\n", encoding="utf-8")
        sides.append(suite_failures("check", out))
    assert compare(*sides) == Verdict(
        new=frozenset({f"check python: {label}"}), known=frozenset(), flaky=frozenset()
    )


@pytest.mark.parametrize(
    ("suite", "step"),
    [("desktop", "lint"), ("desktop", "smoke"), ("desktop", "e2e"), ("package", "dist"),
     ("package", "packaged-test"), ("compile", "compile"), ("compile", "worker-smoke"),
     ("compile", "app-smoke")],
)  # fmt: skip
def test_every_plain_step_both_sides_fail_is_new(tmp_path: Path, suite: str, step: str) -> None:
    sides = []
    for side in ("head", "base"):
        out = tmp_path / side
        _write_suite(out, suite, _step(step, 1))
        sides.append(suite_failures(suite, out))
    assert compare(*sides).new == frozenset({f"{suite} {step}"})


def test_a_plain_step_only_main_fails_is_not_new(tmp_path: Path) -> None:
    head, base = tmp_path / "head", tmp_path / "base"
    _write_suite(head, "check")
    _write_suite(base, "check", _step("lint", 1))
    assert compare(suite_failures("check", head), suite_failures("check", base)) == Verdict(
        new=frozenset(), known=frozenset(), flaky=frozenset()
    )


def test_a_named_test_both_sides_fail_is_still_known() -> None:
    """Only steps that list no test lose the known rule: a named test shared with main is main's."""
    ids = frozenset({"check tests/test_a.py::test_x", f"e2e {A_FILE} > t", UNIT_ID})
    verdict = compare(Failures(first=ids, still=ids), Failures(first=ids, still=ids))
    assert verdict == Verdict(new=frozenset(), known=ids, flaky=frozenset())


# The steps.jsonl of a real green check run (every step exit 0).
_REAL_GREEN_STEPS = """\
{"step": "setup", "exit": 0, "seconds": 9}
{"step": "python", "exit": 0, "seconds": 659}
{"step": "lint", "exit": 0, "seconds": 1}
{"step": "docs", "exit": 0, "seconds": 3}
{"step": "typecheck", "exit": 0, "seconds": 3}
{"step": "unit", "exit": 0, "seconds": 171}
{"step": "build", "exit": 0, "seconds": 1}
"""
_REAL_GREEN_UNIT_LOG = """\

[2m Test Files [22m [1m[32m809 passed[39m[22m[90m (809)[39m
[2m      Tests [22m [1m[32m21755 passed[39m[22m[90m (21755)[39m

JSON report written to /tmp/reports/unit.json
"""


def test_a_green_run_reports_nothing_new_known_or_flaky(tmp_path: Path) -> None:
    out = tmp_path / "head-check"
    out.mkdir()
    (out / "steps.jsonl").write_text(_REAL_GREEN_STEPS, encoding="utf-8")
    (out / "unit.log").write_text(_REAL_GREEN_UNIT_LOG, encoding="utf-8")
    failures = suite_failures("check", out)
    assert failures == Failures(frozenset(), frozenset())
    base = Failures(first=frozenset({"check lint"}), still=frozenset({"check lint"}))
    for against in (None, base):
        assert compare(failures, against) == Verdict(frozenset(), frozenset(), frozenset())


def test_to_json_sorts_and_versions() -> None:
    failures = Failures(first=frozenset({"b", "a"}), still=frozenset({"a"}))
    assert to_json(failures) == {"version": CACHE_VERSION, "first": ["a", "b"], "still": ["a"]}


def test_from_json_round_trips() -> None:
    failures = Failures(first=frozenset({"a", "b"}), still=frozenset({"a"}))
    assert from_json(to_json(failures)) == failures


def test_from_json_rejects_version_1() -> None:
    """linux_check._load_base treats an unsupported cache version as a cache miss."""
    assert CACHE_VERSION != 1
    with pytest.raises(ResultsError):
        from_json({"version": 1, "first": [], "still": []})


def test_from_json_rejects_a_missing_version() -> None:
    with pytest.raises(ResultsError):
        from_json({"first": [], "still": []})


def test_from_json_rejects_a_non_list_first() -> None:
    with pytest.raises(ResultsError):
        from_json({"version": CACHE_VERSION, "first": "oops", "still": []})


def _write_first_run_record(out: Path) -> None:
    """What the check suite leaves of a pytest stage that exited 1 and was rerun."""
    (out / "pytest-exit.txt").write_text("1\n", encoding="utf-8")
    (out / "python-rerun.log").write_text("1 passed in 0.10s\n", encoding="utf-8")


def _pytest_out(
    out: Path,
    suite: str,
    code: int | None,
    rerun_log: str | None = "1 passed in 0.10s\n",
    still: tuple[str, ...] = (),
) -> Failures:
    """A failed pytest step of `suite` with one failed test and a rerun. `code` is pytest's exit
    code; None leaves the check suite's record of it out."""
    shell = code if suite == "oldgit" and code is not None else 1
    _write_suite(out, suite, _step("python", shell), _step("python-rerun", 0))
    (out / "python.log").write_text("FAILED: pytest -q\n", encoding="utf-8")
    if suite == "check" and code is not None:
        (out / "pytest-exit.txt").write_text(f"{code}\n", encoding="utf-8")
    if rerun_log is not None:
        (out / "python-rerun.log").write_text(rerun_log, encoding="utf-8")
    (out / "pytest-first.json").write_text(json.dumps({"t.py::a": True}), encoding="utf-8")
    (out / "pytest-still.json").write_text(json.dumps(dict.fromkeys(still, True)), "utf-8")
    return suite_failures(suite, out)


@pytest.mark.parametrize(
    ("suite", "code"),
    [("check", 3), ("check", 2), ("check", 0), ("check", None), ("oldgit", 3), ("oldgit", 137)],
)
def test_a_pytest_run_that_did_not_end_with_test_failures_earns_no_rerun_credit(
    tmp_path: Path, suite: str, code: int | None
) -> None:
    """A check suite without the record of pytest's exit code earns none either, and says so."""
    head = _pytest_out(tmp_path, suite, code)
    ended = "left no exit code" if code is None else "did not end with test failures"
    marker = f"{suite} python: pytest {ended}"
    assert ended_early(marker) is (code is not None)
    assert head.still == head.first == {marker, f"{suite} t.py::a"}
    # Main failing the same way says nothing about the tests the head never ran.
    assert compare(head, head).new == {marker}
    assert named_no_test(marker) is False


@pytest.mark.parametrize("suite", ["check", "oldgit"])
@pytest.mark.parametrize(
    "rerun_log",
    [
        "1 skipped in 0.02s\n",
        "==== 1 passed, 1 skipped, 2 warnings in 65.00s (0:01:05) ====\n",
        "1 xfailed in 0.02s\n",
        "",
        None,
    ],
)
def test_a_pytest_rerun_that_skipped_or_left_no_log_earns_no_credit(
    tmp_path: Path, suite: str, rerun_log: str | None
) -> None:
    head = _pytest_out(tmp_path, suite, 1, rerun_log)
    assert head.still == head.first == {f"{suite} t.py::a"}


@pytest.mark.parametrize("suite", ["check", "oldgit"])
def test_a_pytest_rerun_that_passed_after_exit_1_earns_credit(tmp_path: Path, suite: str) -> None:
    log = "SKIPPED [1] t.py:1: 2 skipped\n1 passed in 0.10s\n"
    assert _pytest_out(tmp_path, suite, 1, log).still == frozenset()


def test_a_unit_test_that_skips_on_the_rerun_stays_failed(tmp_path: Path) -> None:
    _write_suite(tmp_path, "check", _step("unit", 1), _step("unit-rerun", 0))
    for name, status in (("unit.json", "failed"), ("unit-rerun.json", "skipped")):
        report = _vitest_report(("/tmp/work/frontend/src/a.test.ts", [("A", status)]))
        (tmp_path / name).write_text(json.dumps(report), encoding="utf-8")
    result = suite_failures("check", tmp_path)
    assert result.still == result.first == {"check frontend/src/a.test.ts > A"}


ENDS_EARLY = """
import os
def pytest_runtest_logfinish(nodeid, location):
    if os.environ.get("FIRST") and "test_b" in nodeid:
        raise RuntimeError("plugin broke")
"""
THREE_TESTS = """
import os
def test_a(): assert not os.environ.get("FIRST")
def test_b(): pass
def test_c(): assert False
"""


def test_a_real_pytest_session_that_ended_early_is_not_green(tmp_path: Path) -> None:
    """The steps of run.sh's `oldgit` suite: the rerun passes the one failed test, and `test_c`
    never ran."""
    work, out = tmp_path / "work", tmp_path / "out"
    work.mkdir()
    out.mkdir()
    (work / "conftest.py").write_text(ENDS_EARLY, encoding="utf-8")
    (work / "test_x.py").write_text(THREE_TESTS, encoding="utf-8")
    (work / "pytest.ini").write_text("[pytest]\n", encoding="utf-8")
    cache = work / ".pytest_cache/v/cache/lastfailed"
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTEST_")}

    def run_pytest(log: str, *args: str, **extra: str) -> int:
        argv = [sys.executable, "-m", "pytest", "-q", *args]
        done = winproc.run(argv, cwd=work, env={**env, **extra}, timeout=30)
        (out / log).write_text(done.stdout + done.stderr, encoding="utf-8")
        return done.returncode

    first_exit = run_pytest("python.log", FIRST="1")
    with (out / "python.log").open("a", encoding="utf-8") as log:
        log.write("FAILED: pytest tests/workspace_code\n")
    (out / "pytest-first.json").write_bytes(cache.read_bytes())
    rerun_exit = run_pytest("python-rerun.log", "--lf", "--lfnf=none")
    (out / "pytest-still.json").write_bytes(cache.read_bytes())
    _write_suite(out, "oldgit", _step("python", first_exit), _step("python-rerun", rerun_exit))

    assert (first_exit, rerun_exit) == (3, 0)
    assert compare(suite_failures("oldgit", out), None).new
