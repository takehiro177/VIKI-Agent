"""A chat can be read without starting its agent."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
import uuid
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest

from viki_agent import protection
from viki_agent.catalog import HISTORY_PAGE_BYTES, UNREAD, HistoryPage, history_page_bytes
from viki_agent.conversations.continuation import Exchange, quote
from viki_agent.conversations.handovers import handed_back, handed_over
from viki_agent.drivers.kit import chat_log
from viki_agent.drivers.kit.chat_log import ChatLogs
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.events import (
    ContextUpdated,
    Error,
    Event,
    HandoverDone,
    HandoverReturned,
    HandoverStart,
    TextDelta,
    TextDone,
    ThinkingDone,
    ToolDone,
    ToolRow,
    ToolStarted,
    TurnDone,
    TurnStarted,
    Usage,
    UserMessage,
)
from viki_agent.storage import ProviderSessionRow

HANG_GUARD_S = 30
AGENT = PROVIDERS[0]
SID = "33333333-3333-4333-8333-333333333333"
OTHER = "44444444-4444-4444-8444-444444444444"
GENERATION = "55555555-5555-4555-8555-555555555555"
AT = "2026-01-02T01:02:03.456Z"
LATER = "2026-01-02T01:02:03.457Z"
DONE = TurnDone(status="success", usage=Usage(output_tokens=3), duration_ms=87)
ANSWER = TextDone(block_id="answer", text="Finished")


@pytest.fixture
def folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    data = tmp_path / "data"
    protection.create_private_directory(data)
    monkeypatch.setattr(chat_log, "_now", lambda: AT)
    return data / "chats" / AGENT.id


def binding(sid: str) -> ProviderSessionRow:
    return ProviderSessionRow(
        provider=AGENT.id,
        session_id=sid,
        thread_id="thread",
        scope="scope",
        rooted=False,
        created_at=AT,
        app_tools=False,
    )


async def page(
    logs: ChatLogs, sid: str = SID, *, before: str | None = None, until: str | None = None
) -> HistoryPage:
    return await logs.page(sid, "thread", GENERATION, before_uuid=before, until=until)


def messages(result: HistoryPage) -> list[str]:
    return [e.text for e in result.events if isinstance(e, UserMessage)]


async def test_sending_waits_for_the_notes_and_syncs_before_returning(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = folder / f"{SID}.jsonl"
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    assert logs.log(SID) is log
    assert log.full() is None
    synced: list[bytes] = []
    real = os.fsync
    loop_thread = threading.get_ident()

    def sync(fd: int) -> None:
        assert threading.get_ident() != loop_thread
        real(fd)
        if path.is_file() and os.path.samestat(os.fstat(fd), path.stat()):
            synced.append(path.read_bytes())

    monkeypatch.setattr(os, "fsync", sync)
    await log.sending("first", 0)
    assert b"first" in synced[-1]
    log.note(TextDelta(block_id="answer", text="discard"))
    log.note(ContextUpdated(context_percent=25))
    step = ToolStarted(block_id="tool", tool="Read", row=ToolRow(head="Read"))
    end = ToolDone(block_id="tool", is_error=False, summary="Read", preview="file")
    for event in [step, end, ANSWER, DONE]:
        log.note(event)
    await log.sending("next", 2)
    assert synced[-1] == path.read_bytes()
    assert b"discard" not in synced[-1] and b"context.updated" not in synced[-1]
    version, *entries = [json.loads(line) for line in synced[-1].splitlines()]
    assert version == {"version": 1}
    assert len(entries) == 6 and all(entry["at"] == AT for entry in entries)
    events = (await page(logs)).events
    assert events[0] == UserMessage(text="first", at=AT)
    assert isinstance(events[1], TurnStarted)
    assert events[2:6] == [step, end, ANSWER, DONE]
    assert isinstance(events[6], UserMessage) and len(events[6].unavailable_attachments) == 2
    assert isinstance(events[7], TurnStarted) and events[7] != events[1]
    assert len(events) == 8


async def test_a_record_is_made_before_the_first_message(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.create()
    assert await page(ChatLogs(folder, AGENT)) == HistoryPage([], None)  # after a restart
    await log.create()
    await log.sending("first", 0)
    assert messages(await page(logs)) == ["first"]


@pytest.mark.parametrize("begun", [False, True], ids=["before the writer", "as it writes"])
async def test_what_comes_while_the_record_is_made_holds_up_nobody(
    folder: Path, begun: bool
) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    making = asyncio.create_task(log.create())
    for _ in range(2 if begun else 1):
        await asyncio.sleep(0)
    log.note(Error(code="crashed", message="Gone.", recoverable=True))  # it has no turn to follow
    log.note(TurnStarted(turn_id=OTHER))
    log.note(ANSWER)
    log.note(DONE)
    async with asyncio.timeout(HANG_GUARD_S):
        await making
        await log.flush()
    assert await page(logs) == HistoryPage([TurnStarted(turn_id=OTHER), ANSWER, DONE], None)
    log.note(Error(code="crashed", message="Gone.", recoverable=True))
    await log.sending("first", 0)
    assert messages(await page(logs)) == ["first"]


async def test_a_record_that_cannot_be_made_says_so(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*args: object) -> int:
        raise OSError("full")

    monkeypatch.setattr(chat_log, "_append", refuse)
    log, lost = ChatLogs(folder, AGENT).log(SID), []
    log.on_failed = lambda: lost.append(1)
    for _ in range(2):
        with pytest.raises(OSError):
            await log.create()
    await asyncio.sleep(0)
    assert lost == [1] and log.failed


async def test_only_the_records_own_reads_wait_for_its_writer(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    logs = ChatLogs(folder, AGENT)
    one, two = logs.log(SID), logs.log(OTHER)
    await one.sending("one", 0)
    await two.sending("two", 0)
    monkeypatch.setattr(chat_log, "_QUEUE_BYTES", 1024)
    entered, release = asyncio.Event(), threading.Event()
    loop = asyncio.get_running_loop()
    real = chat_log._append

    def hold(path: Path, *args: Any) -> Any:
        if path.stem == SID:
            loop.call_soon_threadsafe(entered.set)
            assert release.wait(HANG_GUARD_S)
        return real(path, *args)

    monkeypatch.setattr(chat_log, "_append", hold)
    async with asyncio.timeout(HANG_GUARD_S):
        one.note(TextDone(block_id="long", text="x" * 2048))
        wait = one.full()
        assert wait is not None
        try:
            await entered.wait()
            one.note(DONE)
            reading = asyncio.create_task(page(logs))
            listing = asyncio.create_task(logs.listing([binding(SID)]))
            two.note(DONE)
            assert messages(await page(logs, OTHER)) == ["two"]
            assert not reading.done() and not listing.done()
        finally:
            release.set()
        await wait
        assert (await reading).events[-1] == DONE
        assert (await listing)[0].first_prompt == "one"
        assert one.full() is None


@pytest.mark.parametrize("where", ["write", "sync", "folder"])
async def test_disk_failure_is_final(
    folder: Path, where: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    log = ChatLogs(folder, AGENT).log(SID)
    if where == "folder":
        folder.parent.write_bytes(b"occupied")
    else:
        await log.sending("one", 0)
        log.note(DONE)
        await log.flush()

    def refuse(*args: Any) -> None:
        raise OSError

    with monkeypatch.context() as patch:
        if where == "write":
            patch.setattr(chat_log, "_append", refuse)
        if where == "sync":
            patch.setattr(os, "fsync", refuse)
        with pytest.raises(OSError):
            await log.sending("two", 0)
    assert log.failed
    log.note(ANSWER)
    await log.flush()
    with pytest.raises(OSError):
        await log.sending("three", 0)
    if where != "folder":
        raw = (folder / f"{SID}.jsonl").read_bytes()
        assert b"three" not in raw and b"Finished" not in raw


async def test_the_chats_next_process_tries_a_refused_record_again(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*args: Any) -> None:
        raise OSError

    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("one", 0)
    with monkeypatch.context() as patch:
        patch.setattr(chat_log, "_append", refuse)
        log.note(DONE)
        await log.flush()
    again = logs.log(SID)
    assert log.failed and again is not log and logs.log(SID) is again
    await again.sending("two", 0)
    events = (await page(logs)).events
    assert [e.text for e in events if isinstance(e, UserMessage)] == ["one", "two"]
    assert [e.status for e in events if isinstance(e, TurnDone)] == ["cancelled"]
    with pytest.raises(OSError):
        await log.sending("late", 0)


async def test_crash_keeps_the_message_and_a_later_send_opens_its_own_turn(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    await logs.log(SID).sending("unknown", 0)
    live = await page(logs)
    assert messages(live) == ["unknown"] and isinstance(live.events[-1], TurnStarted)
    path = folder / f"{SID}.jsonl"
    with path.open("ab") as file:
        file.write(b'{"at":"torn')
    again = ChatLogs(folder, AGENT)
    stopped = [*live.events, TurnDone(status="cancelled", usage=Usage())]
    assert (await page(again)).events == stopped
    await again.log(SID).sending("new", 0)
    again.log(SID).note(DONE)
    result = await page(again)
    assert result.status == "complete" and result.events[:3] == stopped
    assert messages(result) == ["unknown", "new"]
    assert isinstance(result.events[4], TurnStarted) and result.events[5:] == [DONE]


def test_reverse_read_at_every_possible_chunk_boundary(monkeypatch: pytest.MonkeyPatch) -> None:
    records = [b"first", b"second", b"third entry"]
    raw = chat_log._HEADER + b"\n".join(records) + b"\ntorn"
    for chunk in range(1, len(raw)):
        monkeypatch.setattr(chat_log, "_CHUNK", chunk)
        assert list(chat_log._lines(BytesIO(raw), len(raw))) == [
            (raw.index(line), line) for line in reversed(records)
        ]


async def test_a_torn_version_can_be_completed_before_the_first_send(folder: Path) -> None:
    protection.create_private_directory(folder.parent)
    protection.create_private_directory(folder)
    path = folder / f"{SID}.jsonl"
    path.touch(mode=0o600)
    path.write_bytes(chat_log._HEADER[:5])
    logs = ChatLogs(folder, AGENT)
    await logs.log(SID).sending("opening", 0)
    assert messages(await page(logs)) == ["opening"]


async def test_a_record_that_someone_else_writes_to_is_left_alone(folder: Path) -> None:
    log = ChatLogs(folder, AGENT).log(SID)
    await log.sending("first", 0)
    path = folder / f"{SID}.jsonl"
    with path.open("ab") as file:
        file.write(b'{"type":"refused","at":"2026-01-02T01:02:03.456Z"}\n')
    before = path.read_bytes()
    with pytest.raises(OSError):
        await log.sending("second", 0)
    assert log.failed and path.read_bytes() == before


async def test_a_message_after_the_file_disappears_cannot_replace_it(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("opening", 0)
    log.note(DONE)
    await log.flush()
    path = folder / f"{SID}.jsonl"
    path.unlink()
    with pytest.raises(OSError):
        await log.sending("later", 0)
    assert not path.exists() and (await page(logs)).status == "missing"


async def test_a_bad_binding_cannot_name_a_file_or_hide_the_other_rows(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    await logs.log(SID).sending("opening", 0)
    assert (await page(logs, "../peer")).status == "unreadable"
    bad, good = await logs.listing([binding("../peer"), binding(SID)])
    assert not bad.first_prompt and good.first_prompt == "opening"


async def test_large_bursts_cannot_grow_the_queue_without_limit(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    log = ChatLogs(folder, AGENT).log(SID)
    await log.sending("ask", 0)
    monkeypatch.setattr(chat_log, "_MAX_QUEUED_BYTES", 8192)
    for i in range(50):
        log.note(TextDone(block_id=str(i), text="x" * 8192))
    assert log.failed
    await log.flush()
    assert b"xxxx" not in (folder / f"{SID}.jsonl").read_bytes()


async def test_history_keeps_tool_metadata_and_the_reason_a_turn_failed(folder: Path) -> None:
    log = ChatLogs(folder, AGENT).log(SID)
    await log.sending("ask", 0)
    steps = [
        ToolStarted(
            block_id="a",
            tool="work",
            row=ToolRow(head="Ask"),
            handover=HandoverStart(tool="hand_over", agent=AGENT.id, title="review"),
        ),
        ToolDone(
            block_id="a",
            summary="done",
            preview="",
            is_error=False,
            handover=HandoverDone(handover="h1", states=(("h1", "finished"),)),
        ),
        TurnDone(status="error", usage=Usage()),
        Error(code="bad_request", recoverable=True, message="No more work"),
    ]
    for step in steps:
        log.note(step)
    await log.flush()
    assert (await page(ChatLogs(folder, AGENT))).events[2:] == steps


async def test_messages_join_in_place_and_an_agent_can_begin_a_reply(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending(handed_over("task", AGENT.id, "title"), 0)
    log.note(ANSWER)
    earlier = Exchange(AGENT.id, "ask", "reply")
    await log.sending("continue" + quote([earlier]), 0)
    log.note(DONE)
    start = TurnStarted(turn_id="spontaneous")
    log.note(start)
    log.note(ANSWER)
    log.note(DONE)
    await log.sending(handed_back([("h1", AGENT.name, "finished")]), 0)
    log.note(DONE)
    events = (await page(logs)).events
    assert events[0] == UserMessage(text="task", at=AT, from_agent=AGENT.id, from_title="title")
    assert isinstance(events[1], TurnStarted)
    assert events[2:8] == [
        ANSWER,
        UserMessage(text="continue", at=AT, earlier=(earlier,)),
        DONE,
        start,
        ANSWER,
        DONE,
    ]
    assert events[8] == HandoverReturned(ended=(("h1", "finished"),), at=AT)
    assert isinstance(events[9], TurnStarted) and events[10:] == [DONE]


async def test_words_that_came_before_a_joined_message_stay_before_it(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("Start", 0)
    log.note(TextDone(block_id="words", text="First"))  # as far as it was when the next one came
    await log.sending("Add a note", 0)
    for path in (None, folder / f"{SID}.jsonl"):
        if path is not None:  # the app went down here: the early words are kept
            logs = ChatLogs(folder, AGENT)
        events = (await page(logs)).events
        assert [getattr(e, "text", e.TYPE) for e in events[:4]] == [
            "Start",
            "turn.started",
            "First",
            "Add a note",
        ]
    later = TextDone(block_id="more", text="Done")
    for event in (TextDone(block_id="words", text="First, second"), later, DONE):
        log.note(event)
    await log.flush()
    events = (await page(ChatLogs(folder, AGENT))).events
    assert [getattr(e, "text", e.TYPE) for e in events] == [
        "Start",
        "turn.started",
        "First, second",
        "Add a note",
        "Done",
        "turn.done",
    ]


async def test_a_record_that_fails_says_so_at_once_and_only_once(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    log = ChatLogs(folder, AGENT).log(SID)
    told: list[bool] = []
    log.on_failed = lambda: told.append(log.failed)
    await log.sending("first", 0)
    assert told == []

    def full(*args: object) -> int:
        raise OSError("disk full")

    monkeypatch.setattr(chat_log, "_append", full)
    log.note(ANSWER)
    async with asyncio.timeout(HANG_GUARD_S):
        while not told:
            await asyncio.sleep(0)
    log.note(DONE)
    with pytest.raises(OSError):
        await log.sending("second", 0)
    await asyncio.sleep(0)
    assert told == [True]


async def test_a_message_the_reply_did_not_take_is_left_out(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("one", 0)
    await log.sending("joined", 0)
    await log.sending("not taken", 0)
    log.note(ANSWER)
    log.refused()
    log.note(DONE)
    await log.sending("not taken", 0)
    log.note(DONE)
    events = (await page(logs)).events
    assert [e.text for e in events if isinstance(e, UserMessage)] == [
        "one",
        "joined",
        "not taken",
    ]
    assert [e for e in events if isinstance(e, TextDone | TurnDone)] == [ANSWER, DONE, DONE]


async def test_pages_cut_at_turns_and_scope_the_cursor(
    folder: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    for index in range(22):
        await log.sending(str(index), 0)
        log.note(ANSWER)
        log.note(DONE)
    monkeypatch.setattr(chat_log, "_now", lambda: LATER)
    await log.sending("live", 0)
    result = await page(logs, until="2026-01-02T10:02:03.457+09:00")
    assert messages(result) == [str(n) for n in range(2, 22)]
    assert len(result.events) == 80
    cursor = result.next_before_uuid
    assert cursor and str(uuid.UUID(cursor)) == cursor
    log.note(DONE)
    older = await page(logs, before=cursor)
    assert messages(older) == ["0", "1"] and older.next_before_uuid is None
    assert (await page(logs, OTHER, before=cursor)).failure == "stale_cursor"
    wrong = await logs.page(SID, "thread", OTHER, before_uuid=cursor, until=None)
    assert wrong.status == "unreadable" and wrong.failure == "stale_cursor"
    assert "stale_cursor" in caplog.text
    assert not any(value in caplog.text for value in (SID, OTHER, GENERATION, cursor))


async def test_big_turn_drops_whole_steps_before_messages(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("older", 0)
    log.note(DONE)
    await log.sending("ask", 0)
    log.note(ToolStarted(block_id="t", tool="Read", row=ToolRow(head="Read")))
    log.note(ThinkingDone(block_id="b", text="x" * 400, duration_ms=10))
    log.note(ToolDone(block_id="t", summary="ok", preview="a" * HISTORY_PAGE_BYTES, is_error=False))
    log.note(ANSWER)
    log.note(DONE)
    result = await page(logs)
    assert history_page_bytes(result.events) <= HISTORY_PAGE_BYTES
    assert result.omitted_steps == 1 and messages(result) == ["ask"]
    assert [e.TYPE for e in result.events] == [
        "user.message",
        "turn.started",
        "thinking.done",
        "text.done",
        "turn.done",
    ]
    assert messages(await page(logs, before=result.next_before_uuid)) == ["older"]

    await log.sending("more", 0)
    log.note(TextDone(block_id="long", text="\U0001f30d" * 300_000 + "end"))
    log.note(DONE)
    result = await page(logs)
    assert messages(result) == ["more"]
    assert history_page_bytes(result.events) <= HISTORY_PAGE_BYTES
    assert result.events[-1] == DONE
    assert isinstance(result.events[-2], TextDone) and result.events[-2].text.endswith("end")


async def test_whole_reads_newest_first_and_stops_at_enough(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    for text in ("first", "second", "third", "last"):
        await log.sending(text, 0)
        log.note(ANSWER)
        log.note(DONE)
    seen: list[str] = []

    def enough(events: list[Event]) -> bool:
        assert isinstance(events[0], UserMessage)
        seen.append(events[0].text)
        return len(seen) == 2

    result = await logs.whole_history(SID, "thread", enough, 30)
    assert seen == ["last", "third"]
    assert result.status == "partial" and UNREAD in result.events
    assert messages(result) == ["first", "", "third", "last"]
    assert (await logs.whole_history(SID, "thread", lambda _: False, 30)).events == (
        await page(logs)
    ).events


async def test_listing_uses_only_the_ends_and_keeps_a_row_without_a_file(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending(handed_over("start\n  here", AGENT.id), 0)
    log.note(TextDone(block_id="middle", text="x" * (1 << 20)))
    monkeypatch.setattr(chat_log, "_now", lambda: LATER)
    log.note(DONE)
    await log.flush()

    class Measured(BytesIO):
        taken = 0

        def read(self, size: int | None = -1, /) -> bytes:
            data = super().read(size)
            self.taken += len(data)
            return data

        def readline(self, size: int | None = -1, /) -> bytes:
            data = super().readline(size)
            self.taken += len(data)
            return data

    saved = Measured((folder / f"{SID}.jsonl").read_bytes())

    def opened(path: Path) -> Measured:
        if path.stem != SID:
            raise FileNotFoundError
        return saved

    monkeypatch.setattr(chat_log, "_file", opened)
    row, empty = await logs.listing([binding(SID), binding(OTHER)])
    assert 0 < saved.taken < 128 << 10
    assert row.title == row.first_prompt == "start here"
    assert row.modified == LATER and row.provider == AGENT.id
    assert empty.title == f"{AGENT.name} chat" and empty.session_id == OTHER
    assert empty.modified == AT
    assert await logs.preview_skills(folder) is None


async def test_a_damaged_head_does_not_hide_the_tail_or_count_a_gap_twice(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("first", 0)
    log.note(DONE)
    monkeypatch.setattr(chat_log, "_now", lambda: LATER)
    await log.sending("last", 0)
    log.note(DONE)
    await log.flush()
    path = folder / f"{SID}.jsonl"
    lines = path.read_bytes().splitlines(keepends=True)
    lines[1] = b"broken\n"
    path.write_bytes(b"".join(lines))

    again = ChatLogs(folder, AGENT)
    result = await page(again)
    assert result.status == "partial" and messages(result) == ["last"]
    whole = await again.whole_history(SID, "thread", lambda _: True, 30)
    assert whole.status == "partial" and whole.events == [UNREAD, *result.events]
    (row,) = await again.listing([binding(SID)])
    assert not row.first_prompt and row.modified == LATER


async def test_whole_keeps_completed_turns_when_the_budget_runs_out(
    folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    for text in ("older", "newer"):
        await log.sending(text, 0)
        log.note(DONE)
    now = 1.0
    monkeypatch.setattr(chat_log, "monotonic", lambda: now)

    def advance(_: list[Event]) -> bool:
        nonlocal now
        now += 2
        return False

    whole = await logs.whole_history(SID, "thread", advance, 1)
    assert whole.status == "partial" and messages(whole) == ["", "newer"]


async def test_a_read_sees_one_snapshot_even_when_the_file_grows(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("before", 0)
    log.note(DONE)
    entered, release = asyncio.Event(), threading.Event()
    loop = asyncio.get_running_loop()

    def enough(events: list[Event]) -> bool:
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(HANG_GUARD_S)
        return False

    async with asyncio.timeout(HANG_GUARD_S):
        reading = asyncio.create_task(logs.whole_history(SID, "thread", enough, 30))
        try:
            await entered.wait()
            await log.sending("after", 0)
        finally:
            release.set()
        assert messages(await reading) == ["before"]
        assert messages(await page(logs)) == ["before", "after"]


async def test_no_record_lost_record_and_an_unknown_version(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    log.note(DONE)  # stopped before a first send
    await log.flush()
    assert not folder.exists()
    assert await logs.page(SID, None, GENERATION, before_uuid=None, until=None) == HistoryPage(
        [], None
    )
    assert (await page(logs)).status == "missing"
    await log.sending("one", 0)
    path = folder / f"{SID}.jsonl"
    path.write_bytes(b'{"version":2}\n')
    assert (await page(logs)).status == "unreadable"
    with pytest.raises(OSError):
        await log.sending("next", 0)
    assert path.read_bytes() == b'{"version":2}\n'
    path.unlink()
    assert (await page(logs)).status == "missing"


async def test_only_a_private_regular_file_can_be_read_or_extended(folder: Path) -> None:
    logs = ChatLogs(folder, AGENT)
    log = logs.log(SID)
    await log.sending("one", 0)
    path = folder / f"{SID}.jsonl"
    protection.require_private_directory(folder.parent)
    protection.require_private_directory(folder)
    protection.require_private_file(path)
    if sys.platform != "win32":
        assert path.stat().st_mode & 0o777 == 0o600
        assert folder.stat().st_mode & 0o777 == 0o700
    other = folder / f"{OTHER}.jsonl"
    other.hardlink_to(path)
    assert (await page(logs, OTHER)).status == "unreadable"
    with pytest.raises(OSError):
        await log.sending("two", 0)
    assert b"two" not in path.read_bytes()


@pytest.mark.parametrize("leaf", ["chats", "provider", "file"])
async def test_no_link_is_followed(folder: Path, leaf: str) -> None:
    target = folder.parent.parent / "target"
    protection.create_private_directory(target)
    path = folder / f"{SID}.jsonl"
    if leaf != "chats":
        protection.create_private_directory(folder.parent)
    if leaf == "file":
        protection.create_private_directory(folder)
        target = target / "other"
        target.touch(mode=0o600)
    link = {"chats": folder.parent, "provider": folder, "file": path}[leaf]
    if sys.platform != "win32":
        link.symlink_to(target, target_is_directory=leaf != "file")
    elif leaf == "file":
        link.hardlink_to(target)
    else:
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    logs = ChatLogs(folder, AGENT)
    with pytest.raises(OSError):
        await logs.log(SID).sending("no", 0)
    assert (await page(logs)).status == "unreadable"
    if leaf == "file":
        assert not target.read_bytes()
    else:
        assert not list(target.iterdir())
