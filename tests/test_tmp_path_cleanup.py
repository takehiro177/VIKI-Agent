"""tests/conftest.py's `tmp_path` removes a passed test's folders and keeps a failed test's.

Each probe runs in a pytest subprocess with this repo's conftest loaded as a plugin,
so the override applies to a file that lives outside `tests/`.
"""

from __future__ import annotations

import os
import stat
import sys
import tempfile
from pathlib import Path

import pytest

from tests.conftest import _clear_readonly_and_retry
from viki_agent import winproc

TESTS = Path(__file__).parent
REPO = TESTS.parent

# Runs inside the throwaway session. It needs the parts of the real conditions that make removal
# hard or dangerous: a read-only file (git's object files on Windows), a junction on Windows or a
# symlink elsewhere to a folder outside the test's own, and a folder made beside `tmp_path`.
PROBE = """
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest


def _record(name, home):
    (Path(os.environ["CR_RECORD"]) / name).write_text(str(home), encoding="utf-8")


def test_fails(tmp_path):
    (tmp_path / "evidence.txt").write_text("x", encoding="utf-8")
    _record("fails", tmp_path.parent)
    assert False


@pytest.fixture
def broken(tmp_path):
    _record("errors", tmp_path.parent)
    raise RuntimeError("setup fails")


def test_errors(broken):
    pass


def test_skips(tmp_path):
    (tmp_path / "left.txt").write_text("x", encoding="utf-8")
    _record("skips", tmp_path.parent)
    pytest.skip("skipped in its body")


def test_patches_lstat(monkeypatch, tmp_path):
    # monkeypatch is set up first, so it is undone after tmp_path's fixture: a removal in the
    # fixture's own teardown would run with this one-argument fake in place.
    def lstat(path):
        raise OSError("patched")

    monkeypatch.setattr(os, "lstat", lstat)
    (tmp_path / "left.txt").write_text("x", encoding="utf-8")
    _record("lstat", tmp_path.parent)


@pytest.fixture
def breaks_on_teardown():
    yield
    raise RuntimeError("teardown fails")


def test_teardown_fails(breaks_on_teardown, tmp_path):
    (tmp_path / "left.txt").write_text("x", encoding="utf-8")
    _record("teardown", tmp_path.parent)


def test_passes(tmp_path):
    readonly = tmp_path / "objects" / "ab" / "object"
    readonly.parent.mkdir(parents=True)
    readonly.write_text("x", encoding="utf-8")
    readonly.chmod(stat.S_IREAD)
    link, outside = tmp_path / "link", Path(os.environ["CR_OUTSIDE"])
    if sys.platform == "win32":
        subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(outside)],
            cwd=tmp_path, check=True, capture_output=True,
        )
    else:
        link.symlink_to(outside, target_is_directory=True)
    beside = tmp_path.parent / "beside"
    beside.mkdir()
    (beside / "file.txt").write_text("x", encoding="utf-8")
    _record("passes", tmp_path.parent)
"""


@pytest.mark.skipif(sys.platform != "win32", reason="Windows path length limit")
def test_windows_default_leaves_room_for_a_second_copy_of_the_workspace_path(
    tmp_path: Path, pytestconfig: pytest.Config, tmp_path_factory: pytest.TempPathFactory
) -> None:
    worker = getattr(pytestconfig, "workerinput", {})
    if os.environ.get("PYTEST_DEBUG_TEMPROOT") or (
        pytestconfig.getoption("basetemp") is not None and not worker.get("default_basetemp")
    ):
        assert tmp_path.is_relative_to(tmp_path_factory.getbasetemp())
        return
    # A transcript path embeds the workspace path again in its project folder name.
    temp = Path(tempfile.gettempdir()).resolve()
    assert len(str(tmp_path.relative_to(temp))) <= 28
    assert tmp_path.name.startswith("test_win")


def _run_probe(tmp_path: Path, source: str, *options: str) -> tuple[str, str]:
    probe = tmp_path / "probe"
    probe.mkdir()
    (probe / "test_probe.py").write_text(source, encoding="utf-8")
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in {"PYTEST_ADDOPTS", "PYTEST_DEBUG_TEMPROOT"}
        and not key.startswith("PYTEST_XDIST")
    }
    env |= {
        "PYTHONPATH": str(TESTS),
        "CR_RECORD": str(tmp_path / "record"),
        "CR_OUTSIDE": str(tmp_path / "outside"),
        "TMPDIR": str(tmp_path),
    }
    # Stop collection at the probe. Entries in the system temp directory can vanish mid-scan.
    result = winproc.run(
        [
            sys.executable, "-m", "pytest", "-q", "-p", "conftest", "-p", "no:cacheprovider",
            "-c", str(REPO / "pyproject.toml"), f"--rootdir={REPO}", f"--confcutdir={probe}",
            *options, str(probe / "test_probe.py"),
        ],
        cwd=REPO, env=env, timeout=120,
    )  # fmt: skip
    return result.stdout, result.stderr


@pytest.mark.skipif(sys.platform != "win32", reason="Windows short temp root")
@pytest.mark.parametrize("empty", [False, True])
def test_windows_leaves_a_replaced_temp_root_alone(tmp_path: Path, empty: bool) -> None:
    source = """
from pathlib import Path

def test_swap(tmp_path):
    home = tmp_path.parent
    root = home.parent
    assert root.parent == Path(__file__).resolve().parents[1]
    root.rename(root.with_name("original"))
    root.mkdir()
    if not EMPTY:
        home.mkdir()
        (home / "keep").touch()
        (root / "keep").touch()
    Path(__file__).with_name("home").write_text(str(home), encoding="utf-8")
"""
    stdout, stderr = _run_probe(tmp_path, f"EMPTY = {empty}\n" + source)
    assert "1 passed" in stdout, stdout
    home = Path((tmp_path / "probe" / "home").read_text(encoding="utf-8"))
    assert home.parent.is_dir(), stderr
    if not empty:
        assert (home.parent / "keep").is_file()
        assert (home / "keep").is_file()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows file locks")
@pytest.mark.parametrize("locked", [False, True])
def test_windows_reports_where_it_kept_leftovers(tmp_path: Path, locked: bool) -> None:
    # A passing test can leave a file open until a reference cycle is collected. A live
    # handle instead keeps the entire tree in place, including the failing test's evidence.
    source = """
import gc
from pathlib import Path

handles = []

def test_pass(tmp_path, tmp_path_factory):
    gc.disable()
    handle = (tmp_path / "held").open("wb")
    cycle = [handle]
    cycle.append(cycle)
    if LOCKED:
        handles.append(handle)
    for key, path in [("root", tmp_path.parent.parent), ("base", tmp_path_factory.getbasetemp())]:
        Path(__file__).with_name(key).write_text(str(path), encoding="utf-8")

def test_fail(tmp_path):
    (tmp_path / "evidence").touch()
    assert False
"""
    stdout, stderr = _run_probe(tmp_path, f"LOCKED = {locked}\n" + source)
    assert "1 failed, 1 passed" in stdout, stdout
    root = Path((tmp_path / "probe" / "root").read_text(encoding="utf-8"))
    base = Path((tmp_path / "probe" / "base").read_text(encoding="utf-8"))
    kept = root if locked else base / root.name
    assert root.exists() == locked
    assert str(kept) in stderr
    assert list(kept.glob("*/test_pass/held"))
    assert list(kept.glob("*/test_fail/evidence"))


def test_a_passed_tests_folders_go_and_a_failed_or_unfinished_tests_stay(tmp_path: Path) -> None:
    record, outside = tmp_path / "record", tmp_path / "outside"
    record.mkdir()
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    stdout, _ = _run_probe(tmp_path, PROBE, f"--basetemp={tmp_path / 'basetemp'}")
    # The teardown probe passes its body and then errors in teardown: counted as both.
    assert "1 failed, 3 passed, 1 skipped, 2 errors" in stdout, stdout
    homes = {item.name: Path(item.read_text(encoding="utf-8")) for item in record.iterdir()}
    assert all(home.parent == tmp_path / "basetemp" for home in homes.values())
    assert len(set(homes.values())) == 6, homes  # no private parent's name is handed out twice
    # The failed test keeps its file; an error before the call keeps its folder too.
    assert (homes["fails"] / "test_fails" / "evidence.txt").is_file()
    assert homes["errors"].is_dir()
    # A test skipped in its body did not fail: its private parent goes.
    assert not homes["skips"].exists(), sorted(homes["skips"].rglob("*"))
    # A test whose fake `os.lstat` outlives the fixture's own teardown still has its parent removed
    # (and no error of its own: the summary above counts only the two expected).
    assert not homes["lstat"].exists(), sorted(homes["lstat"].rglob("*"))
    # A teardown that failed after a passing body keeps the folder.
    assert (homes["teardown"] / "test_teardown_fails" / "left.txt").is_file()
    # The passed test's private parent holds `tmp_path`, its read-only file, its link and the
    # folder made beside `tmp_path`; all are gone, and the link's target is not.
    assert not homes["passes"].exists(), sorted(homes["passes"].rglob("*"))
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "keep"


def test_the_removal_handler_leaves_a_link_and_what_it_points_to_alone(tmp_path: Path) -> None:
    # Called as `shutil.rmtree(onexc=...)` calls it. Acting on a link is wrong: on POSIX
    # `os.chmod` follows a symlink and changes the read-only folder outside the private parent;
    # on Windows the retry removes the junction (its mode check cannot see that, the link does).
    home, outside = tmp_path / "home", tmp_path / "outside"
    home.mkdir()
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    outside.chmod(stat.S_IREAD | stat.S_IEXEC)
    link = home / "link"
    try:
        if sys.platform == "win32":
            done = winproc.run(
                ["cmd", "/c", "mklink", "/J", str(link), str(outside)], cwd=home, timeout=10.0
            )
            if done.returncode != 0:
                pytest.skip("this volume refuses junctions")
        else:
            link.symlink_to(outside, target_is_directory=True)
        before = os.stat(outside).st_mode
        _clear_readonly_and_retry(os.unlink, str(link), PermissionError())
        assert os.stat(outside).st_mode == before
        assert os.path.lexists(link)
        assert (outside / "keep.txt").read_text(encoding="utf-8") == "keep"
    finally:
        outside.chmod(stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)  # let the fixture remove it
