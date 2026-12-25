"""Run a project's owner-configured command on the merge result in a private, detached copy."""

from __future__ import annotations

import getpass
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path

from viki_agent import winproc
from viki_agent.code.code_checkout import hooks_off
from viki_agent.code.code_files import CodeError, is_private
from viki_agent.code.code_git import CodeGit

_OID = re.compile(r"[0-9a-f]{40}")
_DEPENDENCY = re.compile(
    r"(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|"
    r"bun\.lockb?|pyproject\.toml|setup\.(?:py|cfg)|requirements[^/]*\.txt|"
    r"constraints[^/]*\.txt|pipfile(?:\.lock)?|poetry\.lock|uv\.lock|pdm\.lock|"
    r"cargo\.(?:toml|lock)|go\.(?:mod|sum|work(?:\.sum)?)|gemfile(?:\.lock)?|composer\.(?:json|lock)|"
    r".+\.(?:csproj|fsproj|vbproj)|packages\.lock\.json|pom\.xml|"
    r"(?:settings|build)\.gradle(?:\.kts)?|gradle\.lockfile|package\.(?:swift|resolved)|"
    r"podfile(?:\.lock)?|pubspec\.(?:yaml|lock)|deno\.(?:jsonc?|lock)|.+\.lock)"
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
        if _DEPENDENCY.fullmatch(parts[-1].casefold()):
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


def fetch_base(git: CodeGit, folder: Path, remote: str, branch: str) -> str:
    """Refresh just this branch. A non-fast-forward base update requires attention."""
    ref = f"refs/remotes/{remote}/{branch}"
    with hooks_off(True) as hooks:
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


def merged_tree(git: CodeGit, folder: Path, base: str, head: str) -> str:
    """Git's proposed tree for both the test checkout and later recovery."""
    with hooks_off(True) as hooks:
        tree = git.answer(folder, *hooks, "merge-tree", "--write-tree", base, head)
    if tree is None or not _OID.fullmatch(tree.strip()):
        raise CodeError("base_changed")
    return tree.strip()


def prove(git: CodeGit, folder: Path, base: str, head: str, policy: LandingPolicy) -> bool:
    """Use the exact Git merge tree without creating a commit or modifying either branch."""
    if not policy.command or not policy.command[0] or policy.timeout_s <= 0:
        raise CodeError("no_proof_command")
    with (
        git.original_objects(),
        hooks_off(True) as hooks,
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
                result = winproc.run(policy.command, cwd=copy, env=env, timeout=policy.timeout_s)
            except Exception:  # Failure to run cannot authorize an automatic rollback.
                raise CodeError("check_failed") from None
            return result.returncode == 0
        finally:
            git.output(folder, *hooks, "worktree", "remove", "--force", str(copy), timeout=60)
