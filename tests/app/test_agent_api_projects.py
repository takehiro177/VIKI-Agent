"""The agent surface's project and worktree read operations: what a chat sees of its code folders'
projects, the work home and the worktrees the app tracks, and the refusals each one answers.

The project service is real (over the rig's store and a tmp work home); the worktree service is a
stand-in that answers `WorktreeView` rows, so the surface's own filtering is what is under test."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from tests.app.test_agent_api import SESSION, Rig, code, ident
from tests.test_server import _p1_app
from viki_agent import server
from viki_agent.app import agent_api
from viki_agent.code.code_health import CodeHealth
from viki_agent.code.projects import Project, ProjectError, ProjectService
from viki_agent.code.worktree_archive import Archive
from viki_agent.code.worktrees import WorktreeError, WorktreeService, WorktreeView

OTHER = "22222222-2222-4222-8222-222222222222"
OID = "a" * 40


def tree(
    name: str,
    workspace_id: str,
    *,
    owner: str | None = None,
    origin: str = "cli",
    state: str = "ready",
    purpose: str = "",
) -> WorktreeView:
    return WorktreeView(
        worktree_id=ident(),
        workspace_id=workspace_id,
        project="proj",
        name=name,
        path=f"/work/proj/{name}",
        scratch=f"/work/proj/.scratch/{name}",
        branch=f"viki/{name}",
        base_oid=OID,
        state=state,
        origin=origin,
        owner_session=owner,
        purpose=purpose,
        pinned=False,
        created_at="2026-12-01T00:00:00.000Z",
        updated_at="2026-12-01T00:00:00.000Z",
    )


class FakeWorktrees:
    """`views`, `view` and `archives` of `WorktreeService`, over fixed rows; `raises` fails each."""

    def __init__(
        self,
        views: list[WorktreeView] | None = None,
        *,
        archived: list[WorktreeView] | None = None,
        truncated: bool = False,
        raises: Exception | None = None,
    ) -> None:
        self.rows = views or []
        self.archived = archived or []
        self.truncated = truncated
        self.raises = raises
        self.calls: list[tuple[Any, ...]] = []

    def views(
        self, *, limit: int = 256, workspace_id: str | None = None
    ) -> tuple[list[WorktreeView], bool]:
        self.calls.append(("views", limit, workspace_id))
        if self.raises is not None:
            raise self.raises
        found = [v for v in self.rows if workspace_id in (None, v.workspace_id)]
        return [v for v in found if v.origin != "bot"], self.truncated  # as the service

    def view(self, worktree_id: str) -> WorktreeView | None:
        everything = [*self.rows, *self.archived]
        return next((v for v in everything if v.worktree_id == worktree_id), None)

    def archives(self, workspace_id: str) -> list[Archive]:
        self.calls.append(("archives", workspace_id))
        if self.raises is not None:
            raise self.raises
        return [
            Archive(v.worktree_id, OID, f"2026-12-0{n}T00:00:00.000Z")
            for n, v in enumerate(self.archived, 1)
            if v.workspace_id == workspace_id
        ]


class FakeProjects:
    """A project service whose every call raises `ProjectError(code)`."""

    def __init__(self, code: str) -> None:
        self.code = code

    def work_home(self) -> Path:
        raise ProjectError(self.code)

    def list(self) -> list[Project]:
        raise ProjectError(self.code)

    def resolve(self, ref: str) -> Project:
        raise ProjectError(self.code)


def rig_with(
    tmp_path: Path,
    fake: FakeWorktrees,
    *,
    configured: str | None = "",
    code_health: object | None = None,
    code_update: object | None = None,
) -> tuple[Rig, str, Path, Path]:
    """A `Rig` whose project service is real and whose worktrees are `fake`, with the id of the
    one code folder it registered (`Demo App`), the work home the service names and that folder."""
    work = tmp_path / "work"
    holder: dict[str, ProjectService] = {}
    rig = Rig(
        tmp_path,
        projects=_Lazy(holder),
        worktrees=fake,
        code_health=code_health,
        code_update=code_update,
    )
    root = tmp_path / "Demo App"
    root.mkdir()
    workspace, _ = rig.workspaces.register_existing(ident(), str(root), kind="code")
    holder["service"] = ProjectService(
        rig.state.store,
        rig.workspaces,
        configured=lambda: str(work) if configured == "" else configured,
    )
    return rig, workspace.workspace_id, work, root


class _Lazy:
    """Forwards to the service made once the rig has registered its folder."""

    def __init__(self, holder: dict[str, ProjectService]) -> None:
        self._holder = holder

    def __getattr__(self, name: str) -> Any:
        return getattr(self._holder["service"], name)


def read(rig: Rig, operation: str) -> Any:
    return rig.send("GET", operation)


def test_the_project_list_names_the_work_home_and_counts_each_projects_worktrees(
    tmp_path: Path,
) -> None:
    fake = FakeWorktrees()
    rig, workspace_id, work, _root = rig_with(tmp_path, fake)
    fake.rows = [tree("a", workspace_id), tree("b", workspace_id, owner=OTHER), tree("c", ident())]
    response = read(rig, "projects")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "work_home": str(work),
        "work_home_error": None,
        "projects": [
            {
                "slug": "demo-app",
                "workspace_id": workspace_id,
                "name": "Demo App",
                "trusted": False,
                "worktrees": 2,
            }
        ],
    }
    # Reading creates no folder (only the slug row), journals nothing and holds nothing.
    assert not work.exists()
    assert rig.journal() == [] and rig.held() == []


def test_an_unusable_work_home_is_named_not_raised_and_the_projects_still_list(
    tmp_path: Path,
) -> None:
    rig, _workspace_id, _work, _root = rig_with(tmp_path, FakeWorktrees(), configured="relative")
    body = read(rig, "projects").json()
    assert (body["work_home"], body["work_home_error"]) == (None, "work_home_unusable")
    assert [project["slug"] for project in body["projects"]] == ["demo-app"]


def test_an_unreadable_work_home_setting_is_unusable_too(tmp_path: Path) -> None:
    rig, _workspace_id, _work, _root = rig_with(tmp_path, FakeWorktrees(), configured=None)
    body = read(rig, "projects").json()
    assert (body["work_home"], body["work_home_error"]) == (None, "work_home_unusable")


def test_a_project_shows_its_folder_its_worktrees_and_its_archives(tmp_path: Path) -> None:
    fake = FakeWorktrees()
    rig, workspace_id, work, root = rig_with(tmp_path, fake)
    mine, theirs = (
        tree("mine", workspace_id, owner=SESSION),
        tree("theirs", workspace_id, owner=OTHER),
    )
    gone = tree("gone", workspace_id, owner=OTHER, state="removed")
    fake.rows, fake.archived = [mine, theirs], [gone]
    for ref in ("demo-app", workspace_id):
        response = read(rig, f"projects/{ref}")
        assert response.status_code == 200, ref
        body = response.json()
        assert body["project"] == {
            "slug": "demo-app",
            "workspace_id": workspace_id,
            "name": "Demo App",
            "trusted": False,
            "worktrees": 2,
            "root": str(root),
            "folder": str(work / "demo-app"),
        }
        assert [(row["name"], row["mine"]) for row in body["worktrees"]] == [
            ("mine", True),
            ("theirs", False),
        ]
        assert body["archives"] == [
            {
                "worktree_id": gone.worktree_id,
                "name": "gone",
                "branch": "viki/gone",
                "archived_at": "2026-12-01T00:00:00.000Z",
            }
        ]
    assert not work.exists()


def test_a_project_shows_no_owner_session_and_no_bot_copy(tmp_path: Path) -> None:
    fake = FakeWorktrees()
    rig, workspace_id, _work, _root = rig_with(tmp_path, fake)
    bot = tree("bot-copy", workspace_id, origin="bot", owner=OTHER)
    bot_archive = tree("bot-old", workspace_id, origin="bot", owner=OTHER, state="removed")
    fake.rows = [tree("a", workspace_id, owner=OTHER), tree("b", workspace_id, owner=SESSION)]
    fake.archived = [bot_archive]
    fake.rows.append(bot)
    for operation in ("projects/demo-app", "worktrees"):
        text = read(rig, operation).text
        assert OTHER not in text and SESSION not in text
        assert "owner_session" not in text
    archives = read(rig, "projects/demo-app").json()["archives"]
    assert archives == []


def test_a_project_with_an_unusable_home_still_shows_with_no_folder(tmp_path: Path) -> None:
    rig, _workspace_id, _work, _root = rig_with(tmp_path, FakeWorktrees(), configured="relative")
    body = read(rig, "projects/demo-app").json()
    assert body["project"]["folder"] is None


def test_an_unknown_project_gets_404(tmp_path: Path) -> None:
    rig, _workspace_id, _work, _root = rig_with(tmp_path, FakeWorktrees())
    read(rig, "projects")  # records the slug
    vault = rig.workspace_id
    for ref in ("other", ident(), vault, "Demo App", "DEMO-APP"):
        assert code(read(rig, f"projects/{ref}")) == (404, "unknown_workspace"), ref
    assert code(read(rig, "projects/")) == (404, "unknown_workspace")


@pytest.mark.parametrize("raised", ["ordinary_workspace_required", "not_repository"])
def test_a_project_whose_folder_is_untrusted_or_not_a_repository_gets_409(
    tmp_path: Path, raised: str
) -> None:
    fake = FakeWorktrees(raises=WorktreeError(raised))
    rig, _workspace_id, _work, _root = rig_with(tmp_path, fake)
    expected = {"ordinary_workspace_required": "trust_required"}.get(raised, raised)
    response = read(rig, "projects/demo-app")
    assert code(response) == (409, expected)
    assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES[expected]


def test_the_worktree_list_marks_only_this_chats_own(tmp_path: Path) -> None:
    fake = FakeWorktrees(truncated=True)
    rig, workspace_id, _work, _root = rig_with(tmp_path, fake)
    fake.rows = [
        tree("mine", workspace_id, owner=SESSION, purpose="try it"),
        tree("theirs", workspace_id, owner=OTHER),
        tree("window", workspace_id, origin="ui"),
    ]
    response = read(rig, "worktrees")
    assert response.status_code == 200
    body = response.json()
    assert body["truncated"] is True
    assert [(row["name"], row["mine"]) for row in body["worktrees"]] == [
        ("mine", True),
        ("theirs", False),
        ("window", False),
    ]
    assert body["worktrees"][0] == {
        "worktree_id": fake.rows[0].worktree_id,
        "workspace_id": workspace_id,
        "project": "proj",
        "name": "mine",
        "path": "/work/proj/mine",
        "scratch": "/work/proj/.scratch/mine",
        "branch": "viki/mine",
        "base_oid": OID,
        "state": "ready",
        "origin": "cli",
        "purpose": "try it",
        "pinned": False,
        "created_at": "2026-12-01T00:00:00.000Z",
        "updated_at": "2026-12-01T00:00:00.000Z",
        "card": None,
        "mine": True,
    }
    assert OTHER not in response.text and "owner_session" not in response.text
    assert rig.journal() == [] and rig.held() == []


@pytest.mark.parametrize(
    ("raised", "status"),
    [
        ("unknown_workspace", 404),
        ("trust_required", 409),
        ("not_repository", 409),
        ("invalid_name", 400),
        ("invalid_purpose", 400),
        ("invalid_branch", 400),
        ("ref_not_found", 404),
        ("name_taken", 409),
        ("branch_exists", 409),
        ("worktree_limit", 409),
        ("work_home_unusable", 409),
        ("project_unavailable", 409),
        ("low_disk", 507),
        ("pinned", 409),
        ("worktree_in_use", 409),
        ("worktree_not_ready", 409),
        ("bot_copy_root", 409),
        ("unknown_worktree", 404),
        ("unpushed", 409),
        ("git_failed", 503),
    ],
)
def test_a_worktree_refusal_keeps_its_code_status_and_fixed_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    rig, _workspace_id, _work, _root = rig_with(
        tmp_path, FakeWorktrees(raises=WorktreeError(raised))
    )
    response = read(rig, "worktrees")
    assert code(response) == (status, raised)
    message = response.json()["error"]["message"]
    assert message == agent_api._TREE_MESSAGES[raised]
    assert "C:" not in message


@pytest.mark.parametrize(
    ("raised", "status"),
    [
        ("unknown_workspace", 404),
        ("work_home_unusable", 409),
        ("project_unavailable", 409),
        ("low_disk", 507),
    ],
)
def test_a_project_refusal_keeps_its_code_status_and_fixed_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    rig = Rig(tmp_path, projects=FakeProjects(raised), worktrees=FakeWorktrees())
    for operation in ("projects", "projects/demo-app"):
        response = read(rig, operation)
        # `work_home` is named, never raised, so only `resolve` and `list` refuse here
        assert code(response) == (status, raised), operation
        assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES[raised]


def test_an_unlisted_worktree_code_is_a_503_that_names_nothing_of_its_cause(
    tmp_path: Path,
) -> None:
    rig, _workspace_id, _work, _root = rig_with(
        tmp_path, FakeWorktrees(raises=WorktreeError("C:/secret/place failed"))
    )
    response = read(rig, "worktrees")
    assert code(response) == (503, "unavailable")
    assert "secret" not in response.text


def test_without_the_services_each_read_gets_503(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    for operation in ("projects", "projects/demo-app", "worktrees"):
        response = read(rig, operation)
        assert code(response) == (503, "unavailable"), operation
        assert response.json()["error"]["message"] == "Projects aren't available."
    only_projects = Rig(tmp_path / "b", projects=FakeProjects("low_disk"))
    assert code(read(only_projects, "worktrees")) == (503, "unavailable")


def test_only_a_get_of_a_listed_target_is_an_operation(tmp_path: Path) -> None:
    rig, _workspace_id, _work, _root = rig_with(tmp_path, FakeWorktrees())
    with rig.client:
        for method, operation in (
            ("POST", "projects"),
            ("POST", "projects/demo-app"),
            ("PATCH", "worktrees"),
            ("GET", "projects/demo-app/extra"),
            ("GET", "worktrees/abc"),
        ):
            assert code(rig.send(method, operation)) == (404, "not_found"), (method, operation)
        query = rig.client.get(rig.path("projects") + "?x=1", headers=rig.key())
        assert code(query) == (400, "invalid_input")


def test_the_server_wires_one_project_service_into_the_worktrees_and_the_agent_surface(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: dict[str, Any] = {}
    real = server.agent_routes

    def capture(*args: Any, **kwargs: Any) -> Any:
        seen.update(kwargs)
        return real(*args, **kwargs)

    monkeypatch.setattr(server, "agent_routes", capture)
    _p1_app(tmp_path, agent_cli=tmp_path / "viki-agent")
    projects, worktrees = seen["projects"](), seen["worktrees"]()
    assert isinstance(projects, ProjectService) and isinstance(worktrees, WorktreeService)
    assert worktrees._project_folder == projects.place_for  # type: ignore[reportPrivateUsage]
    assert isinstance(seen["code_health"](), CodeHealth)
