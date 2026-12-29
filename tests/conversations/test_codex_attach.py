"""Pin Codex admission through the window and the driver's callbacks, wherever attachment lives."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Coroutine
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from starlette.testclient import WebSocketTestSession

from tests.conversations.test_codex_sessions import _client, _mutate, _open, _ready_tree
from tests.profiles.test_profile_launch_api import HANG_GUARD_S, WRITE, Rig, authed, ident, recv
from viki_agent.code import review_copy
from viki_agent.code.projects import ProjectService
from viki_agent.code.session_roots import SessionRoots
from viki_agent.conversations.drafts import DraftService, draft_scope
from viki_agent.domain import Workspace
from viki_agent.drivers.base import PermissionAnswer, StartError
from viki_agent.drivers.codex.driver import CodexDriver, _Turn
from viki_agent.events import SessionStarted, TurnDone, Usage
from viki_agent.storage import StateError
from viki_agent.workspaces import WorkspaceService

STAMP = "2000-01-01T00:00:00.000Z"
CHANGED = "This chat's trusted folders changed. Reopen the chat."
MISSING = (
    "This session's folder can't be found, so it can't start. "
    "Put the folder back where it was, then send again."
)
KEPT = (
    "This session's worktree was removed or isn't available right now, so it can't start. "
    "If cleanup archived it, restore it from its project's Worktrees tab in Projects, "
    "then send again."
)
UNROOTED = "Codex needs this chat's trusted project or worktree."


@pytest.fixture
def launched(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> list[CodexDriver]:
    """Keep the real driver and its scope check, without starting a process."""
    exe = tmp_path / "codex.exe"
    exe.write_bytes(b"")
    exe.chmod(0o755)
    monkeypatch.setenv("VIKI_CODEX_CLI", str(exe))
    built: list[CodexDriver] = []

    async def open_(self: CodexDriver) -> SessionStarted:
        await self._validate_scope()
        built.append(self)
        return SessionStarted(
            model="gpt-example",
            mode=self._mode,
            effort="",
            commands=[],
            agents=[],
            models=[],
            cli_version="0.166.0",
        )

    async def send(self: CodexDriver, text: str, /, *, resolve_skills: bool = True) -> None:
        self._emit(TurnDone(status="success", usage=Usage()))

    async def close(self: CodexDriver) -> None:
        pass

    monkeypatch.setattr(CodexDriver, "alive", property(lambda _self: True))
    monkeypatch.setattr(CodexDriver, "open", open_)
    monkeypatch.setattr(CodexDriver, "send", send)
    monkeypatch.setattr(CodexDriver, "close", close)
    return built


def _send(ws: WebSocketTestSession, opened: dict[str, Any]) -> None:
    assert opened["type"] == "session.synced"
    sent = _mutate(ws, opened, "turn.send", text="Hello")
    assert sent[-1]["data"]["status"] == "applied", sent
    assert not [frame for frame in sent if frame["type"] == "error"]


def _check(ws: WebSocketTestSession, driver: CodexDriver, error: str | None = None) -> None:
    assert driver._check_roots is not None
    if error is None:
        assert ws.portal.call(driver._check_roots) == driver._excluded
        return
    with pytest.raises(StartError) as refused:
        ws.portal.call(driver._check_roots)
    assert refused.value.code == "bad_request"
    assert refused.value.message == error


def _project(rig: Rig, path: Path) -> Workspace:
    path.mkdir()
    row, _ = rig.workspaces.register_existing(ident(), str(path), kind="code")
    return rig.workspaces.set_policy(
        ident(), row.workspace_id, row.policy_revision, "ordinary", rig.parent_markers
    )


def _restore_policy(rig: Rig, project: Workspace) -> None:
    row = rig.workspaces.set_policy(
        ident(), project.workspace_id, project.policy_revision, "existing_readonly", []
    )
    rig.workspaces.set_policy(
        ident(), row.workspace_id, row.policy_revision, "ordinary", rig.parent_markers
    )


def _replace(folder: Path) -> None:
    folder.rename(folder.with_name("previous"))
    folder.mkdir()


def _root(rig: Rig, sid: str, project: Workspace, tree: str | None = None) -> None:
    folder = project.root.display
    if tree is not None:
        row = rig.state.store.get_worktree(tree)
        assert row is not None
        folder = row["path"]
    rig.state.store.put_session_root(
        dict(
            session_id=sid,
            workspace_id=project.workspace_id,
            worktree_id=tree,
            display_root=folder,
            created_at=STAMP,
        )
    )


def _worker(
    rig: Rig, sid: str, mode: str = "ask", *, role: str = "work", tree: str | None = None
) -> str:
    store = rig.state.store
    store.create_provider_session("codex", sid, draft_scope(rig.vault), None, STAMP, mode=mode)
    parent = ident()
    with store._connection(write=True) as connection:
        if tree is not None:
            connection.execute(
                "UPDATE worktrees SET origin='cli', owner_session=? WHERE worktree_id=?",
                (parent, tree),
            )
        connection.execute(
            "INSERT INTO worker_chats (session_id,parent_session,worktree_id,vault_id,"
            "created_at,role) VALUES (?,?,?,?,?,?)",
            (sid, parent, tree, rig.workspace_id, STAMP, role),
        )
    return parent


@pytest.mark.parametrize(
    ("worktree", "change", "error"),
    [
        (False, "same", None),
        (False, "policy", CHANGED),
        (False, "replace", MISSING),
        (False, "unroot", UNROOTED),
        (True, "same", None),
        (True, "policy", CHANGED),
        (True, "replace", CHANGED),
        (True, "unroot", UNROOTED),
        (True, "kept", KEPT),
        (True, "hold", "This Codex chat's worktree is unavailable."),
    ],
)
def test_rooted_chat(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    launched: list[CodexDriver],
    worktree: bool,
    change: str,
    error: str | None,
) -> None:
    rig, sid = Rig(tmp_path), ident()
    project = _project(rig, tmp_path / "project")
    folder = tmp_path / ("tree" if worktree else "project")
    tree = _ready_tree(rig, project.workspace_id, folder) if worktree else None
    _root(rig, sid, project, tree)
    with _client(rig) as client, authed(client) as ws:
        _send(ws, _open(ws, sid, provider="codex"))
        [driver] = launched
        assert (driver._cwd, driver._additional, driver._excluded, driver._mode) == (
            folder,
            (),
            (),
            "full_access",
        )
        if change == "policy":
            _restore_policy(rig, project)
        elif change == "replace":
            _replace(folder)
        elif change == "unroot":
            with rig.state.store._connection(write=True) as connection:
                connection.execute("DELETE FROM session_roots WHERE session_id=?", (sid,))
        elif change == "kept":
            assert tree is not None
            rig.state.store.update_worktree_state(tree, "ready", "kept", STAMP)
        elif change == "hold":
            # The removal starts during fingerprinting, after the earlier root checks.
            places = WorkspaceService.protected_places
            read = False

            def protected(self: WorkspaceService):
                nonlocal read
                result = places(self)
                read = True
                return result

            monkeypatch.setattr(WorkspaceService, "protected_places", protected)
            monkeypatch.setattr(SessionRoots, "blocked", lambda self, key: read and key == tree)
        _check(ws, driver, error)


@pytest.mark.parametrize(
    ("change", "error"),
    [
        ("same", None),
        ("unshare", CHANGED),
        ("policy", CHANGED),
        ("replace", CHANGED),
        ("vault", "This Codex chat's folder is unavailable."),
    ],
)
def test_vault_chat(
    tmp_path: Path, launched: list[CodexDriver], change: str, error: str | None
) -> None:
    rig = Rig(tmp_path)
    folder = tmp_path / "project"
    project = _project(rig, folder)
    rig.settings.patch(ident(), 0, {"chat.workspace_ids": json.dumps([project.workspace_id])})
    with _client(rig) as client, authed(client) as ws:
        _send(ws, _open(ws, ident(), provider="codex"))
        [driver] = launched
        assert (driver._cwd, driver._additional, driver._excluded) == (rig.vault, (folder,), ())
        if change == "unshare":
            rig.settings.patch(ident(), 1, {"chat.workspace_ids": "[]"})
        elif change == "policy":
            _restore_policy(rig, project)
        elif change == "replace":
            _replace(folder)
        elif change == "vault":
            _replace(rig.vault)
        _check(ws, driver, error)


@pytest.mark.parametrize("worker", [False, True])
@pytest.mark.parametrize(
    "mode", ["ask", "auto_review", "full_access", "default", "auto", "plan", "bypassPermissions"]
)
def test_saved_mode(tmp_path: Path, launched: list[CodexDriver], mode: str, worker: bool) -> None:
    rig, sid = Rig(tmp_path), ident()
    if worker:
        _worker(rig, sid, mode)
    else:
        rig.state.store.create_provider_session(
            "codex", sid, draft_scope(rig.vault), None, STAMP, mode=mode
        )
    with _client(rig) as client, authed(client) as ws:
        frame = _open(ws, sid, existing_only=True)
        if worker and mode not in ("ask", "auto_review"):
            assert frame["type"] == "session.open.refused"
            assert frame["data"] == {"reason": "unavailable"}
        else:
            expected = mode if mode in ("ask", "auto_review", "full_access") else "ask"
            assert frame["type"] == "session.synced"
            assert frame["data"] == {
                "provider": "codex",
                "mode": expected,
                "model": None,
                **({"worker": True} if worker else {}),
            }
        assert not launched


@pytest.mark.parametrize("state", ["removed", "missing", "untrusted"])
def test_lost_share_is_omitted_before_launch(
    tmp_path: Path, launched: list[CodexDriver], state: str
) -> None:
    rig = Rig(tmp_path)
    project = _project(rig, tmp_path / "project")
    rig.settings.patch(ident(), 0, {"chat.workspace_ids": json.dumps([project.workspace_id])})
    if state == "removed":
        rig.workspaces.remove(project.workspace_id)
    elif state == "missing":
        (tmp_path / "project").rename(tmp_path / "previous")
    else:
        rig.workspaces.set_policy(
            ident(), project.workspace_id, project.policy_revision, "existing_readonly", []
        )
    with _client(rig) as client, authed(client) as ws:
        _send(ws, _open(ws, ident(), provider="codex"))
        [driver] = launched
        assert (driver._cwd, driver._additional, driver._excluded) == (rig.vault, (), ())
        _check(ws, driver)


@pytest.mark.parametrize(
    ("change", "barred"),
    [
        ("same", []),
        ("new", ["new"]),
        ("creating", ["new"]),
        ("kept", ["ready"]),
        ("replace", ["ready"]),
    ],
)
def test_nested_worktrees_are_pinned_separately_from_shared_folders(
    tmp_path: Path, launched: list[CodexDriver], change: str, barred: list[str]
) -> None:
    rig = Rig(tmp_path)
    project = _project(rig, tmp_path / "project")
    foreign = _project(rig, tmp_path / "foreign")
    rig.settings.patch(ident(), 0, {"chat.workspace_ids": json.dumps([project.workspace_id])})
    service = ProjectService(rig.state.store, rig.workspaces, configured=rig.settings.work_home)
    home, _ = service.place(service.ensure(project.workspace_id))
    tree = _ready_tree(rig, project.workspace_id, home / "ready")
    kept = _ready_tree(rig, project.workspace_id, home / "kept")
    rig.state.store.update_worktree_state(kept, "ready", "kept", STAMP)
    _ready_tree(rig, foreign.workspace_id, home / "foreign")
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, ident(), provider="codex")
        _send(ws, opened)
        [driver] = launched
        assert driver._cwd == rig.vault
        assert driver._additional == (tmp_path / "project", home)
        assert sorted(driver._excluded) == [home / "foreign", home / "kept"]
        _check(ws, driver)
        if change in ("new", "creating"):
            new = _ready_tree(rig, project.workspace_id, home / "new")
            if change == "creating":
                with rig.state.store._connection(write=True) as connection:
                    connection.execute(
                        "UPDATE worktrees SET state='creating' WHERE worktree_id=?", (new,)
                    )
        elif change == "kept":
            rig.state.store.update_worktree_state(tree, "ready", "kept", STAMP)
        elif change == "replace":
            _replace(home / "ready")
        # The running process goes on, and approves nothing in a worktree that is out of bounds
        # now, or is another one than it was.
        assert driver._check_roots is not None
        now = ws.portal.call(driver._check_roots)
        assert set(now) - set(driver._excluded) == {home / name for name in barred}
        assert ws.portal.call(driver._check_roots) == now
        # On the next explicit turn the actor retires a process whose pins changed.
        _send(ws, opened)
        assert len(launched) == (1 if change == "same" else 2)
        _check(ws, launched[-1])


class Working:
    """A vault chat whose Codex is at work, beside the worktrees of a shared project."""

    def __init__(self, tmp_path: Path) -> None:
        self.rig = rig = Rig(tmp_path)
        self.project = _project(rig, tmp_path / "project")
        shared = json.dumps([self.project.workspace_id])
        rig.settings.patch(ident(), 0, {"chat.workspace_ids": shared, "chat.codex_mode": "ask"})
        service = ProjectService(rig.state.store, rig.workspaces, configured=rig.settings.work_home)
        self.home, _ = service.place(service.ensure(self.project.workspace_id))
        self.own = self.tree("own")
        self.other = self.tree("other")

    def tree(self, name: str) -> str:
        return _ready_tree(self.rig, self.project.workspace_id, self.home / name)

    def begin(self, ws: WebSocketTestSession, launched: list[CodexDriver]) -> CodexDriver:
        self.chat = _open(ws, ident(), provider="codex")
        _send(ws, self.chat)
        [driver] = launched
        assert driver._mode == "ask"
        driver._thread_id, driver._turn = "thread", _Turn(id="turn")
        self.call = AsyncMock(return_value={"turnId": "turn"})
        driver._rpc.call = self.call  # type: ignore[method-assign]
        return driver

    def forget(self, tree: str) -> None:
        with self.rig.state.store._connection(write=True) as connection:
            connection.execute("DELETE FROM worktrees WHERE worktree_id=?", (tree,))

    def change(self, what: str, monkeypatch: pytest.MonkeyPatch) -> None:
        store, home = self.rig.state.store, self.home
        if what == "another made":
            self.tree("new")
        elif what == "another removed":
            self.forget(self.other)
            (home / "other").rmdir()
        elif what == "another being removed":
            monkeypatch.setattr(SessionRoots, "blocked", lambda _self, key: key == self.other)
        elif what == "removal begins":
            monkeypatch.setattr(SessionRoots, "blocked", lambda _self, key: key == self.own)
        elif what in ("removing", "kept"):
            store.update_worktree_state(self.own, "ready", what, STAMP)
        elif what == "made anew":  # the same folder on disk, so only the record tells
            self.forget(self.own)
            (home / "own").rename(home / "aside")
            self.tree("own")
            (home / "own").rmdir()
            (home / "aside").rename(home / "own")
        elif what == "gone from the app":
            self.forget(self.own)
        elif what == "folder replaced":
            _replace(home / "own")
        elif what == "unshared":
            self.rig.settings.patch(ident(), 1, {"chat.workspace_ids": "[]"})
        elif what == "policy":
            _restore_policy(self.rig, self.project)
        else:
            assert what == "nothing"


ELSEWHERE = ["nothing", "another made", "another removed", "another being removed"]


@pytest.mark.parametrize("change", [*ELSEWHERE, "removing", "unshared", "policy"])
def test_a_message_joins_the_reply_when_only_a_worktree_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, launched: list[CodexDriver], change: str
) -> None:
    work = Working(tmp_path)
    drafts = DraftService(work.rig.state, work.rig.vault)
    with _client(work.rig) as client, authed(client) as ws:
        driver = work.begin(ws, launched)
        work.change(change, monkeypatch)
        sid = work.chat["session_id"]
        posted = {
            "command_id": ident(),
            "session_id": sid,
            "generation": work.chat["generation"],
            "draft_revision": drafts.save(sid, 0, "Check the dates too").revision,
        }
        assert client.post("/api/v2/commands", headers=WRITE, json=posted).status_code == 202
        frames = []
        while not frames or frames[-1]["type"] != "steer.ended":
            frames.append(recv(ws, HANG_GUARD_S))
        assert [f["data"].get("held") for f in frames if f["type"] == "steer.pending"] == [None]
        if change in ("unshared", "policy"):
            # What it may write in is no longer what it was given: it stops, as before.
            assert frames[-1]["data"]["outcome"] == "dropped"
            while frames[-1]["type"] != "error":
                frames.append(recv(ws, HANG_GUARD_S))
            assert frames[-1]["data"]["message"] == CHANGED
            work.call.assert_not_awaited()
        else:
            assert frames[-1]["data"]["outcome"] == "started"
            assert work.call.await_args is not None
            assert work.call.await_args.args[0] == "turn/steer"
            # The next message still gets a process that starts from the folders as they are now.
            driver._turn = None
            monkeypatch.setattr(SessionRoots, "blocked", lambda _self, _key: False)
            _send(ws, work.chat)
            assert len(launched) == (1 if change in ("nothing", "another being removed") else 2)


@pytest.mark.parametrize(
    ("change", "allowed"),
    [
        *((change, True) for change in ELSEWHERE),
        ("removal begins", False),
        ("removing", False),
        ("kept", False),
        ("made anew", False),
        ("gone from the app", False),
        ("folder replaced", False),
        ("unshared", False),
        ("policy", False),
    ],
)
@pytest.mark.parametrize("when", ["before the card", "card open"])
def test_an_approval_holds_for_the_worktree_it_was_shown_for(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    launched: list[CodexDriver],
    when: str,
    change: str,
    allowed: bool,
) -> None:
    work = Working(tmp_path)
    folder = work.home / "own"
    ids = {"threadId": "thread", "turnId": "turn"}

    async def review(driver: CodexDriver) -> list[str]:
        assert driver._turn is not None
        edit = {"path": str(folder / "a.md"), "kind": {"type": "add"}, "diff": "+a"}
        driver._turn.edits["edit"] = [edit]
        requests: list[tuple[str, dict[str, Any]]] = [
            ("commandExecution", {"itemId": "run", "command": "git log", "cwd": str(folder)}),
            ("fileChange", {"itemId": "edit"}),
        ]
        if when == "before the card":
            work.change(change, monkeypatch)
        replies = []
        for number, (kind, params) in enumerate(requests):
            asked = driver._request(number, f"item/{kind}/requestApproval", {**ids, **params})
            assert callable(asked)
            replies.append(asyncio.ensure_future(cast("Coroutine[Any, Any, Any]", asked())))
        async with asyncio.timeout(HANG_GUARD_S):
            while any(not card.displayed for card in driver._command_approvals.values()):
                await asyncio.sleep(0.01)
            if when == "card open":
                assert len(driver.pending()) == 2
                work.change(change, monkeypatch)
            for card in driver.pending():
                assert driver.respond(card, PermissionAnswer(allow=True))
            decisions = [reply["decision"] for reply in await asyncio.gather(*replies)]
        driver._turn = None
        return decisions

    with _client(work.rig) as client, authed(client) as ws:
        driver = work.begin(ws, launched)
        assert ws.portal.call(review, driver) == ["accept" if allowed else "decline"] * 2


def test_a_removal_that_does_not_happen_leaves_the_worktree_as_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, launched: list[CodexDriver]
) -> None:
    work = Working(tmp_path)
    own = str(work.home / "own")
    with _client(work.rig) as client, authed(client) as ws:
        driver = work.begin(ws, launched)
        work.change("removal begins", monkeypatch)
        assert ws.portal.call(driver._command_in_scope, own) is None
        monkeypatch.setattr(SessionRoots, "blocked", lambda _self, _key: False)
        # In the same reply, and in the next one of the same process: nothing differs any more.
        assert ws.portal.call(driver._command_in_scope, own) is not None
        driver._turn = None
        _send(ws, work.chat)
        assert launched == [driver]
        assert ws.portal.call(driver._command_in_scope, own) is not None


def test_an_open_card_does_not_reach_a_worktree_made_since(
    tmp_path: Path, launched: list[CodexDriver]
) -> None:
    work = Working(tmp_path)
    ids = {"threadId": "thread", "turnId": "turn", "itemId": "edit"}

    async def review(driver: CodexDriver) -> str:
        assert driver._turn is not None
        edit = {"path": str(work.home / "new" / "a.md"), "kind": {"type": "add"}, "diff": "+a"}
        driver._turn.edits["edit"] = [edit]
        asked = driver._request(1, "item/fileChange/requestApproval", ids)
        assert callable(asked)
        reply = asyncio.ensure_future(cast("Coroutine[Any, Any, Any]", asked()))
        async with asyncio.timeout(HANG_GUARD_S):
            while not driver._command_approvals[1].displayed:
                await asyncio.sleep(0.01)
            work.tree("new")
            [card] = driver.pending()
            assert driver.respond(card, PermissionAnswer(allow=True))
            decision = (await reply)["decision"]
        driver._turn = None
        return decision

    with _client(work.rig) as client, authed(client) as ws:
        assert ws.portal.call(review, work.begin(ws, launched)) == "decline"


def test_a_chat_that_starts_during_a_removal_keeps_out_of_that_worktree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, launched: list[CodexDriver]
) -> None:
    """As for one whose row says so already, which does not refuse the start either."""
    work = Working(tmp_path)
    work.change("removal begins", monkeypatch)
    with _client(work.rig) as client, authed(client) as ws:
        driver = work.begin(ws, launched)
        assert driver._excluded == (work.home / "own",)
        assert ws.portal.call(driver._command_in_scope, str(work.home / "own")) is None
        assert ws.portal.call(driver._command_in_scope, str(work.home / "other")) is not None
        driver._turn = None
        # The removal kept it: the next message starts from the folders as they are now.
        monkeypatch.setattr(SessionRoots, "blocked", lambda _self, _key: False)
        _send(ws, work.chat)
        assert len(launched) == 2 and launched[1]._excluded == ()


def test_a_worktree_that_moves_while_the_process_starts_still_stops_the_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, launched: list[CodexDriver]
) -> None:
    work = Working(tmp_path)
    opens = CodexDriver.open

    async def slow(self: CodexDriver) -> SessionStarted:
        await self._validate_scope()
        work.tree("new")
        return await opens(self)

    monkeypatch.setattr(CodexDriver, "open", slow)
    with _client(work.rig) as client, authed(client) as ws:
        frames = _mutate(ws, _open(ws, ident(), provider="codex"), "turn.send", text="Hello")
        [error] = [frame["data"] for frame in frames if frame["type"] == "error"]
        assert error["message"] == CHANGED and not launched


@pytest.mark.parametrize("kind", ["vault", "named", "own_tree", "review"])
def test_handover_folders(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, launched: list[CodexDriver], kind: str
) -> None:
    rig, sid = Rig(tmp_path), ident()
    folder = tmp_path / "project"
    project = _project(rig, folder)
    rig.settings.patch(ident(), 0, {"chat.workspace_ids": json.dumps([project.workspace_id])})
    tree = None
    if kind == "own_tree":
        tree = _ready_tree(rig, project.workspace_id, tmp_path / "tree")
    if kind != "vault":
        _root(rig, sid, project, tree)
    _worker(rig, sid, role="review" if kind == "review" else "work", tree=tree)
    copy = rig.data / "review-runs" / sid

    def make(_git: Any, root: Path, dest: Path, *, base: str | None) -> review_copy.ReviewCopy:
        assert (root, dest) == (folder, copy)
        dest.mkdir(parents=True)
        (dest / review_copy.CHANGES).touch()
        return review_copy.ReviewCopy(base="", state="", made_at=STAMP, files=0, changed=0)

    monkeypatch.setattr(review_copy, "make", make)
    with _client(rig) as client, authed(client) as ws:
        _send(ws, _open(ws, sid, existing_only=True))
        [driver] = launched
        assert driver._worker and driver._reader == (kind == "review")
        assert (
            driver._cwd
            == {"vault": rig.vault, "named": folder, "own_tree": tmp_path / "tree", "review": copy}[
                kind
            ]
        )
        assert driver._additional == ((folder,) if kind == "vault" else ())
        assert driver._excluded == ()
        _check(ws, driver)
        if kind == "review":
            _replace(copy)
            (copy / review_copy.CHANGES).touch()
            _check(ws, driver, CHANGED)
        elif kind == "own_tree":
            with rig.state.store._connection(write=True) as connection:
                connection.execute(
                    "UPDATE worktrees SET owner_session=? WHERE worktree_id=?", (ident(), tree)
                )
            _check(
                ws,
                driver,
                "This worker chat's worktree or vault can't be read, so it can't start. "
                "Check the worktree in Projects, then send again.",
            )
        else:
            rig.settings.patch(ident(), 1, {"chat.workspace_ids": "[]"})
            _check(
                ws,
                driver,
                CHANGED
                if kind == "vault"
                else "The chat that handed over this work can no longer change this folder, "
                "so this chat can't either. Share the project with vault chats again, "
                "then send again.",
            )


def test_handover_inherits_the_asking_chats_additional_projects(
    tmp_path: Path, launched: list[CodexDriver]
) -> None:
    rig, sid = Rig(tmp_path), ident()
    project = _project(rig, tmp_path / "primary")
    extra = _project(rig, tmp_path / "extra")
    rig.state.store.put_session_root(
        {
            "session_id": sid,
            "workspace_id": project.workspace_id,
            "worktree_id": None,
            "display_root": project.root.display,
            "created_at": STAMP,
            "additional_roots": [
                {
                    "workspace_id": extra.workspace_id,
                    "display_root": extra.root.display,
                    "physical_id": extra.root.physical_id,
                }
            ],
        }
    )
    parent = _worker(rig, sid)
    root = rig.state.store.get_session_root(sid)
    assert root is not None
    rig.state.store.put_session_root({**root, "session_id": parent})
    with _client(rig) as client, authed(client) as ws:
        _send(ws, _open(ws, sid, existing_only=True))
        [driver] = launched
        assert (driver._cwd, driver._additional, driver._excluded) == (
            tmp_path / "primary",
            (tmp_path / "extra",),
            (),
        )
        _restore_policy(rig, extra)
        _check(ws, driver, CHANGED)


def test_thread_save_reports_only_a_busy_store_as_retryable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, launched: list[CodexDriver]
) -> None:
    rig, sid, thread = Rig(tmp_path), ident(), ident()
    store = rig.state.store
    with _client(rig) as client, authed(client) as ws:
        _send(ws, _open(ws, sid, provider="codex"))
        [driver] = launched

        def busy(*args: Any, **kwargs: Any) -> None:
            raise StateError("busy")

        with monkeypatch.context() as patch:
            patch.setattr(store, "bind_provider_thread", busy)
            assert ws.portal.call(driver._save_thread, thread) is False
        row = store.provider_session(sid, "codex")
        assert row is not None and row["thread_id"] is None
        assert ws.portal.call(driver._save_thread, thread) is True
        with pytest.raises(StateError) as error:
            ws.portal.call(driver._save_thread, ident())
        assert error.value.code == "conflict"
        row = store.provider_session(sid, "codex")
        assert row is not None and row["thread_id"] == thread
