"""`create_app`'s card-run wiring (bot-work-settle): the Bots API's `card-run` action binds a
chat or claims a check or fix run in the store and hands each run that is live after the call to
the app's one `CardRunWatch`, which every chat's envelopes reach through the manager's observer;
a routine run's card waits in that watch for the run's first turn; app start ends live rows
before routine recovery, and shutdown closes the watch. Timing and settling are the watch's own
tests (`test_card_run_watch.py`); these prove the joins."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal, cast

import httpx
import pytest

from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch_api import AUTH, BASE, WRITE, Rig
from viki_agent import server
from viki_agent.automation.kanban import card_key
from viki_agent.automation.tasks import Attempt, TaskRunner
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.messaging.bot_episodes import Episode, EpisodeStore
from viki_agent.messaging.bot_runtime import BotRuntime
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.profiles.profile_launch import ProfileLaunchService
from viki_agent.profiles.service import ProfileService
from viki_agent.session import SessionActor, SessionManager

HANG_GUARD_S = 30.0  # a guard on writes that land in milliseconds, not a work bound
REF = "kanban/card.md"
STAMP = "2026-11-29T00:00:00.000Z"


def _id() -> str:
    return str(uuid.uuid4())


class Stack:
    """The app over the profile-launch `Rig` (one active vault, one profile, so every Bot here
    is that pair), with each Kanban notification, the watch's reconcile, pend and close, routine
    recovery and the Bot runtime's begin recorded in order."""

    def __init__(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, claim_start_s: float | None = None
    ) -> None:
        self.events: list[object] = []
        self.notified: list[str] = []  # each kanban_changed workspace id, in order
        self.changed = asyncio.Event()
        self.watches: list[CardRunWatch] = []
        stack = self

        class Hub(server._VaultHub):
            def kanban_changed(self, workspace_id: str) -> None:
                stack.notified.append(workspace_id)
                stack.changed.set()
                super().kanban_changed(workspace_id)

        class Watch(CardRunWatch):
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                if claim_start_s is not None:
                    kwargs["claim_start_s"] = claim_start_s
                super().__init__(*args, **kwargs)
                stack.watches.append(self)

            def pend(self, session_id: str, workspace_id: str, profile_id: str, ref: str) -> None:
                stack.events.append(("pend", session_id, workspace_id, profile_id, ref))
                super().pend(session_id, workspace_id, profile_id, ref)

            async def reconcile(self) -> None:
                stack.events.append("card runs reconciled")
                await super().reconcile()

            async def close(self) -> None:
                stack.events.append("card runs closed")
                await super().close()

        class Tasks(TaskRunner):
            async def reconcile(self) -> int:
                stack.events.append("routines reconciled")
                return await super().reconcile()

        class Runtime(BotRuntime):
            async def begin_attempt(self, attempt: Attempt, document: dict[str, Any]) -> None:
                stack.events.append(("begin", attempt.attempt_id))
                await super().begin_attempt(attempt, document)

        class Engine(DecisionLoopEngine):
            # Stop all or the plan pause, as the test sets it
            def starts_held(
                self,
                workspace_id: str | None = None,
                bot_id: str | None = None,
                *,
                probe: bool = False,
                plan: bool = True,
                reading: Any = None,
            ) -> bool:
                stack.asked.append((workspace_id, bot_id))
                return stack.held

        class Launches(ProfileLaunchService):
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                super().__init__(*args, **kwargs)
                stack.launches = self

        monkeypatch.setattr(server, "_VaultHub", Hub)
        monkeypatch.setattr(server, "DecisionLoopEngine", Engine)
        monkeypatch.setattr(server, "ProfileLaunchService", Launches)
        self.asked: list[tuple[str | None, str | None]] = []
        self.launches: ProfileLaunchService
        # Decision's hold on automatic starts; off here, since a fresh app has no plan reading.
        self.held = False
        # Added when absent, so an app that never builds a watch fails an assertion, not setup.
        monkeypatch.setattr(server, "CardRunWatch", Watch, raising=False)
        monkeypatch.setattr(server, "TaskRunner", Tasks)
        monkeypatch.setattr(server, "BotRuntime", Runtime)
        self.rig = Rig(tmp_path)
        self.store = self.rig.state.store
        self.manager: SessionManager
        self.app: Any
        self.client: httpx.AsyncClient

    @contextlib.asynccontextmanager
    async def serving(self) -> AsyncIterator[None]:
        """One launch of the app over the rig's store, its lifespan included."""
        self.manager = self.rig.manager()
        app = self.app = self.rig.app(self.manager)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as client,
        ):
            self.client = client
            yield

    async def create(
        self, *, verifier: bool = False, profile_id: str | None = None
    ) -> dict[str, Any]:
        if verifier:
            profile_id = _id()
            value = document()
            value["identity"]["name"] = "Verifier"
            ProfileService(self.store).create(profile_id, _id(), value)
        response = await self.client.post(
            "/api/v2/bots",
            headers=WRITE,
            json={
                "bot_id": _id(),
                "profile_id": profile_id or self.rig.profile_id,
                "workspace_id": self.rig.workspace_id,
                "expected_profile_revision": 1,
            },
        )
        assert response.status_code == 201, response.text
        return response.json()["bot"]

    def chat(self, thread_id: str | None = None, *, session_id: str | None = None) -> str:
        """A chat bound to the rig's profile and vault; with `thread_id`, a member of that
        stored Bot thread."""
        session_id = session_id or _id()
        with self.store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO session_profile_bindings (session_id,command_id,request_hash,"
                "profile_id,profile_revision,workspace_id,workspace_revision,policy,"
                "policy_revision,settings_revision,runtime,capability_key,launch_spec_hash,"
                "created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    session_id,
                    _id(),
                    "0" * 64,
                    self.rig.profile_id,
                    1,
                    self.rig.workspace_id,
                    1,
                    "ordinary",
                    1,
                    0,
                    "claude",
                    "a" * 64,
                    "1" * 64,
                    STAMP,
                ),
            )
            if thread_id is not None:
                connection.execute(
                    "INSERT INTO bot_threads VALUES (?,?,?,?,?,?,?,?)",
                    (thread_id, self.rig.workspace_id, 1, b"x", 1, "a" * 64, STAMP, STAMP),
                )
                connection.execute(
                    "INSERT INTO bot_thread_sessions VALUES (?,?)", (thread_id, session_id)
                )
        return session_id

    def approve(self, ref: str = REF) -> None:
        wid = self.rig.workspace_id
        with self.store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO card_approvals VALUES (?,?,?)", (wid, card_key(wid, ref), STAMP)
            )

    async def card_run(self, bot: dict[str, Any], **body: Any) -> httpx.Response:
        return await self.client.post(
            f"/api/v2/bots/{bot['bot_id']}/card-run",
            headers=WRITE,
            json={"ref": REF, "kind": "task", "thread_id": None, "review_key": None, **body},
        )

    def observe(self, session_id: str, *kinds: str) -> None:
        """Report each of `kinds` as an envelope of `session_id`'s chat, in order, through the
        manager's one observer, as that chat's actor would."""
        observer = self.manager._observer
        assert observer is not None
        actor = cast(
            SessionActor, SimpleNamespace(session_id=session_id, generation="g", closed=False)
        )
        for seq, kind in enumerate(kinds, 1):
            observer(
                actor,
                {
                    "v": 2,
                    "type": kind,
                    "session_id": session_id,
                    "generation": "g",
                    "request_id": "",
                    "seq": seq,
                    "data": {},
                },
            )

    async def notifies(self, count: int) -> None:
        """Wait for the count-th Kanban notification; the guard only catches a hang."""
        async with asyncio.timeout(HANG_GUARD_S):
            while len(self.notified) < count:
                self.changed.clear()
                await self.changed.wait()

    async def finish(self, session_id: str) -> None:
        """One whole turn of `session_id`'s chat, then the end it writes for a task-like run."""
        count = len(self.notified)
        self.observe(session_id, "turn.started", "turn.done")
        await self.notifies(count + 1)

    def run(self, run_id: str) -> tuple[Any, ...]:
        """The row's kind, state and whether it has no end."""
        with self.store._connection() as connection:
            row = connection.execute(
                "SELECT kind,state,ended_at IS NULL FROM card_runs WHERE run_id=?", (run_id,)
            ).fetchone()
        assert row is not None
        return tuple(row)

    def kinds(self) -> list[str]:
        """Every `card_runs` row's kind, oldest first."""
        with self.store._connection() as connection:
            rows = connection.execute("SELECT kind FROM card_runs ORDER BY rowid").fetchall()
        return [row[0] for row in rows]


def _code(response: httpx.Response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


@pytest.mark.parametrize("kind", ["check", "fix"])
async def test_vault_reviews_wait_for_the_owners_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        bot = await stack.create()
        stack.approve("kanban/other.md")
        key = "a" * 64
        if kind == "fix":
            with stack.store._connection(write=True) as connection:
                wid = stack.rig.workspace_id
                connection.execute(
                    "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,card_key,ref,"
                    "kind,review_key,state,started_at,ended_at) "
                    "VALUES (?,?,?,?,?,?,'check',?,'ended',?,?)",
                    (_id(), wid, bot["bot_id"], _id(), card_key(wid, REF), REF, key, STAMP, STAMP),
                )
        before = stack.kinds()
        session_id = _id()
        refused = await stack.card_run(bot, session_id=session_id, kind=kind, review_key=key)
        assert refused.status_code == 409, refused.text
        assert _code(refused) == (409, "auto_unapproved")
        assert stack.kinds() == before and stack.notified == []
        stack.approve()
        accepted = await stack.card_run(bot, session_id=session_id, kind=kind, review_key=key)
        assert accepted.status_code == 201, accepted.text
        assert stack.run(accepted.json()["run_id"]) == (kind, "live", 1)


@pytest.mark.parametrize("reset", [False, True])
@pytest.mark.parametrize("outcome", [None, "error", "cancelled"])
async def test_replacement_verifier_can_finish_an_unanswered_review_once(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    reset: bool,
    outcome: Literal["error", "cancelled"] | None,
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    worker_profile = stack.rig.profile_id
    profile = document()
    profile["identity"]["name"] = "Verifier"
    stack.rig.profile_id = _id()
    ProfileService(stack.store).create(stack.rig.profile_id, _id(), profile)
    handoff = "- 2026-11-29 · research · review · ready"
    earlier = "- 2026-11-28 · writer · working · draft"
    key = hashlib.sha256(f"{handoff}\n{earlier}".encode()).hexdigest()
    source = (
        f"---\nstatus: review\n---\n## Handoff\n  {handoff}  \n"
        f"- 2026-11-28 · verifier · review · wait\n- Note\n{earlier}\n## Check\n"
    )
    path = stack.rig.vault / REF
    path.parent.mkdir()
    path.write_text(source, encoding="utf-8")
    async with stack.serving():
        bot = await stack.create()
        stack.approve()
        sid = _id()
        response = await stack.card_run(bot, session_id=sid, kind="check", review_key=key)
        assert response.status_code == 201
        old_run = response.json()["run_id"]
        if outcome is not None:
            stack.chat(session_id=sid)
            await stack.finish(sid)
            EpisodeStore(stack.store).record(
                Episode(
                    _id(),
                    stack.rig.workspace_id,
                    bot["bot_id"],
                    sid,
                    "task",
                    STAMP,
                    STAMP,
                    outcome,
                    False,
                    0,
                    (),
                    False,
                )
            )
        if reset:
            removed = await stack.client.post(
                "/api/v2/bots/reset", headers=WRITE, json={"workspace_id": stack.rig.workspace_id}
            )
        else:
            removed = await stack.client.request(
                "DELETE",
                f"/api/v2/bots/{bot['bot_id']}",
                headers=WRITE,
                json={"expected_state_revision": bot["state_revision"]},
            )
        assert removed.status_code == 200
        assert stack.run(old_run) == ("check", "ended", 0)
        replacement = await stack.create()

        async def claim(session: str) -> httpx.Response:
            return await stack.card_run(
                replacement, session_id=session, kind="check", review_key=key
            )

        if outcome == "cancelled":
            assert _code(await claim(_id())) == (409, "checked")
            assert stack.kinds() == ["check"]
            return
        worker = await stack.create(profile_id=worker_profile)
        wrong_seat = await stack.card_run(worker, session_id=_id(), kind="check", review_key=key)
        assert _code(wrong_seat) == (409, "checked")
        assert _code(await claim(sid)) == (400, "invalid_input")
        for changed in (
            source + "Verdict: PASS\n",
            source + "Verdict: FAIL\n",
            source.replace("ready", "different"),
            source.replace("status: review", "status: done"),
        ):
            path.write_text(changed, encoding="utf-8")
            assert _code(await claim(_id())) == (409, "checked")
        path.write_text(source, encoding="utf-8")
        with stack.store._connection(write=True) as connection:
            connection.execute("DELETE FROM card_approvals")
        assert _code(await claim(_id())) == (409, "auto_unapproved")
        with stack.store._connection() as connection:
            assert connection.execute("SELECT run_id,review_key FROM card_runs").fetchall() == [
                (old_run, key)
            ]
        stack.approve()
        with stack.store._connection(write=True) as connection:
            verdict = connection.execute("SELECT verdict FROM card_runs").fetchone()
            connection.execute("UPDATE card_runs SET verdict='PROVEN'")
        assert _code(await claim(_id())) == (409, "checked")  # the server's record is an answer
        with stack.store._connection(write=True) as connection:
            connection.execute("UPDATE card_runs SET verdict=?", verdict)
        session = _id()
        fresh = await claim(session)
        assert fresh.status_code == 201, fresh.text
        assert (await claim(session)).json() == {"run_id": fresh.json()["run_id"], "replayed": True}
        assert _code(await claim(_id())) == (409, "card_held")
        await stack.finish(session)
        assert _code(await claim(_id())) == (409, "checked")
        assert stack.run(old_run) == ("check", "ended", 0)
        assert stack.kinds() == ["check", "check"]
        fixed = await stack.card_run(worker, session_id=_id(), kind="fix", review_key=key)
        assert fixed.status_code == 201


async def test_check_and_fix_claims_wait_out_decisions_hold_and_claim_once_it_lifts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        bot = await stack.create()
        stack.approve()
        verifier = _id()

        async def claim(kind: str, session_id: str) -> httpx.Response:
            return await stack.card_run(bot, session_id=session_id, kind=kind, review_key="a" * 64)

        # Stop all or the plan pause: the Verifier launcher's claim writes, notes and watches
        # nothing, and the launcher retries it later.
        stack.held = True
        assert _code(await claim("check", verifier)) == (409, "auto_held")
        assert stack.asked[-1] == (None, bot["bot_id"])  # the Bot's own account decides
        assert stack.kinds() == [] and stack.notified == []
        stack.held = False
        claimed = await claim("check", verifier)
        assert claimed.status_code == 201, claimed.text
        assert stack.run(claimed.json()["run_id"]) == ("check", "live", 1)
        await stack.finish(verifier)
        count = len(stack.notified)
        stack.held = True
        fixer = _id()
        assert _code(await claim("fix", fixer)) == (409, "auto_held")
        assert stack.kinds() == ["check"] and len(stack.notified) == count
        stack.held = False
        fixed = await claim("fix", fixer)
        assert fixed.status_code == 201, fixed.text
        assert stack.run(fixed.json()["run_id"]) == ("fix", "live", 1)


async def test_the_app_tells_from_the_catalog_whether_a_transcript_is_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    held = _id()
    monkeypatch.setattr(
        server.Catalog, "has_transcript_for_cleanup", lambda _self, session_id: session_id == held
    )
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        assert not stack.launches.transcript_gone(held)
        assert stack.launches.transcript_gone(_id())


async def test_thread_and_task_binds_attach_while_decision_holds_starts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        bot = await stack.create()
        thread_id = _id()
        member = stack.chat(thread_id)
        stack.held = True
        threaded = await stack.card_run(bot, session_id=member, kind="thread", thread_id=thread_id)
        assert threaded.status_code == 201, threaded.text
        tasked = await stack.card_run(bot, session_id=stack.chat(), ref="kanban/other.md")
        assert tasked.status_code == 201, tasked.text
        assert stack.kinds() == ["thread", "task"]
        assert stack.notified == [bot["workspace_id"]] * 2


async def test_binds_answer_then_replay_refuse_by_code_and_a_task_run_ends_after_its_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        bot = await stack.create()
        task, thread_id = stack.chat(), _id()
        member = stack.chat(thread_id)
        bound = await stack.card_run(bot, session_id=task)
        assert bound.status_code == 201, bound.text
        run_id = bound.json()["run_id"]
        assert bound.json() == {"run_id": run_id, "replayed": False}
        assert stack.run(run_id) == ("task", "live", 1)
        assert stack.notified == [bot["workspace_id"]]
        replayed = await stack.card_run(bot, session_id=task)
        assert replayed.status_code == 200
        assert replayed.json() == {"run_id": run_id, "replayed": True}
        threaded = await stack.card_run(
            bot, session_id=member, ref="kanban/other.md", kind="thread", thread_id=thread_id
        )
        assert threaded.status_code == 201, threaded.text
        assert len(stack.notified) == 2
        refusals = [
            await stack.card_run(bot, session_id=bot["chat_session_id"]),
            await stack.card_run(bot, session_id=stack.chat(), ref="kanban/other.md"),
            await stack.card_run({"bot_id": _id()}, session_id=stack.chat()),
            await stack.card_run(bot, session_id=stack.chat(), review_key="a" * 64),
            await stack.card_run(bot, session_id=stack.chat(), kind="routine"),
        ]
        assert [_code(response) for response in refusals] == [
            (409, "main_chat"),
            (409, "card_held"),
            (404, "not_found"),
            (400, "invalid_input"),
            (400, "invalid_input"),
        ]
        roster = await stack.client.get("/api/v2/bots", headers=AUTH)
        runs = roster.json()["bots"][0]["card_runs"]
        assert sorted((run["ref"], run["kind"], run["state"]) for run in runs) == [
            (REF, "task", "live"),
            ("kanban/other.md", "thread", "live"),
        ]
        await stack.finish(task)
        assert stack.run(run_id) == ("task", "ended", 0)
        assert stack.notified == [bot["workspace_id"]] * 3


async def test_a_chat_bound_again_after_a_restart_is_watched_again_unless_its_card_is_held(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        bot = await stack.create()
        resumed, held = stack.chat(), stack.chat()
        first = (await stack.card_run(bot, session_id=resumed)).json()["run_id"]
        other = (await stack.card_run(bot, session_id=held, ref="kanban/held.md")).json()["run_id"]
    assert stack.events[-1] == "card runs closed"
    async with stack.serving():
        assert stack.run(first) == stack.run(other) == ("task", "ended", 0)
        count = len(stack.notified)
        again = await stack.card_run(bot, session_id=resumed)
        assert again.status_code == 200 and again.json() == {"run_id": first, "replayed": True}
        assert stack.run(first) == ("task", "live", 1)
        assert len(stack.notified) == count + 1
        taken = await stack.card_run(bot, session_id=stack.chat(), ref="kanban/held.md")
        assert taken.status_code == 201, taken.text
        refused = await stack.card_run(bot, session_id=held, ref="kanban/held.md")
        assert _code(refused) == (409, "card_held")
        assert stack.run(other) == ("task", "ended", 0)
        await stack.finish(resumed)
        assert stack.run(first) == ("task", "ended", 0)
    assert len(stack.watches) == 2


def _claim_timer(watch: CardRunWatch, session_id: str) -> asyncio.TimerHandle | None:
    """The watch's claim-start timer on `session_id`'s run, if one is armed."""
    run = watch._sessions[session_id].run
    assert run is not None
    return run.timer


async def test_a_fresh_task_bind_is_watched_as_claimed_and_a_replayed_one_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    idle = stack.chat()
    async with stack.serving():
        bot = await stack.create()
        task, claimed, thread_id = stack.chat(), _id(), _id()
        member = stack.chat(thread_id)
        assert (await stack.card_run(bot, session_id=task)).status_code == 201
        assert (await stack.card_run(bot, session_id=idle, ref="kanban/idle.md")).status_code == 201
        threaded = await stack.card_run(
            bot, session_id=member, ref="kanban/other.md", kind="thread", thread_id=thread_id
        )
        assert threaded.status_code == 201, threaded.text
        stack.approve("kanban/third.md")
        checked = await stack.card_run(
            bot, session_id=claimed, ref="kanban/third.md", kind="check", review_key="a" * 64
        )
        assert checked.status_code == 201, checked.text
        watch = stack.watches[0]
        # A fresh task bind is on the claim-start timer, as a check claim is; a thread bind is not.
        assert _claim_timer(watch, task) is not None
        assert _claim_timer(watch, claimed) is not None
        assert _claim_timer(watch, member) is None
        # A turn in time cancels the timer, and the run lives on until that turn ends.
        timer = _claim_timer(watch, task)
        stack.observe(task, "turn.started")
        assert timer is not None and timer.cancelled()
        assert stack.run(_run_id(stack, task)) == ("task", "live", 1)
        count = len(stack.notified)
        stack.observe(task, "turn.done")
        await stack.notifies(count + 1)
        assert stack.run(_run_id(stack, task)) == ("task", "ended", 0)
    async with stack.serving():
        # A bind replayed after a restart reopens its row, but nothing is armed for it.
        again = await stack.card_run(bot, session_id=idle, ref="kanban/idle.md")
        assert again.status_code == 200 and again.json()["replayed"] is True
        assert stack.run(again.json()["run_id"]) == ("task", "live", 1)
        assert _claim_timer(stack.watches[1], idle) is None


def _run_id(stack: Stack, session_id: str) -> str:
    with stack.store._connection() as connection:
        row = connection.execute(
            "SELECT run_id FROM card_runs WHERE session_id=?", (session_id,)
        ).fetchone()
    return str(row[0])


async def test_a_fresh_task_bind_whose_session_starts_no_turn_ends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch, claim_start_s=0.01)
    async with stack.serving():
        bot = await stack.create()
        bound = await stack.card_run(bot, session_id=stack.chat())
        assert bound.status_code == 201, bound.text
        await stack.notifies(2)  # tracked, then ended: its chat never started a turn
        assert stack.run(bound.json()["run_id"]) == ("task", "ended", 0)


async def test_claims_check_then_send_back_until_the_card_is_capped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        author = await stack.create()
        bot = await stack.create(verifier=True)
        stack.approve()

        async def claim(kind: str, key: str) -> tuple[httpx.Response, str]:
            session_id = _id()
            target = author if kind == "fix" else bot
            response = await stack.card_run(
                target, session_id=session_id, kind=kind, review_key=key
            )
            return response, session_id

        first, session_id = await claim("check", "a" * 64)
        assert first.status_code == 201, first.text
        run_id = first.json()["run_id"]
        count = len(stack.notified)
        again = await stack.card_run(bot, session_id=session_id, kind="check", review_key="a" * 64)
        assert again.status_code == 200 and again.json() == {"run_id": run_id, "replayed": True}
        assert len(stack.notified) == count
        assert _code((await claim("check", "b" * 64))[0]) == (409, "card_held")
        await stack.finish(session_id)
        assert stack.run(run_id) == ("check", "ended", 0)
        assert _code((await claim("check", "a" * 64))[0]) == (409, "checked")
        used = await stack.card_run(bot, session_id=stack.chat(), kind="check", review_key="d" * 64)
        threaded = await stack.card_run(
            bot, session_id=_id(), kind="check", thread_id=_id(), review_key="d" * 64
        )
        assert [_code(used), _code(threaded)] == [(400, "invalid_input")] * 2
        for key in ("a" * 64, "b" * 64, "c" * 64):
            if key != "a" * 64:
                check, session_id = await claim("check", key)
                assert check.status_code == 201, check.text
                await stack.finish(session_id)
            fix, session_id = await claim("fix", key)
            if key == "c" * 64:
                assert _code(fix) == (409, "capped")
            else:
                assert fix.status_code == 201, fix.text
                assert stack.run(fix.json()["run_id"]) == ("fix", "live", 1)
                await stack.finish(session_id)
        roster = await stack.client.get("/api/v2/bots", headers=AUTH)
        seats = {entry["bot_id"]: entry for entry in roster.json()["bots"]}
        runs = seats[bot["bot_id"]]["card_runs"]
        assert runs[0]["verdict"] == "NOT PROVEN"
        assert seats[author["bot_id"]]["card_runs"][0]["kind"] == "fix"
        assert [(run["ref"], run["kind"], run["review_key"], run["fixes"]) for run in runs] == [
            (REF, "check", "c" * 64, 2)
        ]


async def test_app_start_ends_live_card_runs_before_routine_recovery_and_shutdown_closes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    run_id = _id()
    with stack.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                run_id,
                stack.rig.workspace_id,
                _id(),
                _id(),
                None,
                card_key(stack.rig.workspace_id, REF),
                REF,
                "task",
                None,
                "live",
                STAMP,
                None,
            ),
        )
    async with stack.serving():
        assert stack.events == ["card runs reconciled", "routines reconciled"]
        assert stack.run(run_id) == ("task", "ended", 0)
        assert stack.notified == [stack.rig.workspace_id]
    assert stack.events[-1] == "card runs closed" and len(stack.watches) == 1


async def test_a_routine_run_bound_to_a_card_waits_in_the_watch_for_its_first_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    async with stack.serving():
        bot = await stack.create()
        begin = stack.app.state.routine_tasks.begin_attempt
        document = {"profile_id": stack.rig.profile_id, "workspace_id": stack.rig.workspace_id}
        unbound = Attempt(_id(), _id(), _id(), 1, "manual", _id())
        bound = Attempt(_id(), _id(), _id(), 1, "schedule", _id(), REF)
        stack.events.clear()
        await begin(unbound, document)
        await begin(bound, document)
        assert stack.events == [
            ("begin", unbound.attempt_id),
            ("pend", bound.session_id, stack.rig.workspace_id, stack.rig.profile_id, REF),
            ("begin", bound.attempt_id),
        ]
        count = len(stack.notified)
        stack.observe(bound.session_id, "turn.started")
        await stack.notifies(count + 1)
        roster = await stack.client.get("/api/v2/bots", headers=AUTH)
        runs = roster.json()["bots"][0]["card_runs"]
        assert [(run["ref"], run["kind"], run["state"]) for run in runs] == [
            (REF, "routine", "live")
        ]
        assert roster.json()["bots"][0]["bot_id"] == bot["bot_id"]
        stack.observe(bound.session_id, "turn.done")
        await stack.notifies(count + 2)
        roster = await stack.client.get("/api/v2/bots", headers=AUTH)
        assert roster.json()["bots"][0]["card_runs"][0]["state"] == "ended"
