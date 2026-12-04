"""`open.code` and the code services' wiring through `create_app`."""

from __future__ import annotations

import queue
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import pytest
from starlette.testclient import TestClient

from tests.app.test_workspaces import service_at
from tests.test_server import BASE, BEARER, TOKEN, EmptyCatalog, authed
from tests.test_server import running as bare_running
from tests.workspace_code.test_workspaces_code import trusted
from viki_agent import rails, server
from viki_agent.code.code_files import CodeFiles
from viki_agent.config import Config
from viki_agent.drivers.claude.driver import DriverConfig
from viki_agent.session import SessionManager, now_iso
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore
from viki_agent.workspaces import WorkspaceService

VAULT_COMMAND = "33333333-3333-4333-8333-333333333333"
BOT = "88888888-8888-4888-8888-888888888888"
BOT_SESSION = "99999999-9999-4999-8999-999999999999"


@dataclass
class App:
    client: TestClient
    opened: queue.Queue[str]
    code_id: str
    vault_id: str
    root: Path
    store: SessionStore
    spaces: WorkspaceService
    tmp_path: Path

    def worktree(
        self,
        workspace_id: str | None = None,
        *,
        state: str = "ready",
        folder: bool = True,
        origin: Literal["ui", "cli", "bot", "adopted"] = "ui",
    ) -> str:
        """A synthetic worktree row of `workspace_id` (this app's project by default) and,
        when `folder`, its directory: the opener makes no Git call."""
        worktree_id = str(uuid.uuid4())
        path = self.tmp_path / "trees" / worktree_id
        if folder:
            path.mkdir(parents=True)
        stamp = now_iso()
        self.store.insert_worktree(
            {
                "worktree_id": worktree_id,
                "workspace_id": workspace_id or self.code_id,
                "path": str(path),
                "branch": f"viki/{worktree_id[:8]}",
                "base_oid": "a" * 40,
                "state": "creating",
                "created_at": stamp,
                "updated_at": stamp,
            },
            limit=32,
            detail={
                "name": worktree_id,
                "origin": origin,
                "owner_session": None,
                "purpose": "",
                "pinned": False,
            },
        )
        if state != "creating":
            self.store.update_worktree_state(worktree_id, "creating", state, stamp)
        return worktree_id

    def bot_copy(self, worktree_id: str, state: str) -> None:
        """A synthetic Bot binding of the worktree, as `bot_code_copies` holds one."""
        with self.store._connection(write=True) as connection:  # pyright: ignore[reportPrivateUsage]
            connection.execute(
                "INSERT INTO bot_code_copies VALUES (?,?,?,?,?,?,?)",
                (worktree_id, self.code_id, BOT, BOT_SESSION, None, state, now_iso()),
            )

    def path(self, worktree_id: str) -> Path:
        return self.tmp_path / "trees" / worktree_id


@contextmanager
def running(tmp_path: Path, code_name: str = "repo") -> Iterator[App]:
    """A server with real workspaces holding one trusted code folder and one vault."""
    code_root = tmp_path / code_name
    (code_root / "src" / "pkg").mkdir(parents=True)
    (code_root / "src" / "pkg" / "a.py").write_text("x = 1\n", encoding="utf-8")
    (code_root / ".env").write_text("SYNTHETIC=1\n", encoding="utf-8")
    vault_root = tmp_path / "notes"
    vault_root.mkdir()
    home = tmp_path / "home"
    home.mkdir()
    state = AppState(tmp_path / "data" / "state.json", Prefs())
    spaces = service_at(tmp_path, state.store)
    code_id = trusted(spaces, code_root)
    vault_id = spaces.register_existing(VAULT_COMMAND, str(vault_root))[0].workspace_id
    config = Config(
        vault=vault_root,
        claude_home=home,
        cli=Path("fake"),
        edge=None,
        data_dir=tmp_path / "data",
    )
    manager = SessionManager(
        config=DriverConfig(cli=(), vault=vault_root, env={}),
        state=state,
        claude_home=home,
        make_driver=lambda *_: pytest.fail("no open.code message may start a provider"),
    )
    opened: queue.Queue[str] = queue.Queue()
    app = server.create_app(
        config=config,
        token=TOKEN,
        manager=manager,
        catalog=EmptyCatalog(home, vault_root),
        static_dir=None,
        workspaces=spaces,
        opener=opened.put,
    )
    with TestClient(app, base_url=BASE) as client:
        yield App(client, opened, code_id, vault_id, code_root, state.store, spaces, tmp_path)


def _open(app: App, ws: Any, **fields: Any) -> None:
    ws.send_json(
        {"type": "open.code", "workspace_id": app.code_id, "path": "src/pkg/a.py", **fields}
    )


def _resolved(app: App) -> str:
    return (app.root / "src" / "pkg" / "a.py").resolve().as_posix()


def test_open_code_opens_vscode_at_the_line(tmp_path: Path) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        _open(app, ws, line=12)
        assert app.opened.get(timeout=3) == f"vscode://file/{_resolved(app)}:12"
        _open(app, ws)
        assert app.opened.get(timeout=3) == f"vscode://file/{_resolved(app)}"
        assert app.opened.empty()


def test_open_code_with_an_empty_path_opens_the_root(tmp_path: Path) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        _open(app, ws, path="")
        assert app.opened.get(timeout=3) == f"vscode://file/{app.root.resolve().as_posix()}"
        assert app.opened.empty()


@pytest.mark.parametrize("line", [0, -1, 10_000_000, True, "12", 1.5])
def test_a_bad_line_opens_nothing(tmp_path: Path, line: object) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        _open(app, ws, line=line)
        _open(app, ws, line=9_999_999)  # barrier
        assert app.opened.get(timeout=3) == f"vscode://file/{_resolved(app)}:9999999"
        assert app.opened.empty()


def test_a_refused_target_opens_nothing(tmp_path: Path) -> None:
    (tmp_path / "x").write_text("outside", encoding="utf-8")
    with running(tmp_path) as app, authed(app.client) as ws:
        for path in (".env", "../x", "src/pkg", "src/missing.py"):
            _open(app, ws, path=path)
        _open(app, ws, workspace_id=app.vault_id)
        _open(app, ws, workspace_id=str(uuid.uuid4()))
        _open(app, ws, workspace_id="not-a-uuid")
        _open(app, ws, line=3)  # barrier
        assert app.opened.get(timeout=3) == f"vscode://file/{_resolved(app)}:3"
        assert app.opened.empty()


def test_open_code_without_code_services_opens_nothing(tmp_path: Path) -> None:
    with bare_running(tmp_path) as bare, authed(bare.client) as ws:
        ws.send_json(
            {"type": "open.code", "workspace_id": str(uuid.uuid4()), "path": "a.py", "line": 1}
        )
        ws.send_json({"type": "open.url", "url": "https://good.example"})  # barrier
        assert bare.opened.get(timeout=3) == "https://good.example"
        assert bare.opened.empty()


def test_a_code_route_answers_through_create_app(tmp_path: Path) -> None:
    with running(tmp_path) as app:
        response = app.client.get(f"/api/v2/code/{app.code_id}/tree", headers=BEARER)
        assert response.status_code == 200, response.text


def test_a_vault_read_route_does_not_know_a_code_folder(tmp_path: Path) -> None:
    with running(tmp_path) as app:
        response = app.client.get(f"/api/v2/vaults/{app.code_id}/entries", headers=BEARER)
        assert response.status_code == 404, response.text
        assert response.json()["error"]["code"] == "unknown_workspace"


def test_open_code_escapes_what_a_vscode_url_parses_specially(tmp_path: Path) -> None:
    # VS Code splits the URL at the first "?" or "#" and percent-decodes the path, so a
    # resolved path holding "#", "?" or "%" must reach it escaped.
    with running(tmp_path, "C#proj") as app, authed(app.client) as ws:
        (app.root / "q#frag.txt").write_text("a\n", encoding="utf-8")
        (app.root / "x%41y.txt").write_text("b\n", encoding="utf-8")
        _open(app, ws, path="q#frag.txt", line=3)
        first = app.opened.get(timeout=3)
        _open(app, ws, path="x%41y.txt")
        second = app.opened.get(timeout=3)
    assert first.endswith("C%23proj/q%23frag.txt:3")
    assert second.endswith("C%23proj/x%2541y.txt")
    assert "#" not in first.removeprefix("vscode://file/")
    assert "#" not in second.removeprefix("vscode://file/")


def test_open_code_escapes_a_question_mark_whatever_the_platform(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Resolution is stubbed (no Windows file can hold "?"), so this pins only the escaping."""
    monkeypatch.setattr(
        CodeFiles, "open_target", lambda self, workspace_id, ref: Path("C:/repo/a?b#c%d.txt")
    )
    with running(tmp_path) as app, authed(app.client) as ws:
        _open(app, ws, line=2)
        assert app.opened.get(timeout=3) == "vscode://file/C:/repo/a%3Fb%23c%25d.txt:2"
        assert app.opened.empty()


def test_the_rails_read_for_a_vault_takes_exactly_two_arguments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[tuple[object, ...], dict[str, object]]] = []

    def record(*args: object, **kwargs: object) -> rails.Rails:
        calls.append((args, kwargs))
        return rails.Rails(
            agents=[],
            gates=[],
            routines=[],
            counts=rails.VaultCounts(knowledge=0, sources=0, inbox=0),
            git=rails.GitChip(branch="", head="", committed_at="", dirty=None),
        )

    monkeypatch.setattr(rails, "rails_read", record)
    with running(tmp_path) as app:
        assert app.client.get("/api/rails", headers=BEARER).status_code == 200
    assert len(calls) == 1
    assert len(calls[0][0]) == 2
    assert calls[0][1] == {}


# --- a worktree's folder (`worktree_id`, with an empty path) ---------------------------------


def _open_tree(app: App, ws: Any, worktree_id: str, **fields: Any) -> None:
    ws.send_json(
        {
            "type": "open.code",
            "workspace_id": app.code_id,
            "path": "",
            "worktree_id": worktree_id,
            **fields,
        }
    )


def _tree_url(app: App, worktree_id: str) -> str:
    return f"vscode://file/{app.path(worktree_id).resolve().as_posix()}"


def test_a_ready_worktree_of_the_project_opens_its_folder(tmp_path: Path) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        tree = app.worktree()
        _open_tree(app, ws, tree)
        assert app.opened.get(timeout=3) == _tree_url(app, tree)
        _open(app, ws, path="")  # no worktree: the project's own folder, as before
        assert app.opened.get(timeout=3) == f"vscode://file/{app.root.resolve().as_posix()}"
        assert app.opened.empty()


@pytest.fixture
def gate(monkeypatch: pytest.MonkeyPatch) -> queue.Queue[Path | None]:
    """Each answer of the worktree gate: the socket dispatches messages concurrently, so a
    refusal is proved by its own `None` here, not by a later open arriving first."""
    answers: queue.Queue[Path | None] = queue.Queue()
    real = server._worktree_target  # pyright: ignore[reportPrivateUsage]

    def spy(*args: Any) -> Path | None:
        answer = real(*args)
        answers.put(answer)
        return answer

    monkeypatch.setattr(server, "_worktree_target", spy)
    return answers


def _refused(app: App, ws: Any, gate: queue.Queue[Path | None], send: list[dict[str, Any]]) -> None:
    """Each message reaches the gate and is refused there, and nothing opens."""
    for fields in send:
        ws.send_json({"type": "open.code", "workspace_id": app.code_id, "path": "", **fields})
        assert gate.get(timeout=3) is None, fields
    _open(app, ws, line=4)  # nothing else was opened before this
    assert app.opened.get(timeout=3) == f"vscode://file/{_resolved(app)}:4"
    assert app.opened.empty()


def test_another_projects_worktree_opens_nothing(
    tmp_path: Path, gate: queue.Queue[Path | None]
) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        (tmp_path / "other").mkdir()
        other = trusted(app.spaces, tmp_path / "other")
        theirs = app.worktree(other)
        ours = app.worktree()
        _refused(
            app,
            ws,
            gate,
            [
                {"worktree_id": theirs},
                {"worktree_id": ours, "workspace_id": other},
                {"worktree_id": ours, "workspace_id": app.vault_id},
                {"worktree_id": str(uuid.uuid4())},
            ],
        )


def test_a_worktree_that_is_not_ready_opens_nothing(
    tmp_path: Path, gate: queue.Queue[Path | None]
) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        setting_up = app.worktree(state="creating")
        missing = app.worktree(folder=False)
        removing = app.worktree(state="removing")
        _refused(app, ws, gate, [{"worktree_id": tree} for tree in (setting_up, missing, removing)])


@pytest.mark.parametrize("state", ["bound", "released", "former"])
def test_a_bot_copy_opens_nothing(
    tmp_path: Path, gate: queue.Queue[Path | None], state: str
) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        tree = app.worktree()  # the binding alone refuses it
        app.bot_copy(tree, state)
        _refused(app, ws, gate, [{"worktree_id": tree}])


def test_a_bot_made_tree_without_its_binding_opens_nothing(
    tmp_path: Path, gate: queue.Queue[Path | None]
) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        _refused(app, ws, gate, [{"worktree_id": app.worktree(origin="bot")}])


def test_a_worktree_of_an_untrusted_project_opens_nothing(
    tmp_path: Path, gate: queue.Queue[Path | None]
) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        (tmp_path / "loose").mkdir()
        loose, _ = app.spaces.register_existing(
            str(uuid.uuid4()), str(tmp_path / "loose"), kind="code"
        )
        tree = app.worktree(loose.workspace_id)
        _refused(app, ws, gate, [{"worktree_id": tree, "workspace_id": loose.workspace_id}])


def test_a_worktree_open_names_no_file_inside_it(
    tmp_path: Path, gate: queue.Queue[Path | None]
) -> None:
    with running(tmp_path) as app, authed(app.client) as ws:
        tree = app.worktree()
        (app.path(tree) / "a.py").write_text("x = 1\n", encoding="utf-8")
        other = app.worktree()
        for fields in (
            {"worktree_id": tree, "path": "a.py"},
            {"worktree_id": tree, "path": "../" + tree},
            {"worktree_id": "not-a-uuid"},
            {"worktree_id": tree.upper()},
            {"worktree_id": None},
        ):
            ws.send_json({"type": "open.code", "workspace_id": app.code_id, "path": "", **fields})
        # None of those reaches the gate or the opener: the next open is the first either sees.
        _open_tree(app, ws, other)
        assert gate.get(timeout=3) == app.path(other).resolve()
        assert app.opened.get(timeout=3) == _tree_url(app, other)
        assert gate.empty()
        assert app.opened.empty()
