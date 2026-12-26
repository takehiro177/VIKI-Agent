import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { AppSnapshot } from "../../state/store";
import { emptyView, type SessionView, type Turn } from "../../state/view";
import { useTestWaits } from "./useTestWaits";

const key = "viki.testWaits";
const first: Turn = {
  id: "t1",
  user: { text: "private prompt", command: "/private", at: "" },
  blocks: [],
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
};
const idle = { ...emptyView("a"), generation: "g1", synced: true, turns: [first] };

function app(...views: SessionView[]): AppSnapshot {
  return {
    sessions: Object.fromEntries(views.map((view) => [view.sessionId, view])),
    status: "open",
    others: [],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("only identifiers survive a reload, including the gap before chats are restored", () => {
  const initialProps = app(idle, { ...idle, sessionId: "b" });
  const hook = renderHook(useTestWaits, { initialProps });
  act(() => hook.result.current("a")?.toggle());
  expect(hook.result.current("a")?.marked).toBe(true);
  expect(hook.result.current("b")?.marked).toBe(false);
  expect(JSON.parse(sessionStorage.getItem(key) ?? "null")).toEqual([["a", "g1", "t1"]]);
  hook.unmount();
  const { result, rerender } = renderHook(useTestWaits, { initialProps: app() });
  expect(result.current("a")).toBeUndefined();
  rerender(app(emptyView("a")));
  rerender(initialProps);
  expect(result.current("a")?.marked).toBe(true);
  act(() => result.current("a")?.toggle());
  expect(result.current("a")?.marked).toBe(false);
  expect(sessionStorage.getItem(key)).toBeNull();
});

test("reconnect and older history hide or preserve the same mark without rewriting storage", () => {
  const initialProps = app({ ...idle, turns: [] });
  const { result, rerender } = renderHook(useTestWaits, { initialProps });
  act(() => result.current("a")?.toggle());
  const write = vi.spyOn(Storage.prototype, "setItem");
  rerender({ ...initialProps, status: "reconnecting" });
  expect(result.current("a")).toBeUndefined();
  rerender(app({ ...idle, synced: false }));
  expect(result.current("a")).toBeUndefined();
  rerender(app({ ...idle, turns: [{ ...first, history: true }] }));
  expect(result.current("a")?.marked).toBe(true);
  expect(write).not.toHaveBeenCalled();
  rerender(app(idle));
  expect(result.current("a")?.marked).toBe(false);
});

test("closed, blocked, refused and generationless sessions cannot be marked", () => {
  const holder = { session_id: "a", entrypoint: "", pid: 1, title: "" };
  const { result, rerender } = renderHook(useTestWaits, { initialProps: app(idle) });
  for (const change of [
    { closed: true },
    { blocked: { reason: "live_elsewhere", holder } },
    { openRefused: "unavailable" },
    { generation: null },
    { generation: "" },
  ] satisfies Partial<SessionView>[]) {
    rerender(app({ ...idle, ...change }));
    expect(result.current("a")).toBeUndefined();
  }
});

test.each([
  ["closed", app({ ...idle, closed: true })],
  ["removed", app()],
  ["another generation", app({ ...idle, generation: "g2" })],
  ["another turn", app({ ...idle, turns: [first, { ...first, id: "t2" }] })],
] as const)("a mark is forgotten for good when %s", (_, next) => {
  const { result, rerender } = renderHook(useTestWaits, { initialProps: app(idle) });
  act(() => result.current("a")?.toggle());
  rerender(next);
  expect(sessionStorage.getItem(key)).toBeNull();
  rerender(app(idle));
  expect(result.current("a")?.marked).toBe(false);
});

test("an old menu cannot replace a mark on the next turn", () => {
  const { result, rerender } = renderHook(useTestWaits, { initialProps: app(idle) });
  const old = result.current("a");
  rerender(app({ ...idle, turns: [{ ...first, id: "t2" }] }));
  act(() => result.current("a")?.toggle());
  act(() => old?.toggle());
  expect(result.current("a")?.marked).toBe(true);
});

test("mounting without marks leaves storage alone", () => {
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  const write = vi.spyOn(Storage.prototype, "setItem");
  renderHook(useTestWaits, { initialProps: app(idle) });
  expect(remove).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

test("at capacity an unheld ID makes room before a held chat loses its mark", () => {
  const old = Array.from({ length: 1023 }, (_, i) => [`unheld-${i}`, "g1", "t1"]);
  sessionStorage.setItem(key, JSON.stringify([["a", "g1", "t1"], ...old]));
  const initialProps = app(idle, { ...idle, sessionId: "b" });
  const { result } = renderHook(useTestWaits, { initialProps });
  act(() => result.current("b")?.toggle());
  expect(result.current("a")?.marked).toBe(true);
  expect(result.current("b")?.marked).toBe(true);
  expect(JSON.parse(sessionStorage.getItem(key) ?? "null")).toHaveLength(1024);
});

test.each(["{", '[["a","g1","t1","unexpected"]]', '[["a","g1",42]]'])(
  "malformed storage is ignored (%s)",
  (value) => {
    sessionStorage.setItem(key, value);
    const { result } = renderHook(useTestWaits, { initialProps: app(idle) });
    expect(result.current("a")?.marked).toBe(false);
  },
);

test("test waits still work in memory when storage refuses access", () => {
  vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
    throw Error("unavailable");
  });
  const { result } = renderHook(useTestWaits, { initialProps: app(idle) });
  act(() => result.current("a")?.toggle());
  expect(result.current("a")?.marked).toBe(true);
  act(() => result.current("a")?.toggle());
  expect(result.current("a")?.marked).toBe(false);
});
