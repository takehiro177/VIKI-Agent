"""Tests for `viki_agent.code.terminal_ring`."""

from __future__ import annotations

import tracemalloc

import pytest

from viki_agent.code.terminal_ring import OutputRing
from viki_agent.code.terminal_scan import Modes, OutputScanner, fixup


def test_new_ring_starts_empty_at_offset_zero() -> None:
    ring = OutputRing()
    assert ring.start_offset == 0
    assert ring.end_offset == 0
    assert ring.replay() == fixup(Modes())
    assert ring.replay_end == 0


def test_overrun_keeps_the_newest_bytes_and_moves_start_offset() -> None:
    ring = OutputRing(capacity=10)
    ring.append(b"0123456789", Modes())
    assert (ring.start_offset, ring.end_offset) == (0, 10)
    ring.append(b"ABC", Modes())
    assert (ring.start_offset, ring.end_offset) == (3, 13)
    assert ring.read_from(0, 20) == (3, b"3456789ABC")


def test_the_replay_ends_in_the_modes_the_latest_append_passed() -> None:
    ring = OutputRing()
    ring.append(b"a", Modes(mode_1=True))
    ring.append(b"b", Modes())
    assert ring.replay() == b"ab" + fixup(Modes())


def test_read_from_jumps_a_dropped_offset() -> None:
    ring = OutputRing(capacity=10)
    ring.append(b"0123456789ABC", Modes())
    assert ring.start_offset == 3
    assert ring.read_from(0, 5) == (3, b"34567")
    assert ring.read_from(3, 5) == (3, b"34567")
    assert ring.read_from(5, 3) == (5, b"567")


def test_replay_after_a_drop_starts_after_the_first_lf() -> None:
    ring = OutputRing(capacity=10)
    modes = Modes(mode_1004=True)
    ring.append(b"abc\ndefghijk", modes)  # 12 bytes: trims the first 2 ("ab")
    assert ring.start_offset == 2
    assert ring.replay() == b"defghijk" + fixup(modes)


def test_replay_with_no_lf_after_a_drop_is_nothing_but_fixup() -> None:
    ring = OutputRing(capacity=5)
    modes = Modes()
    ring.append(b"abcdefgh", modes)  # trims to the last 5 bytes, no LF among them
    assert ring.replay() == fixup(modes)


def test_replay_without_a_drop_needs_no_lf() -> None:
    ring = OutputRing(capacity=100)
    ring.append(b"no newline here", Modes())
    assert ring.replay() == b"no newline here" + fixup(Modes())


def test_replay_alt_on_with_its_entry_kept() -> None:
    ring = OutputRing(capacity=100)
    ring.append(b"before-alt", Modes())
    alt_modes = Modes(alt=True, alt_since=10)  # entered right where "before-alt" ends
    ring.append(b"whatever is on the alt screen", alt_modes)
    assert ring.replay() == b"before-alt" + fixup(alt_modes)


def test_replay_alt_on_with_its_entry_dropped() -> None:
    ring = OutputRing(capacity=10)
    alt_modes = Modes(alt=True, alt_since=0)  # the entry point: long gone once this trims
    ring.append(b"Z" * 7 + b"ab\ncdefg", alt_modes)  # 15 bytes; trims the first 5
    assert ring.start_offset == 5
    assert ring.replay() == fixup(alt_modes)


def _fed(ring: OutputRing, scanner: OutputScanner, *chunks: bytes) -> None:
    for chunk in chunks:
        scan = scanner.feed(chunk, ring.end_offset)
        ring.append(chunk, scanner.modes(), scan.boundary)


_FRAMES = [b"\x1b[5;1HEDITOR LINE\r\n"] * 30


@pytest.mark.parametrize(
    "frames", [_FRAMES, [b"\x1b[5;1HEDITOR LINE"] * 30], ids=["lines", "no-newline"]
)
@pytest.mark.parametrize("leave", [b"\x1b[?1049l", b"\x1bc"], ids=["leave", "reset"])
@pytest.mark.parametrize("after", [b"", b"\x1b[?1049hPAGER\x1b[?1049l"], ids=["one", "then-pager"])
def test_a_full_screen_program_that_ended_leaves_nothing_in_the_replay(
    frames: list[bytes], leave: bytes, after: bytes
) -> None:
    ring, scanner = OutputRing(capacity=200), OutputScanner()
    _fed(ring, scanner, b"$ vim\r\n\x1b[?1049h", *frames)
    _fed(ring, scanner, leave + b"$ done" + after)
    assert ring.replay() == b"$ done" + after + fixup(Modes())


def test_a_replay_whose_first_line_break_is_inside_a_full_screen_program_starts_after_it() -> None:
    ring, scanner = OutputRing(capacity=40), OutputScanner()
    _fed(ring, scanner, b"x" * 40)
    _fed(ring, scanner, b"yy\x1b[?1049hEDIT\nOR\x1b[?1049l$ done")
    assert ring.replay() == b"$ done" + fixup(Modes())


def test_replay_stops_at_the_boundary_and_the_live_stream_resumes_there() -> None:
    ring = OutputRing()
    modes = Modes(mode_2004=True)
    ring.append(b"hello \x1b[38;5;12", modes, boundary=6)  # an SGR cut short: held from its ESC
    assert ring.replay() == b"hello " + fixup(modes)
    resume = ring.replay_end
    assert resume == 6
    ring.append(b"3mworld", modes)
    assert ring.read_from(resume, 1024) == (6, b"\x1b[38;5;123mworld")


def test_the_scanners_boundary_keeps_a_cut_osc_8_link_out_of_the_replay() -> None:
    ring, scanner = OutputRing(), OutputScanner()
    first, rest = b"see \x1b]8;;https://exa", b"mple.com\x1b\\the docs\x1b]8;;\x1b\\"
    scan = scanner.feed(first, 0)
    ring.append(first, scanner.modes(), scan.boundary)
    assert ring.replay() == b"see " + fixup(scanner.modes())
    resume = ring.replay_end
    assert resume == 4
    scan = scanner.feed(rest, len(first))
    ring.append(rest, scanner.modes(), scan.boundary)
    assert ring.read_from(resume, 1024) == (4, first[4:] + rest)
    assert ring.replay_end == len(first + rest)


def test_replay_with_alt_on_stops_at_its_entry_and_resumes_at_the_boundary() -> None:
    ring = OutputRing(capacity=100)
    ring.append(b"before-alt", Modes())
    alt_modes = Modes(alt=True, alt_since=10)
    ring.append(b"alt screen \x1b[3", alt_modes, boundary=21)
    assert ring.replay() == b"before-alt" + fixup(alt_modes)
    assert ring.replay_end == 21


def test_replay_end_is_none_while_a_sequence_from_before_the_ring_start_is_open() -> None:
    ring, scanner = OutputRing(capacity=8192), OutputScanner()

    def feed(chunk: bytes) -> int:
        boundary = scanner.feed(chunk, ring.end_offset).boundary
        ring.append(chunk, scanner.modes(), boundary)
        return boundary

    feed(b"$ \x1b]52;c;")
    boundaries = [feed(b"QUJD" * 1024) for _ in range(4)]  # a 16 KiB OSC 52 copy in flight
    assert boundaries == [2] * 4  # the scanner skips the copy, held from its ESC
    assert ring.start_offset > 2
    assert ring.replay_end is None  # no kept byte is a place to resume from
    assert ring.replay() == fixup(scanner.modes())
    assert feed(b"\x07$ ") == ring.replay_end == ring.end_offset


def test_a_character_cut_between_two_reads_is_whole_in_the_live_stream() -> None:
    ring, scanner = OutputRing(), OutputScanner()
    text = "日本".encode()
    _fed(ring, scanner, text[:4])
    assert (ring.replay(), ring.replay_end) == (text[:3] + fixup(Modes()), 3)
    _fed(ring, scanner, text[4:])
    assert ring.read_from(3, 100) == (3, text[3:])


def test_64_mib_in_32_kib_chunks_peaks_under_3_mib() -> None:
    ring = OutputRing()
    chunk = bytes(32_768)
    tracemalloc.start()
    try:
        baseline, _ = tracemalloc.get_traced_memory()
        tracemalloc.reset_peak()
        for _ in range(64 * 1024 * 1024 // len(chunk)):
            ring.append(chunk, Modes())
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert ring.end_offset == 64 * 1024 * 1024
    assert peak - baseline < 3 * 1024 * 1024
