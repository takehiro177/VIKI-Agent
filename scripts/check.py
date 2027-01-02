"""Every check in one command.

    uv run --directory <repo> python scripts/check.py            # all checks
    uv run --directory <repo> python scripts/check.py --parallel # overlap Python and frontend
    uv run --directory <repo> python scripts/check.py --py       # Python only
    uv run --directory <repo> python scripts/check.py --fe       # frontend only
    uv run --directory <repo> python scripts/check.py --since <ref>  # window-only: fewer tests
    uv run --directory <repo> python scripts/check.py --py --shard 1/8  # one part of pytest

The frontend lane (`--fe`, and the frontend half of `--parallel`) also runs desktop's own `lint`
and `test` npm scripts. Its npm scripts include `check:docs`, which fails when the generated
manual is stale. Exit code 0 only when everything passed.

What this computer could not run: after the Python lane, one `[NOT RUN] <n> tests skipped because
of this computer: <reason> (<count>), ...` line counts the skipped testcases of `.check/pytest.xml`
whose message matches `ENV_SKIPS` or, on Windows, `WINDOWS_ENV_SKIPS` (no symlink privilege, no
junctions, no 8.3 names, no git, a port in use ...), and `[NOT RUN] the private-word scan is off:
no .private-words.json` says that scan did not run (a list with no `replace` words counts as not
run too). After the frontend lane, `[NOT RUN] desktop
tests skipped because of this computer: ...` says that `desktop/node_modules` is missing. They
print before the last line and change no exit code, except that `--require-env` (the release gate)
fails with the label `skipped for this computer` when any of these lines is printed. When 3 or
more tests failed once and passed on the rerun, a second `FLAKY:` line names the release rule:
rerun each alone three times before you merge.

Python lane: `ruff check`, then `ruff format --check`, then the three pyright commands and pytest
at once (four stages). A failure is reported in the order of `PY_CHECKS`, not the order of finish.
pytest also writes `.check/pytest.xml` (JUnit). The unit stage (`npm run test`) also writes
`.check/unit.json`, Vitest's JSON report, beside its console output; the browser stage
(`npm run e2e`) writes `.check/e2e.json` the same way.

Reruns: a pytest, unit or browser stage reruns once only when its first run ended by itself with
exit code 1 (a stage killed for a limit, or ended with another code, fails with a `[RERUN]` line).
pytest then reruns with `--lf --lfnf=none` and no `-n`, reading the first failures from its
`lastfailed` cache only if this stage wrote it (not older than the stage start; none when
`PYTEST_ADDOPTS` has `-p no:cacheprovider`); the unit stage reruns only its failed files, with
`--no-file-parallelism` (report `.check/unit-rerun.json`). A stage whose rerun exits 0 passes and
prints `FLAKY: <ids>` (unit ids `<path> > <test>` or `<path>`, pytest node ids, as in
`scripts/linux_results.py`). But a pytest rerun whose log counts a skipped or xfailed test, or that
leaves an id in `lastfailed`, stays failed, and a Vitest rerun must pass the test of every failed id
(as said of the browser rerun). A missing or unreadable report means no rerun. `--no-rerun` turns
every rerun off, and none starts once the check is stopping. When `PYTEST_ADDOPTS` names
`--basetemp=<X>` the pytest rerun uses `--basetemp=<X>-rerun`, because pytest clears a named
basetemp at start and the first run's kept folders would go. A unit stage whose own log shows
Vitest's "unhandled errors" banner, or cannot be read, is not rerun and stays failed, since Vitest's
JSON report does not record those errors. The browser stage reruns the files of its report
(`.check/e2e.json`) that did not pass, and every `frontend/e2e/**/*.test.ts` on disk that did not
finish: no entry in the report, or an entry whose status is `passed` but holds a `pending` test
(what a worker that died leaves). They run alone and one at a time (`--no-file-parallelism`, report
`.check/e2e-rerun.json`), with `VIKI_E2E_EVIDENCE` set in the child's environment to the first run's
evidence folder (that variable, or `frontend/test-results/e2e-evidence`) plus `-rerun`, so the first
run's pictures stay. With the banner in the first run's log, the browser stage reruns only when
every unhandled error is a worker that died on a file that did not finish (the banner's count equals
the "Worker exited unexpectedly" lines, each naming such a file); any other unhandled error stays
failed. A file with only skipped tests is finished. The unit and browser stages pass only when the
rerun exits 0, the rerun's own log has no banner and its report holds, for every file it ran, a
`passed` entry with at least one test and none pending, with every failed test `passed` in it; then
`FLAKY: <ids>` names each failed test as `<path> > <test>`, or the file's `<path>` when it did not
finish or failed without naming a test.
Before a pytest run that may be rerun (reruns on, cache on) the `lastfailed` file is deleted, so it
holds only this run's failures and not ids of older runs or renamed tests; `--no-rerun` leaves it.
The pytest stage's exit code (`None`: stopped or not started) goes to `.check/pytest-exit.txt`,
which the Linux check reads.

Disk: pytest does not start with under `DISK_START_MIN` free on the drive of its temp root (the
`--basetemp` in `PYTEST_ADDOPTS`, else the system temp folder), and a running pytest is killed
under `DISK_KILL_MIN`, each with a `[DISK]` line. The guard deletes nothing.

Git: on Windows, when the first `git.exe` on PATH is Git's `cmd/git.exe` launcher and the
`mingw64/bin/git.exe` beside it exists, the pytest stage (and its rerun) gets that folder first on
its PATH, in the child's environment only, after a `[GIT] pytest runs <path>` line; otherwise PATH
is untouched. An environment a stage is given (the browser rerun's) is never replaced.

pytest options: when `PYTEST_ADDOPTS` holds an option that narrows the run (`-k`, `-m`, `-x`,
`--lf`, `--ignore`, a test path ...), a check with the Python lane starts nothing, names the option
and exits 2, since it would prove less than it says.

One check at a time: a run holds `.check/running.lock` until it ends, because two runs in one
checkout would read each other's reports and failed-test lists. A second run starts nothing, prints
one line and exits 2.

Logs: `.check/` under the repo root is emptied of files at start. Every stage tees its output
(stdout and stderr together) to the console and to `.check/NN-<slug>.log`, NN in launch order; its
result line is `[PASS]` or `[FAIL] <cmd> (<s>s) <log path>`. The console gets whole lines, so
overlapped stages do not split each other's lines.

Limits: a stage whose log does not grow for `IDLE_LIMIT_S` (a `[HUNG]` line) or that runs past
`TOTAL_LIMIT_S` (a `[TIMEOUT]` line) is killed with its whole process tree and fails. The e2e stage
names Vitest's `default` reporter: under a coding agent Vitest's own choice prints only failures,
and a passing browser run would then write nothing for longer than `IDLE_LIMIT_S`.

`--since <ref>` (with the Python lane; it composes with `--py`, `--parallel` and `--no-rerun`): when
every path changed since the merge base of <ref> and HEAD (commits, staged, unstaged and untracked
files, both sides of a move) lies under `frontend/` or `docs/`, or is a `.md` file in the repo root,
the Python lane skips ruff and pyright and runs one pytest stage on only the test files that can
see window files: a test file whose own text, or the text of a `scripts/*.py` module or a
non-test helper under `tests/` it reaches (through imports to any depth, and through a
`<name>.py` it names), mentions `frontend`, `desktop`, `docs`, `CHANGELOG`, `README` or
`ls-files`. Known limits: a test module's own imports are not followed, and no token names the
root `*.md` files other than README (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `CLA.md`), so a
test that reads only those is not selected. The files go to `.check/pytest-since.txt` and pytest
reads them as `@.check/pytest-since.txt`, which keeps the stage's label short. Any doubt runs
every Python check: a ref that starts with `-`, a shallow checkout, a failed git command, no
changed path, a path outside the window, no test file selected, or an unreadable file; a `[SINCE]`
line says which.
The Linux runner (Docker) never passes `--since` and runs everything.

`--shard I/N` (with `--py` alone) runs one pytest stage on part I of the test files cut in N, and
no ruff or pyright: one part proves nothing alone. The parts are balanced by the seconds in
`scripts/shard_weights.json`; a file missing there counts as a median one. The workflow
`.github/workflows/test-shards.yml` runs the parts side by side on GitHub's Windows runners. It is
not a merge gate.

Output contract, read by `scripts/linux_results.py` `_python_failures` from the last non-empty
line of the Linux runner's `python.log` (the output of `--py`): the last line is exactly
`FAILED: <labels joined by ", ">` or `All checks passed.`. A label is a stage's command text, so
pytest's label starts with `pytest `. Every other line prints before it.
"""

from __future__ import annotations

import argparse
import codecs
import contextlib
import itertools
import json
import os
import re
import shlex
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Lock, Thread
from time import perf_counter, time
from typing import IO
from xml.etree import ElementTree as ET  # noqa: S405 (our own pytest's JUnit file)

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

REPO = Path(__file__).resolve().parents[1]
FRONTEND = REPO / "frontend"
DESKTOP = REPO / "desktop"
DESKTOP_MODULES = DESKTOP / "node_modules"
CHECK_DIR = REPO / ".check"  # per-stage logs and pytest.xml; emptied of files at the start of a run
PY_CHECKS = [
    ["ruff", "check", "src", "tests", "scripts"],
    ["ruff", "format", "--check", "src", "tests", "scripts"],
    ["pyright", "--pythonplatform", "Windows"],
    # pyright-posix.json ignores tests/acceptance/test_vault_write_accept.py: that frozen
    # writer acceptance test skips itself off Windows and calls Win32 APIs, which pyright
    # otherwise reports for Linux and Darwin.
    ["pyright", "-p", "pyright-posix.json", "--pythonplatform", "Linux"],
    ["pyright", "-p", "pyright-posix.json", "--pythonplatform", "Darwin"],
    # Up to 12 xdist workers, fewer on a smaller machine; worksteal hung at the end of a run on
    # 2026-10-20.
    ["pytest", "-q", "-n", "auto", "--maxprocesses", "12", "--dist", "load"],
]
PY_SERIAL = 2  # PY_CHECKS[:2] (ruff) run one after the other; the rest overlap
WINDOW_ROOTS = ("frontend/", "docs/")  # a change only here (and in root *.md files) is window-only
# Words a test or a script it reaches uses to name a file a window-only change may touch.
SELECT_TOKENS = re.compile(r"frontend|desktop|docs|CHANGELOG|README|ls-files")
SINCE_LIST = CHECK_DIR / "pytest-since.txt"  # read at call time: tests move CHECK_DIR
SHARD_LIST = CHECK_DIR / "pytest-shard.txt"
SHARD_WEIGHTS = REPO / "scripts" / "shard_weights.json"  # seconds per test file, as last measured
FE_SCRIPTS = [  # frontend/package.json; check:docs fails on a stale generated manual
    "lint",
    "typecheck",
    "test:docs",
    "check:docs",
    "test",
    "build",
    "e2e",
]
DESKTOP_SCRIPTS = ["lint", "test"]
# Skip messages (searched, any letter case) of tests that skip because of this computer, each with
# the reason printed in the `[NOT RUN]` line. Taken from the messages the tests give.
# A message that names a platform is a fixed skip (it skips on every machine of that platform), not
# a thing this computer lacks, so it never counts.
PLATFORM_SKIP = re.compile(
    r"POSIX|NTFS|not Windows|on Windows|Windows[- ]only|plain user|dangling", re.IGNORECASE
)
ENV_SKIPS: tuple[tuple[str, str], ...] = (
    (
        "this account may not make symbolic links",
        r"symlink|symbolic link|file links|host privileges",
    ),
    ("this volume refuses junctions", r"refuses junctions|junctions unavailable"),
    ("this volume makes no 8.3 short names", r"\bno [\w -]*8\.3"),
    ("git is not available", r"git is (not available|unavailable)|git not installed"),
    ("a port is in use", r"\bports?\b.*\bin use\b"),
    ("no free drive letter for subst", r"drive letter|subst unavailable"),
    ("sh, node or bash is not on PATH", r"\bno (sh|node|bash)\b"),
    ("the speech engine is not installed", r"no engine installed"),
    ("the temporary folder's path looks like a secret", r"tmp_path looks secret-shaped"),
)
# Tests for Windows alone: elsewhere they give the same message, which then says nothing about the
# computer. On Windows these win over `PLATFORM_SKIP`.
WINDOWS_ENV_SKIPS: tuple[tuple[str, str], ...] = (
    ("long paths are switched on", r"long paths off"),
    ("Git Bash is not in its default folder", r"\bno git bash\b"),
    ("git is not available", r"\bneed git\b|git is not available, or not Windows"),
    ("there is no IPv6 loopback", r"no IPv6 loopback"),
    ("the code page lacks a letter", r"code page has no"),
)
# The words of desktop's own tests when they skip for a missing `node_modules`.
DESKTOP_SKIP = "node_modules is not installed"
# pytest options that leave tests out or stop early.
NARROWING_OPTIONS = frozenset(
    ("--deselect", "--ignore", "--ignore-glob", "--lf", "--last-failed", "--exitfirst")
    + ("--maxfail", "--sw", "--stepwise", "--sw-skip", "--stepwise-skip")
    + ("--co", "--collect-only", "--setup-only", "--setup-plan")
)
# Options whose next word may be a folder or a file without naming a test.
PATH_OPTIONS = frozenset(("--basetemp", "--junitxml", "--junit-xml", "--rootdir", "--confcutdir"))
# With this many tests that failed once and passed alone, the summary names the release rule.
FLAKY_RULE_MIN = 3
RUN_LOCK = "running.lock"  # in CHECK_DIR
# pytest's own exit code, in CHECK_DIR: `scripts/linux/run.sh` copies it out for the Linux check.
PYTEST_EXIT = "pytest-exit.txt"
# pytest's summary line when it counts a test it did not run to a pass or a failure.
SKIPPED_SUMMARY = re.compile(r"\b\d+ (?:skipped|xfailed)\b.* in \d+\.\d+s")
COLOR = re.compile(r"\x1b\[[0-9;]*m")

# A hung stage (a wedged subprocess, a frozen test run) must not block a person or CI forever.
IDLE_LIMIT_S = 15 * 60  # no growth of the stage's log
TOTAL_LIMIT_S = 90 * 60
DISK_START_MIN = 15 * 1024**3  # free bytes on pytest's temp drive under which pytest does not start
DISK_KILL_MIN = 3 * 1024**3  # free bytes under which a running pytest is killed
DISK_POLL_S = 10.0
POLL_S = 1.0
PUMP_JOIN_S = 5.0  # how long a finished stage waits for its output; a stray grandchild can hold it
PYTEST_LASTFAILED = REPO / ".pytest_cache" / "v" / "cache" / "lastfailed"
UNHANDLED_ERRORS = re.compile(r"Vitest caught (\d+) unhandled errors? during the test run")
DEAD_WORKER = re.compile(
    r"Worker exited unexpectedly .* while running test file (\S.*?)\s*$", re.MULTILINE
)
_rerun = True
_running: set[subprocess.Popen[bytes]] = set()
_log_numbers = itertools.count(1)
_console = Lock()


def _kill_tree(process: subprocess.Popen[bytes]) -> None:
    # `taskkill /T` misses children of an exited parent and setsid escapes killpg; a Job
    # object or cgroup would not.
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, check=False
        )
    else:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
    process.kill()  # ends the stage if taskkill failed; a no-op once it has already exited
    process.wait()


def _echo(text: str) -> None:
    with _console:
        try:
            sys.stdout.write(text)
        except UnicodeEncodeError:
            encoding = sys.stdout.encoding or "ascii"
            sys.stdout.write(text.encode(encoding, "replace").decode(encoding))
        sys.stdout.flush()


def _run_lock() -> IO[bytes] | None:
    """This run's open lock file, or None while another run holds it. The system frees the lock
    when the process ends, however it ends."""
    CHECK_DIR.mkdir(exist_ok=True)
    lock = (CHECK_DIR / RUN_LOCK).open("ab")
    try:
        if sys.platform == "win32":
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock.close()
        return None
    return lock


def _reset_check_dir() -> None:
    global _log_numbers
    CHECK_DIR.mkdir(exist_ok=True)
    for entry in CHECK_DIR.iterdir():
        if entry.name == RUN_LOCK:
            continue  # POSIX would remove the held file, and the next run would lock a new one
        if entry.is_file() or entry.is_symlink():
            with contextlib.suppress(OSError):  # a viewer may hold the log open
                entry.unlink()
    _log_numbers = itertools.count(1)


def _log_slug(cmd: list[str]) -> str:
    words = [Path(cmd[0]).stem, *(arg for arg in cmd[1:] if not arg.startswith("-"))]
    return re.sub(r"[^a-z0-9]+", "-", " ".join(words).lower())[:40].strip("-")


def _log_path(cmd: list[str]) -> Path:
    CHECK_DIR.mkdir(exist_ok=True)
    return CHECK_DIR / f"{next(_log_numbers):02d}-{_log_slug(cmd)}.log"


def _show(path: Path) -> str:
    try:
        return path.relative_to(REPO).as_posix()
    except ValueError:
        return str(path)


class _Tee(Thread):
    """Copies a stage's output to its log and, line by line, to the console."""

    def __init__(self, stream: IO[bytes], log: Path) -> None:
        super().__init__(daemon=True)
        self.stream = stream
        self.log = log
        self.last_output = perf_counter()

    def run(self) -> None:
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        pending = ""
        with self.log.open("wb") as sink, contextlib.suppress(OSError, ValueError):
            while chunk := self.stream.read(65536):  # unbuffered: returns what has arrived
                sink.write(chunk)
                sink.flush()
                self.last_output = perf_counter()
                head, newline, pending = (pending + decoder.decode(chunk)).rpartition("\n")
                if newline:
                    _echo(head.replace("\r\n", "\n") + "\n")
        pending += decoder.decode(b"", final=True)
        if pending:
            _echo(pending + "\n")


def _pytest_temp_root() -> Path:
    """Where pytest puts its folders: the last `--basetemp` of its own options, split as it does."""
    found = tempfile.gettempdir()
    with contextlib.suppress(ValueError):  # an unclosed quote, which pytest itself refuses
        words = shlex.split(os.environ.get("PYTEST_ADDOPTS", ""))
        for index, word in enumerate(words):
            if word.startswith("--basetemp="):
                found = word.partition("=")[2]
            elif word == "--basetemp" and index + 1 < len(words):
                found = words[index + 1]
    return Path(found)


def _low_disk(root: Path, floor: int) -> str | None:
    """Words for the free space on the drive of `root` when it is under `floor` bytes, else None."""
    probe = root
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    free = shutil.disk_usage(probe).free
    if free >= floor:
        return None
    return f"{free / 1024**3:.1f} GB free on {probe}, under {floor / 1024**3:.0f} GB"


def _wait(
    process: subprocess.Popen[bytes],
    tee: _Tee,
    cmd: list[str],
    started: float,
    disk_root: Path | None = None,
) -> str | None:
    """None when the stage exits; else the line naming the limit it ran past."""
    text = " ".join(cmd)
    disk_looked = perf_counter()
    while True:
        try:
            process.wait(timeout=POLL_S)
        except subprocess.TimeoutExpired:
            now = perf_counter()
            if disk_root is not None and now - disk_looked >= DISK_POLL_S:
                disk_looked = now
                if low := _low_disk(disk_root, DISK_KILL_MIN):
                    return f"[DISK] {text} killed its process tree: {low}"
            if now - started > TOTAL_LIMIT_S:
                return f"[TIMEOUT] {text} ran past {TOTAL_LIMIT_S}s: killed its process tree"
            if now - tee.last_output > IDLE_LIMIT_S:
                return f"[HUNG] {text} wrote no output for {IDLE_LIMIT_S}s: killed its process tree"
        else:
            return None


def _native_git_dir() -> Path | None:
    """`<G>\\mingw64\\bin` when the first `git.exe` in an absolute PATH entry is `<G>\\cmd\\git.exe`
    and `<G>\\mingw64\\bin\\git.exe` is a file; None otherwise and off Windows. The search is
    `winproc._git_exe`'s: absolute entries only, quotes stripped, the first `git.exe` file wins."""
    if sys.platform != "win32":
        return None
    for entry in os.environ.get("PATH", "").split(os.pathsep):
        directory = Path(entry.strip('"'))
        if not entry or not directory.is_absolute() or not (directory / "git.exe").is_file():
            continue
        native = directory.parent / "mingw64" / "bin"
        if directory.name.lower() == "cmd" and (native / "git.exe").is_file():
            return native
        return None
    return None


def _run_code(
    cmd: list[str],
    cwd: Path,
    watch_disk: bool | None = None,
    env: dict[str, str] | None = None,
) -> int | None:
    """The stage's exit code; None when a limit stopped it or it did not start.

    `env` is the child's whole environment; None leaves it this process's own.
    """
    if watch_disk is None:
        watch_disk = cmd[0] == "pytest"
    disk_root = _pytest_temp_root() if watch_disk else None
    if disk_root is not None and (low := _low_disk(disk_root, DISK_START_MIN)):
        _echo(f"\n[DISK] {' '.join(cmd)} not started: {low}\n")
        return None
    if env is None and cmd[0] == "pytest" and (native := _native_git_dir()) is not None:
        # Git's `cmd\git.exe` launcher starts the real git as one more process each call; the
        # pytest stage starts git hundreds of thousands of times.
        env = {**os.environ, "PATH": os.pathsep.join([str(native), os.environ["PATH"]])}
        _echo(f"\n[GIT] pytest runs {native / 'git.exe'}\n")
    log = _log_path(cmd)
    _echo(f"\n$ {' '.join(cmd)}\n")
    started = perf_counter()
    process = subprocess.Popen(
        cmd,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        bufsize=0,
        start_new_session=sys.platform != "win32",
    )
    assert process.stdout is not None
    _running.add(process)
    tee = _Tee(process.stdout, log)
    tee.start()
    try:
        limit = _wait(process, tee, cmd, started, disk_root)
        if limit is not None:
            _echo(limit + "\n")
            _kill_tree(process)
        code = None if limit is not None else process.returncode
    except BaseException:
        _kill_tree(process)
        raise
    finally:
        _running.discard(process)
        tee.join(PUMP_JOIN_S)
    elapsed = perf_counter() - started
    _echo(f"[{'PASS' if code == 0 else 'FAIL'}] {' '.join(cmd)} ({elapsed:.2f}s) {_show(log)}\n")
    return code


def _read_json(path: Path) -> dict[str, object] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None
    return data if isinstance(data, dict) else None


def _log_text(cmd: list[str]) -> str | None:
    """The newest log of `cmd` (`NN-<slug>.log`); None when there is none or it cannot be read."""
    logs = sorted(CHECK_DIR.glob(f"??-{_log_slug(cmd)}.log"))
    try:
        return logs[-1].read_text(encoding="utf-8", errors="replace")
    except IndexError, OSError:
        return None


def _unhandled_errors(cmd: list[str]) -> bool | None:
    """Whether the newest log of `cmd` holds Vitest's unhandled-errors banner; None when it cannot
    be read."""
    text = _log_text(cmd)
    return None if text is None else UNHANDLED_ERRORS.search(text) is not None


def _failed_ids(result: dict[str, object], path: str) -> list[str]:
    """`<path> > <test>` for each failed test of a file in Vitest's report; `<path>` if none."""
    assertions = result.get("assertionResults")
    failed = [
        f"{path} > {item['fullName']}"
        for item in (assertions if isinstance(assertions, list) else [])
        if isinstance(item, dict)
        and item.get("status") == "failed"
        and isinstance(item.get("fullName"), str)
    ]
    return failed or [path]


def _unit_plan(cmd: list[str], report: Path) -> tuple[list[str], list[str]] | None:
    """The rerun of only the failed files in Vitest's JSON report, and the ids that failed.

    None when the first run reported unhandled errors, or when the stage's log cannot be read:
    Vitest exits 1 for them even when every test passed and its JSON report does not record
    them, so a rerun of the failed files could pass and hide them.
    """
    data = _read_json(report)
    results = data.get("testResults") if data else None
    if not isinstance(results, list):
        return None
    files: list[str] = []
    ids: list[str] = []
    for result in results:
        if not isinstance(result, dict) or result.get("status") != "failed":
            continue
        name = result.get("name")
        if not isinstance(name, str):
            continue
        files.append(name)
        try:
            path = Path(name).relative_to(REPO).as_posix()
        except ValueError:
            path = name
        ids += _failed_ids(result, path)
    if not files:
        return None
    unhandled = _unhandled_errors(cmd)
    if unhandled is None:
        _echo(f"[RERUN] {' '.join(cmd)} not rerun: the unit stage's log could not be read\n")
        return None
    if unhandled:
        _echo(f"[RERUN] {' '.join(cmd)} not rerun: the first run reported unhandled errors\n")
        return None
    rerun = [
        *cmd[:3],
        "--",
        *files,
        "--no-file-parallelism",
        "--reporter=default",
        "--reporter=json",
        f"--outputFile={report.with_name('unit-rerun.json')}",
    ]
    return rerun, ids


def _is_e2e(cmd: list[str]) -> bool:
    return cmd[1:3] == ["run", "e2e"]


def _file_key(name: str) -> str:
    """A report's file path in one form: forward slashes, relative to `frontend/` when under it.

    The report holds absolute paths with either slash, and a drive letter of either case.
    """
    path = name.replace("\\", "/")
    root = FRONTEND.as_posix() + "/"
    return path[len(root) :] if path.casefold().startswith(root.casefold()) else path


def _reported(report: Path) -> dict[str, dict[str, object]] | None:
    """The entries of Vitest's JSON report by `_file_key`; None when it cannot be read."""
    data = _read_json(report)
    results = data.get("testResults") if data else None
    if not isinstance(results, list):
        return None
    return {
        _file_key(result["name"]): result
        for result in results
        if isinstance(result, dict) and isinstance(result.get("name"), str)
    }


def _pending(result: dict[str, object]) -> bool:
    """Whether a file's entry holds a test that never finished: Vitest's JSON report calls such a
    test `pending` and still gives its file the status `passed`."""
    assertions = result.get("assertionResults")
    return isinstance(assertions, list) and any(
        isinstance(item, dict) and item.get("status") == "pending" for item in assertions
    )


def _e2e_plan(cmd: list[str], report: Path) -> tuple[list[str], list[str]] | None:
    """The rerun of the browser files that did not pass or did not finish, and the ids that failed.

    A file did not finish when it is a `frontend/e2e/**/*.test.ts` on disk with no entry in the
    report, or with an entry that holds a `pending` test: its worker died. With the
    unhandled-errors banner in the log the rerun goes ahead only when every unhandled error is a
    "Worker exited unexpectedly" line naming a file that did not finish: the rerun re-proves only
    those files, so any other unhandled error would be lost and the stage stays failed.
    None for no report, no file to rerun, or a log that cannot be read.
    """
    reported = _reported(report)
    if reported is None:
        return None
    silent = sorted(
        {
            key
            for path in FRONTEND.glob("e2e/**/*.test.ts")
            if (key := path.relative_to(FRONTEND).as_posix()) not in reported
        }
        | {key for key, result in reported.items() if _pending(result)}
    )
    failed = [key for key, result in reported.items() if result.get("status") != "passed"]
    files = sorted({*silent, *failed})
    if not files:
        return None
    text = _log_text(cmd)
    if text is None:
        _echo(f"[RERUN] {' '.join(cmd)} not rerun: the browser stage's log could not be read\n")
        return None
    errors = [int(count) for count in UNHANDLED_ERRORS.findall(text)]
    dead = [_file_key(path) for path in DEAD_WORKER.findall(text)]
    if errors and (len(dead) != max(errors) or not set(dead) <= set(silent)):
        _echo(
            f"[RERUN] {' '.join(cmd)} not rerun: an unhandled error is not explained by a dead"
            " worker of a file that did not finish\n"
        )
        return None
    rerun = [
        *cmd[:3],
        "--",
        *files,
        "--no-file-parallelism",
        "--reporter=default",
        "--reporter=json",
        f"--outputFile={report.with_name('e2e-rerun.json')}",
    ]
    ids = [
        item for key in files for item in _failed_ids(reported.get(key, {}), _show(FRONTEND / key))
    ]
    return rerun, ids


def _rerun_env() -> dict[str, str]:
    """The environment of the browser rerun: the first run's evidence folder (the default of
    `frontend/e2e/evidenceDir.ts`, or `VIKI_E2E_EVIDENCE`) plus `-rerun`, so its pictures stay."""
    first = os.environ.get("VIKI_E2E_EVIDENCE") or "test-results/e2e-evidence"
    return {**os.environ, "VIKI_E2E_EVIDENCE": first.rstrip("/\\") + "-rerun"}


def flaky_rule(count: int) -> str | None:
    """The release rule's words for `count` flaky tests; None under `FLAKY_RULE_MIN`."""
    if count < FLAKY_RULE_MIN:
        return None
    return (
        f"{count} tests failed once and passed alone. Many failures that pass alone usually mean"
        " load or shared state. Rerun each alone three times before you merge (the release gate's"
        " rule)."
    )


def _vitest_rerun_passed(rerun: list[str], ids: list[str]) -> bool:
    """Whether a Vitest rerun's own log has no unhandled-errors banner, its report holds a passed,
    finished entry (at least one test, none pending) for every file it was given, and every failed
    test of `ids` passed in it: a file passes with a skipped test."""
    planned = [
        _file_key(name)
        for name in rerun[rerun.index("--") + 1 : rerun.index("--no-file-parallelism")]
    ]
    report = next(arg for arg in rerun if arg.startswith("--outputFile=")).partition("=")[2]
    reported = _reported(Path(report))
    if _unhandled_errors(rerun) is not False or reported is None:
        return False
    statuses: dict[str, set[object]] = {}
    for key in planned:
        result = reported.get(key, {})
        assertions = result.get("assertionResults")
        if result.get("status") != "passed" or _pending(result):
            return False
        if not isinstance(assertions, list) or not assertions:
            return False
        for item in assertions:
            if isinstance(item, dict):
                name = f"{_show(FRONTEND / key)} > {item.get('fullName')}"
                statuses.setdefault(name, set()).add(item.get("status"))
    return all(statuses.get(name) == {"passed"} for name in ids if " > " in name)


def rerun_skipped(log: str) -> bool:
    """Whether a pytest rerun's log counts a skipped test. pytest drops a skipped test from its
    failed list, so neither exit 0 nor the list shows that the test did not pass."""
    return SKIPPED_SUMMARY.search(COLOR.sub("", log)) is not None


def _pytest_plan(cmd: list[str], began: float) -> tuple[list[str], list[str]] | None:
    """The rerun of pytest's last failures, and their ids; None when no list can be trusted.

    pytest clears a named `--basetemp` at session start, so a rerun in the first run's folder
    would delete the folders that run kept for its failed tests. When `PYTEST_ADDOPTS` names
    `--basetemp=<X>`, the rerun gets `--basetemp=<X>-rerun` (a command-line option wins over the
    environment's). Only the `=` spelling is handled, not `--basetemp <X>`.
    """
    if "no:cacheprovider" in os.environ.get("PYTEST_ADDOPTS", ""):
        _echo("[RERUN] pytest not rerun: PYTEST_ADDOPTS turns its cache off, so --lf has no list\n")
        return None
    try:
        fresh = PYTEST_LASTFAILED.stat().st_mtime >= began - 2  # 2 s: file-system timestamp grain
    except OSError:
        fresh = False
    if not fresh:
        _echo("[RERUN] pytest not rerun: its failed-test list was not written by this run\n")
        return None
    data = _read_json(PYTEST_LASTFAILED)
    if not data:
        return None
    rerun = [cmd[0], "-q", "--lf", "--lfnf=none"]
    named = [
        word
        for word in shlex.split(os.environ.get("PYTEST_ADDOPTS", ""))
        if word.startswith("--basetemp=")
    ]
    if named:
        rerun.append(f"{named[-1]}-rerun")
    return rerun, sorted(data)


def _rerun_plan(cmd: list[str], began: float) -> tuple[list[str], list[str]] | None:
    """The command that reruns what failed in `cmd`, and the ids that failed; None when neither."""
    if cmd[0] == "pytest":
        return _pytest_plan(cmd, began)
    for arg in cmd:
        if arg.startswith("--outputFile="):
            report = Path(arg.partition("=")[2])
            return _e2e_plan(cmd, report) if _is_e2e(cmd) else _unit_plan(cmd, report)
    return None


def _run_stage(cmd: list[str], cwd: Path, stopped: Event | None = None) -> bool:
    """The stage, then one rerun of what failed; a stage that passes only then prints FLAKY.

    No rerun starts once `stopped` is set: on Windows a tree killed by Ctrl+C returns 1.
    """
    began = time()
    cache_on = "no:cacheprovider" not in os.environ.get("PYTEST_ADDOPTS", "")
    if _rerun and cmd[0] == "pytest" and cache_on:
        # pytest keeps an id in `lastfailed` until it runs and passes, so an id of an older run or
        # a renamed test would reach FLAKY; start empty so the file holds only this run's failures.
        with contextlib.suppress(OSError):
            PYTEST_LASTFAILED.unlink(missing_ok=True)
    code = _run_code(cmd, cwd)
    if cmd[0] == "pytest":
        CHECK_DIR.mkdir(exist_ok=True)
        (CHECK_DIR / PYTEST_EXIT).write_text(f"{code}\n", encoding="utf-8")
    if code == 0:
        return True
    if not _rerun:
        return False
    if code != 1:  # killed, not started, or ended early: no test list this run can be trusted
        shown = "killed" if code is None else f"exit {code}"
        _echo(
            f"[RERUN] {' '.join(cmd)} not rerun: the first run did not end with test failures"
            f" ({shown})\n"
        )
        return False
    if stopped is not None and stopped.is_set():
        _echo(f"[RERUN] {' '.join(cmd)} not rerun: the check is stopping\n")
        return False
    plan = _rerun_plan(cmd, began)
    if plan is None:
        return False
    rerun, ids = plan
    browser = _is_e2e(cmd)
    if _run_code(rerun, cwd, env=_rerun_env() if browser else None) != 0:
        return False
    if cmd[0] == "pytest":
        log = _log_text(rerun)
        # An id still in `lastfailed` did not run again: a parameter id can change per run.
        if log is None or rerun_skipped(log) or _read_json(PYTEST_LASTFAILED):
            _echo(
                "[RERUN] pytest stays failed: its rerun skipped or missed a failed test, or left"
                " no log\n"
            )
            return False
    elif not _vitest_rerun_passed(rerun, ids):
        _echo(f"[RERUN] {' '.join(cmd)} stays failed: its rerun did not pass each failed test\n")
        return False
    _echo("FLAKY: " + ", ".join(ids) + "\n")
    if rule := flaky_rule(len(ids)):
        _echo(f"FLAKY: {rule}\n")
    return True


def _run_checks(
    commands: list[tuple[list[str], str]], cwd: Path, stopped: Event | None = None
) -> list[str]:
    failed = []
    try:
        for cmd, label in commands:
            if stopped is not None and stopped.is_set():
                break
            if not _run_stage(cmd, cwd, stopped):
                failed.append(label)
    except BaseException:
        if stopped is not None:
            stopped.set()
        raise
    return failed


def _run_overlapped(
    commands: list[tuple[list[str], str]], cwd: Path, stopped: Event | None = None
) -> list[str]:
    """Every command at once; the failed labels come back in the order given."""
    with ThreadPoolExecutor(max_workers=len(commands)) as pool:
        futures = [pool.submit(_run_stage, cmd, cwd, stopped) for cmd, _ in commands]
        try:
            return [
                label
                for (_, label), future in zip(commands, futures, strict=True)
                if not future.result()
            ]
        except BaseException:
            if stopped is not None:
                stopped.set()
            for process in _running.copy():
                _kill_tree(process)
            raise


class _Fallback(Exception):
    """Why `--since` cannot trust a window-only selection: every Python check then runs."""


def _git(root: Path, *args: str) -> bytes:
    text = "git " + " ".join(args)
    try:
        done = subprocess.run(["git", *args], cwd=root, capture_output=True, timeout=60)
    except FileNotFoundError:
        raise _Fallback("git not found") from None
    except (OSError, subprocess.TimeoutExpired) as error:
        raise _Fallback(f"{text} failed: {error}") from None
    if done.returncode != 0:
        lines = done.stderr.decode("utf-8", errors="replace").strip().splitlines()
        raise _Fallback(f"{text} failed: {lines[0] if lines else f'exit {done.returncode}'}")
    return done.stdout


def _changed_paths(ref: str, root: Path) -> list[str]:
    """Every path changed since the merge base of `ref` and HEAD: committed, staged, unstaged and
    untracked. `--no-renames` lists both sides of a move; `-z` keeps odd names unquoted."""
    if ref.startswith("-"):
        raise _Fallback('a ref cannot start with "-"')
    if _git(root, "rev-parse", "--is-shallow-repository").strip() == b"true":
        raise _Fallback("shallow checkout")
    base = _git(root, "merge-base", ref, "HEAD").decode("utf-8", errors="replace").strip()
    changed = _git(root, "diff", "--name-only", "--no-renames", "-z", base, "--")
    untracked = _git(root, "ls-files", "--others", "--exclude-standard", "-z")
    names = (changed + untracked).decode("utf-8", errors="replace").split("\0")
    return sorted({name for name in names if name})


def _outside(paths: list[str]) -> list[str]:
    """The paths that are not window files: not under `WINDOW_ROOTS`, not a root `.md` file."""
    return [
        path
        for path in paths
        if not (path.startswith(WINDOW_ROOTS) or ("/" not in path and path.endswith(".md")))
    ]


_IMPORT_LINE = re.compile(
    r"^[ \t]*(?:import[ \t]+(?P<plain>[^\n#]*)"
    r"|from[ \t]+(?P<base>[\w.]+)[ \t]+import[ \t]+(?P<names>\([^)]*\)|[^\n#]*))",
    re.MULTILINE,
)
_PY_SUFFIX = re.compile(r"\.py\b")


def _named_py(text: str) -> set[str]:
    """The `<name>` of every `<name>.py` in `text`. Looks back from each `.py`: a `(\\w+)\\.py`
    search backtracks on every long word and took most of the selection's time."""
    names = set()
    for match in _PY_SUFFIX.finditer(text):
        start = match.start()
        begin = start
        while begin and (text[begin - 1].isalnum() or text[begin - 1] == "_"):
            begin -= 1
        names.add(text[begin:start])
    return names


def _imported(text: str) -> set[str]:
    """Every module name `text` imports, each with its prefixes (`a.b.c`: `a`, `a.b`, `a.b.c`)."""
    found: set[str] = set()
    for match in _IMPORT_LINE.finditer(text):
        if match["plain"] is not None:
            modules = [item.split()[0] for item in match["plain"].split(",") if item.strip()]
        else:
            listed = re.sub(r"#[^\n]*", "", match["names"]).strip("() \t\r\n")
            base = match["base"]
            modules = [base, *(f"{base}.{x.split()[0]}" for x in listed.split(",") if x.strip())]
        for module in modules:
            parts = module.split(".")
            found.update(".".join(parts[: end + 1]) for end in range(len(parts)))
    return found


def _read(path: Path, root: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        raise _Fallback(f"could not read {path.relative_to(root).as_posix()}") from None


def _test_files(root: Path) -> list[str]:
    return sorted(path.relative_to(root).as_posix() for path in (root / "tests").rglob("test_*.py"))


def _select_tests(root: Path) -> list[str]:
    """The test files that can see a window file: their own text, or a `scripts/*.py` module or a
    non-test helper under `tests/` they reach (imports to any depth, or a `<script>.py` they name)
    mentions a token of `SELECT_TOKENS`. Test-module imports, `src/` and conftest are not
    followed."""
    texts: dict[str, str] = {}  # path under root -> text, for scripts and helpers
    names: dict[str, list[str]] = {}  # importable name -> paths
    stems: dict[str, str] = {}  # script stem -> path
    for path in sorted((root / "scripts").glob("*.py")):
        rel = path.relative_to(root).as_posix()
        texts[rel] = _read(path, root)
        names.setdefault(path.stem, []).append(rel)
        stems[path.stem] = rel
    for path in sorted((root / "tests").rglob("*.py")):
        if path.name.startswith("test_") or path.name in ("conftest.py", "__init__.py"):
            continue
        rel = path.relative_to(root).as_posix()
        texts[rel] = _read(path, root)
        dotted = ".".join(path.relative_to(root / "tests").with_suffix("").parts)
        for name in (dotted, f"tests.{dotted}"):
            names.setdefault(name, []).append(rel)
    reached = {
        rel: [target for name in _imported(text) for target in names.get(name, [])]
        for rel, text in texts.items()
    }
    seeing = {rel for rel, text in texts.items() if SELECT_TOKENS.search(text)}
    grew = True
    while grew:  # an import cycle ends here: a module joins `seeing` once
        grew = False
        for rel, targets in reached.items():
            if rel not in seeing and seeing.intersection(targets):
                seeing.add(rel)
                grew = True
    selected = []
    for rel in _test_files(root):
        text = _read(root / rel, root)
        if not SELECT_TOKENS.search(text):
            used = [t for name in _imported(text) for t in names.get(name, [])]
            used += [stems[name] for name in _named_py(text) if name in stems]
            if not seeing.intersection(used):
                continue
        selected.append(rel)
    return selected


def _since_selection(ref: str, root: Path = REPO) -> list[str] | None:
    """The test files a window-only change since `ref` needs, written to the list pytest reads;
    None, after a `[SINCE]` line that says why, when every Python check must run."""
    started = perf_counter()
    try:
        paths = _changed_paths(ref, root)
        if not paths:
            raise _Fallback(f"no changed paths since {ref}")
        if outside := _outside(paths):
            more = f" and {len(outside) - 1} more" if len(outside) > 1 else ""
            raise _Fallback(
                f"{outside[0]} is outside frontend/, docs/ and the root *.md files{more}"
            )
        selected = _select_tests(root)
        if not selected:
            raise _Fallback("no test file selected")
    except _Fallback as why:
        _echo(f"[SINCE] every Python check runs: {why}\n")
        return None
    listing = CHECK_DIR / SINCE_LIST.name
    listing.parent.mkdir(exist_ok=True)
    listing.write_text("".join(f"{rel}\n" for rel in selected), encoding="utf-8")
    _echo(
        f"[SINCE] window-only change since {ref} ({len(paths)} paths): pytest runs {len(selected)}"
        f" of {len(_test_files(root))} test files, ruff and pyright skipped"
        f" ({perf_counter() - started:.1f}s); list in .check/{SINCE_LIST.name}\n"
    )
    return selected


def _shard_spec(text: str) -> tuple[int, int]:
    part, _, whole = text.partition("/")
    if not (part.isdecimal() and whole.isdecimal() and 1 <= int(part) <= int(whole)):
        raise argparse.ArgumentTypeError(f"{text!r} is not I/N with 1 <= I <= N")
    return int(part), int(whole)


def _shard_files(part: int, whole: int, files: list[str], seconds: dict[str, float]) -> list[str]:
    """The test files of one part: the longest first, each to the part with the least time."""
    usual = statistics.median(seconds.values()) if seconds else 1.0
    parts: list[list[str]] = [[] for _ in range(whole)]
    loads = [0.0] * whole
    for name in sorted(files, key=lambda name: (-seconds.get(name, usual), name)):
        least = loads.index(min(loads))
        parts[least].append(name)
        loads[least] += seconds.get(name, usual)
    return sorted(parts[part - 1])


def _shard_checks(part: int, whole: int) -> list[str]:
    weights = (_read_json(SHARD_WEIGHTS) or {}).items()
    seconds = {name: float(value) for name, value in weights if isinstance(value, int | float)}
    files = _shard_files(part, whole, _test_files(REPO), seconds)
    if not files:  # pytest given no file would run them all
        return [f"no test file in shard {part}/{whole}"]
    listing = CHECK_DIR / SHARD_LIST.name
    listing.parent.mkdir(exist_ok=True)
    listing.write_text("".join(f"{rel}\n" for rel in files), encoding="utf-8")
    _echo(f"[SHARD] {part}/{whole}: {len(files)} test files, ruff and pyright not run\n")
    cmd = [*PY_CHECKS[-1], "--junitxml=.check/pytest.xml", f"@.check/{SHARD_LIST.name}"]
    return _run_checks([(cmd, " ".join(cmd))], REPO, None)


def _python_commands(selection: list[str] | None = None) -> list[tuple[list[str], str]]:
    if selection is not None:  # the files are in SINCE_LIST; a short label keeps FAILED: readable
        cmd = [*PY_CHECKS[-1], "--junitxml=.check/pytest.xml", f"@.check/{SINCE_LIST.name}"]
        return [(cmd, " ".join(cmd))]
    commands = [list(cmd) for cmd in PY_CHECKS]
    commands[-1].append("--junitxml=.check/pytest.xml")
    return [(cmd, " ".join(cmd)) for cmd in commands]


def _python_lane(stopped: Event | None = None, selection: list[str] | None = None) -> list[str]:
    commands = _python_commands(selection)
    if selection is not None:
        return _run_checks(commands, REPO, stopped)
    failed = _run_checks(commands[:PY_SERIAL], REPO, stopped)
    if stopped is None or not stopped.is_set():
        failed += _run_overlapped(commands[PY_SERIAL:], REPO, stopped)
    return failed


def _frontend_checks(
    npm: str | None, scripts: list[str], stopped: Event | None = None
) -> list[str]:
    if npm is None:
        return ["npm not found"]
    extra = {
        stage: ["--", "--reporter=default", "--reporter=json", f"--outputFile={CHECK_DIR / report}"]
        for stage, report in {"test": "unit.json", "e2e": "e2e.json"}.items()
    }
    commands = [
        ([npm, "run", stage, *extra.get(stage, [])], f"npm run {stage}") for stage in scripts
    ]
    return _run_checks(commands, FRONTEND, stopped)


def _desktop_checks(npm: str | None, stopped: Event | None = None) -> list[str]:
    if npm is None:
        return []  # _frontend_checks already reports "npm not found" once; don't duplicate it
    commands = [([npm, "run", stage], f"desktop npm run {stage}") for stage in DESKTOP_SCRIPTS]
    return _run_checks(commands, DESKTOP, stopped)


def _frontend_lane(npm: str | None, stopped: Event | None = None) -> list[str]:
    """Everything the e2e join must wait for: frontend lint through build, then desktop."""
    failed = _frontend_checks(npm, FE_SCRIPTS[:-1], stopped)
    failed += _desktop_checks(npm, stopped)
    return failed


def _private_words_file() -> Path:
    """Where the private-word list is, worked out as `scrub_fixture` does but without importing it
    (its loader raises on a broken file)."""
    named = os.environ.get("VIKI_PRIVATE_WORDS")
    return Path(named) if named else REPO / ".private-words.json"


def _private_words_gap() -> str | None:
    """Why the private-word scan has no word to look for; None when the list has `replace` words."""
    path = _private_words_file()
    if not path.is_file():
        return "no .private-words.json"
    try:
        words = json.loads(path.read_text(encoding="utf-8")).get("replace")
    except OSError, ValueError, AttributeError:
        words = None
    return None if words else "no `replace` words in .private-words.json"


def _computer_reason(message: str) -> str | None:
    """What this computer lacks, when a skip message says so."""
    rows = WINDOWS_ENV_SKIPS if sys.platform == "win32" else ()
    if not PLATFORM_SKIP.search(message):
        rows += ENV_SKIPS
    return next((why for why, words in rows if re.search(words, message, re.IGNORECASE)), None)


def _env_skips() -> dict[str, int]:
    """Skipped testcases of `.check/pytest.xml` whose message names this computer, by reason.
    A missing or unreadable file gives none."""
    try:
        root = ET.parse(CHECK_DIR / "pytest.xml").getroot()
    except OSError, ET.ParseError:
        return {}
    found: dict[str, int] = {}
    for case in root.iter("testcase"):
        skipped = case.find("skipped")
        if skipped is None:
            continue
        if reason := _computer_reason(skipped.get("message") or ""):
            found[reason] = found.get(reason, 0) + 1
    return found


def _desktop_skips() -> str | None:
    """Why desktop's own tests skipped some of themselves on this computer; None when they ran."""
    if not DESKTOP_MODULES.is_dir():
        return "desktop/node_modules is not installed"
    # The frontend's `npm run test` logs under the same name, but desktop's runs after it.
    if DESKTOP_SKIP in (_log_text(["npm", "run", "test"]) or ""):
        return "node_modules is not installed in both frontend/ and desktop/"
    return None


def _report_not_run(require_env: bool, *, python: bool = True, desktop: bool = False) -> list[str]:
    """Print what this computer could not run in the lanes that ran, before the last line; the
    failed label when `--require-env` is set and something was skipped for the computer, the
    private-word scan included."""
    skips = _env_skips() if python else {}
    if skips:
        total = sum(skips.values())
        reasons = ", ".join(f"{reason} ({count})" for reason, count in skips.items())
        _echo(f"[NOT RUN] {total} tests skipped because of this computer: {reasons}\n")
    unscanned = _private_words_gap() if python else None
    if unscanned:
        _echo(f"[NOT RUN] the private-word scan is off: {unscanned}\n")
    missing = _desktop_skips() if desktop else None
    if missing:
        _echo(f"[NOT RUN] desktop tests skipped because of this computer: {missing}\n")
    return ["skipped for this computer"] if require_env and (skips or unscanned or missing) else []


def _narrowing_option(options: str) -> str | None:
    """The first word of `PYTEST_ADDOPTS` that leaves tests out or stops the run early."""
    try:
        words = iter(shlex.split(options))
    except ValueError:
        return None  # pytest refuses it too
    for word in words:
        if word.startswith("--"):
            name, _, value = word.partition("=")
            if name in NARROWING_OPTIONS:
                return word
            if name in PATH_OPTIONS and not value:
                next(words, None)
        elif word.startswith("-"):
            for at, letter in enumerate(word[1:], start=2):
                if letter in "kmx":
                    return word
                if letter in "cnoprW":  # the rest of the word, or the next one, is its value
                    if not word[at:]:
                        next(words, None)
                    break
        elif word.startswith("@") or (REPO / word.partition("::")[0]).exists():
            return word
    return None


def _route_stop_signals() -> None:
    # Each POSIX stage now runs in its own session, so a SIGTERM or SIGHUP to check.py's group no
    # longer reaches it; raising KeyboardInterrupt instead runs the same tree cleanup.
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    if sys.platform != "win32":  # SIGHUP doesn't exist on win32; same condition as hasattr here
        signal.signal(signal.SIGHUP, signal.default_int_handler)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run every VIKI Agent check.")
    parser.add_argument("--py", action="store_true", help="Python checks only")
    parser.add_argument("--fe", action="store_true", help="frontend checks only")
    parser.add_argument(
        "--parallel", action="store_true", help="overlap Python and frontend checks; e2e runs last"
    )
    parser.add_argument(
        "--no-rerun", action="store_true", help="do not rerun a failed pytest, unit or e2e stage"
    )
    parser.add_argument(
        "--since",
        metavar="REF",
        help="a window-only change since REF runs only the Python tests that read window or docs"
        " files and skips ruff and pyright",
    )
    parser.add_argument(
        "--shard",
        type=_shard_spec,
        metavar="I/N",
        help="with --py: run only part I of N of the Python tests",
    )
    parser.add_argument(
        "--require-env",
        action="store_true",
        help="fail when a test was skipped because of this computer (the release gate)",
    )
    args = parser.parse_args()
    if args.since is not None and args.fe and not args.py:
        parser.error("--since needs the Python lane")
    alone = args.py and not (args.fe or args.parallel or args.since is not None)
    if args.shard is not None and not alone:
        parser.error("--shard goes with --py and no --fe, --parallel or --since")
    if args.py or not args.fe:
        narrowing = _narrowing_option(os.environ.get("PYTEST_ADDOPTS", ""))
        if narrowing is not None:
            print(
                f"PYTEST_ADDOPTS holds {narrowing}, so pytest would not run every test. Unset it."
            )
            return 2
    lock = _run_lock()
    if lock is None:
        print("Another check of this checkout is running. Wait for it, or check in a worktree.")
        return 2
    with lock:
        return _check(args)


def _check(args: argparse.Namespace) -> int:
    global _rerun
    _rerun = not args.no_rerun
    both = args.py == args.fe
    _reset_check_dir()
    selection = _since_selection(args.since) if args.since is not None else None
    failed: list[str] = []
    if args.shard is not None:
        failed += _shard_checks(*args.shard)
    elif both and args.parallel:
        npm = shutil.which("npm")
        stopped = Event()
        with ThreadPoolExecutor(max_workers=2) as pool:
            try:
                python = pool.submit(_python_lane, stopped, selection)
                frontend = pool.submit(_frontend_lane, npm, stopped)
                # Join both lanes before e2e: Python lifecycle tests also bind port 8765.
                failed += python.result()
                failed += frontend.result()
            except BaseException:
                stopped.set()
                for process in _running.copy():
                    _kill_tree(process)
                raise
        if npm is not None:
            failed += _frontend_checks(npm, FE_SCRIPTS[-1:])
    else:
        if both or args.py:
            failed += _python_lane(selection=selection)
        if both or args.fe:
            npm = shutil.which("npm")
            failed += _frontend_checks(npm, FE_SCRIPTS)
            failed += _desktop_checks(npm)
    failed += _report_not_run(args.require_env, python=both or args.py, desktop=both or args.fe)
    print("\n" + ("FAILED: " + ", ".join(failed) if failed else "All checks passed."))
    return 1 if failed else 0


if __name__ == "__main__":
    _route_stop_signals()
    sys.exit(main())
