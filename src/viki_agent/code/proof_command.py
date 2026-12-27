"""Run a project's owner-configured command on the merge result in a private, detached copy."""

from __future__ import annotations

import asyncio
import contextlib
import getpass
import os
import re
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from threading import Event

from viki_agent import winproc
from viki_agent.code.code_files import CodeError, is_private
from viki_agent.code.code_git import CodeGit, hooks_off

_OID = re.compile(r"[0-9a-f]{40}")
_STOP_POLL_S = 0.2
# Matched on the casefolded file name. A name here holds the landing for the owner, so a file
# that only might declare a dependency belongs on the list.
_DEPENDENCY = re.compile(
    r"(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(?:lock|workspace)\.yaml|"
    r"bun\.lockb?|\.npmrc|\.yarnrc(?:\.yml)?|\.pnpmfile\.c?js|"
    r"pyproject\.toml|setup\.(?:py|cfg)|.*(?:requirements|constraints).*\.(?:txt|in)|"
    r"pipfile(?:\.lock)?|pylock(?:\..+)?\.toml|uv\.toml|pip\.conf|"
    r"(?:conda-)?environment[^/]*\.ya?ml|"
    r"cargo\.toml|go\.(?:mod|sum|work(?:\.sum)?)|gemfile|.+\.gemspec|composer\.json|"
    r".+\.(?:cs|fs|vb)proj|packages\.lock\.json|packages\.config|nuget\.config|"
    r"directory\.(?:packages\.props|build\.(?:props|targets))|global\.json|"
    r"pom\.xml|.+\.gradle(?:\.kts)?|gradle\.(?:lockfile|properties)|.+\.versions\.toml|"
    r"gradle-wrapper\.(?:properties|jar)|maven-wrapper\.(?:properties|jar)|build\.sbt|"
    r"package\.(?:swift|resolved)|podfile|cartfile(?:\..+)?|pubspec\.yaml|"
    r"deno\.jsonc?|mix\.exs|flake\.nix|\.gitmodules|.+\.lock)"
)
# Split requirement files are named after their environment, such as requirements/base.txt.
_DEPENDENCY_FOLDERS = frozenset({"requirements", "constraints"})


def _is_dependency(parts: list[str]) -> bool:
    *folders, name = (part.casefold() for part in parts)
    return _DEPENDENCY.fullmatch(name) is not None or (
        name.endswith((".txt", ".in")) and not _DEPENDENCY_FOLDERS.isdisjoint(folders)
    )


@dataclass(frozen=True)
class LandingPolicy:
    command: tuple[str, ...]
    timeout_s: int
    workflows: bool = False
    generation: int = 0


def holds(
    git: CodeGit,
    folder: Path,
    base: str,
    head: str,
    branch: str,
    title: str,
    vault_paths: list[str],
) -> set[str]:
    """Inspect every newly pushed commit. A file removed again still goes to the remote."""
    history = (
        "log",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--root",
        "--diff-merges=first-parent",
        head,
        f"^{base}",
    )
    names = git.output(folder, *history, "--format=", "--name-only", "-z", "--")
    held: set[str] = set()
    for name in filter(None, names.split("\0")):
        parts = name.split("/")
        if parts[0].casefold() == ".github":
            held.add("github")
        if _is_dependency(parts):
            held.add("dependency")
        if is_private(parts):
            held.add("private_text")
    # Never include the output, card title, or private identifiers in a log or a refusal.
    text = git.output(folder, *history, "--format=%B", "-p", "--text", "--")

    def normalized(value: str) -> str:
        return re.sub(r"[\\/]+", "/", value.casefold())

    scan = normalized("\n".join((names, text, branch, title)))
    markers = [str(Path.home()), getpass.getuser(), *vault_paths]
    if (
        "\ufffd" in scan
        or "\0" in text
        or any(marker and normalized(marker) in scan for marker in markers)
    ):
        held.add("private_text")
    return held


DEEPEN = 1000  # commits a shallow clone gets to find the proven one in a merge


def fetch_base(git: CodeGit, folder: Path, remote: str, branch: str) -> str:
    """Refresh just this branch. A non-fast-forward base update requires attention."""
    ref = f"refs/remotes/{remote}/{branch}"
    with hooks_off(CodeError("git_failed")) as hooks:
        git.output(
            folder,
            *hooks,
            "fetch",
            "--no-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            remote,
            f"refs/heads/{branch}:{ref}",
            timeout=60,
        )
        oid = git.output(folder, "rev-parse", "--verify", f"{ref}^{{commit}}").strip()
    if not _OID.fullmatch(oid):
        raise CodeError("no_base")
    return oid


def _cut_short(git: CodeGit, folder: Path, merged: str, proven: str) -> bool:
    """Whether a shallow clone hides commits before `merged` that `proven` could be among. Where the
    clone ends at an ancestor of `proven`, nothing hidden there can be `proven`."""
    name = git.output(folder, "rev-parse", "--git-path", "shallow").strip()
    try:
        ends = set((folder / name).read_text(encoding="ascii").split())
    except FileNotFoundError:
        return False
    except OSError, UnicodeError:
        raise CodeError("git_failed") from None
    first = git.output(folder, "rev-list", "--max-parents=0", merged, f"^{proven}")
    return not ends.isdisjoint(first.split())


def pull_holds(
    git: CodeGit,
    folder: Path,
    remote: str,
    number: int,
    merged: str,
    proven: str,
    *,
    deepen: bool = False,
) -> bool:
    """Whether commit `merged`, the head pull request `number` merged at, is `proven` or has it as
    an ancestor. Read from the commits themselves, fetched when they are not here. An answer Git
    cannot give for certain is `git_failed`, or `shallow_clone` when the clone lacks the commits
    that decide it, after one fetch of `DEEPEN` more of them with `deepen`."""

    def fetch(*depth: str) -> None:
        with hooks_off(CodeError("git_failed")) as hooks:
            git.output(
                folder,
                *hooks,
                "fetch",
                "--no-tags",
                "--no-recurse-submodules",
                "--no-write-fetch-head",
                *depth,
                remote,
                f"refs/pull/{number}/head",
                timeout=60,
            )

    def inside() -> bool:
        return git.answer(folder, "merge-base", "--is-ancestor", proven, merged) is not None

    def present(oid: str) -> bool:
        return git.answer(folder, "cat-file", "-e", f"{oid}^{{commit}}") is not None

    if merged == proven:
        return True
    if not present(merged):
        fetch()
    if not present(merged) or not present(proven):
        raise CodeError("git_failed")
    if inside():
        return True
    if not _cut_short(git, folder, merged, proven):
        return False
    if deepen:
        with contextlib.suppress(CodeError):
            fetch(f"--deepen={DEEPEN}")
        if inside():
            return True
        if not _cut_short(git, folder, merged, proven):
            return False
    raise CodeError("shallow_clone")


def merged_tree(git: CodeGit, folder: Path, base: str, head: str) -> str:
    """Git's proposed tree for both the test checkout and later recovery."""
    with hooks_off(CodeError("git_failed")) as hooks:
        tree = git.answer(folder, *hooks, "merge-tree", "--write-tree", base, head)
    if tree is None or not _OID.fullmatch(tree.strip()):
        raise CodeError("base_changed")
    return tree.strip()


async def _exit_code(
    argv: tuple[str, ...], cwd: Path, env: dict[str, str], timeout_s: float, stopping: Event
) -> int | None:
    """The command's exit code, or None when it ran out of time or the app is closing. Its whole
    process tree ends with it either way."""
    child = await winproc.spawn(argv, cwd=cwd, env=env, pipes=False)
    until = time.monotonic() + timeout_s
    try:
        while not stopping.is_set() and time.monotonic() < until:
            with contextlib.suppress(TimeoutError):
                return await asyncio.wait_for(child.process.wait(), _STOP_POLL_S)
        child.kill_tree()
        with contextlib.suppress(TimeoutError):  # its files are free once it is gone
            await asyncio.wait_for(child.process.wait(), 2)
        return None
    finally:
        child.release()


def prove(
    git: CodeGit,
    folder: Path,
    base: str,
    head: str,
    policy: LandingPolicy,
    stopping: Event,
) -> bool:
    """Use the exact Git merge tree without creating a commit or modifying either branch. Once
    `stopping` is set there is no answer (`auto_held`): the landing goes on at the next start."""
    if not policy.command or not policy.command[0] or policy.timeout_s <= 0:
        raise CodeError("no_proof_command")
    with (
        git.original_objects(),
        hooks_off(CodeError("git_failed")) as hooks,
        tempfile.TemporaryDirectory(prefix="viki-proof-") as temp,
    ):
        root = Path(temp)
        gh, copy = root / "gh", root / "tree"
        gh.mkdir(mode=0o700)
        tree = merged_tree(git, folder, base, head)
        git.output(
            folder,
            *hooks,
            "worktree",
            "add",
            "--detach",
            "--no-checkout",
            str(copy),
            head,
            timeout=60,
        )
        try:
            # The copied worktree's HEAD is the proven commit. Index and files hold the
            # proposed merge result, even if the remote base advanced after the check.
            git.output(
                folder,
                *hooks,
                "-C",
                str(copy),
                "read-tree",
                "--reset",
                "-u",
                tree,
                timeout=120,
            )
            env = {
                k: v
                for k, v in winproc.scrub_env(os.environ).items()
                if k.upper()
                not in {
                    "GH_TOKEN",
                    "GITHUB_TOKEN",
                    "GH_CONFIG_DIR",
                    "GH_ENTERPRISE_TOKEN",
                    "GITHUB_ENTERPRISE_TOKEN",
                }
                and not k.upper().startswith("GIT_CONFIG_")
            }
            env.update(
                GH_CONFIG_DIR=str(gh),
                GIT_NO_REPLACE_OBJECTS="1",
                GIT_CONFIG_COUNT="1",
                GIT_CONFIG_KEY_0="core.hooksPath",
                GIT_CONFIG_VALUE_0=hooks[1].split("=", 1)[1],
            )
            try:
                # In the landing's worker thread, so the loop is this command's own.
                code = asyncio.run(
                    _exit_code(policy.command, copy, env, policy.timeout_s, stopping)
                )
            except Exception:  # Failure to run cannot authorize an automatic rollback.
                raise CodeError("check_failed") from None
            if code is None:
                raise CodeError("auto_held" if stopping.is_set() else "check_failed")
            return code == 0
        finally:
            git.output(folder, *hooks, "worktree", "remove", "--force", str(copy), timeout=60)
