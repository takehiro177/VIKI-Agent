import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { type CodeApi, CodeApiError, type CodeTree } from "../../clients/code/codeApi";
import { useDirListing } from "./useDirListing";

type Pending = {
  path: string;
  signal?: AbortSignal | undefined;
  resolve: (t: CodeTree) => void;
  reject: (e: unknown) => void;
};

function deferredApi() {
  const pending: Pending[] = [];
  const tree = vi.fn((_id: string, path: string, signal?: AbortSignal) => {
    return new Promise<CodeTree>((resolve, reject) => {
      pending.push({ path, signal, resolve, reject });
    });
  });
  return { api: { tree } as unknown as CodeApi, pending, tree };
}

const listing = (path: string, ...names: string[]): CodeTree => ({
  path,
  entries: names.map((name) => ({ name, type: "file" }) as CodeTree["entries"][number]),
  truncated: false,
});

test("auto reads the root once on mount and again for another workspace", async () => {
  const { api, pending, tree } = deferredApi();
  const { result, rerender } = renderHook(({ id }) => useDirListing(api, id), {
    initialProps: { id: "w1" },
  });
  expect(tree).toHaveBeenCalledTimes(1);
  expect(tree.mock.calls[0]?.slice(0, 2)).toEqual(["w1", ""]);
  expect(result.current.dirs[""]?.phase).toBe("loading");
  await act(async () => pending[0]?.resolve(listing("", "a.ts")));
  expect(result.current.dirs[""]?.entries).toHaveLength(1);
  rerender({ id: "w2" });
  expect(tree.mock.calls[1]?.slice(0, 2)).toEqual(["w2", ""]);
  expect(pending[0]?.signal?.aborted).toBe(true);
  expect(result.current.dirs[""]?.phase).toBe("loading");
});

test("auto false reads nothing until asked", () => {
  const { api, tree } = deferredApi();
  const { result } = renderHook(() => useDirListing(api, "w1", { auto: false }));
  expect(tree).not.toHaveBeenCalled();
  expect(result.current.dirs).toEqual({});
});

test("load reads one folder and a second load of it aborts the first", async () => {
  const { api, pending } = deferredApi();
  const { result } = renderHook(() => useDirListing(api, "w1", { auto: false }));
  act(() => result.current.load("src"));
  act(() => result.current.load("src"));
  expect(pending[0]?.signal?.aborted).toBe(true);
  await act(async () => pending[0]?.resolve(listing("src", "stale.ts")));
  expect(result.current.dirs.src?.phase).toBe("loading");
  await act(async () => pending[1]?.resolve(listing("src", "fresh.ts")));
  expect(result.current.dirs.src?.entries[0]?.name).toBe("fresh.ts");
});

test("unmount aborts every read in flight", () => {
  const { api, pending } = deferredApi();
  const { result, unmount } = renderHook(() => useDirListing(api, "w1"));
  act(() => result.current.load("src"));
  unmount();
  expect(pending.map((p) => p.signal?.aborted)).toEqual([true, true]);
});

test("a refused read is mapped to its code, any other failure to unavailable", async () => {
  const { api, pending } = deferredApi();
  const { result } = renderHook(() => useDirListing(api, "w1", { auto: false }));
  act(() => result.current.load("a"));
  act(() => result.current.load("b"));
  await act(async () => pending[0]?.reject(new CodeApiError("root_unavailable")));
  await act(async () => pending[1]?.reject(new Error("boom")));
  expect(result.current.dirs.a).toMatchObject({ phase: "error", code: "root_unavailable" });
  expect(result.current.dirs.b).toMatchObject({ phase: "error", code: "unavailable" });
});

test("reload reads the paths in order with one request in flight and keeps old entries", async () => {
  const { api, pending, tree } = deferredApi();
  const { result } = renderHook(() => useDirListing(api, "w1"));
  await act(async () => pending[0]?.resolve(listing("", "old.ts")));
  act(() => result.current.reload(["", "src", "lib"]));
  expect(tree).toHaveBeenCalledTimes(2);
  expect(result.current.dirs[""]?.entries[0]?.name).toBe("old.ts");
  expect(result.current.dirs[""]?.phase).toBe("ready");
  await act(async () => pending[1]?.resolve(listing("", "new.ts")));
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(3));
  expect(tree.mock.calls.map((c) => c[1])).toEqual(["", "", "src"]);
  expect(result.current.dirs[""]?.entries[0]?.name).toBe("new.ts");
  await act(async () => pending[2]?.resolve(listing("src", "s.ts")));
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(4));
  expect(tree.mock.calls[3]?.[1]).toBe("lib");
});

test("a newer reload aborts the older reload's pending request at once and ignores its late answer", async () => {
  const { api, pending, tree } = deferredApi();
  const { result } = renderHook(() => useDirListing(api, "w1", { auto: false }));
  act(() => result.current.reload(["a", "b"]));
  act(() => result.current.reload(["c"]));
  expect(pending[0]?.signal?.aborted).toBe(true);
  const live = () => pending.filter((p) => !p.signal?.aborted).length;
  expect(live()).toBeLessThanOrEqual(1);
  await act(async () => pending[0]?.resolve(listing("a", "late.ts")));
  expect(result.current.dirs.a).toBeUndefined();
  expect(tree.mock.calls.map((c) => c[1])).toEqual(["a", "c"]);
  await act(async () => pending[1]?.resolve(listing("c", "c.ts")));
  expect(result.current.dirs.c?.entries[0]?.name).toBe("c.ts");
});

test("reload stops its queue on unmount and on a workspace change", async () => {
  const { api, pending, tree } = deferredApi();
  const { result, rerender, unmount } = renderHook(
    ({ id }) => useDirListing(api, id, { auto: false }),
    {
      initialProps: { id: "w1" },
    },
  );
  act(() => result.current.reload(["a", "b"]));
  rerender({ id: "w2" });
  expect(pending[0]?.signal?.aborted).toBe(true);
  await act(async () => pending[0]?.reject(new Error("aborted")));
  expect(tree).toHaveBeenCalledTimes(1);
  act(() => result.current.reload(["c", "d"]));
  unmount();
  await act(async () => pending[1]?.resolve(listing("c")));
  expect(tree).toHaveBeenCalledTimes(2);
});
