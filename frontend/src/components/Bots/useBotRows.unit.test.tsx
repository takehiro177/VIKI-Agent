import { renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { BotRow, BotsApi, BotsList } from "../../clients/messaging/botsApi";
import { useBotRows } from "./useBotRows";

function client(result: Promise<BotsList>) {
  const list = vi.fn((_signal?: AbortSignal) => result);
  const api: Pick<BotsApi, "list"> = { list };
  return { api, list };
}

test("a missing api is unavailable and reads nothing", () => {
  expect(renderHook(() => useBotRows(null)).result.current).toEqual({ state: "unavailable" });
  expect(renderHook(() => useBotRows(undefined)).result.current).toEqual({ state: "unavailable" });
});

test("loading, then ready with the rows", async () => {
  const bots = [{ bot_id: "b" } as BotRow];
  const { api, list } = client(Promise.resolve({ bots } as BotsList));
  const { result } = renderHook(() => useBotRows(api));
  expect(result.current).toEqual({ state: "loading" });
  await waitFor(() => expect(result.current).toEqual({ state: "ready", bots }));
  expect(list).toHaveBeenCalledTimes(1);
});

test("a failed read is error", async () => {
  const { api } = client(Promise.reject(new Error("x")));
  const { result } = renderHook(() => useBotRows(api));
  await waitFor(() => expect(result.current).toEqual({ state: "error" }));
});

test("unmount aborts the read and sets no state", async () => {
  let resolve!: (v: BotsList) => void;
  const { api, list } = client(new Promise((r) => (resolve = r)));
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const { unmount } = renderHook(() => useBotRows(api));
  const signal = list.mock.calls[0]?.[0] as AbortSignal;
  expect(signal.aborted).toBe(false);
  unmount();
  expect(signal.aborted).toBe(true);
  resolve({ bots: [] } as unknown as BotsList);
  await Promise.resolve();
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test("a new api drops the old result and reads again", async () => {
  const a = client(Promise.resolve({ bots: [] } as unknown as BotsList));
  const b = client(new Promise(() => {}));
  const { result, rerender } = renderHook(({ api }) => useBotRows(api), {
    initialProps: { api: a.api },
  });
  await waitFor(() => expect(result.current.state).toBe("ready"));
  rerender({ api: b.api });
  expect(result.current).toEqual({ state: "loading" });
});

test("a new revision keeps the rows while it reads, another scope does not", async () => {
  const bots = [{ bot_id: "b" } as BotRow];
  const { api, list } = client(new Promise(() => {}));
  list.mockResolvedValueOnce({ bots } as BotsList);
  const { result, rerender } = renderHook(
    ({ revision, scope }) => useBotRows(api, revision, scope),
    { initialProps: { revision: 0, scope: "a" } },
  );
  await waitFor(() => expect(result.current.state).toBe("ready"));
  rerender({ revision: 1, scope: "a" });
  expect(result.current).toEqual({ state: "ready", bots });
  expect(list).toHaveBeenCalledTimes(2);
  rerender({ revision: 1, scope: "b" });
  expect(result.current).toEqual({ state: "loading" });
  expect(list).toHaveBeenCalledTimes(3);
});

test("returning to the same client after a disconnect does not reuse its earlier roster", async () => {
  const { api, list } = client(new Promise(() => {}));
  list.mockResolvedValueOnce({
    bots: [],
    scheduler: { state: "running", attended: true, paused: false },
  });
  const { result, rerender } = renderHook(({ online }) => useBotRows(online ? api : null, 0, "a"), {
    initialProps: { online: true },
  });
  await waitFor(() => expect(result.current.state).toBe("ready"));
  rerender({ online: false });
  expect(result.current.state).toBe("unavailable");
  rerender({ online: true });
  expect(result.current.state).toBe("loading");
  expect(list).toHaveBeenCalledTimes(2);
});
