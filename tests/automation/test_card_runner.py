"""Exercise the app's real claim, launch, draft, outbox and proof watch without a browser."""

from __future__ import annotations

import asyncio
import functools
import json
import os
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

from tests.messaging.test_card_run_wiring import HANG_GUARD_S, Stack
from tests.messaging.test_card_runs import _seed
from tests.profiles import test_profile_launch_api
from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch_api import AUTH, WRITE, FakeDriver
from viki_agent import server, storage
from viki_agent.automation import card_runner
from viki_agent.automation.card_body import handoff_key_text, proof_key
from viki_agent.automation.card_dispatch import digest
from viki_agent.automation.card_runner import CardRunner
from viki_agent.automation.kanban import card_key
from viki_agent.automation.routines import stamp
from viki_agent.conversations.commands import CommandInput, CommandRecord
from viki_agent.events import ToolDone, ToolRow, ToolStarted, TurnDone, TurnStatus, Usage
from viki_agent.messaging import card_runs
from viki_agent.messaging.bot_episodes import Episode, EpisodeStore
from viki_agent.messaging.bot_team import SEATS
from viki_agent.profiles.service import ProfileService
from viki_agent.turn_input import TurnInput
from viki_agent.window import WindowManager


@pytest.fixture(autouse=True)
def _patient_store(monkeypatch: pytest.MonkeyPatch) -> None:
    """The app writes the store from its own threads while these tests read and write it on the
    event loop, where the store hardly waits. A loaded machine can hold the write lock for
    longer, which no test here is about."""
    monkeypatch.setattr(storage, "BUSY_TIMEOUT_S", HANG_GUARD_S)


def ident() -> str:
    return str(uuid.uuid4())


def body(status: str, handoff: str = "", check: str = "") -> str:
    return f"""---
type: card
status: {status}
tags: [owner/writer]
---
# Release note
## Request
Write a release note.
## Done when
- [ ] Explains the change
  see: note.md
## Handoff
{handoff}
## Check
{check}
"""


@pytest.mark.parametrize(
    ("manual", "stop"),
    [
        (False, ""),
        (True, ""),
        (False, "cancelled"),
        (False, "requested"),
        (False, "cancel_card"),
        (False, "reassign"),
        (False, "manual_vault"),
        (False, "reopened"),
        (False, "lookup"),
    ],
)
async def test_card_loop_without_window(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, manual: bool, stop: str
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    windows = WindowManager(
        spawn=AsyncMock(), argv=lambda: [], cwd=tmp_path, env={}, on_last_closed=AsyncMock()
    )
    monkeypatch.setattr(windows, "start", AsyncMock())
    monkeypatch.setattr(
        test_profile_launch_api, "create_app", functools.partial(server.create_app, windows=windows)
    )
    assert windows.count == 0
    with stack.store._connection(write=True) as db:
        db.execute(
            "UPDATE workspaces SET policy='protected' WHERE workspace_id=?",
            (stack.rig.workspace_id,),
        )
    runners: list[CardRunner] = []
    sent: asyncio.Queue[tuple[FakeDriver, str]] = asyncio.Queue()

    class ManualClockRunner(CardRunner):
        def start(self) -> None:
            runners.append(self)

    async def send(driver: FakeDriver, text: str) -> None:
        driver.catalog.transcripts.add(driver.launch.session_id)
        sent.put_nowait((driver, text))

    monkeypatch.setattr(server, "CardRunner", ManualClockRunner)
    monkeypatch.setattr(FakeDriver, "send", send)
    async with stack.serving():
        [runner] = runners
        vault = stack.rig.workspace_id
        profile = ident()
        value = document()
        value["identity"]["name"] = "Writer"
        ProfileService(stack.store).create(profile, ident(), value)
        response = await stack.client.post(
            "/api/v2/bots",
            headers=WRITE,
            json={
                "bot_id": ident(),
                "profile_id": profile,
                "workspace_id": vault,
                "expected_profile_revision": 1,
            },
        )
        assert response.status_code == 201, response.text
        chat_id = response.json()["bot"]["chat_session_id"]
        verifier = await stack.create(verifier=True)
        assert (await stack.client.get("/api/v2/bots", headers=AUTH)).json()["card_runner"]
        card = stack.rig.vault / "kanban" / "Release note.md"
        card.parent.mkdir(exist_ok=True)
        card.write_text(body("todo"), encoding="utf8")
        author = "- 2026-12-20 · writer · review · note.md · check · none"
        failed = "1. NOT PROVEN (scope_miss) · opened note · lacks outcome\nVerdict: NOT PROVEN"
        passed = "1. PROVEN · opened note · explains outcome\nVerdict: PROVEN"
        closure = "- 2026-12-20 · verifier · done · this card · proven"
        fix = author.replace("note.md", "revised.md") + "\n" + author
        # A card a chat or a Bot wrote waits for the owner's first Start.
        await runner.tick()
        assert sent.empty() and await asyncio.to_thread(runner.plans, vault) == []
        stack.approve("kanban/Release note.md")
        stack.approve("kanban/Earlier.md")
        stack.held = True
        await runner.tick()
        assert sent.empty()
        stack.held = False
        # The first probe must survive a claim whose launch never even bound a profile.
        with monkeypatch.context() as patch:
            patch.setattr(runner, "prepare", AsyncMock(return_value={"launchable": False}))
            await runner.tick()
            assert not runner.probed
            with stack.store._connection() as db:
                assert not db.execute("SELECT 1 FROM card_runs").fetchall()

        def set_manual_vault() -> None:
            runner.settings.patch(
                ident(),
                runner.settings.read().document.revision,
                {"bots.manual_vaults": json.dumps([vault])},
            )

        if stop in ("cancel_card", "reassign", "manual_vault"):
            lookup = runner.commands.service.lookup
            seen: list[str] = []

            def change(value: CommandInput) -> CommandRecord | None:
                if not seen:
                    seen.append(value.command_id)
                    if stop == "manual_vault":
                        set_manual_vault()
                    elif stop == "cancel_card":
                        card.write_text(body("cancelled"), encoding="utf8")
                    else:
                        card.write_text(
                            body("todo").replace("owner/writer", "owner/desk"), encoding="utf8"
                        )
                return lookup(value)

            monkeypatch.setattr(runner.commands.service, "lookup", change)
            await runner.tick()
            assert seen and not runner.probed and sent.empty()
            with stack.store._connection() as db:
                assert not db.execute("SELECT 1 FROM card_runs WHERE state='live'").fetchone()
                assert not db.execute(
                    "SELECT 1 FROM commands WHERE command_id=?", (seen[0],)
                ).fetchone()
            return

        prepare = runner.prepare
        writer_session = ""
        expected = ["start", "check", "fix", "check"]
        for kind, content in zip(
            expected,
            [
                body("review", author),
                body("review", author, failed),
                body("review", fix),
                body("done", closure + "\n" + fix, passed),
            ],
            strict=True,
        ):
            plans = await asyncio.to_thread(runner.plans, vault)
            assert [a.kind for _, a, _ in plans] == [kind]
            if kind == "start" and not manual:
                # One card that cannot prepare must not starve another on every sweep.
                first = card.with_name("Earlier.md")
                first.write_text(body("todo"), encoding="utf8")
                os.utime(first, (1_700_000_000, 1_700_000_000))
                plans = await asyncio.to_thread(runner.plans, vault)
                assert plans[0][0].ref.endswith("Earlier.md")
                attempts = 0

                async def fail_first(profile_id: str, raw: dict[str, Any]) -> dict[str, Any]:
                    nonlocal attempts
                    attempts += 1
                    if attempts == 1:
                        return {"launchable": False}
                    return await prepare(profile_id, raw)

                with monkeypatch.context() as patch:
                    patch.setattr(runner, "prepare", fail_first)
                    await runner.tick()
                assert attempts == 2
                first.write_text(body("cancelled"), encoding="utf8")
            else:
                await runner.tick()
            driver, prompt = await asyncio.wait_for(sent.get(), HANG_GUARD_S)
            if kind == "start":
                writer_session = driver.launch.session_id
                assert "Release note.md" in prompt and "Earlier.md" not in prompt
            session = driver.launch.session_id
            assert stack.manager.retaining()
            assert not runner.drafts.get(session).text
            if kind == "check":
                assert "independent Verifier" in prompt
                with stack.store._connection() as db:
                    assert db.execute(
                        "SELECT bot_id FROM card_runs WHERE session_id=?", (session,)
                    ).fetchone() == (verifier["bot_id"],)
                driver.emit(ToolStarted(block_id="read", tool="Read", row=ToolRow(head="Read")))
                driver.emit(ToolDone(block_id="read", is_error=False, summary="", preview=""))
            elif kind == "fix":
                assert "scope_miss" in prompt
            card.write_text(content, encoding="utf8")
            runner.changed.clear()
            if stop and kind == "check":
                # A delayed or unavailable learning recorder must not let a repair escape.
                monkeypatch.setattr(EpisodeStore, "record", lambda *_: None)
                if stop == "lookup":
                    stack.held = True
                    driver.emit(TurnDone(status="success", usage=Usage()))
                    await asyncio.wait_for(runner.changed.wait(), HANG_GUARD_S)
                    await stack.manager.close(writer_session, reason="requested")
                    watch = stack.watches[-1]
                    async with watch._lock:
                        actor = stack.manager.open(writer_session, profile=True)
                        assert await actor.send("Please investigate the finding.")
                        reopened, _ = await asyncio.wait_for(sent.get(), HANG_GUARD_S)
                        reopened.busy = True
                        await stack.manager.close(writer_session, reason="requested")
                        stack.held = False
                        # The stopped chat is still waiting for a card lookup.
                        assert await asyncio.to_thread(runner.plans, vault) == []
                        await runner.tick()
                        assert sent.empty()
                    return
                if stop == "reopened":
                    stack.held = True
                    driver.emit(TurnDone(status="success", usage=Usage()))
                    await asyncio.wait_for(runner.changed.wait(), HANG_GUARD_S)
                    runner.changed.clear()
                    actor = stack.manager.get(writer_session)
                    assert actor and await actor.send("Please investigate the finding.")
                    await asyncio.wait_for(sent.get(), HANG_GUARD_S)
                    await stack.manager.close(writer_session, reason="requested")
                    stack.held = False
                elif stop == "requested":
                    await stack.manager.close(session, reason="requested")
                else:
                    driver.emit(TurnDone(status="cancelled", usage=Usage()))
                await asyncio.wait_for(runner.changed.wait(), HANG_GUARD_S)
                assert await asyncio.to_thread(runner.plans, vault) == []
                await runner.tick()
                assert sent.empty()
                with stack.store._connection() as db:
                    key, stopped, verdict = db.execute(
                        "SELECT review_key,owner_stopped,verdict FROM card_runs WHERE session_id=?",
                        (session,),
                    ).fetchone()
                    if stop == "reopened":
                        assert (stopped, verdict) == (None, "NOT PROVEN")
                        assert db.execute(
                            "SELECT owner_stopped FROM card_runs WHERE session_id=?",
                            (writer_session,),
                        ).fetchone() == (1,)
                    else:
                        assert (stopped, verdict) == (1, "NOT PROVEN")
                    assert not db.execute(
                        "SELECT 1 FROM bot_episodes WHERE session_id=?", (session,)
                    ).fetchone()
                kanban = (await stack.client.get("/api/v2/bots", headers=AUTH)).json()[
                    "kanban_runs"
                ]
                assert kanban[0]["run"]["stopped"]
                assert kanban[0]["run"]["session_id"] == (
                    writer_session if stop == "reopened" else session
                )
                # A stale plan must also fail when it reaches the claim.
                with pytest.raises(card_runs.CardRunError, match="owner_stopped"):
                    await runner.claim(
                        response.json()["bot"]["bot_id"],
                        {
                            "session_id": ident(),
                            "ref": "kanban/Release note.md",
                            "kind": "fix",
                            "review_key": key,
                            "thread_id": None,
                        },
                    )
                return
            driver.emit(TurnDone(status="success", usage=Usage()))
            await asyncio.wait_for(runner.changed.wait(), HANG_GUARD_S)
            if manual and kind == "start":
                # The project switch is independent from the owner's explicit Start.
                with stack.store._connection(write=True) as db:
                    db.execute("UPDATE card_runs SET auto_kind=NULL WHERE session_id=?", (session,))
                await asyncio.to_thread(set_manual_vault)
        await runner.tick()
        assert sent.empty()
        with stack.store._connection() as db:
            runs = db.execute(
                "SELECT auto_kind,verdict,state FROM card_runs ORDER BY rowid"
            ).fetchall()
        assert runs == [
            (None if manual else "start", None, "ended"),
            ("check", "NOT PROVEN", "ended"),
            ("fix", None, "ended"),
            ("check", "PROVEN", "ended"),
        ]

        kanban = (await stack.client.get("/api/v2/bots", headers=AUTH)).json()["kanban_runs"]
        assert len(kanban) == 1 and kanban[0]["bot_id"] == verifier["bot_id"]
        assert kanban[0]["run"]["verdict"] == "PROVEN"
        assert kanban[0]["run"]["auto_kind"] == "check"

        # The landing tests exercise the Git and forge half. Here a simulated
        # completion feeds a real author's main chat, its draft, and the outbox.
        with stack.store._connection() as db:
            run_id, ref = db.execute(
                "SELECT run_id,ref FROM card_runs ORDER BY rowid DESC"
            ).fetchone()

        async def defer(_run: str) -> str:
            with stack.store._connection(write=True) as db:
                db.execute("UPDATE card_runs SET landing='dependency' WHERE run_id=?", (_run,))
            return "dependency"

        stack.notified.clear()
        # The vault poller can independently announce the preceding file edit.
        announced = Mock(wraps=runner.notify)
        with monkeypatch.context() as patch:
            patch.setattr(runner, "notify", announced)
            patch.setattr(runner.publisher, "land", defer)
            await runner.settle_landing(run_id)
            await runner.settle_landing(run_id)
        announced.assert_called_once_with(vault)
        assert vault in stack.notified
        # Stand in for a verified project merge in this vault-only outbox test.
        monkeypatch.setattr(runner.publisher, "can_finish", lambda *_, **__: True)
        draft = runner.drafts.save(chat_id, 0, TurnInput("Owner is typing"))
        assert not await runner.finish(vault, run_id, ref, 45)
        assert runner.drafts.get(chat_id) == draft
        runner.drafts.save(chat_id, draft.revision, TurnInput(""))
        with monkeypatch.context() as patch:
            if manual:
                # Simulate a crash before the generated prompt is cleared.
                patch.setattr(server, "clear_prompt", lambda *_: None)
            assert await runner.finish(vault, run_id, ref, 45)
        driver, prompt = await asyncio.wait_for(sent.get(), HANG_GUARD_S)
        assert driver.launch.session_id == chat_id
        assert stack.manager.retaining() and windows.count == 0
        assert "Pull request #45 has merged" in prompt and ref in prompt
        after = runner.drafts.get(chat_id)
        assert after.text == (prompt if manual else "")
        if not manual:
            runner.drafts.save(chat_id, after.revision, TurnInput("Keep this edit"))
        # FakeDriver does not track the provider's busy bit itself.
        driver.busy = True
        interrupted = AsyncMock()
        monkeypatch.setattr(driver, "interrupt", interrupted)
        assert runner.line.completing(chat_id) and runner.line.finishing_count() == 1
        assert await runner.line.stop_auto() == 1
        interrupted.assert_awaited_once()
        driver.busy = False
        driver.emit(TurnDone(status="success", usage=Usage()))
        assert not runner.line.completing(chat_id)
        # The same main chat is now receiving an owner turn.
        driver.busy = True
        runner.line.observe(chat_id, {"type": "turn.started"})
        assert await runner.line.stop_auto() == 0
        interrupted.assert_awaited_once()
        driver.busy = False
        # The server died between accepting the command and charging its turn.
        with stack.store._connection(write=True) as db:
            db.execute("UPDATE card_runs SET completion_at=NULL WHERE run_id=?", (run_id,))
        assert not await runner.finish(vault, run_id, ref, 45)
        assert runner.drafts.get(chat_id).text == ("" if manual else "Keep this edit")
        with stack.store._connection() as db:
            assert db.execute(
                "SELECT completion_at FROM card_runs WHERE run_id=?", (run_id,)
            ).fetchone()[0]
        assert sent.empty()


@pytest.mark.parametrize("reopen", [False, True])
async def test_seven_seats_handoff_and_release_dependencies_only_on_proof(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, reopen: bool
) -> None:
    """Use the real application, claims and outbox. Only the model's output is scripted."""
    stack = Stack(tmp_path, monkeypatch)
    runners: list[CardRunner] = []
    sent: asyncio.Queue[tuple[FakeDriver, str]] = asyncio.Queue()

    class ManualClockRunner(CardRunner):
        def start(self) -> None:
            runners.append(self)

    async def send(driver: FakeDriver, text: str) -> None:
        driver.catalog.transcripts.add(driver.launch.session_id)
        sent.put_nowait((driver, text))

    monkeypatch.setattr(server, "CardRunner", ManualClockRunner)
    monkeypatch.setattr(FakeDriver, "send", send)
    vault = stack.rig.workspace_id
    root = stack.rig.vault / "kanban"
    root.mkdir(exist_ok=True)
    with stack.store._connection(write=True) as db:
        db.execute("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", (vault,))
    async with stack.serving():
        [runner] = runners
        seats = {}
        for seat, name, profile in SEATS:
            value = document()
            value["identity"]["name"] = name
            ProfileService(stack.store).create(profile, ident(), value)
            answer = await stack.client.post(
                "/api/v2/bots",
                headers=WRITE,
                json={
                    "bot_id": ident(),
                    "profile_id": profile,
                    "workspace_id": vault,
                    "expected_profile_revision": 1,
                },
            )
            assert answer.status_code == 201, answer.text
            seats[seat] = answer.json()["bot"]

        async def take(seat: str, name: str, kind: str = "start") -> FakeDriver:
            plans = runner.plans(vault)
            assert [(c.ref, a.kind) for c, a, _ in plans] == [(f"kanban/{name}.md", kind)]
            assert plans[0][1].bot["bot_id"] == seats[seat]["bot_id"]
            await runner.tick()
            driver, prompt = await asyncio.wait_for(sent.get(), HANG_GUARD_S)
            assert f"kanban/{name}.md" in prompt
            return driver

        def put(name: str, owner: str, status: str = "todo", who: str = "") -> str:
            record = f"- 2026-12-20 · {who} · {status} · note.md · next step · none" if who else ""
            content = body(status, record).replace("owner/writer", "owner/" + owner)
            if name == "Delivery":
                content = content.replace("tags:", 'waits: ["[[Brief]]", "[[Change]]"]\ntags:')
            if status == "review":
                content = content.replace("[ ]", "[x]")
            (root / f"{name}.md").write_text(content, encoding="utf8")
            return content

        async def end(driver: FakeDriver) -> None:
            runner.changed.clear()
            driver.emit(TurnDone(status="success", usage=Usage()))
            await asyncio.wait_for(runner.changed.wait(), HANG_GUARD_S)

        async def verify(name: str, content: str) -> None:
            check = await take("verifier", name, "check")
            check.emit(ToolStarted(block_id="proof", tool="Read", row=ToolRow(head="Read")))
            check.emit(ToolDone(block_id="proof", is_error=False, summary="", preview=""))
            passed = content.replace("status: review", "status: done").replace(
                "## Handoff\n",
                "## Handoff\n- 2026-12-20 · verifier · done · this card · proven\n",
            )
            passed += "1. PROVEN · opened note.md · observed outcome\nVerdict: PROVEN\n"
            (root / f"{name}.md").write_text(passed, encoding="utf8")
            await end(check)

        for name in ("Brief", "Change", "Delivery", "Later"):
            stack.approve(f"kanban/{name}.md")
        (root / "Brief.md").write_text(body("todo").split("## Done when")[0], encoding="utf8")
        chief = await take("chief", "Brief", "chief")
        put("Brief", "research", who="chief")
        await end(chief)
        research = await take("research", "Brief")
        put("Change", "engineer")
        put("Delivery", "desk")
        engineer = await take("engineer", "Change")
        # Two independent cards can run. Desk is waiting on both results.
        assert not runner.plans(vault)
        put("Brief", "writer", who="research")
        await end(research)
        writer = await take("writer", "Brief")
        brief = put("Brief", "writer", "review", "writer")
        await end(writer)
        await verify("Brief", brief)
        assert not runner.plans(vault)
        # Engineer left no handoff. Ops can repair the routing but cannot certify it.
        put("Change", "engineer", "review")
        await end(engineer)
        ops = await take("ops", "Change", "ops")
        put("Change", "engineer", who="ops")
        await end(ops)
        engineer = await take("engineer", "Change")
        change = put("Change", "engineer", "review", "engineer")
        await end(engineer)
        await verify("Change", change)
        if reopen:
            original = (root / "Brief.md").read_text(encoding="utf8")
            lookup = runner.commands.service.lookup

            def undo_prerequisite(value: CommandInput) -> CommandRecord | None:
                (root / "Brief.md").write_text(
                    brief.replace("status: review", "status: todo"), encoding="utf8"
                )
                return lookup(value)

            with monkeypatch.context() as patch:
                patch.setattr(runner.commands.service, "lookup", undo_prerequisite)
                assert runner.plans(vault)[0][0].ref == "kanban/Delivery.md"
                await runner.tick()
            assert sent.empty()
            assert all(card.ref != "kanban/Delivery.md" for card, _, _ in runner.plans(vault))
            (root / "Brief.md").write_text(original, encoding="utf8")
        desk = await take("desk", "Delivery", "retry" if reopen else "start")
        final = put("Delivery", "desk", "review", "desk")
        await end(desk)
        await verify("Delivery", final)
        await runner.tick()
        assert sent.empty() and not runner.plans(vault)
        with stack.store._connection() as db:
            assert {b for (b,) in db.execute("SELECT DISTINCT bot_id FROM card_runs")} == {
                bot["bot_id"] for bot in seats.values()
            }
            assert db.execute(
                "SELECT count(*) FROM card_runs WHERE verdict='PROVEN'"
            ).fetchone() == (3,)

        # A cancelled assigned routine remains stopped after the global pause ends.
        put("Later", "writer", who="chief")
        assigned = seats["writer"]
        session = ident()
        earlier = stamp(runner.now() - timedelta(minutes=5))
        later = stamp(runner.now() - timedelta(minutes=3))
        with stack.store._connection(write=True) as db:
            run = card_runs.bind_routine(
                db,
                session_id=session,
                workspace_id=vault,
                profile_id=assigned["profile_id"],
                ref="kanban/Later.md",
                now=earlier,
                reader=runner.reader,
            )
            assert run and card_runs.set_live(db, run, False, later)
        assert runner.plans(vault)
        EpisodeStore(stack.store).record(
            Episode(
                ident(),
                vault,
                assigned["bot_id"],
                session,
                "routine",
                earlier,
                later,
                "cancelled",
                False,
                0,
                (),
                False,
            )
        )
        assert not runner.plans(vault)
        await runner.tick()
        assert sent.empty()


@pytest.mark.parametrize("planned", [False, True], ids=["plans", "claims"])
@pytest.mark.parametrize("kind", ["start", "retry", "check", "fix", "chief", "ops"])
async def test_no_automatic_run_on_a_card_the_owner_never_started(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str, planned: bool
) -> None:
    """The window is closed. Every route stops, in the plan and again at the claim."""
    stack = Stack(tmp_path, monkeypatch)
    runners: list[CardRunner] = []
    sent: asyncio.Queue[str] = asyncio.Queue()

    class ManualClockRunner(CardRunner):
        def start(self) -> None:
            runners.append(self)

    async def send(driver: FakeDriver, _text: str) -> None:
        driver.catalog.transcripts.add(driver.launch.session_id)
        sent.put_nowait(driver.launch.session_id)

    monkeypatch.setattr(server, "CardRunner", ManualClockRunner)
    monkeypatch.setattr(FakeDriver, "send", send)
    vault, ref = stack.rig.workspace_id, "kanban/Release note.md"
    with stack.store._connection(write=True) as db:
        db.execute("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", (vault,))
    async with stack.serving():
        [runner] = runners
        bots = {}
        for seat, name, profile in SEATS:
            value = document()
            value["identity"]["name"] = name
            ProfileService(stack.store).create(profile, ident(), value)
            bots[seat] = (await stack.create(profile_id=profile))["bot_id"]
        author = "- 2026-12-20 \u00b7 writer \u00b7 review \u00b7 note.md \u00b7 check \u00b7 none"
        text = {
            "start": body("todo"),
            "retry": body("working"),
            "chief": body("todo").split("## Done when")[0],
            "ops": body("review"),
        }.get(kind, body("review", author))
        card = stack.rig.vault / ref
        card.parent.mkdir(exist_ok=True)
        card.write_text(text, encoding="utf8")
        earlier = stamp(runner.now() - timedelta(minutes=5))
        ended: dict[str, Any] = {
            "workspace_id": vault,
            "card_key": card_key(vault, ref),
            "ref": ref,
            "state": "ended",
            "started_at": earlier,
            "ended_at": earlier,
            "proof_key": proof_key(text),
        }
        with stack.store._connection(write=True) as db:
            if kind not in ("start", "chief"):
                _seed(db, **ended, bot_id=bots["writer"])
            if kind == "fix":
                review = digest(handoff_key_text(text) or "")
                _seed(
                    db,
                    **ended,
                    bot_id=bots["verifier"],
                    kind="check",
                    review_key=review,
                    verdict="NOT PROVEN",
                    reasons="other",
                )
        if planned:  # as if the plan were made before the approval check existed
            with monkeypatch.context() as patch:
                patch.setattr(card_runner, "card_auto_approved", lambda *_, **__: True)
                assert [action.kind for _, action, _ in runner.plans(vault)] == [kind]
                await runner.tick()
        else:

            async def shown() -> list[dict[str, str]]:
                """What the window reads."""
                answer = await stack.client.get("/api/v2/bots", headers=AUTH)
                return answer.json().get("kanban_waiting", [])

            assert runner.plans(vault) == []
            assert runner.waiting_approval() == []
            announced = Mock(wraps=runner.notify)
            monkeypatch.setattr(runner, "notify", announced)
            await runner.tick()
            row = {"workspace_id": vault, "ref": ref}
            assert runner.waiting_approval() == await shown() == [row]
            announced.assert_called_once_with(vault)
            await runner.tick()  # unchanged, so the window is not told again
            assert runner.waiting_approval() == [row]
            announced.assert_called_once_with(vault)
            card.write_text(text.replace("status: ", "status: cancelled #"), encoding="utf8")
            await runner.tick()
            assert runner.waiting_approval() == []
            card.write_text(text, encoding="utf8")
            await runner.tick()
            assert runner.waiting_approval() == [row]
            stack.held = True  # Stop all holds it too, so the approval is not the only reason
            await runner.tick()
            assert runner.waiting_approval() == []
            stack.held = False
            await runner.tick()
            assert runner.waiting_approval() == [row]
            card.rename(card.with_name("Elsewhere.txt"))
            await runner.tick()
            assert runner.waiting_approval() == []
            card.with_name("Elsewhere.txt").rename(card)
            await runner.tick()
            assert runner.waiting_approval() == [row]
        assert sent.empty()
        with stack.store._connection() as db:
            assert not db.execute(
                "SELECT 1 FROM card_runs WHERE state='live' OR auto_kind IS NOT NULL"
            ).fetchone()
            assert not db.execute("SELECT 1 FROM card_approvals").fetchone()
        stack.approve(ref)
        assert [action.kind for _, action, _ in runner.plans(vault)] == [kind]
        await runner.tick()
        assert await asyncio.wait_for(sent.get(), HANG_GUARD_S)
        assert runner.waiting_approval() == []
        listed = (await stack.client.get("/api/v2/bots", headers=AUTH)).json()
        assert "kanban_waiting" not in listed


async def test_long_proof_does_not_block_recovery_or_dispatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    runners: list[CardRunner] = []

    class ManualClockRunner(CardRunner):
        def start(self) -> None:
            runners.append(self)

    monkeypatch.setattr(server, "CardRunner", ManualClockRunner)
    async with stack.serving():
        [runner] = runners
        entered = asyncio.Event()
        release = asyncio.Event()
        starts: list[str] = []
        claims: list[str] = []

        async def land(run: str) -> str:
            claims.append(run)
            entered.set()
            await release.wait()
            return "sent_back"

        async def start(vault: str, before: int) -> None:
            starts.append(vault)

        monkeypatch.setattr(runner.publisher, "pending", lambda _vault: ["proving"])
        monkeypatch.setattr(runner.publisher, "land", land)
        monkeypatch.setattr(runner, "start_one", start)
        try:
            await asyncio.wait_for(runner.tick(), HANG_GUARD_S)
            await asyncio.wait_for(entered.wait(), HANG_GUARD_S)
            await asyncio.wait_for(runner.tick(), HANG_GUARD_S)
            assert stack.manager.retaining()
            assert claims == ["proving"]
            assert starts == [stack.rig.workspace_id] * 2
            runner.changed.clear()
        finally:
            release.set()
        await asyncio.wait_for(runner.changed.wait(), HANG_GUARD_S)


@pytest.mark.parametrize(
    "ending", ["closed", "failed", "unchanged", "stopped", "stalled", "author_gone", "drafting"]
)
async def test_a_merged_card_is_closed_by_its_author_or_handed_to_the_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    """Only the project's landing policy is simulated: this vault has no code folder."""
    stack = Stack(tmp_path, monkeypatch)
    runners: list[CardRunner] = []
    sent: asyncio.Queue[tuple[FakeDriver, str]] = asyncio.Queue()

    class ManualClockRunner(CardRunner):
        def start(self) -> None:
            runners.append(self)

    async def send(driver: FakeDriver, text: str) -> None:
        driver.catalog.transcripts.add(driver.launch.session_id)
        sent.put_nowait((driver, text))

    monkeypatch.setattr(server, "CardRunner", ManualClockRunner)
    monkeypatch.setattr(FakeDriver, "send", send)
    vault, ref = stack.rig.workspace_id, "kanban/Release note.md"
    with stack.store._connection(write=True) as db:
        db.execute("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", (vault,))
    async with stack.serving():
        [runner] = runners
        writer = await stack.create(profile_id=stack.rig.profile_id)
        verifier = await stack.create(verifier=True)
        text = body("review", "- 2026-12-20 \u00b7 writer \u00b7 review \u00b7 note.md")
        card = stack.rig.vault / ref
        card.parent.mkdir(exist_ok=True)
        card.write_text(text, encoding="utf8")
        earlier = stamp(runner.now() - timedelta(minutes=5))
        ended: dict[str, Any] = {
            "workspace_id": vault,
            "card_key": card_key(vault, ref),
            "ref": ref,
            "state": "ended",
            "started_at": earlier,
            "ended_at": earlier,
            "proof_key": proof_key(text),
        }
        with stack.store._connection(write=True) as db:
            _seed(db, **ended, bot_id=writer["bot_id"])
            run = _seed(
                db,
                **ended,
                bot_id=verifier["bot_id"],
                kind="check",
                review_key="c" * 64,
                verdict="PROVEN",
                landing="merged",
                landing_pr=45,
            )["run_id"]

        def closing(run_id: str) -> tuple[str, tuple[str, str, int] | None]:
            if "status: review" in card.read_text(encoding="utf8"):
                return "ready", (run_id, ref, 45)
            return "end", None

        monkeypatch.setattr(runner.publisher, "closing", closing)
        monkeypatch.setattr(runner.publisher, "can_finish", lambda *_, **__: True)
        monkeypatch.setattr(runner, "plans", lambda *_: [])

        async def shown() -> bool:
            """What the window reads."""
            answer = (await stack.client.get("/api/v2/bots", headers=AUTH)).json()
            [entry] = [e for e in answer["kanban_runs"] if e["run"].get("landing") == "merged"]
            return entry["run"]["closing"]

        assert await shown()
        started = runner.now()
        chat = writer["chat_session_id"]
        if ending == "drafting":
            runner.drafts.save(chat, 0, TurnInput("Owner is typing"))
            await runner.tick()
            assert sent.empty() and await shown()
            stack.held = True  # the wait has the same limit while Stop all holds work
            monkeypatch.setattr(runner, "now", lambda: started + timedelta(minutes=11))
            await runner.tick()
            assert not await shown()
            stack.held = False
            runner.drafts.save(chat, 1, TurnInput(""))
        elif ending == "author_gone":
            with stack.store._connection(write=True) as db:
                db.execute("UPDATE card_runs SET bot_id=? WHERE kind='task'", (ident(),))
            await runner.tick()
        else:
            for attempt in (1, 2):
                await runner.tick()
                driver, message = await asyncio.wait_for(sent.get(), HANG_GUARD_S)
                assert driver.launch.session_id == chat and "#45 has merged" in message
                await runner.tick()
                assert sent.empty() and await shown()  # its turn runs
                if ending == "stalled":
                    monkeypatch.setattr(runner, "now", lambda: started + timedelta(minutes=21))
                    break
                if ending == "closed":
                    card.write_text(text.replace("status: review", "status: done"), "utf8")
                statuses: dict[str, TurnStatus] = {"failed": "error", "stopped": "cancelled"}
                status = statuses.get(ending, "success")
                driver.emit(TurnDone(status=status, usage=Usage()))
                if ending in ("closed", "stopped"):
                    break
                assert await shown() == (attempt == 1) or attempt == 2
            await runner.tick()
            with stack.store._connection() as db:
                # Both turns count toward the day's limit.
                asked = 2 if ending in ("failed", "unchanged") else 1
                assert not runner._room(db, vault, runner.now(), asked)
                assert runner._room(db, vault, runner.now(), asked + 1)
        assert not await shown()
        for _ in range(3):
            await runner.tick()
        assert sent.empty()  # handed over for good
        with stack.store._connection() as db:
            assert db.execute(
                "SELECT landing,verdict FROM card_runs WHERE run_id=?", (run,)
            ).fetchone() == ("merged", "PROVEN")


@pytest.mark.parametrize("broken", ["reconcile", "start"])
async def test_the_runner_starts_without_the_card_run_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, broken: str
) -> None:
    stack = Stack(tmp_path, monkeypatch)
    started: list[CardRunner] = []

    async def reconcile(_watch: object) -> None:
        raise RuntimeError("no store")

    class ManualClockRunner(CardRunner):
        def start(self) -> None:
            if broken == "start":
                raise RuntimeError("no loop")
            started.append(self)

    if broken == "reconcile":
        monkeypatch.setattr(server.CardRunWatch, "reconcile", reconcile)
    monkeypatch.setattr(server, "CardRunner", ManualClockRunner)
    async with stack.serving():
        answer = (await stack.client.get("/api/v2/bots", headers=AUTH)).json()
        # The window starts cards itself when no runner does.
        assert answer.get("card_runner", False) == bool(started) == (broken == "reconcile")
