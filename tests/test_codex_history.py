"""A saved Codex chat loads however long its replies are, against the fake app-server."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import shutil
import sys
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from viki_agent import protection
from viki_agent.catalog import HISTORY_PAGE_BYTES, HistoryPage, history_page_bytes
from viki_agent.conversations.codex import CodexConversations, _parts
from viki_agent.conversations.continuation import Exchange, Gap, exchanges
from viki_agent.conversations.handovers import handed_back
from viki_agent.drivers.codex import transport
from viki_agent.events import Event, UserMessage, history_item
from viki_agent.turn_input import Attachment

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


async def _whole(
    data: Path, enough: Callable[[list[Event]], bool] = lambda _events: False, seconds: float = 30
) -> HistoryPage:
    service = CodexConversations(data)
    page = await service.whole_history("chat", THREAD, enough, seconds)
    async with service._history:  # Free again once the app-server has exited.
        assert service._connection._rpc is None and not service._connection._closing
    return page


async def _page(service: CodexConversations, generation: str, before: str | None) -> HistoryPage:
    return await service.page("chat", THREAD, generation, before_uuid=before, until=None)


async def _load(data: Path) -> HistoryPage:
    return await _page(CodexConversations(data), str(uuid.uuid4()), None)


def _texts(page: HistoryPage) -> list[str]:
    return [e.data()["text"] for e in page.events if e.TYPE in ("user.message", "text.done")]


def _steps(page: HistoryPage) -> int:
    return sum(e.TYPE == "tool.done" for e in page.events)


@pytest.mark.parametrize("legacy", [True, False])
async def test_pictures_load_from_local_assets_or_show_a_placeholder(
    data: Path, legacy: bool
) -> None:
    if legacy:
        (data / "synthetic-no-item-pages").touch()
    image = Attachment(str(uuid.uuid4()), "image/png", 4, 1, 1, "dot.png")
    user = _user("Look")
    user["content"] += [
        {"type": "image", "url": "data:image/png;base64,iVBORw=="},
        {"type": "image", "url": "data:image/jpeg;base64,YWJj"},
        {"type": "localImage", "path": "never-open-this"},
    ]
    _save(data, [user, _reply("Done")])

    def find(digest: str, kind: str, size: int, name: str) -> Attachment | None:
        if (digest, kind, size) == (hashlib.sha256(b"\x89PNG").hexdigest(), "image/png", 4):
            return image
        return None

    service = CodexConversations(data, history_media=find)
    page = await _page(service, str(uuid.uuid4()), None)
    whole = await service.whole_history("chat", THREAD, lambda _: False, 30)
    async with service._history:
        pass
    for read in (page, whole):
        user_event = read.events[0]
        assert isinstance(user_event, UserMessage) and user_event.text == "Look"
        assert user_event.attachments == (image,)
        assert len(user_event.unavailable_attachments) == 2
        assert user_event.unavailable_attachments[0].reason == "not_in_local_assets"
        shown = [history_item(event) for event in read.events]
        assert "iVBORw" not in str(shown) and "never-open-this" not in str(shown)
        assert exchanges(shown, "codex") == [Exchange("codex", "Look\n[3 pictures]", "Done")]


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


async def test_a_thread_without_item_pages_still_loads(data: Path) -> None:
    (data / "synthetic-no-item-pages").touch()
    _save(data, [_user("Older")], [_user("Question"), _step(), _reply("Answer")])

    page = await _load(data)

    assert _texts(page) == ["Older", "Question", "Answer"] and page.omitted_steps == 0


async def test_a_legacy_turn_over_the_frame_limit_loads_with_every_message(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (data / "synthetic-no-item-pages").touch()
    huge = [_user("Question"), _reply("Middle"), _step(transport.MAX_FRAME), _reply("Answer")]
    _save(data, [_user("Older")], huge, [_user("Newer")])
    limits: list[int] = []
    real = transport.CodexRPC.call

    async def counted(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        if method != "initialize":
            limits.append(self._frame_limit)
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", counted)
    page = await _load(data)

    assert _texts(page) == ["Older", "Question", "Middle", "Answer", "Newer"]
    assert _steps(page) == 1 and page.omitted_steps == 0 and page.next_before_uuid is None
    # Only the oversized read gets the larger limit. The turn after it is read under the usual one.
    assert limits.count(transport.MAX_FRAME) == len(limits) - 1
    assert max(limits) > transport.MAX_FRAME and limits[-1] == transport.MAX_FRAME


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


async def test_an_oversized_legacy_turn_counts_the_steps_left_out(
    data: Path, servers: list[transport.CodexRPC]
) -> None:
    (data / "synthetic-no-item-pages").touch()
    command = "echo " + "y" * 3000
    steps = [_step(command=f"{command} {index}") for index in range(1500)]
    _save(data, [_user("Older")], [_user("Question"), _reply("Middle"), *steps, _reply("Answer")])
    service, generation = CodexConversations(data), str(uuid.uuid4())
    page = await _page(service, generation, None)
    older = await _page(service, generation, page.next_before_uuid)

    assert _texts(page) == ["Question", "Middle", "Answer"] and _texts(older) == ["Older"]
    assert 0 < _steps(page) < 1500 and page.omitted_steps == 1500 - _steps(page)
    assert history_page_bytes(page.events) <= HISTORY_PAGE_BYTES
    assert not any(server.active for server in servers)


async def test_a_legacy_turn_over_the_larger_limit_says_what_is_left_out(
    data: Path, servers: list[transport.CodexRPC], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("viki_agent.conversations.codex._LARGE_FRAME", MiB // 2)
    (data / "synthetic-no-item-pages").touch()
    huge = [_user("Question"), _reply("Middle"), _step(MiB // 2), _reply("Answer")]
    _save(data, [_user("Older")], huge, [_user("Newer")])

    page = await _load(data)

    older, question, note, *rest = _texts(page)
    assert [older, question, *rest] == ["Older", "Question", "Answer", "Newer"]
    assert "could not be shown" in note and "messages in between are left out" in note
    # How many steps or messages are missing is unknown, so no count is claimed.
    assert page.omitted_steps == 0 and page.next_before_uuid is None


async def test_a_long_whole_turn_lets_other_work_run_between_its_items() -> None:
    reading = asyncio.create_task(_parts({"id": "turn"}, [_step() for _ in range(1000)]))
    turns = 0
    while not reading.done():
        await asyncio.sleep(0)
        turns += 1

    assert turns >= 10 and len(reading.result()) == 1000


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


def _calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """Every request to the app-server after its start, with the items view asked for."""
    calls: list[tuple[str, str]] = []
    real = transport.CodexRPC.call

    async def counted(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        if method != "initialize":
            calls.append((method, (params or {}).get("itemsView", "")))
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", counted)
    return calls


async def _walk(data: Path) -> tuple[list[str], list[HistoryPage]]:
    service, generation = CodexConversations(data), str(uuid.uuid4())
    seen: list[str] = []
    pages: list[HistoryPage] = []
    before = None
    while not pages or before is not None:
        page = await _page(service, generation, before)
        assert page.status == "complete" and page.failure == ""
        assert history_page_bytes(page.events) <= HISTORY_PAGE_BYTES
        pages.append(page)
        seen = _texts(page) + seen
        before = page.next_before_uuid
        assert len(pages) < 50
    return seen, pages


async def test_a_legacy_page_reads_its_turns_in_one_call(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (data / "synthetic-no-item-pages").touch()
    _save(data, *([_user(f"Turn {index}")] for index in range(45)))
    calls = _calls(monkeypatch)

    seen, pages = await _walk(data)

    assert seen == [f"Turn {index}" for index in range(45)] and len(pages) == 3
    # Each page: one turn header, one refused item page, one read of its turns.
    assert len(calls) == 9


async def test_a_legacy_page_that_ends_inside_a_read_has_no_gap(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (data / "synthetic-no-item-pages").touch()
    _save(data, *([_user(f"Turn {index}"), _reply("z" * 900_000)] for index in range(5)))
    calls = _calls(monkeypatch)

    seen, pages = await _walk(data)

    assert [text for text in seen if text.startswith("Turn")] == [f"Turn {i}" for i in range(5)]
    assert len(pages) == 3 and len(calls) <= 12


async def test_legacy_turns_too_large_to_read_together_are_read_in_fewer(
    data: Path, servers: list[transport.CodexRPC]
) -> None:
    (data / "synthetic-no-item-pages").touch()
    _save(data, *([_user(f"Turn {index}"), _step(20_000)] for index in range(20)))

    page = await _load(data)

    assert _texts(page) == [f"Turn {index}" for index in range(20)]
    assert _steps(page) == 20 and page.omitted_steps == 0 and page.next_before_uuid is None


@pytest.mark.parametrize("legacy", [False, True], ids=["item-pages", "legacy"])
async def test_a_page_out_of_time_keeps_the_turns_it_read(
    data: Path, monkeypatch: pytest.MonkeyPatch, legacy: bool
) -> None:
    if legacy:
        (data / "synthetic-no-item-pages").touch()
    # Legacy turns this large are read a few at a time, so the deadline can fall between reads.
    monkeypatch.setattr(transport, "MAX_FRAME", MiB // 4)
    _save(data, *([_user(f"Turn {index}"), _step(40_000)] for index in range(12)))
    real = transport.CodexRPC.call
    answered = 0

    async def stalls(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        nonlocal answered
        if method == "thread/turns/list" and params and params["itemsView"] != "summary":
            if answered == 3:
                await asyncio.sleep(60)
            result = await real(self, method, params)
            answered += 1
            return result
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", stalls)
    # Long enough that a busy machine's reads do not look too slow for another try.
    monkeypatch.setattr("viki_agent.conversations.codex._PAGE_DEADLINE_S", 10)
    service, generation = CodexConversations(data), str(uuid.uuid4())

    first = await _page(service, generation, None)

    assert first.status == "complete" and first.failure == ""
    assert 0 < len(_texts(first)) < 12 and first.next_before_uuid is not None
    monkeypatch.setattr(transport.CodexRPC, "call", real)
    monkeypatch.setattr("viki_agent.conversations.codex._PAGE_DEADLINE_S", 30)
    older = await _page(service, generation, first.next_before_uuid)
    assert _texts(older) + _texts(first) == [f"Turn {index}" for index in range(12)]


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


async def test_an_empty_page_goes_from_a_batch_to_one_turn(
    data: Path, servers: list[transport.CodexRPC], monkeypatch: pytest.MonkeyPatch
) -> None:
    (data / "synthetic-no-item-pages").touch()
    _save(data, [_user("Older")], [_user("Question"), _step(MiB // 4), _reply("Answer")])
    calls = _calls(monkeypatch)

    page = await _load(data)

    assert _texts(page) == ["Older", "Question", "Answer"]
    # The turn header, the batch, the newest turn alone and then under the larger limit, and
    # the older turn. Asking for five of two turns would repeat the batch.
    assert [view for method, view in calls if method == "thread/turns/list"] == [
        "notLoaded",
        *["full"] * 4,
    ]


async def test_a_slow_thread_reaches_the_summary_before_the_deadline(
    data: Path, servers: list[transport.CodexRPC], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("viki_agent.conversations.codex._LARGE_FRAME", MiB // 2)
    monkeypatch.setattr("viki_agent.conversations.codex._PAGE_DEADLINE_S", 11)
    (data / "synthetic-no-item-pages").touch()
    _save(data, [_user("Question"), _step(MiB // 2), _reply("Answer")])
    real = transport.CodexRPC.call

    async def slow(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        if method == "thread/turns/list":
            await asyncio.sleep(2)  # A very large thread is read again on every call.
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", slow)
    page = await _load(data)

    assert page.status == "complete" and page.failure == ""
    question, note, answer = _texts(page)
    assert (question, answer) == ("Question", "Answer") and "could not be shown" in note


async def test_a_turn_started_while_a_page_is_cut_is_not_repeated(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (data / "synthetic-no-item-pages").touch()
    _save(data, *([_user(f"Turn {index}"), _reply("z" * 900_000)] for index in range(5)))
    record = data / "synthetic-turns.jsonl"
    real = transport.CodexRPC.call
    started = False

    async def racing(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        nonlocal started
        # The read that finds where a cut page ends asks for several turns without items.
        counting = params and params.get("itemsView") == "notLoaded" and params["limit"] > 1
        if counting and not started:
            started = True
            turn = {"id": str(uuid.uuid7()), "status": "completed", "items": [_user("Late")]}
            with record.open("a", encoding="utf-8") as history:
                history.write(json.dumps(turn) + "\n")
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", racing)
    seen, _ = await _walk(data)

    assert started
    assert [text for text in seen if not text.startswith("z")] == [
        *(f"Turn {index}" for index in range(5)),
        "Late",
    ]


@pytest.mark.parametrize(
    ("legacy", "output"),
    [(True, transport.MAX_FRAME), (True, 8), (False, 8)],
    ids=["legacy over the frame limit", "legacy", "item pages"],
)
async def test_a_reply_whose_text_alone_passes_a_page_shows_its_two_ends(
    data: Path, legacy: bool, output: int
) -> None:
    if legacy:
        (data / "synthetic-no-item-pages").touch()
    long = [_reply("y" * 900_000) for _ in range(3)]
    _save(data, [_user("Older")], [_user("Question"), *long, _step(output), _reply("Answer")])
    service, generation = CodexConversations(data), str(uuid.uuid4())

    page = await _page(service, generation, None)

    assert page.status == "complete" and page.failure == ""
    assert history_page_bytes(page.events) <= HISTORY_PAGE_BYTES
    older, question, note, answer = _texts(page)
    assert (older, question, answer) == ("Older", "Question", "Answer")
    assert note.startswith("Note from VIKI Agent")
    assert page.omitted_steps == 0 and page.next_before_uuid is None


async def test_two_ends_that_fit_a_page_stay_whole(data: Path) -> None:
    question = "Q" * (HISTORY_PAGE_BYTES * 55 // 100)  # whole, it can be sent again from its place
    _save(data, [_user(question), *[_reply("y" * 900_000) for _ in range(3)], _reply("Answer")])
    result = await _load(data)
    assert history_page_bytes(result.events) <= HISTORY_PAGE_BYTES
    first, note, answer = _texts(result)
    assert first == question and note.startswith("Note from VIKI Agent") and answer == "Answer"


async def test_one_answer_alone_can_be_larger_than_a_page(data: Path) -> None:
    _save(data, [_user("Question"), _reply("Head" + "x" * HISTORY_PAGE_BYTES + "Tail")])
    result = await _load(data)
    assert history_page_bytes(result.events) <= HISTORY_PAGE_BYTES
    question, note, answer = _texts(result)
    assert question == "Question" and note.startswith("Note from VIKI Agent")
    assert answer.startswith("Head") and answer.endswith("Tail")


async def test_a_slow_thread_does_not_lose_a_page_cut_inside_a_batch(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("viki_agent.conversations.codex._PAGE_DEADLINE_S", 5.9)
    (data / "synthetic-no-item-pages").touch()
    _save(data, *([_user(f"Turn {index}"), _reply("z" * 900_000)] for index in range(3)))
    real = transport.CodexRPC.call

    async def slow(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        if method == "thread/turns/list":
            await asyncio.sleep(2)
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", slow)
    service, generation = CodexConversations(data), str(uuid.uuid4())
    page = await _page(service, generation, None)

    assert page.status == "complete" and page.failure == ""
    assert _texts(page)[0] == "Turn 2" and page.next_before_uuid is not None
    monkeypatch.setattr(transport.CodexRPC, "call", real)
    older = await _page(service, generation, page.next_before_uuid)
    assert [text for text in _texts(older) if not text.startswith("z")] == ["Turn 0", "Turn 1"]


async def test_a_long_reply_to_a_returned_result_still_says_whose_result_came(data: Path) -> None:
    long = [_reply("y" * 900_000) for _ in range(3)]
    back = handed_back([("h1", "Claude Code", "finished")])
    _save(data, [_user(back), *long, _reply("Answer")])

    page = await _load(data)

    assert [e.TYPE for e in page.events] == [
        "handover.returned",
        "turn.started",
        "text.done",
        "text.done",
        "turn.done",
    ]
    note, answer = _texts(page)
    assert note.startswith("Note from VIKI Agent") and answer == "Answer"


def _chat(turns: int, *extra: dict[str, Any]) -> list[list[dict[str, Any]]]:
    return [
        [_user(f"Turn {index}"), *extra, _reply(f"Note {index}"), _reply(f"Answer {index}")]
        for index in range(turns)
    ]


async def test_a_whole_chat_is_read_by_one_app_server_in_few_calls(
    data: Path, servers: list[transport.CodexRPC], monkeypatch: pytest.MonkeyPatch
) -> None:
    _save(data, *_chat(45, _step()))
    calls = _calls(monkeypatch)

    page = await _whole(data)

    assert (page.status, page.next_before_uuid) == ("complete", None)
    assert _texts(page) == [
        f"{name} {index}" for index in range(45) for name in ("Turn", "Note", "Answer")
    ]
    # Three pages of whole turns, and the first turn in case the read breaks off.
    assert len(servers) == 1 and len(calls) == 4


async def test_before_the_messages_that_have_room_only_the_ends_of_a_turn_are_read(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _save(data, *_chat(250))
    calls = _calls(monkeypatch)
    turns: list[str] = []

    def enough(events: list[Event]) -> bool:
        turns.append(events[0].data()["text"])
        return len(turns) == 25

    page = await _whole(data, enough)

    # Twenty turns come at a time, so the fifteen after the last one asked for are whole as well.
    assert turns == [f"Turn {index}" for index in range(249, 224, -1)]
    assert _texts(page) == [
        f"{name} {index}"
        for index in range(250)
        for name in (("Turn", "Note", "Answer") if index >= 210 else ("Turn", "Answer"))
    ]
    assert [view for _, view in calls] == ["full", "summary", "full"] + ["summary"] * 3


async def test_a_whole_chat_with_large_turns_keeps_every_message(
    data: Path, servers: list[transport.CodexRPC]
) -> None:
    # Two of these fit in a frame, and twenty do not. The last one is over it alone.
    _save(data, *_chat(22, _step(100_000)), [_user("Huge"), _step(MiB), _reply("Done")])

    page = await _whole(data)

    assert page.status == "complete"
    assert _texts(page) == [
        *(f"{name} {index}" for index in range(22) for name in ("Turn", "Note", "Answer")),
        "Huge",
        "Done",
    ]
    assert not any(server.active for server in servers)


async def test_a_whole_chat_that_breaks_off_gives_its_newest_turns(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _save(data, *_chat(45))
    real = transport.CodexRPC.call
    asked = 0

    async def breaking(
        self: transport.CodexRPC, method: str, params: transport.Object | None = None
    ) -> transport.Object:
        nonlocal asked
        asked += method != "initialize"
        if asked == 3:
            raise transport.CodexRPCError("timeout")
        return await real(self, method, params)

    monkeypatch.setattr(transport.CodexRPC, "call", breaking)
    page = await _whole(data)

    # The chat's first message was read before the older turns were asked for.
    assert page.status == "partial"
    first, gap, *newest = exchanges([history_item(event) for event in page.events], "codex")
    assert first == Exchange("codex", "Turn 0", "Answer 0")
    assert gap == Gap(1)  # At least one more, and nobody counted them.
    assert newest == [
        Exchange("codex", f"Turn {n}", f"Note {n}\n\nAnswer {n}") for n in range(25, 45)
    ]


async def test_a_whole_chat_that_cannot_be_read_says_why(
    data: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert (await _whole(data)).status == "missing"
    _save(data, *_chat(2))
    late = await _whole(data, seconds=0)
    assert (late.status, late.failure) == ("unreadable", "timeout")
    service = CodexConversations(data)
    async with service._history:
        assert (await service.whole_history("chat", THREAD, lambda _: False, 0.1)).status == "busy"
    monkeypatch.setenv("VIKI_CODEX_CLI", str(data / "absent.exe"))
    page = await _whole(data)
    assert (page.status, page.failure, page.events) == ("unreadable", "missing_cli", [])
