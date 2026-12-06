import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode, StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ProjectsTimers, PullRead } from "../../state/projects";
import { PULL_MAX_MS, PULL_OPEN_MS } from "../../state/pullRefresh";
import { type BotHomeRefreshInput, useBotHomeRefresh } from "./botHomeRefresh";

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

/** A fresh object per call: each one stands for one settled read of a project. */
const ok = (): PullRead => ({ status: "ok", refusal: null, byWorktree: new Map() });
const failed = (): PullRead => ({ status: "failed", refusal: null, byWorktree: new Map() });

interface Props {
  active: boolean;
  projectIds: readonly string[];
  openIds: readonly string[];
  cue: string;
  rootsKey: number;
  pulls: ReadonlyMap<string, PullRead> | undefined;
}

const START: Props = {
  active: true,
  projectIds: ["p1", "p2"],
  openIds: [],
  cue: "s:1",
  rootsKey: 0,
  pulls: undefined,
};

/** Fresh callbacks on every render, as App passes them; the spies count across renders. */
function setup(over: Partial<Props> = {}, options: { strict?: boolean; pulls?: boolean } = {}) {
  const clock = fakeTimers();
  const refreshRoots = vi.fn();
  const nudge = vi.fn();
  const askPulls = vi.fn();
  let props: Props = { ...START, ...over };
  const view = renderHook(
    (p: Props) => {
      const input: BotHomeRefreshInput = {
        ...p,
        refreshRoots: () => refreshRoots(),
        nudge: (ids) => nudge([...ids]),
        timers: clock.timers,
        ...(options.pulls === false ? {} : { askPulls: (id: string) => askPulls(id) }),
      };
      useBotHomeRefresh(input);
    },
    {
      initialProps: props,
      ...(options.strict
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
  /** One settled read of each named project, the others kept as they were. */
  const settle = (reads: Record<string, PullRead>, patch: Partial<Props> = {}) => {
    const next = new Map(props.pulls ?? []);
    for (const [id, read] of Object.entries(reads)) next.set(id, read);
    change({ ...patch, pulls: next });
  };
  return { ...clock, refreshRoots, nudge, askPulls, view, change, settle };
}

test("nothing runs while inactive: no ask, no roots read, no timer", () => {
  const s = setup({ active: false, openIds: ["p1"] });
  s.change({ cue: "s:2" });
  s.change({ projectIds: ["p1", "p3"] });
  s.change({ rootsKey: 1 });
  s.settle({ p1: ok() });
  s.settle({ p1: failed() });
  s.settle({ p1: ok() });
  expect(s.refreshRoots).not.toHaveBeenCalled();
  expect(s.nudge).not.toHaveBeenCalled();
  expect(s.askPulls).not.toHaveBeenCalled();
  expect(s.timers.set).not.toHaveBeenCalled();
});

test("turning active reads the roots once and asks each project once, health first", () => {
  const order: string[] = [];
  const clock = fakeTimers();
  const { rerender } = renderHook(
    (p: Props) =>
      useBotHomeRefresh({
        ...p,
        refreshRoots: () => order.push("roots"),
        nudge: () => order.push("nudge"),
        askPulls: (id) => order.push(`pulls:${id}`),
        timers: clock.timers,
      }),
    { initialProps: { ...START, active: false } as Props },
  );
  expect(order).toEqual([]);
  rerender({ ...START, active: true });
  expect(order).toEqual(["roots", "nudge", "pulls:p1", "pulls:p2"]);
});

test("one show: one roots read, one health call for the list, one pull ask per project", () => {
  const s = setup();
  expect(s.refreshRoots).toHaveBeenCalledTimes(1);
  expect(s.nudge).toHaveBeenCalledTimes(1);
  expect(s.nudge).toHaveBeenLastCalledWith(["p1", "p2"]);
  expect(s.askPulls.mock.calls).toEqual([["p1"], ["p2"]]);
  expect(s.timers.set).not.toHaveBeenCalled();
});

test("a duplicate id is asked once and the hook asks no more ids than it is given", () => {
  const s = setup({ projectIds: ["p1", "p1", "p2"] });
  expect(s.nudge).toHaveBeenLastCalledWith(["p1", "p2"]);
  expect(s.askPulls.mock.calls).toEqual([["p1"], ["p2"]]);
});

test("a re-render with new callbacks and the same inputs restarts and re-asks nothing", () => {
  const s = setup({ openIds: ["p1"] });
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  const setCalls = vi.mocked(s.timers.set).mock.calls.length;
  s.change({ projectIds: ["p1", "p2"] });
  s.change({ openIds: ["p1"] });
  s.change({});
  expect(s.refreshRoots).toHaveBeenCalledTimes(1);
  expect(s.nudge).toHaveBeenCalledTimes(1);
  expect(s.askPulls).toHaveBeenCalledTimes(2);
  expect(s.timers.set).toHaveBeenCalledTimes(setCalls);
  expect(s.timers.clear).not.toHaveBeenCalled();
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
});

test("a landed reply (cue) asks again but reads no roots; a project change asks the new list", () => {
  const s = setup();
  s.change({ cue: "s:1" });
  expect(s.askPulls).toHaveBeenCalledTimes(2);
  s.change({ cue: "s:2" });
  expect(s.nudge).toHaveBeenCalledTimes(2);
  expect(s.askPulls).toHaveBeenCalledTimes(4);
  s.change({ projectIds: ["p3"] });
  expect(s.nudge).toHaveBeenLastCalledWith(["p3"]);
  expect(s.askPulls).toHaveBeenLastCalledWith("p3");
  expect(s.askPulls).toHaveBeenCalledTimes(5);
  expect(s.refreshRoots).toHaveBeenCalledTimes(1);
});

test("a cue that moved while inactive asks once on showing", () => {
  const s = setup({ active: false });
  s.change({ cue: "s:2" });
  s.change({ cue: "s:3" });
  s.change({ active: true });
  expect(s.nudge).toHaveBeenCalledTimes(1);
  expect(s.askPulls).toHaveBeenCalledTimes(2);
});

test("rootsKey moving reads the roots only, never asks, and no timer is involved", () => {
  const s = setup();
  s.change({ rootsKey: 1 });
  s.change({ rootsKey: 1 });
  s.change({ rootsKey: 2 });
  expect(s.refreshRoots).toHaveBeenCalledTimes(3);
  expect(s.nudge).toHaveBeenCalledTimes(1);
  expect(s.askPulls).toHaveBeenCalledTimes(2);
  expect(s.timers.set).not.toHaveBeenCalled();
});

test("an empty project list asks nothing but still reads the roots", () => {
  const s = setup({ projectIds: [] });
  s.change({ cue: "s:2" });
  expect(s.refreshRoots).toHaveBeenCalledTimes(1);
  expect(s.nudge).not.toHaveBeenCalled();
  expect(s.askPulls).not.toHaveBeenCalled();
});

test("without askPulls only health is asked", () => {
  const s = setup({}, { pulls: false });
  s.change({ cue: "s:2" });
  expect(s.nudge).toHaveBeenCalledTimes(2);
  expect(s.askPulls).not.toHaveBeenCalled();
});

test("a settled read with an open pull request arms one 60 s timer; it asks everything and never stacks", () => {
  const s = setup({ openIds: ["p1"] });
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  expect(PULL_OPEN_MS).toBe(60_000);
  s.settle({ p2: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.fire();
  expect(s.nudge).toHaveBeenCalledTimes(2);
  expect(s.askPulls).toHaveBeenCalledTimes(4);
  expect(s.refreshRoots).toHaveBeenCalledTimes(1);
  expect(s.delays()).toEqual([]);
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
});

test("a settled read with no open pull request arms no timer and clears the old one", () => {
  const s = setup({ openIds: ["p1"] });
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.settle({ p1: ok() }, { openIds: [] });
  expect(s.delays()).toEqual([]);
  s.settle({ p2: ok() });
  expect(s.delays()).toEqual([]);
});

test("one show then one minute with one open pull request, as counts", () => {
  const s = setup({ projectIds: ["p1"], openIds: ["p1"] });
  const show = {
    roots: s.refreshRoots.mock.calls.length,
    nudge: s.nudge.mock.calls.length,
    pulls: s.askPulls.mock.calls.length,
  };
  expect(show).toEqual({ roots: 1, nudge: 1, pulls: 1 });
  s.settle({ p1: ok() });
  s.fire();
  const minute = {
    roots: s.refreshRoots.mock.calls.length - show.roots,
    nudge: s.nudge.mock.calls.length - show.nudge,
    pulls: s.askPulls.mock.calls.length - show.pulls,
  };
  expect(minute).toEqual({ roots: 0, nudge: 1, pulls: 1 });
});

test("failed reads back off 120, 240, 480 and 600 s, then stay at 600 s", () => {
  const s = setup();
  const seen: number[] = [];
  for (let n = 0; n < 6; n++) {
    s.settle({ p1: failed() });
    seen.push(...s.delays());
  }
  expect(seen).toEqual([120_000, 240_000, 480_000, 600_000, 600_000, 600_000]);
  expect(PULL_MAX_MS).toBe(600_000);
});

test("during the back-off a cue asks nothing; turning active arms the wait instead", () => {
  const s = setup();
  s.settle({ p2: failed() });
  expect(s.askPulls).toHaveBeenCalledTimes(2);
  s.change({ cue: "s:2" });
  s.change({ cue: "s:3" });
  expect(s.nudge).toHaveBeenCalledTimes(1);
  expect(s.askPulls).toHaveBeenCalledTimes(2);
  expect(s.delays()).toEqual([120_000]);
  s.change({ active: false });
  expect(s.delays()).toEqual([]);
  s.change({ active: true });
  expect(s.askPulls).toHaveBeenCalledTimes(2);
  expect(s.delays()).toEqual([120_000]);
  expect(s.refreshRoots).toHaveBeenCalledTimes(2);
  s.fire();
  expect(s.askPulls).toHaveBeenCalledTimes(4);
});

test("an ok read ends the back-off: the cue asks again and the timer is 60 s", () => {
  const s = setup({ openIds: ["p1"] });
  s.settle({ p1: failed() });
  s.settle({ p1: failed() });
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.change({ cue: "s:2" });
  expect(s.askPulls).toHaveBeenCalledTimes(4);
  s.settle({ p1: failed() });
  expect(s.delays()).toEqual([120_000]);
});

test("an ok read of one project does not end another project's back-off", () => {
  const s = setup({ openIds: ["p1"] });
  s.settle({ p2: failed() });
  expect(s.delays()).toEqual([120_000]);
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([120_000]);
  s.change({ cue: "s:2" });
  expect(s.askPulls).toHaveBeenCalledTimes(2);
  s.settle({ p2: failed() });
  expect(s.delays()).toEqual([240_000]);
  s.settle({ p2: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
});

test("a project list change resets the back-off and asks", () => {
  const s = setup();
  s.settle({ p1: failed() });
  s.settle({ p1: failed() });
  expect(s.delays()).toEqual([240_000]);
  s.change({ projectIds: ["p1", "p3"] });
  expect(s.askPulls).toHaveBeenCalledTimes(4);
  expect(s.delays()).toEqual([]);
  s.settle({ p1: failed() });
  expect(s.delays()).toEqual([120_000]);
});

test("going inactive clears the timer; a read that settles meanwhile arms none", () => {
  const s = setup({ openIds: ["p1"] });
  s.settle({ p1: ok() });
  s.change({ active: false });
  expect(s.delays()).toEqual([]);
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([]);
  s.change({ active: true });
  expect(s.nudge).toHaveBeenCalledTimes(2);
});

test("unmounting clears the timer", () => {
  const s = setup({ openIds: ["p1"] });
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.view.unmount();
  expect(s.delays()).toEqual([]);
});

test("under StrictMode a mount, a settled read and an unmount leave no timer behind", () => {
  const s = setup({ openIds: ["p1"] }, { strict: true });
  const mounted = s.nudge.mock.calls.length;
  expect(mounted).toBeGreaterThanOrEqual(1);
  s.settle({ p1: ok() });
  expect(s.delays()).toEqual([PULL_OPEN_MS]);
  s.change({ cue: "s:2" });
  expect(s.nudge).toHaveBeenCalledTimes(mounted + 1);
  s.view.unmount();
  expect(s.delays()).toEqual([]);
});

test("reads already held at mount, or held by a project that joins later, are not settled reads", () => {
  const held = new Map([["p1", failed()]]);
  const s = setup({ pulls: held, openIds: ["p1"] });
  expect(s.delays()).toEqual([]);
  s.change({ cue: "s:2" });
  expect(s.nudge).toHaveBeenCalledTimes(2);
  const joined = new Map([...held, ["p3", failed()]]);
  s.change({ pulls: joined, projectIds: ["p1", "p3"] });
  expect(s.delays()).toEqual([]);
  expect(s.nudge).toHaveBeenCalledTimes(3);
});
