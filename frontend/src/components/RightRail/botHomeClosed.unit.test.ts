import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { VaultApi } from "../../state/vaultApi";
import { useClosedBodies } from "./botHomeClosed";

afterEach(cleanup);

type Note = NonNullable<VaultApi["note"]>;
const SHA = "a".repeat(64);
const noteOf = (verdict: "PASS" | "FAIL") => ({
  note: { source: `## Check\nVerdict: ${verdict}\n`, sha256: SHA },
});

/** A `note` that answers each call by hand: `settle(ref)` resolves the oldest open call for it. */
function manual() {
  const open: { ref: string; signal: AbortSignal | undefined; done: (v: unknown) => void }[] = [];
  const note = vi.fn<Note>(
    (_id, ref, signal) =>
      new Promise((resolve) => {
        open.push({ ref, signal, done: (v) => resolve(v as Awaited<ReturnType<Note>>) });
      }),
  );
  return {
    note,
    open,
    settle: async (ref: string, verdict: "PASS" | "FAIL" = "PASS") => {
      const at = open.findIndex((c) => c.ref === ref);
      const [call] = open.splice(at, 1);
      await act(async () => call?.done(noteOf(verdict)));
    },
  };
}

type Input = Parameters<typeof useClosedBodies>[0];
const input = (note: Note | undefined, over: Partial<Input> = {}): Input => ({
  api: note === undefined ? {} : { note },
  workspaceId: "w1",
  refs: ["kanban/a.md", "kanban/b.md"],
  modified: new Map([
    ["kanban/a.md", 100],
    ["kanban/b.md", 200],
  ]),
  active: true,
  ...over,
});

describe("useClosedBodies", () => {
  test("reads nothing while not active", async () => {
    const m = manual();
    renderHook(() => useClosedBodies(input(m.note, { active: false })));
    await act(async () => {});
    expect(m.note).not.toHaveBeenCalled();
  });

  test("reads nothing without a note reader", async () => {
    const { result } = renderHook(() => useClosedBodies(input(undefined)));
    await act(async () => {});
    expect(result.current.size).toBe(0);
  });

  test("reads one note at a time, in order, and returns the verdicts", async () => {
    const m = manual();
    const { result } = renderHook(() => useClosedBodies(input(m.note)));
    await waitFor(() => expect(m.note).toHaveBeenCalledTimes(1));
    expect(m.note.mock.calls[0]?.[1]).toBe("kanban/a.md");
    await act(async () => {});
    expect(m.note).toHaveBeenCalledTimes(1);
    await m.settle("kanban/a.md", "PASS");
    await waitFor(() => expect(m.note).toHaveBeenCalledTimes(2));
    expect(m.note.mock.calls[1]?.[1]).toBe("kanban/b.md");
    await m.settle("kanban/b.md", "FAIL");
    expect(result.current.get("kanban/a.md")?.body.verdict).toBe("PASS");
    expect(result.current.get("kanban/b.md")?.body.verdict).toBe("FAIL");
  });

  test("keeps a body until its listed modified time moves; then reads only that note", async () => {
    const m = manual();
    const { rerender } = renderHook((p: Input) => useClosedBodies(p), {
      initialProps: input(m.note),
    });
    await waitFor(() => expect(m.open.length).toBe(1));
    await m.settle("kanban/a.md");
    await waitFor(() => expect(m.open.length).toBe(1));
    await m.settle("kanban/b.md");
    expect(m.note).toHaveBeenCalledTimes(2);
    // New map objects with the same times, and a new refs array: still cached.
    rerender(input(m.note));
    await act(async () => {});
    expect(m.note).toHaveBeenCalledTimes(2);
    rerender(
      input(m.note, {
        modified: new Map([
          ["kanban/a.md", 100],
          ["kanban/b.md", 201],
        ]),
      }),
    );
    await waitFor(() => expect(m.note).toHaveBeenCalledTimes(3));
    expect(m.note.mock.calls[2]?.[1]).toBe("kanban/b.md");
  });

  test("reads a ref that has no listed time once, not on every render", async () => {
    const m = manual();
    const { rerender } = renderHook((p: Input) => useClosedBodies(p), {
      initialProps: input(m.note, { refs: ["kanban/a.md"], modified: new Map() }),
    });
    await waitFor(() => expect(m.open.length).toBe(1));
    await m.settle("kanban/a.md");
    rerender(input(m.note, { refs: ["kanban/a.md"], modified: new Map() }));
    await act(async () => {});
    expect(m.note).toHaveBeenCalledTimes(1);
  });

  test("aborts the read in flight when the refs change, and when it unmounts", async () => {
    const m = manual();
    const { rerender, unmount } = renderHook((p: Input) => useClosedBodies(p), {
      initialProps: input(m.note),
    });
    await waitFor(() => expect(m.open.length).toBe(1));
    const first = m.open[0]?.signal;
    rerender(input(m.note, { refs: ["kanban/b.md"] }));
    expect(first?.aborted).toBe(true);
    await waitFor(() => expect(m.open.length).toBe(2));
    const second = m.open[1]?.signal;
    expect(second?.aborted).toBe(false);
    unmount();
    expect(second?.aborted).toBe(true);
  });

  test("aborts and goes quiet when it turns inactive", async () => {
    const m = manual();
    const { rerender } = renderHook((p: Input) => useClosedBodies(p), {
      initialProps: input(m.note),
    });
    await waitFor(() => expect(m.open.length).toBe(1));
    const signal = m.open[0]?.signal;
    rerender(input(m.note, { active: false }));
    expect(signal?.aborted).toBe(true);
    await act(async () => {});
    expect(m.note).toHaveBeenCalledTimes(1);
  });

  test("a failed read skips only that row: the next row is still read", async () => {
    const note = vi
      .fn<Note>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(noteOf("FAIL") as Awaited<ReturnType<Note>>);
    const { result } = renderHook(() => useClosedBodies(input(note)));
    await waitFor(() => expect(result.current.get("kanban/b.md")?.body.verdict).toBe("FAIL"));
    expect(note.mock.calls.map((c) => c[1])).toEqual(["kanban/a.md", "kanban/b.md"]);
    expect(result.current.has("kanban/a.md")).toBe(false);
    await act(async () => {});
    expect(note).toHaveBeenCalledTimes(2);
  });

  test("a new cue retries the rows that have no body, and reads no others", async () => {
    const note = vi
      .fn<Note>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(noteOf("PASS") as Awaited<ReturnType<Note>>);
    const { result, rerender } = renderHook((p: Input) => useClosedBodies(p), {
      initialProps: input(note, { cue: "c0" }),
    });
    await waitFor(() => expect(result.current.get("kanban/b.md")?.body.verdict).toBe("PASS"));
    expect(note).toHaveBeenCalledTimes(2);
    rerender(input(note, { cue: "c0" }));
    await act(async () => {});
    expect(note).toHaveBeenCalledTimes(2);
    rerender(input(note, { cue: "c1" }));
    await waitFor(() => expect(result.current.get("kanban/a.md")?.body.verdict).toBe("PASS"));
    expect(note).toHaveBeenCalledTimes(3);
    expect(note.mock.calls[2]?.[1]).toBe("kanban/a.md");
  });

  test("each unreadable body is skipped without recording a verdict", async () => {
    const note = vi.fn<Note>().mockResolvedValue({ note: {} } as Awaited<ReturnType<Note>>);
    const { result } = renderHook(() => useClosedBodies(input(note)));
    await waitFor(() => expect(note).toHaveBeenCalledTimes(2));
    expect(result.current.size).toBe(0);
  });

  test("a later pass tries a failed ref again", async () => {
    const note = vi
      .fn<Note>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(noteOf("PASS") as Awaited<ReturnType<Note>>);
    const { result, rerender } = renderHook((p: Input) => useClosedBodies(p), {
      initialProps: input(note, { refs: ["kanban/a.md"] }),
    });
    await waitFor(() => expect(note).toHaveBeenCalledTimes(1));
    rerender(input(note, { refs: ["kanban/a.md"], modified: new Map([["kanban/a.md", 101]]) }));
    await waitFor(() => expect(result.current.get("kanban/a.md")?.body.verdict).toBe("PASS"));
  });
});

test("an unreadable closed card does not hide later verdicts", async () => {
  const note = vi.fn<Note>(
    async (_id, ref) =>
      (ref === "kanban/bad.md" ? { note: null } : noteOf("PASS")) as Awaited<ReturnType<Note>>,
  );
  const refs = ["kanban/bad.md", "kanban/good.md"];
  const modified = new Map(refs.map((ref, index) => [ref, index + 1]));
  const { result } = renderHook(() =>
    useClosedBodies({ api: { note }, workspaceId: "w1", refs, modified, active: true }),
  );
  await act(async () => {});
  expect(result.current.get("kanban/good.md")?.body.verdict).toBe("PASS");
});
