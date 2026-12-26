"""A frozen copy of a folder, for the agent that checks what another agent wrote there.

`make` writes the folder as it is now (every file Git tracks or would add, no ignored one) into
`dest` as plain files, with `CHANGES.diff` at its top: one diff from the base commit to that
state. The reader works in the copy, so nothing the writer left in the folder reaches it as code
or orders: provider settings, skills, MCP servers and local instruction files are left out at any
depth, `AGENTS.md` and `CLAUDE.md` hold the base commit's text, a link is a small text file, and
no folder of the copy is a repository to Git. The diff still shows the change of everything left
out.

The folder can be a protected vault, so nothing is written in it, its `.git` included (`add -A`
would store objects there and re-date its packs). Python copies the files byte for byte, and Git
compares them through a throwaway Git folder of the app's own (`_through`), where no setting of
the repository names a program: no hook, no filter, no diff driver.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import ntpath
import os
import shutil
import stat
import struct
import sys
import tempfile
import time
from collections.abc import Callable, Collection, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple

from viki_agent import osfs, protection, rails, winproc
from viki_agent.code.code_diff import _DIFF_FLAGS
from viki_agent.code.code_files import CodeError, _bad_part
from viki_agent.code.code_git import _LOST, CodeGit, chunks
from viki_agent.code.code_range import (
    MAX_COMMITS,
    OID,
    _commits,
    _one_oid,
    nul_fields,
    tree_entries,
)
from viki_agent.code.merge_proof import candidate_bases
from viki_agent.code.worktree_archive import (
    _UUID,
    FILES_TIMEOUT_S,
    LONG_PATHS,
    ArchiveError,
    _run,
)
from viki_agent.code.worktrees import parse_worktree_list
from viki_agent.drivers.roster import PROVIDER_HOMES
from viki_agent.session import now_iso
from viki_agent.session_temp import _plain_folder, _writable_again
from viki_agent.workspaces import _reparse, root_key

CHANGES = "CHANGES.diff"
MAX_FILES = 20_000
MAX_BYTES = 512 * 1024 * 1024
MAX_MISSED = 20  # the names `CHANGES.diff` lists of what the copy could not take
TRIES = 2  # a folder that changes while it is copied is copied once more, then refused
COPY_WORKERS = 8
COPY_CHUNK = 1024 * 1024
# Windows refuses to rename a folder while a scanner has a file in it open.
MOVE_TRIES = 5
MOVE_WAIT_S = 0.2
_pause: Callable[[float], None] = time.sleep  # tests replace it: no test waits for real

# Compared with each part of a path in any letter case: what an agent takes from its working
# folder as settings, skills, servers or orders.
_LEFT_OUT = PROVIDER_HOMES | {
    ".git",
    ".agents",
    ".mcp.json",
    "claude.local.md",
    "agents.override.md",
}
_FROM_BASE = frozenset({"agents.md", "claude.md"})
# How the repository stores a file: the only settings of its own `_through` applies.
_STORED_AS = frozenset({"core.autocrlf", "core.eol", "core.filemode", "core.symlinks"})
_WORK = ".work"  # after `dest`'s name: where `make` builds, on the same volume

_LOGGER = logging.getLogger(__name__)

_WORDS = {
    "no_history": "This folder has no Git history, so there is nothing to compare it with.",
    "submodule": "This folder holds a Git submodule, which a review copy can't take in.",
    "too_large": f"This folder holds more than {MAX_FILES:,} files or"
    f" {MAX_BYTES // 1024**2} MiB, too much for a review copy.",
    "git_failed": "The review copy could not be made: Git could not read the folder, its files"
    " kept changing, or the copy could not be written.",
}


class CopyRefused(RuntimeError):
    """No copy. `code` is one of `_WORDS`, whose plain words are the message."""

    def __init__(self, code: str) -> None:
        super().__init__(_WORDS[code])
        self.code = code


@dataclass(frozen=True)
class ReviewCopy:
    """`state` is text for `changed_since`: the commit the folder stood on, and a digest of each
    file that differed from it. It is no Git tree: only an object written into the repository
    could be one."""

    base: str
    state: str
    made_at: str
    files: int  # in the copy, `CHANGES.diff` aside
    changed: int  # paths in `CHANGES.diff`


class _Stamp(NamedTuple):
    mode: int
    inode: int
    size: int
    mtime_ns: int


@dataclass(frozen=True)
class _Look:
    """The folder `root` at one moment. Paths are relative to it and use `/`."""

    git: CodeGit
    root: Path
    top: str  # the work tree's top, which can lie above the folder
    prefix: str  # the folder below that top: "", or a path ending in `/`
    objects: Path
    head: str
    branch: str | None  # None on a detached head
    tracked: dict[str, tuple[str, str]]  # mode and object id in the index
    files: dict[str, _Stamp]  # the files and links on disk that Git tracks or would add
    sparse: frozenset[str]  # tracked files a sparse checkout keeps off the disk
    missed: tuple[str, ...]  # what Git would add and the copy can't take


def make(git: CodeGit, root: Path, dest: Path, *, base: str | None) -> ReviewCopy:
    """Copy `root` into `dest`, or bring the copy there to the folder's state of now.

    `base` is the commit an app-made worktree started from; None works it out (`_base`). `dest`
    itself stays the same folder, and its old contents give way to the new in a few renames.
    A refusal before anything is written leaves an older copy as it was; any later failure
    leaves `dest` empty."""
    work = dest.with_name(dest.name + _WORK)
    with _reading(git, root):
        look = _look(git, root)
        try:
            _private(dest.parent)
            copy = _settled(look, base, work)
            _private(dest)
            _swap(work, dest)
        except BaseException:
            _empty(dest)
            raise
        finally:
            _remove(work)
        return copy


def changed_since(git: CodeGit, root: Path, state: str) -> list[str]:
    """The files of `root` that are not as they were at `ReviewCopy.state`, untracked files and
    the ones a copy leaves out included, sorted. A commit alone changes no file."""
    with _reading(git, root):
        then = json.loads(state)
        look = _look(git, root)
        with _through(look) as run:
            now = _uncommitted(run, look, then["commit"])
        before: dict[str, str | None] = then["files"]
        return sorted(
            path
            for path in before.keys() | now.keys()
            if before.get(path, "as committed") != now.get(path, "as committed")
        )


def delete(dest: Path) -> None:
    """Delete the copy, and what a `make` that was killed left beside it."""
    _remove(dest)
    _remove(dest.with_name(dest.name + _WORK))


def sweep(folder: Path, keep: Collection[str]) -> None:
    """At launch: delete every copy in `folder` whose session id is not in `keep`, and every
    unfinished one. Any other name is left alone, and so is a `folder` that is a link."""
    if not _plain_folder(folder):
        return
    for name in os.listdir(folder):
        session_id = name.removesuffix(_WORK)
        if _UUID.fullmatch(session_id) and (name != session_id or session_id not in keep):
            _remove(folder / name)


# --- reading the folder ----------------------------------------------------------------------


@contextmanager
def _reading(git: CodeGit, root: Path) -> Iterator[None]:
    """One Git operation on `root` whose every failure is a `CopyRefused`."""
    try:
        if rails._has_git_scope_override():
            raise CopyRefused("git_failed")
        # A vault's own settings are nobody's to trust, at any policy.
        with nullcontext() if _trusted(git, root) else winproc.untrusted_git(), git.scope():
            yield
    except CopyRefused:
        raise
    except Exception as exc:
        # Only the type: a message may hold a path or Git stderr.
        _LOGGER.warning("review copy: refused (%s)", type(exc).__name__)
        raise CopyRefused("git_failed") from None


def _trusted(git: CodeGit, root: Path) -> bool:
    """Whether `root` is a trusted code folder or one of its ready worktrees."""
    folders = {
        workspace.workspace_id: workspace.root.key
        for workspace in git._workspaces.list(kind="code")
        if workspace.policy == "ordinary"
    }
    store, key = git._bot_code_store, root_key(root)
    return key in folders.values() or (
        store is not None
        and any(
            row["workspace_id"] in folders and root_key(row["path"]) == key
            for row in store.worktrees_in_states(("ready",))
        )
    )


def _ask(git: CodeGit, root: Path, *args: str) -> str:
    """Git's answer, with time enough on a busy computer: a timeout refuses the whole copy."""
    return _run(git, root, *args, config=LONG_PATHS, timeout=FILES_TIMEOUT_S)


def _look(git: CodeGit, root: Path) -> _Look:
    """The folder now. It writes nothing, so its refusals come before any write."""
    if not any(os.path.lexists(folder / ".git") for folder in (root, *root.parents)):
        raise CopyRefused("no_history")
    asked = ("--show-toplevel", "--show-prefix", "--git-path", "objects", "HEAD^{commit}")
    try:
        answer = _ask(git, root, "rev-parse", *asked, "--symbolic-full-name", "HEAD")
    except ArchiveError:
        inside = git.answer(root, "rev-parse", "--is-inside-work-tree") == "true\n"
        if inside and git.answer(root, "rev-parse", "--verify", "--quiet", "HEAD") is None:
            raise CopyRefused("no_history") from None  # a repository without a commit
        raise
    top, prefix, objects, head, branch, _ = answer.split("\n")
    tracked: dict[str, tuple[str, str]] = {}
    skipped: set[str] = set()
    for record in nul_fields(_ask(git, root, "ls-files", "-z", "-s", "-v")):
        fields, _, path = record.partition("\t")
        tag, mode, oid, stage = fields.split(" ")
        if mode == "160000":
            raise CopyRefused("submodule")
        if stage in "02" or path not in tracked:  # 2: our side of an unmerged path
            tracked[path] = mode, oid
        if tag in "Ss":
            skipped.add(path)
    others = nul_fields(_ask(git, root, "ls-files", "-z", "-o", "--exclude-standard"))
    files = _on_disk(root, (*tracked, *others))
    return _Look(
        git=git,
        root=root,
        top=top,
        prefix=prefix,
        objects=Path(os.path.abspath(root / objects)),
        head=head,
        branch=None if branch == "HEAD" else branch.removeprefix("refs/heads/"),
        tracked=tracked,
        files=files,
        sparse=frozenset(skipped - files.keys()),
        missed=tuple(path for path in others if path not in files),
    )


def _on_disk(root: Path, paths: Iterable[str]) -> dict[str, _Stamp]:
    """Each of `paths` that is a file or a link reached through plain folders alone. Git for
    Windows walks into a junction, and an index entry can lie behind a link or name a place
    outside the folder: none of these is the folder's own file."""
    plain = {"": True}

    def reached(folder: str) -> bool:
        if folder not in plain:
            above = folder.rpartition("/")[0]
            plain[folder] = reached(above) and _plain_folder(Path(_at(root, folder)))
        return plain[folder]

    files: dict[str, _Stamp] = {}
    size = 0
    for path in paths:
        if not _nameable(path) or not reached(path.rpartition("/")[0]):
            continue
        try:
            info = os.lstat(_at(root, path))
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
            files[path] = _Stamp(info.st_mode, info.st_ino, info.st_size, info.st_mtime_ns)
            size += info.st_size
            if len(files) > MAX_FILES or size > MAX_BYTES:
                raise CopyRefused("too_large")
    return files


def _nameable(path: str) -> bool:
    """Whether `path` stays inside its folder and this system can hold each part of it. False too
    for a name Git's output lost (`_LOST`) and a nested repository, which Git lists as `x/`."""
    parts = path.split("/")
    if _LOST in path or any(part.casefold() in ("", ".", "..", ".git") for part in parts):
        return False
    return sys.platform != "win32" or not any(
        _bad_part(part) or ntpath.isreserved(part) for part in parts
    )


def _at(folder: Path, path: str) -> str:
    """The `_nameable` `path` below `folder`, as an OS call takes it past MAX_PATH."""
    return os.path.join(osfs.long_path(folder), *path.split("/"))


def _open(look: _Look, path: str) -> io.BufferedReader | io.BytesIO:
    """A file's bytes, or for a link its target's name: a link is never followed."""
    where = _at(look.root, path)
    if stat.S_ISLNK(look.files[path].mode):
        return io.BytesIO(os.fsencode(os.readlink(where)))
    return open(where, "rb")


# --- comparing it with a commit --------------------------------------------------------------


@contextmanager
def _through(look: _Look) -> Iterator[Callable[..., str]]:
    """Git on the folder's files through a throwaway Git folder: its objects are the
    repository's, by reference, and its index names what `look` found. So Git reads the folder,
    writes only in the throwaway one, and applies no setting of the repository but `_STORED_AS`."""
    listed = nul_fields(_ask(look.git, look.root, "config", "-z", "--list"))
    stored = [entry for entry in listed if entry.partition("\n")[0] in _STORED_AS]
    algorithm = "sha256" if len(look.head) == 64 else "sha1"
    with tempfile.TemporaryDirectory(prefix="viki-review-", ignore_cleanup_errors=True) as folder:
        own = Path(folder)
        for name in ("hooks", "info", "objects/info", "refs"):
            (own / name).mkdir(parents=True)
        for name, text in {
            "HEAD": "ref: refs/heads/none",
            "config": "[core]\n\trepositoryformatversion = 1\n"
            f"[extensions]\n\tobjectformat = {algorithm}",
            # Over the folder's own `.gitattributes`: `-diff` there would hide a change's text.
            "info/attributes": "* !diff",
            "objects/info/alternates": look.objects.as_posix(),
        }.items():
            (own / name).write_bytes(f"{text}\n".encode())
        index = own / "hooks" / "index"  # `winproc.git` looks for hooks beside it: there is none
        index.write_bytes(_index(look, algorithm))
        config = (
            *LONG_PATHS,
            *(part for entry in stored for part in ("-c", entry.replace("\n", "=", 1))),
            *(f"--git-dir={own}", f"--work-tree={look.top}"),
        )

        def run(*args: str) -> str:
            return _run(
                look.git, look.root, *args, config=config, timeout=FILES_TIMEOUT_S, index=index
            )

        run("update-index", "-q", "--refresh")  # later calls then read only the files that differ
        yield run


def _index(look: _Look, algorithm: str) -> bytes:
    """A Git index (gitformat-index, version 2) of the files on disk. Like the one `read-tree`
    writes it holds no stat data, so Git compares each file by its content, and no index flag or
    kept modification time hides a change. Built here because `update-index --index-info` takes
    its entries from stdin, which `winproc.git` does not feed."""
    unknown = "100644", "1" * len(look.head)  # an untracked file: no object, so never "clean"
    data = bytearray(struct.pack(">4sLL", b"DIRC", 2, len(look.files)))
    for name, (mode, oid) in sorted(
        ((look.prefix + path).encode(), look.tracked.get(path, unknown)) for path in look.files
    ):
        entry = struct.pack(">24xL12x", int(mode, 8)) + bytes.fromhex(oid)
        entry += struct.pack(">H", min(len(name), 0xFFF)) + name
        data += entry + bytes(8 - len(entry) % 8)
    return bytes(data) + hashlib.new(algorithm, data).digest()


def _differing(run: Callable[..., str], look: _Look, commit: str) -> list[str]:
    """The paths whose file on disk is not the one `commit` holds, a deleted one included."""
    if not OID.fullmatch(commit):
        raise ValueError("not a commit id")
    raw = run("diff", "--name-only", "-z", "--relative", *_DIFF_FLAGS, commit, "--")
    return [path for path in nul_fields(raw) if path not in look.sparse]


def _uncommitted(run: Callable[..., str], look: _Look, commit: str) -> dict[str, str | None]:
    """A digest of each file that differs from `commit`, None for one that is gone."""
    found: dict[str, str | None] = dict.fromkeys(_differing(run, look, commit))
    for path in found.keys() & look.files.keys():
        with _open(look, path) as source:
            found[path] = hashlib.file_digest(source, "sha256").hexdigest()[:32]
    return found


def _base(look: _Look) -> str:
    """The commit a change in the folder starts from: on a branch of its own, the nearest commit
    it shares with a branch it can merge into (the main checkout's, a remote's default, `main` or
    `master`); on one of those, or on none, HEAD."""
    git, root, branch = look.git, look.root, look.branch
    if branch is None:
        return look.head
    listing = parse_worktree_list(_ask(git, root, "worktree", "list", "--porcelain", "-z"))
    main = next(iter(listing.values())).branch  # the main checkout comes first
    bases = candidate_bases(git, root, None if main == f"refs/heads/{branch}" else main, branch)
    if not bases.names:  # unread, which must not pass for "no target": the diff would be short
        raise CodeError("git_failed")
    if branch.casefold() in bases.names or not bases.refs:
        return look.head
    shared = git.answer(root, "merge-base", look.head, *(target.oid for target in bases.refs))
    return look.head if shared is None else _one_oid(shared)


# --- writing the copy ------------------------------------------------------------------------


def _settled(look: _Look, base: str | None, work: Path) -> ReviewCopy:
    """Build the copy in `work` from a folder that is the same before and after."""
    for _ in range(TRIES):
        copy = None
        try:
            copy = _build(look, base, work)
        except Exception as exc:  # such as a file that went away under the copy
            _LOGGER.warning("review copy: a try failed (%s)", type(exc).__name__)
        now = _look(look.git, look.root)
        if copy is not None and now.files == look.files:
            return copy
        look = now
    raise CopyRefused("git_failed")


def _build(look: _Look, base: str | None, work: Path) -> ReviewCopy:
    made_at = now_iso()
    base = _base(look) if base is None else base
    _remove(work)
    _private(work)
    new = work / "new"
    for folder in (new, work / "old"):
        folder.mkdir()
    with _through(look) as run:
        state = {"commit": look.head, "files": _uncommitted(run, look, look.head)}
        changed = _differing(run, look, base)
        with open(new / CHANGES, "xb") as diff:
            diff.write(_introduction(look, base, made_at, len(changed)).encode())
            part = work / "part"
            for group in chunks(changed):
                run("diff", f"--output={part}", "--relative", *_DIFF_FLAGS, base, "--", *group)
                with open(part, "rb") as source:
                    shutil.copyfileobj(source, diff, COPY_CHUNK)

    def copy(path: str) -> int:
        with _open(look, path) as source, suppress(FileExistsError):
            with osfs.open_new_private(_at(new, path)) as target:
                shutil.copyfileobj(source, target, COPY_CHUNK)
            return 1
        return 0  # the folder's own `CHANGES.diff`, or two names this disk holds as one file

    taken = [path for path in look.files if not _held_back(path)]
    for folder in {path.rpartition("/")[0] for path in taken}:
        os.makedirs(_at(new, folder), exist_ok=True)
    with ThreadPoolExecutor(COPY_WORKERS) as pool:
        files = sum(pool.map(copy, taken))
    for path, text in _instructions(look, base, changed).items():
        where = _at(new, path)
        # Passed over where the folder now holds another kind of entry at a name on its way.
        with suppress(FileExistsError, FileNotFoundError, NotADirectoryError):
            os.makedirs(os.path.dirname(where), exist_ok=True)
            if not os.path.isdir(where):  # opening one is a `PermissionError` on Windows
                with osfs.open_new_private(where) as target:
                    target.write(text)
                files += 1
    return ReviewCopy(
        base=base,
        state=json.dumps(state, ensure_ascii=False, separators=(",", ":")),
        made_at=made_at,
        files=files,
        changed=len(changed),
    )


def _held_back(path: str) -> bool:
    """Whether the copy does not take the folder's own file at `path`. A `HEAD` is what makes Git
    open a folder without `.git` as a repository, whose settings name programs."""
    parts = path.casefold().split("/")
    return parts[-1] in (*_FROM_BASE, "head") or not _LEFT_OUT.isdisjoint(parts)


def _instructions(look: _Look, base: str, changed: list[str]) -> dict[str, bytes]:
    """Every `AGENTS.md` and `CLAUDE.md` of `base`, as it holds them: one that is there now is in
    `look.files`, one that is gone in `changed`."""
    named = [
        path
        for path in sorted({*look.files, *changed})
        if _nameable(path)
        and (parts := path.casefold().split("/"))[-1] in _FROM_BASE
        and _LEFT_OUT.isdisjoint(parts)
    ]
    return {
        path: look.git.git(
            look.root, "cat-file", "blob", entry.oid, timeout=FILES_TIMEOUT_S, keep_cr=True
        ).encode()
        for path, entry in tree_entries(look.git, look.root, base, named).items()
        if entry.type == "blob"
    }


def _introduction(look: _Look, base: str, made_at: str, changed: int) -> str:
    """The lines above the diff. Names and subjects stay on their line, so none of them can pass
    for a part of the diff."""
    form = ("--format=%H%x00%cI%x00%s", f"--max-count={MAX_COMMITS + 1}")
    commits, more = _commits(
        _ask(look.git, look.root, "log", "-z", *form, f"{base}..{look.head}", "--")
    )
    lines = [
        "What changed in this folder from its base commit to the moment this copy was made.",
        f"Made: {made_at}",
        f"Base commit: {base}",
        f"Commits since then: {len(commits)}{' or more' if more else ''}",
        *(f"  {commit.oid[:12]} {' '.join(commit.subject.split())}" for commit in commits),
    ]
    if look.missed:
        names = [json.dumps(name, ensure_ascii=False) for name in look.missed[:MAX_MISSED]]
        if len(look.missed) > MAX_MISSED:
            names.append(f"and {len(look.missed) - MAX_MISSED} more")
        lines.append(f"Not in this copy, nor in this diff: {', '.join(names)}")
    lines.append(f"Files changed: {changed}" if changed else "Nothing changed since the base.")
    return "\n".join(lines) + "\n\n"


def _private(folder: Path) -> None:
    """Make `folder` when it is missing. It must be a plain folder of this user alone."""
    protection.create_private_directory(folder)  # False when it exists
    protection.require_private_directory(folder)


def _swap(work: Path, dest: Path) -> None:
    """The old contents out and the new ones in, a rename for each name at the top.
    `CHANGES.diff` leaves first and comes last, so a copy that holds it is a whole one."""
    for name in sorted(os.listdir(dest), key=lambda name: name != CHANGES):
        _move(dest / name, work / "old" / name)
    for name in sorted(os.listdir(work / "new"), key=lambda name: name == CHANGES):
        _move(work / "new" / name, dest / name)


def _move(source: Path, target: Path) -> None:
    for left in reversed(range(MOVE_TRIES)):
        try:
            os.rename(source, target)
            return
        except PermissionError:
            if not left:
                raise
            _pause(MOVE_WAIT_S)


def _empty(folder: Path) -> None:
    if _plain_folder(folder):
        for name in os.listdir(folder):
            _remove(folder / name)


def _remove(path: Path) -> None:
    """Delete `path` with its contents, a link or junction there or inside as the link it is.
    What can't be deleted stays, logged by type."""
    if not os.path.lexists(path):
        return
    try:
        info = os.lstat(path)
        if stat.S_ISDIR(info.st_mode) and not _reparse(info):
            shutil.rmtree(osfs.long_path(path), onexc=_writable_again)
        else:
            os.unlink(path)
    except Exception as exc:  # OSError, or whatever the retry raised
        _LOGGER.warning("review copy: not deleted (%s)", type(exc).__name__)
