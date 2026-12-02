"""Adopt a worktree the app did not make (`WorktreeService.adopt`) and the path admission behind
it (`ProjectService.admit_adopt`): what is admitted, one test per refusal with nothing recorded,
the adopted row (origin `adopted`, no place under the caps, never swept, its trash purged), and the
restore of an adopted tree that admits its path again. Real Git repositories in `tmp_path`;
junctions on Windows, symlinks elsewhere."""

from __future__ import annotations

import os
import shutil
import sys
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import pytest

from tests.app.test_workspaces import store_at
from tests.workspace_code.test_code_git import _git
from tests.workspace_code.test_projects import link
from tests.workspace_code.test_workspaces_code import trusted
from tests.workspace_code.test_worktrees import (
    _committed,
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.code import worktree_archive
from viki_agent.code.code_files import CodeFiles
from viki_agent.code.code_git import CodeGit
from viki_agent.code.projects import ProjectError, ProjectService
from viki_agent.code.session_roots import SessionRoots
from viki_agent.code.worktrees import (
    MAX_WORKTREES,
    Worktree,
    WorktreeError,
    WorktreeService,
    worktree_area,
)
from viki_agent.protection import create_private_directory
from viki_agent.storage import SessionStore, WorktreeDetailRow, WorktreeRow
from viki_agent.vaults.vault_mutation import MutationCoordinator
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver
from viki_agent.workspaces import WorkspaceService

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Windows environment variables")
STAMP = "2026-12-01T00:00:00.000Z"
LATER = datetime(2030, 1, 1, tzinfo=UTC)
EVERY = ("creating", "ready", "removing", "kept", "removed")


def _anything(raw: str, present: bool) -> Path:
    """No path admission, to reach the checks `adopt` makes itself."""
    return Path(raw)


@dataclass
class Case:
    tmp: Path
    root: Path
    home: Path
    store: SessionStore
    workspaces: WorkspaceService
    projects: ProjectService
    git: CodeGit
    service: WorktreeService
    workspace_id: str

    def tree(
        self,
        name: str = "wt",
        branch: str = "feat/one",
        *,
        parent: Path | None = None,
        detach: bool = False,
    ) -> Path:
        """A real linked worktree of the repository at `<parent or home>/<name>`."""
        path = (parent or self.home) / name
        args = ("--detach",) if detach else ("-b", branch)
        _git(self.root, "worktree", "add", *args, str(path))
        return path

    async def adopt(self, path: Path | str, name: str | None = None) -> Worktree:
        workspace = self.workspaces.get(self.workspace_id, kind="code")
        return await self.service.adopt(
            self.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            str(path),
            name,
        )

    async def refusal(self, path: Path | str, name: str | None = None) -> str:
        """The code `adopt` refuses with; nothing is recorded, and the tree is as it was."""
        before = self.rows()
        with pytest.raises(WorktreeError) as refused:
            await self.adopt(path, name)
        assert self.rows() == before
        return refused.value.code

    async def denied(self, path: Path | str) -> str:
        """`refusal`, and the admission refuses the same path on its own."""
        with pytest.raises(ProjectError) as refused:
            self.projects.admit_adopt(str(path), True)
        assert refused.value.code == "denied_location"
        return await self.refusal(path)

    def rows(self) -> list[WorktreeRow]:
        return self.store.worktrees_in_states(EVERY)

    def detail(self, worktree_id: str) -> WorktreeDetailRow:
        return self.store.worktree_details([worktree_id])[worktree_id]

    def insert(self, name: str, path: Path, *, origin: str = "ui", state: str = "ready") -> str:
        """A row made straight in the store, the way an earlier removal left it."""
        worktree_id = str(uuid.uuid4())
        detail: WorktreeDetailRow = {
            "name": name,
            "origin": origin,  # type: ignore[typeddict-item]
            "owner_session": None,
            "purpose": "",
            "pinned": False,
        }
        self.store.insert_worktree(
            {
                "worktree_id": worktree_id,
                "workspace_id": self.workspace_id,
                "path": str(path),
                "branch": f"held/{name}",
                "base_oid": "0" * 40,
                "state": "creating",
                "created_at": STAMP,
                "updated_at": STAMP,
            },
            limit=1000,
            detail=detail,
        )
        if state != "creating":
            self.store.update_worktree_state(worktree_id, "creating", state, STAMP)
        return worktree_id

    def register(self, path: Path, kind: str = "code") -> None:
        path.mkdir(parents=True, exist_ok=True)
        self.workspaces.register_existing(str(uuid.uuid4()), str(path), kind=kind)  # type: ignore[arg-type]


def _case(
    tmp_path: Path,
    *,
    real: bool = True,
    env: dict[str, str] | None = None,
    home: Path | None = None,
    data: Path | None = None,
    install: Path | None = None,
    work_home: str = "",
    enabled: bool = False,
) -> Case:
    root = _committed(tmp_path)
    home = home or tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    store = store_at(tmp_path)
    workspaces = WorkspaceService(
        store,
        env=env or {},
        data_dir=data or tmp_path / "data",
        home=home,
        install_dir=install or tmp_path / "install",
        git_available=lambda: True,
        hide_previews=lambda: False,
    )
    workspace_id = trusted(workspaces, root)
    projects = ProjectService(store, workspaces, configured=lambda: work_home)
    git = CodeGit(workspaces, CodeFiles(workspaces), git_available=lambda: True)
    admit: Callable[[str, bool], Path] = projects.admit_adopt if real else _anything
    service = WorktreeService(
        store,
        workspaces,
        git,
        MutationCoordinator(),
        WorkspaceMutationResolver(workspaces, git_available=lambda: True),
        SessionRoots(store, workspaces, exists=lambda _: False, actor=lambda _: None),
        area=worktree_area(tmp_path / "data"),
        enabled=lambda: enabled,
        now=lambda: LATER,
        admit_adopt=admit,
    )
    return Case(tmp_path, root, home, store, workspaces, projects, git, service, workspace_id)


# --- what is admitted ---------------------------------------------------------------------------


@needs_git
async def test_adopt_records_a_ready_adopted_row(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    head = _git(case.root, "rev-parse", "feat/one").strip()

    worktree = await case.adopt(tree)

    assert (worktree.workspace_id, worktree.path, worktree.branch, worktree.base_oid) == (
        case.workspace_id,
        str(tree),
        "feat/one",
        head,
    )
    assert worktree.state == "ready"
    assert case.store.get_worktree(worktree.worktree_id) is not None
    assert case.detail(worktree.worktree_id) == {
        "name": "one",
        "origin": "adopted",
        "owner_session": None,
        "purpose": "",
        "pinned": False,
    }
    assert (
        tree.is_dir() and _git(case.root, "worktree", "list", "--porcelain").count("worktree ") == 2
    )


@needs_git
async def test_adopt_names_the_tree_for_its_branch_and_counts_up(tmp_path: Path) -> None:
    case = _case(tmp_path)
    names = []
    for index, branch in enumerate(["feat/Fix_Login", "other/fix-login"]):
        adopted = await case.adopt(case.tree(f"t{index}", branch))
        names.append(case.detail(adopted.worktree_id)["name"])
    assert names == ["fix-login", "fix-login-2"]

    chosen = await case.adopt(case.tree("t2", "feat/x"), "mine")
    assert case.detail(chosen.worktree_id)["name"] == "mine"


@needs_git
async def test_adopt_refuses_a_bad_or_taken_name_before_any_row(tmp_path: Path) -> None:
    case = _case(tmp_path)
    first = case.tree("t0", "feat/a")
    second = case.tree("t1", "feat/b")
    await case.adopt(first, "mine")
    assert await case.refusal(second, "Bad Name") == "invalid_name"
    assert await case.refusal(second, "mine") == "name_taken"


@needs_git
async def test_adopted_rows_take_no_place_under_the_caps(tmp_path: Path) -> None:
    case = _case(tmp_path)
    for index in range(MAX_WORKTREES - 1):
        case.insert(f"app-{index}", case.tmp / "app" / f"a{index}")
    assert case.service.slots_left() == 1

    await case.adopt(case.tree("t0", "feat/a"))
    assert case.service.slots_left() == 1

    case.insert("app-last", case.tmp / "app" / "last")
    assert case.service.slots_left() == 0
    await case.adopt(case.tree("t1", "feat/b"))  # not `worktree_limit`: it is not counted
    assert case.service.slots_left() == 0


@needs_git
async def test_the_sweep_and_the_dry_run_keep_an_adopted_tree(tmp_path: Path) -> None:
    case = _case(tmp_path, enabled=True)
    tree = case.tree()
    adopted = await case.adopt(tree)
    row = case.store.get_worktree(adopted.worktree_id)
    assert row is not None

    assert case.service._classify(row) == (None, False)  # pyright: ignore[reportPrivateUsage]
    assert case.service._standing(row) == (False, False)  # pyright: ignore[reportPrivateUsage]
    plan = await case.service.plan(case.workspace_id)
    assert [(d.worktree_id, d.action) for d in plan] == [(adopted.worktree_id, "keep")]
    decisions = await case.service.sweep()
    assert [d.action for d in decisions] == ["keep"]
    assert tree.is_dir()
    assert case.store.get_worktree(adopted.worktree_id) == row


@needs_git
def test_purge_trash_deletes_only_a_plain_trash_folder_beside_a_removed_adopted_row(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path)
    worktree_id = case.insert("held", case.home / "wt", origin="adopted", state="removed")
    trash = case.home / f".trash-{worktree_id}"
    trash.mkdir()
    (trash / "left.txt").write_text("x", encoding="utf-8")
    stranger = case.home / f".trash-{uuid.uuid4()}"
    stranger.mkdir()

    case.service._purge_trash()  # pyright: ignore[reportPrivateUsage]

    assert not trash.exists() and stranger.is_dir()

    # A link named for the row, and a file named for it, are left as they are.
    kept = case.tmp / "keep"
    kept.mkdir()
    (kept / "own.txt").write_text("own", encoding="utf-8")
    second = case.insert("again", case.home / "wt2", origin="adopted", state="removed")
    link(case.home / f".trash-{second}", kept)
    third = case.insert("third", case.home / "wt3", origin="adopted", state="removed")
    (case.home / f".trash-{third}").write_text("file", encoding="utf-8")
    case.service._purge_trash()  # pyright: ignore[reportPrivateUsage]
    assert (kept / "own.txt").read_text(encoding="utf-8") == "own"
    assert (case.home / f".trash-{third}").is_file()


@needs_git
@pytest.mark.parametrize("state", ["ready", "removing", "kept"])
def test_purge_trash_leaves_the_folder_beside_a_row_that_is_not_removed(
    tmp_path: Path, state: str
) -> None:
    case = _case(tmp_path)
    worktree_id = case.insert("held", case.home / "wt", origin="adopted", state=state)
    trash = case.home / f".trash-{worktree_id}"
    trash.mkdir()
    (trash / "work.txt").write_text("x", encoding="utf-8")

    case.service._purge_trash()  # pyright: ignore[reportPrivateUsage]

    assert (trash / "work.txt").is_file()


@needs_git
def test_purge_trash_leaves_a_folder_reached_through_a_link(tmp_path: Path) -> None:
    case = _case(tmp_path)
    (case.home / "real").mkdir()
    link(case.home / "lnk", case.home / "real")
    worktree_id = case.insert("held", case.home / "lnk" / "wt", origin="adopted", state="removed")
    trash = case.home / "real" / f".trash-{worktree_id}"
    trash.mkdir()

    case.service._purge_trash()  # pyright: ignore[reportPrivateUsage]

    assert trash.is_dir()


# --- path admission: every refusal is `denied_location` ----------------------------------------


@needs_git
async def test_temp_path_refuses(tmp_path: Path) -> None:
    temp = tmp_path / "home" / "temp"
    case = _case(tmp_path, env={"TEMP": str(temp), "TMP": str(temp), "TMPDIR": str(temp)})
    assert await case.denied(case.tree(parent=temp)) == "denied_location"


@windows_only
@needs_git
async def test_local_app_data_path_refuses(tmp_path: Path) -> None:
    local = tmp_path / "home" / "local"
    case = _case(tmp_path, env={"LOCALAPPDATA": str(local)})
    assert await case.denied(case.tree(parent=local)) == "denied_location"


@windows_only
@needs_git
async def test_one_drive_path_refuses_as_denied_location(tmp_path: Path) -> None:
    cloud = tmp_path / "home" / "OneDrive"
    case = _case(tmp_path, env={"OneDrive": str(cloud)})
    assert await case.denied(case.tree(parent=cloud)) == "denied_location"


@needs_git
async def test_a_path_outside_the_home_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.denied(case.tree(parent=tmp_path / "elsewhere")) == "denied_location"


@needs_git
async def test_the_home_and_a_folder_around_it_refuse(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.denied(case.home) == "denied_location"
    assert await case.denied(case.tmp) == "denied_location"


@needs_git
@pytest.mark.parametrize(
    "raw",
    [
        pytest.param("", id="empty"),
        pytest.param("relative/wt", id="relative"),
        pytest.param("x" * 2000, id="too-long"),
        pytest.param("home/../wt", id="dot-dot"),
        pytest.param("line\nbreak", id="control-character"),
    ],
)
def test_a_malformed_path_refuses(tmp_path: Path, raw: str) -> None:
    case = _case(tmp_path)
    text = str(case.tmp / raw) if raw == "home/../wt" else raw
    with pytest.raises(ProjectError) as refused:
        case.projects.admit_adopt(text, True)
    assert refused.value.code == "denied_location"


@needs_git
def test_a_folder_at_a_drive_root_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    anchor = Path(tmp_path.anchor)
    for path in (anchor, anchor / "vbc-byo-adopt-test"):
        with pytest.raises(ProjectError) as refused:
            case.projects.admit_adopt(str(path), path != anchor)
        assert refused.value.code == "denied_location"


@needs_git
async def test_a_folder_that_is_not_there_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    shutil.rmtree(tree)
    assert await case.denied(tree) == "denied_location"


@needs_git
async def test_a_file_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    plain = case.home / "plain.txt"
    plain.write_text("x", encoding="utf-8")
    assert await case.denied(plain) == "denied_location"


@needs_git
async def test_a_link_in_the_chain_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree("wt", parent=case.home / "real")
    link(case.home / "lnk", case.home / "real")
    assert await case.denied(case.home / "lnk" / "wt") == "denied_location"
    assert tree.is_dir()


@needs_git
async def test_a_link_as_the_tree_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    link(case.home / "alias", tree)
    assert await case.denied(case.home / "alias") == "denied_location"


@needs_git
async def test_a_tree_inside_a_registered_folder_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.denied(case.tree(parent=case.root)) == "denied_location"


@needs_git
async def test_a_tree_around_a_registered_folder_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree("reg")
    case.register(tree / "inner")
    assert await case.denied(tree) == "denied_location"


@needs_git
async def test_a_tree_inside_a_vault_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    case.register(case.home / "vault", kind="vault")
    assert await case.denied(case.tree(parent=case.home / "vault")) == "denied_location"


@needs_git
async def test_a_tree_around_a_vault_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree("holds")
    case.register(tree / "notes", kind="vault")
    assert await case.denied(tree) == "denied_location"


@needs_git
async def test_a_tree_in_the_data_folder_refuses(tmp_path: Path) -> None:
    data = tmp_path / "home" / "appdata"
    case = _case(tmp_path, data=data)
    assert await case.denied(case.tree(parent=data)) == "denied_location"


@needs_git
async def test_a_tree_in_the_install_folder_refuses(tmp_path: Path) -> None:
    install = tmp_path / "home" / "appinstall"
    case = _case(tmp_path, install=install)
    assert await case.denied(case.tree(parent=install)) == "denied_location"


@needs_git
async def test_a_tree_in_a_provider_home_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.denied(case.tree(parent=case.home / ".claude")) == "denied_location"


@needs_git
async def test_a_tree_in_the_work_home_refuses(tmp_path: Path) -> None:
    case = _case(tmp_path)
    other_project = case.home / "viki-work" / "proj-x"
    create_private_directory(case.home / "viki-work")
    create_private_directory(other_project)
    case.projects.work_home()  # usable, so only the tree's place can refuse
    assert await case.denied(case.tree(parent=other_project)) == "denied_location"


@needs_git
async def test_an_unusable_work_home_refuses_everything(tmp_path: Path) -> None:
    case = _case(tmp_path, work_home="relative-work-home")
    assert await case.denied(case.tree()) == "denied_location"


# --- the checks `adopt` makes itself under the lease --------------------------------------------


@needs_git
async def test_the_main_checkout_is_refused_as_main_worktree(tmp_path: Path) -> None:
    case = _case(tmp_path, real=False)
    assert await case.refusal(case.root) == "main_worktree"


@needs_git
async def test_the_main_checkout_is_refused_by_the_admission_too(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.refusal(case.root) == "denied_location"


@needs_git
async def test_a_tree_the_app_made_is_refused_as_already_managed(tmp_path: Path) -> None:
    case = _case(tmp_path, real=False)
    workspace = case.workspaces.get(case.workspace_id, kind="code")
    made = await case.service.create(
        case.workspace_id, workspace.policy_revision, workspace.root.physical_id, "viki/made-1"
    )
    assert await case.refusal(made.path) == "already_managed"


@needs_git
async def test_a_path_the_app_ever_recorded_is_refused_as_already_managed(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    case.insert("old", tree, state="removed")  # `path` is UNIQUE across removed rows too
    assert await case.refusal(tree) == "already_managed"


@needs_git
async def test_a_registered_folder_that_is_a_tree_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path, real=False)
    tree = case.tree()
    case.register(tree)
    assert await case.refusal(tree) == "denied_location"


@needs_git
async def test_a_tree_under_claude_worktrees_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree("t1", parent=case.home / "proj" / ".claude" / "worktrees")
    assert await case.refusal(tree) == "denied_location"


@needs_git
async def test_a_gone_tree_is_not_listed(tmp_path: Path) -> None:
    case = _case(tmp_path, real=False)
    tree = case.tree()
    shutil.rmtree(tree)
    assert await case.refusal(tree) == "not_listed"


@needs_git
async def test_a_folder_git_does_not_list_is_not_listed(tmp_path: Path) -> None:
    case = _case(tmp_path)
    plain = case.home / "plain"
    plain.mkdir()
    assert await case.refusal(plain) == "not_listed"


@needs_git
async def test_a_tree_of_another_repository_is_not_listed(tmp_path: Path) -> None:
    case = _case(tmp_path)
    other = tmp_path / "other"
    _git(tmp_path, "init", "-q", "-b", "main", str(other))
    _git(other, "config", "user.email", "t@example.com")
    _git(other, "config", "user.name", "t")
    (other / "f.txt").write_text("x", encoding="utf-8")
    _git(other, "add", "-A")
    _git(other, "commit", "-q", "-m", "first")
    foreign = case.home / "foreign"
    _git(other, "worktree", "add", "-b", "feat/foreign", str(foreign))
    assert await case.refusal(foreign) == "not_listed"


@needs_git
async def test_a_tree_whose_git_file_names_another_folder_is_not_listed(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    planted = tmp_path / "planted"
    planted.mkdir()
    (tree / ".git").unlink()
    (tree / ".git").write_text(f"gitdir: {planted}\n", encoding="utf-8")
    assert await case.refusal(tree) == "not_listed"


@needs_git
async def test_a_tree_whose_git_is_a_folder_is_not_listed(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    (tree / ".git").unlink()
    (tree / ".git").mkdir()
    assert await case.refusal(tree) == "not_listed"


@needs_git
async def test_a_tree_holding_a_base_branch_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.refusal(case.tree("t0", "master")) == "holds_base"


@needs_git
async def test_a_tree_holding_a_remote_head_branch_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path)
    _git(case.root, "update-ref", "refs/remotes/origin/trunk", "HEAD")
    _git(case.root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
    assert await case.refusal(case.tree("t0", "trunk")) == "holds_base"


@needs_git
async def test_a_detached_tree_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.refusal(case.tree(detach=True)) == "detached_head"


@needs_git
async def test_a_branch_the_app_cannot_name_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path)
    assert await case.refusal(case.tree("t0", "feat/ä-x")) == "invalid_branch"


@needs_git
async def test_a_tree_inside_a_registration_is_protected_without_the_admission(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path, real=False)
    assert await case.refusal(case.tree(parent=case.root)) == "denied_location"


@needs_git
async def test_a_tree_around_the_home_is_protected_without_the_admission(tmp_path: Path) -> None:
    case = _case(tmp_path, real=False, home=tmp_path / "top" / "home")
    shutil.rmtree(case.home)  # `top` is empty again, so Git makes a tree there
    assert await case.refusal(case.tree("top", parent=tmp_path)) == "denied_location"


@needs_git
async def test_a_tree_in_the_data_folder_is_protected_without_the_admission(
    tmp_path: Path,
) -> None:
    data = tmp_path / "home" / "appdata"
    case = _case(tmp_path, real=False, data=data)
    assert await case.refusal(case.tree(parent=data)) == "denied_location"


@needs_git
def test_the_default_admission_refuses_everything(tmp_path: Path) -> None:
    case = _case(tmp_path)
    bare = WorktreeService(
        case.store,
        case.workspaces,
        case.git,
        MutationCoordinator(),
        WorkspaceMutationResolver(case.workspaces, git_available=lambda: True),
        SessionRoots(case.store, case.workspaces, exists=lambda _: False, actor=lambda _: None),
        area=worktree_area(tmp_path / "data"),
    )
    with pytest.raises(ProjectError) as refused:
        bare._admit_adopt(str(case.home), True)  # pyright: ignore[reportPrivateUsage]
    assert refused.value.code == "denied_location"


# --- restore of an adopted tree -----------------------------------------------------------------


async def _archived(case: Case, tree: Path) -> Worktree:
    """Adopt `tree`, edit it, archive it as a removal would, and leave its row `removed`."""
    adopted = await case.adopt(tree)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    snap = worktree_archive.snapshot(case.git, tree)
    worktree_archive.save(case.git, case.root, adopted.worktree_id, snap, branch=adopted.branch)
    _git(case.root, "worktree", "remove", "--force", str(tree))
    for before, after in (("ready", "removing"), ("removing", "removed")):
        case.store.update_worktree_state(adopted.worktree_id, before, after, STAMP)
    return adopted


async def _restore(case: Case, worktree_id: str) -> Worktree:
    workspace = case.workspaces.get(case.workspace_id, kind="code")
    return await case.service.restore(
        worktree_id, workspace.policy_revision, workspace.root.physical_id
    )


@needs_git
async def test_an_adopted_tree_is_restored_in_place_without_a_scratch_folder(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    adopted = await _archived(case, tree)
    assert not tree.exists()

    restored = await _restore(case, adopted.worktree_id)

    assert restored.state == "ready" and Path(restored.path) == tree
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n"
    assert not (case.home / ".scratch").exists()
    assert case.detail(adopted.worktree_id)["origin"] == "adopted"


@needs_git
async def test_restore_refuses_an_adopted_path_that_fails_admission_again(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    adopted = await _archived(case, tree)
    case.register(tree)  # the path became a registered folder meanwhile ...
    tree.rmdir()  # ... and holds nothing now, so only the admission can refuse

    with pytest.raises(WorktreeError) as refused:
        await _restore(case, adopted.worktree_id)

    assert refused.value.code == "denied_location"
    row = case.store.get_worktree(adopted.worktree_id)
    assert row is not None and row["state"] == "removed"
    assert os.path.lexists(tree) is False
    ref = _git(case.root, "for-each-ref", "--format=%(refname)", worktree_archive.PREFIX)
    assert adopted.worktree_id in ref  # the archive is kept for a manual `git`
