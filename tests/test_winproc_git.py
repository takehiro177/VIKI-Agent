"""Git executable lookup uses explicit absolute PATH entries, without cwd fallback."""

from __future__ import annotations

import ntpath
import os
import shlex
import shutil
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from viki_agent import winproc

# The options every Git child gets before its subcommand, so it reads the history the commit
# objects record: no replace ref, no commit-graph cache, and no notice about the grafts file.
HISTORY = [
    "-c",
    "core.useReplaceRefs=false",
    "-c",
    "core.commitGraph=false",
    "-c",
    "advice.graftFileDeprecated=false",
    "-c",
    "diff.ignoreSubmodules=none",
]
BASE = ["--no-optional-locks", "-c", "core.quotepath=off", *HISTORY]


def _history_env() -> dict[str, str]:
    """The variables every Git child gets: replace refs ignored, the grafts file at null."""
    return {"GIT_NO_REPLACE_OBJECTS": "1", "GIT_GRAFT_FILE": os.devnull}


def _git_file(folder: Path, platform: str = sys.platform) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    exe = folder / ("git.exe" if platform == "win32" else "git")
    exe.touch()
    exe.chmod(0o700)
    return exe


@pytest.mark.parametrize("platform", ["win32", "linux", "darwin"])
def test_git_skips_cwd_and_relative_path_entries_without_changing_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, platform: str
) -> None:
    server = tmp_path / "server"
    child = tmp_path / "child"
    _git_file(server, platform)
    _git_file(child, platform)
    _git_file(server / "relative", platform)
    first = _git_file(tmp_path / "first", platform)
    _git_file(tmp_path / "second", platform)
    monkeypatch.chdir(server)
    monkeypatch.setattr(winproc, "sys", SimpleNamespace(platform=platform))
    sep = ntpath.pathsep if platform == "win32" else os.pathsep
    env = {
        "PATH": sep.join(("", ".", "relative", str(first.parent), str(tmp_path / "second"))),
        "NoDefaultCurrentDirectoryInExePath": "synthetic-existing",
        "GIT_CONFIG_GLOBAL": "synthetic-config",
        "PATHEXT": ".CMD;.BAT;.EXE",
    }
    before = dict(env)
    monkeypatch.setattr(winproc.os, "environ", env)
    calls: list[tuple[list[str], object, object]] = []

    def run(argv: list[str], **kwargs: object) -> SimpleNamespace:
        calls.append((argv, kwargs["cwd"], kwargs["timeout"]))
        return SimpleNamespace(returncode=0, stdout="synthetic-output\n", stderr="")

    monkeypatch.setattr(winproc, "run", run)
    assert winproc.git(child, "status", "--porcelain", timeout=0.04) == "synthetic-output\n"
    assert calls == [
        (
            [str(first), *BASE, "status", "--porcelain"],
            child,
            0.04,
        )
    ]
    assert env == before


@pytest.mark.parametrize("entry", [None, "", ".", "relative", "C:relative", "\\root-relative"])
def test_git_refuses_missing_empty_or_relative_path_before_validation_or_launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, entry: str | None
) -> None:
    _git_file(tmp_path)
    _git_file(tmp_path / "relative")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(winproc.os, "environ", {} if entry is None else {"PATH": entry})
    monkeypatch.setattr(winproc, "run", lambda *args, **kwargs: pytest.fail("launched fallback"))
    monkeypatch.setattr(
        winproc, "resolve_exe", lambda *args: pytest.fail("validated a relative candidate")
    )
    with pytest.raises(FileNotFoundError, match="git"):
        winproc.git(tmp_path, "--version")


@pytest.mark.parametrize("invalid", ["missing", "directory", "denied"])
def test_git_skips_unavailable_candidates_and_preserves_failure_reporting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, invalid: str
) -> None:
    first = tmp_path / "first"
    first.mkdir()
    native = "git.exe" if sys.platform == "win32" else "git"
    if invalid == "directory":
        (first / native).mkdir()
    second = _git_file(tmp_path / "second")
    monkeypatch.setenv("PATH", os.pathsep.join((str(first), str(second.parent))))
    resolve = winproc.resolve_exe

    def validate(path: Path) -> Path:
        if invalid == "denied" and path.parent == first:
            raise PermissionError("synthetic denied entry")
        return resolve(path)

    seen: list[list[str]] = []

    def run(argv: list[str], **kwargs: object) -> SimpleNamespace:
        seen.append(argv)
        return SimpleNamespace(returncode=2, stdout="", stderr="synthetic failure\n")

    monkeypatch.setattr(winproc, "resolve_exe", validate)
    monkeypatch.setattr(winproc, "run", run)
    with pytest.raises(RuntimeError, match="^git status failed: synthetic failure$"):
        winproc.git(tmp_path, "status")
    assert seen[0][0] == str(second)


def test_git_missing_absolute_candidates_do_not_fall_back_to_cwd(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _git_file(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PATH", str(tmp_path / "missing"))
    monkeypatch.setattr(winproc, "run", lambda *args, **kwargs: pytest.fail("launched fallback"))
    with pytest.raises(FileNotFoundError, match="git"):
        winproc.git(tmp_path, "--version")


@pytest.mark.parametrize("entry", ['"{}"', " {}", ' "{}"'])
def test_git_windows_accepts_quoted_path_entries_and_ignores_batch_pathext(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, entry: str
) -> None:
    shim = tmp_path / "shims"
    shim.mkdir()
    for name in ("git.cmd", "git.bat", "git"):
        (shim / name).touch()
    exe = _git_file(tmp_path / "path with spaces", "win32")
    monkeypatch.setattr(winproc, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setenv("PATH", ntpath.pathsep.join((str(shim), entry.format(exe.parent))))
    monkeypatch.setenv("PATHEXT", ".CMD;.BAT")
    seen: list[list[str]] = []

    def run(argv: list[str], **kwargs: object) -> SimpleNamespace:
        seen.append(argv)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(winproc, "run", run)
    winproc.git(tmp_path, "--version")
    assert seen[0][0] == str(exe)


UNTRUSTED = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "log.showSignature=false",
    "-c",
    "safe.bareRepository=explicit",
]
SETTINGS_READ = ["config", "--list", "--name-only", "-z"]


def _untrusted_rig(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, listing: str, *, read_code: int = 0
) -> tuple[str, dict[str, str], list[tuple[list[str], dict[str, Any]]]]:
    """A git on PATH, a small environment, and a `run` that answers the settings read with
    `listing` and records every launch."""
    exe = str(_git_file(tmp_path / "bin"))
    env = {"PATH": str(tmp_path / "bin"), "SYNTHETIC": "kept"}
    monkeypatch.setattr(winproc.os, "environ", env)
    calls: list[tuple[list[str], dict[str, Any]]] = []

    def run(argv: list[str], **kwargs: Any) -> SimpleNamespace:
        calls.append((argv, kwargs))
        if argv[-len(SETTINGS_READ) :] == SETTINGS_READ:
            return SimpleNamespace(returncode=read_code, stdout=listing, stderr="synthetic")
        return SimpleNamespace(returncode=0, stdout="ok\n", stderr="")

    monkeypatch.setattr(winproc, "run", run)
    return exe, env, calls


def test_untrusted_git_switches_off_every_filter_driver_and_every_transport(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    listing = "\0".join(
        (
            "filter.lfs.clean",
            "filter.lfs.process",
            "core.autocrlf",
            "filter.clean",  # no driver name: Git ignores it
            "filter.a.b.smudge",  # the driver is `a.b`
            "filter.lfs.required",
            "",
        )
    )
    exe, env, calls = _untrusted_rig(tmp_path, monkeypatch, listing)
    with winproc.untrusted_git():
        assert winproc.git(tmp_path, "status", "--porcelain", timeout=0.04) == "ok\n"
    base = [exe, *BASE, *UNTRUSTED]
    hardened = {
        **env,
        "GIT_ALLOW_PROTOCOL": "none",
        "GIT_NO_LAZY_FETCH": "1",
        **_history_env(),
    }
    off = [
        part
        for name in ("lfs", "a.b")
        for setting in ("clean=", "smudge=", "process=", "required=false")
        for part in ("-c", f"filter.{name}.{setting}")
    ]
    assert [(argv, kwargs["env"]) for argv, kwargs in calls] == [
        ([*base, *SETTINGS_READ], hardened),
        ([*base, *off, "status", "--porcelain"], hardened),
    ]
    assert env == {"PATH": str(tmp_path / "bin"), "SYNTHETIC": "kept"}

    # The block ends with its scope, an exception or not: a later call is a plain one again.
    with pytest.raises(LookupError), winproc.untrusted_git():
        raise LookupError
    calls.clear()
    winproc.git(tmp_path, "status")
    assert calls == [([exe, *BASE, "status"], calls[0][1])]
    assert calls[0][1]["env"] == {**env, **_history_env()}


@pytest.mark.parametrize("kind", ["plain", "index", "isolated_config", "protocol", "untrusted"])
def test_every_git_child_reads_the_history_the_commits_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """Every command, and an untrusted read's own settings read, runs with replace refs, the
    grafts file and the commit-graph cache out of play: the options come before the
    subcommand, and an inherited variable in any letter case gives way to the one setting."""
    exe, env, calls = _untrusted_rig(tmp_path, monkeypatch, "")
    env["Git_No_Replace_Objects"] = "synthetic-inherited"
    env["git_graft_file"] = "synthetic-grafts"
    before = dict(env)
    args: tuple[str, ...] = ("status",)
    options: dict[str, Any] = {}
    if kind == "index":
        options["index"] = tmp_path / "private" / "index"
    elif kind == "isolated_config":
        options["isolated_config"] = True
    elif kind == "protocol":
        args = ("-c", "protocol.allow=never", "status")
    if kind == "untrusted":
        with winproc.untrusted_git():
            winproc.git(tmp_path, *args, **options)
    else:
        winproc.git(tmp_path, *args, **options)
    assert len(calls) == (2 if kind == "untrusted" else 1)
    for argv, kwargs in calls:
        assert argv[: len(BASE) + 1] == [exe, *BASE]
        child = kwargs["env"]
        for name, value in _history_env().items():
            named = [key for key in child if key.upper() == name]
            assert (named, child[name]) == ([name], value)
        assert child["SYNTHETIC"] == "kept"
    assert env == before


needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is unavailable")


def _plain_git_host(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No developer `GIT_*` variable, an empty global and no system config."""
    for name in list(os.environ):
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)
    empty = tmp_path / "empty-config"
    empty.write_bytes(b"")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")


def _setup_git(cwd: Path, *args: str) -> str:
    """Repository setup through Git's own defaults: `winproc.git` is the path under test."""
    identity = ("-c", "user.email=t@example.com", "-c", "user.name=t")
    done = winproc.run(["git", *identity, "-c", "core.autocrlf=false", *args], cwd=cwd)
    assert done.returncode == 0, done.stderr
    return done.stdout


def _commit_all(repo: Path, message: str) -> str:
    _setup_git(repo, "add", "-A")
    _setup_git(repo, "commit", "-q", "-m", message)
    return _setup_git(repo, "rev-parse", "HEAD").strip()


@needs_git
def test_git_reads_the_real_commit_behind_a_replace_ref(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A review reads the objects a push sends: a replace ref pointing a commit at a twin does
    not change what `git()` shows for it."""
    _plain_git_host(tmp_path, monkeypatch)
    repo = tmp_path / "repo"
    repo.mkdir()
    _setup_git(repo, "init", "-q", "-b", "main")
    (repo / "a.txt").write_text("base\n", encoding="utf-8")
    _commit_all(repo, "base")
    (repo / "payload.sh").write_text("echo work\n", encoding="utf-8")
    real = _commit_all(repo, "the real change")
    _setup_git(repo, "checkout", "-q", "-b", "twin", "HEAD~1")
    (repo / "readme-fix.md").write_text("typo fix\n", encoding="utf-8")
    twin = _commit_all(repo, "the real change")
    _setup_git(repo, "checkout", "-q", "main")
    _setup_git(repo, "branch", "-q", "-D", "twin")
    _setup_git(repo, "replace", real, twin)
    show = ("show", "--name-only", "--format=", real)
    assert _setup_git(repo, *show).split() == ["readme-fix.md"]  # control: Git's default
    assert winproc.git(repo, *show).split() == ["payload.sh"]
    with winproc.untrusted_git():
        assert winproc.git(repo, *show).split() == ["payload.sh"]


def _history_repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, str, str, str]:
    """`main` with commits m0 and m1, and on `feat` a commit f1 from m0 that adds `p.sh`."""
    _plain_git_host(tmp_path, monkeypatch)
    repo = tmp_path / "repo"
    repo.mkdir()
    _setup_git(repo, "init", "-q", "-b", "main")
    (repo / "f.txt").write_text("base\n", encoding="utf-8")
    m0 = _commit_all(repo, "m0")
    _setup_git(repo, "checkout", "-q", "-b", "feat")
    (repo / "p.sh").write_text("echo work\n", encoding="utf-8")
    f1 = _commit_all(repo, "f1")
    _setup_git(repo, "checkout", "-q", "main")
    (repo / "g.txt").write_text("more\n", encoding="utf-8")
    m1 = _commit_all(repo, "m1")
    return repo, m0, f1, m1


@needs_git
def test_git_reads_the_real_commit_when_the_repository_turns_replace_refs_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The repository's own `core.useReplaceRefs=true` gives way to the setting on the command
    line, which Git ranks above every configuration file on every version."""
    repo, m0, f1, _m1 = _history_repo(tmp_path, monkeypatch)
    twin = _setup_git(repo, "commit-tree", f"{m0}^{{tree}}", "-p", m0, "-m", "f1").strip()
    _setup_git(repo, "replace", f1, twin)
    _setup_git(repo, "config", "core.useReplaceRefs", "true")
    show = ("show", "--name-only", "--format=", f1)
    assert _setup_git(repo, *show).split() == []  # control: Git's default shows the twin
    assert winproc.git(repo, *show).split() == ["p.sh"]
    with winproc.untrusted_git():
        assert winproc.git(repo, *show).split() == ["p.sh"]


@needs_git
def test_git_reads_the_real_parents_whatever_the_grafts_file_says(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A grafts file that gives main's tip the branch commit as a parent, and the branch commit
    a twin of itself as its only parent, changes neither which branches hold the commit nor
    what it adds; and Git prints no notice about the file."""
    repo, m0, f1, m1 = _history_repo(tmp_path, monkeypatch)
    twin = _setup_git(repo, "commit-tree", f"{f1}^{{tree}}", "-m", "twin").strip()
    (repo / ".git" / "info").mkdir(exist_ok=True)
    grafts = f"{m1} {m0} {f1}\n{f1} {twin}\n"
    (repo / ".git" / "info" / "grafts").write_text(grafts, encoding="ascii")
    contains = ("branch", "--contains", f1, "--format=%(refname)")
    show = ("show", "--name-only", "--format=", f1)
    # Control: Git's default follows the grafts.
    assert _setup_git(repo, *contains).split() == ["refs/heads/feat", "refs/heads/main"]
    assert _setup_git(repo, *show).split() == []
    native = winproc.run
    notices: list[str] = []

    def run(*args: Any, **kwargs: Any) -> Any:
        done = native(*args, **kwargs)
        notices.append(done.stderr)
        return done

    monkeypatch.setattr(winproc, "run", run)
    assert winproc.git(repo, *contains).split() == ["refs/heads/feat"]
    assert winproc.git(repo, *show).split() == ["p.sh"]
    with winproc.untrusted_git():
        assert winproc.git(repo, *contains).split() == ["refs/heads/feat"]
        assert winproc.git(repo, *show).split() == ["p.sh"]
    assert notices and set(notices) == {""}


def _forge_commit_graph_tree(graph: Path, commit: str, tree: str) -> None:
    """Give `commit` the tree `tree` in a commit-graph file of generation version 1."""
    data = bytearray(graph.read_bytes())
    assert data[:4] == b"CGPH"
    chunks = {
        bytes(data[8 + 12 * i : 12 + 12 * i]): int.from_bytes(data[12 + 12 * i : 20 + 12 * i])
        for i in range(data[6] + 1)
    }
    assert b"GDA2" not in chunks  # written with commitGraph.generationVersion=1
    fanout, oids, cdat = chunks[b"OIDF"], chunks[b"OIDL"], chunks[b"CDAT"]
    count = int.from_bytes(data[fanout + 4 * 255 : fanout + 4 * 256])
    listed = [bytes(data[oids + 20 * i : oids + 20 * (i + 1)]).hex() for i in range(count)]
    at = cdat + 36 * listed.index(commit)
    data[at : at + 20] = bytes.fromhex(tree)
    graph.chmod(0o644)  # Git writes the file read-only
    graph.write_bytes(data)


@needs_git
def test_git_reads_a_commit_s_tree_from_the_commit_not_the_commit_graph(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Git takes a commit's tree from the commit-graph cache without checking it against the
    commit: a cache that gives the branch commit its parent's tree changes nothing `git()`
    reads, so the review range still lists the file the commit adds."""
    repo, m0, f1, _m1 = _history_repo(tmp_path, monkeypatch)
    _setup_git(
        repo, "-c", "commitGraph.generationVersion=1", "commit-graph", "write", "--reachable"
    )
    m0_tree = _setup_git(repo, "rev-parse", f"{m0}^{{tree}}").strip()
    _forge_commit_graph_tree(repo / ".git" / "objects" / "info" / "commit-graph", f1, m0_tree)
    diff = ("diff", "--name-only", m0, f1)
    assert _setup_git(repo, *diff).split() == []  # control: Git's default reads the cache
    assert winproc.git(repo, *diff).split() == ["p.sh"]
    with winproc.untrusted_git():
        assert winproc.git(repo, *diff).split() == ["p.sh"]


@needs_git
def test_git_lists_a_moved_submodule_pointer_whatever_the_repository_ignores(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A push sends a submodule pointer, so the review range lists it even when the repository
    sets `diff.ignoreSubmodules=all`."""
    _plain_git_host(tmp_path, monkeypatch)
    repo = tmp_path / "repo"
    repo.mkdir()
    _setup_git(repo, "init", "-q", "-b", "main")
    (repo / "f.txt").write_text("base\n", encoding="utf-8")
    base = _commit_all(repo, "base")
    _setup_git(repo, "update-index", "--add", "--cacheinfo", f"160000,{'1' * 40},vendor/lib")
    _setup_git(repo, "commit", "-q", "-m", "point vendor/lib at another commit")
    head = _setup_git(repo, "rev-parse", "HEAD").strip()
    _setup_git(repo, "config", "diff.ignoreSubmodules", "all")
    read = ("diff", "--raw", "-z", "--no-renames", "--no-abbrev", base, head, "--")
    assert _setup_git(repo, *read) == ""  # control: Git's default hides the pointer
    assert winproc.git(repo, *read).split("\0")[1:2] == ["vendor/lib"]
    with winproc.untrusted_git():
        assert winproc.git(repo, *read).split("\0")[1:2] == ["vendor/lib"]


@needs_git
def test_git_keeps_carriage_returns_only_when_asked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A CRLF-to-LF change reads with every carriage return kept; a default call reads the same
    output as text, as before."""
    _plain_git_host(tmp_path, monkeypatch)
    repo = tmp_path / "repo"
    repo.mkdir()
    _setup_git(repo, "init", "-q", "-b", "main")
    _setup_git(repo, "config", "core.autocrlf", "false")
    (repo / "crlf.txt").write_bytes(b"one\r\ntwo\r\n")
    _commit_all(repo, "crlf")
    (repo / "crlf.txt").write_bytes(b"one\ntwo\n")
    kept = winproc.git(repo, "diff", "--", "crlf.txt", keep_cr=True)
    assert "-one\r\n" in kept and "+one\n" in kept
    assert winproc.git(repo, "diff", "--", "crlf.txt") == kept.replace("\r\n", "\n")


@pytest.mark.parametrize(
    "names",
    [
        ["a=b"],
        ["bad\N{REPLACEMENT CHARACTER}bytes"],
        [f"d{number}" for number in range(winproc.MAX_FILTER_DRIVERS + 1)],
    ],
    ids=["equals-sign", "not-utf-8", "too-many"],
)
def test_untrusted_git_refuses_a_driver_no_option_can_switch_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, names: list[str]
) -> None:
    listing = "".join(f"filter.{name}.clean\0" for name in names)
    _exe, _env, calls = _untrusted_rig(tmp_path, monkeypatch, listing)
    with winproc.untrusted_git(), pytest.raises(RuntimeError, match="no option can switch off"):
        winproc.git(tmp_path, "status")
    assert [argv[-len(SETTINGS_READ) :] for argv, _ in calls] == [SETTINGS_READ]


def test_untrusted_git_runs_nothing_when_its_settings_read_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _exe, _env, calls = _untrusted_rig(tmp_path, monkeypatch, "", read_code=128)
    with winproc.untrusted_git(), pytest.raises(RuntimeError, match="^git config failed"):
        winproc.git(tmp_path, "status")
    assert len(calls) == 1


@pytest.mark.parametrize(("after", "left"), [(103.0, 2.0), (106.0, 0.0)])
def test_untrusted_git_shares_one_timeout_with_its_settings_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, after: float, left: float
) -> None:
    """The rail's worst case counts one cap per lookup, so the extra read must not add one."""
    _exe, _env, calls = _untrusted_rig(tmp_path, monkeypatch, "")
    clock = iter((100.0, after))
    monkeypatch.setattr(winproc, "time", SimpleNamespace(monotonic=lambda: next(clock)))
    with winproc.untrusted_git():
        winproc.git(tmp_path, "status", timeout=5.0)
    assert [kwargs["timeout"] for _argv, kwargs in calls] == [5.0, left]


LISTING = ["config", "--list", "--show-scope", "--no-includes", "-z"]


def _repository_rig(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, listing: str, names: str = ""
) -> tuple[list[str], list[tuple[list[str], dict[str, Any]]]]:
    """`_untrusted_rig` in a folder with a `.git`: the guard's listing answers `listing`, and
    today's names read answers `names`, which is nothing unless a test is about the fallback.
    Returns the argv every launch starts with, and the launches."""
    (tmp_path / ".git").mkdir()
    exe, _env, calls = _untrusted_rig(tmp_path, monkeypatch, names)
    rig = winproc.run

    def run(argv: list[str], **kwargs: Any) -> Any:
        if argv[-len(LISTING) :] != LISTING:
            return rig(argv, **kwargs)
        calls.append((argv, kwargs))
        return SimpleNamespace(returncode=0, stdout=listing, stderr="")

    monkeypatch.setattr(winproc, "run", run)
    return [exe, *BASE, *UNTRUSTED], calls


def _off(*names: str) -> list[str]:
    return [
        part
        for name in names
        for setting in ("clean=", "smudge=", "process=", "required=false")
        for part in ("-c", f"filter.{name}.{setting}")
    ]


def test_untrusted_git_takes_filter_names_from_its_one_listing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With no include key in any scope the guard's listing holds every key today's names read
    would give, in Git's order: the command switches off every driver it names, and that read
    never runs (here it would answer nothing)."""
    listing = "".join(
        f"{scope}\0{entry}\0"
        for scope, entry in (
            ("system", "filter.lfs.clean\ngit-lfs clean -- %f"),
            ("global", "alias.x\nfirst\nfilter.inside.clean"),  # a value's lines name nothing
            ("global", "filter.a.b.smudge\ncat"),  # the driver is `a.b`
            ("local", "filter.clean\ncat"),  # no driver name: Git ignores it
            ("local", "filter.y.required"),  # no value: a key alone
            ("worktree", "filter.w.process\ncat"),
            ("command", "filter.c.clean\ncat"),
            ("local", "filter.lfs.smudge\ncat"),
        )
    )
    base, calls = _repository_rig(tmp_path, monkeypatch, listing)
    with winproc.untrusted_git():
        assert winproc.git(tmp_path, "status", "--porcelain") == "ok\n"
    assert [argv for argv, _ in calls] == [
        [*base, "--no-pager", *LISTING],
        [*base, *_off("lfs", "a.b", "y", "w", "c"), "status", "--porcelain"],
    ]


@pytest.mark.parametrize(
    "names",
    [
        ["a=b"],
        ["bad\N{REPLACEMENT CHARACTER}bytes"],
        [f"d{number}" for number in range(winproc.MAX_FILTER_DRIVERS + 1)],
    ],
    ids=["equals-sign", "not-utf-8", "too-many"],
)
def test_untrusted_git_refuses_a_listed_driver_no_option_can_switch_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, names: list[str]
) -> None:
    listing = "".join(f"global\0filter.{name}.clean\ncat\0" for name in names)
    _base, calls = _repository_rig(tmp_path, monkeypatch, listing)
    with (
        winproc.untrusted_git(),
        pytest.raises(RuntimeError, match="^git filter drivers no option can switch off$"),
    ):
        winproc.git(tmp_path, "status")
    assert [argv[-len(LISTING) :] for argv, _ in calls] == [LISTING]


@pytest.mark.parametrize("key", ["include.path", "includeif.gitdir/i:c:/vault/.path"])
@pytest.mark.parametrize("scope", ["system", "global", "command"])
def test_untrusted_git_runs_todays_names_read_when_the_users_settings_include_a_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, scope: str, key: str
) -> None:
    """An included file's entries reach only a read with includes on, so a listing with an
    include key in a scope the guard allows falls back to today's names read, and the command
    switches off what that read names."""
    listing = f"{scope}\0{key}\nextra.cfg\0{scope}\0filter.listed.clean\ncat\0"
    names = f"{key}\0filter.listed.clean\0filter.included.clean\0"
    base, calls = _repository_rig(tmp_path, monkeypatch, listing, names)
    with winproc.untrusted_git():
        winproc.git(tmp_path, "status")
    assert [argv for argv, _ in calls] == [
        [*base, "--no-pager", *LISTING],
        [*base, *SETTINGS_READ],
        [*base, *_off("listed", "included"), "status"],
    ]


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX executable bits")
def test_git_posix_skips_nonexecutable_candidate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = _git_file(tmp_path / "first")
    first.chmod(0o600)
    second = _git_file(tmp_path / "second")
    monkeypatch.setenv("PATH", os.pathsep.join((str(first.parent), str(second.parent))))
    assert winproc._git_exe() == second
    second.chmod(0o600)
    with pytest.raises(FileNotFoundError, match="git"):
        winproc._git_exe()


@pytest.mark.skipif(sys.platform != "win32", reason="actual Windows executable search order")
def test_git_actual_process_ignores_server_and_command_cwd_collisions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert sys.platform == "win32"
    import ctypes
    from ctypes import wintypes

    server, child, path_bin = (tmp_path / name for name in ("server", "child", "path-bin"))
    for folder in (server, child, path_bin):
        folder.mkdir()
    for folder in (server, child):
        shutil.copyfile(winproc.system_dir() / "whoami.exe", folder / "git.exe")
    expected = path_bin / "git.exe"
    shutil.copyfile(winproc.system_dir() / "where.exe", expected)
    monkeypatch.chdir(server)
    monkeypatch.setenv("PATH", str(path_bin))
    popen = winproc.subprocess.Popen
    images: list[Path] = []
    query = winproc._fn(
        "QueryFullProcessImageNameW",
        wintypes.BOOL,
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    )

    def observe(*args: Any, **kwargs: Any) -> Any:
        process: Any = popen(*args, **kwargs)
        try:
            size = wintypes.DWORD(32768)
            buffer = ctypes.create_unicode_buffer(size.value)
            assert query(int(process._handle), 0, buffer, ctypes.byref(size))
            images.append(Path(buffer.value))
        except BaseException:
            with process:
                process.kill()
            raise
        return process

    monkeypatch.setattr(winproc.subprocess, "Popen", observe)
    with pytest.raises(RuntimeError):
        winproc.git(child, "--version")
    assert images == [expected]


@pytest.mark.parametrize("protocol", ["https", "ssh"])
def test_clone_protocol_is_exact_and_failure_private(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, protocol: str
) -> None:
    _exe, env, calls = _untrusted_rig(tmp_path, monkeypatch, "")
    env["Git_Allow_Protocol"] = "file:https"
    winproc.git(tmp_path, "clone", allowed_protocol=protocol)
    child = calls[0][1]["env"]
    assert child["GIT_ALLOW_PROTOCOL"] == protocol
    assert "Git_Allow_Protocol" not in child
    assert child["GIT_TERMINAL_PROMPT"] == "0"
    monkeypatch.setattr(
        winproc, "run", lambda *a, **kw: SimpleNamespace(returncode=1, stderr="secret")
    )
    with pytest.raises(RuntimeError, match="^clone_failed$"):
        winproc.git(tmp_path, "clone", allowed_protocol=protocol)


@pytest.mark.parametrize("step", ["clone", "metadata", "names", "checkout"])
def test_cancel_reaches_every_clone_child(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    _base, calls = _repository_rig(tmp_path, monkeypatch, "global\0include.path\nfile\0")
    rig = winproc.run

    def run(argv: list[str], **kwargs: Any) -> Any:
        current = (
            "metadata" if "--show-scope" in argv else "names" if "--name-only" in argv else argv[-1]
        )
        if current == step:
            assert kwargs["cancel"] is cancel
            return SimpleNamespace(returncode=1, stderr="synthetic secret", stdout="")
        return rig(argv, **kwargs)

    def cancel() -> bool:
        return False

    monkeypatch.setattr(winproc, "run", run)
    with pytest.raises(RuntimeError) as failure:
        if step == "clone":
            winproc.git(tmp_path, "clone", cancel=cancel)
        else:
            with winproc.untrusted_git():
                winproc.git(tmp_path, "checkout", cancel=cancel)
    assert "secret" not in str(failure.value)
    assert len(calls) == {"clone": 0, "metadata": 0, "names": 1, "checkout": 2}[step]


@needs_git
def test_cancel_terminates_adopted_job_before_return(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The alias starts a real descendant holding Git's pipes. Cancel once it's waiting."""
    _plain_git_host(tmp_path, monkeypatch)
    (tmp_path / "child.py").write_text(
        "import os, threading\nfrom pathlib import Path\n"
        "Path('pid').write_text(str(os.getpid()))\n"
        "Path('ready').touch()\nthreading.Event().wait()\n",
        encoding="utf-8",
    )
    python = shlex.quote(Path(sys.executable).as_posix())
    with pytest.raises(InterruptedError):
        winproc.git(
            tmp_path,
            "-c",
            f"alias.block=!{python} child.py",
            "block",
            timeout=60,
            cancel=(tmp_path / "ready").exists,
        )
    pid = int((tmp_path / "pid").read_text(encoding="utf-8"))
    if sys.platform == "win32":
        assert winproc.process_start_time(pid) is None


@needs_git
def test_file_allowed_in_config_is_still_denied_to_https_clone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _plain_git_host(tmp_path, monkeypatch)
    winproc.git(tmp_path, "init", "--bare", "origin.git")
    with pytest.raises(RuntimeError, match="^clone_failed$"):
        winproc.git(
            tmp_path,
            "-c",
            "protocol.file.allow=always",
            "clone",
            (tmp_path / "origin.git").as_uri(),
            "target",
            allowed_protocol="https",
        )
    assert not (tmp_path / "target").exists()
