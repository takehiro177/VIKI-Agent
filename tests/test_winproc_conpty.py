"""winproc.start_pty on Windows: a program on a pseudoconsole (ConPTY), created suspended and
adopted by a Job before it runs, with the console's own standard handles."""

from __future__ import annotations

import ctypes
import errno
import os
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import pytest

from viki_agent import winproc

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="a Windows pseudoconsole")
HANG_GUARD_S = 30.0  # a guard on real process start, output and termination

# Reports its console size at start and after every change, then exits with the code it reads.
_PROBE = """\
import os, sys, threading, time
def report():
    seen = None
    while True:
        size = os.get_terminal_size()
        if size != seen:
            seen = size
            print('size=%dx%d' % size, flush=True)
        time.sleep(0.01)
threading.Thread(target=report, daemon=True).start()
sys.exit(int(sys.stdin.readline()))
"""


def _start(argv: list[str], cwd: Path, cols: int = 80, rows: int = 24) -> winproc.Pty:
    return winproc.start_pty(argv, cwd=cwd, env=winproc.scrub_env(os.environ), cols=cols, rows=rows)


def _read_until(pty: winproc.Pty, seen: bytearray, marker: bytes) -> None:
    """Read into `seen` until it holds `marker`. A watchdog ends the terminal past the guard,
    which ends the read too, so a hang fails the test instead of blocking it."""
    watchdog = threading.Timer(HANG_GUARD_S, pty.terminate)
    watchdog.start()
    try:
        while marker not in seen and (chunk := pty.read()):
            seen.extend(chunk)
    finally:
        watchdog.cancel()
    assert marker in seen, bytes(seen)


def _settles(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + HANG_GUARD_S
    while not condition():
        assert time.monotonic() < deadline, "the terminal did not settle"
        time.sleep(0.01)  # polls the real process state


def test_a_program_gets_the_requested_size_follows_a_resize_and_exits_with_its_code(
    tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    """The output arrives through the pseudoconsole while pytest captures this process's
    standard handles (`capfd`): without STARTF_USESTDHANDLES and null handles the program
    would write to the captured handles instead."""
    assert sys.platform == "win32"
    pty = _start([sys.executable, "-c", _PROBE], tmp_path, cols=91, rows=27)
    seen = bytearray()
    try:
        assert pty.job.holds(pty.pid)
        _read_until(pty, seen, b"size=91x27")
        with pytest.raises(ValueError):
            pty.resize(501, 25)
        pty.resize(90, 25)
        _read_until(pty, seen, b"size=90x25")
        pty.write(b"7\r")
        assert pty.wait(HANG_GUARD_S) == 7
    finally:
        pty.terminate()
        pty.release()


def test_the_terminal_shell_answers_input_and_is_foreground_only_while_alone(
    tmp_path: Path,
) -> None:
    assert sys.platform == "win32"
    pty = _start(winproc.terminal_argv(None), tmp_path)
    seen = bytearray()
    drain = threading.Thread(target=lambda: _read_until(pty, seen, b"up-42"), daemon=True)
    try:
        drain.start()
        _settles(pty.foreground_is_shell)
        program = winproc._powershell_command([sys.executable, "-c", "input()"])
        pty.write(f"{program}\r".encode())
        _settles(lambda: not pty.foreground_is_shell())  # the program runs in the Job too
        pty.write(b"\r")  # its line of input
        _settles(pty.foreground_is_shell)
        pty.write(b"echo ('up' + '-42')\r")  # only the answer, not the echoed line, holds up-42
        drain.join(HANG_GUARD_S)
        assert b"up-42" in seen, bytes(seen)
        pty.write(b"exit 5\r")
        assert pty.wait(HANG_GUARD_S) == 5
    finally:
        pty.terminate()
        pty.release()


def test_terminate_ends_the_job_and_a_waiting_read_and_release_closes_the_rest(
    tmp_path: Path,
) -> None:
    assert sys.platform == "win32"
    argv = [sys.executable, "-c", "print('sleeping', flush=True); import time; time.sleep(60)"]
    pty = _start(argv, tmp_path)
    seen = bytearray()
    try:
        _read_until(pty, seen, b"sleeping")

        def drain() -> None:
            while chunk := pty.read():
                seen.extend(chunk)

        reader = threading.Thread(target=drain, daemon=True)
        reader.start()
        pty.terminate()
        reader.join(HANG_GUARD_S)
        assert not reader.is_alive()  # the read waiting on the output returned b""
        _settles(lambda: pty.job.active_processes() == 0)
        assert pty.wait(HANG_GUARD_S) == 1  # the Job's termination code
        assert not pty.foreground_is_shell()
        pty.nudge()  # ignored once terminated
        for call in (lambda: pty.write(b"x"), lambda: pty.resize(80, 24)):
            with pytest.raises(OSError) as closed:
                call()
            assert closed.value.errno == errno.EBADF
        pty.terminate()
        pty.release()
        assert pty.read() == b""
        assert pty.job.active_processes() == 0
        with pytest.raises(OSError) as released:
            pty.wait(0)
        assert released.value.errno == errno.EBADF
    finally:
        pty.terminate()
        pty.release()
        pty.release()


@pytest.mark.parametrize(
    ("argv", "cwd", "env", "cols", "rows"),
    [
        ([], "C:/work", {}, 80, 24),
        (["C:/work/agent.exe"], "C:/work", {}, 1, 24),
        (["C:/work/agent.exe"], "C:/work", {}, 501, 24),
        (["C:/work/agent.exe"], "C:/work", {}, 80, 0),
        (["C:/work/agent.exe"], "C:/work", {}, 80, 201),
        (["C:/work/agent.exe"], "C:/work", {}, 80, True),
        (["C:/work/agent.exe\0"], "C:/work", {}, 80, 24),
        (["C:/work/agent.exe"], "C:/work\0", {}, 80, 24),
        (["C:/work/agent.exe"], "C:/work", {"A": "1\0B=2"}, 80, 24),
        (["C:/work/agent.exe"], "C:/work", {"A=B": "1"}, 80, 24),
        (["C:/work/agent.exe"], "C:/work", {"": "1"}, 80, 24),
    ],
    ids=[
        "empty",
        "narrow",
        "wide",
        "flat",
        "tall",
        "bool",
        "nul-argv",
        "nul-cwd",
        "nul-env",
        "equals-name",
        "empty-name",
    ],
)
def test_start_pty_refuses_before_anything_starts(
    monkeypatch: pytest.MonkeyPatch,
    argv: list[str],
    cwd: str,
    env: dict[str, str],
    cols: int,
    rows: int,
) -> None:
    """A NUL would cut the hand-built command line or environment block short."""
    assert sys.platform == "win32"
    monkeypatch.setattr(winproc, "Job", lambda: pytest.fail("a Job was made"))
    monkeypatch.setattr(winproc, "_CreatePipe", lambda *_: pytest.fail("a pipe was made"))
    with pytest.raises(ValueError):
        winproc.start_pty(argv, cwd=cwd, env=env, cols=cols, rows=rows)


def _handle_count() -> int:
    assert sys.platform == "win32"
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    count = ctypes.c_ulong()
    assert kernel32.GetProcessHandleCount(ctypes.c_void_p(-1), ctypes.byref(count))
    return count.value


@pytest.mark.parametrize("failure", ["missing-folder", "adopt-refused"])
def test_a_start_that_fails_leaves_no_process_or_handle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    """A refused adopt leaves a suspended process outside the Job, which the start ends."""
    assert sys.platform == "win32"
    pids: list[int] = []

    def refuse(_job: winproc.Job, pid: int) -> None:
        pids.append(pid)
        raise OSError("refused")

    if failure == "adopt-refused":
        monkeypatch.setattr(winproc.Job, "adopt", refuse)
    cwd = tmp_path / "missing" if failure == "missing-folder" else tmp_path
    argv = [sys.executable, "-c", "pass"]
    with pytest.raises(OSError):  # the first start loads what later starts reuse
        winproc.start_pty(argv, cwd=cwd, env=dict(os.environ), cols=80, rows=24)
    before = _handle_count()
    with pytest.raises(OSError):
        winproc.start_pty(argv, cwd=cwd, env=dict(os.environ), cols=80, rows=24)
    assert _handle_count() == before
    for pid in pids:
        _settles(lambda pid=pid: winproc.process_start_time(pid) is None)
