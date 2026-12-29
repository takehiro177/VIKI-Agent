"""The agent surface's worker chat operations (E3): `chats` start and list, `chats/{id}` read, and
`chats/{id}/send` and `/stop`, over a fake `WorkerChats` that records every call and refuses with
the code a test sets. The service's own rules have their own tests; here: each operation's method,
path, body, reply and journal, the refusal statuses, the caller taken from the grant alone, and a
read that never reaches another chat's worker."""

from __future__ import annotations

import asyncio
import functools
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from tests.app import test_agent_api
from tests.app.test_agent_api import SESSION, Rig, code, ident
from tests.app.test_agent_api_projects import OTHER, FakeWorktrees, tree
from tests.app.test_agent_api_ready import FakeReady
from viki_agent.app.agent_api import _BODIES, COVERS, OPS, agent_routes
from viki_agent.catalog import HistoryPage
from viki_agent.code.worker_chats import WorkerChatRow, WorkerChats, WorkerError, WorkerStart
from viki_agent.drivers import roster
from viki_agent.drivers.codex.record import CODEX
from viki_agent.events import TextDone, UserMessage

CHAT = "44444444-4444-4444-8444-444444444444"
SECOND = "55555555-5555-4555-8555-555555555555"
THEIRS = "66666666-6666-4666-8666-666666666666"
CREATED = "2026-12-07T00:00:00.000Z"
ENDED = "2026-12-07T01:00:00.000Z"


def _off_loop() -> None:
    """A sync service read runs in a worker thread, never on the event loop."""
    with pytest.raises(RuntimeError):
        asyncio.get_running_loop()


class Chats:
    """`WorkerChats`' surface for the agent ops: `stored` its rows by session id, `actors` the
    actors `session` gives, `on_their_way` the ids a message is on its way to,
    `refuse` the error every call raises once set."""

    def __init__(self) -> None:
        self.stored: dict[str, WorkerChatRow] = {}
        self.actors: dict[str, SimpleNamespace] = {}
        self.on_their_way: set[str] = set()
        self.refuse: WorkerError | None = None
        self.calls: list[tuple[Any, ...]] = []

    def _enter(self, *call: Any) -> None:
        self.calls.append(call)
        if self.refuse is not None:
            raise self.refuse

    async def start(self, caller: str, worktree_id: str, message: str) -> WorkerStart:
        self._enter("start", caller, worktree_id, message)
        return WorkerStart(CHAT, worktree_id, "sent")

    async def send(self, caller: str, session_id: str, message: str) -> str:
        self._enter("send", caller, session_id, message)
        return "unknown"

    async def stop(self, caller: str, session_id: str) -> WorkerChatRow:
        self._enter("stop", caller, session_id)
        row = self.stored[session_id]._replace(ended_at=ENDED, ended_by="chat")
        self.stored[session_id] = row
        return row

    def row(self, caller: str, session_id: str) -> WorkerChatRow:
        _off_loop()
        self._enter("row", caller, session_id)
        found = self.stored.get(session_id)
        if found is None or found.parent_session != caller:
            raise WorkerError("unknown_chat")
        return found

    def rows(self, caller: str) -> list[WorkerChatRow]:
        _off_loop()
        self._enter("rows", caller)
        return [row for row in self.stored.values() if row.parent_session == caller]

    def session(self, session_id: str) -> SimpleNamespace | None:
        return self.actors.get(session_id)

    def sending(self, session_id: str) -> bool:
        return session_id in self.on_their_way


def actor(**state: Any) -> SimpleNamespace:
    """A worker's actor with a process and nothing going on, but for `state`."""
    return SimpleNamespace(**{"live": True, "busy": False, "waiting": False, "agents": 0, **state})


class FakeHistory:
    def __init__(self) -> None:
        self.calls: list[str] = []

    async def __call__(self, session_id: str) -> HistoryPage:
        self.calls.append(session_id)
        events = [UserMessage(text="Fix it."), TextDone(block_id="b1", text="Fixed.")]
        return HistoryPage(events=list(events), next_before_uuid=None)


@dataclass
class World:
    rig: Rig
    chats: Chats
    trees: FakeWorktrees
    ready: FakeReady
    history: FakeHistory
    tree_id: str


def world(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    wired: bool = True,
    history: bool = True,
    ready: bool = True,
) -> World:
    """A rig whose chat ops find `Chats` (only when `wired`), a `FakeHistory` (only when
    `history`), and one ready `cli` tree of SESSION's with a `FakeReady` (only when `ready`)."""
    chats, reader, setup = Chats(), FakeHistory(), FakeReady()
    found = tree("fix-1", ident(), owner=SESSION)
    trees = FakeWorktrees([found])
    monkeypatch.setattr(
        test_agent_api,
        "agent_routes",
        functools.partial(
            agent_routes,
            chats=lambda: cast(WorkerChats, chats) if wired else None,
            history=reader if history else None,
        ),
    )
    rig = Rig(tmp_path, worktrees=trees, ready=setup if ready else None)
    return World(rig, chats, trees, setup, reader, found.worktree_id)


@pytest.fixture
def w(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[World]:
    made = world(tmp_path, monkeypatch)
    with made.rig.client:
        yield made


def worker(session_id: str, parent: str, worktree_id: str) -> WorkerChatRow:
    return WorkerChatRow(session_id, parent, worktree_id, ident(), CREATED, None, None, "work")


def view(row: WorkerChatRow, state: str, name: str | None = "fix-1") -> dict[str, Any]:
    return {
        "session_id": row.session_id,
        "worktree_id": row.worktree_id,
        "worktree": name,
        "project": None if name is None else "proj",
        "state": state,
        "ended_by": row.ended_by,
        "created_at": CREATED,
    }


def journal(rig: Rig) -> list[tuple[str, str]]:
    return [(entry["operation"], entry["target"]) for entry in rig.journal()]


def start_body(tree_id: object, **given: Any) -> dict[str, Any]:
    return {"worktree": tree_id, "message": "Fix the failing test.", **given}


def test_the_chat_ops_their_levels_bodies_and_window_routes() -> None:
    chat_ops = {key: level for key, level in OPS.items() if key[1].startswith("chats")}
    assert chat_ops == {
        ("POST", "chats"): "change",
        ("GET", "chats"): "read",
        ("GET", "chats/{id}"): "read",
        ("POST", "chats/{id}/send"): "change",
        ("POST", "chats/{id}/stop"): "change",
    }
    assert {key: COVERS[key] for key in chat_ops} == {
        ("POST", "chats"): frozenset(),
        ("GET", "chats"): frozenset(),
        ("GET", "chats/{id}"): frozenset(),
        ("POST", "chats/{id}/send"): frozenset(),
        ("POST", "chats/{id}/stop"): frozenset(
            {("POST", "/api/v2/decision/workers/{session_id}/stop")}
        ),
    }
    assert {key: keys for key, keys in _BODIES.items() if key in chat_ops} == {
        ("POST", "chats"): frozenset({"worktree", "message"}),
        ("POST", "chats/{id}/send"): frozenset({"message"}),
    }


def test_start_runs_as_the_grants_chat_and_adds_the_trees_setup(w: World) -> None:
    w.ready.states[w.tree_id] = "passed"
    response = w.rig.send("POST", "chats", start_body(w.tree_id))
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "chat": {"session_id": CHAT, "worktree_id": w.tree_id, "delivery": "sent"},
        "setup": "passed",
    }
    assert w.chats.calls == [("start", SESSION, w.tree_id, "Fix the failing test.")]
    assert journal(w.rig) == [("chats.start", CHAT)]


def test_start_says_held_while_the_trees_setup_waits_for_apply(w: World) -> None:
    async def apply() -> dict[str, Any]:
        return {}

    w.rig.changes.hold(
        w.rig.grant.id, SESSION, "worktrees.setup", w.tree_id, "worktree_change", {}, apply
    )
    w.ready.states[w.tree_id] = "passed"
    response = w.rig.send("POST", "chats", start_body(w.tree_id))
    assert response.status_code == 201
    assert response.json()["setup"] == "held"


def test_start_answers_201_when_the_setup_cannot_be_read(w: World) -> None:
    w.ready.failing["state"] = RuntimeError("store down")
    response = w.rig.send("POST", "chats", start_body(w.tree_id))
    assert response.status_code == 201
    assert response.json()["setup"] == "unavailable"
    assert journal(w.rig) == [("chats.start", CHAT)]


def test_start_without_the_setup_service_has_no_setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = world(tmp_path, monkeypatch, ready=False)
    with made.rig.client:
        response = made.rig.send("POST", "chats", start_body(made.tree_id))
    assert response.status_code == 201
    assert response.json() == {
        "chat": {"session_id": CHAT, "worktree_id": made.tree_id, "delivery": "sent"}
    }


def test_list_shows_only_the_callers_workers_with_their_state(w: World) -> None:
    mine = worker(CHAT, SESSION, w.tree_id)
    gone = worker(SECOND, SESSION, ident())
    w.chats.stored.update({CHAT: mine, SECOND: gone, THEIRS: worker(THEIRS, OTHER, ident())})
    w.chats.actors[CHAT] = actor(busy=True)
    response = w.rig.send("GET", "chats")
    assert response.status_code == 200
    assert response.json() == {"chats": [view(mine, "working"), view(gone, "closed", name=None)]}
    assert w.chats.calls == [("rows", SESSION)]
    assert journal(w.rig) == []


def test_a_worker_whose_process_is_starting_reads_working(w: World) -> None:
    row = worker(CHAT, SESSION, w.tree_id)
    w.chats.stored[CHAT] = row
    w.chats.actors[CHAT] = actor(live=False)
    w.chats.on_their_way.add(CHAT)
    assert w.rig.send("GET", "chats").json() == {"chats": [view(row, "working")]}


def test_read_shows_the_row_and_its_newest_messages(w: World) -> None:
    row = worker(CHAT, SESSION, w.tree_id)
    w.chats.stored[CHAT] = row
    w.chats.actors[CHAT] = actor(waiting=True)
    response = w.rig.send("GET", f"chats/{CHAT}")
    assert response.status_code == 200
    assert response.json() == {
        "chat": view(row, "needs_you"),
        "history": {
            "status": "complete",
            "messages": [
                {"role": "user", "text": "Fix it."},
                {"role": "assistant", "text": "Fixed."},
            ],
        },
    }
    assert w.chats.calls == [("row", SESSION, CHAT)]
    assert w.history.calls == [CHAT]
    assert journal(w.rig) == []


def test_a_read_of_another_chats_worker_is_404_and_reads_nothing_of_it(w: World) -> None:
    w.chats.stored[THEIRS] = worker(THEIRS, OTHER, w.tree_id)
    w.chats.actors[THEIRS] = actor(busy=True)
    response = w.rig.send("GET", f"chats/{THEIRS}")
    assert code(response) == (404, "unknown_chat")
    assert THEIRS not in response.text and w.tree_id not in response.text
    assert w.history.calls == []
    # Its parent's own grant reads it, so the 404 above is the caller check, not a missing row.
    theirs = w.rig.grants.issue(OTHER)
    assert theirs is not None
    shown = w.rig.client.get(
        f"/api/agent/{theirs.id}/chats/{THEIRS}",
        headers={"authorization": f"Bearer {theirs.token}"},
    )
    assert shown.status_code == 200 and w.history.calls == [THEIRS]


@pytest.mark.parametrize(
    "target", ["not-an-id", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", "", f"{CHAT}x"]
)
def test_a_malformed_chat_id_names_no_chat(w: World, target: str) -> None:
    w.chats.stored[CHAT] = worker(CHAT, SESSION, w.tree_id)
    for method, operation, body in (
        ("GET", f"chats/{target}", None),
        ("POST", f"chats/{target}/send", {"message": "next"}),
        ("POST", f"chats/{target}/stop", None),
    ):
        assert code(w.rig.send(method, operation, body)) == (404, "unknown_chat"), operation
    assert w.chats.calls == [] and w.history.calls == []
    assert journal(w.rig) == []


def test_send_runs_as_the_grants_chat(w: World) -> None:
    response = w.rig.send("POST", f"chats/{CHAT}/send", {"message": "Now the empty case."})
    assert response.status_code == 200
    assert response.json() == {"chat": {"session_id": CHAT, "delivery": "unknown"}}
    assert w.chats.calls == [("send", SESSION, CHAT, "Now the empty case.")]
    assert journal(w.rig) == [("chats.send", CHAT)]


def test_stop_answers_the_ended_row(w: World) -> None:
    w.chats.stored[CHAT] = worker(CHAT, SESSION, w.tree_id)
    response = w.rig.send("POST", f"chats/{CHAT}/stop")
    assert response.status_code == 200
    assert response.json() == {"chat": view(w.chats.stored[CHAT], "ended")}
    assert response.json()["chat"]["ended_by"] == "chat"
    assert w.chats.calls == [("stop", SESSION, CHAT)]
    assert journal(w.rig) == [("chats.stop", CHAT)]


def test_an_operation_the_table_lacks_is_not_found(w: World) -> None:
    for method, operation in (
        ("POST", f"chats/{CHAT}"),
        ("GET", f"chats/{CHAT}/send"),
        ("POST", f"chats/{CHAT}/delete"),
        ("PATCH", "chats"),
    ):
        assert code(w.rig.send(method, operation, {})) == (404, "not_found"), operation
    assert w.chats.calls == []


STATUS = {
    "not_allowed": 403,
    "not_your_worktree": 403,
    "unknown_chat": 404,
    "invalid_input": 400,
    "unavailable": 503,
    **{
        refused: 409
        for refused in (
            "workers_off",
            "workers_held",
            "worktree_not_ready",
            "vault_unavailable",
            "workers_full",
            "worktree_taken",
            "workers_used_up",
            "not_sent",
            "chat_ended",
            "chat_busy",
            "chat_missing",
            "worker_mode_changed",
            # `SessionRoots.prepare`'s codes, passed through
            "session_exists",
            "trust_required",
            "root_unavailable",
            "bot_copy_root",
        )
    },
}


def calls(tree_id: str) -> list[tuple[str, str, dict[str, Any] | None]]:
    return [
        ("POST", "chats", start_body(tree_id)),
        ("GET", "chats", None),
        ("GET", f"chats/{CHAT}", None),
        ("POST", f"chats/{CHAT}/send", {"message": "next"}),
        ("POST", f"chats/{CHAT}/stop", None),
    ]


@pytest.mark.parametrize(("refused", "status"), sorted(STATUS.items()))
def test_each_refusal_has_its_status_and_changes_nothing(
    w: World, refused: str, status: int
) -> None:
    w.chats.refuse = WorkerError(refused)
    for method, operation, body in calls(w.tree_id):
        response = w.rig.send(method, operation, body)
        assert code(response) == (status, refused), operation
        message = response.json()["error"]["message"]
        assert isinstance(message, str) and message and refused not in message
        assert response.json()["error"].keys() == {"code", "message"}
    assert journal(w.rig) == []
    assert w.history.calls == []


def test_an_agent_that_is_off_is_named_in_the_refusal(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(roster, "CODEX", replace(CODEX, name="Sample"))
    w.chats.refuse = WorkerError("agent_unavailable", agent="codex")
    response = w.rig.send("POST", "chats", start_body(w.tree_id))
    assert code(response) == (409, "agent_unavailable")
    assert response.json()["error"]["message"] == (
        "Sample workers are unavailable. Check Settings › Providers."
    )
    assert journal(w.rig) == []


def test_worker_without_a_launch_branch_explains_the_refusal(w: World) -> None:
    w.chats.refuse = WorkerError("worker_unsupported")
    response = w.rig.send("POST", "chats", start_body(w.tree_id))
    assert code(response) == (409, "worker_unsupported")
    assert response.json()["error"]["message"] == "The selected agent can't start worker chats."
    assert journal(w.rig) == []


def test_chat_ended_names_who_ended_it(w: World) -> None:
    w.chats.refuse = WorkerError("chat_ended", ended_by="owner")
    response = w.rig.send("POST", f"chats/{CHAT}/send", {"message": "next"})
    assert code(response) == (409, "chat_ended")
    assert response.json()["error"]["ended_by"] == "owner"


def test_without_the_service_every_chat_op_is_503(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = world(tmp_path, monkeypatch, wired=False)
    with made.rig.client:
        for method, operation, body in calls(made.tree_id):
            assert code(made.rig.send(method, operation, body)) == (503, "unavailable")
    assert made.chats.calls == [] and made.history.calls == []
    assert made.rig.journal() == []


def test_without_history_a_read_is_503_and_reads_no_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = world(tmp_path, monkeypatch, history=False)
    made.chats.stored[CHAT] = worker(CHAT, SESSION, made.tree_id)
    with made.rig.client:
        assert code(made.rig.send("GET", f"chats/{CHAT}")) == (503, "unavailable")
        assert made.rig.send("GET", "chats").status_code == 200
    assert made.chats.calls == [("rows", SESSION)]


def test_a_body_with_extra_missing_or_mistyped_keys_is_refused(w: World) -> None:
    for operation, body in (
        ("chats", {**start_body(w.tree_id), "session_id": OTHER}),
        ("chats", {**start_body(w.tree_id), "caller": OTHER}),
        ("chats", {"worktree": w.tree_id}),
        ("chats", {"message": "go"}),
        ("chats", {}),
        ("chats", start_body(w.tree_id, message=None)),
        ("chats", start_body(w.tree_id, message=["go"])),
        ("chats", start_body(None)),
        ("chats", start_body(7)),
        ("chats", start_body("not-a-tree")),
        ("chats", start_body(w.tree_id.upper())),
        (f"chats/{CHAT}/send", {"message": "next", "session_id": OTHER}),
        (f"chats/{CHAT}/send", {}),
        (f"chats/{CHAT}/send", {"message": 1}),
        (f"chats/{CHAT}/send", {"message": None}),
    ):
        assert code(w.rig.send("POST", operation, body)) == (400, "invalid_input"), body
    for raw in (b"", b"[]", b"not json", b'{"message": "a", "message": "b"}'):
        response = w.rig.client.post(
            w.rig.path(f"chats/{CHAT}/send"), headers=w.rig.key(), content=raw
        )
        assert code(response) == (400, "invalid_input"), raw
    assert w.chats.calls == []
    assert journal(w.rig) == []


def test_the_caller_is_the_grants_chat_whatever_the_request_says(w: World) -> None:
    theirs = w.rig.grants.issue(OTHER)
    assert theirs is not None
    headers = {"authorization": f"Bearer {theirs.token}"}
    started = w.rig.client.post(
        f"/api/agent/{theirs.id}/chats", headers=headers, json=start_body(w.tree_id)
    )
    assert started.status_code == 201
    sent = w.rig.client.post(
        f"/api/agent/{theirs.id}/chats/{CHAT}/send", headers=headers, json={"message": "m"}
    )
    assert sent.status_code == 200
    # A grant's own id in the path, never another chat's session id, picks the caller.
    w.chats.stored[CHAT] = worker(CHAT, SESSION, w.tree_id)
    assert w.rig.send("POST", f"chats/{CHAT}/stop").status_code == 200
    assert [call[:2] for call in w.chats.calls] == [
        ("start", OTHER),
        ("send", OTHER),
        ("stop", SESSION),
    ]
    assert journal(w.rig) == [("chats.stop", CHAT)]  # the journal is per chat
    assert [entry["operation"] for entry in w.rig.changes.for_session(OTHER)["recent"]] == [
        "chats.send",
        "chats.start",
    ]
