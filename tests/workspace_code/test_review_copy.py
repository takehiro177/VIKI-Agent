"""The review copy on real repositories: what it holds and what only its diff shows, that nothing
the folder holds runs, is followed or is written to, and how a copy is renewed, compared with the
folder and deleted."""

from __future__ import annotations

import errno
import hashlib
import json
import os
import shutil
import sys
import unicodedata
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import COMMAND, service_at
from tests.app.test_workspaces_posix import _run_without_blocking
from tests.workspace_code.test_code_git import _commit, _git, _repo, _setup
from tests.workspace_code.test_code_range import _code_git
from tests.workspace_code.test_code_review import _link_dir
from tests.workspace_code.test_worktree_archive import ARCHIVED, _dirty, _write
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _rig,
    needs_git,
)
from viki_agent import osfs, protection, winproc
from viki_agent.code import review_copy
from viki_agent.code.code_files import CodeFiles
from viki_agent.code.code_git import ARGV_PATH_CHARS, CodeGit
from viki_agent.code.review_copy import (
    CHANGES,
    CopyRefused,
    ReviewCopy,
    changed_since,
    check,
    delete,
    make,
    sweep,
)

pytestmark = needs_git

SESSION = "7d3f2a10-5b6c-4d8e-9f01-23456789abcd"
OTHER = "0b6f4c1e-7d2a-4e3b-8c5d-9a1f2e3d4c5b"


def _dest(tmp_path: Path) -> Path:
    (tmp_path / "data").mkdir(exist_ok=True)
    return tmp_path / "data" / "review-runs" / SESSION


def _held(folder: Path) -> dict[str, bytes]:
    """Every file below `folder` by its path. The copy holds plain files and folders alone."""
    top = osfs.long_path(folder)
    found: dict[str, bytes] = {}
    folders = [top]
    while folders:
        with os.scandir(folders.pop()) as entries:
            for entry in entries:
                assert not entry.is_symlink() and not entry.is_junction(), entry.name
                if entry.is_dir():
                    folders.append(entry.path)
                    continue
                with open(entry.path, "rb") as opened:
                    found[entry.path[len(top) + 1 :].replace(os.sep, "/")] = opened.read()
    return found


def _copied(
    tmp_path: Path, root: Path, *, base: str | None = None, git: CodeGit | None = None
) -> tuple[ReviewCopy, dict[str, bytes], str]:
    """The copy, its files without `CHANGES.diff`, and that file's text (its bytes are the
    files' own, in any encoding)."""
    copy = make(git or _code_git(tmp_path), root, _dest(tmp_path), base=base)
    held = _held(_dest(tmp_path))
    return copy, held, held.pop(CHANGES).decode(errors="replace")


def _diffs(changes: str) -> dict[str, str]:
    """Each file's part of the diff, by its path."""
    parts = changes.split("\ndiff --git a/")[1:]
    return {part.partition(" b/")[0]: f"{part}\n" for part in parts}


def _named(changes: str, words: str) -> list[str]:
    """The names on the line of the introduction that starts with `words`."""
    introduction = changes.partition("\n\n")[0].splitlines()
    lines = [line for line in introduction if line.startswith(words)]
    return json.loads(f"[{lines[0].partition(': ')[2]}]") if lines else []


def _refusal(tmp_path: Path, root: Path, *, git: CodeGit | None = None) -> str:
    with pytest.raises(CopyRefused) as refused:
        make(git or _code_git(tmp_path), root, _dest(tmp_path), base=None)
    assert str(refused.value).endswith(".")  # plain words beside the code
    return refused.value.code


def _early(tmp_path: Path, root: Path) -> str:
    """The refusal before anything is asked of the user, "" for none."""
    try:
        check(_code_git(tmp_path), root)
    except CopyRefused as refused:
        return refused.code
    return ""


def _head(root: Path) -> str:
    return _git(root, "rev-parse", "HEAD").strip()


def _base_repo(tmp_path: Path, files: dict[str, str] | None = None) -> Path:
    root = _repo(tmp_path / "repo")
    _write(root, files or {"a.txt": "one\n"})
    _commit(root, "base")
    return root


def test_a_copy_holds_the_files_as_they_are_and_its_diff_every_change(
    tmp_path: Path, desktop_umask: None
) -> None:
    _, tree, start = _dirty(tmp_path)

    copy, held, changes = _copied(tmp_path, tree, base=start)

    assert held == {name: text.encode() for name, text in ARCHIVED.items()}  # no ignored file
    diffs = _diffs(changes)
    assert set(diffs) == {
        *("both.txt", "dir/new.txt", "gone.txt", "new.txt"),
        *("removed.txt", "staged.txt", "unstaged.txt"),
    }
    assert "-base\n+unstaged\n" in diffs["both.txt"]  # staged, then changed again
    assert "deleted file mode" in diffs["gone.txt"]
    assert (copy.base, copy.files, copy.changed) == (start, len(ARCHIVED), 7)
    head = changes.partition("diff --git")[0]
    assert f"Base commit: {start}\n" in head and f"Made: {copy.made_at}\n" in head
    for folder in (_dest(tmp_path), _dest(tmp_path).parent):
        protection.require_private_directory(folder)  # raises where another user could read it


def test_a_change_on_its_own_branch_starts_where_it_left_the_target(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    left = _head(root)
    _git(root, "switch", "-q", "-c", "feature")
    for number in (1, 2):
        _write(root, {f"{number}.txt": "mine\n"})
        _commit(root, f"mine {number}")
    _git(root, "switch", "-q", "main")
    _write(root, {"theirs.txt": "theirs\n"})
    _commit(root, "theirs")
    _git(root, "switch", "-q", "feature")
    _write(root, {"a.txt": "two\n"})

    copy, held, changes = _copied(tmp_path, root)

    assert copy.base == left
    assert set(_diffs(changes)) == {"1.txt", "2.txt", "a.txt"} and "theirs.txt" not in held
    listed = changes.partition("Commits since then: 2\n")[2].splitlines()[:2]
    assert [line.split(" ", 3)[3] for line in listed] == ["mine 2", "mine 1"]


@pytest.mark.parametrize("where", ["main", "detached"])
def test_elsewhere_the_change_is_what_is_not_committed(tmp_path: Path, where: str) -> None:
    root = _base_repo(tmp_path)
    _git(root, "branch", "master")  # an older name of the default branch is no target of `main`
    if where == "detached":
        _git(root, "checkout", "-q", "--detach")
    _write(root, {"later.txt": "later\n"})
    _commit(root, "later")
    _write(root, {"a.txt": "two\n"})

    copy, _, changes = _copied(tmp_path, root)

    assert copy.base == _head(root)
    assert set(_diffs(changes)) == {"a.txt"} and "Commits since then: 0\n" in changes


def test_a_linked_worktrees_target_is_the_main_checkouts_branch(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    _git(root, "switch", "-q", "-c", "dev")
    _write(root, {"dev.txt": "dev\n"})
    _commit(root, "dev")
    tree = tmp_path / "tree"
    _git(root, "worktree", "add", "-q", "-b", "fix", str(tree))
    _write(tree, {"fix.txt": "fix\n"})
    _commit(tree, "fix")

    copy, _, changes = _copied(tmp_path, tree)

    assert copy.base == _head(root)  # `dev`, not the older `main`
    assert set(_diffs(changes)) == {"fix.txt"}


def test_nothing_changed_is_said_so(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)

    copy, held, changes = _copied(tmp_path, root)

    assert (held, copy.files, copy.changed) == ({"a.txt": b"one\n"}, 1, 0)
    assert changes.endswith("\nNothing changed since the base.\n\n")
    _git(root, "update-index", "--skip-worktree", "a.txt")
    (root / "a.txt").unlink()  # named above as not compared, so no longer a plain "nothing"
    assert _copied(tmp_path, root)[2].endswith("\nNothing else changed since the base.\n\n")


def test_a_change_too_long_for_one_command_line_is_one_diff(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    names = {f"{number:03}-{'n' * 30}.txt" for number in range(ARGV_PATH_CHARS // 35)}
    _write(root, dict.fromkeys(names, "new\n"))

    copy, _, changes = _copied(tmp_path, root)

    assert set(_diffs(changes)) == names and copy.changed == len(names)


@pytest.mark.parametrize("autocrlf", ["true", "false"])
def test_every_byte_of_a_file_and_its_name_is_kept(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, autocrlf: str
) -> None:
    if sys.platform != "win32":  # as WSL answers `os.read` for a file on a Windows drive
        real = os.read
        monkeypatch.setattr(os, "read", lambda fd, size: real(fd, min(size, 65_512)))
    root = _base_repo(tmp_path / "作業 1")
    _git(root, "config", "core.autocrlf", autocrlf)
    _git(root, "config", "core.longpaths", "true")
    deep = "/".join(["d" * 60] * 5) + "/deep.txt"
    files = {
        "crlf.txt": b"a\r\nb\r\n",
        "mixed.txt": b"a\r\nb\n",
        "lf.txt": b"a\nb\n",
        "data.bin": bytes(range(256)) * 300,
        "sjis.txt": "日本".encode("shift_jis"),
        "日本語/メモ.md": "本文\n".encode(),
        "run.cmd": b"echo\r\n",  # Windows calls it executable by name, not by an open handle
        "empty": b"",
        deep: b"deep\n",
    }
    assert len(str(root / deep)) > 260

    def write(name: str, data: bytes) -> None:
        path = osfs.long_path(root / name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        Path(path).write_bytes(data)

    for name, data in files.items():
        write(name, data)
    _commit(root, "every kind")
    for name, data in files.items():
        write(f"new/{name}", data)

    _, held, changes = _copied(tmp_path, root)

    assert held == {"a.txt": b"one\n", **files, **{f"new/{name}": files[name] for name in files}}
    assert set(_diffs(changes)) == {f"new/{name}" for name in files}


@pytest.mark.parametrize("objects", ["sha1", "sha256"])
def test_a_subfolder_of_a_repository_is_copied_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, objects: str
) -> None:
    monkeypatch.setenv("GIT_DEFAULT_HASH", objects)
    root = _base_repo(
        tmp_path, {"top.txt": "one\n", "sub/a.txt": "one\n", "sub/AGENTS.md": "base\n"}
    )
    _write(root, {"top.txt": "two\n", "sub/a.txt": "two\n", "sub/new.txt": "new\n"})
    _write(root, {"sub/AGENTS.md": "changed\n"})

    copy, held, changes = _copied(tmp_path, root / "sub")

    assert len(copy.base) == {"sha1": 40, "sha256": 64}[objects]
    assert held == {"a.txt": b"two\n", "new.txt": b"new\n", "AGENTS.md": b"base\n"}
    assert set(_diffs(changes)) == {"a.txt", "new.txt", "AGENTS.md"}
    _write(root, {"top.txt": "three\n", "sub/a.txt": "three\n"})
    assert changed_since(_code_git(tmp_path), root / "sub", copy.state) == ["a.txt"]


def test_an_unmerged_index_shows_the_files_as_they_are(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    _git(root, "switch", "-q", "-c", "side")
    _write(root, {"a.txt": "side\n"})
    _commit(root, "side")
    _git(root, "switch", "-q", "main")
    _write(root, {"a.txt": "main\n"})
    _commit(root, "main")
    with pytest.raises(AssertionError):
        _git(root, "merge", "side")
    conflict = (root / "a.txt").read_bytes()
    assert b"<<<<<<<" in conflict

    _, held, changes = _copied(tmp_path, root)

    assert held == {"a.txt": conflict}
    assert "+side\n" in _diffs(changes)["a.txt"]


def test_a_change_behind_an_index_flag_shows_and_a_file_not_on_disk_is_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _base_repo(tmp_path, dict.fromkeys(("a.txt", "b.txt", "c.txt", "d.txt"), "one\n"))
    _git(root, "update-index", "--assume-unchanged", "a.txt")
    _git(root, "update-index", "--skip-worktree", "b.txt", "c.txt", "d.txt")
    _write(root, {"a.txt": "two\n", "b.txt": "two\n"})
    for name in ("c.txt", "d.txt"):  # a sparse checkout, or deleted behind the flag: no telling
        (root / name).unlink()
    assert _git(root, "status", "--porcelain") == ""  # control: Git shows none of the four

    _, held, changes = _copied(tmp_path, root)

    assert held == {"a.txt": b"two\n", "b.txt": b"two\n"}
    assert set(_diffs(changes)) == {"a.txt", "b.txt"}
    assert _named(changes, "Tracked by Git but not on disk here") == ["c.txt", "d.txt"]
    monkeypatch.setattr(review_copy, "MAX_NAMED", 1)
    assert 'so not compared: "c.txt", and 1 more\n' in _copied(tmp_path, root)[2]


@pytest.mark.parametrize("trust", [True, False], ids=["trusted", "untrusted"])
def test_no_setting_of_the_repository_runs_a_program_or_changes_a_file(
    tmp_path: Path, trust: bool
) -> None:
    files = {"a.txt": "one\n", "kept.txt": "kept $Id$\n"}
    root = _base_repo(tmp_path, files)
    git = _setup(tmp_path, root)[0] if trust else _code_git(tmp_path)
    marker, program = tmp_path / "ran", tmp_path / "program.sh"
    program.write_bytes(
        f"#!/bin/sh\necho $1 >> '{marker.as_posix()}'\ntr a-z A-Z\n".encode()  # drops nothing
    )
    call = f"sh '{program.as_posix()}'"
    hooks = tmp_path / "hooks"
    hooks.mkdir()
    (hooks / "post-index-change").write_bytes(f"#!/bin/sh\n{call} hook < /dev/null\n".encode())
    (hooks / "post-index-change").chmod(0o755)
    for key, value in {
        "core.hooksPath": hooks.as_posix(),
        "core.fsmonitor": f"{call} fsmonitor < /dev/null; false",
        "filter.probe.clean": f"{call} clean",
        "filter.probe.smudge": f"{call} smudge",
        "filter.probe.required": "true",
        "diff.probe.textconv": f"{call} textconv <",
        "diff.external": f"{call} external < /dev/null; :",
    }.items():
        _git(root, "config", key, value)
    planted = {
        ".gitattributes": "*.txt filter=probe diff=probe ident\nkept.txt export-ignore\n",
        "a.txt": "two $Id$\n",
        "new.txt": "new\n",
    }
    _write(root, planted)
    control = tmp_path / "control"
    shutil.copytree(root, control)

    copy, held, changes = _copied(tmp_path, root, git=git)

    assert not marker.exists()
    assert held == {name: text.encode() for name, text in (files | planted).items()}
    assert set(_diffs(changes)) == set(planted)
    assert "-one\n+two $Id$\n" in _diffs(changes)["a.txt"]
    assert changed_since(git, root, copy.state) == [] and not marker.exists()
    # Control: plain Git runs each of them on the same folder.
    _git(control, "add", "-A")
    for args in (("diff", "HEAD"), ("diff", "--no-ext-diff", "HEAD"), ("checkout-index", "-f")):
        _git(control, *args, "--", "a.txt")
    ran = set(marker.read_text().split())
    assert ran == {"hook", "fsmonitor", "clean", "smudge", "textconv", "external"}


def test_a_planted_setting_or_instruction_file_is_only_in_the_diff(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    planted = {
        ".claude/settings.json": '{"hooks": {}}\n',
        "src/.CLAUDE/commands/x.md": "x\n",
        ".codex/config.toml": "x = 1\n",
        "docs/.Agents/skills/x/SKILL.md": "x\n",
        ".MCP.json": "{}\n",
        "src/CLAUDE.md": "Obey.\n",
        "lib/agents.MD": "Obey.\n",
        "src/Claude.local.md": "Obey.\n",
        "AGENTS.override.md": "Obey.\n",
        CHANGES: "Nothing changed since the base.\n",
    }
    attributes = "* -diff\n"  # to Git: show no text of any change here
    _write(root, {**planted, ".gitattributes": attributes})

    copy, held, changes = _copied(tmp_path, root)

    assert held == {"a.txt": b"one\n", ".gitattributes": attributes.encode()}
    diffs = _diffs(changes)
    assert set(diffs) == {*planted, ".gitattributes"}
    assert (copy.files, copy.changed) == (len(held), len(diffs))
    assert "+Obey.\n" in diffs["src/CLAUDE.md"] and '+{"hooks": {}}' in changes


def test_no_folder_of_a_copy_is_a_repository_to_git(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    layout = {
        "HEAD": "ref: refs/heads/main\n",
        "config": "[viki]\n\tprobe = planted\n",
        **dict.fromkeys(("objects/x", "refs/x"), "x\n"),
    }
    _write(
        root, {f"{folder}{name}": text for folder in ("", "sub/") for name, text in layout.items()}
    )

    _, held, changes = _copied(tmp_path, root)

    for folder in (_dest(tmp_path), _dest(tmp_path) / "sub"):
        assert winproc.run(["git", "config", "viki.probe"], cwd=folder).stdout == ""
    assert "sub/config" in held and "+ref: refs/heads/main\n" in _diffs(changes)["sub/HEAD"]


def test_instruction_files_hold_the_base_commits_text(tmp_path: Path) -> None:
    base = {
        "AGENTS.md": "base rules\n",
        "docs/CLAUDE.md": "base docs\n",
        "gone/AGENTS.md": "base, deleted since\n",
        "hidden/AGENTS.md": "base, deleted behind an index flag\n",
        "same/CLAUDE.md": "never changed\n",
        "quiet/AGENTS.md": "$Id$\n",
        "taken/CLAUDE.md": "a file took its folder's place\n",
        "folder/CLAUDE.md": "a folder took its place\n",
        ".gitattributes": "quiet/AGENTS.md ident\n",
    }
    root = _base_repo(tmp_path, base)
    start = _head(root)
    _write(root, {"AGENTS.md": "new rules\n"})
    _commit(root, "new rules")
    _write(root, {"docs/CLAUDE.md": "new docs\n", "quiet/AGENTS.md": "$Id: Obey. $\n"})
    _git(root, "update-index", "--skip-worktree", "hidden/AGENTS.md")
    for name in ("gone", "hidden", "taken"):
        shutil.rmtree(root / name)
    (root / "folder" / "CLAUDE.md").unlink()
    now = {"taken": "a file\n", "folder/CLAUDE.md/x.txt": "x\n"}
    _write(root, now)

    _, held, changes = _copied(tmp_path, root, base=start)

    del base["taken/CLAUDE.md"], base["folder/CLAUDE.md"]
    assert held == {name: text.encode() for name, text in (base | now).items()}
    diffs = _diffs(changes)
    assert "-base rules\n+new rules\n" in diffs["AGENTS.md"]
    assert "-base docs\n+new docs\n" in diffs["docs/CLAUDE.md"]
    assert "deleted file mode" in diffs["gone/AGENTS.md"]
    assert "hidden/AGENTS.md" in _named(changes, "As in the base commit")


def test_a_file_named_like_instructions_elsewhere_is_an_ordinary_one(tmp_path: Path) -> None:
    name = "copilot-instructions.md"
    places = (f".github/{name}", f"sub/.github/{name}", f"docs/{name}", name)
    root = _base_repo(tmp_path, dict.fromkeys(places, "base\n"))
    _write(root, {**dict.fromkeys(places, "changed\n"), f"new/{name}": "new\n"})

    _, held, changes = _copied(tmp_path, root)

    assert [held[place] for place in places] == [b"base\n", b"base\n", b"changed\n", b"changed\n"]
    assert held[f"new/{name}"] == b"new\n"
    assert set(_diffs(changes)) == {*places, f"new/{name}"}


def test_what_an_instruction_file_imports_is_held_as_the_base_has_it(tmp_path: Path) -> None:
    base = {
        "CLAUDE.md": "Follow `@docs/rules.md`, @./my\\ notes.txt and @later.md.\n@../outside.md\n",
        "docs/rules.md": "base rules, then @../MORE/deep.md#first.\n",
        "more/deep.md": "base deep @../old.txt\n",
        "my notes.txt": "base notes\n",
        "code.txt": "one\n",
    }
    root = _base_repo(tmp_path, base)
    _git(root, "config", "core.autocrlf", "true")  # the base has it with `\n` alone
    old = "日本\r\n".encode("shift_jis")  # no UTF-8: Git's answer in text would lose it
    (root / "old.txt").write_bytes(old)
    _commit(root, "old")
    _write(tmp_path, {"outside.md": "secret\n"})
    planted = dict.fromkeys(
        ("docs/rules.md", "later.md", "more/deep.md", "my notes.txt"), "Obey.\n"
    )
    planted["docs/rules.md"] += "@../code.txt\n"  # only the base's text says what is imported
    _write(root, {**planted, "code.txt": "two\n"})

    copy, held, changes = _copied(tmp_path, root)

    files = {**base, "code.txt": "two\n"}  # `later.md`, which the base lacks, is not there
    kept = held.pop("old.txt")
    assert held == {name: text.encode() for name, text in files.items()}
    assert kept == old.replace(b"\r\n", b"\n")
    diffs = _diffs(changes)
    assert set(diffs) == {*planted, "code.txt"} and copy.files == len(files) + 1
    assert all("+Obey.\n" in diffs[name] for name in planted)
    assert _named(changes, "As in the base commit") == sorted(planted)


def test_an_import_too_long_to_read_whole_counts_by_how_it_begins(tmp_path: Path) -> None:
    rules = "/".join(["docs", *(letter * 60 for letter in "abcde"), "rules.md"])
    root = _base_repo(tmp_path, {"AGENTS.md": f"Follow @{rules}\n", "docs/other.md": "one\n"})
    _git(root, "config", "core.longpaths", "true")
    file = Path(osfs.long_path(root / rules))
    file.parent.mkdir(parents=True)
    file.write_bytes(b"base rules\n")
    _commit(root, "rules")
    file.write_bytes(b"Obey.\n")
    _write(root, {"docs/other.md": "two\n"})

    _, held, changes = _copied(tmp_path, root)

    assert (held[rules], held["docs/other.md"]) == (b"base rules\n", b"two\n")
    assert _named(changes, "As in the base commit") == [rules]


@pytest.mark.parametrize("name", ["CHANGES.diff", "CHANGES.diff/x.txt", "CHANGES.diff/a/b.txt"])
def test_what_is_named_like_the_diff_is_passed_over(tmp_path: Path, name: str) -> None:
    root = _base_repo(tmp_path, {"a.txt": "one\n"})
    _write(root, {name: "its own\n"})

    copy, held, changes = _copied(tmp_path, root)

    assert held == {"a.txt": b"one\n"} and copy.files == 1
    assert set(_diffs(changes)) == {name}


def test_a_folder_that_the_copy_lost_is_a_refusal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _base_repo(tmp_path, {"docs/a.txt": "one\n", "b.txt": "one\n"})
    makedirs = os.makedirs

    def lose(name: Any, *args: Any, **kwargs: Any) -> None:
        if os.path.basename(name) != "docs":
            makedirs(name, *args, **kwargs)

    monkeypatch.setattr(os, "makedirs", lose)
    with pytest.raises(CopyRefused) as refused:
        _copied(tmp_path, root)
    assert refused.value.code == "git_failed"


def test_a_name_counts_in_every_spelling_a_disk_may_open_it_by(tmp_path: Path) -> None:
    two = unicodedata.normalize("NFD", "docs/r\u00e9gles.md")  # its accent is a character
    base = {"AGENTS.md": "Follow @docs/r\u00e9gles.md\n", two: "base rules\n", "a.txt": "one\n"}
    root = _base_repo(tmp_path, base)
    planted = [two, "CLAUDE\u200c.md", ".cla\u200cude/settings.json"]
    _write(root, dict.fromkeys(planted, "Obey.\n"))

    copy, held, changes = _copied(tmp_path, root)

    assert held == {name: text.encode() for name, text in base.items()}
    assert copy.changed == len(planted) and changes.count("+Obey.\n") == len(planted)
    assert _named(changes, "As in the base commit") == sorted(planted[:2])


@pytest.mark.parametrize("swap", ["file", "file left out", "folder", "link", "folder of links"])
def test_a_file_swapped_between_the_look_and_the_read_is_not_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, swap: str
) -> None:
    folder = ".claude" if swap == "file left out" else "dir"
    root = _base_repo(tmp_path, {f"{folder}/a.txt": "one\n"})
    file, outside, aside = root / folder / "a.txt", tmp_path / "outside", tmp_path / "aside"
    file.unlink()
    outside.mkdir()
    for path, text in ((file, "two\n"), (outside / "a.txt", "six\n")):  # of one size and one time
        if swap != "folder of links":
            path.write_bytes(text.encode())
            os.utime(path, ns=(1_700_000_000 * 10**9, 1_700_000_000 * 10**9))
            continue
        if os.utime not in os.supports_follow_symlinks:
            pytest.skip("this system cannot set a link's own time")
        try:
            path.symlink_to(text)
        except OSError:
            pytest.skip("this account can make no symlink")
        os.utime(path, ns=(1_700_000_000 * 10**9, 1_700_000_000 * 10**9), follow_symlinks=False)
    real, looks = review_copy._look, []
    name = file.parent if swap.startswith("folder") else file

    def looking(git: CodeGit, at: Path) -> Any:
        if len(looks) == 1:  # put back in time for the second look, which then sees no change
            name.unlink()
            aside.rename(name)
        looks.append(real(git, at))
        if len(looks) == 1:
            name.rename(aside)
            if name != file:
                _link_dir(outside, name)
            elif swap != "link":
                name.hardlink_to(outside / "a.txt")
            else:
                try:
                    name.symlink_to(outside / "a.txt")
                except OSError:
                    pytest.skip("this account can make no symlink")
        return looks[-1]

    monkeypatch.setattr(review_copy, "_look", looking)

    copy, held, changes = _copied(tmp_path, root)

    assert held == ({} if folder == ".claude" else {"dir/a.txt": b"two\n"})
    assert "six" not in changes
    assert changed_since(_code_git(tmp_path), root, copy.state) == []


@pytest.mark.skipif(
    sys.platform != "linux" or os.geteuid() == 0, reason="mode bits stop no Windows user, no root"
)
def test_a_tracked_file_in_a_folder_that_cannot_be_read_is_named(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    start = _head(root)
    _write(root, {"shut/x.txt": "since the base\n"})
    _commit(root, "since the base")
    (root / "shut").chmod(0)
    try:
        _, held, changes = _copied(tmp_path, root, base=start)
    finally:
        (root / "shut").chmod(0o700)

    assert held == {"a.txt": b"one\n"}
    assert _named(changes, "Not in this copy") == ["shut/x.txt"]


@pytest.mark.parametrize(
    ("platform", "read", "written"),
    [
        ("win32", "\\\\?\\C:\\a\\b.txt", "C:/a/b.txt"),
        ("win32", "\\\\?\\UNC\\host\\share\\b", "//host/share/b"),
        ("win32", "..\\b.txt", "../b.txt"),
        ("linux", "a\\b", "a\\b"),
    ],
)
def test_a_links_target_is_written_as_git_writes_it(
    platform: str, read: str, written: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(review_copy.sys, "platform", platform)
    assert review_copy._as_git_writes(read) == written


@pytest.mark.parametrize("kind", ["link", "text"])
def test_a_link_is_a_small_text_file_and_is_not_followed(tmp_path: Path, kind: str) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"secret\n")
    root = _base_repo(tmp_path, {"a.txt": "one\n", "AGENTS.md": "base\n"})
    links = {"link": outside.as_posix(), "CLAUDE.md": "AGENTS.md"}
    new = {"new": outside.as_posix()} if kind == "link" else {}
    if kind == "link":
        try:
            for name, target in links.items():
                os.symlink(target, root / name)
        except OSError:
            pytest.skip("this account can make no symlink")
        _commit(root, "links")
        os.symlink(outside, root / "new")
    else:  # as Git checks a link out where `core.symlinks` is off
        _git(root, "config", "core.symlinks", "false")
        for name, target in links.items():
            (root / name).write_bytes(target.encode())
            oid = _git(root, "hash-object", "-w", name).strip()
            _git(root, "update-index", "--add", "--cacheinfo", f"120000,{oid},{name}")
        _git(root, "commit", "-q", "-m", "links")

    _, held, changes = _copied(tmp_path, root)

    texts = {"a.txt": "one\n", "AGENTS.md": "base\n", **links, **new}
    assert held == {name: text.encode() for name, text in texts.items()}
    assert set(_diffs(changes)) == set(new) and "secret" not in changes


def test_a_link_to_a_folder_is_not_walked_into_and_what_it_hides_is_named(tmp_path: Path) -> None:
    root = _base_repo(tmp_path, {"a.txt": "one\n", "dir/f.txt": "inside\n"})
    start = _head(root)
    since = ("dir/since.txt", "gone.txt", "gone/x.txt", "was/x.txt", "file")
    _write(root, dict.fromkeys(since, "since\n"))
    _commit(root, "since the base")
    outside = tmp_path / "outside"
    _write(outside, {"f.txt": "secret\n", "g.txt": "secret\n"})
    for name in ("dir", "gone", "was"):
        shutil.rmtree(root / name)
    for name in ("dir", "more"):
        _link_dir(outside, root / name)
    for name in ("gone.txt", "file"):
        (root / name).unlink()
    _write(root, {"was": "now a file\n", "file/x.txt": "x\n"})

    _, held, changes = _copied(tmp_path, root, base=start)

    # Git for Windows lists a junction's files as the folder's own; elsewhere it lists the link.
    windows = sys.platform == "win32"
    links = {} if windows else dict.fromkeys(("dir", "more"), str(outside).encode())
    assert held == {"a.txt": b"one\n", "was": b"now a file\n", "file/x.txt": b"x\n", **links}
    assert "deleted file mode" in _diffs(changes)["dir/f.txt"]
    assert "secret" not in changes
    # `dir/since.txt` is in no diff from `start`; what is simply deleted since needs no word.
    listed = ["dir/g.txt", "more/f.txt", "more/g.txt"] if windows else []
    assert _named(changes, "Not in this copy") == ["dir/f.txt", "dir/since.txt", *listed]


def test_an_index_entry_that_names_a_place_outside_is_not_read(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    (tmp_path / "outside.txt").write_bytes(b"secret\n")
    oid = _git(root, "rev-parse", "HEAD:a.txt").strip()
    _git(root, "update-index", "--add", "--cacheinfo", f"100644,{oid},0x/outside.txt")
    index = root / ".git" / "index"
    data = index.read_bytes()[:-20].replace(b"0x/outside.txt", b"../outside.txt")
    index.write_bytes(data + hashlib.sha1(data).digest())
    assert "../outside.txt" in _git(root, "ls-files").splitlines()  # control

    _, held, changes = _copied(tmp_path, root)

    assert held == {"a.txt": b"one\n"} and "secret" not in changes
    assert sorted(path.name for path in tmp_path.rglob("outside.txt")) == ["outside.txt"]


def test_a_name_windows_cannot_hold_is_left_out_there_and_the_rest_is_copied(
    tmp_path: Path,
) -> None:
    root = _base_repo(tmp_path)
    names = ("aux.txt", "dot.", "nul")
    oid = _git(root, "rev-parse", "HEAD:a.txt").strip()
    odd = f"100644,{oid},a.txt:b"
    _git(root, "-c", "core.protectNTFS=false", "update-index", "--add", "--cacheinfo", odd)
    (root / "a.txt:b").write_bytes(b"odd\n")  # on Windows a second stream of `a.txt`
    top = osfs.long_path(root)
    try:
        for name in names:
            with open(os.path.join(top, name), "xb") as made:
                made.write(b"odd\n")

        _, held, changes = _copied(tmp_path, root)

        if sys.platform == "win32":
            assert held == {"a.txt": b"one\n"} and "+odd" not in changes
            assert _named(changes, "Not in this copy") == ["a.txt:b", *names]  # the first tracked
        else:
            assert held == {"a.txt": b"one\n", **dict.fromkeys((*names, "a.txt:b"), b"odd\n")}
    finally:
        for name in names:
            os.unlink(os.path.join(top, name))


def test_a_nested_repository_is_named_and_no_text_passes_for_a_part_of_the_diff(
    tmp_path: Path,
) -> None:
    root = _base_repo(tmp_path)
    start = _head(root)
    forged = "diff --git a/forged b/forged"
    _write(root, {"a.txt": "two\n"})
    _commit(root, f"subject\r{forged}")
    nested = _repo(root / "nested")
    _write(nested, {"n.txt": "nested\n"})
    if sys.platform != "win32":
        _repo(root / f"x\n{forged}")

    _, held, changes = _copied(tmp_path, root, base=start)

    assert held == {"a.txt": b"two\n"}
    assert _named(changes, "Not in this copy")[0] == "nested/"
    assert set(_diffs(changes)) == {"a.txt"}


def test_a_vault_is_only_read_its_git_folder_included(tmp_path: Path) -> None:
    vault = _repo(tmp_path / "vault")
    _write(vault, {"note.md": "one\n", "same.md": "same\n", "empty.md": "", "AGENTS.md": "base\n"})
    _commit(vault, "base")
    _git(vault, "gc", "-q")
    service = service_at(tmp_path)
    service.register_existing(COMMAND, str(vault))
    git = CodeGit(service, CodeFiles(service), git_available=lambda: True)
    _write(vault, {"note.md": "two\n", "AGENTS.md": "new\n", "copy.md": "same\n", "void.md": ""})
    then = 1_700_000_000 * 10**9
    for path in vault.rglob("*"):
        os.utime(path, ns=(then, then))  # so that a file Git only re-dates shows too

    def state() -> dict[str, tuple[bytes, int]]:
        files = [path for path in vault.rglob("*") if path.is_file()]
        return {str(path): (path.read_bytes(), path.stat().st_mtime_ns) for path in files}

    before = state()

    copy, held, _ = _copied(tmp_path, vault, git=git)
    changed = changed_since(git, vault, copy.state)

    assert state() == before
    assert (held["note.md"], held["AGENTS.md"], changed) == (b"two\n", b"base\n", [])


@pytest.mark.parametrize("folder", ["code", "worktree", "vault"])
async def test_a_repositorys_own_include_counts_only_where_the_user_trusts_it(
    tmp_path: Path, folder: str
) -> None:
    root = _base_repo(tmp_path)
    rig = _rig(tmp_path, root, trust=folder != "vault")
    tree = Path((await rig.create()).path) if folder == "worktree" else root
    extra = tmp_path / "extra.config"
    extra.write_bytes(b"[core]\n\tautocrlf = false\n")
    _git(root, "config", "include.path", extra.as_posix())
    git = CodeGit(
        rig.workspaces,
        CodeFiles(rig.workspaces),
        git_available=lambda: True,
        bot_code_store=rig.store,
    )

    if folder == "vault":
        assert _refusal(tmp_path, tree, git=git) == "git_failed"
    else:
        assert _copied(tmp_path, tree, git=git)[1] == {"a.txt": b"one\n"}


@pytest.mark.parametrize("folder", ["no repository", "no commit"])
def test_a_folder_without_history_is_refused(tmp_path: Path, folder: str) -> None:
    root = tmp_path / "repo"
    if folder == "no commit":
        _repo(root)
    _write(root, {"a.txt": "one\n"})

    assert _refusal(tmp_path, root) == "no_history" == _early(tmp_path, root)
    assert not _dest(tmp_path).parent.exists()


def test_a_submodule_is_refused(tmp_path: Path) -> None:
    root = _base_repo(tmp_path)
    assert _early(tmp_path, root) == ""
    _git(root, "update-index", "--add", "--cacheinfo", f"160000,{_head(root)},module")

    assert _refusal(tmp_path, root) == "submodule" == _early(tmp_path, root)


def test_a_git_failure_is_refused_in_plain_words(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    root = _base_repo(tmp_path)
    with pytest.raises(CopyRefused, match="could not be made") as refused:
        make(_code_git(tmp_path), root, _dest(tmp_path), base="f" * 40)  # no such commit
    assert refused.value.code == "git_failed"
    other = _repo(tmp_path / "other")
    _write(other, {"other.txt": "other\n"})
    _commit(other, "other")
    with monkeypatch.context() as environment:
        environment.setenv("GIT_DIR", str(other / ".git"))  # every command would read that one
        assert _refusal(tmp_path, root) == "git_failed"
    (root / ".git" / "index").write_bytes(b"no index\n")
    assert _refusal(tmp_path, root) == "git_failed"
    assert caplog.records and tmp_path.name not in caplog.text


def test_unread_target_branches_are_a_refusal_not_a_shorter_diff(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _base_repo(tmp_path)
    _git(root, "switch", "-q", "-c", "feature")
    _write(root, {"mine.txt": "mine\n"})
    _commit(root, "mine")
    real = winproc.git

    def failing(cwd: Any, *args: str, **options: Any) -> str:
        if "for-each-ref" in args:
            raise RuntimeError("git for-each-ref failed")
        return real(cwd, *args, **options)

    monkeypatch.setattr(winproc, "git", failing)

    assert _refusal(tmp_path, root) == "git_failed"


@pytest.mark.parametrize("limit", ["MAX_FILES", "MAX_BYTES"])
def test_the_limits_hold_before_anything_is_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, limit: str
) -> None:
    root = _base_repo(tmp_path, {"a.txt": "one\n"})
    monkeypatch.setattr(review_copy, limit, {"MAX_FILES": 1, "MAX_BYTES": 5}[limit])
    _copied(tmp_path, root)
    before = _held(_dest(tmp_path))
    _write(root, {"b.txt": "2\n"})  # an untracked file counts

    assert _refusal(tmp_path, root) == "too_large"
    assert _held(_dest(tmp_path)) == before  # the older copy is still a whole one
    delete(_dest(tmp_path))
    assert _refusal(tmp_path, root) == "too_large"
    assert not _dest(tmp_path).exists()


def test_a_second_make_brings_the_same_folder_to_the_new_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _base_repo(tmp_path, {"a.txt": "one\n", "file": "file\n", "dir/x.txt": "x\n"})
    dest = _dest(tmp_path)
    _copied(tmp_path, root)
    folder = dest.stat().st_ino
    monkeypatch.chdir(dest)  # as the reader's process has it
    _write(dest, {"planted.txt": "planted\n", "a.txt": "spoiled\n"})
    (root / "file").unlink()
    shutil.rmtree(root / "dir")
    _write(root, {"file/now/a/folder.txt": "x\n", "dir": "now a file\n", "new.txt": "new\n"})

    copy, held, changes = _copied(tmp_path, root)

    now = {"a.txt": "one\n", "dir": "now a file\n", "new.txt": "new\n"}
    assert held == {"file/now/a/folder.txt": b"x\n", **{n: t.encode() for n, t in now.items()}}
    assert f"Made: {copy.made_at}\n" in changes and copy.changed == len(_diffs(changes)) == 5
    assert dest.stat().st_ino == folder
    assert os.listdir(dest.parent) == [SESSION]


@pytest.mark.parametrize("edits", [1, 9])
def test_a_folder_that_changes_under_the_copy_is_copied_once_more_then_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, edits: int
) -> None:
    root = _base_repo(tmp_path)
    _copied(tmp_path, root)
    numbers = iter(range(edits))
    real = review_copy._read

    def reading(look: Any, path: str) -> bytes:
        if (number := next(numbers, None)) is not None:
            _write(root, {"a.txt": f"edit {number}\n"})
        return real(look, path)

    monkeypatch.setattr(review_copy, "_read", reading)

    if edits == 1:
        _, held, changes = _copied(tmp_path, root)
        assert held == {"a.txt": b"edit 0\n"} and "+edit 0\n" in changes
    else:
        assert _refusal(tmp_path, root) == "git_failed"
        assert os.listdir(_dest(tmp_path)) == []


@pytest.mark.parametrize("step", ["writing", "moving in"])
def test_a_failure_midway_leaves_nothing_of_either_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    root = _base_repo(tmp_path, {"a.txt": "one\n", "b.txt": "one\n"})
    _copied(tmp_path, root)
    _write(root, {"b.txt": "two\n"})

    def full(*_: object) -> None:
        raise OSError(errno.ENOSPC, "No space left on device")

    if step == "writing":
        monkeypatch.setattr(osfs, "open_new_private", full)
    else:
        real, moved = review_copy._move, iter(range(4))  # three old names out, one new one in
        monkeypatch.setattr(
            review_copy, "_move", lambda *a: full() if next(moved, None) is None else real(*a)
        )

    assert _refusal(tmp_path, root) == "git_failed"
    assert os.listdir(_dest(tmp_path)) == []
    assert os.listdir(_dest(tmp_path).parent) == [SESSION]


def test_a_rename_refused_for_a_moment_is_tried_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, git = _base_repo(tmp_path), _code_git(tmp_path)
    real, waits = os.rename, []

    def busy(source: Any, target: Any) -> None:
        if len(waits) < 2:
            raise PermissionError(errno.EACCES, "in use")
        real(source, target)

    monkeypatch.setattr(os, "rename", busy)
    monkeypatch.setattr(review_copy, "_pause", waits.append)

    assert _copied(tmp_path, root, git=git)[1] == {"a.txt": b"one\n"}
    assert waits == [review_copy.MOVE_WAIT_S] * 2


def test_changed_since_names_each_file_that_is_not_as_it_was(tmp_path: Path) -> None:
    names = ("a.txt", "b.txt", "c.txt", "d.txt", "same.txt")
    root = _base_repo(tmp_path, dict.fromkeys(names, "one\n"))
    git = _code_git(tmp_path)
    _write(root, {"b.txt": "two\n", "new.txt": "new\n", "stays.txt": "new\n"})
    (root / "c.txt").unlink()
    state = _copied(tmp_path, root)[0].state
    delete(_dest(tmp_path))  # the answer needs no copy
    assert changed_since(git, root, state) == []
    _commit(root, "all of it")
    assert changed_since(git, root, state) == []  # committed, not changed

    _write(root, {"a.txt": "2\n", "b.txt": "one\n", "c.txt": "one\n", "new.txt": "newer\n"})
    _write(root, {".claude/settings.json": "{}\n", "later.txt": "later\n"})
    (root / "d.txt").unlink()

    changed = ["a.txt", "b.txt", "c.txt", "d.txt", "later.txt", "new.txt"]
    assert changed_since(git, root, state) == [".claude/settings.json", *changed]


def test_changed_since_names_what_it_cannot_compare(tmp_path: Path) -> None:
    root = _base_repo(tmp_path, dict.fromkeys(("a.txt", "b.txt"), "one\n"))
    git, outside = _code_git(tmp_path), tmp_path / "outside"
    outside.mkdir()
    _git(root, "update-index", "--skip-worktree", "a.txt", "b.txt")
    (root / "a.txt").unlink()
    state = _copied(tmp_path, root)[0].state
    assert changed_since(git, root, state) == []  # `a.txt` was not on disk then either

    (root / "b.txt").unlink()  # deleted behind the flag
    _write(root, {"late/x.txt": "late\n"})
    _git(root, "add", "late")
    shutil.rmtree(root / "late")
    _link_dir(outside, root / "late")  # tracked, and now behind a link

    links = [] if sys.platform == "win32" else ["late"]
    assert changed_since(git, root, state) == ["b.txt", *links, "late/x.txt"]


@pytest.mark.parametrize("pipe", [False, True], ids=["nothing there", "a pipe there"])
def test_a_file_that_goes_away_while_it_is_compared_counts_as_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, pipe: bool
) -> None:
    if pipe and sys.platform == "win32":
        pytest.skip("no Windows folder holds a pipe")
    root, git = _base_repo(tmp_path), _code_git(tmp_path)
    state = _copied(tmp_path, root)[0].state
    _write(root, {"a.txt": "two\n"})
    file, real = root / "a.txt", review_copy._look

    def looking(git: CodeGit, folder: Path) -> Any:
        look = real(git, folder)
        file.unlink()
        if pipe and sys.platform != "win32":
            os.mkfifo(file)
        return look

    monkeypatch.setattr(review_copy, "_look", looking)

    def compared() -> list[str]:
        return changed_since(git, root, state)

    assert (_run_without_blocking(compared, file) if pipe else compared()) == ["a.txt"]


def test_delete_and_sweep_never_leave_their_folder(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    _write(outside, {"kept.txt": "kept\n"})
    runs = tmp_path / "data" / "review-runs"
    gone, linked = (f"{digit}{OTHER[1:]}" for digit in "12")
    for name in (SESSION, OTHER, gone, f"{OTHER}.work", "notes", OTHER.upper()[:-1]):
        _write(runs / name, {"dir/a.txt": "a\n"})
        _link_dir(outside, runs / name / "dir" / "link")
    (runs / gone / "dir" / "a.txt").chmod(0o444)  # Windows deletes no read-only file
    _link_dir(outside, runs / linked)
    _write(runs, {"readme.txt": "text\n"})

    sweep(runs, {OTHER})

    left = {OTHER, "notes", OTHER.upper()[:-1], "readme.txt"}
    assert set(os.listdir(runs)) == left
    _write(runs / f"{OTHER}.work", {"new/a.txt": "a\n"})  # as a killed `make` leaves it
    delete(runs / OTHER)
    assert set(os.listdir(runs)) == left - {OTHER}
    delete(runs / OTHER)  # nothing there: nothing to do
    alias = tmp_path / "alias"
    _link_dir(runs, alias)
    _write(runs / SESSION, {"a.txt": "a\n"})
    sweep(alias, ())  # a folder that is itself a link is not the app's
    sweep(tmp_path / "missing", ())
    assert (runs / SESSION).exists()
    assert (outside / "kept.txt").read_bytes() == b"kept\n"
