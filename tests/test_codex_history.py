"""A saved Codex chat loads however long its replies are, against the fake app-server."""

from __future__ import annotations

import asyncio
import json
import logging
import shutil
import sys
import uuid
from pathlib import Path
from typing import Any

import pytest

from viki_agent import protection
from viki_agent.catalog import HISTORY_PAGE_BYTES, HistoryPage, history_page_bytes
from viki_agent.conversations.codex import CodexConversations
from viki_agent.drivers.codex import transport

THREAD = "018d1234-7777-7999-8aaa-123456789012"
MiB = 1 << 20


@pytest.fixture
def data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    # The fake refuses to run outside this folder shape.
    root = tmp_path / "viki-e2e" / "1"
    root.mkdir(parents=True)
    folder = root / "data"
    protection.create_private_directory(folder)
    shutil.copyfile(Path(__file__).with_name("fake_codex.py"), folder / "app-server")
    monkeypatch.setenv("VIKI_CODEX_CLI", sys.executable)
    return folder


def _user(text: str) -> dict[str, Any]:
    return {
        "type": "userMessage",
        "id": str(uuid.uuid4()),
        "content": [{"type": "text", "text": text}],
    }


def _reply(text: str) -> dict[str, Any]:
    return {"type": "agentMessage", "id": str(uuid.uuid4()), "text": text}


def _step(output: int = 8, command: str = "echo synthetic") -> dict[str, Any]:
    return {
        "type": "commandExecution",
        "id": str(uuid.uuid4()),
        "command": command,
        "status": "completed",
        "exitCode": 0,
        "aggregatedOutput": "x" * output,
    }


def _save(data: Path, *turns: list[dict[str, Any]]) -> None:
    """Oldest turn first, as the fake appends them."""
    rows = [{"id": str(uuid.uuid7()), "status": "completed", "items": items} for items in turns]
    (data / "synthetic-turns.jsonl").write_text(
        "".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8"
    )


async def _page(service: CodexConversations, generation: str, before: str | None) -> HistoryPage:
    return await service.page(THREAD, generation, before_uuid=before, until=None)


async def _load(data: Path) -> HistoryPage:
    return await _page(CodexConversations(data), str(uuid.uuid4()), None)


def _texts(page: HistoryPage) -> list[str]:
    return [e.data()["text"] for e in page.events if e.TYPE in ("user.message", "text.done")]


def _steps(page: HistoryPage) -> int:
    return sum(e.TYPE == "tool.done" for e in page.events)


async def test_a_turn_over_the_frame_limit_loads_with_every_message(data: Path) -> None:
    items = [_user("Question")]
    for index in range(100):
        items += [_step(200_000), _reply(f"Note {index}")]
    assert len(json.dumps(items)) > transport.MAX_FRAME
    _save(data, items)

    page = await _load(data)

    assert page.status == "complete" and page.failure == ""
    assert _texts(page) == ["Question", *(f"Note {index}" for index in range(100))]
    assert _steps(page) == 100 and page.omitted_steps == 0
    assert history_page_bytes(page.events) <= HISTORY_PAGE_BYTES
    assert page.next_before_uuid is None


async def test_an_oversized_turn_keeps_its_text_and_newest_steps(data: Path) -> None:
    command = "echo " + "y" * 3000
    items = [_user("Question")]
    steps = [_step(command=f"{command} {index}") for index in range(1500)]
    _save(data, [*items, *steps, _reply("Answer")])

    page = await _load(data)

    assert _texts(page) == ["Question", "Answer"]
    kept = [e.data()["block_id"] for e in page.events if e.TYPE == "tool.done"]
    assert 0 < len(kept) < 1500 and page.omitted_steps == 1500 - len(kept)
    assert kept == [step["id"] for step in steps[-len(kept) :]]
    assert history_page_bytes(page.events) <= HISTORY_PAGE_BYTES


async def test_an_item_over_the_frame_limit_is_counted_and_the_rest_loads(data: Path) -> None:
    huge = _step(transport.MAX_FRAME)
    _save(data, [_user("Question"), _step(), huge, _step(), _reply("Answer")])

    page = await _load(data)

    assert page.status == "complete" and page.failure == ""
    assert _texts(page) == ["Question", "Answer"]
    assert _steps(page) == 2 and page.omitted_steps == 1


async def test_a_cursor_walk_over_45_turns_has_no_gap_or_repeat(data: Path) -> None:
    _save(data, *([_user(f"Turn {index}")] for index in range(45)))
    service, generation = CodexConversations(data), str(uuid.uuid4())
    seen: list[str] = []
    before = None
    for _ in range(3):
        page = await _page(service, generation, before)
        seen = _texts(page) + seen
        before = page.next_before_uuid

    assert before is None
    assert seen == [f"Turn {index}" for index in range(45)]


async def test_a_turn_that_would_pass_the_budget_starts_the_next_page(data: Path) -> None:
    large = [[_user(f"Turn {index}"), _reply("z" * 900_000)] for index in range(4)]
    _save(data, *large)
    service, generation = CodexConversations(data), str(uuid.uuid4())
    seen: list[str] = []
    before, pages = None, 0
    while pages == 0 or before is not None:
        page = await _page(service, generation, before)
        assert history_page_bytes(page.events) <= HISTORY_PAGE_BYTES
        seen = [text for text in _texts(page) if text.startswith("Turn")] + seen
        before, pages = page.next_before_uuid, pages + 1

    assert pages == 2 and seen == [f"Turn {index}" for index in range(4)]


@pytest.mark.parametrize("size", [8, transport.MAX_FRAME], ids=["full", "summary"])
async def test_a_thread_without_item_pages_still_loads(data: Path, size: int) -> None:
    (data / "synthetic-no-item-pages").touch()
    _save(data, [_user("Older")], [_user("Question"), _step(size), _reply("Answer")])

    service, generation = CodexConversations(data), str(uuid.uuid4())
    page = await _page(service, generation, None)

    assert page.omitted_steps == (0 if size == 8 else 1)
    texts = _texts(page)
    if page.next_before_uuid is not None:  # A turn with steps left out ends its page.
        texts = _texts(await _page(service, generation, page.next_before_uuid)) + texts
    assert texts == ["Older", "Question", "Answer"]


async def test_an_empty_first_page_is_a_missing_record(data: Path) -> None:
    assert (await _load(data)).status == "missing"


async def test_a_failed_read_logs_one_reason_without_ids_or_text(
    data: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("VIKI_CODEX_CLI", str(data / "absent.exe"))
    with caplog.at_level(logging.WARNING, "viki_agent.conversations.codex"):
        page = await _load(data)

    assert (page.status, page.failure, page.events) == ("unreadable", "missing_cli", [])
    assert [r.getMessage() for r in caplog.records] == ["Codex history read failed: missing_cli"]


async def test_a_slow_read_is_stopped_as_a_timeout(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("viki_agent.conversations.codex._PAGE_DEADLINE_S", 0)

    assert (await _load(data)).failure == "timeout"


@pytest.fixture
def servers(monkeypatch: pytest.MonkeyPatch) -> list[transport.CodexRPC]:
    """Every app-server started. The frame limit is shrunk so that small items overrun it."""
    monkeypatch.setattr(transport, "MAX_FRAME", MiB // 4)
    started: list[transport.CodexRPC] = []
    real = transport.CodexRPC.open

    async def counted(self: transport.CodexRPC) -> None:
        started.append(self)
        await real(self)

    monkeypatch.setattr(transport.CodexRPC, "open", counted)
    return started


async def test_large_items_do_not_restart_the_app_server_on_every_item_page(
    data: Path, servers: list[transport.CodexRPC]
) -> None:
    # Five of these fit in a frame and twenty-five do not.
    _save(data, [_user("Question"), *[_step(20_000) for _ in range(200)], _reply("Answer")])

    page = await _load(data)

    assert _texts(page) == ["Question", "Answer"]
    assert _steps(page) == 200 and page.omitted_steps == 0
    # One start, two to find the size that fits, then a few spaced-out tries at a larger one.
    assert len(servers) <= 7


async def test_one_unreadable_item_does_not_leave_the_rest_read_one_by_one(
    data: Path, servers: list[transport.CodexRPC], monkeypatch: pytest.MonkeyPatch
) -> None:
    steps = [_step() for _ in range(300)]
    steps.insert(150, _step(MiB // 4))
    _save(data, [_user("Question"), *steps, _reply("Answer")])
    calls: list[str] = []
    real = transport.CodexRPC.call

    async def counted(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        calls.append(method)
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", counted)
    page = await _load(data)

    assert _texts(page) == ["Question", "Answer"]
    assert _steps(page) == 300 and page.omitted_steps == 1
    assert calls.count("thread/items/list") < 80
    assert len(servers) <= 16


async def test_a_retired_app_server_closes_beside_the_next_and_none_is_left(
    data: Path, servers: list[transport.CodexRPC], monkeypatch: pytest.MonkeyPatch
) -> None:
    _save(data, [_user("Question"), *[_step(20_000) for _ in range(30)], _reply("Answer")])
    closing: set[transport.CodexRPC] = set()
    beside: list[int] = []
    real_close, counted_open = transport.CodexRPC.close, transport.CodexRPC.open

    async def slow_close(self: transport.CodexRPC) -> None:
        closing.add(self)
        await asyncio.sleep(1)
        await real_close(self)
        closing.discard(self)

    async def watched_open(self: transport.CodexRPC) -> None:
        beside.append(len(closing))
        await counted_open(self)

    monkeypatch.setattr(transport.CodexRPC, "close", slow_close)
    monkeypatch.setattr(transport.CodexRPC, "open", watched_open)
    page = await _load(data)

    assert page.status == "complete" and _steps(page) == 30
    assert any(beside)
    assert not closing and not any(server.active for server in servers)


async def test_a_page_ends_at_a_turn_with_an_unreadable_item(
    data: Path, servers: list[transport.CodexRPC]
) -> None:
    _save(data, [_user("Older")], [_user("Cut"), _step(MiB // 4)], [_user("Newer")])
    service, generation = CodexConversations(data), str(uuid.uuid4())

    first = await _page(service, generation, None)
    assert _texts(first) == ["Cut", "Newer"] and first.omitted_steps == 1
    second = await _page(service, generation, first.next_before_uuid)
    assert _texts(second) == ["Older"] and second.omitted_steps == 0
    assert second.next_before_uuid is None


async def test_a_turn_left_off_the_page_is_not_counted(
    data: Path, servers: list[transport.CodexRPC]
) -> None:
    (data / "synthetic-no-item-pages").touch()
    running = [_user("Running"), _step(MiB // 4), _reply("Partial")]
    _save(data, [_user("Older")], running, [_user("Newer")])
    record = data / "synthetic-turns.jsonl"
    older, middle, newer = record.read_text(encoding="utf-8").splitlines()
    middle = json.dumps({**json.loads(middle), "status": "inProgress"})
    record.write_text(f"{older}\n{middle}\n{newer}\n", encoding="utf-8")

    page = await _load(data)

    assert _texts(page) == ["Older", "Newer"] and page.omitted_steps == 0
