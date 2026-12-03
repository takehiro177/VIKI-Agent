/**
 * Off-screen terminal notices: a transition worth telling the user about, and the unread marks
 * terminal tabs and their Live now rows keep until they are seen.
 *
 * Rules:
 * - `terminalNotices` compares one `terminal.list` snapshot's rows against the next, matched by
 *   `terminal_id`. A row absent from `prev` is a first sighting and gives no notice.
 * - `useTerminalNotices` marks a notice's terminal unread only while it is off screen (`onScreen`
 *   false); an on-screen notice is dropped entirely, there is nothing to tell the user that they
 *   are not already looking at. The desktop notification itself additionally needs permission
 *   granted, `enabled`, outside quiet hours, and at least 5 s since that terminal's last one;
 *   marking unread needs none of that. A row that leaves the snapshot keeps its unread mark —
 *   only `seen` clears it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { tf } from "../i18n/t";
import { inQuietHours, type Notifier } from "./routineNotifications";
import { NOTICE_TITLE } from "./runNotifications";
import type { TerminalRow } from "./terminalProtocol";
import type { TerminalsSnapshot } from "./terminals";

export interface TerminalNotice {
  readonly id: string;
  readonly kind: "waiting" | "finished" | "failed" | "ended";
}

const THROTTLE_MS = 5_000;

/** What changed per terminal id from `prev` to `next`: working to waiting, working to idle
 * (failed when the row says so, finished otherwise), and ended turning true. A row new in `next`
 * gives none. */
export function terminalNotices(
  prev: readonly TerminalRow[],
  next: readonly TerminalRow[],
): TerminalNotice[] {
  const before = new Map(prev.map((row) => [row.terminal_id, row]));
  const notices: TerminalNotice[] = [];
  for (const row of next) {
    const prior = before.get(row.terminal_id);
    if (!prior) continue;
    if (prior.activity === "working" && row.activity === "waiting")
      notices.push({ id: row.terminal_id, kind: "waiting" });
    if (prior.activity === "working" && row.activity === "idle")
      notices.push({ id: row.terminal_id, kind: row.failed ? "failed" : "finished" });
    if (!prior.ended && row.ended) notices.push({ id: row.terminal_id, kind: "ended" });
  }
  return notices;
}

export interface TerminalNoticeOptions {
  snapshot: TerminalsSnapshot;
  enabled: boolean;
  quietStart: string | null;
  quietEnd: string | null;
  notifier: Notifier;
  /** Whether the terminal this id names is the one on screen right now. */
  onScreen: (id: string) => boolean;
  /** Where a notice's terminal is running, for its `{where}` placeholder. */
  where: (row: TerminalRow) => string;
  onOpen: (id: string) => void;
  now?: () => number;
}

export function useTerminalNotices({
  snapshot,
  enabled,
  quietStart,
  quietEnd,
  notifier,
  onScreen,
  where,
  onOpen,
  now = Date.now,
}: TerminalNoticeOptions): { unread: ReadonlySet<string>; seen: (id: string) => void } {
  const previous = useRef<readonly TerminalRow[] | null>(null);
  const lastShown = useRef(new Map<string, number>());
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const rows = snapshot.rows;
    const notices = previous.current ? terminalNotices(previous.current, rows) : [];
    previous.current = rows;
    const offScreen = notices.filter((notice) => !onScreen(notice.id));
    if (offScreen.length === 0) return;

    setUnread((current) => {
      const updated = new Set(current);
      for (const notice of offScreen) updated.add(notice.id);
      return updated;
    });

    if (!enabled || notifier.permission() !== "granted") return;
    if (inQuietHours(quietStart, quietEnd, new Date(now()))) return;
    const rowsById = new Map(rows.map((row) => [row.terminal_id, row]));
    const at = now();
    for (const notice of offScreen) {
      const row = rowsById.get(notice.id);
      const last = lastShown.current.get(notice.id);
      if (!row || (last !== undefined && at - last < THROTTLE_MS)) continue;
      lastShown.current.set(notice.id, at);
      notifier.show(
        NOTICE_TITLE,
        tf(`terminals.notice.${notice.kind}`, { where: where(row), title: row.title }),
        `terminal:${notice.id}`,
        () => onOpen(notice.id),
      );
    }
  }, [snapshot, enabled, quietStart, quietEnd, notifier, onScreen, where, onOpen, now]);

  const seen = useCallback((id: string) => {
    setUnread((current) => {
      if (!current.has(id)) return current;
      const updated = new Set(current);
      updated.delete(id);
      return updated;
    });
  }, []);

  return { unread, seen };
}
