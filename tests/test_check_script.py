"""The check runner keeps every stage and joins shared-port work before e2e."""

from __future__ import annotations

import ast
import contextlib
import io
import itertools
import json
import os
import re
import signal
import sys
import threading
import time
from collections.abc import Iterator
from concurrent.futures import Future
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest

from viki_agent import winproc

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "scripts"))

import check  # noqa: E402
import linux_results  # noqa: E402

HANG_GUARD_S = 30  # a process starts slowly under a parallel run's load
NPM = "test-npm"
PYTEST_COMMAND = [
    "pytest",
    *("-q", "-n", "auto", "--maxprocesses", "12", "--dist", "load"),
    "--junitxml=.check/pytest.xml",
]
PYTEST_RERUN = ["pytest", "-q", "--lf", "--lfnf=none"]
PY_COMMANDS = [
    ["ruff", "check", "src", "tests", "scripts"],
    ["ruff", "format", "--check", "src", "tests", "scripts"],
    ["pyright", "--pythonplatform", "Windows"],
    ["pyright", "-p", "pyright-posix.json", "--pythonplatform", "Linux"],
    ["pyright", "-p", "pyright-posix.json", "--pythonplatform", "Darwin"],
    PYTEST_COMMAND,
]
FE_COMMANDS = [
    [NPM, "run", stage]
    for stage in ("lint", "typecheck", "test:docs", "check:docs", "test", "build", "e2e")
]
DESKTOP_COMMANDS = [[NPM, "run", stage] for stage in ("lint", "test")]


def _unit_command(report: Path) -> list[str]:
    return [
        NPM,
        *("run", "test", "--", "--reporter=default", "--reporter=json"),
        f"--outputFile={report}",
    ]


def _e2e_command(report: Path) -> list[str]:
    return [
        NPM,
        *("run", "e2e", "--", "--reporter=default", "--reporter=json"),
        f"--outputFile={report}",
    ]


@pytest.fixture(autouse=True)
def _isolated_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Logs go to a private folder, not the repo's .check; the environment's pytest options (the
    # lead's runs set some) must not change the command main builds; no rerun may read the repo's
    # own pytest cache.
    monkeypatch.setattr(check, "CHECK_DIR", tmp_path / ".check")
    monkeypatch.setattr(check, "_log_numbers", itertools.count(1))
    monkeypatch.setattr(check, "PYTEST_LASTFAILED", tmp_path / "lastfailed")
    monkeypatch.setattr(check, "_rerun", True)
    monkeypatch.delenv("PYTEST_ADDOPTS", raising=False)
    # The private-word list is present unless a test says otherwise: no `[NOT RUN]` line.
    words = tmp_path / ".private-words.json"
    words.write_text('{"replace": {"made-up-word": "placeholder"}}', encoding="utf-8")
    monkeypatch.setattr(check, "_private_words_file", lambda: words)
    monkeypatch.setattr(check, "DESKTOP_MODULES", tmp_path)  # there, as after `npm ci`
    FE_COMMANDS[4] = _unit_command(tmp_path / ".check" / "unit.json")
    FE_COMMANDS[6] = _e2e_command(tmp_path / ".check" / "e2e.json")


def _fake_runs(monkeypatch: pytest.MonkeyPatch, run) -> None:
    """Stages run through `run(cmd, cwd) -> bool`: exit 0 when it passes, 1 when it fails."""

    def run_code(
        cmd: list[str],
        cwd: Path,
        watch_disk: bool | None = None,
        env: dict[str, str] | None = None,
    ) -> int | None:
        passed = run(cmd, cwd)
        _rerun_leaves(cmd)
        return 0 if passed else 1

    monkeypatch.setattr(check, "_run_code", run_code)


def _rerun_leaves(cmd: list[str]) -> None:
    """The log and the emptied failed list that a real passing pytest rerun leaves."""
    if cmd[:3] == PYTEST_RERUN[:3]:
        check._log_path(cmd).write_text("1 passed in 0.10s\n", encoding="utf-8")
        check.PYTEST_LASTFAILED.write_text("{}", encoding="utf-8")


def _python(code: str) -> list[str]:
    return [sys.executable, "-c", code]


@pytest.mark.parametrize(
    ("args", "python", "frontend"),
    [
        ([], True, True),
        (["--py"], True, False),
        (["--fe"], False, True),
        (["--py", "--fe"], True, True),
        (["--parallel", "--py"], True, False),
        (["--parallel", "--fe"], False, True),
    ],
)
def test_serial_selection_preserves_exact_commands_and_order(
    args: list[str], python: bool, frontend: bool, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    calls: list[tuple[list[str], Path]] = []
    monkeypatch.setattr(sys, "argv", ["check.py", *args])
    npm = Mock(return_value=NPM)
    monkeypatch.setattr(check.shutil, "which", npm)
    # Serial mode starts no lane worker; only the Python lane's four overlapped stages use a pool.
    executor = Mock(side_effect=check.ThreadPoolExecutor)
    monkeypatch.setattr(check, "ThreadPoolExecutor", executor)

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        return True

    _fake_runs(monkeypatch, run)
    assert check.main() == 0
    # The Python lane's last four stages overlap, so their start order is not fixed.
    python_calls = [cmd for cmd, cwd in calls if cwd == check.REPO]
    assert python_calls[:2] == (PY_COMMANDS[:2] if python else [])
    assert sorted(python_calls[2:]) == (sorted(PY_COMMANDS[2:]) if python else [])
    assert calls[len(python_calls) :] == [
        (cmd, check.FRONTEND) for cmd in FE_COMMANDS if frontend
    ] + [(cmd, check.DESKTOP) for cmd in DESKTOP_COMMANDS if frontend]
    assert capsys.readouterr().out.endswith("All checks passed.\n")
    assert executor.call_args_list == ([call(max_workers=4)] if python else [])
    if frontend:
        npm.assert_called_once_with("npm")
    else:
        npm.assert_not_called()


@pytest.mark.parametrize("parallel", [False, True])
def test_stage_failures_aggregate_without_skipping_checks(
    parallel: bool, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    calls: list[tuple[list[str], Path]] = []
    argv = ["check.py", "--no-rerun", *(["--parallel"] if parallel else [])]
    monkeypatch.setattr(sys, "argv", argv)
    monkeypatch.setattr(check.shutil, "which", Mock(return_value=NPM))

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        return False

    _fake_runs(monkeypatch, run)
    assert check.main() == 1
    assert sorted(cmd for cmd, cwd in calls if cwd == check.REPO) == sorted(PY_COMMANDS)
    assert [cmd for cmd, cwd in calls if cwd == check.FRONTEND] == FE_COMMANDS
    assert [cmd for cmd, cwd in calls if cwd == check.DESKTOP] == DESKTOP_COMMANDS
    fe_labels = [f"npm run {cmd[2]}" for cmd in FE_COMMANDS]
    desktop_labels = [f"desktop npm run {cmd[-1]}" for cmd in DESKTOP_COMMANDS]
    # Serial runs desktop after all of FE_COMMANDS (e2e included). Parallel runs desktop inside
    # the frontend worker, after FE_COMMANDS[:-1] but before the e2e join, so e2e is last there.
    ordered_labels = (
        fe_labels[:-1] + desktop_labels + fe_labels[-1:] if parallel else fe_labels + desktop_labels
    )
    failures = [" ".join(cmd) for cmd in PY_COMMANDS] + ordered_labels
    assert capsys.readouterr().out.splitlines() == ["", "FAILED: " + ", ".join(failures)]


@pytest.mark.parametrize("args", [[], ["--parallel"], ["--fe"], ["--parallel", "--fe"]])
def test_missing_npm_is_one_failure_and_python_still_runs(
    args: list[str], monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    calls: list[tuple[list[str], Path]] = []
    monkeypatch.setattr(sys, "argv", ["check.py", *args])
    npm = Mock(return_value=None)
    monkeypatch.setattr(check.shutil, "which", npm)

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        return True

    _fake_runs(monkeypatch, run)
    assert check.main() == 1
    assert sorted(cmd for cmd, cwd in calls) == ([] if "--fe" in args else sorted(PY_COMMANDS))
    assert capsys.readouterr().out.endswith("FAILED: npm not found\n")
    npm.assert_called_once_with("npm")


@pytest.mark.parametrize("args", [["--parallel"], ["--parallel", "--py", "--fe"]])
def test_parallel_lanes_overlap_and_join_before_e2e(
    args: list[str], monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setattr(sys, "argv", ["check.py", *args])
    monkeypatch.setattr(check.shutil, "which", Mock(return_value=NPM))
    overlap = threading.Barrier(2)
    joining = threading.Event()
    python_done = threading.Event()
    frontend_done = threading.Event()
    calls: list[tuple[list[str], Path]] = []
    original_result = Future.result

    def result(self, timeout=None):
        # Only the runner's own join counts: the Python lane also waits on its overlapped stages.
        if threading.current_thread() is threading.main_thread():
            joining.set()
        return original_result(self, timeout)

    monkeypatch.setattr(Future, "result", result)

    # FE_COMMANDS and DESKTOP_COMMANDS share stage names ("lint", "test" both run via npm in each),
    # so their command lists are value-equal; every comparison below pairs cmd with cwd to tell
    # a frontend stage from a desktop one.
    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        if (cmd, cwd) in ((PY_COMMANDS[0], check.REPO), (FE_COMMANDS[0], check.FRONTEND)):
            overlap.wait(HANG_GUARD_S)
        if (cmd, cwd) == (PY_COMMANDS[-1], check.REPO):
            assert frontend_done.wait(HANG_GUARD_S)
            # Hold Python until the runner joins; starting e2e before that must fail.
            assert joining.wait(HANG_GUARD_S)
            python_done.set()
        elif (cmd, cwd) == (DESKTOP_COMMANDS[-1], check.DESKTOP):
            # The frontend worker's last step: FE_COMMANDS[:-1] then desktop, before the e2e join.
            frontend_done.set()
        elif (cmd, cwd) == (FE_COMMANDS[-1], check.FRONTEND):
            try:
                assert python_done.is_set() and frontend_done.is_set()
            finally:
                joining.set()  # release workers even if the barrier is broken by a mutant
        return True

    _fake_runs(monkeypatch, run)
    assert check.main() == 0
    assert sorted(cmd for cmd, cwd in calls if cwd == check.REPO) == sorted(PY_COMMANDS)
    assert [cmd for cmd, cwd in calls if cwd == check.FRONTEND] == FE_COMMANDS
    assert [cmd for cmd, cwd in calls if cwd == check.DESKTOP] == DESKTOP_COMMANDS
    assert calls[-1] == (FE_COMMANDS[-1], check.FRONTEND)
    # Desktop runs inside the frontend worker: after FE_COMMANDS[:-1], before the e2e join.
    assert (
        calls.index((FE_COMMANDS[-2], check.FRONTEND))
        < calls.index((DESKTOP_COMMANDS[0], check.DESKTOP))
        < calls.index((FE_COMMANDS[-1], check.FRONTEND))
    )
    assert capsys.readouterr().out.endswith("All checks passed.\n")


@pytest.mark.parametrize("failure", ["interrupt", "launch"])
def test_abnormal_exit_stops_new_parallel_stages(
    failure: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(check, "_running", set())
    monkeypatch.setattr(sys, "argv", ["check.py", "--parallel"])
    monkeypatch.setattr(check.shutil, "which", Mock(return_value=NPM))
    python_started = threading.Event()
    frontend_started = threading.Event()
    release = threading.Event()
    calls: list[tuple[list[str], Path]] = []
    registered: list[Mock] = []
    killed: list[object] = []
    monkeypatch.setattr(check, "_kill_tree", killed.append)
    original_shutdown = check.ThreadPoolExecutor.shutdown

    def shutdown(self, *args, **kwargs):
        release.set()  # let current stages end only after the runner begins cleanup
        return original_shutdown(self, *args, **kwargs)

    monkeypatch.setattr(check.ThreadPoolExecutor, "shutdown", shutdown)

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        # Stands in for a real check._run_code, which would still have this stage in _running:
        # main's abnormal-exit cleanup must find and kill it before the pool joins.
        stage = Mock() if cmd in (PY_COMMANDS[0], FE_COMMANDS[0]) else None
        if stage is not None:
            registered.append(stage)
            check._running.add(stage)
        if cmd == PY_COMMANDS[0]:
            python_started.set()
            assert frontend_started.wait(HANG_GUARD_S)
            if failure == "launch":
                raise OSError("test launch failure")
        elif cmd == FE_COMMANDS[0]:
            frontend_started.set()
        assert release.wait(HANG_GUARD_S)
        if stage is not None:
            check._running.discard(stage)
        return True

    def interrupt(self, timeout=None):
        assert python_started.wait(HANG_GUARD_S)
        assert frontend_started.wait(HANG_GUARD_S)
        raise KeyboardInterrupt

    _fake_runs(monkeypatch, run)
    if failure == "interrupt":
        monkeypatch.setattr(Future, "result", interrupt)
    with pytest.raises(KeyboardInterrupt if failure == "interrupt" else OSError):
        check.main()
    assert [cmd for cmd, cwd in calls if cwd == check.REPO] == PY_COMMANDS[:1]
    assert [cmd for cmd, cwd in calls if cwd == check.FRONTEND] == FE_COMMANDS[:1]
    assert len(registered) == 2
    assert set(killed) == set(registered)


def test_python_lane_runs_ruff_in_turn_then_the_other_four_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[str, int]] = []
    overlap = threading.Barrier(4)
    finished = [threading.Event() for _ in PY_COMMANDS]

    def run(cmd: list[str], cwd: Path) -> bool:
        index = PY_COMMANDS.index(cmd)
        events.append(("start", index))
        if index >= 2:
            overlap.wait(HANG_GUARD_S)  # all four stages are running together, or this times out
            if index < len(PY_COMMANDS) - 1:
                # Finish in reverse order, so the reported order cannot be the finishing order.
                assert finished[index + 1].wait(HANG_GUARD_S)
        events.append(("end", index))
        finished[index].set()
        return False

    _fake_runs(monkeypatch, run)
    assert check._python_lane() == [" ".join(cmd) for cmd in PY_COMMANDS]
    assert events[:4] == [("start", 0), ("end", 0), ("start", 1), ("end", 1)]
    assert [index for kind, index in events[4:] if kind == "end"] == [5, 4, 3, 2]


def test_pytest_writes_junit_and_adds_no_basetemp(monkeypatch: pytest.MonkeyPatch) -> None:
    cmd, label = check._python_commands()[-1]
    assert cmd == PYTEST_COMMAND
    assert label.startswith("pytest ")  # scripts/linux_results.py reads a pytest label by prefix
    assert check.PY_CHECKS[-1] == PYTEST_COMMAND[:-1]
    monkeypatch.setenv("PYTEST_ADDOPTS", "-rfEsp --basetemp=C:/work/pt")  # theirs, not ours
    assert check._python_commands()[-1][0] == PYTEST_COMMAND


@pytest.mark.parametrize(("exit_code", "label"), [(0, "PASS"), (3, "FAIL")])
def test_run_tees_output_to_the_console_and_a_log_and_reports_the_result(
    exit_code: int, label: str, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setattr(check, "_running", set())
    original_wait = check._wait

    def wait(*args):
        # Pins that _run_code keeps the stage in _running while it waits: a mutant that deletes
        # _running.add(process) would otherwise pass every test here, and main's --parallel
        # cleanup would then kill nothing on an abnormal exit.
        assert len(check._running) == 1
        return original_wait(*args)

    monkeypatch.setattr(check, "_wait", wait)
    code = "import sys; print('to stdout'); print('to stderr', file=sys.stderr); sys.exit({})"
    cmd = _python(code.format(exit_code))
    assert check._run_code(cmd, check.REPO) == exit_code
    [log] = check.CHECK_DIR.glob("01-*.log")
    assert sorted(log.read_text(encoding="utf-8").splitlines()) == ["to stderr", "to stdout"]
    lines = capsys.readouterr().out.splitlines()
    assert lines[:2] == ["", f"$ {' '.join(cmd)}"]
    assert sorted(lines[2:4]) == ["to stderr", "to stdout"]
    assert len(lines) == 5
    assert re.fullmatch(
        rf"\[{label}\] {re.escape(' '.join(cmd))} \(\d+\.\d\ds\) {re.escape(str(log))}", lines[4]
    )
    assert check._running == set()


def test_a_silent_stage_is_killed_as_hung(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    monkeypatch.setattr(check, "IDLE_LIMIT_S", 0.5)
    monkeypatch.setattr(check, "POLL_S", 0.05)
    cmd = _python("import time; time.sleep(60)")
    started = time.monotonic()
    assert check._run_code(cmd, check.REPO) is None
    assert time.monotonic() - started < HANG_GUARD_S  # the 60 s sleep was cut short
    lines = capsys.readouterr().out.splitlines()
    assert f"[HUNG] {' '.join(cmd)} wrote no output for 0.5s: killed its process tree" in lines
    assert lines[-1].startswith(f"[FAIL] {' '.join(cmd)} (")


def test_a_stage_that_keeps_writing_is_not_hung(monkeypatch: pytest.MonkeyPatch) -> None:
    # The idle limit counts silence, not run time: this stage outlives the limit by writing often.
    monkeypatch.setattr(check, "IDLE_LIMIT_S", 4)
    monkeypatch.setattr(check, "POLL_S", 0.05)
    code = "import time\nfor _ in range(14):\n    print('beat', flush=True)\n    time.sleep(0.4)\n"
    assert check._run_code(_python(code), check.REPO) == 0


def test_a_stage_past_the_total_limit_is_killed_with_its_children_and_fails(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # The stage keeps writing, so only the total limit can stop it. Its child holds the output
    # pipe open; a runner that waited for the pipe to close would never return.
    monkeypatch.setattr(check, "TOTAL_LIMIT_S", 1)
    monkeypatch.setattr(check, "POLL_S", 0.05)
    code = (
        "import subprocess, sys, time\n"
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        "while True:\n"
        "    print('tick', flush=True)\n"
        "    time.sleep(0.1)\n"
    )
    cmd = _python(code)
    started = time.monotonic()
    assert check._run_code(cmd, check.REPO) is None
    assert time.monotonic() - started < HANG_GUARD_S
    out = capsys.readouterr().out  # the command text holds newlines here, so compare whole text
    assert f"[TIMEOUT] {' '.join(cmd)} ran past 1s: killed its process tree\n" in out
    assert f"\n[FAIL] {' '.join(cmd)} (" in out


def test_a_stage_that_writes_bytes_that_are_not_utf8_still_ends_with_its_last_line(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # The tee decodes with "replace". A strict decoder would end the tee thread at the first bad
    # byte; the pipe would fill, the stage would block on its write, and only the idle limit (cut
    # short here) would end it, with no exit code.
    monkeypatch.setattr(check, "IDLE_LIMIT_S", 4)
    monkeypatch.setattr(check, "POLL_S", 0.05)
    code = (
        "import sys\n"
        "out = sys.stdout.buffer\n"
        "out.write(b'\\xff\\xfe\\n')\n"
        "for _ in range(2000):\n"
        "    out.write(b'x' * 99 + b'\\n')\n"  # about 200 KB: far more than a pipe holds
        "out.write(b'last line')\n"  # no newline
        "out.flush()\n"
    )
    assert check._run_code(_python(code), check.REPO) == 0
    [log] = check.CHECK_DIR.glob("01-*.log")
    assert log.read_bytes() == b"\xff\xfe\n" + (b"x" * 99 + b"\n") * 2000 + b"last line"
    assert "last line" in capsys.readouterr().out.splitlines()


# The grandchild holds the stage's output pipe and waits for a release file (or six seconds), then
# leaves a file behind.
_WAITS_FOR_RELEASE = (
    "import sys, time\n"
    "from pathlib import Path\n"
    "release, done = Path(sys.argv[1]), Path(sys.argv[2])\n"
    "end = time.monotonic() + 6\n"
    "while not release.exists() and time.monotonic() < end:\n"
    "    time.sleep(0.05)\n"
    "done.write_text('done', encoding='utf-8')\n"
)
_LAUNCH_AND_EXIT = "import subprocess, sys\nsubprocess.Popen([sys.executable, *sys.argv[1:]])\n"


def test_a_stage_that_exits_does_not_wait_for_a_grandchild_that_holds_its_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The pump join is bounded by PUMP_JOIN_S: an unbounded join would return only when the
    # grandchild ended, and `done` would then exist.
    monkeypatch.setattr(check, "PUMP_JOIN_S", 0.2)
    grandchild = tmp_path / "grandchild.py"
    grandchild.write_text(_WAITS_FOR_RELEASE, encoding="utf-8")
    release, done = tmp_path / "release", tmp_path / "done"
    cmd = [*_python(_LAUNCH_AND_EXIT), str(grandchild), str(release), str(done)]
    try:
        assert check._run_code(cmd, check.REPO) == 0
        assert not done.exists(), "the stage waited for its grandchild"
    finally:
        release.write_text("go", encoding="utf-8")
        deadline = time.monotonic() + HANG_GUARD_S
        while not done.exists() and time.monotonic() < deadline:
            time.sleep(0.05)  # polls real OS state: leave no grandchild behind


def test_an_interrupted_overlap_kills_every_stage_still_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # No `stopped` flag here, as on plain --py: the cleanup does not depend on it.
    monkeypatch.setattr(check, "_running", set())
    commands = [([f"stage{index}"], f"stage{index}") for index in range(3)]
    started = threading.Barrier(3)
    release = threading.Event()
    registered: list[Mock] = []
    killed: list[object] = []
    monkeypatch.setattr(check, "_kill_tree", killed.append)
    original_shutdown = check.ThreadPoolExecutor.shutdown

    def shutdown(self, *args, **kwargs):
        release.set()  # let the other stages end only after the cleanup has run
        return original_shutdown(self, *args, **kwargs)

    monkeypatch.setattr(check.ThreadPoolExecutor, "shutdown", shutdown)

    def run(cmd: list[str], cwd: Path) -> bool:
        stage = Mock()
        registered.append(stage)
        check._running.add(stage)  # what a real stage does while it runs
        started.wait(HANG_GUARD_S)
        if cmd == ["stage0"]:
            raise KeyboardInterrupt
        assert release.wait(HANG_GUARD_S)
        check._running.discard(stage)
        return True

    _fake_runs(monkeypatch, run)
    with pytest.raises(KeyboardInterrupt):
        check._run_overlapped(commands, check.REPO)
    assert len(registered) == 3
    assert set(killed) == set(registered)


def test_an_interrupt_kills_the_running_stage_and_propagates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(check, "_running", set())
    stages: list[check.subprocess.Popen[bytes]] = []
    original_kill = check._kill_tree

    def kill(process: check.subprocess.Popen[bytes]) -> None:
        stages.append(process)
        original_kill(process)

    monkeypatch.setattr(check, "_kill_tree", kill)
    monkeypatch.setattr(check, "_wait", Mock(side_effect=KeyboardInterrupt))
    with pytest.raises(KeyboardInterrupt):
        check._run_code(_python("import time; time.sleep(60)"), check.REPO)
    [stage] = stages
    assert stage.poll() is not None
    assert check._running == set()


def test_main_empties_the_log_folder_of_files_and_numbers_stage_logs_in_launch_order(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setattr(sys, "argv", ["check.py", "--py"])
    monkeypatch.setattr(check, "PY_CHECKS", [_python(f"print('stage {i}')") for i in range(6)])
    (check.CHECK_DIR / "kept").mkdir(parents=True)
    (check.CHECK_DIR / "kept" / "inner.txt").write_text("keep", encoding="utf-8")
    (check.CHECK_DIR / "99-old.log").write_text("old", encoding="utf-8")
    assert check.main() == 0
    logs = sorted(check.CHECK_DIR.glob("*.log"))
    assert [log.name[:2] for log in logs] == ["01", "02", "03", "04", "05", "06"]
    texts = [log.read_text(encoding="utf-8").strip() for log in logs]
    assert texts[:2] == ["stage 0", "stage 1"]
    assert sorted(texts[2:]) == ["stage 2", "stage 3", "stage 4", "stage 5"]
    assert (check.CHECK_DIR / "kept" / "inner.txt").read_text(encoding="utf-8") == "keep"
    assert capsys.readouterr().out.endswith("\nAll checks passed.\n")


def test_a_second_check_of_one_checkout_is_refused_and_touches_nothing(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setattr(sys, "argv", ["check.py", "--py"])
    ran: list[list[str]] = []

    def run(cmd: list[str], cwd: Path) -> bool:
        ran.append(cmd)
        assert check._run_lock() is None  # a run keeps the lock through its stages
        return True

    _fake_runs(monkeypatch, run)
    first = check._run_lock()
    assert first is not None
    report = check.CHECK_DIR / "pytest.xml"
    report.write_text("the first run's", encoding="utf-8")
    with first:
        assert check.main() == 2
    assert ran == [] and report.exists()
    assert capsys.readouterr().out.startswith("Another check of this checkout is running.")

    for _ in range(2):  # the lock is free once the run that held it has ended
        assert check.main() == 0
    assert not report.exists()


@pytest.mark.parametrize("failing", [False, True])
def test_the_last_line_is_the_result_line_that_linux_results_reads(
    failing: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # scripts/linux_results.py `_python_failures` takes the last non-empty line of the Linux
    # runner's python.log (this script's output under --py), needs it to start with "FAILED: ",
    # splits it on ", " and treats a label that starts with "pytest " as the pytest stage.
    monkeypatch.setattr(sys, "argv", ["check.py", "--py"])

    def run(cmd: list[str], cwd: Path) -> bool:
        passed = not failing or cmd[:2] != ["ruff", "check"] and cmd[0] != "pytest"
        check._echo(f"\n$ {' '.join(cmd)}\n[{'PASS' if passed else 'FAIL'}] {' '.join(cmd)}\n")
        return passed

    _fake_runs(monkeypatch, run)
    assert check.main() == (1 if failing else 0)
    output = capsys.readouterr().out
    assert output.endswith("\n")
    last = output.splitlines()[-1]
    if not failing:
        assert last == "All checks passed."
        return
    assert last == "FAILED: " + ", ".join([" ".join(PY_COMMANDS[0]), " ".join(PYTEST_COMMAND)])
    (tmp_path / "python.log").write_text(output, encoding="utf-8")
    (tmp_path / "pytest-first.json").write_text(
        '{"tests/test_a.py::test_one": true}', encoding="utf-8"
    )
    record = (check.CHECK_DIR / check.PYTEST_EXIT).read_bytes()
    (tmp_path / "pytest-exit.txt").write_bytes(record)
    first, still = linux_results._python_failures("check", tmp_path, 1)
    expected = {"check python: ruff check src tests scripts", "check tests/test_a.py::test_one"}
    assert first == still == expected


def test_a_log_another_check_holds_open_is_skipped_when_the_folder_is_emptied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    check.CHECK_DIR.mkdir(parents=True)
    busy, idle = check.CHECK_DIR / "01-busy.log", check.CHECK_DIR / "02-idle.log"
    busy.write_text("held", encoding="utf-8")
    idle.write_text("old", encoding="utf-8")
    original = Path.unlink

    def unlink(self: Path, *args, **kwargs) -> None:
        if self.name == busy.name:
            raise PermissionError("held open by another check")  # what Windows raises
        original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", unlink)
    check._reset_check_dir()
    assert busy.exists()
    assert not idle.exists()


def _failed_unit_report(*, readable: bool = True) -> str:
    if not readable:
        return "{not json"
    frontend = check.REPO / "frontend" / "src"
    return json.dumps(
        {
            "testResults": [
                {
                    "name": str(frontend / "a.test.ts"),
                    "status": "failed",
                    "assertionResults": [
                        {"fullName": "A does b", "status": "failed"},
                        {"fullName": "A is ok", "status": "passed"},
                    ],
                },
                {"name": str(frontend / "b.test.ts"), "status": "failed", "assertionResults": []},
                {"name": str(frontend / "c.test.ts"), "status": "passed", "assertionResults": []},
            ]
        }
    )


@pytest.mark.parametrize(
    ("first_ok", "report", "rerun_ok", "passed", "flaky"),
    [
        (True, None, None, True, None),
        (
            False,
            "ok",
            True,
            True,
            "FLAKY: frontend/src/a.test.ts > A does b, frontend/src/b.test.ts",
        ),
        (False, "ok", False, False, None),
        (False, "unreadable", None, False, None),
        (False, "missing", None, False, None),
    ],
)
def test_a_failed_unit_stage_reruns_only_its_failed_files_once(
    first_ok: bool,
    report: str | None,
    rerun_ok: bool | None,
    passed: bool,
    flaky: str | None,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    cmd = FE_COMMANDS[4]
    calls: list[list[str]] = []

    def run(command: list[str], cwd: Path) -> bool:
        calls.append(command)
        if command is cmd:
            check._log_path(command).write_text("FAIL a.test.ts\n", encoding="utf-8")
            if report in ("ok", "unreadable"):
                text = _failed_unit_report(readable=report == "ok")
                (check.CHECK_DIR / "unit.json").write_text(text, encoding="utf-8")
            return first_ok
        assert rerun_ok is not None
        check._log_path(command).write_text("ok\n", encoding="utf-8")
        passed_report = json.loads(_failed_unit_report())
        for result in passed_report["testResults"]:
            result["status"] = "passed"
            result["assertionResults"] = [{"fullName": "A does b", "status": "passed"}]
        (check.CHECK_DIR / "unit-rerun.json").write_text(json.dumps(passed_report), "utf-8")
        return rerun_ok

    _fake_runs(monkeypatch, run)
    assert check._run_stage(cmd, check.FRONTEND) is passed
    frontend = check.REPO / "frontend" / "src"
    rerun = [
        *cmd[:3],
        "--",
        str(frontend / "a.test.ts"),
        str(frontend / "b.test.ts"),
        "--no-file-parallelism",
        "--reporter=default",
        "--reporter=json",
        f"--outputFile={check.CHECK_DIR / 'unit-rerun.json'}",
    ]
    assert calls == [cmd] + ([rerun] if rerun_ok is not None else [])
    lines = capsys.readouterr().out.splitlines()
    assert [line for line in lines if line.startswith("FLAKY")] == ([flaky] if flaky else [])


@pytest.mark.parametrize(
    ("lastfailed", "rerun_ok", "passed", "flaky"),
    [
        ('{"tests/test_a.py::test_two": true, "tests/test_a.py::test_one": true}', True, True,
         "FLAKY: tests/test_a.py::test_one, tests/test_a.py::test_two"),
        ('{"tests/test_a.py::test_one": true}', False, False, None),
        ("{not json", None, False, None),
        ("{}", None, False, None),
        (None, None, False, None),
    ],
)  # fmt: skip
def test_a_failed_pytest_stage_reruns_its_last_failures_once_without_xdist(
    lastfailed: str | None,
    rerun_ok: bool | None,
    passed: bool,
    flaky: str | None,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    calls: list[list[str]] = []

    def run(command: list[str], cwd: Path) -> bool:
        calls.append(command)
        if command is PYTEST_COMMAND and lastfailed is not None:
            check.PYTEST_LASTFAILED.write_text(lastfailed, encoding="utf-8")  # pytest writes it
        return command is not PYTEST_COMMAND and rerun_ok is True

    _fake_runs(monkeypatch, run)
    assert check._run_stage(PYTEST_COMMAND, check.REPO) is passed
    assert calls == [PYTEST_COMMAND] + ([PYTEST_RERUN] if rerun_ok is not None else [])
    lines = capsys.readouterr().out.splitlines()
    assert [line for line in lines if line.startswith("FLAKY")] == ([flaky] if flaky else [])


@pytest.mark.parametrize(
    ("addopts", "named"),
    [
        ("", []),
        ("-rfEsp", []),
        ("-rfEsp --basetemp=C:/work/pt -q", ["--basetemp=C:/work/pt-rerun"]),
        ("--basetemp=/a/pt --basetemp=/b/pt", ["--basetemp=/b/pt-rerun"]),  # the last one wins
        ("--basetemp /a/pt", []),  # only the `=` spelling is handled
    ],
)
def test_the_pytest_rerun_gets_its_own_basetemp_when_the_environment_names_one(
    addopts: str, named: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    # pytest clears a named basetemp at start: a rerun in the same folder would delete the
    # folders the first run kept for its failed tests.
    monkeypatch.setenv("PYTEST_ADDOPTS", addopts)
    calls: list[list[str]] = []

    def run(command: list[str], cwd: Path) -> bool:
        calls.append(command)
        if command is PYTEST_COMMAND:
            check.PYTEST_LASTFAILED.write_text('{"tests/test_a.py::test_one": true}', "utf-8")
        return command is not PYTEST_COMMAND

    _fake_runs(monkeypatch, run)
    assert check._python_commands()[-1] == (PYTEST_COMMAND, " ".join(PYTEST_COMMAND))
    assert check._run_stage(PYTEST_COMMAND, check.REPO) is True
    assert calls == [PYTEST_COMMAND, [*PYTEST_RERUN, *named]]


@pytest.mark.parametrize("stopping", [False, True])
def test_no_rerun_starts_once_the_check_is_stopping(
    stopping: bool, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # On Windows a tree killed by Ctrl+C returns 1, and pytest may just have written lastfailed.
    stopped = threading.Event()
    calls: list[list[str]] = []

    def run(command: list[str], cwd: Path) -> bool:
        calls.append(command)
        if len(calls) == 1:
            check.PYTEST_LASTFAILED.write_text('{"tests/test_a.py::test_one": true}', "utf-8")
        if stopping:
            stopped.set()  # the interrupt arrives while the first run ends
        return len(calls) > 1

    _fake_runs(monkeypatch, run)
    assert check._run_stage(PYTEST_COMMAND, check.REPO, stopped) is (not stopping)
    assert calls == [PYTEST_COMMAND] + ([] if stopping else [PYTEST_RERUN])
    line = f"[RERUN] {' '.join(PYTEST_COMMAND)} not rerun: the check is stopping"
    assert (line in capsys.readouterr().out.splitlines()) is stopping


@pytest.mark.parametrize(
    "banner",
    [
        "Vitest caught 1 unhandled error during the test run.",
        "Vitest caught 3 unhandled errors during the test run.",
        None,
    ],
)
def test_a_unit_stage_that_reported_unhandled_errors_is_not_rerun(
    banner: str | None, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # Vitest exits 1 for unhandled errors even when every test passed and its JSON report does
    # not record them: a rerun of the one flaky file would pass and hide them.
    cmd = FE_COMMANDS[4]
    calls: list[list[str]] = []

    def run(command: list[str], cwd: Path) -> bool:
        calls.append(command)
        if command is not cmd:
            check._log_path(command).write_text("ok\n", encoding="utf-8")
            passing = json.loads(_failed_unit_report())["testResults"][0]
            passing["status"] = passing["assertionResults"][0]["status"] = "passed"
            report = json.dumps({"testResults": [passing]})
            (check.CHECK_DIR / "unit-rerun.json").write_text(report, encoding="utf-8")
            return True
        # What a real stage leaves: its own log, and a report with one failed file. Another
        # stage's log holds the banner too, and must not count.
        other = "Vitest caught 9 unhandled errors during the test run.\n"
        check._log_path([NPM, "run", "lint"]).write_text(other, encoding="utf-8")
        text = "FAIL a.test.ts\n" + (
            f"\n{banner}\nThis might cause false positives.\n" if banner else ""
        )
        check._log_path(command).write_text(text, encoding="utf-8")
        report = json.loads(_failed_unit_report())
        report["testResults"] = report["testResults"][:1]
        (check.CHECK_DIR / "unit.json").write_text(json.dumps(report), encoding="utf-8")
        return False

    _fake_runs(monkeypatch, run)
    assert check._run_stage(cmd, check.FRONTEND) is (banner is None)
    out = capsys.readouterr().out
    line = f"[RERUN] {' '.join(cmd)} not rerun: the first run reported unhandled errors"
    assert (line in out.splitlines()) is (banner is not None)
    assert len(calls) == (1 if banner else 2)
    assert ("FLAKY: " in out) is (banner is None)


@pytest.mark.parametrize("log", ["missing", "unreadable"])
def test_a_unit_stage_whose_log_cannot_be_read_is_not_rerun(
    log: str, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # Without its log nobody can say whether Vitest reported unhandled errors: no rerun, as for
    # a missing or unreadable report.
    cmd = FE_COMMANDS[4]
    calls: list[list[str]] = []

    def run(command: list[str], cwd: Path) -> bool:
        calls.append(command)
        if command is cmd:
            check.CHECK_DIR.mkdir(parents=True, exist_ok=True)
            if log == "unreadable":
                check._log_path(command).write_text("FAIL a.test.ts\n", encoding="utf-8")
            (check.CHECK_DIR / "unit.json").write_text(_failed_unit_report(), encoding="utf-8")
        return command is not cmd

    original = Path.read_text

    def read_text(self: Path, *args, **kwargs) -> str:
        if self.suffix == ".log":
            raise PermissionError("held by another process")
        return original(self, *args, **kwargs)

    if log == "unreadable":
        monkeypatch.setattr(Path, "read_text", read_text)
    _fake_runs(monkeypatch, run)
    assert check._run_stage(cmd, check.FRONTEND) is False
    assert calls == [cmd]
    line = f"[RERUN] {' '.join(cmd)} not rerun: the unit stage's log could not be read"
    assert line in capsys.readouterr().out.splitlines()


def test_run_code_is_the_exit_code_or_none_when_a_limit_killed_the_stage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert check._run_code(_python("import sys; sys.exit(3)"), check.REPO) == 3
    monkeypatch.setattr(check, "IDLE_LIMIT_S", 0.5)
    monkeypatch.setattr(check, "POLL_S", 0.05)
    assert check._run_code(_python("import time; time.sleep(60)"), check.REPO) is None


@pytest.mark.parametrize(
    ("code", "age", "rerun_ok", "line", "flaky"),
    [
        # killed for a limit: an earlier run's list must not be used
        (None, "old", None, "(killed)", False),
        (2, "fresh", None, "(exit 2)", False),
        (1, "old", None, "its failed-test list was not written by this run", False),
        (1, "fresh", True, None, True),
    ],
)
def test_pytest_is_rerun_only_after_exit_1_and_a_list_this_run_wrote(
    code: int | None,
    age: str,
    rerun_ok: bool | None,
    line: str | None,
    flaky: bool,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    lastfailed = '{"tests/test_a.py::test_one": true}'
    if age == "old":
        # A list from an earlier run that the stage could not delete (a locked file on Windows):
        # only its age tells it from this run's.
        check.PYTEST_LASTFAILED.write_text(lastfailed, encoding="utf-8")
        earlier = time.time() - 3600
        os.utime(check.PYTEST_LASTFAILED, (earlier, earlier))
        monkeypatch.setattr(Path, "unlink", Mock(side_effect=PermissionError("locked")))
    run = Mock(side_effect=[code, 0])

    def run_code(
        cmd: list[str],
        cwd: Path,
        watch_disk: bool | None = None,
        env: dict[str, str] | None = None,
    ) -> int | None:
        if age == "fresh" and cmd is PYTEST_COMMAND:
            check.PYTEST_LASTFAILED.write_text(lastfailed, encoding="utf-8")  # pytest writes it
        _rerun_leaves(cmd)
        return run(cmd)

    monkeypatch.setattr(check, "_run_code", run_code)
    assert check._run_stage(PYTEST_COMMAND, check.REPO) is flaky
    assert run.call_args_list == [call(PYTEST_COMMAND)] + ([call(PYTEST_RERUN)] if flaky else [])
    out = capsys.readouterr().out
    assert ("[RERUN] pytest" in out) is (line is not None)
    assert line is None or line in out
    assert ("FLAKY: tests/test_a.py::test_one\n" in out) is flaky


@pytest.mark.parametrize("code", [3, None])
def test_a_unit_stage_that_did_not_end_with_test_failures_is_not_rerun(
    code: int | None, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    cmd = FE_COMMANDS[4]
    check.CHECK_DIR.mkdir(parents=True)
    (check.CHECK_DIR / "unit.json").write_text(_failed_unit_report(), encoding="utf-8")
    run = Mock(return_value=code)
    monkeypatch.setattr(check, "_run_code", lambda cmd, cwd, watch_disk=None: run(cmd))
    assert check._run_stage(cmd, check.FRONTEND) is False
    run.assert_called_once_with(cmd)
    shown = "killed" if code is None else f"exit {code}"
    assert f"not rerun: the first run did not end with test failures ({shown})" in (
        capsys.readouterr().out
    )


def test_pytest_is_not_rerun_when_the_environment_turns_its_cache_off(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    check.PYTEST_LASTFAILED.write_text('{"tests/test_a.py::test_one": true}', encoding="utf-8")
    monkeypatch.setenv("PYTEST_ADDOPTS", "-rfEsp -p no:cacheprovider")
    run = Mock(return_value=False)
    _fake_runs(monkeypatch, run)
    assert check._run_stage(PYTEST_COMMAND, check.REPO) is False
    run.assert_called_once()
    assert "[RERUN] pytest not rerun: PYTEST_ADDOPTS turns its cache off" in capsys.readouterr().out


def test_no_rerun_leaves_both_stages_failed_after_one_run(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    check.PYTEST_LASTFAILED.write_text('{"tests/test_a.py::test_one": true}', encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["check.py", "--no-rerun"])
    monkeypatch.setattr(check.shutil, "which", Mock(return_value=NPM))
    calls: list[list[str]] = []

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append(cmd)
        if cmd == FE_COMMANDS[4]:
            (check.CHECK_DIR / "unit.json").write_text(_failed_unit_report(), encoding="utf-8")
        return cmd not in (PYTEST_COMMAND, FE_COMMANDS[4])

    _fake_runs(monkeypatch, run)
    assert check.main() == 1
    assert len(calls) == len(PY_COMMANDS) + len(FE_COMMANDS) + len(DESKTOP_COMMANDS)
    out = capsys.readouterr().out
    assert out.splitlines()[-1] == f"FAILED: {' '.join(PYTEST_COMMAND)}, npm run test"
    assert "FLAKY" not in out


def test_a_run_whose_only_failures_passed_on_rerun_ends_with_all_checks_passed(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # scripts/linux_results.py `_python_failures` reads the last non-empty line of `--py` output;
    # a FLAKY line must come before it and the last line must stay the pass line.
    monkeypatch.setattr(sys, "argv", ["check.py", "--py"])

    def run(cmd: list[str], cwd: Path) -> bool:
        if cmd == PYTEST_COMMAND:
            check.PYTEST_LASTFAILED.write_text('{"tests/test_a.py::test_one": true}', "utf-8")
        return cmd != PYTEST_COMMAND

    _fake_runs(monkeypatch, run)
    assert check.main() == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[-1] == "All checks passed."
    assert lines[-3:-1] == ["FLAKY: tests/test_a.py::test_one", ""]


@pytest.mark.parametrize("rerun", [True, False])
def test_the_failed_list_is_cleared_before_a_pytest_run_that_may_be_rerun(
    rerun: bool, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # pytest keeps an id in lastfailed until it runs and passes, so an id of a renamed test would
    # reach FLAKY. Without a rerun the Linux runner reads the file itself: it is left alone.
    monkeypatch.setattr(check, "_rerun", rerun)
    stale = '{"tests/test_a.py::test_renamed": true}'
    check.PYTEST_LASTFAILED.write_text(stale, encoding="utf-8")
    present: list[bool] = []

    def run(command: list[str], cwd: Path) -> bool:
        if command is not PYTEST_COMMAND:
            return True
        present.append(check.PYTEST_LASTFAILED.exists())
        data = json.loads(check.PYTEST_LASTFAILED.read_text("utf-8")) if present[-1] else {}
        data["tests/test_a.py::test_real"] = True  # pytest adds this run's failures to the file
        check.PYTEST_LASTFAILED.write_text(json.dumps(data), encoding="utf-8")
        return False

    _fake_runs(monkeypatch, run)
    assert check._run_stage(PYTEST_COMMAND, check.REPO) is rerun
    assert present == [not rerun]
    out = capsys.readouterr().out
    assert ("FLAKY: tests/test_a.py::test_real\n" in out) is rerun
    assert "test_renamed" not in out


E2E_FILES = (
    "e2e/scenarios/chat/scroll.test.ts",
    "e2e/scenarios/code/projects.test.ts",
    "e2e/scenarios/code/tabs.test.ts",
)
BANNER = "Vitest caught 1 unhandled error during the test run.\n"
Run = tuple[int | None, str | None, str | None]  # exit code, log text, report text; None: no file


@pytest.fixture
def frontend(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    # The browser stage finds its test files under FRONTEND and shows their ids relative to REPO.
    root = tmp_path / "frontend"
    for name in E2E_FILES:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text("", encoding="utf-8")
    monkeypatch.setattr(check, "REPO", tmp_path)
    monkeypatch.setattr(check, "FRONTEND", root)
    monkeypatch.delenv("VIKI_E2E_EVIDENCE", raising=False)
    return root


def _e2e_report(
    root: Path,
    failed: dict[str, list[str]] | None = None,
    missing: tuple[str, ...] = (),
    slash: str = "/",
    shapes: dict[str, str] | None = None,
    passed: dict[str, list[str]] | None = None,
) -> str:
    """A Vitest report with an entry for every e2e file but `missing`; `failed` maps a file to the
    names of its failed tests (none: the file failed without naming a test). A file not in
    `failed` passed with one passed test, unless `shapes` gives it another: `pending` (what a dead
    worker leaves: the file's status stays `passed`), `skipped` (only skipped tests) or `empty`.
    `passed` names further passed tests of a file."""
    statuses = {"pending": ["passed", "pending"], "skipped": ["skipped"], "empty": []}
    results = []
    for name in E2E_FILES:
        if name in missing:
            continue
        names = (failed or {}).get(name)
        tests = [{"fullName": text, "status": "failed"} for text in names or []]
        if names is None:
            kinds = statuses.get((shapes or {}).get(name, ""), ["passed"])
            tests = [{"fullName": f"test {n}", "status": kind} for n, kind in enumerate(kinds)]
            tests += [
                {"fullName": text, "status": "passed"} for text in (passed or {}).get(name, [])
            ]
        results.append(
            {
                "name": str(root / name).replace("\\", "/").replace("/", slash),
                "status": "passed" if names is None else "failed",
                "assertionResults": tests,
            }
        )
    return json.dumps({"testResults": results})


def _fake_e2e(
    monkeypatch: pytest.MonkeyPatch, *runs: Run
) -> list[tuple[list[str], dict[str, str] | None]]:
    """The stage's runs in order: each writes its log and its report like a real run, and returns
    its exit code. The calls come back as (command, environment)."""
    calls: list[tuple[list[str], dict[str, str] | None]] = []

    def run_code(
        cmd: list[str],
        cwd: Path,
        watch_disk: bool | None = None,
        env: dict[str, str] | None = None,
    ) -> int | None:
        calls.append((cmd, env))
        code, log, report = runs[len(calls) - 1]
        check.CHECK_DIR.mkdir(exist_ok=True)
        if log is not None:
            check._log_path(cmd).write_text(log, encoding="utf-8")
        if report is not None:
            output = next(arg for arg in cmd if arg.startswith("--outputFile=")).partition("=")[2]
            Path(output).write_text(report, encoding="utf-8")
        return code

    monkeypatch.setattr(check, "_run_code", run_code)
    return calls


def _dead_log(root: Path, files: tuple[str, ...], errors: int | None = None) -> str:
    """The log of a run whose workers died on `files`, as Vitest prints it. The banner counts one
    unhandled error per file unless `errors` says otherwise."""
    lines = [
        "\n⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯\n",
        f"Vitest caught {len(files) if errors is None else errors} unhandled errors during the"
        " test run.",
        "This might cause false positive tests. Resolve unhandled errors.\n",
    ]
    for name in files:
        path = (root / name).as_posix()
        lines += [
            "⎯⎯⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯⎯⎯⎯",
            "Error: [vitest-pool]: Worker forks emitted error.",
            " ❯ EventEmitter.onTaskError node_modules/vitest/dist/chunks/index.js:5915:21",
            "Caused by: Error: Worker exited unexpectedly with exit code 3221226505 during"
            f" started state while running test file {path}\n",
        ]
    return "\n".join(lines) + "\n"


def _flaky(out: str) -> list[str]:
    """The `FLAKY:` id lines; the release-rule line that follows three or more is not one."""
    return [
        line
        for line in out.splitlines()
        if line.startswith("FLAKY") and "tests failed once" not in line
    ]


def _rerun_command(*files: str) -> list[str]:
    return [
        *FE_COMMANDS[6][:3],
        "--",
        *files,
        "--no-file-parallelism",
        "--reporter=default",
        "--reporter=json",
        f"--outputFile={check.CHECK_DIR / 'e2e-rerun.json'}",
    ]


@pytest.mark.parametrize("slash", ["/", "\\"])
def test_a_browser_test_that_fails_once_and_passes_alone_is_flaky(
    slash: str, frontend: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # Vitest's report holds absolute paths with either slash.
    scroll, projects, tabs = E2E_FILES
    first = _e2e_report(frontend, {scroll: ["Scroll sticks", "Scroll jumps"], tabs: []}, (), slash)
    names = {scroll: ["Scroll sticks", "Scroll jumps"]}
    rerun = _e2e_report(frontend, missing=(projects,), slash=slash, passed=names)
    calls = _fake_e2e(monkeypatch, (1, "FAIL scroll\n", first), (0, "ok\n", rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is True
    assert [cmd for cmd, _ in calls] == [FE_COMMANDS[6], _rerun_command(scroll, tabs)]
    assert _flaky(capsys.readouterr().out) == [
        "FLAKY: frontend/e2e/scenarios/chat/scroll.test.ts > Scroll sticks,"
        " frontend/e2e/scenarios/chat/scroll.test.ts > Scroll jumps,"
        " frontend/e2e/scenarios/code/tabs.test.ts"
    ]


def test_a_file_that_never_reported_passes_on_the_rerun_as_flaky(
    frontend: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # A worker that dies natively reports nothing for its file and leaves Vitest's banner.
    scroll, projects, tabs = E2E_FILES
    first = _e2e_report(frontend, missing=(projects,))
    rerun = _e2e_report(frontend, missing=(scroll, tabs))
    log = _dead_log(frontend, (projects,))
    calls = _fake_e2e(monkeypatch, (1, log, first), (0, "ok\n", rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is True
    assert [cmd for cmd, _ in calls] == [FE_COMMANDS[6], _rerun_command(projects)]
    assert _flaky(capsys.readouterr().out) == [
        "FLAKY: frontend/e2e/scenarios/code/projects.test.ts"
    ]


def test_a_file_whose_tests_never_finished_is_rerun_though_its_entry_says_passed(
    frontend: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # What Vitest's report really holds for a dead worker: an entry with status `passed` whose
    # unfinished tests are `pending`. The banner must still allow the rerun.
    scroll, projects, tabs = E2E_FILES
    first = _e2e_report(frontend, shapes={projects: "pending"})
    rerun = _e2e_report(frontend, missing=(scroll, tabs))
    log = _dead_log(frontend, (projects,))
    calls = _fake_e2e(monkeypatch, (1, log, first), (0, "ok\n", rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is True
    assert [cmd for cmd, _ in calls] == [FE_COMMANDS[6], _rerun_command(projects)]
    assert _flaky(capsys.readouterr().out) == [
        "FLAKY: frontend/e2e/scenarios/code/projects.test.ts"
    ]


@pytest.mark.parametrize(
    ("why", "named", "errors"),
    [
        ("a second unhandled error comes from elsewhere", (E2E_FILES[1],), 2),
        ("an unhandled error names no dead worker", (), 1),
        ("the dead worker's file is one the report shows finished", (E2E_FILES[0],), 1),
        ("more dead-worker lines than errors", (E2E_FILES[1], E2E_FILES[1]), 1),
    ],
)
def test_an_unhandled_error_that_a_dead_worker_does_not_explain_is_not_rerun(
    why: str,
    named: tuple[str, ...],
    errors: int,
    frontend: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    # File projects did not finish, so a rerun is possible; but a rerun only re-proves the files
    # it runs. Another unhandled error (a finished file's, a teardown's) would be lost.
    first = _e2e_report(frontend, shapes={E2E_FILES[1]: "pending"})
    calls = _fake_e2e(monkeypatch, (1, _dead_log(frontend, named, errors), first))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False, why
    assert len(calls) == 1
    out = capsys.readouterr().out
    assert "not rerun: an unhandled error is not explained by a dead worker" in out
    assert _flaky(out) == []


@pytest.mark.parametrize(
    "name", ["c:/work/repo/frontend/e2e/a.test.ts", "C:\\work\\repo\\FRONTEND\\e2e\\a.test.ts"]
)
def test_a_report_path_is_matched_to_frontend_whatever_the_case_of_its_drive_or_folder(
    name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(check, "FRONTEND", Path("C:/work/repo/frontend"))
    assert check._file_key(name) == "e2e/a.test.ts"


def test_a_browser_rerun_whose_own_log_is_missing_leaves_the_stage_failed(
    frontend: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Without its log nobody can say the rerun had no unhandled-errors banner.
    scroll = E2E_FILES[0]
    first = _e2e_report(frontend, {scroll: ["Scroll sticks"]})
    rerun = _e2e_report(frontend, missing=E2E_FILES[1:])
    calls = _fake_e2e(monkeypatch, (1, "FAIL\n", first), (0, None, rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False
    assert len(calls) == 2


def test_a_file_with_only_skipped_tests_is_finished_and_not_rerun(
    frontend: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    scroll, _, tabs = E2E_FILES
    first = _e2e_report(frontend, {scroll: ["Scroll sticks"]}, shapes={tabs: "skipped"})
    rerun = _e2e_report(frontend, missing=E2E_FILES[1:], passed={scroll: ["Scroll sticks"]})
    calls = _fake_e2e(monkeypatch, (1, "FAIL\n", first), (0, "ok\n", rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is True
    assert [cmd for cmd, _ in calls] == [FE_COMMANDS[6], _rerun_command(scroll)]


@pytest.mark.parametrize(
    ("rerun_code", "banner", "entry", "reason"),
    [
        (1, False, "passed", "the rerun fails"),
        (None, False, "passed", "the rerun is killed"),
        (0, True, "passed", "the rerun's log holds the banner"),
        (0, False, "failed", "the report holds a failed entry"),
        (0, False, "missing", "the report holds no entry"),
        (0, False, "pending", "the entry passed with a pending test"),
        (0, False, "empty", "the entry passed with no test"),
    ],
)
def test_a_browser_rerun_that_does_not_prove_the_file_leaves_the_stage_failed(
    rerun_code: int | None,
    banner: bool,
    entry: str,
    reason: str,
    frontend: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    scroll, projects, tabs = E2E_FILES
    first = _e2e_report(frontend, {scroll: ["Scroll sticks"]})
    rerun = _e2e_report(
        frontend,
        {scroll: []} if entry == "failed" else None,
        (projects, tabs),
        shapes={scroll: entry},
    )
    if entry == "missing":
        rerun = _e2e_report(frontend, missing=E2E_FILES)
    log = BANNER if banner else "ok\n"
    calls = _fake_e2e(monkeypatch, (1, "FAIL\n", first), (rerun_code, log, rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False, reason
    assert len(calls) == 2
    assert _flaky(capsys.readouterr().out) == []


def test_an_unhandled_error_with_every_file_reported_is_not_rerun(
    frontend: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    # Not a dead worker: one failed test and an error Vitest's report does not record.
    first = _e2e_report(frontend, {E2E_FILES[0]: ["Scroll sticks"]})
    calls = _fake_e2e(monkeypatch, (1, f"FAIL\n{BANNER}", first))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False
    assert len(calls) == 1
    out = capsys.readouterr().out
    assert "not rerun: an unhandled error is not explained by a dead worker" in out
    assert _flaky(out) == []


@pytest.mark.parametrize(
    ("log", "report"),
    [
        ("FAIL\n", None),  # no report
        ("FAIL\n", "{not json"),  # an unreadable report
        ("FAIL\n", "[]"),  # not a report
        ("FAIL\n", "ok"),  # a report whose files all passed: nothing to rerun
        (None, "fail"),  # no log: nobody can say whether the banner was there
    ],
)
def test_a_browser_stage_without_a_usable_report_or_log_is_not_rerun(
    log: str | None,
    report: str | None,
    frontend: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if report == "ok":
        report = _e2e_report(frontend)
    elif report == "fail":
        report = _e2e_report(frontend, {E2E_FILES[0]: ["Scroll sticks"]})
    calls = _fake_e2e(monkeypatch, (1, log, report))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False
    assert len(calls) == 1


def test_no_rerun_leaves_a_failed_browser_stage_after_one_run(
    frontend: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(check, "_rerun", False)
    first = _e2e_report(frontend, {E2E_FILES[0]: ["Scroll sticks"]})
    calls = _fake_e2e(monkeypatch, (1, "FAIL\n", first))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False
    assert len(calls) == 1


@pytest.mark.parametrize(
    ("named", "evidence"),
    [
        (None, "test-results/e2e-evidence-rerun"),  # evidenceDir.ts's default, plus -rerun
        ("C:/work/reports/e2e-evidence", "C:/work/reports/e2e-evidence-rerun"),
        ("", "test-results/e2e-evidence-rerun"),  # an empty value is the default there too
        ("C:/work/reports/e2e-evidence/", "C:/work/reports/e2e-evidence-rerun"),
        ("C:\\work\\reports\\e2e-evidence\\", "C:\\work\\reports\\e2e-evidence-rerun"),
    ],
)
def test_the_browser_rerun_runs_only_the_planned_files_in_its_own_evidence_folder(
    named: str | None,
    evidence: str,
    frontend: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if named is not None:
        monkeypatch.setenv("VIKI_E2E_EVIDENCE", named)
    before = dict(os.environ)
    scroll, projects, tabs = E2E_FILES
    first = _e2e_report(frontend, {scroll: ["Scroll sticks"]}, (projects,))
    rerun = _e2e_report(frontend, missing=(tabs,), passed={scroll: ["Scroll sticks"]})
    calls = _fake_e2e(monkeypatch, (1, _dead_log(frontend, (projects,)), first), (0, "ok\n", rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is True
    (first_cmd, first_env), (rerun_cmd, rerun_env) = calls
    assert first_cmd == FE_COMMANDS[6]
    assert first_env is None
    assert rerun_cmd == _rerun_command(scroll, projects)
    assert rerun_env == {**before, "VIKI_E2E_EVIDENCE": evidence}
    assert dict(os.environ) == before  # the child gets it; this process does not


@pytest.mark.parametrize("code", [3, 2, None])
def test_a_browser_stage_that_did_not_end_with_test_failures_is_not_rerun(
    code: int | None, frontend: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    first = _e2e_report(frontend, {E2E_FILES[0]: ["Scroll sticks"]})
    calls = _fake_e2e(monkeypatch, (code, "FAIL\n", first))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False
    assert len(calls) == 1
    shown = "killed" if code is None else f"exit {code}"
    assert f"not rerun: the first run did not end with test failures ({shown})" in (
        capsys.readouterr().out
    )


def test_the_browser_stage_writes_vitests_json_report_beside_the_default_reporter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands: list[list[str]] = []
    monkeypatch.setattr(check, "_run_stage", lambda cmd, cwd, stopped=None: commands.append(cmd))
    check._frontend_checks(NPM, ["e2e"])
    assert commands == [FE_COMMANDS[6]]


def test_the_disk_guard_watches_the_drive_of_pytests_temp_root(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert check._pytest_temp_root() == Path(check.tempfile.gettempdir())
    monkeypatch.setenv("PYTEST_ADDOPTS", "-rfEsp --basetemp=D:/work/pt -q")
    assert check._pytest_temp_root() == Path("D:/work/pt")
    monkeypatch.setenv("PYTEST_ADDOPTS", "--basetemp '/a/old' '--basetemp=/b/my work' -q")
    assert check._pytest_temp_root() == Path("/b/my work")
    monkeypatch.setenv("PYTEST_ADDOPTS", "--basetemp C:/other")
    assert check._pytest_temp_root() == Path("C:/other")


def _free(*gigabytes: float) -> Mock:
    """A `disk_usage` that reports each size in turn, then keeps the last."""
    sizes = [SimpleNamespace(free=int(size * 1024**3)) for size in gigabytes]
    return Mock(side_effect=lambda path: sizes.pop(0) if len(sizes) > 1 else sizes[0])


def test_pytest_is_not_started_with_under_15_gb_free(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    disk = _free(14.5)
    monkeypatch.setattr(check.shutil, "disk_usage", disk)
    started = Mock(side_effect=AssertionError("a process was started"))
    monkeypatch.setattr(check.subprocess, "Popen", started)
    cmd = _python("pass")
    assert check._run_code(cmd, check.REPO, watch_disk=True) is None
    started.assert_not_called()
    [line] = [line for line in capsys.readouterr().out.splitlines() if line]
    assert re.fullmatch(r"\[DISK\] .* not started: 14\.5 GB free on .*, under 15 GB", line)


def test_a_running_pytest_is_killed_with_under_3_gb_free_and_the_guard_deletes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setattr(check.shutil, "disk_usage", _free(40, 2.5))
    monkeypatch.setattr(check, "DISK_POLL_S", 0.05)
    monkeypatch.setattr(check, "POLL_S", 0.05)
    keep = tmp_path / "pytest-of-someone"
    keep.mkdir()
    cmd = _python("import time; time.sleep(60)")
    started = time.monotonic()
    assert check._run_code(cmd, check.REPO, watch_disk=True) is None
    assert time.monotonic() - started < HANG_GUARD_S
    out = capsys.readouterr().out
    assert f"[DISK] {' '.join(cmd)} killed its process tree: 2.5 GB free on " in out
    assert out.rstrip().splitlines()[-1].startswith("[FAIL] ")
    assert keep.is_dir()


def test_only_the_pytest_stage_is_watched_for_disk(monkeypatch: pytest.MonkeyPatch) -> None:
    disk = _free(1)  # would refuse any watched stage
    monkeypatch.setattr(check.shutil, "disk_usage", disk)
    assert check._run_code(_python("pass"), check.REPO) == 0
    disk.assert_not_called()


# The grandchild locks a byte of a shared file, signals ready by writing its own pid, then sleeps:
# only a kill that reaches the whole tree (not just the stage) frees the lock.
_GRANDCHILD = (
    "import os, sys\n"
    "fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT)\n"
    "os.lseek(fd, 0, os.SEEK_SET)\n"
    "if sys.platform == 'win32':\n"
    "    import msvcrt\n"
    "    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)\n"
    "else:\n"
    "    import fcntl\n"
    "    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
    "tmp_ready = sys.argv[2] + '.tmp'\n"
    "with open(tmp_ready, 'w') as ready:\n"
    "    ready.write(str(os.getpid()))\n"
    "os.replace(tmp_ready, sys.argv[2])\n"  # the ready file appears only with its content
    "import time\n"
    "time.sleep(60)\n"
)

# The stage outlives its own launch of the grandchild: taskkill /T can only walk to a live
# parent's children, and a parent still in its own POSIX session is what killpg reaches.
_STAGE = (
    "import subprocess, sys, time\n"
    "subprocess.Popen([sys.executable, *sys.argv[1:]])\n"
    "time.sleep(60)\n"
)

_TRY_LOCK = (
    "import os, sys\n"
    "fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT)\n"
    "os.lseek(fd, 0, os.SEEK_SET)\n"
    "try:\n"
    "    if sys.platform == 'win32':\n"
    "        import msvcrt\n"
    "        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)\n"
    "    else:\n"
    "        import fcntl\n"
    "        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
    "except OSError:\n"
    "    sys.exit(1)\n"
)


def test_kill_tree_ends_the_stage_and_its_grandchild(tmp_path: Path) -> None:
    grandchild_py = tmp_path / "grandchild.py"
    grandchild_py.write_text(_GRANDCHILD, encoding="utf-8")
    lock_path = tmp_path / "lock"
    ready_path = tmp_path / "ready"
    stage = check.subprocess.Popen(
        [sys.executable, "-c", _STAGE, str(grandchild_py), str(lock_path), str(ready_path)],
        start_new_session=sys.platform != "win32",
    )
    pid = None
    try:
        deadline = time.monotonic() + HANG_GUARD_S
        while not ready_path.exists():
            assert time.monotonic() < deadline, "the grandchild never signaled ready"
            time.sleep(0.05)
        pid = int(ready_path.read_text(encoding="utf-8"))

        check._kill_tree(stage)

        deadline = time.monotonic() + HANG_GUARD_S
        released = False
        while time.monotonic() < deadline:
            probe = check.subprocess.run([sys.executable, "-c", _TRY_LOCK, str(lock_path)])
            if probe.returncode == 0:
                released = True
                break
            time.sleep(0.05)
        assert released, "the grandchild's lock outlived _kill_tree"
    finally:
        # A failure before check._kill_tree runs must still leak no stage.
        with contextlib.suppress(OSError):
            stage.kill()
        with contextlib.suppress(OSError):
            stage.wait()
        if pid is not None:
            with contextlib.suppress(OSError):
                os.kill(pid, signal.SIGTERM)


SINCE_COMMAND = [*PYTEST_COMMAND, "@.check/pytest-since.txt"]


@pytest.fixture
def git_env(monkeypatch: pytest.MonkeyPatch) -> None:
    # A temp repo must not read the developer's Git config or need an identity of its own.
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    for who in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")


def _git(cwd: Path, *args: str) -> str:
    done = winproc.run(["git", *args], cwd=cwd, timeout=HANG_GUARD_S)
    assert done.returncode == 0, done.stderr
    return done.stdout


def _write(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def _commit(root: Path) -> None:
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "c")


def _repo(root: Path, files: dict[str, str]) -> Path:
    root.mkdir(parents=True)
    _git(root, "init", "-q", "-b", "main")
    _write(root, files)
    _commit(root)
    return root


def test_since_lists_committed_staged_unstaged_and_untracked_paths_and_both_sides_of_a_move(
    tmp_path: Path, git_env: None
) -> None:
    repo = _repo(
        tmp_path / "repo",
        {"src/a.py": "a\n", "README.md": "r\n", "docs/old.md": "o\n", "frontend/keep.ts": "k\n"},
    )
    _git(repo, "switch", "-q", "-c", "topic")
    _write(repo, {"docs/committed.md": "c\n"})
    _commit(repo)
    _write(repo, {"frontend/staged.ts": "s\n"})
    _git(repo, "add", "frontend/staged.ts")
    _write(repo, {"README.md": "changed\n", "docs/untracked.md": "u\n"})  # README is tracked
    _git(repo, "mv", "src/a.py", "frontend/a.py")  # a move lists the old path and the new one
    assert check._changed_paths("main", repo) == [
        "README.md",
        "docs/committed.md",
        "docs/untracked.md",
        "frontend/a.py",
        "frontend/staged.ts",
        "src/a.py",
    ]
    inside = ["README.md", "docs/x.md", "frontend/a/b.ts"]
    # Only the root's own *.md files and the two folders count: a name that merely starts with
    # `frontend` or `docs`, a bare `frontend`, and a README below the root do not.
    outside = [
        "src/a.py",
        "a/b.md",
        "frontendx/a.py",
        "docs.py",
        "docsx/a.md",
        "sub/README.md",
        "frontend",
    ]
    assert check._outside([*inside, *outside]) == outside


def test_since_runs_every_check_and_says_why_when_it_cannot_judge_the_change(
    tmp_path: Path, git_env: None, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    repo = _repo(tmp_path / "repo", {"README.md": "r\n", "tests/test_a.py": "x = 1\n"})
    _git(repo, "commit", "-q", "--allow-empty", "-m", "second")

    def why(ref: str, root: Path = repo) -> str:
        assert check._since_selection(ref, root) is None
        return capsys.readouterr().out.strip()

    head = "[SINCE] every Python check runs: "
    assert re.fullmatch(
        re.escape(head + "git merge-base nosuch HEAD failed: ") + ".+", why("nosuch")
    )
    assert why("-x") == head + 'a ref cannot start with "-"'
    assert why("HEAD") == head + "no changed paths since HEAD"
    _write(repo, {"src/new.py": "n\n"})
    outside = " is outside frontend/, docs/ and the root *.md files"
    assert why("HEAD") == head + "src/new.py" + outside
    _write(repo, {"src/two.py": "t\n"})
    assert why("HEAD") == head + "src/new.py" + outside + " and 1 more"
    (repo / "src" / "new.py").unlink()
    (repo / "src" / "two.py").unlink()
    _write(repo, {"README.md": "changed\n"})
    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", Mock(side_effect=PermissionError("held")))
        assert why("HEAD") == head + "could not read tests/test_a.py"
    assert why("HEAD") == head + "no test file selected"  # test_a.py names no window file
    shallow = tmp_path / "shallow"
    _git(tmp_path, "clone", "-q", "--depth", "1", repo.as_uri(), shallow.name)
    assert why("HEAD", shallow) == head + "shallow checkout"
    with monkeypatch.context() as patch:
        patch.setattr(check.subprocess, "run", Mock(side_effect=FileNotFoundError))
        assert why("HEAD") == head + "git not found"


def test_since_works_on_a_detached_head_and_writes_the_list_it_prints(
    tmp_path: Path, git_env: None, capsys
) -> None:
    repo = _repo(
        tmp_path / "repo",
        {"tests/test_w.py": "path = 'frontend'\n", "tests/test_p.py": "x = 1\n", "a.md": "a\n"},
    )
    _git(repo, "checkout", "-q", "--detach")
    _write(repo, {"frontend/a.ts": "a\n"})
    assert check._since_selection("HEAD", repo) == ["tests/test_w.py"]
    assert re.fullmatch(
        r"\[SINCE\] window-only change since HEAD \(1 paths\): pytest runs 1 of 2 test files,"
        r" ruff and pyright skipped \(\d+\.\ds\); list in \.check/pytest-since\.txt",
        capsys.readouterr().out.strip(),
    )
    assert (check.CHECK_DIR / "pytest-since.txt").read_text("utf-8") == "tests/test_w.py\n"


def test_select_follows_scripts_and_helpers_to_any_depth_but_not_test_modules(
    tmp_path: Path,
) -> None:
    _write(
        tmp_path,
        {
            "scripts/leaf.py": "WHERE = 'frontend/dist'\n",
            "scripts/mid.py": "import leaf\n",
            "scripts/tool.py": "WHERE = 'docs'\n",
            "scripts/plain.py": "x = 1\n",
            "scripts/a.py": "import b\nWHERE = 'README'\n",  # a and b import each other
            "scripts/b.py": "import a\n",
            "scripts/c.py": "import d\n",  # c and d import each other, and name no window file
            "scripts/d.py": "import c\n",
            "tests/helpers.py": "WHERE = 'desktop'\n",
            "tests/x/__init__.py": "",
            "tests/x/test_y.py": "WHERE = 'CHANGELOG'\n",
            "tests/test_own.py": "WHERE = 'ls-files'\n",
            "tests/test_depth_two.py": "import mid\n",
            "tests/test_mention.py": "RUN = ['python', 'scripts/tool.py']\n",
            "tests/test_helper.py": "from helpers import (\n    one,\n    two,\n)\n",
            "tests/test_helper_prefixed.py": "from tests.helpers import one\n",
            "tests/test_cycle.py": "import b\n",
            "tests/test_clean_cycle.py": "import c\n",
            "tests/test_follower.py": "from tests.x import test_y\n",
            "tests/test_plain.py": "import plain\n",
            "tests/test_nothing.py": "x = 1\n",
        },
    )
    assert check._select_tests(tmp_path) == [
        "tests/test_cycle.py",
        "tests/test_depth_two.py",
        "tests/test_helper.py",
        "tests/test_helper_prefixed.py",
        "tests/test_mention.py",
        "tests/test_own.py",
        "tests/x/test_y.py",
    ]


def test_select_on_this_tree_picks_the_files_that_can_see_window_files() -> None:
    selected = check._select_tests(check.REPO)
    total = len(list((check.REPO / "tests").rglob("test_*.py")))
    assert "tests/test_transport.py" not in selected
    assert selected == sorted(selected)
    assert 0 < len(selected) < total / 2
    # One file per token, each chosen because dropping that token alone removes it from the
    # selection (so a token lost from SELECT_TOKENS fails here). Read on 2026-12-11:
    for name in (
        "tests/app/test_brand_icons.py",  # frontend: through scripts/brand_icons.py only
        "tests/llm/test_magpie.py",  # desktop: reads desktop/build/magpie-release.json
        "tests/app/test_agent_api_outside.py",  # docs: names the path docs/work/
        "tests/automation/test_kanban.py",  # README: writes kanban/README.md in a temp folder
        "tests/workspace_code/test_worktree_done.py",  # CHANGELOG: writes one in a temp repo
        "tests/workspace_code/test_outside_git.py",  # ls-files: runs `git ls-files`
    ):
        assert name in selected
    # The docs, README and CHANGELOG files above name a path in their own text; no test that
    # really reads the repo's docs/ or README.md is selected by that token alone (for example
    # tests/test_agent_logos.py also names frontend and docs).
    # A floor, because a shrinking selection skips tests without any failure to show for it:
    # 132 of 679 on 2026-12-11.
    assert len(selected) >= 100


def _since_main(
    monkeypatch: pytest.MonkeyPatch, *args: str, selection: list[str] | None = None
) -> list[tuple[list[str], Path]]:
    """`main` for `--py --since main`; the stages record their commands and pass."""
    monkeypatch.setattr(sys, "argv", ["check.py", "--py", "--since", "main", *args])
    if selection is not None:
        monkeypatch.setattr(check, "_since_selection", Mock(return_value=selection))
    calls: list[tuple[list[str], Path]] = []

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        return True

    _fake_runs(monkeypatch, run)
    return calls


@pytest.mark.parametrize("failing", [False, True])
def test_a_selected_run_is_one_pytest_stage_that_reads_its_files_from_an_argfile(
    failing: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setattr(sys, "argv", ["check.py", "--py", "--since", "main"])
    monkeypatch.setattr(check, "_changed_paths", Mock(return_value=["frontend/a.ts"]))
    monkeypatch.setattr(check, "_select_tests", Mock(return_value=["tests/test_a.py"]))
    calls: list[tuple[list[str], Path]] = []

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        check._echo(f"\n$ {' '.join(cmd)}\n[{'FAIL' if failing else 'PASS'}] {' '.join(cmd)}\n")
        return not failing

    _fake_runs(monkeypatch, run)
    assert check.main() == (1 if failing else 0)
    assert calls == [(SINCE_COMMAND, check.REPO)]  # no ruff, no pyright
    assert (check.CHECK_DIR / "pytest-since.txt").read_text("utf-8") == "tests/test_a.py\n"
    output = capsys.readouterr().out
    lines = output.splitlines()
    assert re.fullmatch(
        r"\[SINCE\] window-only change since main \(1 paths\): pytest runs 1 of \d+ test files,"
        r" ruff and pyright skipped \(\d+\.\ds\); list in \.check/pytest-since\.txt",
        lines[0],
    )
    if not failing:
        assert lines[-1] == "All checks passed."
        return
    assert lines[-1] == "FAILED: " + " ".join(SINCE_COMMAND)
    (tmp_path / "python.log").write_text(output, encoding="utf-8")
    (tmp_path / "pytest-first.json").write_text(
        '{"tests/test_a.py::test_one": true}', encoding="utf-8"
    )
    record = (check.CHECK_DIR / check.PYTEST_EXIT).read_bytes()
    (tmp_path / "pytest-exit.txt").write_bytes(record)
    first, still = linux_results._python_failures("check", tmp_path, 1)
    assert first == still == {"check tests/test_a.py::test_one"}


def test_parallel_since_gives_the_selection_to_the_python_lane(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "argv", ["check.py", "--parallel", "--since", "main"])
    monkeypatch.setattr(check.shutil, "which", Mock(return_value=NPM))
    monkeypatch.setattr(check, "_changed_paths", Mock(return_value=["frontend/a.ts"]))
    monkeypatch.setattr(check, "_select_tests", Mock(return_value=["tests/test_a.py"]))
    calls: list[tuple[list[str], Path]] = []

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        return True

    _fake_runs(monkeypatch, run)
    assert check.main() == 0
    assert [cmd for cmd, cwd in calls if cwd == check.REPO] == [
        SINCE_COMMAND
    ]  # no ruff, no pyright
    assert [cmd for cmd, cwd in calls if cwd == check.FRONTEND] == FE_COMMANDS


def test_without_a_selection_since_runs_every_python_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    since = Mock(return_value=None)
    monkeypatch.setattr(check, "_since_selection", since)
    calls = _since_main(monkeypatch)
    assert check.main() == 0
    since.assert_called_once_with("main")
    assert sorted(cmd for cmd, cwd in calls) == sorted(PY_COMMANDS)


def test_an_empty_since_ref_still_goes_through_the_selection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    since = Mock(return_value=None)
    monkeypatch.setattr(check, "_since_selection", since)
    monkeypatch.setattr(sys, "argv", ["check.py", "--py", "--since", ""])
    _fake_runs(monkeypatch, lambda cmd, cwd: True)
    assert check.main() == 0
    since.assert_called_once_with("")


def test_a_selected_pytest_run_that_fails_is_rerun_and_reported_as_flaky(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    calls = _since_main(monkeypatch, selection=["tests/test_a.py"])

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append((cmd, cwd))
        if cmd == SINCE_COMMAND:
            check.PYTEST_LASTFAILED.write_text('{"tests/test_a.py::test_one": true}', "utf-8")
        return cmd != SINCE_COMMAND

    _fake_runs(monkeypatch, run)
    assert check.main() == 0
    assert [cmd for cmd, cwd in calls] == [SINCE_COMMAND, PYTEST_RERUN]
    lines = capsys.readouterr().out.splitlines()
    assert lines[-3:-1] == ["FLAKY: tests/test_a.py::test_one", ""]
    assert lines[-1] == "All checks passed."


def test_docker_runs_everything_and_since_needs_the_python_lane(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    for name in ("scripts/linux/run.sh", "scripts/linux_check.py"):
        assert "--since" not in (check.REPO / name).read_text(encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["check.py", "--fe", "--since", "main"])
    with pytest.raises(SystemExit) as stop:
        check.main()
    assert stop.value.code == 2
    assert "--since needs the Python lane" in capsys.readouterr().err


def test_stop_signals_raise_keyboard_interrupt() -> None:
    # pyright only resolves SIGHUP, which win32 lacks, typed this way, inline, per platform.
    saved_sigterm = signal.getsignal(signal.SIGTERM)
    saved_sighup = signal.getsignal(signal.SIGHUP) if sys.platform != "win32" else None
    try:
        check._route_stop_signals()
        assert signal.getsignal(signal.SIGTERM) is signal.default_int_handler
        if sys.platform != "win32":
            assert signal.getsignal(signal.SIGHUP) is signal.default_int_handler
    finally:
        signal.signal(signal.SIGTERM, saved_sigterm)
        if sys.platform != "win32":
            signal.signal(signal.SIGHUP, saved_sighup)


def _git_folder(root: Path, *files: str) -> Path:
    for name in files:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text("", encoding="utf-8")
    return root


def _started_with(
    monkeypatch: pytest.MonkeyPatch,
    path: list[Path],
    cmd: list[str] = PYTEST_COMMAND,
    platform: str = "win32",
) -> dict[str, str] | None:
    """The `env=` the stage's process gets on a PATH of `path`; None when it gets none."""
    monkeypatch.setenv("PATH", os.pathsep.join(str(entry) for entry in path))
    monkeypatch.setattr(check.sys, "platform", platform)
    monkeypatch.setattr(check.shutil, "disk_usage", _free(100))
    process = Mock(stdout=io.BytesIO(b""), returncode=0)
    popen = Mock(return_value=process)
    monkeypatch.setattr(check.subprocess, "Popen", popen)
    assert check._run_code(cmd, check.REPO) == 0
    return popen.call_args.kwargs.get("env")


def test_pytest_runs_against_gits_own_git_exe_when_the_launcher_comes_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    git = _git_folder(tmp_path / "G", "cmd/git.exe", "mingw64/bin/git.exe")
    path = [git / "cmd", tmp_path / "other"]
    monkeypatch.setenv("PATH", os.pathsep.join(str(entry) for entry in path))
    before = dict(os.environ)
    env = _started_with(monkeypatch, path)
    native = git / "mingw64" / "bin"
    assert env == {**before, "PATH": os.pathsep.join(str(entry) for entry in [native, *path])}
    assert dict(os.environ) == before  # the child's environment only; never os.environ
    line = f"[GIT] pytest runs {native / 'git.exe'}"
    lines = capsys.readouterr().out.splitlines()
    assert lines.count(line) == 1
    assert lines.index(line) < lines.index(f"$ {' '.join(PYTEST_COMMAND)}")
    for cmd in PY_COMMANDS[:-1]:
        assert _started_with(monkeypatch, path, cmd) is None


def test_the_launcher_without_a_native_sibling_leaves_path_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    git = _git_folder(tmp_path / "G", "cmd/git.exe")
    assert _started_with(monkeypatch, [git / "cmd"]) is None
    assert "[GIT]" not in capsys.readouterr().out


def test_git_found_elsewhere_first_leaves_path_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    git = _git_folder(tmp_path / "G", "cmd/git.exe", "mingw64/bin/git.exe")
    elsewhere = _git_folder(tmp_path / "elsewhere", "git.exe")
    native = git / "mingw64" / "bin"
    for path in ([native, git / "cmd"], [elsewhere, git / "cmd"], [tmp_path / "none"]):
        assert _started_with(monkeypatch, path) is None
    assert "[GIT]" not in capsys.readouterr().out


def test_a_relative_path_entry_is_not_searched_for_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    git = _git_folder(tmp_path / "G", "cmd/git.exe", "mingw64/bin/git.exe")
    monkeypatch.chdir(git)  # the relative entry `cmd` names the launcher's own folder from here
    assert _started_with(monkeypatch, [Path("cmd")]) is None
    assert "[GIT]" not in capsys.readouterr().out


def test_only_a_folder_named_cmd_is_taken_for_gits_launcher(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = _git_folder(tmp_path / "X", "tools/git.exe", "mingw64/bin/git.exe")
    assert _started_with(monkeypatch, [other / "tools"]) is None
    upper = _git_folder(tmp_path / "U", "CMD/git.exe", "mingw64/bin/git.exe")
    env = _started_with(monkeypatch, [upper / "CMD"])
    assert env is not None
    assert env["PATH"].split(os.pathsep)[0] == str(upper / "mingw64" / "bin")


def test_off_windows_path_is_left_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    git = _git_folder(tmp_path / "G", "cmd/git.exe", "mingw64/bin/git.exe")
    assert _started_with(monkeypatch, [git / "cmd"], platform="linux") is None
    assert "[GIT]" not in capsys.readouterr().out


def test_an_environment_a_stage_is_given_reaches_its_process_unchanged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The browser rerun passes its own environment (its evidence folder); the git pin, which
    only builds one for pytest when none is given, must never replace it."""
    git = _git_folder(tmp_path / "G", "cmd/git.exe", "mingw64/bin/git.exe")
    monkeypatch.setenv("PATH", str(git / "cmd"))
    monkeypatch.setattr(check.sys, "platform", "win32")
    monkeypatch.setattr(check.shutil, "disk_usage", _free(100))
    given = {"PATH": str(git / "cmd"), "VIKI_E2E_EVIDENCE": "test-results/e2e-evidence-rerun"}
    for cmd in (FE_COMMANDS[6], PYTEST_COMMAND):
        process = Mock(stdout=io.BytesIO(b""), returncode=0)
        popen = Mock(return_value=process)
        monkeypatch.setattr(check.subprocess, "Popen", popen)
        assert check._run_code(cmd, check.REPO, env=given) == 0
        assert popen.call_args.kwargs.get("env") == given


SKIP_MESSAGES = [  # each is the message of a real skip in tests/
    ("this account may not make symbolic links", "this account may not create symbolic links"),
    (
        "this account may not make symbolic links",
        "Creating directory symlinks requires host privileges",
    ),
    (
        "this account may not make symbolic links",
        "symbolic links need Developer Mode or elevation here",
    ),
    ("this volume refuses junctions", "this volume refuses junctions"),
    ("this volume refuses junctions", "directory junctions unavailable"),
    ("this volume makes no 8.3 short names", "this volume makes no 8.3 short names"),
    ("this volume makes no 8.3 short names", "this volume generates no 8.3 names"),
    ("git is not available", "git is not available"),
    ("a port is in use", "dedicated Magpie ports are in use"),
    ("a port is in use", "port 8765 is in use (is VIKI Agent running?)"),
    (
        "this account may not make symbolic links",
        "this account may not make file links (Windows needs a privilege)",
    ),
    ("no free drive letter for subst", "no free drive letter for subst"),
    ("sh, node or bash is not on PATH", "no sh on PATH"),
    ("git is not available", "git not installed"),
    ("the speech engine is not installed", "no engine installed"),
    (
        "the temporary folder's path looks like a secret",
        "tmp_path looks secret-shaped to the schema's screen",
    ),
]
WINDOWS_SKIP_MESSAGES = [  # the same for tests that only Windows runs
    ("long paths are switched on", "needs long paths off"),
    ("long paths are switched on", "needs Windows with long paths off (the Windows default)"),
    ("Git Bash is not in its default folder", "no Git Bash"),
    ("git is not available", "the setup check runs through cmd.exe, and these need git"),
    ("git is not available", "checks run on Windows only, and these need git"),
    (
        "git is not available",
        "git is not available, or not Windows (checks and previews run on Windows only)",
    ),
    (
        "git is not available",
        "git is not available, or not Windows (8.3 short names exist only on NTFS)",
    ),
    ("there is no IPv6 loopback", "no IPv6 loopback"),
    ("the code page lacks a letter", "this computer's code page has no é"),
]
SKIP_NOT_FOR_THE_COMPUTER = [  # real fixed skips: they skip on every machine of a platform
    "junctions are Windows only",
    "the POSIX mode bits",
    "root bypasses the mode bits",
    "POSIX symlink resolution",
    "dangling symlinks are created here on POSIX",
    "unprivileged symlinks need POSIX",
    "symlinks need privileges on Windows",
    "a dangling link needs symlink rights on Windows",
    "a plain user cannot always create a symlink",
    "needs an NTFS junction; the POSIX symlink twin is test_vault_mutation_posix.py",
    "8.3 short names are Windows only",
]
# Every other message of a skip that no plain platform condition decides, and why it may skip.
RIGHT_TO_SKIP = {
    # One system's own test, with one more condition.
    "Linux walks a traverse-only parent; root ignores mode bits",
    "find has no -printf",
    "junctions are Windows only",
    "mode bits stop no Windows user, no root",
    "opens a real Terminal window: macOS CI only",
    "this system cannot set a link's own time",
    "root bypasses the mode bits",
    # A run that someone has to ask for.
    "VIKI_VOICE_CUDA_DIR names no cuda folder",
    "set VIKI_TEST_MAGPIE=1 for binary compatibility",
    "set VIKI_VAULT to a vault to run this check",
    # What a system's usual file system does with a name or a date.
    "needs a case-insensitive volume",
    "the temporary filesystem distinguishes these letter-case spellings",
    "the temporary fixture volume keeps the two spellings distinct",
    "this filesystem cannot store an mtime past year 9999 (ext4 reads back 2446, APFS 2262);"
    " test_modified_stamp_clamps_past_year_9999_and_before_year_1 covers the clamp",
    "this filesystem does not expose canonical normalization aliases",
    "this filesystem does not expose this case/normalization alias",
    "this filesystem refuses a DEL-named file",
    "this filesystem stores the two names as one",
    "this volume is case-sensitive",
    "this volume tells names apart by letter case",
}


def _platform_only(condition: ast.expr) -> bool:
    """Whether a condition reads nothing but the platform's name."""
    read = {ast.unparse(node) for node in ast.walk(condition) if isinstance(node, ast.Attribute)}
    calls = any(isinstance(node, ast.Call) for node in ast.walk(condition))
    return bool(read) and read <= {"sys.platform", "os.name"} and not calls


def _skip_text(node: ast.expr | None) -> str:
    """The message a skip gives, `{}` for each value an f-string fills in; the source of anything
    else, which no list holds."""
    if isinstance(node, ast.JoinedStr):
        parts = [part.value if isinstance(part, ast.Constant) else "{}" for part in node.values]
        return "".join(map(str, parts))
    if isinstance(node, ast.Constant):
        return str(node.value)
    return ast.unparse(node) if node else "no reason"


def _skips(source: str) -> Iterator[tuple[str, bool]]:
    """The message of every skip in a test file, and whether only the platform decides it."""
    tree = ast.parse(source)
    by_platform = {
        id(line.value)
        for node in ast.walk(tree)
        if isinstance(node, ast.If) and _platform_only(node.test)
        for line in node.body
        if isinstance(line, ast.Expr)
    }
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Name | ast.Attribute):
            continue
        name = node.func.id if isinstance(node.func, ast.Name) else node.func.attr
        reason = next((word.value for word in node.keywords if word.arg == "reason"), None)
        if name == "skipif":
            yield _skip_text(reason), _platform_only(node.args[0])
        elif name in ("skip", "skipTest", "SkipTest", "importorskip"):
            yield _skip_text(reason or next(iter(node.args), None)), id(node) in by_platform


def test_every_skip_message_is_known_to_the_gate_or_right_to_skip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    platform_only: set[str] = set()
    others: set[str] = set()
    for path in sorted((check.REPO / "tests").rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        if "skip" in source.lower():
            for message, fixed in _skips(source):
                (platform_only if fixed else others).add(message)
    assert len(others) > 30, "the skips were not found"

    def named_on(platform: str, messages: set[str]) -> set[str]:
        monkeypatch.setattr(check.sys, "platform", platform)
        return {message for message in messages if check._computer_reason(message)}

    named = named_on("win32", others)
    assert others - named - RIGHT_TO_SKIP == set()
    assert RIGHT_TO_SKIP & named == set() and others >= RIGHT_TO_SKIP
    for platform in ("win32", "linux"):
        assert named_on(platform, platform_only - others) == set()


def _pytest_xml(*messages: str) -> str:
    cases = "".join(
        f'<testcase classname="t" name="n{i}"><skipped type="pytest.skip" message="{m}">'
        "x</skipped></testcase>"
        for i, m in enumerate(messages)
    )
    return f'<?xml version="1.0"?><testsuites><testsuite name="p">{cases}</testsuite></testsuites>'


def _run_py(
    monkeypatch: pytest.MonkeyPatch, junit: str | None, *flags: str, passes: bool = True
) -> int:
    """`check.py --py` with every stage faked; the pytest stage leaves `junit` in .check."""
    monkeypatch.setattr(sys, "argv", ["check.py", "--py", "--no-rerun", *flags])

    def run(cmd: list[str], cwd: Path) -> bool:
        if (cmd is PYTEST_COMMAND or cmd[0] == "pytest") and junit is not None:
            check.CHECK_DIR.mkdir(parents=True, exist_ok=True)
            (check.CHECK_DIR / "pytest.xml").write_text(junit, encoding="utf-8")
        return passes

    _fake_runs(monkeypatch, run)
    return check.main()


@pytest.mark.parametrize(("reason", "message"), SKIP_MESSAGES)
def test_a_real_computer_skip_message_is_named_in_the_not_run_line(
    reason: str, message: str, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    unrelated = SKIP_NOT_FOR_THE_COMPUTER[0]
    assert _run_py(monkeypatch, _pytest_xml(message, message, unrelated)) == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[-3:] == [
        f"[NOT RUN] 2 tests skipped because of this computer: {reason} (2)",
        "",
        "All checks passed.",
    ]


@pytest.mark.parametrize("message", SKIP_NOT_FOR_THE_COMPUTER)
def test_a_skip_that_is_not_about_this_computer_prints_nothing(
    message: str, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    assert _run_py(monkeypatch, _pytest_xml(message)) == 0
    assert capsys.readouterr().out == "\nAll checks passed.\n"


@pytest.mark.parametrize(("reason", "message"), WINDOWS_SKIP_MESSAGES)
def test_a_windows_tests_skip_names_the_computer_on_windows_alone(
    reason: str, message: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(check.sys, "platform", "win32")
    assert check._computer_reason(message) == reason
    monkeypatch.setattr(check.sys, "platform", "linux")
    assert check._computer_reason(message) is None


def _run_fe(monkeypatch: pytest.MonkeyPatch, desktop_log: str, *flags: str) -> int:
    """`check.py --fe` with every stage faked; desktop's `npm run test` leaves `desktop_log`."""
    monkeypatch.setattr(sys, "argv", ["check.py", "--fe", "--no-rerun", *flags])
    monkeypatch.setattr(check.shutil, "which", Mock(return_value="npm"))  # it names the logs

    def run(cmd: list[str], cwd: Path) -> bool:
        text = desktop_log if (cmd, cwd) == (["npm", "run", "test"], check.DESKTOP) else "ok"
        check._log_path(cmd).write_text(text, encoding="utf-8")
        return True

    _fake_runs(monkeypatch, run)
    return check.main()


@pytest.mark.parametrize(
    ("installed", "log", "line"),
    [
        (
            True,
            "\ufe63 a test # node_modules is not installed in both frontend/ and desktop/",
            True,
        ),
        (False, "ok", True),
        (True, "# skipped 0", False),
    ],
    ids=["its log says so", "no folder", "installed"],
)
def test_desktop_tests_without_node_modules_are_not_run(
    installed: bool,
    log: str,
    line: bool,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    if not installed:
        monkeypatch.setattr(check, "DESKTOP_MODULES", tmp_path / "absent")
    said = "[NOT RUN] desktop tests skipped because of this computer: "
    assert _run_fe(monkeypatch, log) == 0
    assert (said in capsys.readouterr().out) is line
    assert _run_fe(monkeypatch, log, "--require-env") == (1 if line else 0)
    last = capsys.readouterr().out.splitlines()[-1]
    assert last == ("FAILED: skipped for this computer" if line else "All checks passed.")


@pytest.mark.parametrize(
    ("addopts", "option"),
    [
        ("-k name", "-k"),
        ("-qkname", "-qkname"),
        ("-m live", "-m"),
        ("-rfEsp -x", "-x"),
        ("--maxfail=1", "--maxfail=1"),
        ("--basetemp C:/t --lf", "--lf"),
        ("--ff --exitfirst", "--exitfirst"),
        ("--deselect tests/a.py::t", "--deselect"),
        ("--ignore=tests/app", "--ignore=tests/app"),
        ("-q tests/test_check_script.py::test_x", "tests/test_check_script.py::test_x"),
        ("-p no:cacheprovider tests", "tests"),
    ],
)
def test_pytest_options_that_narrow_the_run_stop_the_check_at_the_start(
    addopts: str, option: str, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setenv("PYTEST_ADDOPTS", addopts)
    monkeypatch.setattr(sys, "argv", ["check.py"])
    _fake_runs(monkeypatch, Mock(side_effect=AssertionError("a stage started")))
    assert check.main() == 2
    assert f"PYTEST_ADDOPTS holds {option}," in capsys.readouterr().out


@pytest.mark.parametrize(
    "addopts",
    ["", "-rfEsp", "-p no:cacheprovider", "-n 4", "--basetemp=C:/t", "--ff", "-n4 -vv --tb short"],
)
def test_pytest_options_that_leave_the_run_whole_are_allowed(
    addopts: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PYTEST_ADDOPTS", addopts)
    assert _run_py(monkeypatch, None) == 0


def test_a_separate_basetemp_that_exists_is_not_a_test_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert check._narrowing_option(f"--basetemp '{tmp_path}' -q") is None


@pytest.mark.parametrize("junit", [None, "{not xml"])
def test_a_missing_or_unreadable_junit_file_prints_nothing(
    junit: str | None, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    assert _run_py(monkeypatch, junit) == 0
    assert capsys.readouterr().out == "\nAll checks passed.\n"


def test_require_env_fails_when_a_test_was_skipped_for_this_computer(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    junit = _pytest_xml("git is not available")
    assert _run_py(monkeypatch, junit, "--require-env") == 1
    out = capsys.readouterr().out
    assert "[NOT RUN] 1 tests skipped because of this computer: git is not available (1)" in out
    assert out.endswith("FAILED: skipped for this computer\n")


def test_require_env_passes_when_nothing_was_skipped_for_this_computer(
    monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    assert _run_py(monkeypatch, _pytest_xml(SKIP_NOT_FOR_THE_COMPUTER[0]), "--require-env") == 0
    assert capsys.readouterr().out == "\nAll checks passed.\n"


def test_a_missing_private_word_list_prints_the_scan_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    monkeypatch.setattr(check, "_private_words_file", lambda: tmp_path / "absent.json")
    assert _run_py(monkeypatch, None) == 0
    assert capsys.readouterr().out.splitlines() == [
        "[NOT RUN] the private-word scan is off: no .private-words.json",
        "",
        "All checks passed.",
    ]
    assert _run_py(monkeypatch, None, "--require-env") == 1


def test_a_private_word_list_with_no_words_counts_as_not_scanned(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    empty = tmp_path / "empty.json"
    empty.write_text('{"replace": {}}', encoding="utf-8")
    monkeypatch.setattr(check, "_private_words_file", lambda: empty)
    assert _run_py(monkeypatch, None, "--require-env") == 1
    out = capsys.readouterr().out
    assert "[NOT RUN] the private-word scan is off: no `replace` words" in out


def test_the_frontend_lane_runs_check_docs_right_after_test_docs() -> None:
    assert check.FE_SCRIPTS[2:4] == ["test:docs", "check:docs"]
    assert check.FE_SCRIPTS[-1] == "e2e"


def _flaky_pytest(ids: list[str], monkeypatch: pytest.MonkeyPatch, capsys) -> list[str]:
    def run(command: list[str], cwd: Path) -> bool:
        if command is PYTEST_COMMAND:
            check.PYTEST_LASTFAILED.write_text(json.dumps(dict.fromkeys(ids, True)), "utf-8")
        return command is not PYTEST_COMMAND

    _fake_runs(monkeypatch, run)
    assert check._run_stage(PYTEST_COMMAND, check.REPO) is True
    return capsys.readouterr().out.splitlines()


def test_three_flaky_ids_print_the_release_rule(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    lines = _flaky_pytest([f"tests/t.py::test_{n}" for n in range(3)], monkeypatch, capsys)
    assert lines[-1] == (
        "FLAKY: 3 tests failed once and passed alone. Many failures that pass alone usually mean"
        " load or shared state. Rerun each alone three times before you merge (the release"
        " gate's rule)."
    )


def test_two_flaky_ids_print_no_rule(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    lines = _flaky_pytest([f"tests/t.py::test_{n}" for n in range(2)], monkeypatch, capsys)
    assert [line for line in lines if line.startswith("FLAKY")] == [
        "FLAKY: tests/t.py::test_0, tests/t.py::test_1"
    ]


def test_a_broken_private_word_list_is_reported_and_does_not_raise(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    """A list that does not read has no word to look for, which the report says."""
    broken = tmp_path / "words.json"
    broken.write_text("{not json", encoding="utf-8")
    monkeypatch.undo()  # the fixture's stub off, so the real lookup runs
    monkeypatch.setenv("VIKI_PRIVATE_WORDS", str(broken))
    assert check._private_words_file() == broken
    monkeypatch.setattr(check, "CHECK_DIR", tmp_path / ".check")
    assert check._report_not_run(False) == []
    assert "the private-word scan is off: no `replace` words" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("source", "rerun"),
    [
        (
            "from pathlib import Path\n"
            "import pytest\n"
            "def test_a():\n"
            "    if Path('ran').exists():\n"
            "        pytest.skip('not this time')\n"
            "    Path('ran').touch()\n"
            "    assert False\n",
            "1 skipped",
        ),
        (  # the rerun finds test_b but not the first run's test_a[<process id>]
            "import os\n"
            "from pathlib import Path\n"
            "import pytest\n"
            "@pytest.mark.parametrize('name', [str(os.getpid())])\n"
            "def test_a(name):\n"
            "    assert False\n"
            "def test_b():\n"
            "    again = Path('ran').exists()\n"
            "    Path('ran').touch()\n"
            "    assert again\n",
            "1 passed in",
        ),
    ],
    ids=["skips", "changes its id"],
)
def test_a_failed_test_that_does_not_pass_on_the_rerun_is_not_flaky(
    source: str, rerun: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    work = tmp_path / "work"
    work.mkdir()
    (work / "pytest.ini").write_text("[pytest]\n", encoding="utf-8")
    (work / "test_x.py").write_text(source, encoding="utf-8")
    monkeypatch.setattr(check, "PYTEST_LASTFAILED", work / ".pytest_cache/v/cache/lastfailed")
    assert check._run_stage(["pytest", "-q"], work) is False
    out = capsys.readouterr().out
    assert rerun in out and "FLAKY" not in out


def test_a_coloured_summary_still_counts_its_skipped_test() -> None:
    line = "\x1b[33m\x1b[1m1 {}\x1b[0m\x1b[33m in 0.02s\x1b[0m"
    assert check.rerun_skipped(line.format("skipped"))
    assert not check.rerun_skipped(line.format("passed"))


@pytest.mark.parametrize("status", ["skipped", "todo", "missing"])
def test_a_unit_test_that_does_not_pass_on_the_rerun_is_not_flaky(
    status: str, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    cmd = FE_COMMANDS[4]

    def run(command: list[str], cwd: Path) -> bool:
        check._log_path(command).write_text("ok\n", encoding="utf-8")
        name = "unit.json" if command is cmd else "unit-rerun.json"
        report = json.loads(_failed_unit_report())
        if command is not cmd:
            a, b, _ = report["testResults"]
            a["status"] = b["status"] = "passed"
            a["assertionResults"][0]["status"] = status
            b["assertionResults"] = [{"fullName": "B", "status": "passed"}]
            if status == "missing":
                del a["assertionResults"][0]
        (check.CHECK_DIR / name).write_text(json.dumps(report), encoding="utf-8")
        return command is not cmd

    _fake_runs(monkeypatch, run)
    assert check._run_stage(cmd, check.FRONTEND) is False
    out = capsys.readouterr().out
    assert "FLAKY" not in out and "stays failed: its rerun did not pass" in out


def test_a_browser_test_that_skips_on_the_rerun_is_not_flaky(
    frontend: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    scroll, projects, tabs = E2E_FILES
    first = _e2e_report(frontend, {scroll: ["test 0"]})
    rerun = _e2e_report(frontend, missing=(projects, tabs), shapes={scroll: "skipped"})
    _fake_e2e(monkeypatch, (1, "FAIL\n", first), (0, "ok\n", rerun))
    assert check._run_stage(FE_COMMANDS[6], check.FRONTEND) is False
    assert _flaky(capsys.readouterr().out) == []


@pytest.mark.parametrize("code", [1, 3, None])
def test_the_pytest_stages_own_exit_code_is_left_for_the_linux_check(
    code: int | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(check, "_rerun", False)
    monkeypatch.setattr(check, "_run_code", lambda cmd, cwd: code)
    assert check._run_stage(PYTEST_COMMAND, check.REPO) is False
    assert (check.CHECK_DIR / "pytest-exit.txt").read_text("utf-8") == f"{code}\n"
    run_sh = (REPO / "scripts" / "linux" / "run.sh").read_text("utf-8")
    assert 'keep_report_file "$WORK/.check/pytest-exit.txt" pytest-exit.txt' in run_sh


def test_the_shards_hold_every_test_file_once_and_share_the_time() -> None:
    files = [f"tests/test_{i}.py" for i in range(7)]
    seconds = {files[0]: 60.0, files[1]: 30.0, files[2]: 30.0, files[3]: 1.0}
    parts = [check._shard_files(i, 2, files, seconds) for i in (1, 2)]
    assert sorted(parts[0] + parts[1]) == files
    assert files[0] in parts[0] and {files[1], files[2]} <= set(parts[1])


def test_a_shard_is_one_pytest_stage_on_its_files(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["check.py", "--py", "--shard", "2/2"])
    monkeypatch.setattr(check, "_test_files", Mock(return_value=["tests/a.py", "tests/b.py"]))
    calls: list[list[str]] = []

    def run(cmd: list[str], cwd: Path) -> bool:
        calls.append(cmd)
        return True

    _fake_runs(monkeypatch, run)
    assert check.main() == 0
    assert [cmd[0] for cmd in calls] == ["pytest"]
    assert calls[0][-1] == "@.check/pytest-shard.txt"
    assert (check.CHECK_DIR / "pytest-shard.txt").read_text("utf-8") == "tests/b.py\n"


@pytest.mark.parametrize(
    "argv",
    [
        ["--shard", "1/2"],
        ["--py", "--shard", "0/2"],
        ["--py", "--shard", "3/2"],
        ["--py", "--shard", "x"],
        ["--py", "--fe", "--shard", "1/2"],
        ["--py", "--since", "main", "--shard", "1/2"],
    ],
)
def test_a_shard_that_cannot_be_run_as_asked_is_refused(
    argv: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "argv", ["check.py", *argv])
    with pytest.raises(SystemExit):
        check.main()
