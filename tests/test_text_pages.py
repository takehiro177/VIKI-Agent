"""The shared paging rule: windows tile, characters stay whole, reads stay bounded. Synthetic
bytes only."""

from __future__ import annotations

from collections.abc import Callable

import pytest

from viki_agent import text_pages
from viki_agent.text_pages import PAGE_BYTES, TextPage, page, page_json, parse_before, sniff

EMOJI = "\N{GRINNING FACE}"  # 4 bytes in UTF-8
# 10 bytes, so page edges land inside characters of every width
PATTERN = ("\N{HIRAGANA LETTER A}a" + EMOJI + "b\n").encode()


def reader(data: bytes) -> Callable[[int, int], bytes]:
    return lambda offset, n: data[offset : offset + n]


def walk_older(data: bytes) -> list[TextPage]:
    pages = [page(reader(data), len(data), None)]
    while pages[-1].start > 0:
        pages.append(page(reader(data), len(data), pages[-1].start))
    return pages


def test_pages_of_a_3_mib_file_tile_exactly() -> None:
    data = PATTERN * (3 * PAGE_BYTES // len(PATTERN) + 1)
    size = len(data)
    older = walk_older(data)
    assert len(older) == 4
    assert older[0].end == size and older[-1].start == 0
    for newer, previous in zip(older, older[1:], strict=False):
        assert previous.end == newer.start
    assert "".join(p.text or "" for p in reversed(older)) == data.decode()

    # Newer starts exactly where its page ended while the window fits before the end of the file.
    for p in older[1:]:
        assert p.end + PAGE_BYTES <= size
        assert page(reader(data), size, p.end + PAGE_BYTES).start == p.end


@pytest.mark.parametrize("encoding", ["utf-8", "shift_jis", "euc_jp", "gb18030"])
def test_older_pages_meet_in_any_encoding(encoding: str) -> None:
    line = "2026-12-25 \u51e6\u7406\u3092\u958b\u59cb\u3057\u307e\u3057\u305f\u3002\u7d42\u4e86\n"
    data = line.encode(encoding) * (2 * PAGE_BYTES // len(line.encode(encoding)) + 10)
    for shift in range(64):
        pages = walk_older(data + b"x" * shift)  # cuts are taken from the end
        assert len(pages) <= 4
        for newer, previous in zip(pages, pages[1:], strict=False):
            assert previous.end == newer.start


def test_a_window_edge_inside_a_character_keeps_it_whole_at_both_edges() -> None:
    data = EMOJI.encode() * (PAGE_BYTES // 4 + 10)
    size = len(data)
    before = size - 2  # inside the last emoji; s0 = before - PAGE_BYTES = 38, inside another
    p = page(reader(data), size, before)
    assert (p.start, p.end) == (40, size - 4)
    assert p.text == EMOJI * ((size - 4 - 40) // 4)
    older = page(reader(data), size, p.start)
    assert older.end == p.start
    assert older.text == EMOJI * 10


def test_each_call_reads_at_most_one_page_and_one_character() -> None:
    data = PATTERN * (3 * PAGE_BYTES // len(PATTERN) + 1)
    asked: list[tuple[int, int]] = []

    def recording(offset: int, n: int) -> bytes:
        asked.append((offset, n))
        return data[offset : offset + n]

    for before in (None, 0, 1, PAGE_BYTES, PAGE_BYTES + 7, 2 * PAGE_BYTES + 3, len(data) * 2):
        asked.clear()
        page(recording, len(data), before)
        assert len(asked) == 1
        assert asked[0][1] <= PAGE_BYTES + 4


def test_a_utf8_bom_is_dropped_from_the_first_page_text_only() -> None:
    data = b"\xef\xbb\xbfhello"
    p = page(reader(data), len(data), None)
    assert p == TextPage(len(data), 0, len(data), "hello", None)


def test_an_empty_file_is_one_empty_page() -> None:
    assert page(reader(b""), 0, None) == TextPage(0, 0, 0, "", None)
    assert page(reader(b""), 0, 5) == TextPage(0, 0, 0, "", None)


def test_a_file_that_shrank_since_its_stat_ends_at_the_bytes_read() -> None:
    data = b"x" * 60
    p = page(reader(data), 100, None)  # the stat said 100 bytes; only 60 are left
    assert p == TextPage(100, 0, 60, "x" * 60, None)


def test_sniff_recognizes_binary_and_unsupported_encodings() -> None:
    assert sniff(b"plain text\n") is None
    assert sniff("\N{HIRAGANA LETTER A}".encode()) is None
    assert sniff(b"ab\x00cd") == "binary"
    assert sniff(b"\x00\x00\xfe\xff\x00\x00\x00x") == "unsupported_encoding"
    assert sniff(b"\xff\xfe\x00\x00x\x00\x00\x00") == "unsupported_encoding"
    assert sniff(b"\xff\xfeh\x00i\x00") == "unsupported_encoding"
    assert sniff(b"\xfe\xff\x00h\x00i") == "unsupported_encoding"
    assert sniff(b"a" * text_pages.SNIFF_BYTES + b"\x00") is None


def test_parse_before_takes_only_a_decimal_from_0_to_2_53() -> None:
    assert parse_before(None) is None
    assert parse_before("0") == 0
    assert parse_before(str(2**53)) == 2**53
    for bad in (
        "",
        "-1",
        "+1",
        " 1",
        "1.5",
        "0x10",
        "\N{ARABIC-INDIC DIGIT THREE}",
        str(2**53 + 1),
    ):
        with pytest.raises(ValueError):
            parse_before(bad)


def test_page_json_is_the_wire_shape() -> None:
    assert page_json(TextPage(9, 0, 9, "synthetic", None)) == {
        "size": 9,
        "start": 0,
        "end": 9,
        "text": "synthetic",
        "reason": None,
    }
    assert page_json(TextPage(9, 0, 0, None, "binary"))["text"] is None


@pytest.mark.parametrize("cut", [1, 2, 3])
def test_older_then_newer_never_loses_a_character_at_the_boundary(cut: int) -> None:
    raw = b"a" * 7 + EMOJI.encode() + b"x" * (PAGE_BYTES - 4 + cut)
    last, first = walk_older(raw)
    assert last.start == first.end == 11
    assert first.text == "a" * 7 + EMOJI
    assert last.text == "x" * (PAGE_BYTES - 4 + cut)
    assert first.text is not None and last.text is not None
    assert (first.text + last.text).encode() == raw


def test_before_can_end_at_zero_inside_the_first_character() -> None:
    raw = EMOJI.encode() + b"x"
    assert page(reader(raw), len(raw), 1) == TextPage(5, 0, 0, "", None)


def test_no_second_signature_is_stripped_halfway_through_a_file() -> None:
    data = b"prefix" + b"\xef\xbb\xbf" + b"a" * (PAGE_BYTES - 3)
    tail = page(reader(data), len(data), None)
    assert tail.start == 6
    assert tail.text is not None and tail.text.startswith("\ufeff")
