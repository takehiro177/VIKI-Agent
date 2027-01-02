"""Shared fixtures. This directory is on sys.path, so tests import `replay` directly."""

from __future__ import annotations

import contextlib
import gc
import itertools
import json
import os
import re
import secrets
import shutil
import stat
import sys
import tempfile
from collections.abc import Callable, Generator, Iterator, Sequence
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from viki_agent import protection, workspaces

from replay import Entry

if TYPE_CHECKING:
    from xdist.workermanage import WorkerController

TESTS = Path(__file__).parent
FAKE_CLAUDE = TESTS / "fake_claude.py"

# Per phase ("setup", "call", "teardown"): did it fail?
_OUTCOME = pytest.StashKey[dict[str, bool]]()
# The private parent of the test's `tmp_path`, set by the fixture, removed by the teardown hook.
_HOME = pytest.StashKey[Path]()
_SHORT_ROOT = pytest.StashKey[tuple[Path, Path, os.stat_result]]()
_COUNTER = itertools.count()


def pytest_configure(config: pytest.Config) -> None:
    if sys.platform != "win32":
        # Directories a test makes with mkdir() must be private, as Windows' per-user temp is.
        # Production creates its own private files and directories explicitly; some POSIX tests
        # of those sites use the desktop_umask fixture, and the rest set umask 022 themselves.
        os.umask(0o077)
        # pytest resolves its own base temp, so tmp_path never holds a link, but tests that call
        # tempfile.mkdtemp() directly (test_history_media_app) do not get that. On macOS $TMPDIR
        # lies under /var, a link to /private/var, so resolve tempfile's own directory too.
        tempfile.tempdir = os.path.realpath(tempfile.gettempdir())


@pytest.hookimpl(wrapper=True, tryfirst=True)
def pytest_runtest_makereport(
    item: pytest.Item, call: pytest.CallInfo[None]
) -> Generator[None, pytest.TestReport, pytest.TestReport]:
    report = yield
    item.stash.setdefault(_OUTCOME, {})[report.when or ""] = report.failed
    return report


def _clear_readonly_and_retry(
    function: Callable[..., object], path: str, exc: BaseException
) -> None:
    """shutil.rmtree's `onexc`: make one read-only file or folder writable and remove it again.

    Removal is best effort and must never fail a test that passed, so every other error, and a
    second failure, is dropped. A link or junction is left alone: the rule is never to act on
    what it points to.
    """
    if function not in (os.unlink, os.rmdir) or not isinstance(exc, PermissionError):
        return
    try:
        if os.path.islink(path) or os.path.isjunction(path):
            return
        os.chmod(path, stat.S_IWRITE)
        function(path)
    except OSError:
        pass


@pytest.hookimpl(optionalhook=True)
def pytest_configure_node(node: WorkerController) -> None:
    # xdist sets --basetemp on every local worker. Only the controller knows who requested it.
    node.workerinput["default_basetemp"] = node.config.getoption("basetemp") is None


@pytest.fixture(scope="session")
def _short_tmp_root(
    pytestconfig: pytest.Config, tmp_path_factory: pytest.TempPathFactory
) -> Path | None:
    """Keep room for transcript paths that include an encoded copy of the workspace path."""
    if sys.platform != "win32" or os.environ.get("PYTEST_DEBUG_TEMPROOT"):
        return None
    worker = getattr(pytestconfig, "workerinput", {})
    if not worker.get("default_basetemp", pytestconfig.getoption("basetemp") is None):
        return None
    base = tmp_path_factory.getbasetemp()
    root = Path(tempfile.mkdtemp(prefix="v-")).resolve()
    pytestconfig.stash[_SHORT_ROOT] = (root, base / root.name, root.lstat())
    return root


def _short_root_unchanged(config: pytest.Config) -> bool:
    # A replacement at the same path, even a junction to the original, isn't ours.
    paths = config.stash.get(_SHORT_ROOT, None)
    if paths is None:
        return True
    root, _, original = paths
    try:
        return os.path.samestat(original, root.lstat())
    except OSError:
        return False


@pytest.hookimpl(tryfirst=True)
def pytest_sessionfinish(session: pytest.Session) -> None:
    # After the last test's teardown hook, before pytest applies its retention policy.
    paths = session.config.stash.get(_SHORT_ROOT, None)
    if paths is None or not _short_root_unchanged(session.config):
        return
    root, destination, _ = paths
    with contextlib.suppress(OSError):
        root.rmdir()
        return

    gc.collect()  # Let unreachable SQLite connections release their file handles.
    if not _short_root_unchanged(session.config):
        return
    try:
        root.rename(destination)  # Windows refuses to overwrite an existing destination.
    except OSError as exc:
        print(f"pytest temp files left in {root} ({exc})", file=sys.stderr)
    else:
        print(f"pytest temp files moved from {root} to {destination}", file=sys.stderr)


@pytest.fixture
def tmp_path(
    request: pytest.FixtureRequest,
    tmp_path_factory: pytest.TempPathFactory,
    _short_tmp_root: Path | None,
) -> Path:
    """pytest's `tmp_path`, in a short private parent that is removed unless the test failed.

    pytest's own policy is not enough: it removes the folder with `rmtree(..., ignore_errors=True)`,
    which on Windows silently leaves a folder holding git's read-only object files, and it removes
    nothing at all at session end when `--basetemp` is given. Many tests also build folders and
    files beside `tmp_path` (in `tmp_path.parent`); with a private parent those go too. A failed
    test, or one that errored before it ran, keeps its folders. The fixture removes nothing itself:
    `pytest_runtest_teardown` does, once every fixture of the test is finalized.
    """
    # A per-process counter, not pytest's numbering, which hands a removed folder's name out again:
    # a late write from a finished test must never land in the next test's folder.
    parent = f"p{next(_COUNTER)}"
    name = re.sub(r"\W", "_", request.node.name)[:30]
    if _short_tmp_root is None:
        home = tmp_path_factory.mktemp(parent, numbered=False)
    else:
        if not _short_root_unchanged(request.config):
            pytest.fail("Windows temporary root was removed or replaced")
        home = _short_tmp_root / parent
        home.mkdir(mode=0o700)
        name = name[:10]
    path = home / name
    path.mkdir()
    request.node.stash[_HOME] = home
    return path


@pytest.hookimpl(wrapper=True)
def pytest_runtest_teardown(item: pytest.Item, nextitem: pytest.Item | None) -> Generator[None]:
    # After the yield every fixture is finalized, `monkeypatch` too: a test's patch of an `os`
    # function (a fake `lstat`) must not be active while files are removed. A teardown that
    # raised never gets here, so its folders stay.
    yield
    home = item.stash.get(_HOME, None)
    failed = item.stash.get(_OUTCOME, {})
    if home is not None and "setup" in failed and "call" in failed and not any(failed.values()):
        if not _short_root_unchanged(item.config):
            return
        with contextlib.suppress(OSError):  # best effort: a folder left behind never fails a test
            shutil.rmtree(home, onexc=_clear_readonly_and_retry)


@pytest.fixture
def desktop_umask() -> Iterator[None]:
    """A desktop's usual umask, under which a missing explicit mode shows up as 0755 or 0644."""
    previous = os.umask(0o022)
    try:
        yield
    finally:
        os.umask(previous)


@pytest.fixture(scope="session", autouse=True)
def posix_key_source() -> Iterator[None]:
    """On POSIX, seal with a random per-session key; production reads it from the OS keychain.

    Tests never touch a real keychain. Windows ignores the source: DPAPI needs no key.
    """
    if sys.platform == "win32":
        yield
        return
    key = secrets.token_bytes(32)
    protection.set_key_source(lambda: key)
    try:
        yield
    finally:
        protection.set_key_source(None)


@pytest.fixture(autouse=True)
def posix_keychain_stub(posix_key_source: None) -> Iterator[None]:
    """On POSIX, a launcher run in a test re-installs the session key, and any source a test
    installs is undone after it.

    A generator fixture that saves and restores by hand, not monkeypatch. An autouse fixture
    that requests monkeypatch sets it up before a test's own fixtures, so monkeypatch, one
    object shared with the test, is torn down after them: every patch the test itself made would
    then stay active through its other fixtures' teardown.
    """
    if sys.platform == "win32":
        yield
        return
    # Tests never reach a real keychain; the opt-in keychain-marked test builds its source
    # through protection._keychain_source directly, so this stub does not affect it.
    installed = protection._key_source
    saved_keychain_source = protection.keychain_source
    protection.keychain_source = lambda data_dir: installed
    try:
        yield
    finally:
        protection.keychain_source = saved_keychain_source
        protection._key_source = installed


@pytest.fixture(scope="session", autouse=True)
def no_real_codex(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    """A chat's start asks whether Codex is ready, which would run the developer's own Codex. A
    test that wants one names it in `VIKI_CODEX_CLI`."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("VIKI_CODEX_CLI", str(tmp_path_factory.getbasetemp() / "no-codex.exe"))
        yield


@pytest.fixture(scope="session", autouse=True)
def no_real_copilot(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    """Only tests that name a scripted CLI may start Copilot, even for an account check."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("VIKI_COPILOT_CLI", str(tmp_path_factory.getbasetemp() / "no-copilot.exe"))
        yield


@pytest.fixture(scope="session", autouse=True)
def posix_system_deny(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    """On POSIX, let tests register folders in pytest's temp directory.

    Its base lies under /tmp (or /private/var on macOS), which the fixed deny set refuses; the
    Windows tests keep TEMP out of their hand-built environments the same way. Only the fixed
    entries holding the base are dropped, and tests of the full list restore it themselves.
    """
    if sys.platform == "win32":
        yield
        return
    base = Path(os.path.realpath(tmp_path_factory.getbasetemp()))
    full = workspaces.SYSTEM_DENY
    workspaces.SYSTEM_DENY = tuple(
        spec for spec in full if not base.is_relative_to(os.path.realpath(spec[0]))
    )
    try:
        yield
    finally:
        workspaces.SYSTEM_DENY = full


@pytest.fixture
def fake_cli() -> list[str]:
    """The `cli` prefix for build_argv that runs fake_claude.py instead of claude.exe."""
    return [sys.executable, str(FAKE_CLAUDE)]


@pytest.fixture
def write_script(tmp_path: Path) -> Callable[[Sequence[Entry]], Path]:
    def write(entries: Sequence[Entry]) -> Path:
        path = tmp_path / "script.jsonl"
        with path.open("w", encoding="utf-8") as fh:
            for entry in entries:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return path

    return write
