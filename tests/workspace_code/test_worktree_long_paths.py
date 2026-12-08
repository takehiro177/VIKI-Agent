"""A work-home tree holding a path past Windows' MAX_PATH (a pnpm `node_modules`, an ignored build
folder) is still measured: `worktree_probe` walks and stats with `\\\\?\\` paths, so `Facts.bytes`
is a number, an untracked file that deep is read, and `done` removes a clean merged tree instead of
keeping it `unknown`. Windows only: elsewhere the walk is unchanged. Real Git repositories."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from tests.workspace_code.test_code_git import _git
from tests.workspace_code.test_worktree_home_cleanup import _home
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.code import worktree_probe
from viki_agent.code.worktree_probe import tree_bytes

pytestmark = [
    needs_git,
    pytest.mark.skipif(sys.platform != "win32", reason="Windows MAX_PATH"),
]


def _deep_file(tree: Path, folder: str, content: bytes) -> Path:
    """`<folder>/<120 p>/<120 q>/lib/index.js` under `tree`, a path past 300 characters."""
    deep = tree / folder / ("p" * 120) / ("q" * 120) / "lib"
    os.makedirs("\\\\?\\" + str(deep))
    with open("\\\\?\\" + str(deep / "index.js"), "wb") as handle:
        handle.write(content)
    assert len(str(deep / "index.js")) > 300
    return deep / "index.js"


async def test_done_removes_a_clean_tree_with_a_deep_ignored_folder(tmp_path: Path) -> None:
    home = _home(tmp_path)
    (home.rig.repo / ".git" / "info").mkdir(exist_ok=True)
    (home.rig.repo / ".git" / "info" / "exclude").write_text("node_modules/\n", encoding="utf-8")
    worktree = await home.make()
    tree = Path(worktree.path)
    _deep_file(tree, "node_modules", b"module.exports = 1;\n")

    assert _git(tree, "-c", "core.longpaths=true", "status", "--porcelain") == ""
    assert (tree_bytes(tree) or 0) >= len(b"module.exports = 1;\n")

    decision = await home.rig.service.done(worktree.worktree_id)

    assert (decision.action, decision.reason) == ("remove", "merged")
    assert home.rig.state(worktree.worktree_id) == "removed"


async def test_inspect_sizes_a_deep_ignored_folder_and_reads_a_deep_untracked_file(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    (home.rig.repo / ".git" / "info").mkdir(exist_ok=True)
    (home.rig.repo / ".git" / "info" / "exclude").write_text("node_modules/\n", encoding="utf-8")
    worktree = await home.make()
    tree = Path(worktree.path)
    _deep_file(tree, "node_modules", b"x" * 40)
    _deep_file(tree, "scratch", b"y" * 7)

    facts = worktree_probe.inspect(home.rig.git, tree)

    assert facts.readable
    assert facts.bytes is not None and facts.bytes >= 47
    assert facts.untracked_max == 7
