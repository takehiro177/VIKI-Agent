/**
 * `useRailBots`: the left rail's Bots list, read on mount, window focus, a new client or vault
 * and a new refresh key. A fake `list` is settled by hand so each test decides the order in which
 * reads answer.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BotRow, BotsApi, BotsList } from "../../clients/messaging/botsApi";
import { useRailBots } from "./useRailBots";

interface Call {
  signal: AbortSignal | undefined;
  resolve(bots: BotRow[]): void;
  reject(): void;
}

function bot(id: string): BotRow {
  return { bot_id: id } as unknown as BotRow;
}

function fakeApi() {
  const calls: Call[] = [];
  const api = {
    list(signal?: AbortSignal) {
      return new Promise<BotsList>((resolve, reject) => {
        calls.push({
          signal,
          resolve: (bots) => resolve({ bots } as unknown as BotsList),
          reject: () => reject(new Error("unreadable")),
        });
      });
    },
  } as unknown as BotsApi;
  return { api, calls };
}

function ids(bots: BotRow[] | null): string[] | null {
  return bots ? bots.map((b) => b.bot_id) : null;
}

async function settle(action: () => void): Promise<void> {
  await act(async () => {
    action();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("reads once on mount and answers ready with the list", async () => {
  const { api, calls } = fakeApi();
  const { result } = renderHook(() => useRailBots(api, "v1", "k"));
  expect(calls).toHaveLength(1);
  expect(result.current).toMatchObject({ bots: null, read: "loading" });
  await settle(() => calls[0]?.resolve([bot("a")]));
  expect(ids(result.current.bots)).toEqual(["a"]);
  expect(result.current.read).toBe("ready");
});

test("reads once per window focus", async () => {
  const { api, calls } = fakeApi();
  renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => window.dispatchEvent(new Event("focus")));
  expect(calls).toHaveLength(2);
  await settle(() => window.dispatchEvent(new Event("focus")));
  expect(calls).toHaveLength(3);
});

test("reads once per vault change", () => {
  const { api, calls } = fakeApi();
  const { rerender } = renderHook(({ vault }) => useRailBots(api, vault, "k"), {
    initialProps: { vault: "v1" },
  });
  rerender({ vault: "v2" });
  expect(calls).toHaveLength(2);
});

test("reads once per new api object", () => {
  const first = fakeApi();
  const second = fakeApi();
  const { rerender } = renderHook(({ api }) => useRailBots(api, "v1", "k"), {
    initialProps: { api: first.api },
  });
  rerender({ api: second.api });
  expect(first.calls).toHaveLength(1);
  expect(second.calls).toHaveLength(1);
});

test("reads once per new refresh key and none for the same values", () => {
  const { api, calls } = fakeApi();
  const { rerender } = renderHook(({ key }) => useRailBots(api, "v1", key), {
    initialProps: { key: "k1" },
  });
  rerender({ key: "k1" });
  expect(calls).toHaveLength(1);
  rerender({ key: "k2" });
  expect(calls).toHaveLength(2);
});

test("a failed answer keeps the list and the next good answer reads ready", async () => {
  const { api, calls } = fakeApi();
  const { result } = renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => calls[0]?.resolve([bot("a")]));
  await settle(() => window.dispatchEvent(new Event("focus")));
  await settle(() => calls[1]?.reject());
  expect(ids(result.current.bots)).toEqual(["a"]);
  expect(result.current.read).toBe("failed");
  await settle(() => result.current.retry());
  await settle(() => calls[2]?.resolve([bot("a"), bot("b")]));
  expect(ids(result.current.bots)).toEqual(["a", "b"]);
  expect(result.current.read).toBe("ready");
});

test("a first read that fails reports failed with no list", async () => {
  const { api, calls } = fakeApi();
  const { result } = renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => calls[0]?.reject());
  expect(result.current).toMatchObject({ bots: null, read: "failed" });
});

test("a refresh in flight leaves bots and read as they were until it answers", async () => {
  const { api, calls } = fakeApi();
  const { result, rerender } = renderHook(({ vault }) => useRailBots(api, vault, "k"), {
    initialProps: { vault: "v1" },
  });
  await settle(() => calls[0]?.resolve([bot("a")]));
  await settle(() => window.dispatchEvent(new Event("focus")));
  expect(ids(result.current.bots)).toEqual(["a"]);
  expect(result.current.read).toBe("ready");
  rerender({ vault: "v2" });
  expect(ids(result.current.bots)).toEqual(["a"]);
  expect(result.current.read).toBe("ready");
  await settle(() => calls[2]?.resolve([bot("c")]));
  expect(ids(result.current.bots)).toEqual(["c"]);
  expect(result.current.read).toBe("ready");
});

test("a new read aborts the one before it", async () => {
  const { api, calls } = fakeApi();
  renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => window.dispatchEvent(new Event("focus")));
  expect(calls[0]?.signal?.aborted).toBe(true);
  expect(calls[1]?.signal?.aborted).toBe(false);
});

test("a late answer from an aborted read is dropped when the newer read settles first", async () => {
  const { api, calls } = fakeApi();
  const { result } = renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => window.dispatchEvent(new Event("focus")));
  await settle(() => calls[1]?.resolve([bot("new")]));
  await settle(() => calls[0]?.resolve([bot("old")]));
  expect(ids(result.current.bots)).toEqual(["new"]);
  await settle(() => window.dispatchEvent(new Event("focus")));
  await settle(() => calls[2]?.resolve([bot("newest")]));
  await settle(() => calls[1]?.reject());
  expect(ids(result.current.bots)).toEqual(["newest"]);
  expect(result.current.read).toBe("ready");
});

test("a late answer from an aborted read is dropped when it settles before the newer one", async () => {
  const { api, calls } = fakeApi();
  const { result } = renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => calls[0]?.resolve([bot("a")]));
  await settle(() => window.dispatchEvent(new Event("focus")));
  await settle(() => window.dispatchEvent(new Event("focus")));
  await settle(() => calls[1]?.resolve([bot("stale")]));
  expect(ids(result.current.bots)).toEqual(["a"]);
  await settle(() => calls[1]?.reject());
  expect(result.current.read).toBe("ready");
  await settle(() => calls[2]?.resolve([bot("fresh")]));
  expect(ids(result.current.bots)).toEqual(["fresh"]);
});

test("a new api object gives no list and loading in the render that receives it", async () => {
  const first = fakeApi();
  const second = fakeApi();
  const seen: { api: BotsApi; bots: string[] | null; read: string }[] = [];
  const { result, rerender } = renderHook(
    ({ api }) => {
      const value = useRailBots(api, "v1", "k");
      seen.push({ api, bots: ids(value.bots), read: value.read });
      return value;
    },
    { initialProps: { api: first.api } },
  );
  await settle(() => first.calls[0]?.resolve([bot("a")]));
  expect(ids(result.current.bots)).toEqual(["a"]);
  rerender({ api: second.api });
  for (const frame of seen.filter((s) => s.api === second.api)) {
    expect(frame).toMatchObject({ bots: null, read: "loading" });
  }
  expect(seen.some((s) => s.api === second.api)).toBe(true);
  await settle(() => first.calls[0]?.resolve([bot("late")]));
  expect(result.current).toMatchObject({ bots: null, read: "loading" });
});

test("a null api reads nothing and retry does nothing", async () => {
  const { calls } = fakeApi();
  const { result } = renderHook(() => useRailBots(null, "v1", "k"));
  expect(result.current).toMatchObject({ bots: null, read: "loading" });
  await settle(() => result.current.retry());
  await settle(() => window.dispatchEvent(new Event("focus")));
  expect(calls).toHaveLength(0);
  expect(result.current).toMatchObject({ bots: null, read: "loading" });
});

test("retry reads exactly once", async () => {
  const { api, calls } = fakeApi();
  const { result } = renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => calls[0]?.resolve([bot("a")]));
  await settle(() => result.current.retry());
  expect(calls).toHaveLength(2);
});

test("refreshes a visible list, skipping hidden windows and dropping the timer on unmount", async () => {
  const { api, calls } = fakeApi();
  const { unmount } = renderHook(() => useRailBots(api, "v1", "k"));
  await settle(() => calls[0]?.resolve([bot("a")]));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  vi.advanceTimersByTime(30000);
  expect(calls).toHaveLength(1);
  hidden.mockRestore();
  vi.advanceTimersByTime(30000);
  expect(calls).toHaveLength(2);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test("unmount aborts the pending read and stops listening for focus", async () => {
  const { api, calls } = fakeApi();
  const { unmount } = renderHook(() => useRailBots(api, "v1", "k"));
  unmount();
  expect(calls[0]?.signal?.aborted).toBe(true);
  window.dispatchEvent(new Event("focus"));
  expect(calls).toHaveLength(1);
});
