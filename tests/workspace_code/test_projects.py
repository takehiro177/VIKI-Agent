"""Project slugs and the work home: every admission refusal is `work_home_unusable`, each with a
test of its own, and the folders `place` makes are private. Homes, registrations and links are
synthetic, all in `tmp_path`."""

from __future__ import annotations

import os
import shutil
import sys
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import pytest

from tests.app.test_workspaces import (
    COMMAND,
    make_junction,
    service_at,
    short_path,
    store_at,
    windows_only,
)
from tests.workspace_code.test_workspaces_code import trusted
from viki_agent.code import projects
from viki_agent.code.projects import (
    MIN_FREE_BYTES,
    Project,
    ProjectError,
    ProjectService,
    slug_candidates,
)
from viki_agent.protection import ProtectionError, create_private_directory
from viki_agent.storage import ProjectRow, SessionStore, StateError
from viki_agent.workspaces import WorkspaceService

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX mode bits")
GIB = 1024**3


@dataclass
class Rig:
    tmp: Path
    store: SessionStore
    workspaces: WorkspaceService
    service: ProjectService
    configured: dict[str, str | None]
    asked: list[Path]
    free: list[int]

    def folder(self, *parts: str) -> Path:
        path = self.tmp.joinpath(*parts)
        path.mkdir(parents=True, exist_ok=True)
        return path

    def code(self, *parts: str) -> str:
        root = self.folder(*parts)
        workspace, _ = self.workspaces.register_existing(str(uuid.uuid4()), str(root), kind="code")
        return workspace.workspace_id

    def project(self, *parts: str) -> Project:
        return self.service.ensure(self.code(*parts))

    def private(self, *parts: str) -> Path:
        """`tmp/<parts>` with every missing level made private, as the app makes them."""
        path = self.tmp
        for part in parts:
            path = path / part
            create_private_directory(path)
        return path

    def home_at(self, path: Path | str) -> None:
        self.configured["value"] = str(path)

    def refused(self, call: object) -> str:
        assert callable(call)
        with pytest.raises(ProjectError) as raised:
            call()
        return raised.value.code

    def unusable(self, raw: Path | str) -> None:
        """`work_home()` refuses `raw` as unusable."""
        self.home_at(raw)
        assert self.refused(self.service.work_home) == "work_home_unusable"


def _rig(tmp_path: Path) -> Rig:
    store = store_at(tmp_path)
    workspaces = service_at(tmp_path, store)
    (tmp_path / "home").mkdir()
    configured: dict[str, str | None] = {"value": ""}
    asked: list[Path] = []
    free = [100 * GIB]

    def free_bytes(path: Path) -> int:
        asked.append(path)
        return free[0]

    service = ProjectService(
        store, workspaces, configured=lambda: configured["value"], free_bytes=free_bytes
    )
    return Rig(tmp_path, store, workspaces, service, configured, asked, free)


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    return _rig(tmp_path)


def link(path: Path, target: Path) -> None:
    """A junction on Windows, a symlink elsewhere."""
    if sys.platform == "win32":
        make_junction(path, target)
    else:
        os.symlink(target, path, target_is_directory=True)


# --- slugs ------------------------------------------------------------------------------------


def test_a_slug_comes_from_the_folder_name_and_stays(rig: Rig) -> None:
    workspace_id = rig.code("My Project!!")

    first = rig.service.ensure(workspace_id)

    assert (first.slug, first.name) == ("my-project", "My Project!!")
    assert first.root == str(rig.tmp / "My Project!!")
    assert not first.trusted
    again = ProjectService(rig.store, rig.workspaces, configured=lambda: "").ensure(workspace_id)
    assert again == first
    assert [row["slug"] for row in rig.store.list_projects()] == ["my-project"]


def test_a_trusted_folder_is_a_trusted_project(rig: Rig) -> None:
    root = rig.folder("app")
    workspace_id = trusted(rig.workspaces, root)

    assert rig.service.ensure(workspace_id).trusted


def test_two_folders_with_one_name_take_distinct_slugs(rig: Rig) -> None:
    first = rig.project("one", "App")
    second = rig.project("two", "App")

    assert (first.slug, second.slug) == ("app", "app-2")


def test_an_empty_or_non_ascii_name_is_project(rig: Rig) -> None:
    assert rig.project("日本語").slug == "project"
    assert rig.project("---").slug == "project-2"


@pytest.mark.parametrize(
    "name",
    ["App", "My Project!!", "日本語", "x" * 100, "a-" * 30, "---", "", "A_B C", "ab" * 16 + "-"],
)
def test_every_candidate_is_a_valid_slug(name: str) -> None:
    found = slug_candidates(name)

    assert found
    assert len(set(found)) == len(found)
    for slug in found:
        assert 1 <= len(slug) <= 32
        assert set(slug) <= set("abcdefghijklmnopqrstuvwxyz0123456789-")
        assert not slug.startswith("-")
        assert not slug.endswith("-")


@pytest.mark.parametrize("name", ["CON", "con", "Com1", "LPT9", "nul", "aux", "PRN"])
def test_reserved_device_names_are_never_candidates(name: str) -> None:
    found = slug_candidates(name)

    assert name.lower() not in found
    assert found[0] == f"{name.lower()}-2"


def test_a_long_name_is_cut_and_its_suffixes_still_fit() -> None:
    found = slug_candidates("x" * 100)

    assert found[0] == "x" * 32
    assert found[1] == "x" * 29 + "-2"
    assert found[-1] == "x" * 29 + "-99"


def test_ensure_refuses_an_unknown_id_and_a_vault(rig: Rig) -> None:
    vault, _ = rig.workspaces.register_existing(COMMAND, str(rig.folder("notes")))

    assert rig.refused(lambda: rig.service.ensure(str(uuid.uuid4()))) == "unknown_workspace"
    assert rig.refused(lambda: rig.service.ensure(vault.workspace_id)) == "unknown_workspace"
    assert rig.store.list_projects() == []


def test_ensure_refuses_when_the_store_has_no_free_slug(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace_id = rig.code("app")

    def taken(*_args: object) -> str:
        raise StateError("conflict")

    monkeypatch.setattr(rig.store, "ensure_project", taken)

    assert rig.refused(lambda: rig.service.ensure(workspace_id)) == "project_unavailable"


def test_list_names_every_code_folder_by_slug_and_no_vault(rig: Rig) -> None:
    rig.workspaces.register_existing(COMMAND, str(rig.folder("notes")))
    rig.code("zed")
    rig.code("alpha")

    assert [project.slug for project in rig.service.list()] == ["alpha", "zed"]


def test_resolve_takes_a_slug_or_a_canonical_id(rig: Rig) -> None:
    project = rig.project("app")

    assert rig.service.resolve("app") == project
    assert rig.service.resolve(project.workspace_id) == project


def test_resolve_refuses_everything_else(rig: Rig) -> None:
    project = rig.project("app")
    vault, _ = rig.workspaces.register_existing(COMMAND, str(rig.folder("notes")))
    refused = [
        "nope",
        "",
        "APP",
        project.workspace_id.upper(),
        project.workspace_id.replace("-", ""),
        vault.workspace_id,
        str(uuid.uuid4()),
        "../app",
        "app\n",
    ]

    for ref in refused:
        assert rig.refused(lambda ref=ref: rig.service.resolve(ref)) == "unknown_workspace", ref


# --- the work home: where it is ---------------------------------------------------------------


def test_the_default_home_is_viki_work_in_the_user_home_and_is_not_made_by_asking(
    rig: Rig,
) -> None:
    home = rig.service.work_home()

    assert home == rig.tmp / "home" / "viki-work"
    assert not home.exists()


def test_a_configured_home_is_used(rig: Rig) -> None:
    rig.home_at(rig.tmp / "elsewhere")

    assert rig.service.work_home() == rig.tmp / "elsewhere"


def test_an_unreadable_setting_is_unusable(rig: Rig) -> None:
    rig.configured["value"] = None

    assert rig.refused(rig.service.work_home) == "work_home_unusable"


# --- the work home: refusals, one each --------------------------------------------------------


@pytest.mark.parametrize(
    "raw", ["relative/path", "./work", "work", "\\work", "~/work", "   "], ids=repr
)
def test_a_relative_home_is_unusable(rig: Rig, raw: str) -> None:
    rig.unusable(raw)


def test_a_dotted_component_is_unusable(rig: Rig) -> None:
    rig.unusable(f"{rig.tmp}{os.sep}a{os.sep}..{os.sep}work")
    rig.unusable(f"{rig.tmp}/a/../work")
    rig.unusable(f"{rig.tmp}{os.sep}.{os.sep}work")


def test_a_control_character_is_unusable(rig: Rig) -> None:
    rig.unusable(f"{rig.tmp}{os.sep}wo\x01rk")
    rig.unusable(f"{rig.tmp}{os.sep}wo\nrk")
    rig.unusable(f"{rig.tmp}{os.sep}wo\x00rk")


def test_an_over_long_home_is_unusable(rig: Rig) -> None:
    rig.unusable(str(rig.tmp / ("w" * 1100)))


def test_an_empty_setting_means_the_default_not_the_current_folder(rig: Rig) -> None:
    rig.configured["value"] = ""

    assert rig.service.work_home() == rig.tmp / "home" / "viki-work"


@windows_only
@pytest.mark.parametrize(
    "raw",
    [
        "C:work",
        "C:\\con\\x",
        "C:\\work.\\x",
        "C:\\work \\x",
        "C:\\wo:rk",
        "\\\\server\\share\\work",
        "\\\\?\\C:\\work",
        "\\\\.\\C:\\work",
    ],
)
def test_windows_path_syntax_refusals(rig: Rig, raw: str) -> None:
    rig.unusable(raw)


@windows_only
def test_a_short_name_spelling_is_unusable(rig: Rig) -> None:
    long = rig.folder("a long folder name")
    short = short_path(long)
    if short.lower() == str(long).lower():
        pytest.skip("this volume makes no 8.3 names")

    rig.unusable(Path(short) / "work")
    rig.home_at(long / "work")
    assert rig.service.work_home() == long / "work"


def test_a_home_inside_the_app_data_is_unusable(rig: Rig) -> None:
    rig.unusable(rig.tmp / "data" / "work")
    rig.unusable(rig.tmp / "data")


def test_a_home_inside_a_provider_home_is_unusable(rig: Rig) -> None:
    rig.unusable(rig.tmp / "home" / ".claude" / "work")


def test_the_user_home_itself_is_unusable(rig: Rig) -> None:
    rig.unusable(rig.tmp / "home")


def test_a_home_around_the_deny_set_is_unusable(rig: Rig) -> None:
    rig.unusable(rig.tmp)


def test_a_home_equal_to_a_registration_is_unusable(rig: Rig) -> None:
    root = rig.folder("repo")
    rig.code("repo")

    rig.unusable(root)


def test_a_home_inside_a_registration_is_unusable(rig: Rig) -> None:
    rig.code("repo")

    rig.unusable(rig.tmp / "repo" / "work")


def test_a_home_around_a_registration_is_unusable(rig: Rig) -> None:
    rig.code("outer", "repo")

    rig.unusable(rig.tmp / "outer")
    rig.home_at(rig.tmp / "other")
    assert rig.service.work_home() == rig.tmp / "other"


def test_a_home_inside_or_around_a_vault_is_unusable_too(rig: Rig) -> None:
    rig.workspaces.register_existing(COMMAND, str(rig.folder("outer", "notes")))

    rig.unusable(rig.tmp / "outer" / "notes" / "work")
    rig.unusable(rig.tmp / "outer")


def test_a_home_below_a_git_repository_is_unusable(rig: Rig) -> None:
    rig.folder("outer", ".git")

    rig.unusable(rig.tmp / "outer" / "work")
    rig.unusable(rig.tmp / "outer" / "a" / "b" / "work")
    (rig.tmp / "outer" / ".git").rmdir()
    rig.home_at(rig.tmp / "outer" / "work")
    assert rig.service.work_home() == rig.tmp / "outer" / "work"


def test_a_dot_git_file_above_the_home_is_unusable(rig: Rig) -> None:
    rig.folder("outer")
    (rig.tmp / "outer" / ".git").write_text("gitdir: elsewhere\n", encoding="utf-8")

    rig.unusable(rig.tmp / "outer" / "work")


def test_a_home_that_holds_a_dot_git_is_unusable(rig: Rig) -> None:
    rig.folder("work", ".git")

    rig.unusable(rig.tmp / "work")


def test_a_bare_repository_layout_above_the_home_is_unusable(rig: Rig) -> None:
    bare = rig.folder("bare")
    (bare / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    (bare / "objects").mkdir()
    (bare / "refs").mkdir()

    rig.unusable(bare / "work")


def test_an_existing_home_that_is_a_file_is_unusable(rig: Rig) -> None:
    (rig.tmp / "work").write_text("x", encoding="utf-8")

    rig.unusable(rig.tmp / "work")


def test_an_existing_home_that_is_not_private_is_unusable(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig.private("work")
    rig.home_at(rig.tmp / "work")
    assert rig.service.work_home() == rig.tmp / "work"

    def shared(_path: Path) -> None:
        raise ProtectionError()

    monkeypatch.setattr(projects, "require_private_directory", shared)

    assert rig.refused(rig.service.work_home) == "work_home_unusable"


@posix_only
def test_an_existing_home_open_to_the_group_is_unusable(rig: Rig) -> None:
    work = rig.private("work")
    work.chmod(0o750)

    rig.unusable(work)
    work.chmod(0o700)
    assert rig.service.work_home() == work


def test_a_home_that_is_a_link_is_unusable(rig: Rig) -> None:
    target = rig.private("target")
    link(rig.tmp / "work", target)

    rig.unusable(rig.tmp / "work")


def test_a_home_below_a_link_is_unusable(rig: Rig) -> None:
    target = rig.private("target")
    link(rig.tmp / "via", target)

    rig.unusable(rig.tmp / "via" / "work")
    rig.unusable(rig.tmp / "via" / "a" / "work")


# --- place ------------------------------------------------------------------------------------


def test_place_makes_the_home_the_project_folder_and_its_scratch_private(rig: Rig) -> None:
    project = rig.project("app")

    folder, scratch = rig.service.place(project)

    home = rig.tmp / "home" / "viki-work"
    assert (folder, scratch) == (home / "app", home / "app" / ".scratch")
    for level in (home, folder, scratch):
        assert level.is_dir()
        projects.require_private_directory(level)
    assert list(scratch.iterdir()) == []


def test_place_twice_changes_nothing(rig: Rig) -> None:
    project = rig.project("app")
    first = rig.service.place(project)
    (first[1] / "keep").mkdir()

    assert rig.service.place(project) == first
    assert (first[1] / "keep").is_dir()


def test_two_projects_get_two_folders_in_one_home(rig: Rig) -> None:
    first = rig.service.place(rig.project("one", "App"))
    second = rig.service.place(rig.project("two", "App"))

    assert first[0].name == "app"
    assert second[0].name == "app-2"
    assert first[0].parent == second[0].parent


def test_place_will_not_make_a_home_whose_parent_is_missing(rig: Rig) -> None:
    project = rig.project("app")
    rig.home_at(rig.tmp / "missing" / "deep" / "work")
    assert rig.service.work_home() == rig.tmp / "missing" / "deep" / "work"

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"
    assert not (rig.tmp / "missing").exists()


def test_place_refuses_a_default_home_when_the_user_home_is_missing(rig: Rig) -> None:
    project = rig.project("app")
    (rig.tmp / "home").rmdir()

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"
    assert not (rig.tmp / "home").exists()


def test_place_refuses_a_project_folder_that_is_not_private(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = rig.project("app")
    home = rig.service.place(project)[0].parent
    real = projects.require_private_directory

    def shared(path: Path) -> None:
        if path.name == "app":
            raise ProtectionError()
        real(path)

    monkeypatch.setattr(projects, "require_private_directory", shared)

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"
    assert home.is_dir()


def test_place_refuses_a_scratch_root_that_is_not_private(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = rig.project("app")
    rig.service.place(project)
    real = projects.require_private_directory

    def shared(path: Path) -> None:
        if path.name == ".scratch":
            raise ProtectionError()
        real(path)

    monkeypatch.setattr(projects, "require_private_directory", shared)

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"


def test_place_refuses_a_project_folder_that_is_a_link(rig: Rig) -> None:
    project = rig.project("app")
    home = rig.private("home", "viki-work")
    target = rig.private("target")
    link(home / "app", target)

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"
    assert list(target.iterdir()) == []


def test_place_refuses_a_scratch_root_that_is_a_link(rig: Rig) -> None:
    project = rig.project("app")
    folder = rig.private("home", "viki-work", "app")
    target = rig.private("target")
    link(folder / ".scratch", target)

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"
    assert list(target.iterdir()) == []


def test_place_refuses_an_existing_home_that_is_a_file(rig: Rig) -> None:
    project = rig.project("app")
    (rig.tmp / "home" / "viki-work").write_text("x", encoding="utf-8")

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"


def test_place_refuses_a_project_that_is_not_recorded(rig: Rig) -> None:
    project = rig.project("app")
    other = rig.project("other")
    forged = [
        Project(project.workspace_id, "../app", "x", "x", True),
        Project(project.workspace_id, "other", "x", "x", True),
        Project(other.workspace_id, "app", "x", "x", True),
        Project(str(uuid.uuid4()), "app", "x", "x", True),
        Project(project.workspace_id, "App", "x", "x", True),
        Project(project.workspace_id, "", "x", "x", True),
    ]

    for candidate in forged:
        assert rig.refused(lambda candidate=candidate: rig.service.place(candidate)) == (
            "unknown_workspace"
        ), candidate
    assert not (rig.tmp / "home" / "viki-work").exists()


def test_place_refuses_once_a_registration_lies_inside_the_home(rig: Rig) -> None:
    project = rig.project("app")
    home = rig.service.place(project)[0].parent
    rig.workspaces.register_existing(COMMAND, str(home / "app"), kind="code")

    assert rig.refused(lambda: rig.service.place(project)) == "work_home_unusable"


def test_place_for_returns_the_folders_or_none(rig: Rig) -> None:
    workspace_id = rig.code("app")
    vault, _ = rig.workspaces.register_existing(COMMAND, str(rig.folder("notes")))

    placed = rig.service.place_for(workspace_id)

    home = rig.tmp / "home" / "viki-work"
    assert placed == (home / "app", home / "app" / ".scratch")
    assert rig.service.place_for(str(uuid.uuid4())) is None
    assert rig.service.place_for(vault.workspace_id) is None
    rig.configured["value"] = "relative"
    assert rig.service.place_for(workspace_id) is None
    rig.configured["value"] = None
    assert rig.service.place_for(workspace_id) is None


def test_asking_for_the_home_creates_no_slug_and_no_folder(rig: Rig) -> None:
    rig.code("app")

    rig.service.work_home()

    assert rig.store.list_projects() == []
    assert not (rig.tmp / "home" / "viki-work").exists()


# --- shared_folder ----------------------------------------------------------------------------


def test_shared_folder_is_the_placed_project_folder(rig: Rig) -> None:
    project = rig.project("app")
    folder, _ = rig.service.place(project)

    assert rig.service.shared_folder(project.workspace_id) == folder
    assert folder == rig.tmp / "home" / "viki-work" / "app"


def test_shared_folder_of_a_folder_with_no_slug_row_is_none_and_records_nothing(rig: Rig) -> None:
    workspace_id = rig.code("app")
    rig.private("home", "viki-work", "app")

    assert rig.service.shared_folder(workspace_id) is None
    assert rig.store.list_projects() == []
    assert rig.service.shared_folder(str(uuid.uuid4())) is None


def test_shared_folder_without_a_folder_is_none_and_makes_nothing(rig: Rig) -> None:
    project = rig.project("app")

    assert rig.service.shared_folder(project.workspace_id) is None
    assert not (rig.tmp / "home" / "viki-work").exists()

    rig.private("home", "viki-work")
    assert rig.service.shared_folder(project.workspace_id) is None
    assert not (rig.tmp / "home" / "viki-work" / "app").exists()


def test_shared_folder_is_none_when_the_home_is_unusable(rig: Rig) -> None:
    project = rig.project("app")
    home = rig.service.place(project)[0].parent
    assert rig.service.shared_folder(project.workspace_id) == home / "app"

    rig.configured["value"] = None
    assert rig.service.shared_folder(project.workspace_id) is None

    rig.configured["value"] = ""
    assert rig.service.shared_folder(project.workspace_id) == home / "app"
    rig.workspaces.register_existing(COMMAND, str(home / "app"), kind="code")
    assert rig.service.shared_folder(project.workspace_id) is None


def test_shared_folder_is_none_when_the_project_folder_is_a_link(rig: Rig) -> None:
    project = rig.project("app")
    home = rig.private("home", "viki-work")
    target = rig.private("target")
    link(home / "app", target)

    assert rig.service.shared_folder(project.workspace_id) is None
    assert list(target.iterdir()) == []


@posix_only
def test_shared_folder_is_none_when_the_project_folder_is_open_to_others(rig: Rig) -> None:
    project = rig.project("app")
    folder, _ = rig.service.place(project)
    folder.chmod(0o755)

    assert rig.service.shared_folder(project.workspace_id) is None
    folder.chmod(0o700)
    assert rig.service.shared_folder(project.workspace_id) == folder


@pytest.mark.parametrize(
    "fence",
    [
        pytest.param(lambda folder: folder, id="itself"),
        pytest.param(lambda folder: folder.parent, id="parent"),
        pytest.param(lambda folder: folder / "inside" / "deeper", id="child"),
    ],
)
def test_shared_folder_is_none_around_a_fenced_path(
    rig: Rig, fence: Callable[[Path], Path]
) -> None:
    project = rig.project("app")
    folder, _ = rig.service.place(project)

    fenced = ProjectService(
        rig.store,
        rig.workspaces,
        configured=lambda: rig.configured["value"],
        fenced=(fence(folder),),
    )

    assert fenced.shared_folder(project.workspace_id) is None
    assert rig.service.shared_folder(project.workspace_id) == folder


@pytest.mark.parametrize(
    ("name", "is_dir"),
    [
        pytest.param(".claude", True, id="dot-claude-folder"),
        pytest.param(".claude", False, id="dot-claude-file"),
        pytest.param("CLAUDE.md", False, id="claude-md"),
        pytest.param("CLAUDE.local.md", False, id="claude-local-md"),
    ],
)
def test_shared_folder_is_none_when_it_holds_what_claude_code_loads(
    rig: Rig, name: str, is_dir: bool
) -> None:
    """Claude Code loads skills, commands, agents and plugin settings from an added folder's top
    `.claude` (and its CLAUDE.md files under a variable): the app never makes them there."""
    project = rig.project("app")
    folder, _ = rig.service.place(project)
    entry = folder / name
    if is_dir:
        entry.mkdir()
    else:
        entry.write_text("x", encoding="utf-8")

    assert rig.service.shared_folder(project.workspace_id) is None
    (entry.rmdir if is_dir else entry.unlink)()
    assert rig.service.shared_folder(project.workspace_id) == folder


@pytest.mark.parametrize(
    "fence",
    [
        pytest.param(lambda home: home, id="itself"),
        pytest.param(lambda home: home.parent, id="parent"),
        pytest.param(lambda home: home / "inside" / "deeper", id="child"),
    ],
)
def test_a_work_home_around_a_fenced_path_is_unusable_and_gets_no_folder(
    rig: Rig, fence: Callable[[Path], Path]
) -> None:
    """The Bot copy area and the data folder are fenced at the work home itself, so no worktree
    is ever placed among Bot copies and no shared folder reaches them."""
    project = rig.project("app")
    home = rig.tmp / "home" / "viki-work"
    service = ProjectService(
        rig.store,
        rig.workspaces,
        configured=lambda: rig.configured["value"],
        fenced=(fence(home),),
    )

    with pytest.raises(ProjectError) as refused:
        service.place(project)
    assert refused.value.code == "work_home_unusable"
    assert not home.exists()
    rig.service.place(project)
    assert service.shared_folder(project.workspace_id) is None


def test_shared_folder_is_none_when_the_home_became_a_link_after_its_admission(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A home swapped for a link after `work_home()` admitted it passes the private check through
    the link; only the chain check stops the folder."""
    project = rig.project("app")
    folder, _ = rig.service.place(project)
    home = folder.parent
    real = home.with_name("real-home")
    home.rename(real)
    link(home, real)
    monkeypatch.setattr(rig.service, "work_home", lambda: home)

    assert rig.service.shared_folder(project.workspace_id) is None


def test_shared_folder_ignores_an_unrelated_fenced_path(rig: Rig) -> None:
    project = rig.project("app")
    folder, _ = rig.service.place(project)
    elsewhere = rig.folder("data")
    service = ProjectService(
        rig.store,
        rig.workspaces,
        configured=lambda: rig.configured["value"],
        fenced=(elsewhere, rig.tmp / "data-worktrees"),
    )

    assert service.shared_folder(project.workspace_id) == folder


def test_shared_folder_is_none_when_the_store_fails(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = rig.project("app")
    rig.service.place(project)

    def broken() -> list[ProjectRow]:
        raise StateError("unavailable")

    monkeypatch.setattr(rig.store, "list_projects", broken)

    assert rig.service.shared_folder(project.workspace_id) is None


# --- free space -------------------------------------------------------------------------------


def test_the_floor_is_five_gib() -> None:
    assert MIN_FREE_BYTES == 5 * GIB


def test_low_disk_below_the_floor(rig: Rig) -> None:
    rig.free[0] = MIN_FREE_BYTES - 1

    assert rig.refused(lambda: rig.service.require_space(rig.tmp)) == "low_disk"


def test_enough_disk_at_the_floor_and_above(rig: Rig) -> None:
    rig.free[0] = MIN_FREE_BYTES
    rig.service.require_space(rig.tmp)
    rig.free[0] = MIN_FREE_BYTES * 3
    rig.service.require_space(rig.tmp)


def test_space_is_measured_at_the_nearest_existing_folder(rig: Rig) -> None:
    rig.service.require_space(rig.tmp / "not" / "made" / "yet")

    assert rig.asked == [rig.tmp]


def test_an_unreadable_volume_is_unusable(rig: Rig) -> None:
    def broken(_path: Path) -> int:
        raise OSError("gone")

    service = ProjectService(rig.store, rig.workspaces, configured=lambda: "", free_bytes=broken)

    assert rig.refused(lambda: service.require_space(rig.tmp)) == "work_home_unusable"


def test_the_default_reader_measures_the_real_volume(rig: Rig) -> None:
    service = ProjectService(rig.store, rig.workspaces, configured=lambda: "", min_free=0)
    service.require_space(rig.tmp)
    huge = ProjectService(
        rig.store,
        rig.workspaces,
        configured=lambda: "",
        min_free=shutil.disk_usage(rig.tmp).free + 1,
    )

    assert rig.refused(lambda: huge.require_space(rig.tmp)) == "low_disk"
