/**
 * Unit tests for state/terminalNotices.ts: the working/waiting/idle/ended transition rules, and
 * the off-screen unread-and-notify hook built on them.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { tf } from "../i18n/t";
import type { Notifier, NotifyPermission } from "./routineNotifications";
import { NOTICE_TITLE } from "./runNotifications";
import { type TerminalNoticeOptions, terminalNotices, useTerminalNotices } from "./terminalNotices";
import type { TerminalRow } from "./terminalProtocol";
import type { TerminalsSnapshot } from "./terminals";

function row(over: Partial<TerminalRow> = {}): TerminalRow {
  return {
    terminal_id: "t1",
    workspace_id: "w1",
    worktree_id: null,
    agent: "shell",
    label: "Shell",
    title: "PowerShell",
    activity: null,
    failed: false,
    exit_code: null,
    ended: false,
    created_at: "2026-01-01T00:00:00.000Z",
    cols: 80,
    rows: 24,
    ...over,
  };
}

function snapshotOf(...rows: TerminalRow[]): TerminalsSnapshot {
  return { ready: true, supported: true, windowsBuild: null, rows };
}

describe("terminalNotices", () => {
  test("working to waiting notices waiting", () => {
    const prev = [row({ activity: "working" })];
    const next = [row({ activity: "waiting" })];
    expect(terminalNotices(prev, next)).toEqual([{ id: "t1", kind: "waiting" }]);
  });

  test("waiting is noticed only straight from working, not from idle or null", () => {
    expect(terminalNotices([row({ activity: "idle" })], [row({ activity: "waiting" })])).toEqual(
      [],
    );
    expect(terminalNotices([row({ activity: null })], [row({ activity: "waiting" })])).toEqual([]);
  });

  test("working to idle, not failed, notices finished", () => {
    const prev = [row({ activity: "working" })];
    const next = [row({ activity: "idle", failed: false })];
    expect(terminalNotices(prev, next)).toEqual([{ id: "t1", kind: "finished" }]);
  });

  test("working to idle, failed, notices failed", () => {
    const prev = [row({ activity: "working" })];
    const next = [row({ activity: "idle", failed: true })];
    expect(terminalNotices(prev, next)).toEqual([{ id: "t1", kind: "failed" }]);
  });

  test("idle is noticed only straight from working, not from waiting or null", () => {
    expect(terminalNotices([row({ activity: "waiting" })], [row({ activity: "idle" })])).toEqual(
      [],
    );
    expect(terminalNotices([row({ activity: null })], [row({ activity: "idle" })])).toEqual([]);
  });

  test("ended false to true notices ended", () => {
    const prev = [row({ ended: false })];
    const next = [row({ ended: true })];
    expect(terminalNotices(prev, next)).toEqual([{ id: "t1", kind: "ended" }]);
  });

  test("a row new in next gives none", () => {
    expect(terminalNotices([], [row({ activity: "waiting" })])).toEqual([]);
  });

  test("an unchanged row notices nothing", () => {
    const steady = [row({ activity: "working" })];
    expect(terminalNotices(steady, steady)).toEqual([]);
  });

  test("a row gone from next is simply absent, no crash", () => {
    const prev = [row({ activity: "working" }), row({ terminal_id: "t2", activity: "working" })];
    expect(terminalNotices(prev, [row({ activity: "waiting" })])).toEqual([
      { id: "t1", kind: "waiting" },
    ]);
  });

  test("idle-failed and ended turning true in the same step notice separately", () => {
    const prev = [row({ activity: "working", ended: false })];
    const next = [row({ activity: "idle", failed: true, ended: true })];
    expect(terminalNotices(prev, next)).toEqual([
      { id: "t1", kind: "failed" },
      { id: "t1", kind: "ended" },
    ]);
  });

  test("a transition on one row among several only notices that row", () => {
    const prev = [row({ activity: "working" }), row({ terminal_id: "t2", activity: "waiting" })];
    const next = [row({ activity: "waiting" }), row({ terminal_id: "t2", activity: "waiting" })];
    expect(terminalNotices(prev, next)).toEqual([{ id: "t1", kind: "waiting" }]);
  });
});

function fakeNotifier(permission: NotifyPermission = "granted") {
  const shown: { title: string; body: string; tag: string; onClick: () => void }[] = [];
  const notifier: Notifier = {
    permission: () => permission,
    request: async () => permission,
    show: (title, body, tag, onClick) => shown.push({ title, body, tag, onClick }),
  };
  return { notifier, shown };
}

function mount(over: Partial<TerminalNoticeOptions> = {}) {
  const fake = fakeNotifier();
  const onOpen = vi.fn();
  let clock = new Date(2026, 9, 3, 12, 0).getTime();
  const base: TerminalNoticeOptions = {
    snapshot: snapshotOf(),
    enabled: true,
    quietStart: null,
    quietEnd: null,
    notifier: fake.notifier,
    onScreen: () => false,
    where: () => "This folder",
    onOpen,
    now: () => clock,
    ...over,
  };
  const view = renderHook((props: TerminalNoticeOptions) => useTerminalNotices(props), {
    initialProps: base,
  });
  let props = base;
  return {
    ...fake,
    onOpen,
    unread: () => view.result.current.unread,
    seen(id: string) {
      act(() => view.result.current.seen(id));
    },
    advance(ms: number) {
      clock += ms;
    },
    update(next: Partial<TerminalNoticeOptions>) {
      props = { ...props, ...next };
      view.rerender(props);
    },
  };
}

describe("useTerminalNotices", () => {
  test("the first snapshot is silent, even with a row already waiting", () => {
    const mounted = mount({ snapshot: snapshotOf(row({ activity: "waiting" })) });
    expect(mounted.shown).toEqual([]);
    expect(mounted.unread()).toEqual(new Set());
  });

  test("an off-screen transition marks it unread and shows a notice", () => {
    const mounted = mount();
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) });
    expect(mounted.unread()).toEqual(new Set(["t1"]));
    expect(mounted.shown).toHaveLength(1);
    expect(mounted.shown[0]).toMatchObject({
      title: NOTICE_TITLE,
      body: tf("terminals.notice.waiting", { where: "This folder", title: "PowerShell" }),
      tag: "terminal:t1",
    });
  });

  test("an on-screen transition neither marks unread nor notifies", () => {
    const mounted = mount({ onScreen: (id) => id === "t1" });
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) });
    expect(mounted.unread()).toEqual(new Set());
    expect(mounted.shown).toEqual([]);
  });

  test("seen clears the unread mark", () => {
    const mounted = mount();
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) });
    expect(mounted.unread()).toEqual(new Set(["t1"]));
    mounted.seen("t1");
    expect(mounted.unread()).toEqual(new Set());
  });

  test("a row gone from the snapshot leaves its unread mark; only seen clears it", () => {
    const mounted = mount();
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) });
    expect(mounted.unread()).toEqual(new Set(["t1"]));
    mounted.update({ snapshot: snapshotOf() }); // the terminal closed and is gone
    expect(mounted.unread()).toEqual(new Set(["t1"]));
  });

  test("finished and failed read the row's own failed flag", () => {
    const mounted = mount();
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "idle", failed: false })) });
    mounted.update({ snapshot: snapshotOf(row({ terminal_id: "t2", activity: "working" })) });
    mounted.update({
      snapshot: snapshotOf(row({ terminal_id: "t2", activity: "idle", failed: true })),
    });
    expect(mounted.shown.map((s) => s.body)).toEqual([
      tf("terminals.notice.finished", { where: "This folder", title: "PowerShell" }),
      tf("terminals.notice.failed", { where: "This folder", title: "PowerShell" }),
    ]);
  });

  test("a click calls onOpen with the terminal id", () => {
    const mounted = mount();
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) });
    mounted.shown[0]?.onClick();
    expect(mounted.onOpen).toHaveBeenCalledExactlyOnceWith("t1");
  });

  test("two transitions on the same terminal inside 5s show once; past 5s show again", () => {
    const mounted = mount();
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) });
    mounted.advance(1_000);
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) }); // 1s later: held back
    expect(mounted.shown).toHaveLength(1);
    mounted.advance(5_000);
    mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
    mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) }); // 6s after the first
    expect(mounted.shown).toHaveLength(2);
  });

  describe.each([
    ["notifications are disabled", { enabled: false }, { enabled: true }],
    ["permission is not granted", { notifier: fakeNotifier("denied").notifier }, null],
    [
      "in quiet hours",
      { quietStart: "11:00", quietEnd: "13:00" },
      { quietStart: null, quietEnd: null },
    ],
  ] as [string, Partial<TerminalNoticeOptions>, Partial<TerminalNoticeOptions> | null][])(
    "%s",
    (_label, hold, release) => {
      test("the desktop notice is held back, but the terminal is still marked unread", () => {
        const mounted = mount(hold);
        mounted.update({ snapshot: snapshotOf(row({ activity: "working" })) });
        mounted.update({ snapshot: snapshotOf(row({ activity: "waiting" })) });
        expect(mounted.shown).toEqual([]);
        expect(mounted.unread()).toEqual(new Set(["t1"]));

        // the hold ends; a genuinely new transition now notifies too
        mounted.update({ ...(release ?? { notifier: mounted.notifier }) });
        mounted.update({
          snapshot: snapshotOf(row({ terminal_id: "t2", activity: "working" })),
        });
        mounted.update({
          snapshot: snapshotOf(row({ terminal_id: "t2", activity: "waiting" })),
        });
        expect(mounted.shown).toHaveLength(1);
      });
    },
  );
});
