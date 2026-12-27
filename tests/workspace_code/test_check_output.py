"""The bounded output buffer of a check run."""

from __future__ import annotations

import codecs
import sys
import tracemalloc
from functools import partial

import pytest

from viki_agent.code import check_output
from viki_agent.code.check_output import (
    MAX_ANSWER_BYTES,
    MAX_HELD_BYTES,
    TAIL_BYTES,
    OutputBuffer,
    Slice,
    decode_window,
    read_stored,
)

KANA = "あ".encode()  # three bytes: E3 81 82
CHUNK = 65_536


@pytest.fixture(autouse=True)
def _no_code_page(monkeypatch: pytest.MonkeyPatch) -> None:
    """As off Windows, on every computer; a test of a code page sets its own."""
    monkeypatch.setattr(check_output, "_oem_decode", None)


def test_the_buffer_holds_at_most_two_mib() -> None:
    buffer = OutputBuffer()
    cursor = 0
    tracemalloc.start()
    try:
        baseline, _ = tracemalloc.get_traced_memory()
        tracemalloc.reset_peak()
        for index in range(800):
            buffer.append(bytes([65 + index % 26]) * CHUNK)
            assert buffer.end - buffer.read(0).start <= MAX_HELD_BYTES
            if index % 8 == 7:
                cursor = buffer.read(cursor).next
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert buffer.end == 800 * CHUNK
    assert buffer.end - buffer.read(0).start == MAX_HELD_BYTES
    assert peak - baseline < 3 * 1024 * 1024


def test_offsets_follow_the_bytes_across_drops() -> None:
    buffer = OutputBuffer()
    buffer.append(b"a" * MAX_HELD_BYTES)
    assert buffer.end == MAX_HELD_BYTES
    first = buffer.read(0)
    assert (first.start, first.next, first.dropped) == (0, MAX_ANSWER_BYTES, False)

    buffer.append(b"b" * 10)
    assert buffer.end == MAX_HELD_BYTES + 10
    again = buffer.read(0)
    assert again.dropped is True
    assert (again.start, again.next) == (10, 10 + MAX_ANSWER_BYTES)
    assert buffer.read(10).dropped is False


def test_a_chunk_larger_than_the_buffer_keeps_its_end() -> None:
    buffer = OutputBuffer()
    buffer.append(b"x" * (MAX_HELD_BYTES + 5))
    assert (buffer.read(0).start, buffer.end) == (5, MAX_HELD_BYTES + 5)


def test_a_reader_at_the_end_waits_there() -> None:
    buffer = OutputBuffer()
    buffer.append(b"abc")
    assert buffer.read(3) == Slice(3, 3, "", False)
    assert buffer.read(99) == Slice(3, 3, "", False)
    buffer.append(b"d")
    assert buffer.read(3).text == "d"


def test_small_appends_read_back_in_order() -> None:
    buffer = OutputBuffer()
    for byte in b"hello world":
        buffer.append(bytes([byte]))
    assert buffer.read(0) == Slice(0, 11, "hello world", False)
    assert buffer.read(6).text == "world"


def test_a_character_split_across_appends_is_never_split_while_open() -> None:
    buffer = OutputBuffer()
    buffer.append(b"x" + KANA[:2])
    held_back = buffer.read(0)
    assert (held_back.text, held_back.next) == ("x", 1)
    buffer.append(KANA[2:])
    rest = buffer.read(held_back.next)
    assert (rest.text, rest.next) == ("あ", 4)


def test_a_character_split_by_the_answer_cap_is_never_split_while_open() -> None:
    buffer = OutputBuffer()
    buffer.append(b"x" * (MAX_ANSWER_BYTES - 1) + KANA + b"y")
    first = buffer.read(0)
    assert first.text == "x" * (MAX_ANSWER_BYTES - 1)
    assert first.next == MAX_ANSWER_BYTES - 1
    second = buffer.read(first.next)
    assert second.text == "あy"
    assert second.next == buffer.end


def test_an_incomplete_character_is_replaced_only_when_final() -> None:
    buffer = OutputBuffer()
    buffer.append(b"ok" + KANA[:2])
    assert buffer.read(0).text == "ok"
    buffer.close()
    last = buffer.read(0)
    assert (last.text, last.next) == ("ok�", 4)


def test_a_closed_buffer_not_yet_read_to_the_end_is_not_final() -> None:
    buffer = OutputBuffer()
    buffer.append(b"x" * (MAX_ANSWER_BYTES - 1) + KANA)
    buffer.close()
    first = buffer.read(0)
    assert first.next == MAX_ANSWER_BYTES - 1
    assert buffer.read(first.next).text == "あ"


def test_leading_continuation_bytes_are_skipped_after_a_drop() -> None:
    buffer = OutputBuffer()
    buffer.append("é".encode() * (MAX_HELD_BYTES // 2) + b"a")
    answer = buffer.read(0)  # the drop cut the first character in two
    assert answer.dropped is True
    assert answer.start == 1
    # the window is the skipped byte, 131,071 characters and half of the next one
    assert answer.text == "é" * ((MAX_ANSWER_BYTES - 2) // 2)
    assert answer.next == 1 + 1 + len(answer.text.encode())


def test_tail_is_the_last_bytes() -> None:
    buffer = OutputBuffer()
    assert buffer.tail() == b""
    buffer.append(b"abc")
    assert buffer.tail() == b"abc"
    buffer.append(bytes(range(256)) * (TAIL_BYTES // 256 + 3))
    expected = (b"abc" + bytes(range(256)) * (TAIL_BYTES // 256 + 3))[-TAIL_BYTES:]
    assert buffer.tail() == expected


def test_read_stored_continues_a_live_readers_offset() -> None:
    buffer = OutputBuffer()
    buffer.append("one あ ".encode())
    seen = buffer.read(0)
    buffer.append("two い".encode())
    buffer.close()
    stored = read_stored(buffer.tail(), buffer.end, seen.next)
    assert stored.dropped is False
    assert stored.start == seen.next
    assert seen.text + stored.text == "one あ two い"
    assert stored.next == buffer.end


def test_read_stored_marks_a_drop_and_starts_at_the_tail() -> None:
    tail = KANA[1:] + b"end"  # starts inside a character
    answer = read_stored(tail, 1000, 0)
    assert answer.dropped is True
    assert answer.start == 1000 - len(tail)
    assert answer.text == "end"
    assert answer.next == 1000


def test_read_stored_is_final_so_a_cut_character_is_replaced() -> None:
    answer = read_stored(b"ab" + KANA[:2], 4, 0)
    assert (answer.text, answer.next) == ("ab�", 4)


def test_read_stored_of_nothing() -> None:
    assert read_stored(b"", 0, 0) == Slice(0, 0, "", False)
    assert read_stored(b"", 0, 5) == Slice(0, 0, "", False)


def test_decode_window_skips_up_to_three_leading_continuation_bytes() -> None:
    assert decode_window(b"\x80\x81\x82a", cut=True, final=False) == ("a", 4)
    # a fourth continuation byte is not a cut character's rest; it decodes as a replacement
    assert decode_window(b"\x80\x80\x80\x80a", cut=True, final=True) == ("�a", 5)


def test_decode_window_leaves_an_incomplete_sequence_unless_final() -> None:
    for cut in (1, 2):
        assert decode_window(b"a" + KANA[:cut], cut=False, final=False) == ("a", 1)
        assert decode_window(b"a" + KANA[:cut], cut=False, final=True) == ("a�", 1 + cut)
    four = "😀".encode()
    for cut in (1, 2, 3):
        assert decode_window(four[:cut], cut=False, final=False) == ("", 0)
    assert decode_window(four, cut=False, final=False) == ("😀", 4)
    assert decode_window(b"", cut=False, final=False) == ("", 0)


def test_decode_window_replaces_an_invalid_byte_even_when_open() -> None:
    assert decode_window(b"a\xffb", cut=False, final=False) == ("a�b", 3)
    assert decode_window(b"a\xff", cut=False, final=False) == ("a�", 2)


windows_only = pytest.mark.skipif(sys.platform != "win32", reason="code pages are Windows only")


@pytest.fixture
def code_page(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    decode = getattr(codecs, "code_page_decode", None)
    assert decode is not None
    monkeypatch.setattr(check_output, "_oem_decode", partial(decode, request.param))


@windows_only
@pytest.mark.usefixtures("code_page")
@pytest.mark.parametrize(
    ("code_page", "data", "text"),
    [
        (437, b"caf\x82\r\n", "café\r\n"),
        (932, "日本語\n".encode("cp932"), "日本語\n"),
        # Each line on its own: UTF-8 around a code page line stays UTF-8.
        (437, "é\n".encode() + b"caf\x82\n" + "é\n".encode(), "é\ncafé\né\n"),
        (437, b"caf\x82", "café"),
        # A UTF-8 line the end cut inside a character is still UTF-8.
        (437, b"ok" + KANA[:2], "ok\ufffd"),
    ],
    indirect=["code_page"],
)
def test_a_line_that_is_not_utf8_is_read_in_the_code_page(data: bytes, text: str) -> None:
    assert decode_window(data, cut=False, final=True) == (text, len(data))


@windows_only
@pytest.mark.usefixtures("code_page")
@pytest.mark.parametrize(
    ("code_page", "text"),
    [(437, "café ça\r\nok"), (932, "日本語 表示\r\n終了")],
    indirect=["code_page"],
)
def test_a_live_reader_loses_no_code_page_character_between_two_reads(
    request: pytest.FixtureRequest, text: str
) -> None:
    data = text.encode(f"cp{request.node.callspec.params['code_page']}")
    for split in range(1, len(data)):
        buffer = OutputBuffer()
        buffer.append(data[:split])
        first = buffer.read(0)
        buffer.append(data[split:])
        buffer.close()
        assert first.text + buffer.read(first.next).text == text, split
