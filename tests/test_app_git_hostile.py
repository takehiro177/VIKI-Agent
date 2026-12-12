"""The app's own Git reads in a folder nobody has trusted: the vault chip, a note's history and
the identity probe. Whatever the folder's repository settings name, those reads start no program,
fetch nothing and write nothing. Each case runs the real reader first, then shows the setting is
live with the same Git command run plainly, outside `winproc.untrusted_git`."""

from __future__ import annotations

import contextlib
import os
import shutil
import stat
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from viki_agent import rails, winproc
from viki_agent.vaults.vault_git import note_history
from viki_agent.workspaces import canonical_root, probe_identity

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not available")
SIGNATURE = (
    "gpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----"
)
# A host no test may reach: the guard refuses it before Git starts, and `_recorded` keeps every
# other command from starting at all.
HOST = "viki-test.invalid"
UNC = rf"\\{HOST}\s\x"
NT_UNC = rf"\??\UNC\{HOST}\s\x"  # the NT prefix: `\??\UNC\` is the network redirector
REFUSED = "git repository metadata refused"
LISTING = ["config", "--list", "--show-scope", "--no-includes", "-z"]


@pytest.fixture(autouse=True)
def _no_git_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    # A Git scope variable makes every reader stand down before it runs anything.
    for name in list(os.environ):
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)


def _git(cwd: Path, *args: str) -> str:
    """Setup only, outside the readers under test."""
    done = winproc.run(["git", *args], cwd=cwd)
    assert done.returncode == 0, done.stderr
    return done.stdout


def _repo(root: Path, commits: int = 1) -> Path:
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    for key, value in (
        ("user.email", "t@example.com"),
        ("user.name", "t"),
        ("core.autocrlf", "false"),
        ("commit.gpgsign", "false"),
    ):
        _git(root, "config", key, value)
    for number in range(commits):
        (root / "note.md").write_text(f"# note {number}\n", encoding="utf-8", newline="\n")
        _git(root, "add", "--", "note.md")
        _git(root, "commit", "-q", "-m", f"edit {number}")
    return root


def _command(marker: Path, tail: str = "") -> str:
    """A shell command a setting names: it leaves `marker` behind."""
    return f"echo ran > '{marker.as_posix()}'{tail}"


def _plain(root: Path, *args: str) -> None:
    """The reader's command without `winproc.untrusted_git`: it shows the setting is live. A
    command that fails can still have started the program first."""
    with contextlib.suppress(RuntimeError):
        winproc.git(root, *args)


def _stat_dirty(path: Path) -> None:
    """Same bytes, older mtime, as a copied or synced tree has: `status` hashes the file again,
    through any clean filter."""
    info = path.stat()
    os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns - 5_000_000_000))


def _signed(root: Path, *prefix: str) -> None:
    """HEAD rewritten with a signature header, which `log.showSignature` hands to the
    `gpg.program` the folder names. A hostile folder carries such a commit itself."""
    head, _, body = _git(root, *prefix, "cat-file", "commit", "HEAD").partition("\n\n")
    raw = root.parent / f"{root.name}-commit.txt"
    raw.write_bytes(f"{head}\n{SIGNATURE}\n\n{body}".encode())
    oid = _git(root, *prefix, "hash-object", "-t", "commit", "-w", raw.as_posix()).strip()
    _git(root, *prefix, "update-ref", "refs/heads/main", oid)


def _verifier(root: Path, marker: Path, *prefix: str) -> None:
    """A signature program shipped in the folder and named by a relative path."""
    tool = root / "verify"
    tool.write_text(f"#!/bin/sh\n{_command(marker)}\nexit 1\n", encoding="utf-8", newline="\n")
    tool.chmod(0o755)
    _git(root, *prefix, "config", "log.showSignature", "true")
    _git(root, *prefix, "config", "gpg.program", "./verify")


def _objects(root: Path) -> int:
    return sum(1 for path in (root / ".git" / "objects").rglob("*") if path.is_file())


# --- the vault chip ---------------------------------------------------------------------------


@needs_git
def test_the_vault_chip_runs_no_fsmonitor_hook(tmp_path: Path) -> None:
    vault = _repo(tmp_path / "vault")
    marker = tmp_path / "ran"
    _git(vault, "config", "core.fsmonitor", _command(marker, "; exit 1"))

    chip = rails.rails_read(vault, tmp_path / "project").git

    assert (chip.state, chip.branch, chip.dirty) == ("known", "main", 0)
    assert not marker.exists()
    _plain(vault, "status", "--porcelain")
    assert marker.exists()


@needs_git
@pytest.mark.parametrize("named_by", ["gitattributes", "info-attributes", "required-process"])
def test_the_vault_chip_runs_no_filter_the_folder_names(tmp_path: Path, named_by: str) -> None:
    vault = _repo(tmp_path / "vault")
    marker = tmp_path / "ran"
    if named_by == "gitattributes":
        (vault / ".gitattributes").write_text("*.md filter=x\n", encoding="utf-8", newline="\n")
        _git(vault, "add", ".gitattributes")
        _git(vault, "commit", "-q", "-m", "attributes")
    else:
        # Read whatever `--attr-source` says, and a plain file of an unpacked folder.
        (vault / ".git" / "info").mkdir(exist_ok=True)
        attributes = vault / ".git" / "info" / "attributes"
        attributes.write_text("*.md filter=x\n", encoding="utf-8", newline="\n")
    if named_by == "required-process":
        _git(vault, "config", "filter.x.process", _command(marker, "; exit 1"))
        _git(vault, "config", "filter.x.required", "true")
    else:
        _git(vault, "config", "filter.x.clean", _command(marker, "; cat"))
    _stat_dirty(vault / "note.md")

    chip = rails.git_chip(vault)

    assert (chip.state, chip.dirty) == ("known", 0)
    assert not marker.exists()
    _plain(vault, "status", "--porcelain")
    assert marker.exists()


@needs_git
@pytest.mark.parametrize("included_by", ["include", "include-if"])
def test_the_vault_chip_runs_no_filter_a_users_included_file_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, included_by: str
) -> None:
    """The user's own settings include a file that defines the driver the folder names: the
    guard's listing follows no include, so only today's names read sees that driver."""
    vault = _repo(tmp_path / "vault")
    (vault / ".gitattributes").write_text("*.md filter=x\n", encoding="utf-8", newline="\n")
    _git(vault, "add", ".gitattributes")
    _git(vault, "commit", "-q", "-m", "attributes")
    home = tmp_path / "home"
    home.mkdir()
    extra = home / "extra.cfg"
    marker = tmp_path / "ran"
    _git(tmp_path, "config", "--file", str(extra), "filter.x.clean", _command(marker, "; cat"))
    # `gitdir/i`: Windows paths can differ in case from the one Git compares.
    key = (
        "include.path"
        if included_by == "include"
        else f"includeIf.gitdir/i:{vault.resolve().as_posix()}/.path"
    )
    _git(tmp_path, "config", "--file", str(home / ".gitconfig"), key, extra.as_posix())
    for name in ("HOME", "USERPROFILE", "XDG_CONFIG_HOME"):
        monkeypatch.setenv(name, str(home))
    _stat_dirty(vault / "note.md")

    chip = rails.git_chip(vault)

    assert (chip.state, chip.dirty) == ("known", 0)
    assert not marker.exists()
    _plain(vault, "status", "--porcelain")
    assert marker.exists()


@needs_git
def test_the_vault_chip_stays_out_of_a_submodule_and_its_own_filters(tmp_path: Path) -> None:
    origin = _repo(tmp_path / "origin")
    (origin / ".gitattributes").write_text("*.md filter=z\n", encoding="utf-8", newline="\n")
    _git(origin, "add", ".gitattributes")
    _git(origin, "commit", "-q", "-m", "attributes")
    vault = _repo(tmp_path / "vault")
    _git(vault, "-c", "protocol.file.allow=always", "submodule", "add", "-q", str(origin), "sub")
    _git(vault, "commit", "-q", "-m", "submodule")
    marker = tmp_path / "ran"
    _git(vault / "sub", "config", "filter.z.clean", _command(marker, "; cat"))
    _stat_dirty(vault / "sub" / "note.md")

    chip = rails.git_chip(vault)

    assert (chip.state, chip.dirty) == ("known", 0)
    assert not marker.exists()
    # The untrusted read switches off only this folder's drivers: a status that went into the
    # submodule would still start the submodule's own.
    with winproc.untrusted_git():
        winproc.git(vault, "status", "--porcelain")
    assert marker.exists()


# --- the chip and a note's history ------------------------------------------------------------


@needs_git
def test_neither_the_chip_nor_a_note_history_starts_a_signature_program(tmp_path: Path) -> None:
    vault = _repo(tmp_path / "vault", commits=2)
    marker = tmp_path / "ran"
    _signed(vault)
    _verifier(vault, marker)

    chip = rails.git_chip(vault)
    history = note_history(vault, "note.md")

    assert chip.state == "known" and chip.committed_at
    assert history.state == "ready" and len(history.commits) == 2
    assert not marker.exists()
    _plain(vault, "log", "-1", "--format=%cI")
    assert marker.exists()
    marker.unlink()
    _plain(vault, "--literal-pathspecs", "log", "-n", "20", "--format=%h", "--", "note.md")
    assert marker.exists()


@needs_git
@pytest.mark.parametrize("reader", ["chip", "history"])
def test_a_missing_object_starts_no_promisor_fetch_and_writes_no_pack(
    tmp_path: Path, reader: str
) -> None:
    """A promisor remote's `uploadpack` is a shell command, and the folder's own settings allow
    the file transport by name; a lazy fetch would run it and write packs into the folder."""
    origin = _repo(tmp_path / "origin", commits=2)
    _git(tmp_path, "clone", "-q", "--no-hardlinks", str(origin), "vault")
    vault = tmp_path / "vault"
    head = _git(vault, "rev-parse", "HEAD").strip()
    loose = vault / ".git" / "objects" / head[:2] / head[2:]
    loose.chmod(stat.S_IWRITE)  # Git writes objects read-only, which Windows will not unlink
    loose.unlink()
    marker = tmp_path / "ran"
    for key, value in (
        ("core.repositoryformatversion", "1"),
        ("extensions.partialClone", "origin"),
        ("remote.origin.promisor", "true"),
        ("remote.origin.uploadpack", _command(marker, "; git-upload-pack")),
        ("protocol.file.allow", "always"),
    ):
        _git(vault, "config", key, value)
    before = _objects(vault)

    if reader == "chip":
        assert rails.git_chip(vault).state == "unknown"
    else:
        assert note_history(vault, "note.md").state == "unknown"

    assert not marker.exists()
    assert _objects(vault) == before
    _plain(vault, "log", "-1", "--format=%cI")
    assert marker.exists() and _objects(vault) > before


@needs_git
def test_a_folder_without_a_git_entry_is_no_repository_to_the_app(tmp_path: Path) -> None:
    """The repository's files moved up into the folder, `.git` gone: Git opens that layout of
    plain files as a repository, so its settings are anyone's who wrote the folder."""
    vault = _repo(tmp_path / "vault", commits=2)
    _signed(vault)
    for entry in list((vault / ".git").iterdir()):
        shutil.move(str(entry), str(vault / entry.name))
    (vault / ".git").rmdir()
    bare = ("--git-dir=.",)
    _git(vault, *bare, "config", "core.bare", "false")
    _git(vault, *bare, "config", "core.worktree", ".")
    marker = tmp_path / "ran"
    _verifier(vault, marker, *bare)
    _git(vault, *bare, "config", "core.fsmonitor", _command(marker, "; exit 1"))

    chip = rails.git_chip(vault)
    history = note_history(vault, "note.md")
    identity = probe_identity(canonical_root(str(vault), deny=()), git_available=True)

    assert (chip.branch, chip.dirty) == ("", None) and chip.state != "known"
    assert history.state == "unknown"
    assert not identity.established and identity.git_root_oids == ()
    assert not marker.exists()
    _plain(vault, "log", "-1", "--format=%cI")
    assert marker.exists()


# --- metadata that names another host ---------------------------------------------------------
# Git opens such a path itself, and Windows then offers the account's credentials to that host.


def _recorded(
    monkeypatch: pytest.MonkeyPatch, *, listing: str | None = None, real: bool = False
) -> list[tuple[list[str], int]]:
    """A recording wrapper on `winproc.run`: each command's argv and exit code. The guard's
    settings read answers `listing` when given, or reaches Git with `real`, only for a folder
    that names no other host. Every other command is answered as failed without starting, so
    no Git reads a path on another host, whatever the guard does."""
    native = winproc.run
    calls: list[tuple[list[str], int]] = []

    def run(argv: list[str], **kwargs: Any) -> Any:
        if argv[-len(LISTING) :] == LISTING and real:
            done = native(argv, **kwargs)
        elif argv[-len(LISTING) :] == LISTING and listing is not None:
            done = SimpleNamespace(returncode=0, stdout=listing, stderr="")
        else:
            done = SimpleNamespace(returncode=1, stdout="", stderr="not started")
        calls.append((list(argv), done.returncode))
        return done

    monkeypatch.setattr(winproc, "run", run)
    return calls


def _refused(cwd: Path) -> None:
    with winproc.untrusted_git(), pytest.raises(RuntimeError) as refused:
        winproc.git(cwd, "status", "--porcelain")
    assert str(refused.value) == REFUSED  # fixed text: no path, no Git stderr


@needs_git
@pytest.mark.parametrize(
    "target",
    [
        UNC,
        f"//{HOST}/s/x",
        rf"\\?\UNC\{HOST}\s\x",
        rf"\\.\UNC\{HOST}\s\x",
        NT_UNC,
        f"/??/UNC/{HOST}/s/x",
        "",
    ],
    ids=["backslashes", "slashes", "unc-device", "dot-device", "nt", "nt-slashes", "empty"],
)
def test_a_git_file_naming_another_host_or_nothing_starts_no_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    vault = tmp_path / "vault"
    (vault / "notes").mkdir(parents=True)
    (vault / ".git").write_text(f"gitdir: {target}\r\n", encoding="utf-8", newline="\n")
    calls = _recorded(monkeypatch)

    _refused(vault / "notes")  # found up the chain, as Git finds it

    assert calls == []


@needs_git
@pytest.mark.parametrize("target", [UNC, NT_UNC], ids=["unc", "nt"])
@pytest.mark.parametrize("layout", ["git-folder", "worktree", "bare-layout"])
def test_a_common_dir_on_another_host_starts_no_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, layout: str, target: str
) -> None:
    if layout == "bare-layout":
        # No `.git`: Git still reads this `commondir` on its way up, before
        # `safe.bareRepository` turns the layout down.
        cwd = tmp_path / "bare"
        cwd.mkdir()
        (cwd / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8", newline="\n")
        pointer = cwd / "commondir"
    elif layout == "git-folder":
        cwd = _repo(tmp_path / "vault")
        pointer = cwd / ".git" / "commondir"
    else:
        vault = _repo(tmp_path / "vault")
        _git(vault, "worktree", "add", "-q", str(tmp_path / "copy"))
        cwd, pointer = tmp_path / "copy", vault / ".git" / "worktrees" / "copy" / "commondir"
    pointer.write_text(f"{target}\n", encoding="utf-8", newline="\n")
    calls = _recorded(monkeypatch)

    _refused(cwd)

    assert calls == []


@needs_git
def test_any_alternates_entry_starts_no_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An entry names another object store, and that store's own alternates name the next."""
    other = _repo(tmp_path / "other")
    vault = _repo(tmp_path / "vault")
    alternates = vault / ".git" / "objects" / "info" / "alternates"
    alternates.write_text("# none yet\n\n", encoding="utf-8", newline="\n")
    with winproc.untrusted_git():
        assert winproc.git(vault, "rev-parse", "--short", "HEAD").strip()
    entry = (other / ".git" / "objects").as_posix()
    alternates.write_text(f"# borrowed\n{entry}\n", encoding="utf-8", newline="\n")
    calls = _recorded(monkeypatch)

    _refused(vault)

    assert calls == []


@needs_git
@pytest.mark.parametrize(
    ("name", "setting"),
    [
        ("config", "[include]\n\tpath = bad.cfg\n"),
        ("config", '[includeIf "gitdir:*"]\n\tpath = bad.cfg\n'),
        ("config.worktree", "[include]\n\tpath = bad.cfg\n"),
    ],
    ids=["include", "include-if", "worktree-scope"],
)
def test_a_repository_include_is_refused_and_its_file_never_opened(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str, setting: str
) -> None:
    """The include names a broken local file, so a Git that opened it would fail: the guard's
    own settings read too, whose pager check reads the settings with includes on."""
    vault = _repo(tmp_path / "vault")
    (vault / ".git" / "bad.cfg").write_text("[broken\n", encoding="utf-8", newline="\n")
    if name == "config.worktree":
        _git(vault, "config", "extensions.worktreeConfig", "true")
    with (vault / ".git" / name).open("a", encoding="utf-8", newline="\n") as written:
        written.write(setting)
    calls = _recorded(monkeypatch, real=True)

    _refused(vault)

    assert [(argv[-len(LISTING) :], code) for argv, code in calls] == [(LISTING, 0)]


@pytest.mark.parametrize(
    "entry",
    [
        f"local\0core.excludesfile\n{UNC}",
        f"local\0core.worktree\n{UNC}",
        f"local\0include.path\n{UNC}",
        f"local\0core.excludesfile\n{NT_UNC}",
        f"worktree\0core.hookspath\n//{HOST}/s/hooks",
    ],
    ids=["excludes-file", "core-worktree", "include-path", "nt-value", "worktree-scope"],
)
def test_a_repository_value_naming_another_host_is_refused_from_the_listing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, entry: str
) -> None:
    """Listing output stands in for Git: a real Git would open some of these values while it
    sets up, before the guard reads a line."""
    (tmp_path / "vault" / ".git").mkdir(parents=True)
    monkeypatch.setattr(winproc, "_git_exe", lambda: tmp_path / "git")
    calls = _recorded(monkeypatch, listing=f"global\0user.name\nt\0{entry}\0")

    _refused(tmp_path / "vault")

    assert [(argv[-len(LISTING) :], code) for argv, code in calls] == [(LISTING, 0)]


@needs_git
def test_a_core_worktree_setting_is_never_opened(tmp_path: Path) -> None:
    """Git's setup opens `core.worktree` before the guard reads a line of settings: here a
    missing local folder, which fails every command that opens it."""
    vault = _repo(tmp_path / "vault")
    (vault / "notes").mkdir()
    _git(vault, "config", "core.worktree", (tmp_path / "missing" / "deeper" / "x").as_posix())

    with winproc.untrusted_git():
        assert winproc.git(vault, "status", "--porcelain") == ""
        assert winproc.git(vault / "notes", "rev-parse", "--show-prefix") == "notes/\n"

    with pytest.raises(RuntimeError, match="^git status failed"):
        winproc.git(vault, "status", "--porcelain")


@needs_git
@pytest.mark.parametrize("kind", ["symlink", "junction"])
def test_a_git_link_starts_no_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    other = _repo(tmp_path / "other")
    vault = tmp_path / "vault"
    vault.mkdir()
    if kind == "junction":
        if sys.platform != "win32":
            pytest.skip("junctions are Windows only")
        import _winapi

        _winapi.CreateJunction(str(other / ".git"), str(vault / ".git"))
    else:
        try:
            (vault / ".git").symlink_to(other / ".git", target_is_directory=True)
        except OSError:
            pytest.skip("creating a symlink needs a privilege here")
    calls = _recorded(monkeypatch)

    _refused(vault)

    assert calls == []


@needs_git
@pytest.mark.parametrize("pointer", ["absolute", "relative"])
def test_a_linked_worktree_still_reads(tmp_path: Path, pointer: str) -> None:
    vault = _repo(tmp_path / "vault")
    copy = tmp_path / "copy"
    _git(vault, "worktree", "add", "-q", str(copy))
    if pointer == "relative":
        (copy / ".git").unlink()  # Git for Windows hides it, and a hidden file refuses "w"
        (copy / ".git").write_text(
            "gitdir: ../vault/.git/worktrees/copy\n", encoding="utf-8", newline="\n"
        )

    with winproc.untrusted_git():
        assert winproc.git(copy, "status", "--porcelain") == ""
        common = winproc.git(copy, "rev-parse", "--git-common-dir").strip()

    assert Path(copy, common).resolve() == (vault / ".git").resolve()


@needs_git
def test_git_looks_no_higher_than_the_guard_did(tmp_path: Path) -> None:
    """An unusable `.git` folder ends the guard's search, but Git's own would go on up, to a
    repository the guard never saw: here one that borrows another's objects."""
    outer = _repo(tmp_path / "outer")
    other = _repo(tmp_path / "other")
    alternates = outer / ".git" / "objects" / "info" / "alternates"
    entry = (other / ".git" / "objects").as_posix()
    alternates.write_text(f"{entry}\n", encoding="utf-8", newline="\n")
    inner = outer / "inner"
    (inner / ".git").mkdir(parents=True)

    with winproc.untrusted_git(), pytest.raises(RuntimeError, match="^git rev-parse failed"):
        winproc.git(inner, "rev-parse", "--git-dir")

    plain = winproc.git(inner, "rev-parse", "--git-dir").strip()
    assert Path(inner, plain).resolve() == (outer / ".git").resolve()


@pytest.mark.parametrize(
    ("listing", "expected"),
    [("", [5.0, 4.0]), ("global\0include.path\nextra.cfg\0", [5.0, 4.0, 2.0])],
    ids=["one-listing", "include-fallback"],
)
def test_the_guard_shares_the_command_deadline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, listing: str, expected: list[float]
) -> None:
    """The rail's worst case counts one cap per lookup: the guard's reads take no cap of their
    own, the names read that an include key brings back included."""
    (tmp_path / "vault" / ".git").mkdir(parents=True)
    monkeypatch.setattr(winproc, "_git_exe", lambda: tmp_path / "git")
    timeouts: list[float] = []

    def run(argv: list[str], **kwargs: Any) -> Any:
        timeouts.append(kwargs["timeout"])
        stdout = listing if argv[-len(LISTING) :] == LISTING else ""
        return SimpleNamespace(returncode=0, stdout=stdout, stderr="")

    monkeypatch.setattr(winproc, "run", run)
    clock = iter((100.0, 101.0, 103.0))
    monkeypatch.setattr(winproc, "time", SimpleNamespace(monotonic=lambda: next(clock)))

    with winproc.untrusted_git():
        winproc.git(tmp_path / "vault", "status", timeout=5.0)

    assert timeouts == expected
