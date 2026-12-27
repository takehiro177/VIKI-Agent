"""Tests for `viki_agent.code.terminal_scan`."""

from __future__ import annotations

import random
import re
import sys
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest

from viki_agent.code import terminal_scan
from viki_agent.code.terminal_scan import (
    PROBE_REPLY,
    Modes,
    OutputScanner,
    Scan,
    fixup,
    squash_marks,
)


def test_default_modes_match_vt_power_on_state() -> None:
    assert OutputScanner().modes() == Modes()
    assert Modes().mode_7 is True
    assert Modes().mode_25 is True
    assert Modes().mode_1 is False
    assert Modes().alt is False
    assert Modes().alt_since is None


def test_title_from_osc_0_and_osc_2() -> None:
    scanner = OutputScanner()
    assert scanner.feed(b"\x1b]0;first\x07", 0).title == "first"
    assert scanner.feed(b"\x1b]2;second\x1b\\", 20).title == "second"


def test_title_invalid_utf8_is_replaced_not_raised() -> None:
    scan = OutputScanner().feed(b"\x1b]0;\xff\xfe\x07", 0)
    assert scan.title == "��"


def test_scan_fields_are_scoped_to_this_feed_call_not_cumulative() -> None:
    scanner = OutputScanner()
    assert scanner.feed(b"\x1b]0;first\x07", 0).title == "first"
    second = scanner.feed(b"plain text, no title here", 11)
    assert second.title is None


def test_status_bodies_collected_in_order_excluding_probes() -> None:
    scan = OutputScanner().feed(b"\x1b]7501;working\x07\x1b]7501;done\x07", 0)
    assert scan.status == ("working", "done")
    assert scan.probe is False


def test_probe_bodies_bare_and_prefixed() -> None:
    assert OutputScanner().feed(b"\x1b]7501;?\x07", 0).probe is True
    assert OutputScanner().feed(b"\x1b]7501;?:caps\x07", 0).probe is True
    assert OutputScanner().feed(b"\x1b]7501;?notaprobe\x07", 0).probe is False


def test_the_apps_own_probe_answer_echoed_back_is_neither_a_probe_nor_a_report() -> None:
    # A tty that echoes input raw (`stty -echoctl`, or `cat` in raw mode) sends the answer back.
    scan = OutputScanner().feed(PROBE_REPLY, 0)
    assert scan.probe is False
    assert scan.status == ()


def test_prompt_mark_osc_133_a() -> None:
    assert OutputScanner().feed(b"\x1b]133;A\x07", 0).prompt is True


_A, _D1, _D0, _RIS = b"\x1b]133;A\x07", b"\x1b]133;D;1\x07", b"\x1b]133;D;0\x07", b"\x1bc"


@pytest.mark.parametrize(
    ("stream", "marks"),
    [
        (_D1 + _A, ("f", "a")),
        (_A + _D1, ("f",)),  # a failure sets the state whatever came before it
        (_D1 + _A + _A + _A, ("f", "a", "a")),
        (_A + _D0 + _D0 + _A + _A, ("a", "a")),
        (_A + _A + _D1 + _RIS, ("r",)),
        (_D1 + _A + _D0 + _A, ("f", "a", "a")),
        (_D0 + _RIS + _D0, ("r", "d")),
        (b"\x1b]133;D;\x07" + _A, ("a",)),  # no code: not a command done
        (_D1 + b"\x1b]133;A;cl=m;aid=42\x07", ("f", "a")),
        (_D1 + b"\x1b]133;A;click_events=1\x07", ("f", "a")),
        (_A + b"\x1b]133;D;1;aid=42\x07", ("f",)),
        (b"\x1b]133;AB\x07\x1b]133;DX;1\x07", ()),  # another letter: no mark of ours
    ],
)
def test_marks_keep_the_order_of_prompts_command_dones_and_resets_in_the_shortest_form(
    stream: bytes, marks: tuple[str, ...]
) -> None:
    assert OutputScanner().feed(stream, 0).marks == marks


def test_command_done_osc_133_d_needs_a_numeric_code() -> None:
    scanner = OutputScanner()
    assert scanner.feed(b"\x1b]133;D\x07", 0).command_done is None
    assert scanner.feed(b"\x1b]133;D;9\x07", 7).command_done == 9
    assert scanner.feed(b"\x1b]133;D;0\x07\x1b]133;D;130\x07", 20).command_done == 130


@pytest.mark.parametrize("sizes", [(4, 2), (4, 1, 1), (3, 1, 1, 1)])
def test_the_boundary_stays_before_a_character_cut_between_two_reads(
    sizes: tuple[int, ...],
) -> None:
    scanner, text, offset = OutputScanner(), "日本".encode(), 0
    for size in sizes:
        scan = scanner.feed(text[offset : offset + size], offset)
        offset += size
        assert scan.boundary == offset // 3 * 3


def test_bell_inside_osc_or_dcs_is_not_counted() -> None:
    scan = OutputScanner().feed(
        b"\x07"  # ground-state bell: counted
        b"\x1b]0;t\x07"  # the BEL here terminates the OSC: not counted
        b"\x1bPdata\x07more\x1b\\"  # a BEL inside a DCS string is just data: not counted
        b"\x07",  # ground-state bell: counted
        0,
    )
    assert scan.bells == 2
    assert scan.title == "t"


def test_ris_resets_modes_and_flags_itself() -> None:
    scanner = OutputScanner()
    scanner.feed(b"\x1b[?1004;2004;1049h\x1b=", 0)
    assert scanner.modes() == Modes(
        mode_1004=True, mode_2004=True, keypad=True, alt=True, alt_since=0
    )
    scan = scanner.feed(b"\x1bc", 20)
    assert scan.ris is True
    assert scanner.modes() == Modes()


def test_decset_and_decrst_toggle_simple_modes() -> None:
    scanner = OutputScanner()
    scanner.feed(b"\x1b[?1004;2004h", 0)
    assert scanner.modes().mode_1004 is True
    assert scanner.modes().mode_2004 is True
    scanner.feed(b"\x1b[?25l", 20)
    assert scanner.modes().mode_25 is False


def test_conpty_start_bytes_track_1004_only() -> None:
    scanner = OutputScanner()
    scanner.feed(b"\x1b[?9001h", 0)
    assert scanner.modes() == Modes()  # 9001 has no field: applying it changes nothing
    scanner.feed(b"\x1b[?1004h", 8)
    assert scanner.modes() == Modes(mode_1004=True)


def test_decset_2026_is_untracked() -> None:
    scanner = OutputScanner()
    scanner.feed(b"\x1b[?2026h", 0)
    assert scanner.modes() == Modes()
    scanner.feed(b"\x1b[?2026l", 8)
    assert scanner.modes() == Modes()


def test_alt_since_is_the_first_entry_not_the_latest_toggle() -> None:
    scanner = OutputScanner()
    scanner.feed(b"\x1b[?1049h", 100)
    assert scanner.modes().alt is True
    assert scanner.modes().alt_since == 100
    scanner.feed(b"\x1b[?47h", 200)  # already in alt: a second "enter" code is a no-op
    assert scanner.modes().alt_since == 100
    scanner.feed(b"\x1b[?1047l", 300)  # leaves alt
    assert scanner.modes().alt is False
    assert scanner.modes().alt_since is None


def test_keypad_application_and_normal_modes() -> None:
    scanner = OutputScanner()
    scanner.feed(b"\x1b=", 0)
    assert scanner.modes().keypad is True
    scanner.feed(b"\x1b>", 2)
    assert scanner.modes().keypad is False


def test_only_the_first_32_codes_of_one_decset_are_applied() -> None:
    scanner = OutputScanner()
    thirty_second = b"\x1b[?" + b"9;" * 31 + b"1004h"  # code 9 is untracked
    scanner.feed(thirty_second, 0)
    assert scanner.modes() == Modes(mode_1004=True)
    scanner.feed(b"\x1b[?" + b"9;" * 32 + b"2004h", len(thirty_second))  # the 33rd: ignored
    assert scanner.modes() == Modes(mode_1004=True)


def test_a_numeric_field_of_more_than_nine_digits_is_ignored() -> None:
    scanner = OutputScanner()
    assert scanner.feed(b"\x1b]133;D;123456789\x07", 0).command_done == 123456789
    assert scanner.feed(b"\x1b]133;D;1234567890\x07", 20).command_done is None
    scanner.feed(b"\x1b[?0000001004h", 40)  # ten digits, though their value is 1004
    assert scanner.modes() == Modes()
    scanner.feed(b"\x1b[?000001004h", 54)
    assert scanner.modes() == Modes(mode_1004=True)


@pytest.mark.parametrize(
    "data",
    [b"\x1b]133;D;" + b"7" * 4301 + b"\x07", b"\x1b[?" + b"1" * 4301 + b"h"],
    ids=["osc-133-exit-code", "decset-code"],
)
def test_a_4301_digit_field_neither_raises_nor_changes_state_at_any_split(data: bytes) -> None:
    scan, modes = _split_free(data)
    assert (_found(scan), modes) == (_found(Scan()), Modes())


def test_fixup_of_default_modes() -> None:
    assert fixup(Modes()) == (
        b"\x1b[?1;1000;1002;1003;1004;1006;1015;1016;2004l\x1b[?7;25h\x1b>\x1b[?2026l"
    )


def test_fixup_with_alt_and_keypad_on() -> None:
    modes = Modes(mode_1004=True, mode_2004=True, keypad=True, alt=True, alt_since=10)
    assert fixup(modes) == (
        b"\x1b[?1;1000;1002;1003;1006;1015;1016l\x1b[?7;25;1004;2004h\x1b[?1049h\x1b=\x1b[?2026l"
    )


def _xterm_mouse(data: bytes) -> tuple[str, str]:
    """The mouse protocol and encoding xterm.js 6 holds after `data`: a set names one protocol,
    and a reset of any of 1000, 1002 and 1003 turns the mouse off; encodings 1006 and 1016 are
    alike."""
    protocol, encoding = "none", "default"
    for match in re.finditer(rb"\x1b\[\?([0-9;]*)([hl])", data):
        for code in match[1].split(b";"):
            if code in (b"1000", b"1002", b"1003"):
                protocol = code.decode() if match[2] == b"h" else "none"
            if code in (b"1006", b"1016"):
                encoding = code.decode() if match[2] == b"h" else "default"
    return protocol, encoding


@pytest.mark.parametrize(
    "on",
    [b"\x1b[?1000h\x1b[?1006h", b"\x1b[?1002h\x1b[?1006h", b"\x1b[?1000;1002;1003;1006h"],
    ids=["clicks", "drags", "every-move"],
)
def test_fixup_leaves_the_programs_mouse_on(on: bytes) -> None:
    scanner = OutputScanner()
    scanner.feed(on, 0)
    assert _xterm_mouse(fixup(scanner.modes())) == _xterm_mouse(on)


def test_an_oversized_osc_is_ignored_but_later_bytes_resume_normally() -> None:
    scanner = OutputScanner()
    scanner.feed(b"\x1b]0;first\x07", 0)
    offset = 12
    huge = b"\x1b]0;" + b"x" * 5000  # no terminator anywhere: outgrows the 4096 cap
    assert scanner.feed(huge, offset) == Scan(boundary=offset)
    offset += len(huge)
    scan = scanner.feed(b"\x07ok\x07", offset)  # the ignored OSC's terminator, then a real bell
    assert scan.title is None
    assert scan.bells == 1


def test_an_oversized_undecided_escape_is_dropped_not_grown_forever() -> None:
    scanner = OutputScanner()
    huge = b"\x1b[" + b";" * 5000  # never reaches '?' or h/l: can never match anything
    assert scanner.feed(huge, 0) == Scan(boundary=0)
    scan = scanner.feed(b"\x1b[?1004h", len(huge))
    assert scan == Scan(boundary=len(huge) + 8)
    assert scanner.modes().mode_1004 is True


def test_an_unrecognized_escape_is_dropped_not_carried() -> None:
    scanner = OutputScanner()
    assert scanner.feed(b"\x1bq", 0) == Scan(boundary=2)
    scan = scanner.feed(b"more\x1b[?1004h", 2)
    assert scan.bells == 0
    assert scanner.modes().mode_1004 is True


@pytest.mark.parametrize(("size", "step"), [(5000, 1), (60_000, 37)])
def test_an_osc_over_4096_bytes_is_ignored_at_every_split_point(size: int, step: int) -> None:
    data = b"\x1b]0;kept\x07\x1b]0;" + b"x" * size + b"\x07\x1b]7501;state=working\x07"
    scan, _modes = _split_free(data, step)
    assert (scan.title, scan.status, scan.bells) == ("kept", ("state=working",), 0)


@pytest.mark.parametrize(
    ("data", "title", "modes"),
    [
        (b"\x1b]0;" + b"x" * 4092 + b"\x1b\\", "x" * 4092, Modes()),  # 4096 bytes before its ST
        (b"\x1b]0;" + b"x" * 4093 + b"\x1b\\", None, Modes()),
        (b"\x1b[?1004;" + b"0;" * 2044 + b"h", None, Modes(mode_1004=True)),  # 4096 before h
        (b"\x1b[?1004;" + b"0;" * 2044 + b";h", None, Modes()),
    ],
    ids=["osc-4096", "osc-4097", "decset-4096", "decset-4097"],
)
def test_the_4096_byte_cap_is_exact_at_every_split(
    data: bytes, title: str | None, modes: Modes
) -> None:
    scan, final_modes = _split_free(data)
    assert (scan.title, final_modes) == (title, modes)


@pytest.mark.parametrize("intro", [b"\x1b]0;", b"\x1bP"], ids=["osc", "dcs"])
def test_a_skipped_sequence_whose_st_is_split_ends_at_that_st(intro: bytes) -> None:
    head = intro + b"x" * 5000
    scanner = OutputScanner()
    scanner.feed(head, 0)
    scanner.feed(b"\x1b", len(head))
    scan = scanner.feed(b"\\\x1b]0;next\x07\x1b[?1049h", len(head) + 1)
    assert scan.title == "next"
    assert scanner.modes().alt is True


@pytest.mark.parametrize(
    "head",
    [
        b"\x1bPq#0;2\x07;0;0;0#0!20~\x1b[0m",  # a sixel cut short by Ctrl+C, then SGR; BEL is data
        b"\x1b_Gf=100;AAAA\x1b[K",  # an APC cut short by a CSI
        b"\x1b]0;" + b"x" * 5000 + b"\x1b[m",  # an OSC too long to keep, cut short by a CSI
    ],
    ids=["dcs", "apc", "oversized-osc"],
)
def test_a_string_cut_short_by_a_csi_ends_there(head: bytes) -> None:
    data = head + b"\x1b]0;after\x07\x1b]7501;state=working\x07"
    scan, _modes = _split_free(data)
    assert (scan.title, scan.status, scan.bells) == ("after", ("state=working",), 0)


def test_boundary_is_the_chunk_end_or_the_start_of_a_held_sequence() -> None:
    chunks = [
        (b"hello \x1b[38;5;12", 6),  # an SGR cut short: held from its ESC
        (b"3mworld", 7),
        (b"see \x1b]8;;https://exa", 4),  # an OSC 8 link cut short
        (b"mple.com\x1b", -1),  # its ST may be starting: still held from the OSC's ESC
        (b"\\the docs\x1b", 9),  # the link ends; a bare ESC is held
        (b"]8;;\x1b\\", 6),
    ]
    scanner = OutputScanner()
    offset = held_from = 100
    for chunk, parsed in chunks:
        if parsed != -1:
            held_from = offset + parsed
        assert scanner.feed(chunk, offset).boundary == held_from, chunk
        offset += len(chunk)
    assert held_from == offset


def test_boundary_stays_at_a_skipped_sequences_start_until_it_ends() -> None:
    scanner = OutputScanner()
    head = b"ok\x1b]0;" + b"x" * 5000
    assert scanner.feed(head, 0).boundary == 2
    assert scanner.feed(b"x" * 100, len(head)).boundary == 2
    assert scanner.feed(b"\x07z", len(head) + 100).boundary == len(head) + 102


def test_two_hundred_kib_of_random_bytes_never_raises() -> None:
    rng = random.Random(20261128)
    data = bytes(rng.randrange(256) for _ in range(200_000))
    scanner = OutputScanner()
    pos = 0
    while pos < len(data):
        size = rng.randrange(1, 4000)
        scanner.feed(data[pos : pos + size], pos)
        pos += size
    scanner.modes()


class _CountingPattern:
    """Stands in for one of the scanner's compiled patterns; every call adds the bytes it may
    examine to `total`, so a test bounds the scanner's regex work without timing it."""

    def __init__(self, pattern: re.Pattern[bytes], total: list[int]) -> None:
        self._pattern = pattern
        self._total = total

    def __getattr__(self, name: str) -> Callable[..., object]:
        method = getattr(self._pattern, name)

        def counted(data: bytes, pos: int = 0, endpos: int = sys.maxsize) -> object:
            self._total[0] += max(min(endpos, len(data)) - pos, 0)
            return method(data, pos, endpos)

        return counted


def _count_scanned(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    total = [0]
    for name, value in vars(terminal_scan).items():
        if isinstance(value, re.Pattern):
            monkeypatch.setattr(terminal_scan, name, _CountingPattern(value, total))
    return total


def _count_modes_built(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    built = [0]
    init = Modes.__init__

    def counting_init(self: Modes, *args: Any, **kwargs: Any) -> None:
        built[0] += 1
        init(self, *args, **kwargs)

    monkeypatch.setattr(Modes, "__init__", counting_init)
    return built


def _repeat(unit: bytes, size: int) -> bytes:
    return (unit * (size // len(unit) + 1))[:size]


def _feed_in_chunks(scanner: OutputScanner, data: bytes, size: int) -> int:
    for pos in range(0, len(data), size):
        scanner.feed(data[pos : pos + size], pos)
    return -(-len(data) // size)


@pytest.mark.parametrize(
    "unit",
    [
        b"\x1b]0;" + b"x" * 4090 + b"\x07",  # 4 KB OSCs, each held until its BEL
        b"\x1b]0;" + b"x" * 5000 + b"\x07",  # too long to hold: skipped to its BEL
        b"\x1b[?" + b"1;" * 2045 + b"h",  # 4 KB DECSETs
        b"\x1bP" + b"x" * 4090 + b"\x1b\\",  # 4 KB DCS strings
        b"\x1b[38;5;123mX",  # SGR colour codes
    ],
    ids=["osc-4k", "osc-5k", "decset-4k", "dcs-4k", "sgr"],
)
def test_regex_work_stays_linear_in_16_byte_chunks(
    unit: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = _repeat(unit, 1 << 17)
    scanned = _count_scanned(monkeypatch)
    _feed_in_chunks(OutputScanner(), data, 16)
    assert scanned[0] <= 3 * len(data)


@pytest.mark.parametrize(
    "unit",
    [
        b"\x1b[?" + b"1;" * 2045 + b"h",  # 2,045 codes setting one tracked mode
        b"\x1b[?1h\x1b[?1l",  # a mode toggled every five bytes
        b"\x1b=\x1b>",  # the keypad toggled every two bytes
    ],
    ids=["2045-codes", "decset-toggles", "keypad-toggles"],
)
def test_mode_changes_build_at_most_one_modes_per_feed(
    unit: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = _repeat(unit, 1 << 18)
    scanner = OutputScanner()
    built = _count_modes_built(monkeypatch)
    feeds = _feed_in_chunks(scanner, data, 4096)
    assert built[0] <= feeds


def test_one_megabyte_of_sgr_colour_codes_is_scanned_once_and_changes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    units = [f"\x1b[38;5;{n}m".encode() + b"X" for n in range(256)]
    data = b"".join(units)
    while len(data) < 1_000_000:
        data += data
    data = data[:1_000_000]

    scanner = OutputScanner()
    scanned = _count_scanned(monkeypatch)
    built = _count_modes_built(monkeypatch)
    scan = scanner.feed(data, 0)

    assert scanned[0] <= len(data) + 64
    assert built[0] == 0
    # None of this is a sequence this scanner tracks; the cut at 1,000,000 bytes ends inside an
    # SGR, which is held from its ESC.
    assert scan == Scan(boundary=data.rindex(b"\x1b"))
    assert scanner.modes() == Modes()


# One stream exercising every feature at once: a title, a status body, a probe body, a ground
# bell, a bell swallowed by a DCS string, DECSET/DECRST toggles, a keypad switch, entering the
# alternate screen, a prompt mark, a command-done mark, RIS, and one more toggle after the reset.
_RICH_STREAM = (
    b"\x07"
    b"\x1b]0;Hello\x07"
    b"\x1b]7501;working\x07"
    b"\x1b]7501;?:cap\x07"
    b"\x1b[?1004;2004h"
    b"\x1b[?25l"
    b"\x1bPjunk\x07more\x1b\\"
    b"\x1b]133;A\x07"
    b"\x1b]133;D;7\x07"
    b"\x1b[?1049h"
    b"\x1b="
    b"\x1bc"
    b"\x1b[?1004h"
)

# The OSCs above again, each ended by ST rather than BEL, then an alternate-screen entry.
_ST_STREAM = (
    b"\x1b]0;Titled\x1b\\"  # a title
    b"\x1b]7501;state=working\x1b\\"  # a status report
    b"\x1b]7501;?\x1b\\"  # a probe
    b"\x1b]133;A\x1b\\"  # a prompt mark
    b"\x1b[?1049h"
)


def _found(scan: Scan) -> tuple[object, ...]:
    """What `scan` found, its boundary aside."""
    return (
        scan.title,
        scan.status,
        scan.probe,
        scan.bells,
        scan.prompt,
        scan.command_done,
        scan.ris,
    )


def _aggregate(scans: list[Scan]) -> Scan:
    title: str | None = None
    status: list[str] = []
    probe = False
    bells = 0
    prompt = False
    command_done: int | None = None
    ris = False
    for scan in scans:
        if scan.title is not None:
            title = scan.title
        status.extend(scan.status)
        probe = probe or scan.probe
        bells += scan.bells
        prompt = prompt or scan.prompt
        if scan.command_done is not None:
            command_done = scan.command_done
        ris = ris or scan.ris
    # The last scan's other fields (its boundary) stand for the whole stream's.
    return replace(
        scans[-1],
        title=title,
        status=tuple(status),
        probe=probe,
        bells=bells,
        prompt=prompt,
        command_done=command_done,
        ris=ris,
        marks=squash_marks([mark for scan in scans for mark in scan.marks]),
    )


def _feed_in_pieces(data: bytes, sizes: list[int]) -> tuple[Scan, Modes]:
    scanner = OutputScanner()
    scans = []
    pos = 0
    for size in sizes:
        chunk = data[pos : pos + size]
        scans.append(scanner.feed(chunk, pos))
        pos += size
    assert pos == len(data)
    return _aggregate(scans), scanner.modes()


def _split_free(data: bytes, step: int = 1) -> tuple[Scan, Modes]:
    """`data`'s scan and final modes fed whole, once a two-way split at every `step`-th byte and
    byte-by-byte feeding have each been checked to give the same."""
    whole = _feed_in_pieces(data, [len(data)])
    for cut in range(1, len(data), step):
        assert _feed_in_pieces(data, [cut, len(data) - cut]) == whole, f"split at {cut}"
    assert _feed_in_pieces(data, [1] * len(data)) == whole, "byte by byte"
    return whole


@pytest.mark.parametrize(
    ("stream", "found", "modes"),
    [
        (_RICH_STREAM, ("Hello", ("working",), True, 1, True, 7, True), Modes(mode_1004=True)),
        (
            _ST_STREAM,
            ("Titled", ("state=working",), True, 0, True, None, False),
            Modes(alt=True, alt_since=_ST_STREAM.index(b"\x1b[?1049h")),
        ),
    ],
    ids=["bel-ended", "st-ended"],
)
def test_every_sequence_splits_at_every_byte_boundary(
    stream: bytes, found: tuple[object, ...], modes: Modes
) -> None:
    scan, final_modes = _split_free(stream)
    # a sanity check on the reference result itself, so a bug can't hide behind a bad fixture
    assert (_found(scan), final_modes) == (found, modes)
    assert scan.boundary == len(stream)


def test_split_points_never_change_the_result_for_random_sequence_soup() -> None:
    pieces = [
        b"\x1b", b"]", b"[", b"?", b"P", b"_", b"\\", b"\x07", b";", b"0;", b"7501;", b"133;",
        b"A", b"D;", b"7", b"1004", b"1049", b"h", b"l", b"c", b"=", b">", b"x", b"\n",
        b"state=working", b"x" * 1500,
    ]  # fmt: skip
    rng = random.Random(7501)
    for _ in range(30):
        data = b"".join(rng.choice(pieces) for _ in range(rng.randrange(50, 400)))
        whole = _feed_in_pieces(data, [len(data)])
        for _ in range(10):
            sizes, left = [], len(data)
            while left:
                sizes.append(min(left, rng.choice((1, 2, 3, 7, 64, 4095))))
                left -= sizes[-1]
            assert _feed_in_pieces(data, sizes) == whole, (data, sizes)
