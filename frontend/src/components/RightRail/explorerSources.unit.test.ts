import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChangeEntry,
  type CodeApi,
  CodeApiError,
  type CodeChanges,
  type CodeSearch,
  type CodeTree,
  type TreeEntry,
} from "../../clients/code/codeApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import type { NativeAssetsApi, NativeCatalog } from "../../clients/profiles/nativeAssetsApi";
import { chatMarks } from "../../state/explorerTree";
import type { VaultApi } from "../../state/vaultApi";
import {
  changedAmong,
  heldWorktrees,
  useBotSource,
  useCodeFind,
  useCodeSource,
  useVaultSource,
} from "./explorerSources";

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Call<T> {
  workspaceId: string;
  arg: string;
  signal: AbortSignal | undefined;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function fakeCodeApi() {
  const trees: Call<CodeTree>[] = [];
  const changes: Call<CodeChanges>[] = [];
  const searches: Call<CodeSearch>[] = [];
  const order: string[] = [];
  const track =
    <T>(list: Call<T>[], label: string) =>
    (workspaceId: string, arg?: string | AbortSignal, signal?: AbortSignal) => {
      const d = defer<T>();
      const text = typeof arg === "string" ? arg : "";
      const sig = typeof arg === "string" ? signal : (arg as AbortSignal | undefined);
      order.push(`${label}:${text}`);
      list.push({ workspaceId, arg: text, signal: sig, resolve: d.resolve, reject: d.reject });
      return d.promise;
    };
  const api = {
    tree: vi.fn(track(trees, "tree")),
    changes: vi.fn(track(changes, "changes")),
    search: vi.fn(track(searches, "search")),
  } as unknown as CodeApi;
  return { api, trees, changes, searches, order };
}

const file = (name: string): TreeEntry => ({ name, type: "file", size: 1 });
const dir = (name: string): TreeEntry => ({ name, type: "dir", size: null });
const tree = (path: string, entries: TreeEntry[], truncated = false): CodeTree => ({
  path,
  entries,
  truncated,
});
const change = (path: string, worktree: ChangeEntry["worktree"] = "M"): ChangeEntry => ({
  path,
  orig_path: null,
  index: ".",
  worktree,
  kind: "tracked",
  private: false,
});
const changed = (...entries: ChangeEntry[]): CodeChanges => ({
  state: "ready",
  branch: "main",
  head: null,
  detached: false,
  upstream: null,
  ahead: null,
  behind: null,
  entries,
  truncated: false,
});

describe("useCodeSource", () => {
  const base = { workspaceId: "w1", trusted: true, readKey: 0, open: [] as string[] };

  it("reads nothing at key 0, whatever else moves", () => {
    const { api, trees, changes } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, trusted: false, open: ["src"] });
    rerender({ ...base, api, workspaceId: "w2", open: ["src"] });
    act(() => result.current.expand("src"));
    expect(trees).toHaveLength(0);
    expect(changes).toHaveLength(0);
    expect(result.current.dirs.size).toBe(0);
  });

  it("reads the root then the changes on a key, one tree request in flight", async () => {
    const { api, trees, changes, order } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, readKey: 1, open: ["src", "docs"] });
    expect(order).toEqual(["tree:", "changes:"]);
    expect(result.current.dirs.get("")).toBe("loading");
    await act(async () => trees[0]?.resolve(tree("", [dir("src"), dir("docs"), file("a.ts")])));
    expect(trees.map((t) => t.arg)).toEqual(["", "src"]);
    await act(async () => trees[1]?.resolve(tree("src", [file("b.ts")])));
    expect(trees.map((t) => t.arg)).toEqual(["", "src", "docs"]);
    await act(async () => trees[2]?.resolve(tree("docs", [])));
    await act(async () => changes[0]?.resolve(changed(change("a.ts"))));
    expect(result.current.letters.get("a.ts")).toBe("M");
    expect(result.current.dirs.get("")).toEqual([
      { name: "src", dir: true },
      { name: "docs", dir: true },
      { name: "a.ts", dir: false },
    ]);
    expect(result.current.dirs.get("docs")).toEqual([]);
  });

  it("re-reads every open folder on the next key", async () => {
    const { api, trees, changes } = fakeCodeApi();
    const { rerender } = renderHook((p) => useCodeSource(p), { initialProps: { ...base, api } });
    rerender({ ...base, api, readKey: 1, open: ["src"] });
    await act(async () => trees[0]?.resolve(tree("", [dir("src")])));
    await act(async () => trees[1]?.resolve(tree("src", [file("b.ts")])));
    rerender({ ...base, api, readKey: 2, open: ["src"] });
    expect(trees.map((t) => t.arg)).toEqual(["", "src", ""]);
    expect(changes).toHaveLength(2);
  });

  it("does not read changes for an untrusted folder, and says nothing about them", async () => {
    const { api, trees, changes } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api, trusted: false },
    });
    rerender({ ...base, api, trusted: false, readKey: 1 });
    await act(async () => trees[0]?.resolve(tree("", [file("a.ts")])));
    expect(changes).toHaveLength(0);
    expect(result.current.letters.size).toBe(0);
    expect(result.current.changesError).toBeNull();
    expect(result.current.dirs.get("")).toEqual([{ name: "a.ts", dir: false }]);
  });

  it("names a refused or unknown status, and drops letters with it", async () => {
    const { api, changes } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, readKey: 1 });
    await act(async () => changes[0]?.reject(new CodeApiError("not_repository")));
    expect(result.current.changesError).toBe("not_repository");
    rerender({ ...base, api, readKey: 2 });
    await act(async () => changes[1]?.resolve({ ...changed(), state: "unknown" }));
    expect(result.current.changesError).toBe("unknown");
    rerender({ ...base, api, readKey: 3 });
    await act(async () => changes[2]?.reject(new Error("boom")));
    expect(result.current.changesError).toBe("unavailable");
    rerender({ ...base, api, readKey: 4 });
    await act(async () => changes[3]?.resolve(changed(change("a.ts"))));
    expect(result.current.changesError).toBeNull();
    expect(result.current.letters.get("a.ts")).toBe("M");
  });

  it("maps a gone folder, a failed folder and a truncated folder, and skips links", async () => {
    const { api, trees } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, readKey: 1, open: ["a", "b"] });
    await act(async () =>
      trees[0]?.resolve(
        tree(
          "",
          [dir("a"), dir("b"), file("c.ts"), { name: "ln", type: "link", size: null }],
          true,
        ),
      ),
    );
    await act(async () => trees[1]?.reject(new CodeApiError("root_unavailable")));
    await act(async () => trees[2]?.reject(new CodeApiError("internal")));
    expect(result.current.dirs.get("a")).toBe("gone");
    expect(result.current.dirs.get("b")).toBe("error");
    expect(result.current.dirs.get("")).toEqual([
      { name: "a", dir: true },
      { name: "b", dir: true },
      { name: "c.ts", dir: false },
    ]);
    expect(result.current.truncated.has("")).toBe(true);
  });

  it("expands an unread folder only after a read started, and only once", async () => {
    const { api, trees } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, readKey: 1 });
    await act(async () => trees[0]?.resolve(tree("", [dir("src")])));
    act(() => result.current.expand("src"));
    expect(trees.map((t) => t.arg)).toEqual(["", "src"]);
    expect(result.current.dirs.get("src")).toBe("loading");
    await act(async () => trees[1]?.resolve(tree("src", [file("b.ts")])));
    act(() => result.current.expand("src"));
    expect(trees).toHaveLength(2);
  });

  it("drops an aborted changes read that answers late", async () => {
    const { api, changes } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, readKey: 1 });
    rerender({ ...base, api, readKey: 2 });
    expect(changes[0]?.signal?.aborted).toBe(true);
    await act(async () => changes[1]?.resolve(changed(change("new.ts"))));
    await act(async () => changes[0]?.resolve(changed(change("old.ts"))));
    expect([...result.current.letters.keys()]).toEqual(["new.ts"]);
  });

  it("drops answers of the old workspace after a switch and reads nothing until the key moves", async () => {
    const { api, trees, changes } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, readKey: 1 });
    rerender({ ...base, api, workspaceId: "w2", readKey: 1 });
    expect(changes[0]?.signal?.aborted).toBe(true);
    expect(trees[0]?.signal?.aborted).toBe(true);
    await act(async () => changes[0]?.resolve(changed(change("old.ts"))));
    await act(async () => trees[0]?.resolve(tree("", [file("old.ts")])));
    expect(result.current.letters.size).toBe(0);
    expect(result.current.dirs.get("")).toBeUndefined();
    expect(trees).toHaveLength(1);
    rerender({ ...base, api, workspaceId: "w2", readKey: 2 });
    expect(trees[1]?.workspaceId).toBe("w2");
  });

  it("aborts its reads on unmount", () => {
    const { api, trees, changes } = fakeCodeApi();
    const { rerender, unmount } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    rerender({ ...base, api, readKey: 1 });
    unmount();
    expect(trees[0]?.signal?.aborted).toBe(true);
    expect(changes[0]?.signal?.aborted).toBe(true);
  });

  it("retry re-runs the whole read, but never before a first read", async () => {
    const { api, trees, changes } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api },
    });
    act(() => result.current.retry());
    expect(trees).toHaveLength(0);
    rerender({ ...base, api, readKey: 1 });
    act(() => result.current.retry());
    expect(trees.map((t) => t.arg)).toEqual(["", ""]);
    expect(changes).toHaveLength(2);
  });

  it("reads a folder again on opening when a read ran while it was closed", async () => {
    const { api, trees } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api, readKey: 1 },
    });
    await act(async () => trees[0]?.resolve(tree("", [dir("src")])));
    act(() => result.current.expand("src"));
    await act(async () => trees.at(-1)?.resolve(tree("src", [file("old.ts")])));
    expect(result.current.dirs.get("src")).toEqual([{ name: "old.ts", dir: false }]);
    // src is closed (open = []) when the next read runs.
    rerender({ ...base, api, readKey: 2 });
    await act(async () => trees.at(-1)?.resolve(tree("", [dir("src")])));
    const before = trees.length;
    act(() => result.current.expand("src"));
    expect(trees.length).toBe(before + 1);
    expect(trees.at(-1)?.arg).toBe("src");
    await act(async () => trees.at(-1)?.resolve(tree("src", [file("new.ts")])));
    expect(result.current.dirs.get("src")).toEqual([{ name: "new.ts", dir: false }]);
    // Opened again within the same read: nothing more to read.
    act(() => result.current.expand("src"));
    expect(trees.length).toBe(before + 1);
  });

  it("reads once when the folder becomes trusted while shown", async () => {
    const { api, trees, changes } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api, readKey: 1, trusted: false },
    });
    await act(async () => {});
    expect(changes).toHaveLength(0);
    rerender({ ...base, api, readKey: 1, trusted: true });
    expect(changes).toHaveLength(1);
    expect(trees.map((t) => t.arg)).toEqual(["", ""]);
    await act(async () => changes[0]?.resolve(changed(change("a.ts"))));
    expect(result.current.letters.get("a.ts")).toBe("M");
    // Nothing is read for trust that stays, nor before a first read.
    rerender({ ...base, api, readKey: 1, trusted: true });
    expect(changes).toHaveLength(1);
    const idle = fakeCodeApi();
    const view = renderHook((p) => useCodeSource(p), {
      initialProps: { ...base, api: idle.api, readKey: 0, trusted: false },
    });
    view.rerender({ ...base, api: idle.api, readKey: 0, trusted: true });
    expect(idle.changes).toHaveLength(0);
  });
});

describe("changedAmong", () => {
  it("answers in the tree's spelling, adds git letters of folders not read, and no folders", () => {
    const dirs = new Map([
      [
        "",
        [
          { name: "Src", dir: true },
          { name: "Readme.md", dir: false },
        ],
      ],
      [
        "Src",
        [
          { name: "App.ts", dir: false },
          { name: "Other.ts", dir: false },
        ],
      ],
    ]);
    const letters = new Map([["lib/Deep.ts", "M" as const]]);
    const marks = chatMarks(["src\\app.ts"], []);
    expect(changedAmong(dirs, letters, marks).sort()).toEqual(["Src/App.ts", "lib/Deep.ts"]);
    expect(changedAmong(dirs, letters, null)).toEqual(["lib/Deep.ts"]);
  });

  it("adds what the chat changed in folders not read, in its spelling, and nothing a read folder no longer holds", () => {
    const dirs = new Map([
      ["", [{ name: "src", dir: true }]],
      ["src", [{ name: "kept.ts", dir: false }]],
    ]);
    const marks = chatMarks(["Docs\\New.md", "src/deleted.ts", "gone/x.ts"], []);
    expect(changedAmong(dirs, new Map(), marks)).toEqual([]);
    const withDocs = new Map([
      [
        "",
        [
          { name: "src", dir: true },
          { name: "Docs", dir: true },
        ],
      ],
      ["src", [{ name: "kept.ts", dir: false }]],
    ]);
    expect(changedAmong(withDocs, new Map(), marks)).toEqual(["Docs/New.md"]);
  });
});

describe("a folder that holds only links", () => {
  const link = (name: string): TreeEntry => ({ name, type: "link", size: null });
  it("is told from an empty one, and still shows that a file is gone", async () => {
    const { api, trees } = fakeCodeApi();
    const start = { api, workspaceId: "w1", trusted: false, readKey: 0, open: ["links", "none"] };
    const { rerender, result } = renderHook((p) => useCodeSource(p), { initialProps: start });
    rerender({ ...start, readKey: 1 });
    await act(async () => trees[0]?.resolve(tree("", [dir("links"), dir("none")])));
    await act(async () => trees[1]?.resolve(tree("links", [link("a"), link("b")])));
    await act(async () => trees[2]?.resolve(tree("none", [])));
    expect(result.current.dirs.get("links")).toBe("links");
    expect(result.current.dirs.get("none")).toEqual([]);
    const marks = chatMarks(["links/was.ts"], []);
    expect(changedAmong(result.current.dirs, new Map(), marks)).toEqual([]);
  });
});

describe("useCodeFind", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const find = { workspaceId: "w1", query: "", enabled: true };

  it("searches 250 ms after typing stops, trimmed, once", async () => {
    const { api, searches } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeFind(p), {
      initialProps: { ...find, api },
    });
    rerender({ ...find, api, query: " ap" });
    act(() => void vi.advanceTimersByTime(200));
    rerender({ ...find, api, query: " app " });
    act(() => void vi.advanceTimersByTime(200));
    expect(searches).toHaveLength(0);
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(50));
    expect(searches.map((s) => s.arg)).toEqual(["app"]);
    await act(async () => searches[0]?.resolve({ hits: ["src/app.ts"], truncated: true }));
    expect(result.current).toEqual({ hits: ["src/app.ts"], truncated: true, error: null });
  });

  it("does not search while disabled, blank, or for an untrusted folder", () => {
    const { api, searches } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeFind(p), {
      initialProps: { ...find, api, enabled: false, query: "app" },
    });
    act(() => void vi.advanceTimersByTime(1000));
    rerender({ ...find, api, enabled: true, query: "   " });
    act(() => void vi.advanceTimersByTime(1000));
    expect(searches).toHaveLength(0);
    expect(result.current).toBeNull();
  });

  it("aborts the older search on a new query and drops its late answer", async () => {
    const { api, searches } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeFind(p), {
      initialProps: { ...find, api, query: "a" },
    });
    act(() => void vi.advanceTimersByTime(250));
    rerender({ ...find, api, query: "ab" });
    expect(searches[0]?.signal?.aborted).toBe(true);
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(250));
    await act(async () => searches[1]?.resolve({ hits: ["ab.ts"], truncated: false }));
    await act(async () => searches[0]?.resolve({ hits: ["a.ts"], truncated: false }));
    expect(result.current?.hits).toEqual(["ab.ts"]);
  });

  it("drops an answer for another workspace and aborts on unmount", async () => {
    const { api, searches } = fakeCodeApi();
    const { rerender, result, unmount } = renderHook((p) => useCodeFind(p), {
      initialProps: { ...find, api, query: "a" },
    });
    act(() => void vi.advanceTimersByTime(250));
    rerender({ ...find, api, workspaceId: "w2", query: "a" });
    await act(async () => searches[0]?.resolve({ hits: ["old.ts"], truncated: false }));
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(250));
    unmount();
    expect(searches[1]?.signal?.aborted).toBe(true);
  });

  it("drops a failed answer and searches again on a new attempt", async () => {
    const { api, searches } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeFind(p), {
      initialProps: { ...find, api, query: "a", attempt: 0 },
    });
    act(() => void vi.advanceTimersByTime(250));
    await act(async () => searches[0]?.reject(new CodeApiError("unavailable")));
    expect(result.current?.error).toBe("unavailable");
    rerender({ ...find, api, query: "a", attempt: 1 });
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(250));
    await act(async () => searches[1]?.resolve({ hits: ["a.ts"], truncated: false }));
    expect(result.current).toEqual({ hits: ["a.ts"], truncated: false, error: null });
  });

  it("searches again when the read key moves", async () => {
    const { api, searches } = fakeCodeApi();
    const { rerender, result } = renderHook((p) => useCodeFind(p), {
      initialProps: { ...find, api, query: "note", readKey: 1 },
    });
    act(() => void vi.advanceTimersByTime(250));
    await act(async () => searches[0]?.resolve({ hits: ["old-note.md"], truncated: false }));
    expect(result.current?.hits).toEqual(["old-note.md"]);
    rerender({ ...find, api, query: "note", readKey: 2 });
    act(() => void vi.advanceTimersByTime(250));
    expect(searches).toHaveLength(2);
    await act(async () => searches[1]?.resolve({ hits: ["new-note.md"], truncated: false }));
    expect(result.current?.hits).toEqual(["new-note.md"]);
  });

  it("names a refusal", async () => {
    const { api, searches } = fakeCodeApi();
    const { result } = renderHook(() => useCodeFind({ ...find, api, query: "a" }));
    act(() => void vi.advanceTimersByTime(250));
    await act(async () => searches[0]?.reject(new CodeApiError("not_repository")));
    expect(result.current).toEqual({ hits: [], truncated: false, error: "not_repository" });
  });
});

describe("useVaultSource", () => {
  const raw = (refs: string[], extra: Record<string, unknown> = {}) => ({
    entries: refs.map((ref) => ({ ref })),
    partial: false,
    partial_reasons: [],
    omitted: 0,
    ...extra,
  });
  function fakeVault() {
    const calls: {
      id: string;
      signal: AbortSignal | undefined;
      resolve: (v: Record<string, unknown>) => void;
      reject: (e: unknown) => void;
    }[] = [];
    const api = {
      entries: vi.fn((id: string, _q?: string, signal?: AbortSignal) => {
        const d = defer<Record<string, unknown>>();
        calls.push({ id, signal, resolve: d.resolve, reject: d.reject });
        return d.promise;
      }),
    } as unknown as Pick<VaultApi, "entries">;
    return { api, calls };
  }
  const input = { workspaceId: "v1", readKey: 0 };

  it("reads nothing and calls nothing at key 0", () => {
    const { api, calls } = fakeVault();
    const onRead = vi.fn();
    const { result } = renderHook(() => useVaultSource({ ...input, api, onRead }));
    expect(calls).toHaveLength(0);
    expect(onRead).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("idle");
  });

  it("reads the whole vault once per key and tells App once", async () => {
    const { api, calls } = fakeVault();
    const onRead = vi.fn();
    const { rerender, result } = renderHook((p) => useVaultSource(p), {
      initialProps: { ...input, api, onRead },
    });
    rerender({ ...input, api, onRead, readKey: 1 });
    expect(calls).toHaveLength(1);
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe("loading");
    await act(async () =>
      calls[0]?.resolve(raw(["Home.md", "30-knowledge/a.md"], { partial: true, omitted: 7 })),
    );
    expect(result.current).toMatchObject({
      phase: "ready",
      paths: ["Home.md", "30-knowledge/a.md"],
      partial: true,
      omitted: 7,
    });
    rerender({ ...input, api, onRead, readKey: 1 });
    expect(calls).toHaveLength(1);
    rerender({ ...input, api, onRead: vi.fn(), readKey: 2 });
    expect(calls).toHaveLength(2);
    // The old rows stay up while the next read runs.
    expect(result.current.paths).toHaveLength(2);
    expect(result.current.phase).toBe("loading");
  });

  it("aborts the older read on a newer key and drops its late answer", async () => {
    const { api, calls } = fakeVault();
    const { rerender, result } = renderHook((p) => useVaultSource(p), {
      initialProps: { ...input, api, readKey: 1 },
    });
    rerender({ ...input, api, readKey: 2 });
    expect(calls[0]?.signal?.aborted).toBe(true);
    await act(async () => calls[1]?.resolve(raw(["new.md"])));
    await act(async () => calls[0]?.resolve(raw(["old.md"])));
    expect(result.current.paths).toEqual(["new.md"]);
  });

  it("drops a stale workspace answer and aborts on unmount", async () => {
    const { api, calls } = fakeVault();
    const { rerender, result, unmount } = renderHook((p) => useVaultSource(p), {
      initialProps: { ...input, api, readKey: 1 },
    });
    rerender({ api, workspaceId: "v2", readKey: 1 });
    expect(calls[0]?.signal?.aborted).toBe(true);
    await act(async () => calls[0]?.resolve(raw(["old.md"])));
    expect(result.current.paths).toEqual([]);
    expect(result.current.phase).toBe("idle");
    rerender({ api, workspaceId: "v2", readKey: 2 });
    unmount();
    expect(calls[1]?.signal?.aborted).toBe(true);
  });

  it("fails on a malformed listing, and retry reads again without telling App", async () => {
    const { api, calls } = fakeVault();
    const onRead = vi.fn();
    const { rerender, result } = renderHook((p) => useVaultSource(p), {
      initialProps: { ...input, api, onRead },
    });
    act(() => result.current.retry());
    expect(calls).toHaveLength(0);
    rerender({ ...input, api, onRead, readKey: 1 });
    await act(async () => calls[0]?.resolve(raw(["a.md", "a.md"])));
    expect(result.current.phase).toBe("error");
    act(() => result.current.retry());
    expect(calls).toHaveLength(2);
    expect(onRead).toHaveBeenCalledTimes(1);
    await act(async () => calls[1]?.resolve(raw(["a.md"])));
    expect(result.current.phase).toBe("ready");
  });
});

describe("useBotSource", () => {
  const WORKSPACE = "11111111-1111-4111-8111-111111111111";
  const BOT = "22222222-2222-4222-8222-222222222222";
  function fakeBot() {
    const memoryCalls: {
      signal: AbortSignal | undefined;
      resolve: (v: Record<string, unknown>) => void;
      reject: (e: unknown) => void;
    }[] = [];
    const vault = {
      entries: vi.fn((_id: string, _q?: string, signal?: AbortSignal) => {
        const d = defer<Record<string, unknown>>();
        memoryCalls.push({ signal, resolve: d.resolve, reject: d.reject });
        return d.promise;
      }),
    } as unknown as Pick<VaultApi, "entries" | "metadata">;
    const sourceCalls: { signal: AbortSignal | undefined; resolve: (v: unknown[]) => void }[] = [];
    const catalogCalls: {
      id: string;
      signal: AbortSignal | undefined;
      resolve: (v: NativeCatalog) => void;
      reject: (e: unknown) => void;
    }[] = [];
    const skills = {
      sources: vi.fn((signal?: AbortSignal) => {
        const d = defer<unknown[]>();
        sourceCalls.push({ signal, resolve: d.resolve });
        return d.promise;
      }),
      catalog: vi.fn((id: string, signal?: AbortSignal) => {
        const d = defer<NativeCatalog>();
        catalogCalls.push({ id, signal, resolve: d.resolve, reject: d.reject });
        return d.promise;
      }),
    } as unknown as NativeAssetsApi;
    return { vault, skills, memoryCalls, sourceCalls, catalogCalls };
  }
  const listing = (...names: string[]) => ({
    entries: names.map((n) => ({ ref: `bot-memory/${BOT}/${n}`, modified: 1 })),
    partial: false,
    partial_reasons: [],
    omitted: 0,
  });
  const catalog = (...names: string[]): NativeCatalog =>
    ({
      source_id: "s",
      provider: "claude",
      source_scope: "workspace",
      assets: names.map((name) => ({ name, kind: "skill" })),
      partial: false,
      partial_reasons: [],
      scanned_entries: 0,
      scanned_bytes: 0,
      omitted: 0,
    }) as unknown as NativeCatalog;

  it("reads nothing at key 0", () => {
    const { vault, skills, memoryCalls, sourceCalls } = fakeBot();
    const { result } = renderHook(() =>
      useBotSource({
        memory: { api: vault, workspaceId: WORKSPACE, botId: BOT },
        skills,
        readKey: 0,
        skillsKey: 0,
      }),
    );
    expect(memoryCalls).toHaveLength(0);
    expect(sourceCalls).toHaveLength(0);
    expect(result.current.memory.phase).toBe("idle");
    expect(result.current.skills.phase).toBe("idle");
  });

  it("reads memory on every key and skills only on its own key", async () => {
    const { vault, skills, memoryCalls, sourceCalls, catalogCalls } = fakeBot();
    const memory = { api: vault, workspaceId: WORKSPACE, botId: BOT };
    const start = { memory, skills, readKey: 0, skillsKey: 0 };
    const { rerender, result } = renderHook((p) => useBotSource(p), { initialProps: start });
    rerender({ memory, skills, readKey: 1, skillsKey: 1 });
    expect(memoryCalls).toHaveLength(1);
    expect(sourceCalls).toHaveLength(1);
    await act(async () => memoryCalls[0]?.resolve(listing("MEMORY.md", "x.md")));
    expect(result.current.memory.phase).toBe("ready");
    expect(result.current.memory.rows.map((r) => r.ref.split("/").pop())).toEqual([
      "MEMORY.md",
      "x.md",
    ]);
    await act(async () =>
      sourceCalls[0]?.resolve([
        { source_id: "u", scope: "user" },
        { source_id: "w", scope: "workspace" },
      ]),
    );
    expect(catalogCalls[0]?.id).toBe("w");
    await act(async () => catalogCalls[0]?.resolve(catalog("alpha", "beta")));
    expect(result.current.skills).toMatchObject({ phase: "ready", names: ["alpha", "beta"] });
    // A reply moves readKey only: memory again, skills not.
    rerender({ memory, skills, readKey: 2, skillsKey: 1 });
    expect(memoryCalls).toHaveLength(2);
    expect(sourceCalls).toHaveLength(1);
    // A view switch moves both.
    rerender({ memory, skills, readKey: 3, skillsKey: 2 });
    expect(memoryCalls).toHaveLength(3);
    expect(sourceCalls).toHaveLength(2);
  });

  it("a title that could not be read is no missing note", async () => {
    const { vault, skills, memoryCalls } = fakeBot();
    const memory = {
      api: { ...vault, metadata: vi.fn().mockRejectedValue(new Error("down")) },
      workspaceId: WORKSPACE,
      botId: BOT,
    };
    const { result } = renderHook(() => useBotSource({ memory, skills, readKey: 1, skillsKey: 0 }));
    await act(async () => memoryCalls[0]?.resolve(listing("a.md", "b.md")));
    expect(result.current.memory.phase).toBe("ready");
    expect(result.current.memory.rows).toHaveLength(2);
    expect(result.current.memory.partial).toBe(false);
  });

  it("says memory or skills are off when there is nothing to read them with", () => {
    const { result } = renderHook(() =>
      useBotSource({ memory: null, skills: null, readKey: 1, skillsKey: 1 }),
    );
    expect(result.current.memory.phase).toBe("off");
    expect(result.current.skills.phase).toBe("off");
  });

  it("aborts older reads, drops late answers, and aborts on unmount", async () => {
    const { vault, skills, memoryCalls, sourceCalls } = fakeBot();
    const memory = { api: vault, workspaceId: WORKSPACE, botId: BOT };
    const { rerender, result, unmount } = renderHook((p) => useBotSource(p), {
      initialProps: { memory, skills, readKey: 1, skillsKey: 1 },
    });
    rerender({ memory, skills, readKey: 2, skillsKey: 2 });
    expect(memoryCalls[0]?.signal?.aborted).toBe(true);
    expect(sourceCalls[0]?.signal?.aborted).toBe(true);
    await act(async () => memoryCalls[1]?.resolve(listing("new.md")));
    await act(async () => memoryCalls[0]?.resolve(listing("old.md")));
    expect(result.current.memory.rows.map((r) => r.ref.split("/").pop())).toEqual(["new.md"]);
    unmount();
    expect(memoryCalls.length).toBe(2);
    expect(sourceCalls[1]?.signal?.aborted).toBe(true);
  });

  it("drops a memory answer of another Bot after a switch", async () => {
    const { vault, skills, memoryCalls } = fakeBot();
    const OTHER = "33333333-3333-4333-8333-333333333333";
    const first = { api: vault, workspaceId: WORKSPACE, botId: BOT };
    const { rerender, result } = renderHook((p) => useBotSource(p), {
      initialProps: { memory: first, skills, readKey: 1, skillsKey: 1 },
    });
    rerender({
      memory: { api: vault, workspaceId: WORKSPACE, botId: OTHER },
      skills,
      readKey: 1,
      skillsKey: 1,
    });
    expect(memoryCalls[0]?.signal?.aborted).toBe(true);
    await act(async () => memoryCalls[0]?.resolve(listing("old.md")));
    expect(result.current.memory.rows).toEqual([]);
    expect(result.current.memory.phase).toBe("idle");
  });

  it("fails memory and skills separately, and retries each", async () => {
    const { vault, skills, memoryCalls, sourceCalls } = fakeBot();
    const memory = { api: vault, workspaceId: WORKSPACE, botId: BOT };
    const { rerender, result } = renderHook((p) => useBotSource(p), {
      initialProps: { memory, skills, readKey: 0, skillsKey: 0 },
    });
    act(() => result.current.retry("memory"));
    expect(memoryCalls).toHaveLength(0);
    rerender({ memory, skills, readKey: 1, skillsKey: 1 });
    await act(async () => memoryCalls[0]?.reject(new Error("unavailable")));
    expect(result.current.memory.phase).toBe("error");
    expect(result.current.skills.phase).toBe("loading");
    act(() => result.current.retry("memory"));
    expect(memoryCalls).toHaveLength(2);
    expect(sourceCalls).toHaveLength(1);
    await act(async () => sourceCalls[0]?.resolve([]));
    expect(result.current.skills).toMatchObject({ phase: "ready", names: [] });
  });
});

describe("heldWorktrees", () => {
  const worktree = (id: string, botId: string | null | undefined, state = "ready") =>
    ({
      worktree_id: id,
      state,
      ...(botId === undefined
        ? {}
        : {
            bot_copy: {
              kind: "session",
              bot_name: "Engineer",
              title: null,
              released: false,
              ...(botId === null ? {} : { bot_id: botId }),
            },
          }),
    }) as unknown as WorktreeJson;

  it("matches by the Bot, not by the name two vaults share, and skips removed ones", () => {
    const rows = [
      worktree("a", "bot-1"),
      worktree("b", "bot-2"),
      worktree("c", undefined),
      worktree("d", "bot-1", "removed"),
      worktree("e", null),
    ];
    expect(heldWorktrees(rows, "bot-1").map((w) => w.worktree_id)).toEqual(["a"]);
    expect(heldWorktrees(rows, null)).toEqual([]);
  });
});
