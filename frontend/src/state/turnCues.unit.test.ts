/**
 * Unit tests for state/turnCues.ts: `replyLanded` moves once when a live reply lands and never at
 * a turn's start or when an older history page is prepended; `liveTurn` is "running" only while
 * the newest turn is a live, running one.
 */
import { expect, test } from "vitest";
import { turnCues } from "./turnCues";
import type { Turn } from "./view";

function turn(id: string, overrides: Partial<Turn> = {}): Turn {
  return {
    id,
    user: null,
    blocks: [],
    status: "success",
    usage: null,
    durationMs: 0,
    history: false,
    ...overrides,
  };
}

const older = [turn("h1", { history: true }), turn("h2", { history: true })];

test("no turns: nothing landed and no live turn", () => {
  expect(turnCues(undefined)).toEqual({ replyLanded: "", liveTurn: "idle" });
  expect(turnCues([])).toEqual({ replyLanded: "", liveTurn: "idle" });
});

test("a chat of only history turns has no landed reply and no live turn", () => {
  expect(turnCues(older)).toEqual({ replyLanded: "", liveTurn: "idle" });
});

test("a live turn starting sets liveTurn and leaves replyLanded alone", () => {
  const before = turnCues([]);
  const started = turnCues([turn("t1", { status: "running" })]);
  expect(started.liveTurn).toBe("running");
  expect(started.replyLanded).toBe(before.replyLanded);

  const withHistory = [...older, turn("t1", { status: "running" })];
  expect(turnCues(withHistory)).toEqual({ replyLanded: "", liveTurn: "running" });
});

test.each(["success", "error", "cancelled"] as const)(
  "a live turn finishing as %s moves replyLanded to its id and liveTurn to idle",
  (status) => {
    expect(turnCues([turn("t1", { status: "running" })]).replyLanded).toBe("");
    expect(turnCues([turn("t1", { status })])).toEqual({ replyLanded: "t1", liveTurn: "idle" });
  },
);

test("the newest live turn names replyLanded, and a running one after it does not move it", () => {
  const done = [turn("t1"), turn("t2", { status: "error" })];
  expect(turnCues(done).replyLanded).toBe("t2");
  expect(turnCues([...done, turn("t3", { status: "running" })])).toEqual({
    replyLanded: "t2",
    liveTurn: "running",
  });
});

test("prepending older history turns moves neither value", () => {
  const none = [] as Turn[];
  const live = [turn("t1"), turn("t2", { status: "running" })];
  const finished = [turn("t1"), turn("t2")];
  for (const turns of [none, live, finished]) {
    expect(turnCues([...older, ...turns])).toEqual(turnCues(turns));
  }
});
