"""Merges every browser window's presence report into one picture of where the user is.

Event-loop only: `report` and `current` run synchronously wherever they are called (the
Decision API's presence route, and the engine's cycle), with no lock and no thread, because
every caller already runs on the asyncio loop. Nothing here awaits or sleeps.

A window that goes `WINDOW_TIMEOUT_S` without a new report no longer counts for anything
window-scoped (`focused`, the chosen chat and note, `launcher_open`, `typing`); at most
`MAX_WINDOWS` are kept at once, the stalest dropped first, so a client that opens windows without
closing them cannot grow this past a small, fixed size. A window's own `typing` holds until that
window reports `typing=False`, or until `TYPING_WINDOW_HOLD_S` (one missed client heartbeat,
`PRESENCE_HEARTBEAT_S`, plus the report's own `TYPING_HOLD_S`) after its last `typing=True`
report, or until the window is dropped; merged `typing` is true while any live window is within
its own hold. The wider, per-window hold (rather than one global `TYPING_HOLD_S` hold) matters
because the client only posts `typing=True` once per keystroke burst and then again on its own
heartbeat, not on every keystroke. `away` is not window-scoped: a report's `focused` holds off
`away` for `AWAY_S`, counting from the report itself and surviving every window's drop, since the
hold is unrelated to how long a quiet window takes to be dropped. The chosen chat and note are
those of the window whose focus, chat or note changed last, so a heartbeat alone moves nothing.
`page` is that window's too, except its counts of cards and runs: a window counts only the chats it
has opened, so the largest count of any live window is taken. The last page stays known after every
window is dropped. `seen_at` answers when
a focused window last reported a chat, or last reported it before that window's next report
named another chat or lost focus (the chat was in view until then), on the same `monotonic`
clock, for at most `MAX_SEEN` chats, the least recently seen dropped first.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, replace

from viki_agent.decision_loop.contracts import AWAY_S, TYPING_HOLD_S, PageFacts, Presence

WINDOW_TIMEOUT_S = 60  # a window with no report for this long is dropped
MAX_WINDOWS = 16  # the most windows tracked at once; a new one evicts the stalest over this
MAX_OPENED = 16
MAX_SEEN = 64  # seen_at() keeps at most this many chats, the least recently seen dropped first
PRESENCE_HEARTBEAT_S = 15  # the client's presence heartbeat cadence (usePresence.ts HEARTBEAT_MS)
TYPING_WINDOW_HOLD_S = PRESENCE_HEARTBEAT_S + TYPING_HOLD_S  # one missed heartbeat plus the hold

Opened = str | tuple[str, str]  # a chat id, or a note's (workspace_id, ref)


@dataclass
class _Window:
    """One window's last report, plus the bookkeeping `PresenceTracker` needs."""

    seq: int
    moved: int  # the `seq` of the report that last changed its focus, chat or note
    last_seen: float
    focused: bool
    chat_id: str | None
    chat_title: str | None
    note_ref: tuple[str, str] | None
    launcher_open: bool
    typing_until: float | None  # None once this window reports typing=False; set fresh on each
    # typing=True report to now + TYPING_WINDOW_HOLD_S, never carried over from an older report
    page: PageFacts | None  # the last one it sent; a report without one keeps it


class PresenceTracker:
    """Where the user is, merged from every window's own presence report.

    `monotonic` is read for "now" on every `report` and `current`; tests inject a fake one.
    """

    def __init__(self, *, monotonic: Callable[[], float]) -> None:
        self._monotonic = monotonic
        self._windows: dict[str, _Window] = {}
        self._seq = 0
        self._last_focused_at: float | None = None
        self._page: PageFacts | None = None
        self._focused_chat_id: str | None = None
        self._focused_note_ref: tuple[str, str] | None = None
        self._open_seq = 0
        self._open_log: deque[tuple[int, Opened]] = deque(maxlen=MAX_OPENED)
        self._seen: dict[str, float] = {}  # chat id -> last focused report, oldest first

    def report(self, window: str, presence: Presence) -> bool:
        """Merge one window's report; answer whether `current()` changed in a way the engine
        wakes for: focus, a typing start, the chosen chat or note, launcher open, or away. A
        report that only refreshes an already-held `typing`, repeats everything else, or changes
        only `page`, is not a change."""
        now = self._monotonic()
        self._prune(now)
        before = self._merge(now)
        self._seq += 1
        seq = self._seq
        if presence.focused:
            self._last_focused_at = now
        old = self._windows.get(window)
        still = old is not None and (old.focused, old.chat_id, old.note_ref) == (
            presence.focused,
            presence.chat_id,
            presence.note_ref,
        )
        if (
            old is not None
            and old.focused
            and old.chat_id
            and not (presence.focused and presence.chat_id == old.chat_id)
        ):
            self._stamp_seen(old.chat_id, now)  # it was in view until this report
        if presence.focused and presence.chat_id:
            self._stamp_seen(presence.chat_id, now)
        if window not in self._windows and len(self._windows) >= MAX_WINDOWS:
            stalest, _ = min(self._windows.items(), key=lambda pair: pair[1].seq)
            del self._windows[stalest]
        self._windows[window] = _Window(
            seq=seq,
            moved=old.moved if old is not None and still else seq,
            last_seen=now,
            focused=presence.focused,
            chat_id=presence.chat_id,
            chat_title=presence.chat_title,
            note_ref=presence.note_ref,
            launcher_open=presence.launcher_open,
            typing_until=now + TYPING_WINDOW_HOLD_S if presence.typing else None,
            page=presence.page or (old.page if old is not None else None),
        )
        self._record_opened()
        after = self._merge(now)
        self._page = after.page
        return (
            before.focused != after.focused
            or before.typing != after.typing
            or before.chat_id != after.chat_id
            or before.note_ref != after.note_ref
            or before.launcher_open != after.launcher_open
            or before.away != after.away
        )

    def current(self) -> Presence:
        """The merged presence: focused if any window is, that focused window's chat and note
        (else those of the window that changed last), typing if any live window is within
        `TYPING_WINDOW_HOLD_S` of its own last `typing=True` report and has not since reported
        `typing=False`, away without a focused report for `AWAY_S` (true before the first
        report), launcher open if any window has it open, and that window's page facts with the
        largest counts any window reports."""
        now = self._monotonic()
        self._prune(now)
        return self._merge(now)

    def opened_since(self, token: int) -> tuple[int, list[Opened]]:
        """Chat ids and (workspace_id, ref) notes that became the focused window's chat or note
        after `token`, newest last, at most `MAX_OPENED`; and the token to pass next time. Pass
        0 for every one still kept."""
        opened = [value for seq, value in self._open_log if seq > token]
        return self._open_seq, opened

    def seen_at(self, chat_id: str) -> float | None:
        """When a focused window last reported `chat_id` as its chat, or last had it in view (the
        report that moved the window off it), on the `monotonic` clock; None when none did among
        the `MAX_SEEN` chats kept."""
        return self._seen.get(chat_id)

    def _stamp_seen(self, chat_id: str, now: float) -> None:
        self._seen.pop(chat_id, None)  # re-insert: the dict stays oldest first
        self._seen[chat_id] = now
        while len(self._seen) > MAX_SEEN:
            del self._seen[next(iter(self._seen))]

    def _prune(self, now: float) -> None:
        stale = [
            wid for wid, win in self._windows.items() if now - win.last_seen >= WINDOW_TIMEOUT_S
        ]
        for wid in stale:
            del self._windows[wid]

    def _focused_windows(self) -> list[_Window]:
        return [win for win in self._windows.values() if win.focused]

    def _merge(self, now: float) -> Presence:
        windows = list(self._windows.values())
        focused_windows = self._focused_windows()
        pool = focused_windows or windows
        chat_id = chat_title = note_ref = None
        if pool:
            source = max(pool, key=lambda win: win.moved)
            chat_id, chat_title, note_ref = source.chat_id, source.chat_title, source.note_ref
        return Presence(
            focused=bool(focused_windows),
            typing=any(win.typing_until is not None and now <= win.typing_until for win in windows),
            away=self._last_focused_at is None or now - self._last_focused_at >= AWAY_S,
            chat_id=chat_id,
            chat_title=chat_title,
            note_ref=note_ref,
            launcher_open=any(win.launcher_open for win in windows),
            page=self._merged_page(windows, pool),
        )

    def _merged_page(self, windows: list[_Window], pool: list[_Window]) -> PageFacts | None:
        pages = [win.page for win in windows if win.page is not None]
        if not pages:
            return self._page
        source = max(pool, key=lambda win: win.moved)
        return replace(
            source.page or pages[-1],
            native_waiting=max(page.native_waiting for page in pages),
            runs_working=max(page.runs_working for page in pages),
            runs_review=max(page.runs_review for page in pages),
        )

    def _record_opened(self) -> None:
        """Log a new chat or note once it becomes the focused window's, so `opened_since` can
        tell the engine. Losing focus clears the tracked chat and note (not logged), so focus
        returning to the same one later is logged again."""
        focused = self._focused_windows()
        source = max(focused, key=lambda win: win.moved) if focused else None
        new_chat = source.chat_id if source else None
        new_note = source.note_ref if source else None
        if new_chat is not None and new_chat != self._focused_chat_id:
            self._append_opened(new_chat)
        if new_note is not None and new_note != self._focused_note_ref:
            self._append_opened(new_note)
        self._focused_chat_id = new_chat
        self._focused_note_ref = new_note

    def _append_opened(self, value: Opened) -> None:
        self._open_seq += 1
        self._open_log.append((self._open_seq, value))
