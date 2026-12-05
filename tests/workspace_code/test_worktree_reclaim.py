"""`worktree_reclaim` (AC-7 to AC-9): which ignored folders Reclaim may delete, how one folder is
deleted, and the preview and confirm that pin them.

Real repositories in `tmp_path`, no network. A folder link is a junction on Windows
(`_winapi.CreateJunction`) and a symlink elsewhere. Most `Reclaimer` cases stand a small fake in
for `WorktreeService`; one runs the real service's `idle_trees` and `reclaim_in`.
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import stat
import sys
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest

from tests.workspace_code.test_code_git import _commit, _git, _repo, _setup, needs_git
from tests.workspace_code.test_worktree_home_cleanup import OLD, STAMP, _home
from tests.workspace_code.test_worktree_ready import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from tests.workspace_code.test_worktree_sweep import _age
from viki_agent import winproc
from viki_agent.code import worktree_reclaim
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit
from viki_agent.code.worktree_reclaim import (
    Reclaimer,
    delete_folder,
    folder_bytes,
    ignored_folders,
)
from viki_agent.code.worktrees import IdleTree, WorktreeError, WorktreeService

NOW = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)
WORKSPACE = "00000000-0000-4000-8000-0000000000c0"
TREE_A = "00000000-0000-4000-8000-0000000000a1"
TREE_B = "00000000-0000-4000-8000-0000000000b2"
IGNORE = "node_modules/\nbuild/\n*.o\n*.log\n.env\nvendor/\ndata/\nout/\na/\nb/\nc/\nd/\nf*/\n"


def _write(root: Path, rel: str, data: bytes = b"x\n") -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def _link(path: Path, target: Path) -> None:
    """A folder link: a junction on Windows, a symlink elsewhere."""
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(path))
    else:
        os.symlink(target, path, target_is_directory=True)


def _trees(tmp_path: Path, ignore: str = IGNORE) -> tuple[CodeGit, Path, Path]:
    """A main checkout with `ignore` as its `.gitignore`, and a worktree of it."""
    main = _repo(tmp_path / "main")
    _write(main, ".gitignore", ignore.encode())
    _write(main, "src/a.txt")
    _commit(main, "first")
    tree = tmp_path / "tree"
    _git(main, "worktree", "add", "-q", "-b", "wt", str(tree))
    git, _workspace_id = _setup(tmp_path, main)
    return git, main, tree


# --- ignored_folders (AC-7) ----------------------------------------------------------------------


@needs_git
def test_only_ignored_untracked_folders_are_listed(tmp_path: Path) -> None:
    git, main, tree = _trees(tmp_path)
    _write(tree, "node_modules/pkg/index.js")
    _write(tree, "build/tracked.txt")
    _git(tree, "add", "-f", "build/tracked.txt")
    _git(tree, "commit", "-q", "-m", "tracked build file")
    _write(tree, "build/sub/out.bin")  # in a folder that holds a tracked file
    _write(tree, "mixed/keep.txt")  # untracked, not ignored
    _write(tree, "mixed/m.o")  # an ignored file beside it
    _write(tree, ".env")  # an ignored file: D-1 keeps files
    _write(tree, "src/debug.log")  # an ignored file in a tracked folder

    assert ignored_folders(git, tree, main) == ["build/sub/", "node_modules/"]


RULES = "node_modules/\n/build\n__pycache__/\nneg/*\n!neg/keep.txt\n.env\n*.pem\n*.log\n"


@needs_git
def test_only_folders_an_ignore_rule_names_or_that_ignore_themselves_are_listed(
    tmp_path: Path,
) -> None:
    git, main, tree = _trees(tmp_path, RULES)
    _write(tree, "node_modules/pkg/index.js")  # `node_modules/`
    _write(tree, "build/out.bin")  # `/build`
    _write(tree, "src/__pycache__/a.pyc")  # `__pycache__/`, in a tracked folder
    _write(tree, "pkg/sub/__pycache__/m.pyc")  # in folders that hold nothing else
    _write(tree, "neg/keep.txt")
    _write(tree, "neg/d/x.bin")  # `neg/*`
    _write(tree, ".venv/.gitignore", b"*\n")  # a cache folder that ignores itself
    _write(tree, ".venv/lib/site.py")
    _write(tree, ".pytest_cache/.gitignore", b"# Created by pytest automatically.\n*\n")
    _write(tree, ".pytest_cache/v/cache/nodeids")
    _write(tree, "config/.env")  # only files a file pattern ignores: kept
    _write(tree, "secrets/key.pem")
    _write(tree, "logs/.gitignore", b"*.log\n.gitignore\n")  # ignores only some names
    _write(tree, "logs/a.log")

    assert ignored_folders(git, tree, main) == [
        ".pytest_cache/",
        ".venv/",
        "build/",
        "neg/d/",
        "node_modules/",
        "pkg/sub/__pycache__/",
        "src/__pycache__/",
    ]


def _z(tree: Path, *args: str) -> set[str]:
    return {name for name in _git(tree, "-c", "core.quotepath=off", *args).split("\0") if name}


def _files_under(tree: Path, folder: str) -> list[str]:
    """Every entry `rmtree` would unlink under `tree/folder`, a link as itself, Git-style."""
    found: list[str] = []
    for top, folders, files in os.walk(tree / folder, followlinks=False):
        for name in list(folders):
            if (Path(top) / name).is_junction() or (Path(top) / name).is_symlink():
                found.append((Path(top) / name).relative_to(tree).as_posix())
                folders.remove(name)
        found += [(Path(top) / name).relative_to(tree).as_posix() for name in files]
    return found


def _named_by_a_rule(tree: Path, folder: str) -> bool:
    """A pattern matches the folder itself, or its own `.gitignore` is `*`."""
    asked = winproc.run(["git", "check-ignore", "-q", "--", folder[:-1]], cwd=tree)
    own = tree / folder / ".gitignore"
    return asked.returncode == 0 or (own.is_file() and own.read_bytes().split() == [b"*"])


HOSTILE = (
    "node_modules/\n*.o\n*.log\n.env\n*.pem\nneg/*\n!neg/keep.txt\nnegdir/\n!negdir/keep.txt\n"
    "bld/\nodd*\n-dash/\ntrail*\njn\njn/\nvendor2/\nBuild/\ncache/\n"
)


@needs_git
def test_every_file_a_listed_folder_holds_is_untracked_and_ignored(tmp_path: Path) -> None:
    """Hostile layouts against real Git: whatever is listed holds only untracked, ignored files
    and is named by a rule; nothing outside the tree is reachable through a listed name."""
    git, main, tree = _trees(tmp_path, HOSTILE)
    outside = tmp_path / "outside"
    _write(outside, "precious.txt")
    for rel in (
        "node_modules/pkg/index.js", "onlyenv/.env", "secrets/key.pem", "mixed/keep.txt",
        "mixed/m.o", "neg/keep.txt", "neg/a.o", "neg/d/x.bin", "negdir/keep.txt", "negdir/b.bin",
        "selfign/notes.md", "deep/a/b/c.txt", "deep/a/x.o", "bld/x/y/t.txt", "pkg/t.txt",
    ):  # fmt: skip
        _write(tree, rel)
    _write(tree, "selfign/.gitignore", b"*\n")
    _git(tree, "add", "-f", "bld/x/y/t.txt", "pkg/t.txt")
    _git(tree, "commit", "-q", "-m", "tracked")
    for rel in (
        "bld/x/y/z.bin", "bld/q/r.bin", "pkg/cache/blob.bin", "odd name ü#[1]/f.bin",
        "-dash/f.bin", "vendor2/dep/a.js", "build/out.bin",
    ):  # fmt: skip
        _write(tree, rel)
    if sys.platform == "win32":  # a trailing dot only the `\\?\` form can make
        trail = "\\\\?\\" + str(tree / "trail.")
        os.mkdir(trail)
        Path(trail + "\\f.bin").write_bytes(b"x")
    _git(tree / "vendor2" / "dep", "init", "-q")
    _link(tree / "jn", outside)

    folders = ignored_folders(git, tree, main)

    tracked = _z(tree, "ls-files", "-z")
    ignored = _z(tree, "ls-files", "-z", "--others", "--ignored", "--exclude-standard")
    plain = _z(tree, "ls-files", "-z", "--others", "--exclude-standard")
    for folder in folders:
        assert _named_by_a_rule(tree, folder), folder
        for name in _files_under(tree, folder):
            covered = name in ignored or any(
                found.endswith("/") and name.startswith(found) for found in ignored
            )
            assert name not in tracked and name not in plain and covered, (folder, name)
    for kept in ("mixed/", "deep/", "neg/", "trail./", "pkg/", "bld/", "onlyenv/", "secrets/"):
        assert kept not in folders
    for listed in (
        "node_modules/", "neg/d/", "selfign/", "bld/q/", "pkg/cache/", "-dash/", "odd name ü#[1]/",
    ):  # fmt: skip
        assert listed in folders
    assert folder_bytes(tree, "jn/") is None  # listed or not, a link is never measured or pinned
    assert (outside / "precious.txt").is_file()


@needs_git
def test_folders_a_worktreeinclude_names_are_kept_whole(tmp_path: Path) -> None:
    git, main, tree = _trees(tmp_path)
    _write(tree, "vendor/lib/keep.json")
    _write(tree, "vendor/lib/other.json")
    _write(tree, "data/a.bin")
    _write(tree, "out/x.bin")
    _write(tree, "node_modules/pkg/index.js")
    _write(main, ".worktreeinclude", b"vendor/**/keep.json\n")  # the main checkout's
    _write(tree, ".worktreeinclude", b"data/\n")  # the tree's own

    assert ignored_folders(git, tree, main) == ["node_modules/", "out/"]

    (main / ".worktreeinclude").unlink()
    assert ignored_folders(git, tree, main) == ["node_modules/", "out/", "vendor/"]


@needs_git
@pytest.mark.parametrize("where", ["main", "tree"])
def test_an_unreadable_include_file_refuses_the_tree(tmp_path: Path, where: str) -> None:
    git, main, tree = _trees(tmp_path)
    _write(tree, "node_modules/pkg/index.js")
    _write(main if where == "main" else tree, ".worktreeinclude", b"#" * (64 * 1024 + 1))

    with pytest.raises(CodeError) as refused:
        ignored_folders(git, tree, main)
    assert refused.value.code == "include_unreadable"


@needs_git
def test_names_that_could_leave_the_tree_or_repeat_are_dropped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git, main, tree = _trees(tmp_path)
    listing = "\0".join(
        [
            "../",
            ".git/",
            "a/.GIT/",
            "git~1/",
            "bad�/",
            "a/",
            "a/inner/",  # under a listed folder
            "file.txt",
            "",
        ]
    )
    calls: list[tuple[str, ...]] = []
    asked: list[tuple[str, ...]] = []

    def output(_root: Path, *args: str, timeout: float = 0.0) -> str:
        calls.append(args)
        return listing

    def answer(_root: Path, *args: str) -> str:  # every folder asked about is named
        asked.append(args)
        return "".join(f"{path}\n" for path in args[args.index("--") + 1 :])

    monkeypatch.setattr(git, "output", output)
    monkeypatch.setattr(git, "answer", answer)

    assert ignored_folders(git, tree, main) == ["a/"]
    assert len(calls) == 1  # no include file: one listing
    assert calls[0][-6:] == (
        "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory",
    )  # fmt: skip
    # One batched question for the names that survived, none for a folder's own `.gitignore`.
    assert [args[args.index("--no-literal-pathspecs") :] for args in asked] == [
        ("--no-literal-pathspecs", "check-ignore", "--", "a", "a/inner")
    ]


@needs_git
def test_a_folder_git_quotes_or_a_failed_question_is_kept(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git, main, tree = _trees(tmp_path)
    monkeypatch.setattr(git, "output", lambda *_args, **_kwargs: 'a/\0q"x/\0')
    monkeypatch.setattr(
        git, "answer", lambda _root, *args: '"q\\"x"\n' if "-v" not in args else None
    )

    assert ignored_folders(git, tree, main) == []  # `a` unnamed, `q"x` answered quoted

    monkeypatch.setattr(git, "answer", lambda *_args: None)  # Git refused: nothing named
    assert ignored_folders(git, tree, main) == []


# --- delete_folder (AC-8) ------------------------------------------------------------------------


def _outside(tmp_path: Path) -> Path:
    target = tmp_path / "outside"
    _write(target, "lib/precious.txt")
    return target


def test_a_folder_that_is_a_link_is_not_deleted(tmp_path: Path) -> None:
    tree = tmp_path / "tree"
    tree.mkdir()
    target = _outside(tmp_path)
    _link(tree / "out", target)

    assert not delete_folder(tree, "out/")
    assert folder_bytes(tree, "out/") is None
    assert (target / "lib" / "precious.txt").is_file()
    assert os.path.lexists(tree / "out")


def test_a_folder_under_a_link_is_not_deleted(tmp_path: Path) -> None:
    tree = tmp_path / "tree"
    tree.mkdir()
    target = _outside(tmp_path)
    _link(tree / "via", target)

    assert not delete_folder(tree, "via/lib/")
    assert folder_bytes(tree, "via/lib/") is None
    assert (target / "lib" / "precious.txt").is_file()


def test_a_tree_that_is_a_link_is_not_entered(tmp_path: Path) -> None:
    real = tmp_path / "real"
    _write(real, "build/x.bin")
    _link(tmp_path / "tree", real)

    assert not delete_folder(tmp_path / "tree", "build/")
    assert (real / "build" / "x.bin").is_file()


@pytest.mark.parametrize("name", ["../outside/lib/", ".git/", "lib", "a//b/", "/lib/"])
def test_a_name_that_is_not_a_plain_folder_name_is_refused(tmp_path: Path, name: str) -> None:
    tree = tmp_path / "tree"
    _write(tree, ".git/config")
    _write(tree, "lib/x")
    _outside(tmp_path)

    assert not delete_folder(tree, name)
    assert (tmp_path / "outside" / "lib" / "precious.txt").is_file()
    assert (tree / ".git" / "config").is_file() and (tree / "lib" / "x").is_file()


def test_a_name_that_reaches_another_folder_is_refused(tmp_path: Path) -> None:
    """Windows: an 8.3 short name lstats as a plain folder, but its real path is the long one."""
    if sys.platform != "win32":
        pytest.skip("8.3 short names are Windows only")
    import ctypes

    tree = tmp_path / "tree"
    _write(tree, "longfoldername/blob.bin")
    buffer = ctypes.create_unicode_buffer(1024)
    ctypes.windll.kernel32.GetShortPathNameW(str(tree / "longfoldername"), buffer, 1024)
    short = Path(buffer.value).name
    if not short or short.casefold() == "longfoldername":
        pytest.skip("this volume makes no 8.3 short names")

    assert not delete_folder(tree, f"{short}/")
    assert (tree / "longfoldername" / "blob.bin").is_file()


@pytest.mark.skipif(sys.platform != "win32", reason="the path-walking rmtree is the Windows one")
def test_a_link_swapped_in_after_the_chain_check_is_not_reported_deleted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tree = tmp_path / "tree"
    _write(tree, "node_modules/a.js")
    target = _outside(tmp_path)

    def swap(folder: Path) -> None:  # runs just before rmtree
        shutil.rmtree(folder)
        _link(folder, target)

    monkeypatch.setattr(worktree_reclaim, "_open_folders", swap)

    assert not delete_folder(tree, "node_modules/")
    assert os.path.lexists(tree / "node_modules")
    assert (target / "lib" / "precious.txt").is_file()


def test_inner_links_are_removed_as_links_and_their_targets_stay(tmp_path: Path) -> None:
    tree = tmp_path / "tree"
    _write(tree, "node_modules/real/index.js")
    target = _outside(tmp_path)
    _link(tree / "node_modules" / "linked", target)

    assert delete_folder(tree, "node_modules/")

    assert not os.path.lexists(tree / "node_modules")
    assert (target / "lib" / "precious.txt").is_file()


def test_read_only_entries_go(tmp_path: Path) -> None:
    tree = tmp_path / "tree"
    locked = _write(tree, "build/sub/locked.bin")
    os.chmod(locked, stat.S_IREAD)
    if sys.platform != "win32":
        os.chmod(tree / "build" / "sub", stat.S_IRUSR | stat.S_IXUSR)

    assert delete_folder(tree, "build/")
    assert not os.path.lexists(tree / "build")


def _stamp(*paths: Path) -> dict[Path, int]:
    old = int((NOW - timedelta(days=4)).timestamp() * 1e9)
    for path in paths:
        os.utime(path, ns=(old, old))
    return {path: os.lstat(path).st_mtime_ns for path in paths}


def test_the_parents_times_are_put_back(tmp_path: Path) -> None:
    tree = tmp_path / "tree"
    _write(tree, "pkg/cache/blob.bin")
    _write(tree, "pkg/keep.txt")
    before = _stamp(tree, tree / "pkg")

    assert delete_folder(tree, "pkg/cache/")

    assert not os.path.lexists(tree / "pkg" / "cache")
    assert {path: os.lstat(path).st_mtime_ns for path in before} == before


def test_a_failed_delete_is_false_and_leaves_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tree = tmp_path / "tree"
    _write(tree, "build/one.bin")
    _write(tree, "build/two.bin")
    before = _stamp(tree)

    def halfway(path: Any, **_kwargs: Any) -> None:
        os.unlink(Path(path) / "one.bin")
        raise PermissionError("in use")

    monkeypatch.setattr(shutil, "rmtree", halfway)

    assert not delete_folder(tree, "build/")
    assert (tree / "build" / "two.bin").is_file()
    assert not (tree / "build" / "one.bin").exists()
    assert os.lstat(tree).st_mtime_ns == before[tree]


def test_folder_bytes_counts_regular_file_bytes(tmp_path: Path) -> None:
    tree = tmp_path / "tree"
    _write(tree, "build/a.bin", b"x" * 300)
    _write(tree, "build/sub/b.bin", b"x" * 40)

    assert folder_bytes(tree, "build/") == 340
    assert folder_bytes(tree, "missing/") is None


# --- Reclaimer (AC-9) ----------------------------------------------------------------------------


class Clock:
    def __init__(self) -> None:
        self.t = 0.0

    def monotonic(self) -> float:
        return self.t

    def now(self) -> datetime:
        return NOW + timedelta(seconds=self.t)


class Tokens:
    def __init__(self) -> None:
        self.made = 0

    def __call__(self) -> str:
        self.made += 1
        return f"{self.made:0>43}"


class FakeWorktrees:
    """`WorktreeService`'s two reclaim calls: `idle_trees` offers `trees` (after `gate`, when
    set, and moving the clock on by `idle_cost`), `reclaim_in` runs the act in a thread unless
    `answers` names an answer or an exception for that tree."""

    def __init__(self, clock: Clock, trees: list[IdleTree], skips: list[tuple[str, str]]) -> None:
        self.clock = clock
        self.trees = trees
        self.skips = skips
        self.gate: asyncio.Event | None = None
        self.idle_cost = 0.0
        self.answers: dict[str, str | Exception] = {}
        self.acted: list[str] = []
        self.deadlines: list[float | None] = []

    async def idle_trees(
        self, deadline: float | None = None
    ) -> tuple[list[IdleTree], list[tuple[str, str]]]:
        self.deadlines.append(deadline)
        if self.gate is not None:
            await self.gate.wait()
        self.clock.t += self.idle_cost
        return list(self.trees), list(self.skips)

    async def reclaim_in(self, worktree_id: str, act: Callable[[Path, Path], Any]) -> Any:
        answer = self.answers.get(worktree_id)
        if isinstance(answer, Exception):
            raise answer
        if answer is not None:
            return answer
        tree = next(found for found in self.trees if found.row["worktree_id"] == worktree_id)
        self.acted.append(worktree_id)
        return await asyncio.to_thread(act, Path(tree.row["path"]), tree.code_root)


def _idle(worktree_id: str, tree: Path, main: Path) -> IdleTree:
    row = {"worktree_id": worktree_id, "workspace_id": WORKSPACE, "path": str(tree)}
    return IdleTree(cast(Any, row), main)


class Setup:
    def __init__(self, tmp_path: Path, ignore: str = IGNORE) -> None:
        self.git, self.main, self.tree = _trees(tmp_path, ignore)
        self.clock = Clock()
        self.tokens = Tokens()
        self.fake = FakeWorktrees(self.clock, [_idle(TREE_A, self.tree, self.main)], [])
        self.reclaims = 0
        self.reclaimer = Reclaimer(
            cast(WorktreeService, self.fake),
            self.git,
            now=self.clock.now,
            monotonic=self.clock.monotonic,
            token=self.tokens,
            reclaimed=self._reclaimed,
        )

    def _reclaimed(self) -> None:
        self.reclaims += 1


async def _refused(call: Any) -> str:
    with pytest.raises(CodeError) as refused:
        await call
    return refused.value.code


@needs_git
async def test_the_preview_pins_folders_biggest_first_and_shows_twenty(tmp_path: Path) -> None:
    rig = Setup(tmp_path)
    for at in range(25):
        _write(rig.tree, f"f{at:02}/blob.bin", b"x" * (100 + at))
    other = tmp_path / "other"
    _git(rig.main, "worktree", "add", "-q", "-b", "other", str(other))
    _write(other, "node_modules/x.js", b"x" * 7)
    _write(other, ".worktreeinclude", b"#" * (64 * 1024 + 1))
    empty = tmp_path / "empty"
    _git(rig.main, "worktree", "add", "-q", "-b", "empty", str(empty))
    rig.fake.trees += [_idle(TREE_B, other, rig.main), _idle("tree-c", empty, rig.main)]
    rig.fake.skips = [("tree-d", "recent")]

    reply = await rig.reclaimer.preview()

    sizes = [100 + at for at in reversed(range(25))]
    assert reply == {
        "token": "1".rjust(43, "0"),
        "expires_at": "2026-12-05T10:10:00.000Z",
        "bytes": sum(sizes),
        "worktrees": [
            {
                "worktree_id": TREE_A,
                "workspace_id": WORKSPACE,
                "bytes": sum(sizes),
                "entries": [
                    {"name": f"f{24 - at:02}/", "bytes": size} for at, size in enumerate(sizes[:20])
                ],
                "more": 5,
            }
        ],  # the empty tree has nothing to reclaim
        "skipped": [
            {"worktree_id": "tree-d", "reason": "recent"},
            {"worktree_id": TREE_B, "reason": "include_unreadable"},
        ],
    }
    assert "path" not in str(reply) and str(tmp_path) not in str(reply)


@needs_git
async def test_a_confirm_deletes_only_pinned_folders_a_fresh_listing_still_names(
    tmp_path: Path,
) -> None:
    rig = Setup(tmp_path)
    for name, size in (("a", 30), ("b", 20), ("c", 10)):
        _write(rig.tree, f"{name}/blob.bin", b"x" * size)
    preview = await rig.reclaimer.preview()
    assert [entry["name"] for entry in preview["worktrees"][0]["entries"]] == ["a/", "b/", "c/"]
    _write(rig.tree, "d/new.bin")  # made after the preview: ignored, but never pinned
    # `b/` no longer ignored after the preview.
    _write(rig.tree, ".gitignore", IGNORE.replace("\nb/\n", "\n").encode())

    reply = await rig.reclaimer.reclaim(preview["token"])

    assert reply == {
        "bytes": 40,
        "worktrees": [
            {"worktree_id": TREE_A, "outcome": "partial", "bytes": 40, "deleted": 2, "left": 1}
        ],
    }
    assert not (rig.tree / "a").exists() and not (rig.tree / "c").exists()
    assert (rig.tree / "b" / "blob.bin").is_file()
    assert (rig.tree / "d" / "new.bin").is_file()
    assert (rig.tree / "src" / "a.txt").is_file()
    assert rig.reclaims == 1


@needs_git
async def test_a_whole_confirm_is_reclaimed(tmp_path: Path) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "node_modules/x.js", b"x" * 50)
    _write(rig.tree, "build/out.bin", b"x" * 5)

    preview = await rig.reclaimer.preview()
    reply = await rig.reclaimer.reclaim(preview["token"])

    assert reply == {
        "bytes": 55,
        "worktrees": [
            {"worktree_id": TREE_A, "outcome": "reclaimed", "bytes": 55, "deleted": 2, "left": 0}
        ],
    }
    assert sorted(os.listdir(rig.tree)) == [".git", ".gitignore", "src"]


@needs_git
async def test_the_token_is_single_use(tmp_path: Path) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "a/blob.bin")
    preview = await rig.reclaimer.preview()
    token = preview["token"]

    assert await _refused(rig.reclaimer.reclaim("0" * 43)) == "reclaim_expired"
    assert (rig.tree / "a").is_dir()  # a wrong token deletes nothing
    await rig.reclaimer.reclaim(token)
    _write(rig.tree, "a/blob.bin")  # back again

    assert await _refused(rig.reclaimer.reclaim(token)) == "reclaim_expired"
    assert (rig.tree / "a" / "blob.bin").is_file()
    assert rig.fake.acted == [TREE_A]


@needs_git
async def test_an_expired_plan_deletes_nothing(tmp_path: Path) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "a/blob.bin")
    preview = await rig.reclaimer.preview()
    rig.clock.t += 600

    assert await _refused(rig.reclaimer.reclaim(preview["token"])) == "reclaim_expired"

    rig.clock.t = 0  # dropped, not just late
    assert await _refused(rig.reclaimer.reclaim(preview["token"])) == "reclaim_expired"
    assert (rig.tree / "a" / "blob.bin").is_file()
    assert rig.fake.acted == [] and rig.reclaims == 0


@needs_git
async def test_the_newest_preview_replaces_the_held_plan(tmp_path: Path) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "a/blob.bin")
    first = await rig.reclaimer.preview()
    second = await rig.reclaimer.preview()
    assert first["token"] != second["token"]

    assert await _refused(rig.reclaimer.reclaim(first["token"])) == "reclaim_expired"
    assert (rig.tree / "a").is_dir()

    shutil.rmtree(rig.tree / "a")
    third = await rig.reclaimer.preview()  # nothing to reclaim: no token, no plan
    assert third == {"token": None, "expires_at": None, "bytes": 0, "worktrees": [], "skipped": []}
    assert await _refused(rig.reclaimer.reclaim(second["token"])) == "reclaim_expired"
    assert rig.fake.acted == []


@needs_git
async def test_one_operation_at_a_time(tmp_path: Path) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "a/blob.bin")
    held = await rig.reclaimer.preview()
    rig.fake.gate = asyncio.Event()
    running = asyncio.create_task(rig.reclaimer.preview())
    await asyncio.sleep(0)

    assert await _refused(rig.reclaimer.reclaim(held["token"])) == "reclaim_busy"
    assert await _refused(rig.reclaimer.preview()) == "reclaim_busy"
    assert (rig.tree / "a" / "blob.bin").is_file() and rig.fake.acted == []

    rig.fake.gate.set()
    newest = await running
    rig.fake.gate = None
    await rig.reclaimer.reclaim(newest["token"])
    assert not (rig.tree / "a").exists()


@needs_git
async def test_trees_past_the_deadline_are_not_reached(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "a/blob.bin")
    rig.fake.trees.append(_idle(TREE_B, rig.tree, rig.main))
    rig.fake.idle_cost = 100  # `idle_trees` used the whole budget

    reply = await rig.reclaimer.preview()

    assert reply["token"] is None and reply["worktrees"] == []
    assert reply["skipped"] == [
        {"worktree_id": TREE_A, "reason": "not_reached"},
        {"worktree_id": TREE_B, "reason": "not_reached"},
    ]
    assert rig.fake.deadlines == [100]  # `idle_trees` keeps to the same budget

    rig.clock.t = 0
    rig.fake.idle_cost = 99.5  # half a second left: the first tree, then the second is late
    real = worktree_reclaim.folder_bytes

    def slow(tree: Path, name: str) -> int | None:
        rig.clock.t += 1
        return real(tree, name)

    monkeypatch.setattr(worktree_reclaim, "folder_bytes", slow)
    reply = await rig.reclaimer.preview()
    assert [tree["worktree_id"] for tree in reply["worktrees"]] == [TREE_A]
    assert reply["skipped"] == [{"worktree_id": TREE_B, "reason": "not_reached"}]


@needs_git
async def test_refused_and_failed_trees_are_skipped_or_partial(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "a/blob.bin", b"x" * 3)
    _write(rig.tree, "b/blob.bin", b"x" * 2)
    for worktree_id in (TREE_B, "tree-c", "tree-d"):
        rig.fake.trees.append(_idle(worktree_id, rig.tree, rig.main))
    preview = await rig.reclaimer.preview()
    assert len(preview["worktrees"]) == 4
    rig.fake.answers = {
        TREE_B: "live",
        "tree-c": WorktreeError("worktree_not_ready"),
        "tree-d": CodeError("git_settings_changed"),
    }
    real = worktree_reclaim.delete_folder
    monkeypatch.setattr(
        worktree_reclaim, "delete_folder", lambda tree, name: name != "b/" and real(tree, name)
    )
    caplog.set_level(logging.WARNING)

    reply = await rig.reclaimer.reclaim(preview["token"])

    skipped = {"outcome": "skipped", "bytes": 0, "deleted": 0, "left": 0}
    assert reply == {
        "bytes": 3,
        "worktrees": [
            {"worktree_id": TREE_A, "outcome": "partial", "bytes": 3, "deleted": 1, "left": 1},
            {"worktree_id": TREE_B, **skipped, "reason": "live"},
            {"worktree_id": "tree-c", **skipped, "reason": "worktree_not_ready"},
            {"worktree_id": "tree-d", **skipped, "reason": "git_settings_changed"},
        ],
    }
    assert (rig.tree / "b" / "blob.bin").is_file()
    assert rig.reclaims == 1
    assert caplog.records and all(
        str(tmp_path) not in record.getMessage() and "blob" not in record.getMessage()
        for record in caplog.records
    )


@needs_git
async def test_a_tree_whose_include_file_turns_unreadable_is_skipped(tmp_path: Path) -> None:
    rig = Setup(tmp_path)
    _write(rig.tree, "a/blob.bin")
    preview = await rig.reclaimer.preview()
    _write(rig.tree, ".worktreeinclude", b"#" * (64 * 1024 + 1))

    reply = await rig.reclaimer.reclaim(preview["token"])

    assert reply["worktrees"] == [
        {
            "worktree_id": TREE_A,
            "outcome": "skipped",
            "reason": "include_unreadable",
            "bytes": 0,
            "deleted": 0,
            "left": 0,
        }
    ]
    assert (rig.tree / "a" / "blob.bin").is_file()


@needs_git
async def test_preview_and_confirm_through_the_real_guard(tmp_path: Path) -> None:
    home = _home(tmp_path)
    rig = home.rig
    worktree = await home.make("clean")
    tree = Path(worktree.path)
    exclude = Path(_git(rig.repo, "rev-parse", "--git-path", "info/exclude").strip())
    exclude = exclude if exclude.is_absolute() else rig.repo / exclude
    exclude.parent.mkdir(parents=True, exist_ok=True)
    exclude.write_text("node_modules/\n", encoding="utf-8")
    _write(tree, "node_modules/pkg/index.js", b"x" * 64)
    _age(tree, OLD)
    rig.store.update_worktree_state(worktree.worktree_id, "ready", "ready", STAMP)
    reclaimer = Reclaimer(rig.service, rig.git)

    preview = await reclaimer.preview()
    assert [(tree["worktree_id"], tree["bytes"]) for tree in preview["worktrees"]] == [
        (worktree.worktree_id, 64)
    ]
    reply = await reclaimer.reclaim(preview["token"])

    assert reply["worktrees"] == [
        {
            "worktree_id": worktree.worktree_id,
            "outcome": "reclaimed",
            "bytes": 64,
            "deleted": 1,
            "left": 0,
        }
    ]
    assert not (tree / "node_modules").exists()
    row = rig.store.get_worktree(worktree.worktree_id)
    assert row is not None and row["state"] == "ready" and row["updated_at"] > STAMP
    # The tree's own times were put back: it still reads as idle.
    trees, _skips = await rig.service.idle_trees()
    assert [found.row["worktree_id"] for found in trees] == [worktree.worktree_id]
