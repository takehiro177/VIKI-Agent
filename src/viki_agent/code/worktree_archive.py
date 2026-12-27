"""Git plumbing for the worktree cleanup's archives.

An archive is a commit shaped like `git stash`'s: its tree holds what `git add -A` takes from the
worktree (HEAD with the staged, unstaged and untracked changes, and no ignored file), its first
parent is HEAD and its second an index commit, whose tree is the index and whose one parent is
HEAD. `refs/viki/archive/<worktree id>` names it. `snapshot` builds both trees in a private
temporary index, a copy of the worktree's own, which it reads and does not write; it refuses an
index that holds a nested repository's entry, which `add -A` would start Git inside.

Every write here runs with `core.hooksPath` at an empty private folder (the `index=` calls get
theirs from `winproc.git`), so no repository hook runs; commits carry VIKI Agent's identity and
`--no-gpg-sign`, so no signing program runs; each `update-ref` names the old value it expects,
and `--no-deref` makes it change the ref it names rather than a symbolic ref's target. A Git or
OS failure is `ArchiveError("git_failed")`, logged by subcommand and exception type only.
"""

from __future__ import annotations

import filecmp
import hashlib
import logging
import os
import re
import shutil
import stat
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from viki_agent import osfs
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import GIT_TIMEOUT_S, CodeGit, chunks, hooks_off
from viki_agent.code.git_guard import git_operation

PREFIX = "refs/viki/archive/"
FILES_TIMEOUT_S = 120.0  # `add -A` and `checkout-index -a`, which read or write every file

_LOGGER = logging.getLogger(__name__)
_OID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_DATE = re.compile(r"[0-9]*")
_IDENTITY = ("-c", "user.name=VIKI Agent", "-c", "user.email=viki-agent@invalid")


class ArchiveError(Exception):
    """A failed archive step: only `.code`, never a path."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Snapshot:
    """A worktree as Git objects: HEAD, the sha256 of its index file (None without one), the
    index's tree and the tree of what `add -A` takes."""

    head: str
    index_digest: str | None
    index_tree: str
    tree: str


@dataclass(frozen=True)
class Archive:
    worktree_id: str
    oid: str
    archived_at: str


def _run(
    git: CodeGit,
    root: Path,
    *args: str,
    config: tuple[str, ...] = (),
    timeout: float = GIT_TIMEOUT_S,
    index: Path | None = None,
) -> str:
    """`CodeGit.git` with `config` before the subcommand; settings refusals propagate."""
    try:
        if index is None:
            return git.git(root, *config, *args, timeout=timeout)
        return git.git(root, *config, *args, timeout=timeout, index=index)
    except CodeError as exc:
        if exc.code == "git_settings_changed":
            raise
        raise ArchiveError("git_failed") from None
    except Exception as exc:  # RuntimeError, or TimeoutExpired (TID251 bans naming it)
        # Only the subcommand and exception type: a message may hold a path or git stderr.
        _LOGGER.warning("worktree archive: git %s failed (%s)", args[0], type(exc).__name__)
        raise ArchiveError("git_failed") from None


def _oid(raw: str) -> str:
    lines = raw.splitlines()
    if len(lines) != 1 or not _OID.fullmatch(lines[0]):
        raise ArchiveError("git_failed")
    return lines[0]


def _old_value(oid: str) -> None:
    """An `update-ref -d` old value: all zeros there would delete without any check."""
    if not _OID.fullmatch(oid) or not oid.strip("0"):
        raise ValueError("not an object id")


def _copy_index(source: Path, target: Path) -> str | None:
    """Copy the index file `source` to `target` with its mtime, and answer the sha256 of the
    bytes copied; None when there is no index. Git compares an entry's content, not only its
    stat data, while the entry is as new as the index file, so the copy keeps the original's
    mtime, read before the bytes and so no newer than they are."""
    try:
        info = source.stat()
        data = source.read_bytes()
    except FileNotFoundError:
        return None
    target.write_bytes(data)
    os.utime(target, ns=(info.st_atime_ns, info.st_mtime_ns))
    return hashlib.sha256(data).hexdigest()


def _same_bytes(one: Path, other: Path) -> bool:
    """Whether both are plain files holding the same bytes; False when either cannot be read."""
    try:
        paths = [osfs.long_path(path) for path in (one, other)]
        if any(not stat.S_ISREG(os.lstat(path).st_mode) for path in paths):
            return False
        return filecmp.cmp(*paths, shallow=False)
    except OSError:
        return False


@git_operation
def tracked_differences(git: CodeGit, tree: Path, expected: str, code_root: Path) -> set[str]:
    """Tracked files of `tree` that are not what a checkout of the Git tree `expected` writes.

    A writer can keep a file's size and modification time, so a fresh index, which holds no
    file stats, makes Git compare the contents. That alone also names a file nobody touched
    whose bytes do not convert back to its blob (committed with CRLF before `.gitattributes`
    said `text`, or raw under a filter), so each file it names is written out again and compared
    byte for byte. A Bot copy's commands run without a filter that rewrites files on checkout,
    which wrote the copy's files all the same: there `code_root`'s settings write them. The
    worktree's own index stays untouched.
    """
    try:
        tmp = tempfile.TemporaryDirectory(prefix="viki-compare-", ignore_cleanup_errors=True)
    except OSError:
        raise ArchiveError("git_failed") from None
    with tmp as folder:
        private, written = Path(folder) / "index", Path(folder) / "files"
        private.mkdir()  # `index=` points Git's hooks at the folder that holds the index
        index = private / "index"
        fresh = ("-c", "core.ignoreStat=false")
        _run(git, tree, "read-tree", expected, index=index, config=fresh)
        raw = _run(
            git, tree, "diff", "--no-ext-diff", "--no-textconv", "--no-renames",
            "--ignore-submodules=all", "--raw", "--no-abbrev", "-z", expected, "--",
            timeout=FILES_TIMEOUT_S, index=index, config=fresh,
        )  # fmt: skip
        fields = raw.split("\0")[:-1]
        differing = set(fields[1::2])
        # `:<mode> <mode> <blob> <blob> <status>`: only the same kind of file can be untouched.
        same_kind = [
            path
            for entry, path in zip(fields[::2], fields[1::2], strict=True)
            if entry[1:7] == entry[8:14]
        ]
        writer = code_root if git.unfiltered(tree)[1] else tree
        for paths in chunks(same_kind):
            _run(
                git, writer, "checkout-index", f"--prefix={written.as_posix()}/", "--", *paths,
                timeout=FILES_TIMEOUT_S, index=index,
            )  # fmt: skip
        same = {path for path in same_kind if _same_bytes(tree / path, written / path)}
        shutil.rmtree(osfs.long_path(written), ignore_errors=True)  # past MAX_PATH too
        return differing - same


@git_operation
def snapshot(git: CodeGit, tree: Path) -> Snapshot:
    """The worktree `tree` as a `Snapshot`, built in a private temporary index that starts as a
    copy of its own index (HEAD's tree when it has none): that index's tree, then `add -A` there
    and the tree of the result. An index that holds a nested repository's entry is refused:
    to tell whether one changed, `add -A` starts Git inside it, under settings of its own."""
    head = _oid(_run(git, tree, "rev-parse", "--verify", "HEAD^{commit}"))
    found = _run(git, tree, "rev-parse", "--git-path", "index").splitlines()
    if len(found) != 1 or not found[0]:
        raise ArchiveError("git_failed")
    try:
        tmp = tempfile.TemporaryDirectory(prefix="viki-archive-", ignore_cleanup_errors=True)
    except OSError:
        raise ArchiveError("git_failed") from None
    with tmp as folder:
        index = Path(folder) / "index"
        try:
            digest = _copy_index(tree / found[0], index)  # an absolute answer stays as it is
        except OSError:
            raise ArchiveError("git_failed") from None
        if digest is None:
            _run(git, tree, "read-tree", head, index=index)
        staged = _run(git, tree, "ls-files", "-z", "--stage", index=index)
        if any(entry.startswith("160000 ") for entry in staged.split("\0")):
            raise ArchiveError("git_failed")
        index_tree = _oid(_run(git, tree, "write-tree", index=index))
        _run(git, tree, "add", "-A", timeout=FILES_TIMEOUT_S, index=index)
        files_tree = _oid(_run(git, tree, "write-tree", index=index))
    if tracked_differences(git, tree, files_tree, tree):
        raise ArchiveError("changed")
    return Snapshot(head, digest, index_tree, files_tree)


@git_operation
def save(
    git: CodeGit, code_root: Path, worktree_id: str, snap: Snapshot, *, branch: str | None
) -> str:
    """Commit `snap` as the archive of the worktree `worktree_id` and point its ref at it,
    moving the ref only from the value read here (zeros when it is absent). Answers the
    archive commit."""
    ref = PREFIX + worktree_id
    with hooks_off(ArchiveError("git_failed")) as hooks:
        config = (*hooks, *_IDENTITY)
        index_commit = _oid(
            _run(
                git,
                code_root,
                "commit-tree",
                "--no-gpg-sign",
                "-p",
                snap.head,
                "-m",
                "VIKI Agent archive: index",
                snap.index_tree,
                config=config,
            )
        )
        archive = _oid(
            _run(
                git,
                code_root,
                "commit-tree",
                "--no-gpg-sign",
                "-p",
                snap.head,
                "-p",
                index_commit,
                "-m",
                f"VIKI Agent archive of {branch or 'detached HEAD'}",
                snap.tree,
                config=config,
            )
        )
        current = _run(git, code_root, "for-each-ref", "--format=%(objectname)", ref).splitlines()
        if len(current) > 1:
            raise ArchiveError("git_failed")
        old = _oid(current[0]) if current else "0" * len(archive)
        _run(git, code_root, "update-ref", "--no-deref", ref, archive, old, config=hooks)
    return archive


@git_operation
def matches(git: CodeGit, tree: Path, oid: str) -> bool:
    """Whether `tree` still is what the archive `oid` was saved from: the same HEAD, staged
    changes and files. `ArchiveError` when either cannot be read."""
    saved = _run(
        git, tree, "rev-parse", f"{oid}^1", f"{oid}^2^{{tree}}", f"{oid}^{{tree}}",
        config=("--no-replace-objects",),
    ).splitlines()  # fmt: skip
    snap = snapshot(git, tree)
    return saved == [snap.head, snap.index_tree, snap.tree]


@git_operation
def restore_files(git: CodeGit, tree: Path, oid: str) -> None:
    """Check the archive `oid` out into `tree`, a fresh `--no-checkout` worktree: the archive's
    tree into the index and onto disk, then the index commit's tree into the index, so the
    staged, unstaged and untracked changes come back as a checkout writes them. Every read is
    `--no-replace-objects`, so a replace ref cannot swap the archive commit's own content."""
    with hooks_off(ArchiveError("git_failed")) as hooks:
        config = ("--no-replace-objects", *hooks)
        _run(git, tree, "read-tree", f"{oid}^{{tree}}", config=config)
        _run(git, tree, "checkout-index", "-a", config=config, timeout=FILES_TIMEOUT_S)
        _run(git, tree, "read-tree", f"{oid}^2^{{tree}}", config=config)


def _commit_and_parents(git: CodeGit, root: Path, rev: str) -> list[str] | None:
    """The commit `rev` names, then its parents; None when Git finds no such commit (`rev-list`
    answers nothing, with exit 0, for a tree or blob, hence the `^{commit}`)."""
    try:
        raw = git.answer(root, "rev-list", "--parents", "-n", "1", f"{rev}^{{commit}}", "--")
    except CodeError as exc:
        if exc.code == "git_settings_changed":
            raise
        raise ArchiveError("git_failed") from None
    if raw is None:
        return None
    lines = raw.splitlines()
    if len(lines) != 1 or not all(_OID.fullmatch(oid) for oid in lines[0].split(" ")):
        raise ArchiveError("git_failed")
    return lines[0].split(" ")


@git_operation
def parents(git: CodeGit, code_root: Path, ref: str) -> tuple[str, str] | None:
    """(HEAD, index commit) of the archive `ref`, a ref name or a commit id; None unless it is a
    commit with exactly two parents whose second has one parent, equal to the first."""
    archive = _commit_and_parents(git, code_root, ref)
    if archive is None or len(archive) != 3:
        return None
    index = _commit_and_parents(git, code_root, archive[2])
    if index is None or index[1:] != [archive[1]]:
        return None
    return archive[1], archive[2]


def _stamp(epoch: int) -> str:
    """`epoch` in `session.now_iso`'s format."""
    try:
        moment = datetime.fromtimestamp(epoch, UTC)
    except OverflowError, OSError, ValueError:
        raise ArchiveError("git_failed") from None
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


@git_operation
def list_archives(git: CodeGit, code_root: Path) -> list[Archive]:
    """Every archive ref with its commit's committer date. A ref whose name after `PREFIX` is not
    a canonical lower-case UUID, or which names no commit (so has no committer date), is
    skipped; a malformed line is `git_failed`."""
    raw = _run(
        git,
        code_root,
        "for-each-ref",
        "--format=%(refname)%00%(objectname)%00%(committerdate:unix)",
        PREFIX,
    )
    if raw and not raw.endswith("\n"):
        raise ArchiveError("git_failed")
    archives: list[Archive] = []
    for line in raw.split("\n")[:-1]:
        fields = line.split("\0")
        if (
            len(fields) != 3
            or not fields[0].startswith(PREFIX)
            or not _OID.fullmatch(fields[1])
            or not _DATE.fullmatch(fields[2])
        ):
            raise ArchiveError("git_failed")
        name, oid, date = fields
        worktree_id = name.removeprefix(PREFIX)
        if _UUID.fullmatch(worktree_id) and date:
            archives.append(Archive(worktree_id, oid, _stamp(int(date))))
    return archives


@git_operation
def drop(git: CodeGit, code_root: Path, ref: str, oid: str) -> None:
    """Delete the archive ref `ref` only while it names `oid`."""
    _old_value(oid)
    with hooks_off(ArchiveError("git_failed")) as hooks:
        _run(git, code_root, "update-ref", "--no-deref", "-d", ref, oid, config=hooks)


@git_operation
def delete_branch(
    git: CodeGit,
    code_root: Path,
    branch: str,
    head: str,
    *,
    remote_ok: bool = False,
    base: tuple[str, str] | None = None,
) -> bool:
    """Delete the branch `branch` only while it names `head`. False, with nothing written, while
    a `refs/remotes/*/<branch>` exists or a worktree, the main folder included, has it checked
    out: `update-ref` itself deletes a branch checked out elsewhere. `remote_ok`, for a branch
    proven merged, skips only the remote-tracking refusal; no remote-tracking ref is written.
    `base`, a git proof's base (`merge_proof.Proof.base` and `base_oid`), is read again just
    before the delete: False, with nothing written, unless that ref still names that commit.
    A malformed `base` (not under `refs/heads/` or `refs/remotes/`, or no commit id) is
    `ValueError` before any Git call."""
    _old_value(head)
    if base is not None:
        _old_value(base[1])
        if not base[0].startswith(("refs/heads/", "refs/remotes/")):
            raise ValueError("not a base ref")
    if not remote_ok:
        remote = _run(
            git, code_root, "for-each-ref", "--format=%(refname)", f"refs/remotes/*/{branch}"
        )
        if remote.strip():
            return False
    held = _run(git, code_root, "for-each-ref", "--format=%(worktreepath)", f"refs/heads/{branch}")
    if held.strip():
        return False
    if base is not None:
        found = _run(git, code_root, "for-each-ref", "--format=%(refname)%00%(objectname)", base[0])
        if found != f"{base[0]}\0{base[1]}\n":
            return False  # the base moved since the proof: its commits may be the branch's alone
    with hooks_off(ArchiveError("git_failed")) as hooks:
        _run(
            git,
            code_root,
            "update-ref",
            "--no-deref",
            "-d",
            f"refs/heads/{branch}",
            head,
            config=hooks,
        )
    return True
