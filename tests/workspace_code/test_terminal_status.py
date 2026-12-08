"""Tests for `terminal_status`: `parse_report`'s OSC 7501 grammar, `display_title`'s cleanup,
and `StatusTracker`'s three-source precedence, the QUIET_S debounce and the agent-only BEL and
quiet-byte fallback. The injected `_Clock` never moves on its own, so the debounce and the
echo/fallback windows are each proven at their exact boundary."""

from __future__ import annotations

from collections.abc import Sequence
from typing import SupportsIndex

import pytest

from viki_agent.code.terminal_scan import OutputScanner
from viki_agent.code.terminal_status import (
    ECHO_S,
    FALLBACK_BYTES,
    FALLBACK_WINDOW_S,
    QUIET_S,
    StatusTracker,
    display_title,
    parse_report,
)


class _Clock:
    """A settable fake clock: `StatusTracker` reads `__call__` for "now"; tests move it with
    `advance`. It never moves on its own."""

    def __init__(self, start: float = 1000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _tracker(*, agent: bool = False) -> tuple[StatusTracker, _Clock]:
    clock = _Clock()
    return StatusTracker(agent=agent, clock=clock), clock


def _output(
    rig: StatusTracker,
    *,
    n_bytes: int = 0,
    title: str | None = None,
    reports: Sequence[str] = (),
    bells: int = 0,
    prompt: bool = False,
    command_done: int | None = None,
    ris: bool = False,
    marks: Sequence[str] | None = None,
) -> None:
    rig.output(n_bytes, title, reports, bells, prompt, command_done, ris, marks)


# ---- parse_report -----------------------------------------------------------------------------


@pytest.mark.parametrize("state", ["idle", "working", "done", "blocked", "error", "clear"])
def test_parse_report_accepts_every_valid_state(state: str) -> None:
    assert parse_report(f"state={state}") == state


def test_parse_report_rejects_an_unknown_state_value() -> None:
    assert parse_report("state=bogus") is None


@pytest.mark.parametrize("body", ["", "foo=bar", "progress=50:app=viki"])
def test_parse_report_rejects_a_body_with_no_state(body: str) -> None:
    assert parse_report(body) is None


def test_parse_report_rejects_a_child_record_even_with_a_valid_state() -> None:
    assert parse_report("state=working:id=abc-123") is None
    assert parse_report("id=abc-123:state=done") is None


def test_parse_report_ignores_unknown_keys_around_state() -> None:
    assert parse_report("progress=50:state=working:app=viki") == "working"


def test_parse_report_skips_a_malformed_pair_but_keeps_a_valid_one() -> None:
    # "State" (uppercase) does not match the key grammar, so it is dropped, not applied.
    assert parse_report("State=working:state=idle") == "idle"


def test_parse_report_value_charset_allows_punctuation_and_an_embedded_equals() -> None:
    assert parse_report("state=working:app=my-app_v1.2,3+4/5=6") == "working"


def test_parse_report_rejects_a_value_outside_its_charset() -> None:
    assert parse_report("state=working!") is None


# ---- display_title -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "glyph",
    ["\u2733", "\u2800", "\u28ff", "\u25d0", "\u25d3", "\u2726", "\u23f2", "\u25c7", "\u270b"],
)
def test_display_title_strips_each_leading_status_glyph(glyph: str) -> None:
    assert display_title(f"{glyph} Compacting", "fallback") == "Compacting"


def test_display_title_strips_a_leading_glyph_with_no_following_space() -> None:
    assert display_title("\u2800Compacting", "fallback") == "Compacting"


def test_display_title_strips_a_run_of_leading_spaces_after_the_glyph() -> None:
    assert display_title("\u2733    Compacting", "fallback") == "Compacting"


def test_display_title_strips_a_long_leading_run_with_one_slice_not_one_per_character() -> None:
    class Counting(str):
        """Counts the slices taken of it and of the strings sliced from it."""

        slices = 0

        def __getitem__(self, key: SupportsIndex | slice) -> str:
            if isinstance(key, slice):
                Counting.slices += 1
                return Counting(super().__getitem__(key))
            return super().__getitem__(key)

    assert display_title(Counting("\u2801 " * 1000 + "x"), "fallback") == "x"
    assert Counting.slices <= 1


def test_display_title_removes_a_bidi_override_anywhere_in_the_text() -> None:
    assert display_title("Task\u202ename", "fallback") == "Taskname"


def test_display_title_removes_a_control_character_anywhere_in_the_text() -> None:
    assert display_title("Task\x07name", "fallback") == "Taskname"


def test_display_title_collapses_runs_of_spaces() -> None:
    assert display_title("Task   name   done", "fallback") == "Task name done"


def test_display_title_deletes_a_tab_rather_than_collapsing_it_to_a_space() -> None:
    # Cc/Cf removal runs before the whitespace collapse, and TAB is category Cc, so it is
    # dropped outright -- no separator left behind -- rather than turned into a space.
    assert display_title("Task\tname", "fallback") == "Taskname"


def test_display_title_cuts_a_300_character_title_to_120() -> None:
    raw = "x" * 300
    result = display_title(raw, "fallback")
    assert len(result) == 120
    assert result == "x" * 120


@pytest.mark.parametrize("raw", [None, "", "   ", "\u2733", "\u2733 "])
def test_display_title_falls_back_on_an_empty_result(raw: str | None) -> None:
    assert display_title(raw, "fallback") == "fallback"


@pytest.mark.parametrize(
    "raw",
    [r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", "C:/work/project"],
)
def test_display_title_falls_back_on_a_windows_drive_path(raw: str) -> None:
    assert display_title(raw, "fallback") == "fallback"


def test_display_title_falls_back_on_a_leading_slash_path() -> None:
    assert display_title("/usr/bin/pwsh", "fallback") == "fallback"


def test_display_title_passes_an_ordinary_title_through() -> None:
    assert display_title("PowerShell 7", "fallback") == "PowerShell 7"
    assert display_title("note: done", "fallback") == "note: done"


# ---- StatusTracker: a fresh tracker and its constants ------------------------------------------


def test_constants() -> None:
    assert (FALLBACK_BYTES, ECHO_S, FALLBACK_WINDOW_S, QUIET_S) == (4096, 0.25, 2.0, 1.5)


def test_a_fresh_tracker_has_no_verdict_yet() -> None:
    rig, _clock = _tracker()
    assert rig.activity is None
    assert rig.failed is False
    assert rig.title is None
    assert rig.next_check() is None


# ---- source 1: the live OSC 7501 record ---------------------------------------------------------


@pytest.mark.parametrize(
    ("state", "activity", "failed"),
    [
        ("working", "working", False),
        ("blocked", "waiting", False),
        ("done", "idle", False),
        ("idle", "idle", False),
        ("error", "idle", True),
    ],
)
def test_each_osc_7501_state_maps_to_its_activity(state: str, activity: str, failed: bool) -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, reports=[f"state={state}"])
    assert rig.activity == activity
    assert rig.failed is failed


def test_osc_7501_clear_forgets_the_record() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    assert rig.activity == "working"
    _output(rig, n_bytes=10, reports=["state=clear"])
    assert rig.activity is None  # no record, no title glyph, no agent signal either


def test_osc_7501_record_wins_over_a_contradicting_title_glyph() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    _output(rig, n_bytes=5, title="\u25c7 idle-looking title")
    assert rig.activity == "working"  # source 1 is still live; it beats source 2 outright


def test_an_invalid_report_does_not_erase_a_live_record() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    _output(rig, n_bytes=5, reports=["state=bogus"])
    assert rig.activity == "working"


# ---- source 2: title glyphs, only while source 1 is silent --------------------------------------


def test_title_asterisk_alone_is_idle() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, title="\u2733")
    assert rig.activity == "idle"


def test_title_asterisk_before_a_space_is_idle() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=10, title="\u2733 Compacting conversation")
    assert rig.activity == "idle"


def test_title_asterisk_with_no_space_is_not_recognised() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=10, title="\u2733x other text")
    assert rig.activity is None


@pytest.mark.parametrize("glyph", ["\u2800", "\u28ff", "\u25d0", "\u25d3", "\u2726", "\u23f2"])
def test_title_working_glyphs(glyph: str) -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=10, title=f"{glyph} doing something")
    assert rig.activity == "working"


def test_title_diamond_is_idle() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=10, title="\u25c7 idle")
    assert rig.activity == "idle"


def test_title_raised_hand_is_waiting() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=10, title="\u270b needs permission")
    assert rig.activity == "waiting"


# ---- source 3: BEL and the quiet fallback, agent only, sources 1 and 2 silent -------------------


def test_bel_means_waiting_until_the_next_input_for_an_agent() -> None:
    rig, _clock = _tracker(agent=True)
    _output(rig, n_bytes=1, bells=1)
    assert rig.activity == "waiting"
    rig.input()
    assert rig.activity is None


def test_bel_is_ignored_without_agent() -> None:
    rig, _clock = _tracker(agent=False)
    _output(rig, n_bytes=1, bells=1)
    assert rig.activity is None


def test_quiet_fallback_excludes_bytes_within_the_echo_window() -> None:
    rig, clock = _tracker(agent=True)
    rig.input()
    clock.advance(ECHO_S - 0.05)
    _output(rig, n_bytes=FALLBACK_BYTES)
    assert rig.activity is None  # counted as echo, not a real burst of program output


def test_quiet_fallback_counts_a_byte_landing_exactly_at_the_echo_boundary() -> None:
    rig, clock = _tracker(agent=True)
    rig.input()
    clock.advance(ECHO_S)
    _output(rig, n_bytes=FALLBACK_BYTES)
    assert rig.activity == "working"


def test_quiet_fallback_fires_once_enough_bytes_land_inside_the_window() -> None:
    rig, clock = _tracker(agent=True)
    rig.input()
    clock.advance(ECHO_S + 0.05)
    _output(rig, n_bytes=FALLBACK_BYTES)
    assert rig.activity == "working"


def test_quiet_fallback_counts_a_byte_landing_exactly_at_the_window_close() -> None:
    rig, clock = _tracker(agent=True)
    rig.input()
    clock.advance(FALLBACK_WINDOW_S)
    _output(rig, n_bytes=FALLBACK_BYTES)
    assert rig.activity == "working"


def test_quiet_fallback_ignores_bytes_once_the_window_has_closed() -> None:
    rig, clock = _tracker(agent=True)
    rig.input()
    clock.advance(FALLBACK_WINDOW_S + 0.5)
    _output(rig, n_bytes=FALLBACK_BYTES)
    assert rig.activity is None


def test_quiet_fallback_accumulates_across_calls_inside_the_window() -> None:
    rig, clock = _tracker(agent=True)
    rig.input()
    clock.advance(ECHO_S + 0.05)
    _output(rig, n_bytes=FALLBACK_BYTES // 2)
    assert rig.activity is None
    clock.advance(0.1)
    _output(rig, n_bytes=FALLBACK_BYTES // 2)
    assert rig.activity == "working"


def test_quiet_fallback_requires_agent() -> None:
    rig, clock = _tracker(agent=False)
    rig.input()
    clock.advance(ECHO_S + 0.05)
    _output(rig, n_bytes=FALLBACK_BYTES)
    assert rig.activity is None


def test_quiet_fallback_needs_a_prior_input() -> None:
    rig, _clock = _tracker(agent=True)
    _output(rig, n_bytes=FALLBACK_BYTES)
    assert rig.activity is None  # no input() yet, so no echo/fallback window to be inside


# ---- the QUIET_S debounce on working -> idle, any source ---------------------------------------


def test_working_survives_a_tick_before_quiet_s_has_passed() -> None:
    rig, clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    clock.advance(QUIET_S - 0.1)
    rig.tick()
    assert rig.activity == "working"


def test_working_decays_to_idle_once_quiet_s_has_passed_with_no_output() -> None:
    rig, clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    clock.advance(QUIET_S)
    rig.tick()
    assert rig.activity == "idle"


def test_new_output_revives_working_even_with_a_live_7501_record() -> None:
    rig, clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    clock.advance(QUIET_S)
    rig.tick()
    assert rig.activity == "idle"
    _output(rig, n_bytes=5)
    assert rig.activity == "working"  # the record still says working; fresh output revives it


def test_next_check_counts_down_to_the_quiet_deadline() -> None:
    rig, clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    assert rig.next_check() == pytest.approx(QUIET_S)
    clock.advance(0.5)
    assert rig.next_check() == pytest.approx(QUIET_S - 0.5)


def test_next_check_is_none_once_activity_is_not_working() -> None:
    rig, clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=working"])
    clock.advance(QUIET_S)
    rig.tick()
    assert rig.activity == "idle"
    assert rig.next_check() is None


# ---- prompt, RIS and program_ended: drop a non-sticky record, keep a done/error one -------------


def test_prompt_drops_a_working_record_and_resets_title_and_failed() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, title="some agent title", reports=["state=working"], command_done=1)
    assert rig.failed is True
    _output(rig, n_bytes=1, prompt=True)  # the failed command's own prompt keeps `failed`
    assert rig.activity is None
    assert rig.title is None
    assert rig.failed is True
    _output(rig, n_bytes=1, prompt=True)
    assert rig.failed is False


@pytest.mark.parametrize("state", ["done", "error"])
def test_prompt_keeps_a_done_or_error_record_and_its_title(state: str) -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, title="last agent title", reports=[f"state={state}"])
    _output(rig, n_bytes=1, prompt=True)
    assert rig.activity == "idle"
    assert rig.title == "last agent title"
    assert rig.failed is (state == "error")


def test_ris_has_the_same_reset_as_prompt() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, title="some agent title", reports=["state=blocked"])
    assert rig.activity == "waiting"
    _output(rig, n_bytes=1, ris=True)
    assert rig.activity is None
    assert rig.title is None


def test_program_ended_has_the_same_reset_as_prompt() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, title="some agent title", reports=["state=working"])
    rig.program_ended()
    assert rig.activity is None
    assert rig.title is None


def test_program_ended_keeps_a_sticky_error_record() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=20, reports=["state=error"])
    rig.program_ended()
    assert rig.activity == "idle"
    assert rig.failed is True


# ---- command_done --------------------------------------------------------------------------------


def test_zero_command_done_does_not_set_failed() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, command_done=0)
    assert rig.failed is False


def test_nonzero_command_done_sets_failed() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, command_done=7)
    assert rig.failed is True


def test_a_later_zero_command_done_does_not_clear_a_prior_failure() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, command_done=1)
    _output(rig, n_bytes=1, command_done=0)
    assert rig.failed is True


def test_prompt_and_nonzero_command_done_in_the_same_scan_leave_failed_true() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, prompt=True, command_done=1)
    assert rig.failed is True


def test_the_prompt_after_a_failure_keeps_it_and_a_second_prompt_clears_it() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, command_done=1)
    assert rig.failed is True
    _output(rig, n_bytes=1, prompt=True)  # the failed command's own prompt
    assert rig.failed is True
    _output(rig, n_bytes=1, prompt=True)
    assert rig.failed is False


def test_a_prompt_in_the_scan_after_a_failure_is_its_own_prompt_too() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, command_done=1, marks=["f"])
    _output(rig, n_bytes=1, prompt=True, marks=["a"])
    assert rig.failed is True


def test_a_ris_after_a_failure_clears_it() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=1, command_done=1)
    _output(rig, n_bytes=1, ris=True)
    assert rig.failed is False


def _failed_after(stream: bytes, cuts: list[int]) -> bool:
    """`failed` once `stream`, read in pieces cut at `cuts`, has gone through the real scanner."""
    rig, _clock = _tracker()
    scanner = OutputScanner()
    points = [0, *cuts, len(stream)]
    for start, end in zip(points, points[1:], strict=False):
        scan = scanner.feed(stream[start:end], start)
        rig.output(
            end - start,
            scan.title,
            scan.status,
            scan.bells,
            scan.prompt,
            scan.command_done,
            scan.ris,
            scan.marks,
        )
    return rig.failed


_A, _D1, _D0, _RIS = b"\x1b]133;A\x07", b"\x1b]133;D;1\x07", b"\x1b]133;D;0\x07", b"\x1bc"


@pytest.mark.parametrize(
    ("stream", "failed"),
    [
        (b"error text\r\n" + _D1 + _A + b"PS> ", True),  # a failure keeps its own prompt
        (_D1 + _A + _D0 + _A, False),  # the next command passed
        (_D1 + _A + _A, False),  # an empty Enter: the next prompt
        (_D1 + _RIS, False),
        (_RIS + _D1, True),
        (_A + _D1 + _A, True),  # a prompt, a failure, and the failure's own prompt
        (_A + _D1, True),
        (_D1 + _A + _D1 + _A, True),
        (_D1 + _A + _D1 + _A + _A, False),
    ],
)
def test_failed_is_the_same_however_the_reads_are_cut(stream: bytes, failed: bool) -> None:
    assert _failed_after(stream, []) is failed
    for cut in range(1, len(stream)):
        assert _failed_after(stream, [cut]) is failed, cut
    assert _failed_after(stream, list(range(1, len(stream)))) is failed, "byte by byte"


# ---- title: raw last -----------------------------------------------------------------------------


def test_title_keeps_its_last_value_when_a_scan_has_no_fresh_title() -> None:
    rig, _clock = _tracker()
    _output(rig, n_bytes=5, title="first title")
    _output(rig, n_bytes=5, title=None)
    assert rig.title == "first title"
