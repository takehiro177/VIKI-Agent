import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode, StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { PullJson } from "../clients/code/pullsApi";
import type { ProjectsTimers, PullRead } from "./projects";
import { PULL_MAX_MS, PULL_OPEN_MS, useDocumentVisible, usePullRefresh } from "./pullRefresh";

const WS = "ws-1";
const WT = "wt-1";

afterEach(cleanup);

/** Timers that never run by themselves: a test fires the armed one. */
function fakeTimers() {
  const armed = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  const timers: ProjectsTimers = {
    set: vi.fn((callback: () => void, ms: number) => {
      armed.set(next, { callback, ms });
      return next++;
    }),
    clear: vi.fn((handle: number) => {
      armed.delete(handle);
    }),
  };
  return {
    timers,
    delays: () => [...armed.values()].map((timer) => timer.ms),
    fire() {
      const entry = [...armed.entries()][0];
      if (!entry) throw new Error("no timer armed");
      armed.delete(entry[0]);
      act(() => entry[1].callback());
    },
  };
}

function pull(state: PullJson["state"]): PullJson {
  return {
    number: 7,
    title: "Fix login",
    url: "https://github.com/o/r/pull/7",
    state,
    is_draft: false,
    review_decision: null,
    head_ref_name: "viki/p",
    head_ref_oid: "a".repeat(40),
    updated_at: null,
    checks: [],
  };
}

/** A fresh object per call: each one stands for one settled read of the project. */
function ok(state: PullJson["state"] | null): PullRead {
  return {
    status: "ok",
    refusal: null,
    byWorktree: new Map([
      [WT, { worktree_id: WT, pull: state ? pull(state) : null, others: [], head_matches: true }],
    ]),
  };
}

const failed = (): PullRead => ({ status: "failed", refusal: null, byWorktree: new Map() });

interface Props {
  active: boolean;
  worktreeId: string | null;
  cue: string;
  read: PullRead | undefined;
}

function setup(over: Partial<Props> = {}, strict = false) {
  const clock = fakeTimers();
  const ask = vi.fn();
  let props: Props = { active: true, worktreeId: WT, cue: "s:1", read: undefined, ...over };
  const view = renderHook(
    (p: Props) => usePullRefresh({ ...p, workspaceId: WS, ask, timers: clock.timers }),
    {
      initialProps: props,
      ...(strict
        ? {
            wrapper: ({ children }: { children: ReactNode }) =>
              createElement(StrictMode, null, children),
          }
        : {}),
    },
  );
  const change = (patch: Partial<Props>) => {
    props = { ...props, ...patch };
    view.rerender(props);
  };
  return { ...clock, ask, view, change };
}

test("nothing asks and no timer is armed while the hook is inactive", () => {
  const s = setup({ active: false });
  s.change({ cue: "s:2" });
  s.change({ worktreeId: "wt-2" });
  s.change({ read: ok("OPEN") });
  s.change({ read: failed() });
  s.change({ read: ok("OPEN") });
  act(() => s.view.result.current.retry());
  expect(s.ask).toHaveBeenCalledTimes(1);
  expect(s.timers.set).not.toHaveBeenCalled();
});

test("a chat that is not in a worktree asks nothing even when the tab is active", () => {
  const s = setup({ worktreeId: null });
  s.change({ cue: "s:2" });
  s.change({ read: ok("OPEN") });
  expect(s.ask).not.toHaveBeenCalled();
  expect(s.timers.set).not.toHaveBeenCalled();
});

test("it asks once when it becomes active, on a cue change and on a worktree change", () => {
  const s = setup({ active: false });
  expect(s.ask).not.toHaveBeenCalled();
  s.change({ active: true });
  expect(s.ask).toHaveBeenCalledTimes(1);
  expect(s.ask).toHaveBeenLastCalledWith(WS);
  s.change({ cue: "s:1" });
  expect(s.ask).toHaveBeenCalledTimes(1);
  s.change({ cue: "s:2" });
  expect(s.ask).toHaveBeenCalledTimes(2);
  s.change({ worktreeId: "wt-2" });
  expect(s.ask).toHaveBeenCalledTimes(3);
});

test("an active mount asks once", () => {
  const s = setup();
  expect(s.ask).toHaveBeenCalledTimes(1);
});

test("a read of an OPEN pull request arms one 60 s timer, and the timer asks", () => {
  const s = setup();
  s.change({ read: ok("OPEN") });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  expect(PULL_OPEN_MS).toBe(60_000);
  s.fire();
  expect(s.ask).toHaveBeenCalledTimes(2);
  // The next settled read re-arms it; a second read does not stack timers.
  s.change({ read: ok("OPEN") });
  s.change({ read: ok("OPEN") });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
});

test.each([
  ["MERGED", ok("MERGED")],
  ["CLOSED", ok("CLOSED")],
  ["no pull request", ok(null)],
  ["a refusal", { status: "ok", refusal: "gh_signed_out", byWorktree: new Map() } as PullRead],
  [
    "a row error",
    {
      status: "ok",
      refusal: null,
      byWorktree: new Map([[WT, { worktree_id: WT, error: "not_github" }]]),
    } as PullRead,
  ],
  [
    "a worktree the answer lacks",
    { status: "ok", refusal: null, byWorktree: new Map() } as PullRead,
  ],
])("a read with %s arms no timer and clears the old one", (_name, read) => {
  const s = setup();
  s.change({ read: ok("OPEN") });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.change({ read });
  expect(s.delays()).toEqual([]);
});

test("failed reads back off 120, 240, 480 and 600 s, then stay at 600 s", () => {
  const s = setup();
  const seen: number[] = [];
  for (let n = 0; n < 6; n++) {
    s.change({ read: failed() });
    seen.push(...s.delays());
  }
  expect(seen).toEqual([120_000, 240_000, 480_000, 600_000, 600_000, 600_000]);
  expect(PULL_MAX_MS).toBe(600_000);
});

test("during the back-off a cue change asks nothing; becoming active arms the wait instead", () => {
  const s = setup();
  s.change({ read: failed() });
  expect(s.ask).toHaveBeenCalledTimes(1);
  s.change({ cue: "s:2" });
  s.change({ cue: "s:3" });
  expect(s.ask).toHaveBeenCalledTimes(1);
  expect(s.delays()).toEqual([120_000]);
  s.change({ active: false });
  expect(s.delays()).toEqual([]);
  s.change({ active: true });
  expect(s.ask).toHaveBeenCalledTimes(1);
  expect(s.delays()).toEqual([120_000]);
  s.fire();
  expect(s.ask).toHaveBeenCalledTimes(2);
});

test("an ok read ends the back-off: the cue asks again and the timer is 60 s", () => {
  const s = setup();
  s.change({ read: failed() });
  s.change({ read: failed() });
  s.change({ read: ok("OPEN") });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.change({ cue: "s:2" });
  expect(s.ask).toHaveBeenCalledTimes(2);
  s.change({ read: failed() });
  expect(s.delays()).toEqual([120_000]);
});

test("a worktree change resets the back-off and asks", () => {
  const s = setup();
  s.change({ read: failed() });
  s.change({ read: failed() });
  expect(s.delays()).toEqual([240_000]);
  s.change({ worktreeId: "wt-2" });
  expect(s.ask).toHaveBeenCalledTimes(2);
  expect(s.delays()).toEqual([]);
  s.change({ read: failed() });
  expect(s.delays()).toEqual([120_000]);
});

test("retry resets the back-off, drops the wait and asks", () => {
  const s = setup();
  s.change({ read: failed() });
  s.change({ read: failed() });
  act(() => s.view.result.current.retry());
  expect(s.ask).toHaveBeenCalledTimes(2);
  expect(s.ask).toHaveBeenLastCalledWith(WS);
  expect(s.delays()).toEqual([]);
  s.change({ cue: "s:2" });
  expect(s.ask).toHaveBeenCalledTimes(3);
  s.change({ read: failed() });
  expect(s.delays()).toEqual([120_000]);
});

test("going inactive clears the timer; a read that settles meanwhile arms none", () => {
  const s = setup();
  s.change({ read: ok("OPEN") });
  s.change({ active: false });
  expect(s.delays()).toEqual([]);
  s.change({ read: ok("OPEN") });
  expect(s.delays()).toEqual([]);
  s.change({ active: true });
  expect(s.ask).toHaveBeenCalledTimes(2);
});

test("unmounting clears the timer", () => {
  const s = setup();
  s.change({ read: ok("OPEN") });
  s.view.unmount();
  expect(s.delays()).toEqual([]);
});

test("under StrictMode a mount, a settled read and an unmount leave no timer behind", () => {
  const s = setup({}, true);
  const mounted = s.ask.mock.calls.length;
  expect(mounted).toBeGreaterThanOrEqual(1);
  s.change({ read: ok("OPEN") });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.change({ cue: "s:2" });
  expect(s.ask).toHaveBeenCalledTimes(mounted + 1);
  s.view.unmount();
  expect(s.delays()).toEqual([]);
});

test("a read already held at mount is not counted as a settled read", () => {
  const s = setup({ read: failed() });
  expect(s.ask).toHaveBeenCalledTimes(1);
  expect(s.delays()).toEqual([]);
  s.change({ cue: "s:2" });
  expect(s.ask).toHaveBeenCalledTimes(2);
});

test("useDocumentVisible follows visibilitychange and removes its listener", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const view = renderHook(() => useDocumentVisible());
  expect(view.result.current).toBe(true);
  hidden.mockReturnValue(true);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(view.result.current).toBe(false);
  hidden.mockReturnValue(false);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(view.result.current).toBe(true);
  const remove = vi.spyOn(document, "removeEventListener");
  view.unmount();
  expect(remove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  hidden.mockRestore();
  remove.mockRestore();
});

test("starting hidden reads false", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const view = renderHook(() => useDocumentVisible());
  expect(view.result.current).toBe(false);
  hidden.mockRestore();
});
