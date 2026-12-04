"""A chat's named worktree in the work home (`WorktreeService.create_named`) and the rows it reads
back (`view`, `views`): the tree and scratch folders, the `cli` row, hooks off, every refusal
leaving no row, folder or branch, and two creations racing for one name, all against real
repositories in `tmp_path`. `create_named` takes the project folder as an argument, so no
ProjectService stands in here."""

from __future__ import annotations

import asyncio
import os
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path

import pytest

from tests.workspace_code.test_code_git import _git, _repo
from tests.workspace_code.test_worktrees import (
    Rig,
    _committed,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    _rig,
)
from viki_agent.code.worktrees import (
    MAX_CHAT_WORKTREES,
    MAX_WORKTREES,
    Worktree,
    WorktreeError,
    WorktreeService,
    valid_name,
    valid_purpose,
)
from viki_agent.protection import create_private_directory, require_private_directory
from viki_agent.storage import StateError, WorktreeDetailRow

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not available")
OWNER = "11111111-1111-4111-8111-111111111111"
STAMP = "2026-12-01T00:00:00.000Z"
BAD_NAMES = [
    "",
    "A",
    "-a",
    ".a",
    "_a",
    "a.",
    "a..b",
    "a.lock",
    "a b",
    "a/b",
    "a\\b",
    "ä",
    "a" * 65,
    "con",
    "Com1",
    "nul.txt",
    "lpt9.x",
]


@dataclass
class Home:
    rig: Rig
    root: Path
    folder: Path
    scratch_root: Path

    async def make(
        self,
        name: str = "proof-1",
        *,
        base: str | None = None,
        branch: str | None = None,
        purpose: str = "",
        workspace_id: str | None = None,
    ) -> Worktree:
        workspace = self.rig.workspaces.get(self.rig.workspace_id, kind="code")
        return await self.rig.service.create_named(
            workspace_id or self.rig.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            self.folder,
            self.scratch_root,
            name,
            base=base,
            branch=branch,
            purpose=purpose,
            owner_session=OWNER,
        )

    async def refusal(self, name: str = "proof-1", **kwargs: object) -> str:
        with pytest.raises(WorktreeError) as refused:
            await self.make(name, **kwargs)  # type: ignore[arg-type]
        return refused.value.code

    def rows(self) -> list[str]:
        states = ("creating", "ready", "removing", "kept", "removed")
        return [row["worktree_id"] for row in self.rig.store.worktrees_in_states(states)]

    def branches(self) -> list[str]:
        return sorted(_git(self.root, "for-each-ref", "--format=%(refname)", "refs/heads").split())

    def assert_untouched(self, *, rows: int = 0) -> None:
        """Nothing was left: no row past `rows`, no folder beside `.scratch`, no scratch folder,
        no branch but the repository's own, no extra Git worktree."""
        assert len(self.rows()) == rows
        assert sorted(entry.name for entry in self.folder.iterdir()) == [".scratch"]
        assert list(self.scratch_root.iterdir()) == []
        assert self.branches() == ["refs/heads/main"]
        assert _git(self.root, "worktree", "list", "--porcelain").count("worktree ") == 1


def _home(tmp_path: Path) -> Home:
    root = _committed(tmp_path)
    rig = _rig(tmp_path, root)
    (tmp_path / "work").mkdir()
    folder = tmp_path / "work" / "proj"
    scratch_root = folder / ".scratch"
    assert create_private_directory(folder)
    assert create_private_directory(scratch_root)
    return Home(rig, root, folder, scratch_root)


def _detail(name: str, origin: str = "cli", *, pinned: bool = False) -> WorktreeDetailRow:
    return {
        "name": name,
        "origin": origin,  # type: ignore[typeddict-item]
        "owner_session": OWNER if origin == "cli" else None,
        "purpose": "",
        "pinned": pinned,
    }


def _insert(home: Home, name: str, *, origin: str = "cli", state: str = "ready") -> str:
    """A row made straight in the store (the Git side is not needed to read or refuse on it)."""
    worktree_id = str(uuid.uuid4())
    home.rig.store.insert_worktree(
        {
            "worktree_id": worktree_id,
            "workspace_id": home.rig.workspace_id,
            "path": str(home.folder / name),
            "branch": f"held/{name}",
            "base_oid": "0" * 40,
            "state": "creating",
            "created_at": STAMP,
            "updated_at": STAMP,
        },
        limit=MAX_WORKTREES,
        detail=_detail(name, origin),
    )
    if state != "creating":
        home.rig.store.update_worktree_state(worktree_id, "creating", state, STAMP)
    return worktree_id


# --- the names and purposes -------------------------------------------------------------------


@pytest.mark.parametrize("name", BAD_NAMES)
def test_valid_name_refuses_each_bad_name(name: str) -> None:
    assert not valid_name(name)


@pytest.mark.parametrize(
    "name", ["a", "1", "proof-1", "a.b", "a_b", "x" * 64, "a-", "a_", "v1.2.3", "console", "com10"]
)
def test_valid_name_admits_plain_names(name: str) -> None:
    assert valid_name(name)


@pytest.mark.parametrize("purpose", ["", "fix the parser", "日本語の目的", "p" * 200])
def test_valid_purpose_admits_printable_text(purpose: str) -> None:
    assert valid_purpose(purpose)


@pytest.mark.parametrize("purpose", ["p" * 201, "a\nb", "a\x00b", "a\x1bb", "a\tb"])
def test_valid_purpose_refuses_long_or_unprintable_text(purpose: str) -> None:
    assert not valid_purpose(purpose)


def test_the_project_folder_reader_defaults_to_none_and_is_accepted(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path))
    service = rig.service
    assert service._project_folder(rig.workspace_id) is None  # pyright: ignore[reportPrivateUsage]
    other = WorktreeService(
        rig.store,
        rig.workspaces,
        rig.git,
        rig.coordinator,
        rig.resolver,
        service._roots,  # pyright: ignore[reportPrivateUsage]
        area=rig.area,
        project_folder=lambda _id: (tmp_path, tmp_path),
    )
    assert other._project_folder("x") == (tmp_path, tmp_path)  # pyright: ignore[reportPrivateUsage]


# --- create_named -------------------------------------------------------------------------------


@needs_git
async def test_create_named_makes_the_tree_scratch_branch_and_row(tmp_path: Path) -> None:
    home = _home(tmp_path)
    head = _git(home.root, "rev-parse", "HEAD").strip()
    (home.root / "a.txt").write_text("edited\n", encoding="utf-8")

    worktree = await home.make("proof-1", purpose="try the parser")

    tree = home.folder / "proof-1"
    scratch = home.scratch_root / "proof-1"
    assert worktree.state == "ready" and worktree.path == str(tree)
    assert (worktree.branch, worktree.base_oid) == ("viki/proof-1", head)
    assert (tree / "a.txt").read_text(encoding="utf-8") == "alpha\n"
    assert _git(tree, "rev-parse", "--abbrev-ref", "HEAD").strip() == "viki/proof-1"
    assert scratch.is_dir() and list(scratch.iterdir()) == []
    require_private_directory(scratch)
    assert home.rig.store.worktree_details([worktree.worktree_id]) == {
        worktree.worktree_id: {
            "name": "proof-1",
            "origin": "cli",
            "owner_session": OWNER,
            "purpose": "try the parser",
            "pinned": False,
        }
    }
    assert home.rig.store.get_worktree(worktree.worktree_id) == {
        "worktree_id": worktree.worktree_id,
        "workspace_id": home.rig.workspace_id,
        "path": str(tree),
        "branch": "viki/proof-1",
        "base_oid": head,
        "state": "ready",
        "created_at": worktree.created_at,
        "updated_at": worktree.updated_at,
    }
    assert (
        str(tree).replace("\\", "/").lower()
        in _git(home.root, "worktree", "list", "--porcelain").replace("\\", "/").lower()
    )
    assert _git(home.root, "rev-parse", "--abbrev-ref", "HEAD").strip() == "main"


@needs_git
async def test_create_named_adds_with_the_hooks_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    calls: list[tuple[str, ...]] = []
    real = home.rig.git.git

    def spy(root: Path, *args: str, timeout: float = 5.0) -> str:
        calls.append(args)
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(home.rig.git, "git", spy)
    await home.make()

    adds = [args for args in calls if "add" in args and "worktree" in args]
    assert len(adds) == 1
    before_subcommand = adds[0][: adds[0].index("worktree")]
    assert any(arg.startswith("core.hooksPath=") for arg in before_subcommand)


@needs_git
@pytest.mark.parametrize("kind", ["branch", "tag", "oid"])
async def test_create_named_starts_from_the_given_base_on_the_given_branch(
    tmp_path: Path, kind: str
) -> None:
    home = _home(tmp_path)
    first = _git(home.root, "rev-parse", "HEAD").strip()
    _git(home.root, "branch", "older")
    _git(home.root, "tag", "v1")
    (home.root / "a.txt").write_text("second\n", encoding="utf-8")
    _git(home.root, "commit", "-aqm", "second")
    base = {"branch": "older", "tag": "v1", "oid": first}[kind]

    worktree = await home.make("from-old", base=base, branch="feature/old-x")

    assert (worktree.branch, worktree.base_oid) == ("feature/old-x", first)
    assert (home.folder / "from-old" / "a.txt").read_text(encoding="utf-8") == "alpha\n"
    assert _git(home.folder / "from-old", "rev-parse", "HEAD").strip() == first


@needs_git
@pytest.mark.parametrize("name", BAD_NAMES)
async def test_invalid_name_leaves_nothing(tmp_path: Path, name: str) -> None:
    home = _home(tmp_path)
    assert await home.refusal(name) == "invalid_name"
    home.assert_untouched()


@needs_git
@pytest.mark.parametrize("branch", ["-x", "a..b", "a/", "HEAD", "a b", "x" * 101])
async def test_invalid_branch_leaves_nothing(tmp_path: Path, branch: str) -> None:
    home = _home(tmp_path)
    assert await home.refusal(branch=branch) == "invalid_branch"
    home.assert_untouched()


@needs_git
@pytest.mark.parametrize("purpose", ["p" * 201, "a\nb", "a\x00b"])
async def test_invalid_purpose_leaves_nothing(tmp_path: Path, purpose: str) -> None:
    home = _home(tmp_path)
    assert await home.refusal(purpose=purpose) == "invalid_purpose"
    home.assert_untouched()


@needs_git
@pytest.mark.parametrize(
    "base", ["--upload-pack=x", "a..b", "main@{1}", "HEAD", "a b", "nope", "feature/none", "0" * 40]
)
async def test_ref_not_found_leaves_nothing(tmp_path: Path, base: str) -> None:
    home = _home(tmp_path)
    assert await home.refusal(base=base) == "ref_not_found"
    home.assert_untouched()


@needs_git
async def test_a_base_that_is_not_a_commit_is_ref_not_found(tmp_path: Path) -> None:
    home = _home(tmp_path)
    blob = _git(home.root, "rev-parse", "HEAD:a.txt").strip()
    assert await home.refusal(base=blob) == "ref_not_found"
    home.assert_untouched()


@needs_git
async def test_ref_grammar_is_judged_before_any_git_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    calls: list[str] = []
    monkeypatch.setattr(home.rig.git, "repository", lambda workspace_id: calls.append(workspace_id))
    for kwargs in ({"base": "--x"}, {"branch": "-x"}, {"purpose": "a\nb"}):
        await home.refusal(**kwargs)
    assert await home.refusal("A") == "invalid_name"
    assert calls == []


@needs_git
async def test_branch_exists_leaves_nothing(tmp_path: Path) -> None:
    home = _home(tmp_path)
    _git(home.root, "branch", "taken")
    assert await home.refusal(branch="taken") == "branch_exists"
    assert home.rows() == [] and list(home.scratch_root.iterdir()) == []
    assert sorted(entry.name for entry in home.folder.iterdir()) == [".scratch"]
    assert home.branches() == ["refs/heads/main", "refs/heads/taken"]


@needs_git
async def test_the_default_branch_exists_is_branch_exists(tmp_path: Path) -> None:
    home = _home(tmp_path)
    _git(home.root, "branch", "viki/proof-1")
    assert await home.refusal() == "branch_exists"
    assert home.rows() == []


@needs_git
async def test_no_commits_leaves_nothing(tmp_path: Path) -> None:
    root = _repo(tmp_path / "empty")
    rig = _rig(tmp_path, root)
    (tmp_path / "work").mkdir()
    folder = tmp_path / "work" / "proj"
    assert create_private_directory(folder) and create_private_directory(folder / ".scratch")
    home = Home(rig, root, folder, folder / ".scratch")
    assert await home.refusal() == "no_commits"
    assert home.rows() == [] and list(home.scratch_root.iterdir()) == []


@needs_git
async def test_name_taken_by_a_removed_row(tmp_path: Path) -> None:
    home = _home(tmp_path)
    _insert(home, "proof-1", state="removed")
    assert await home.refusal() == "name_taken"
    assert len(home.rows()) == 1
    assert sorted(entry.name for entry in home.folder.iterdir()) == [".scratch"]
    assert list(home.scratch_root.iterdir()) == [] and home.branches() == ["refs/heads/main"]


@needs_git
async def test_name_taken_by_a_live_row(tmp_path: Path) -> None:
    home = _home(tmp_path)
    await home.make()
    before = (home.rows(), home.branches())
    assert await home.refusal(branch="viki/other") == "name_taken"
    assert (home.rows(), home.branches()) == before


@needs_git
async def test_name_taken_by_an_existing_tree_path(tmp_path: Path) -> None:
    home = _home(tmp_path)
    (home.folder / "proof-1").mkdir()
    assert await home.refusal() == "name_taken"
    assert home.rows() == [] and list(home.scratch_root.iterdir()) == []
    assert (home.folder / "proof-1").is_dir() and list((home.folder / "proof-1").iterdir()) == []
    assert home.branches() == ["refs/heads/main"]


@needs_git
async def test_name_taken_by_an_existing_scratch_path(tmp_path: Path) -> None:
    home = _home(tmp_path)
    (home.scratch_root / "proof-1").mkdir()
    assert await home.refusal() == "name_taken"
    assert home.rows() == [] and not (home.folder / "proof-1").exists()
    assert (home.scratch_root / "proof-1").is_dir()
    assert home.branches() == ["refs/heads/main"]


@needs_git
@pytest.mark.skipif(os.name == "nt", reason="a dangling link needs symlink rights on Windows")
async def test_name_taken_by_a_dangling_link_at_the_tree_path(tmp_path: Path) -> None:
    home = _home(tmp_path)
    (home.folder / "proof-1").symlink_to(tmp_path / "nowhere")
    assert await home.refusal() == "name_taken"
    assert home.rows() == []


@needs_git
async def test_worktree_limit_leaves_nothing(tmp_path: Path) -> None:
    home = _home(tmp_path)
    for index in range(MAX_WORKTREES):
        _insert(home, f"held-{index}")
    assert await home.refusal() == "worktree_limit"
    home.assert_untouched(rows=MAX_WORKTREES)


@needs_git
async def test_chat_budget_refuses_the_next_chat_tree_but_not_a_window_tree(tmp_path: Path) -> None:
    home = _home(tmp_path)
    for index in range(MAX_CHAT_WORKTREES):
        _insert(home, f"held-{index}")
    assert await home.refusal() == "worktree_limit"
    home.assert_untouched(rows=MAX_CHAT_WORKTREES)
    _insert(home, "window", origin="ui")  # the other kinds keep the rest of the overall cap
    assert len(home.rows()) == MAX_CHAT_WORKTREES + 1


@needs_git
async def test_full_chat_budget_and_full_rest_meet_the_overall_cap(tmp_path: Path) -> None:
    home = _home(tmp_path)
    for index in range(MAX_CHAT_WORKTREES):
        _insert(home, f"held-{index}")
    for index in range(MAX_WORKTREES - MAX_CHAT_WORKTREES):
        _insert(home, f"other-{index}", origin="ui")
    assert await home.refusal() == "worktree_limit"
    with pytest.raises(StateError) as refused:
        _insert(home, "one-more", origin="ui")
    assert refused.value.code == "capacity"
    home.assert_untouched(rows=MAX_WORKTREES)


@needs_git
async def test_trust_required_leaves_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _committed(tmp_path)
    rig = _rig(tmp_path, root, trust=False)
    (tmp_path / "work").mkdir()
    folder = tmp_path / "work" / "proj"
    assert create_private_directory(folder) and create_private_directory(folder / ".scratch")
    home = Home(rig, root, folder, folder / ".scratch")
    calls: list[tuple[str, ...]] = []
    real = rig.git.git

    def counting(root: Path, *args: str, timeout: float = 5.0) -> str:
        calls.append(args)
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(rig.git, "git", counting)
    assert await home.refusal() == "trust_required"
    assert calls == [] and home.rows() == [] and list(home.scratch_root.iterdir()) == []
    assert sorted(entry.name for entry in folder.iterdir()) == [".scratch"]


@needs_git
async def test_unknown_workspace_leaves_nothing(tmp_path: Path) -> None:
    home = _home(tmp_path)
    assert await home.refusal(workspace_id=str(uuid.uuid4())) == "unknown_workspace"
    home.assert_untouched()


@needs_git
@pytest.mark.parametrize("shape", ["relative", "scratch_elsewhere", "missing"])
async def test_an_unusable_project_folder_is_unavailable(tmp_path: Path, shape: str) -> None:
    home = _home(tmp_path)
    workspace = home.rig.workspaces.get(home.rig.workspace_id, kind="code")
    folder, scratch_root = home.folder, home.scratch_root
    if shape == "relative":
        folder, scratch_root = Path("proj"), Path("proj") / ".scratch"
    elif shape == "scratch_elsewhere":
        scratch_root = tmp_path / "elsewhere"
        scratch_root.mkdir()
    else:
        folder, scratch_root = tmp_path / "gone", tmp_path / "gone" / ".scratch"
    with pytest.raises(WorktreeError) as refused:
        await home.rig.service.create_named(
            home.rig.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            folder,
            scratch_root,
            "proof-1",
            base=None,
            branch=None,
            purpose="",
            owner_session=OWNER,
        )
    assert refused.value.code == "unavailable"
    assert home.rows() == [] and list(home.scratch_root.iterdir()) == []
    assert home.branches() == ["refs/heads/main"]


@needs_git
async def test_a_failed_add_removes_the_scratch_and_the_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    real = home.rig.git.git

    def failing(root: Path, *args: str, timeout: float = 5.0) -> str:
        if "add" in args and "worktree" in args:
            raise RuntimeError("git worktree add failed")
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(home.rig.git, "git", failing)
    assert await home.refusal() == "git_failed"
    home.assert_untouched()


@needs_git
async def test_a_failed_add_that_left_a_tree_keeps_its_row_and_scratch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    real = home.rig.git.git

    def failing(root: Path, *args: str, timeout: float = 5.0) -> str:
        if "add" in args and "worktree" in args:
            (home.folder / "proof-1").mkdir()
            raise RuntimeError("git worktree add failed")
        return real(root, *args, timeout=timeout)

    monkeypatch.setattr(home.rig.git, "git", failing)
    assert await home.refusal() == "git_failed"
    (row_id,) = home.rows()
    assert home.rig.store.get_worktree(row_id)["state"] == "kept"  # type: ignore[index]
    assert (home.scratch_root / "proof-1").is_dir()


@needs_git
async def test_two_creations_racing_for_one_name_admit_one(tmp_path: Path) -> None:
    home = _home(tmp_path)
    results = await asyncio.gather(
        home.make("race", branch="viki/race-a"),
        home.make("race", branch="viki/race-b"),
        return_exceptions=True,
    )
    made = [item for item in results if isinstance(item, Worktree)]
    refused = [item for item in results if isinstance(item, WorktreeError)]
    assert len(made) == 1 and len(refused) == 1
    assert refused[0].code == "name_taken"
    assert home.rows() == [made[0].worktree_id]
    assert (home.scratch_root / "race").is_dir()
    assert _git(home.root, "worktree", "list", "--porcelain").count("worktree ") == 2


# --- view and views ------------------------------------------------------------------------------


@needs_git
async def test_view_and_views_read_a_named_tree(tmp_path: Path) -> None:
    home = _home(tmp_path)
    home.rig.store.ensure_project(home.rig.workspace_id, ["proj"], "2026-12-01T00:00:00.000Z")
    made = await home.make("proof-1", purpose="try it")
    expected = {
        "worktree_id": made.worktree_id,
        "workspace_id": home.rig.workspace_id,
        "project": "proj",
        "name": "proof-1",
        "path": str(home.folder / "proof-1"),
        "scratch": str(home.scratch_root / "proof-1"),
        "branch": "viki/proof-1",
        "base_oid": made.base_oid,
        "state": "ready",
        "origin": "cli",
        "owner_session": OWNER,
        "purpose": "try it",
        "pinned": False,
        "created_at": made.created_at,
        "updated_at": made.updated_at,
        "card": None,
    }

    view = home.rig.service.view(made.worktree_id)
    assert view is not None and view.__dict__ == expected
    assert home.rig.service.views() == ([view], False)
    assert home.rig.service.view(str(uuid.uuid4())) is None


@needs_git
async def test_views_leave_out_removed_and_bot_rows_and_filter_and_truncate(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    kept = _insert(home, "kept-1")
    _insert(home, "gone-1", state="removed")
    bot = _insert(home, "bot-1", origin="bot")
    other = _insert(home, "kept-2")
    views, truncated = home.rig.service.views()
    assert sorted(view.worktree_id for view in views) == sorted([kept, other]) and not truncated
    assert all(view.project is None for view in views)

    one, more = home.rig.service.views(limit=1)
    assert len(one) == 1 and more
    assert home.rig.service.views(workspace_id=str(uuid.uuid4())) == ([], False)
    assert len(home.rig.service.views(workspace_id=home.rig.workspace_id)[0]) == 2
    # `view` answers a Bot copy and a removed row too, so a caller can refuse on them.
    bot_view = home.rig.service.view(bot)
    assert bot_view is not None and bot_view.origin == "bot"
    assert (home.rig.service.view(_insert(home, "gone-2", state="removed")) or bot_view).state == (
        "removed"
    )


@needs_git
async def test_an_area_row_has_no_scratch_and_a_pin_shows(tmp_path: Path) -> None:
    home = _home(tmp_path)
    legacy = await home.rig.create("viki/legacy")
    named = await home.make()
    home.rig.store.set_worktree_detail(named.worktree_id, pinned=True, purpose="keep me")

    by_id = {view.worktree_id: view for view in home.rig.service.views()[0]}
    assert by_id[legacy.worktree_id].scratch is None
    assert by_id[legacy.worktree_id].name == legacy.worktree_id
    assert by_id[legacy.worktree_id].origin == "ui"
    assert by_id[named.worktree_id].pinned is True
    assert by_id[named.worktree_id].purpose == "keep me"
    assert by_id[named.worktree_id].scratch == str(home.scratch_root / "proof-1")
