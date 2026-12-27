"""The card runner tries one card on each account that has no plan reading yet."""

from __future__ import annotations

import asyncio
import uuid
from pathlib import Path

import pytest

from tests.automation.test_card_runner import body
from tests.messaging.test_card_run_wiring import Stack
from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch_api import FakeDriver
from viki_agent import server
from viki_agent.automation.card_runner import CardRunner
from viki_agent.profiles.service import ProfileService

READ: dict[str, object] = {
    "status": "allowed",
    "observed_at": "2026-12-27T00:00:00Z",
    "utilization": 0.1,
    "limiting": None,
    "resets_at": None,
    "windows": {},
}


async def test_another_accounts_reading_does_not_use_up_this_ones_first_card(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = server.DecisionLoopEngine
    limits: list[server.PlanLimits] = []
    runners: list[CardRunner] = []

    class Limits(server.PlanLimits):
        def __init__(self) -> None:
            super().__init__()
            limits.append(self)

    class Manual(CardRunner):
        def start(self) -> None:
            runners.append(self)

    monkeypatch.setattr(server, "PlanLimits", Limits)
    stack = Stack(tmp_path, monkeypatch)
    monkeypatch.setattr(server, "DecisionLoopEngine", engine)  # the real hold
    monkeypatch.setattr(server, "CardRunner", Manual)
    with stack.store._connection(write=True) as db:  # pyright: ignore[reportPrivateUsage]
        db.execute(
            "UPDATE workspaces SET policy='protected' WHERE workspace_id=?",
            (stack.rig.workspace_id,),
        )
    sent: list[str] = []

    async def send(driver: FakeDriver, text: str) -> None:
        driver.catalog.transcripts.add(driver.launch.session_id)
        sent.append(text)

    monkeypatch.setattr(FakeDriver, "send", send)
    async with stack.serving():
        [runner] = runners
        profile = str(uuid.uuid4())
        data = document()
        data["identity"]["name"] = "Writer"
        ProfileService(stack.store).create(profile, str(uuid.uuid4()), data)
        await stack.create(profile_id=profile)
        card = stack.rig.vault / "kanban" / "Release note.md"
        card.parent.mkdir(exist_ok=True)
        card.write_text(body("todo"), encoding="utf-8")
        stack.approve("kanban/Release note.md")
        limits[0].observe(READ, str(tmp_path / "other-account"))
        for _ in range(5):
            await runner.tick()
        async with asyncio.timeout(60):
            while not sent:
                await asyncio.sleep(0.05)
        assert runner.probed == {""}
