"""A history page fits its byte budget and always carries the conversation's text.

The transcripts are generated here. A page over the budget takes fewer turns; a single turn over
it keeps every message and its newest steps, and says how many older ones it left out.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import pytest

from tests.test_server import EmptyCatalog, running
from tests.test_server_v2 import connected, history_data, subscribe
from viki_agent import catalog as catalog_module
from viki_agent import server
from viki_agent.catalog import (
    HISTORY_PAGE_BYTES,
    Catalog,
    HistoryPage,
    history_page_bytes,
    project_dir,
)
from viki_agent.events import Event, TextDone, UserMessage

VAULT = Path("C:/Vault")
SID = "aaaaaaaa-1111-4111-8111-111111111111"
SECRET = "sentinel-private-text"
WRAPPER = catalog_module._PAGE_WRAPPER_BYTES  # noqa: SLF001 - own module, own test


class _Transcript:
    def __init__(self) -> None:
        self.lines: list[dict[str, Any]] = []

    def entry(self, role: str, content: Any, **extra: Any) -> None:
        number = len(self.lines) + 1
        self.lines.append(
            {
                "type": role,
                "uuid": f"{number:08x}-1111-4111-8111-111111111111",
                "parentUuid": self.lines[-1]["uuid"] if self.lines else None,
                "isSidechain": False,
                "entrypoint": "cli",
                "timestamp": "2026-09-11T00:00:00.000Z",
                "message": {"id": f"msg_{number}", "role": role, "content": content},
                **extra,
            }
        )

    def use(self, tool_id: str, name: str = "Read", **tool_input: str) -> None:
        block = {"type": "tool_use", "id": tool_id, "name": name, "input": tool_input}
        self.entry("assistant", [block])

    def result(self, tool_id: str, text: str, **extra: Any) -> None:
        self.entry(
            "user", [{"type": "tool_result", "tool_use_id": tool_id, "content": text}], **extra
        )

    def turn(self, name: str, tools: int) -> None:
        """A prompt, `tools` calls with a preview-sized result and a note after every hundredth,
        then a reply."""
        self.entry("user", f"Question {name}")
        for index in range(tools):
            self.use(f"{name}-{index}", file_path="x.md")
            self.result(f"{name}-{index}", "r" * 1900)
            if index % 100 == 99:
                self.entry("assistant", [{"type": "text", "text": f"Note {name} {index}"}])
        self.entry("assistant", [{"type": "text", "text": f"Answer {name}"}])

    def reader(self, tmp_path: Path) -> Catalog:
        folder = project_dir(tmp_path / "home", VAULT)
        folder.mkdir(parents=True)
        text = "".join(json.dumps(line) + "\n" for line in self.lines)
        (folder / f"{SID}.jsonl").write_bytes(text.encode("utf-8"))
        return Catalog(tmp_path / "home", VAULT)


def _texts(events: list[Event]) -> list[str]:
    return [e.text for e in events if isinstance(e, UserMessage | TextDone)]


def _ids(events: list[Event], kind: str) -> list[str]:
    return [e.block_id for e in events if kind == e.TYPE]  # type: ignore[attr-defined]


def _walk(reader: Catalog) -> list[HistoryPage]:
    """Every page, newest first, each checked as the server would send it."""
    pages: list[HistoryPage] = []
    before: str | None = None
    while True:
        page = reader.history(SID, before_uuid=before)
        data = server._history_data(page, expects_transcript=True)  # noqa: SLF001
        assert "error" not in data
        assert len(json.dumps(data, separators=(",", ":"))) <= server.MAX_HISTORY_BYTES
        pages.append(page)
        if page.next_before_uuid is None:
            return pages
        before = page.next_before_uuid


def test_one_turn_over_the_budget_loads_with_every_message(tmp_path: Path) -> None:
    transcript = _Transcript()
    transcript.turn("old", 1)
    transcript.turn("big", 1600)  # over 3 MiB of previews
    reader = transcript.reader(tmp_path)

    newest, oldest = _walk(reader)

    notes = [f"Note big {n}" for n in range(99, 1600, 100)]
    assert _texts(newest.events) == ["Question big", *notes, "Answer big"]
    started = _ids(newest.events, "tool.started")
    assert started == _ids(newest.events, "tool.done")
    assert 0 < newest.omitted_steps < 1600
    assert started == [f"big-{n}" for n in range(newest.omitted_steps, 1600)]
    # One more step would not have fitted.
    pair = [e for e in newest.events if getattr(e, "block_id", "") == started[0]]
    one_step = history_page_bytes(pair) - 1
    assert WRAPPER + history_page_bytes(newest.events) + one_step > HISTORY_PAGE_BYTES
    data = server._history_data(newest, expects_transcript=True)  # noqa: SLF001
    assert data["omitted_steps"] == newest.omitted_steps

    assert _texts(oldest.events) == ["Question old", "Answer old"]
    assert oldest.omitted_steps == 0
    data = server._history_data(oldest, expects_transcript=True)  # noqa: SLF001
    assert "omitted_steps" not in data


def test_turns_that_do_not_fit_together_move_to_the_next_page(tmp_path: Path) -> None:
    """Four turns inside the entry bound, together over the byte budget: nothing is left out,
    lost or repeated on the way back."""
    transcript = _Transcript()
    for number in range(4):
        transcript.turn(str(number), 240)
    # Escaped on the wire, each of these previews costs twice its size: about 1 MiB a turn.
    for line in transcript.lines:
        content = line["message"]["content"]
        if isinstance(content, list) and content[0]["type"] == "tool_result":
            content[0]["content"] = "漢" * 640
    pages = _walk(transcript.reader(tmp_path))

    assert len(pages) > 1
    assert all(page.omitted_steps == 0 for page in pages)
    events = [event for page in reversed(pages) for event in page.events]
    questions = [text for text in _texts(events) if text.startswith("Question")]
    assert questions == [f"Question {n}" for n in range(4)]
    expected = [f"{turn}-{n}" for turn in range(4) for n in range(240)]
    assert _ids(events, "tool.started") == _ids(events, "tool.done") == expected


def test_a_step_leaves_whole_whatever_its_kind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A subagent's start and close, a thinking block and a call that never got a result are
    steps too, and each counts once."""
    transcript = _Transcript()
    transcript.entry("user", "Question")
    transcript.entry("assistant", [{"type": "thinking", "thinking": "t" * 900}])
    transcript.use("agent", "Agent", subagent_type="Explore", description="d" * 900)
    transcript.use("lone", file_path="x" * 900)
    transcript.result("agent", "done")
    transcript.use("last", file_path="x.md")
    transcript.result("last", "ok")
    transcript.entry("assistant", [{"type": "text", "text": "Answer"}])
    reader = transcript.reader(tmp_path)
    whole = reader.history(SID)
    assert whole.omitted_steps == 0
    kept = [
        e
        for e in whole.events
        if isinstance(e, UserMessage | TextDone) or getattr(e, "block_id", "") == "last"
    ]

    monkeypatch.setattr(catalog_module, "HISTORY_PAGE_BYTES", WRAPPER + history_page_bytes(kept))
    page = reader.history(SID)

    assert page.events == kept
    assert page.omitted_steps == 3


def test_the_page_before_the_oldest_entry_is_empty(tmp_path: Path) -> None:
    transcript = _Transcript()
    transcript.turn("only", 0)
    reader = transcript.reader(tmp_path)
    page = reader.history(SID, before_uuid=transcript.lines[0]["uuid"])
    assert page == HistoryPage(events=[], next_before_uuid=None)


def test_the_size_covers_the_page_the_server_sends() -> None:
    events: list[Event] = [UserMessage(text='漢"\\\n' * 50), TextDone(block_id="b", text="ok")]
    page = HistoryPage(events, SID, "partial", "tail_budget", omitted_steps=10**9)
    data = server._history_data(page, expects_transcript=True)  # noqa: SLF001
    assert len(json.dumps(data, separators=(",", ":"))) <= WRAPPER + history_page_bytes(events)
    assert server.MAX_HISTORY_BYTES == HISTORY_PAGE_BYTES == 2 << 20


# --- a load that fails says why, once ------------------------------------------------------------


class _Answer(EmptyCatalog):
    """history() answers with one page, or raises."""

    def __init__(self, tmp_path: Path, page: HistoryPage | Exception) -> None:
        super().__init__(tmp_path / "home", tmp_path / "vault")
        self.page = page

    def exists(self, session_id: str) -> bool:
        return True

    def history(self, session_id: str, **_kwargs: Any) -> HistoryPage:
        if isinstance(self.page, Exception):
            raise self.page
        return self.page


@pytest.mark.parametrize(
    ("page", "error", "code"),
    [
        (HistoryPage([], None, "unreadable"), "unavailable", "unavailable"),
        (HistoryPage([], None, "missing"), "transcript_missing", "transcript_missing"),
        (
            HistoryPage([UserMessage(text=SECRET * 100_000)], None),
            "too_large",
            "too_large",
        ),
        (ValueError(SECRET), "unavailable", "ValueError"),
        # The reader that named the failure logged it, and a busy reader has not failed.
        (HistoryPage([], None, "unreadable", failure="timeout"), "unavailable", None),
        (HistoryPage([], None, "busy"), "busy", None),
    ],
    ids=["unreadable", "missing", "too_large", "raised", "already_logged", "busy"],
)
def test_a_failed_load_logs_one_code(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    page: HistoryPage | Exception,
    error: str,
    code: str | None,
) -> None:
    with (
        caplog.at_level(logging.WARNING),
        running(tmp_path, catalog=_Answer(tmp_path, page)) as app,
        connected(app.client) as (ws, _),
    ):
        data = history_data(ws, subscribe(ws)[-1])

    assert data == {"events": [], "next_before_uuid": None, "error": error}
    lines = [r.getMessage() for r in caplog.records if "history" in r.getMessage()]
    assert lines == ([] if code is None else [f"a history page did not load: code={code}"])
    assert SECRET not in caplog.text


def test_an_unreadable_transcript_logs_one_code(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    transcript = _Transcript()
    transcript.turn("only", 0)
    reader = transcript.reader(tmp_path)

    def refuse(path: Path) -> list[dict[str, Any]]:
        raise PermissionError(str(path))

    monkeypatch.setattr(catalog_module, "_read_entries", refuse)
    with caplog.at_level(logging.WARNING):
        page = reader.history(SID)

    assert (page.status, page.failure) == ("unreadable", "read_failed")
    assert [r.getMessage() for r in caplog.records] == [
        "a chat's history could not be read: code=read_failed"
    ]
