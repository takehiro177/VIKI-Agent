"""The in-app terminal: `terminal_argv` on every OS, and on POSIX `start_pty`, a program on a real
pseudo-terminal that is its controlling terminal."""

from __future__ import annotations

import errno
import os
import shlex
import shutil
import signal
import sys
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from types import SimpleNamespace

import pytest

from tests.test_winproc_shell_posix import HANG_GUARD_S, _bounded
from viki_agent import winproc

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="a POSIX pseudo-terminal")
POWERSHELL = ["synthetic-powershell", "-NoLogo"]


def _windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(winproc, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(winproc, "powershell_argv", lambda: list(POWERSHELL))


def test_terminal_argv_on_windows_is_powershell_running_the_program_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _windows(monkeypatch)
    program = Path("C:/work/a $b`c/agent.exe")  # literal inside '...'
    assert winproc.terminal_argv(None) == POWERSHELL
    assert winproc.terminal_argv(program) == [*POWERSHELL, "-NoExit", "-Command", f"& '{program}'"]


@pytest.mark.parametrize("name", ["it's", "a\u2019b", "a[b]", "a*", "a``b", "a\tb"])
def test_terminal_argv_on_windows_refuses_a_program_powershell_cannot_quote(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    _windows(monkeypatch)
    with pytest.raises(ValueError):
        winproc.terminal_argv(Path("C:/work") / name / "agent.exe")


def test_terminal_argv_on_posix_runs_the_program_with_job_control_then_the_login_shell(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(winproc, "sys", SimpleNamespace(platform="linux"))
    script = winproc._TERMINAL_SCRIPT  # its behaviour is pinned by the pty tests below
    assert script.startswith(f'"$0" -c \'{winproc._TERMINAL_JOB}\' "$0" "$@"; ')
    assert script.endswith('; exec "${SHELL:-/bin/sh}" -l')
    assert "'" not in winproc._TERMINAL_JOB
    program = Path("/work/bin/agent")
    assert winproc.terminal_argv(None) == ["/bin/sh", "-c", script, "/bin/sh"]
    assert winproc.terminal_argv(program) == ["/bin/sh", "-c", script, "/bin/sh", str(program)]


def _read(read: Callable[[], bytes], seen: bytearray, marker: bytes | None, times: int = 1) -> None:
    """Read into `seen` until it holds `marker` `times` times, or with no marker until the output
    ends."""

    def until() -> bytes:
        while (marker is None or seen.count(marker) < times) and (chunk := read()):
            seen.extend(chunk)
        return bytes(seen)

    output = _bounded(until)
    assert marker is None or output.count(marker) >= times, output


def _settles(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + HANG_GUARD_S
    while not condition():
        assert time.monotonic() < deadline, "the terminal did not settle"
        time.sleep(0.01)  # polls the real terminal and process state


def _group_gone(group: int) -> bool:
    assert sys.platform != "win32"
    try:
        os.killpg(group, 0)
    except ProcessLookupError:
        return True
    return False


def _agent(tmp_path: Path, body: str) -> Path:
    """A shebang script standing in for an agent CLI."""
    script = tmp_path / "agent"
    script.write_text(f"#!/bin/sh\n{body}", encoding="utf-8")
    script.chmod(0o700)
    return script


@pytest.fixture(params=["sh", "bash-as-sh"])
def interpreter(request: pytest.FixtureRequest, tmp_path: Path) -> str:
    """The shell `_TERMINAL_SCRIPT` runs under: this system's /bin/sh (dash in the Linux check
    image), or bash in sh mode, run through a link named `sh` as Fedora's /bin/sh is."""
    if request.param == "sh":
        return "/bin/sh"
    bash = shutil.which("bash")
    if bash is None:
        pytest.skip("no bash to run in sh mode")
    link = tmp_path / "bin" / "sh"
    link.parent.mkdir()
    link.symlink_to(bash)
    return str(link)


def _terminal_argv(interpreter: str, program: Path | None) -> list[str]:
    """`terminal_argv` with `interpreter` in place of /bin/sh: the production script, run as is."""
    argv = winproc.terminal_argv(program)
    return [interpreter, "-c", argv[2], interpreter, *argv[4:]]


# Reports what its terminal gives it, counts SIGWINCH, and ends after one line of input.
_PROBE = """\
import itertools, os, signal, sys
os.close(os.open("/dev/tty", os.O_RDWR))
print("session leader", os.getsid(0) == os.getpid(), flush=True)
print("size", *os.get_terminal_size(), flush=True)
count = itertools.count(1)
report = lambda *_: print("winch", next(count), *os.get_terminal_size(), flush=True)
signal.signal(signal.SIGWINCH, report)
print("ready", flush=True)
sys.stdin.readline()
"""


@posix_only
def test_the_program_leads_a_session_whose_controlling_terminal_is_the_pty(tmp_path: Path) -> None:
    """Opening /dev/tty fails with ENXIO without the trampoline's reopen: a session leader that
    only inherited the slave has no controlling terminal."""
    assert sys.platform != "win32"
    env = winproc.scrub_env(os.environ)
    pty = winproc.start_pty([sys.executable, "-c", _PROBE], cwd=tmp_path, env=env, cols=91, rows=27)
    seen = bytearray()
    try:
        _read(pty.read, seen, b"ready")
        assert b"session leader True" in seen and b"size 91 27" in seen
        with pytest.raises(ValueError):
            pty.resize(501, 30)
        pty.resize(100, 30)
        _read(pty.read, seen, b"winch 1 100 30")
        pty.nudge()  # the same size, so only the signal
        _read(pty.read, seen, b"winch 2 100 30")
        pty.write(b"\n")
        _read(pty.read, seen, None)  # the program ended, and no slave end is open
        assert pty.wait(HANG_GUARD_S) == 0
        assert pty.read() == b""
    finally:
        pty.terminate()
        pty.release()


@posix_only
@pytest.mark.parametrize("interrupt", ["ctrl-c", "kill"])
def test_ctrl_c_ends_the_program_and_the_login_shell_takes_the_terminal(
    tmp_path: Path, interpreter: str, interrupt: str
) -> None:
    """bash, unlike dash, gives up the rest of its script once a job-control job dies of
    SIGINT; the login shell must start all the same."""
    assert sys.platform != "win32"
    agent = _agent(tmp_path, 'echo "$$ sleeping"\nexec sleep 60\n')
    env = {**winproc.scrub_env(os.environ), "SHELL": "/bin/sh"}
    argv = _terminal_argv(interpreter, agent)
    pty = winproc.start_pty(argv, cwd=tmp_path, env=env, cols=80, rows=24)
    seen = bytearray()
    try:
        _read(pty.read, seen, b" sleeping")
        assert not pty.foreground_is_shell()  # the program holds the terminal
        if interrupt == "ctrl-c":
            pty.write(b"\x03")
        else:
            os.kill(int(seen.split()[0]), signal.SIGINT)
        _settles(pty.foreground_is_shell)
        pty.write(b"echo up-42\n")
        _read(pty.read, seen, b"up-42", times=2)  # the echoed line, then the shell's answer
        assert pty.foreground_is_shell()
        pty.write(b"exit\n")
        _read(pty.read, seen, None)
        assert pty.wait(HANG_GUARD_S) == 0
        assert pty.read() == b""
        pty.terminate()
        assert pty.job.active_processes() == 0
    finally:
        pty.terminate()
        pty.release()


# Reports whether SIGINT reached it at its default (an ignored one would have stayed ignored
# across exec, and Python would keep it so), counts each SIGCONT, stops itself on each "stop"
# line, and ends on any other line.
_STOPPABLE = """\
import itertools, os, signal, sys
default = signal.getsignal(signal.SIGINT) is signal.default_int_handler
print("sigint", "default" if default else "ignored", flush=True)
signal.signal(signal.SIGINT, signal.SIG_DFL)
count = itertools.count(1)
signal.signal(signal.SIGCONT, lambda *_: print("resumed", next(count), flush=True))
print("ready", flush=True)
while sys.stdin.readline() == "stop\\n":
    os.kill(os.getpid(), signal.SIGTSTP)
print("done", flush=True)
"""


@posix_only
@pytest.mark.parametrize("ending", [b"\n", b"\x03"], ids=["finishes", "ctrl-c"])
def test_a_stopped_program_resumes_in_the_foreground_until_it_ends(
    tmp_path: Path, interpreter: str, ending: bytes
) -> None:
    """A stopped program would be left with no shell job to resume it: the terminal script
    resumes it at once, each time, and the login shell starts only once it has ended."""
    assert sys.platform != "win32"
    program = f"exec {shlex.quote(sys.executable)} -c {shlex.quote(_STOPPABLE)}\n"
    env = {**winproc.scrub_env(os.environ), "SHELL": "/bin/sh"}
    argv = _terminal_argv(interpreter, _agent(tmp_path, program))
    pty = winproc.start_pty(argv, cwd=tmp_path, env=env, cols=80, rows=24)
    seen = bytearray()
    try:
        _read(pty.read, seen, b"ready")
        assert b"sigint default" in seen
        for resumed in (b"resumed 1", b"resumed 2"):
            pty.write(b"\x1a")  # Ctrl+Z: the kernel stops the foreground group
            _read(pty.read, seen, resumed)  # the program's own output still reaches the terminal
            assert not pty.foreground_is_shell()
        pty.write(b"stop\n")  # the program stops itself, as a suspending CLI does
        _read(pty.read, seen, b"resumed 3")
        assert not pty.foreground_is_shell()
        pty.write(ending)
        _settles(pty.foreground_is_shell)
        pty.write(b"echo up-42\n")
        _read(pty.read, seen, b"up-42", times=2)  # the echoed line, then the shell's answer
        pty.write(b"exit 3\n")
        _read(pty.read, seen, None)
        assert pty.wait(HANG_GUARD_S) == 3
        assert (b"done" in seen) is (ending == b"\n")
    finally:
        pty.terminate()
        pty.release()


@posix_only
def test_a_plain_shell_tab_is_the_login_shell(tmp_path: Path, interpreter: str) -> None:
    assert sys.platform != "win32"
    env = {**winproc.scrub_env(os.environ), "SHELL": "/bin/sh"}
    pty = winproc.start_pty(
        _terminal_argv(interpreter, None), cwd=tmp_path, env=env, cols=80, rows=24
    )
    seen = bytearray()
    try:
        _settles(pty.foreground_is_shell)
        pty.write(b"echo up-42\n")
        _read(pty.read, seen, b"up-42", times=2)
        pty.write(b"exit 5\n")
        _read(pty.read, seen, None)
        assert pty.wait(HANG_GUARD_S) == 5
    finally:
        pty.terminate()
        pty.release()


@posix_only
def test_once_wait_reaps_the_leader_ending_the_terminal_signals_nothing_at_its_group_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A reaped leader's pid, its group's id, can go to a new session leader at once."""
    assert sys.platform != "win32"
    env = winproc.scrub_env(os.environ)
    pty = winproc.start_pty(["/bin/sh", "-c", "exit 0"], cwd=tmp_path, env=env, cols=80, rows=24)
    sent: list[tuple[int, int]] = []
    killpg = os.killpg

    def recorded(group: int, sig: int) -> None:
        sent.append((group, sig))
        killpg(group, sig)

    try:
        _read(pty.read, bytearray(), None)
        assert pty.wait(HANG_GUARD_S) == 0
        monkeypatch.setattr(winproc.os, "killpg", recorded)
        pty.terminate()
        pty.release()
        assert [sig for group, sig in sent if group == pty.pid and sig] == []
    finally:
        pty.terminate()
        pty.release()


@posix_only
def test_terminate_returns_with_a_leader_that_ignores_the_hang_up_reaped(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    argv = ["/bin/sh", "-c", "trap '' HUP; echo ready; exec sleep 60"]
    env = winproc.scrub_env(os.environ)
    pty = winproc.start_pty(argv, cwd=tmp_path, env=env, cols=80, rows=24)
    try:
        _read(pty.read, bytearray(), b"ready")
        pty.terminate()  # waits out HANGUP_GRACE_S, as the leader ignores SIGHUP
        assert pty.process.returncode is not None
        assert pty.job.active_processes() == 0
    finally:
        pty.terminate()
        pty.release()


@posix_only
@pytest.mark.parametrize("end", ["terminate", "release"])
def test_ending_the_terminal_ends_the_shell_and_a_foreground_program_that_ignores_the_hang_up(
    tmp_path: Path, end: str
) -> None:
    assert sys.platform != "win32"
    agent = _agent(tmp_path, "trap '' HUP\necho \"$$ sleeping\"\nexec sleep 60\n")
    env = {**winproc.scrub_env(os.environ), "SHELL": "/bin/sh"}
    pty = winproc.start_pty(winproc.terminal_argv(agent), cwd=tmp_path, env=env, cols=80, rows=24)
    seen = bytearray()
    group = 0
    try:
        _read(pty.read, seen, b" sleeping")
        group = int(seen.split()[0])  # the program leads its own process group

        def drain() -> None:
            while chunk := pty.read():
                seen.extend(chunk)

        reader = threading.Thread(target=drain, daemon=True)
        reader.start()
        # Either one ends the read waiting on the master too.
        _bounded(lambda: getattr(pty, end)() or b"")
        reader.join(HANG_GUARD_S)
        assert not reader.is_alive()
        _settles(lambda: _group_gone(group))
        assert pty.job.active_processes() == 0 and pty.wait(0) is not None
        assert pty.read() == b""
        with pytest.raises(OSError) as closed:
            pty.write(b"x")
        assert closed.value.errno == errno.EBADF
        assert not pty.foreground_is_shell()
        pty.nudge()
        pty.terminate()
    finally:
        pty.terminate()
        pty.release()
        pty.release()
        if group:
            with suppress(ProcessLookupError):
                os.killpg(group, signal.SIGKILL)


@posix_only
@pytest.mark.parametrize(
    ("argv", "cols", "rows"),
    [
        ([], 80, 24),
        (["/bin/true"], 1, 24),
        (["/bin/true"], 501, 24),
        (["/bin/true"], 80, 0),
        (["/bin/true"], 80, 201),
        (["/bin/true"], 80, True),
    ],
    ids=["empty", "narrow", "wide", "flat", "tall", "bool"],
)
def test_start_pty_refuses_before_anything_starts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, argv: list[str], cols: int, rows: int
) -> None:
    assert sys.platform != "win32"
    monkeypatch.setattr(winproc.os, "openpty", lambda: pytest.fail("a pty was opened"))
    with pytest.raises(ValueError):
        winproc.start_pty(argv, cwd=tmp_path, env={}, cols=cols, rows=rows)


@posix_only
def test_a_start_that_fails_closes_both_ends_of_the_pty(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert sys.platform != "win32"
    opened: list[int] = []
    openpty = os.openpty

    def recorded() -> tuple[int, int]:
        ends = openpty()
        opened.extend(ends)
        return ends

    monkeypatch.setattr(winproc.os, "openpty", recorded)
    with pytest.raises(OSError):
        winproc.start_pty(["/bin/true"], cwd=tmp_path / "missing", env={}, cols=80, rows=24)
    assert len(opened) == 2
    for fd in opened:
        with pytest.raises(OSError) as closed:
            os.fstat(fd)
        assert closed.value.errno == errno.EBADF
