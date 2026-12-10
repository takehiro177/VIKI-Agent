// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import type { Envelope } from "../protocol";
import { createFrameNotifier, FRAME_MS, type FrameNotifierEnv } from "./frameNotifier";
import { AppStore } from "./store";

/** An environment with no real timers: the test fires each timer itself. */
function fakeEnv() {
  let next = 1;
  const timers = new Map<number, { cb: () => void; ms: number }>();
  const watchers = new Set<() => void>();
  const state = { hidden: false };
  const env: FrameNotifierEnv = {
    setTimer: (cb, ms) => {
      const handle = next++;
      timers.set(handle, { cb, ms });
      return handle;
    },
    clearTimer: (handle) => void timers.delete(handle),
    hidden: () => state.hidden,
    onVisibilityChange: (listener) => {
      watchers.add(listener);
      return () => void watchers.delete(listener);
    },
  };
  return {
    env,
    timers,
    /** Runs the one pending timer, the way the browser would. */
    fireTimer: () => {
      const [first] = [...timers.values()];
      timers.clear();
      first?.cb();
    },
    setHidden: (hidden: boolean) => {
      state.hidden = hidden;
      for (const watcher of [...watchers]) watcher();
    },
  };
}

test("deltas within FRAME_MS notify once, when the timer fires", () => {
  const fake = fakeEnv();
  const notifier = createFrameNotifier(fake.env);
  const notify = vi.fn();
  notifier.schedule(notify, true);
  notifier.schedule(notify, true);
  notifier.schedule(notify, true);
  expect(notify).not.toHaveBeenCalled();
  expect([...fake.timers.values()].map((timer) => timer.ms)).toEqual([FRAME_MS]);
  fake.fireTimer();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(fake.timers.size).toBe(0);
});

test("a commit that is not a delta notifies at once, once, and cancels the timer", () => {
  const fake = fakeEnv();
  const notifier = createFrameNotifier(fake.env);
  const early = vi.fn();
  const now = vi.fn();
  notifier.schedule(early, true);
  notifier.schedule(now, false);
  expect(now).toHaveBeenCalledTimes(1);
  expect(early).not.toHaveBeenCalled();
  expect(fake.timers.size).toBe(0);
  fake.fireTimer();
  expect(early).not.toHaveBeenCalled();
  expect(now).toHaveBeenCalledTimes(1);
});

test("after a flush the next delta waits for a new timer", () => {
  const fake = fakeEnv();
  const notifier = createFrameNotifier(fake.env);
  const notify = vi.fn();
  notifier.schedule(notify, true);
  fake.fireTimer();
  notifier.schedule(notify, true);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(fake.timers.size).toBe(1);
  fake.fireTimer();
  expect(notify).toHaveBeenCalledTimes(2);
});

test("while hidden every commit notifies at once", () => {
  const fake = fakeEnv();
  const notifier = createFrameNotifier(fake.env);
  fake.setHidden(true);
  const notify = vi.fn();
  notifier.schedule(notify, true);
  notifier.schedule(notify, true);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(fake.timers.size).toBe(0);
});

test("going hidden flushes a pending notification", () => {
  const fake = fakeEnv();
  const notifier = createFrameNotifier(fake.env);
  const notify = vi.fn();
  notifier.schedule(notify, true);
  fake.setHidden(true);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(fake.timers.size).toBe(0);
  fake.setHidden(false); // becoming visible again flushes nothing
  expect(notify).toHaveBeenCalledTimes(1);
});

test("with a store: five deltas then turn.done reach a listener once, holding all five", () => {
  const fake = fakeEnv();
  const store = new AppStore(createFrameNotifier(fake.env));
  const generation = "11111111-1111-4111-8111-111111111111";
  const frame = (type: string, seq: number, data: unknown) =>
    ({ v: 2, generation, request_id: "", type, session_id: "a", seq, data }) as Envelope;
  store.dispatch(
    frame("user.message", 1, { text: "hi", command: "", at: "2026-09-11T08:00:00.000Z" }),
  );
  const listener = vi.fn();
  store.subscribe(listener);
  for (let i = 0; i < 5; i += 1)
    store.dispatch(frame("text.delta", 2 + i, { block_id: "t1", text: `${i}` }));
  expect(listener).not.toHaveBeenCalled();
  store.dispatch(
    frame("turn.done", 7, {
      status: "success",
      usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 },
      context_percent: null,
      duration_ms: 0,
    }),
  );
  expect(listener).toHaveBeenCalledTimes(1);
  const block = store.getSnapshot().sessions.a?.turns.at(-1)?.blocks.at(-1);
  expect(block).toMatchObject({ kind: "text", text: "01234" });
  fake.fireTimer();
  expect(listener).toHaveBeenCalledTimes(1);
});

test("main.tsx gives createViki the frame notifier", () => {
  // Read from this test file's own URL, as App.test.tsx does; `here` stays a variable so Vite
  // does not rewrite the URL at build time.
  const here = import.meta.url;
  const mainSource: string = readFileSync(fileURLToPath(new URL("../main.tsx", here)), "utf-8");
  const needle = "notifier: createFrameNotifier(browserFrameEnv())";
  // Comments are stripped first, and the needle must sit inside the createViki call, so a
  // commented-out or moved line fails.
  const code = mainSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const start = code.indexOf("createViki({");
  expect(start).toBeGreaterThan(-1);
  const call = code.slice(start, code.indexOf("viki.client.connect()", start));
  expect(call.split(needle)).toHaveLength(2);
  expect(code.split(needle)).toHaveLength(2);
});
