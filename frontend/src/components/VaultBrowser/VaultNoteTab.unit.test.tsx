// A vault note as a file tab: its title and body, Edit handing the note to the Vault view, its
// wikilinks, and a failed read with Retry. The Vault view's own reader is `VaultBrowser.unit`.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { VaultNoteTab } from "./VaultNoteTab";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const W = "00000000-0000-4000-8000-000000000001";
const SHA = "a".repeat(64);

function answer(
  ref: string,
  text: string,
  options: { title?: string; display?: string; links?: Record<string, unknown>[] } = {},
): Record<string, unknown> {
  return {
    note: {
      ref,
      title: options.title ?? ref,
      text,
      source: text,
      sha256: SHA,
      frontmatter_error: null,
      ...(options.display
        ? {
            display_metadata: {
              state: "ready",
              frontmatter_state: "ready",
              heading_state: "ready",
              display_title: options.display,
              title_source: "h1",
              tags: [],
              type: "note",
              status: null,
            },
          }
        : {}),
    },
    resolved_links: options.links ?? [],
    partial: false,
    partial_reasons: [],
    omitted: 0,
  };
}

async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

async function mount(
  note: ReturnType<typeof vi.fn>,
  props: { onKeep?: () => void; ref?: string } = {},
) {
  const handlers = { onOpenUrl: vi.fn(), onOpenNote: vi.fn(), onEdit: vi.fn() };
  render(
    <VaultNoteTab
      api={{ note } as never}
      workspaceId={W}
      ref={props.ref ?? "ideas/plan.md"}
      {...handlers}
      {...(props.onKeep ? { onKeep: props.onKeep } : {})}
    />,
  );
  await settled();
  return handlers;
}

test("it shows the note's display title and its body, without the front matter or a repeated title", async () => {
  const text = "---\ntype: note\n---\n\n# The plan\n\nFirst paragraph.";
  const note = vi.fn().mockResolvedValue(answer("ideas/plan.md", text, { display: "The plan" }));
  await mount(note);
  expect(note).toHaveBeenCalledWith(W, "ideas/plan.md", expect.any(AbortSignal));
  expect(screen.getByRole("heading", { name: "The plan" })).toBeTruthy();
  const body = screen.getByRole("region", { name: "Vault note" });
  expect(within(body).getByText("First paragraph.")).toBeTruthy();
  expect(within(body).queryByText("type: note")).toBeNull();
  expect(within(body).getAllByText("The plan")).toHaveLength(1);
});

test("without a display title a note named readme shows its folder and file", async () => {
  const note = vi
    .fn()
    .mockResolvedValue(answer("ideas/README.md", "Words.", { title: "README.md" }));
  await mount(note, { ref: "ideas/README.md" });
  expect(screen.getByRole("heading", { name: "ideas / README.md" })).toBeTruthy();
});

test("Edit hands the note's ref to the Vault view, before the read has answered too", async () => {
  const note = vi.fn(() => new Promise<never>(() => {}));
  const { onEdit } = await mount(note);
  expect(screen.getByText("Loading…")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(onEdit).toHaveBeenCalledExactlyOnceWith("ideas/plan.md");
});

test("a wikilink the server resolved opens that note; one it did not is plain text", async () => {
  const note = vi.fn().mockResolvedValue(
    answer("ideas/plan.md", "See [[Other note]] and [[Missing]].", {
      links: [
        { target: "Other note", state: "resolved", candidates: ["ideas/other.md"] },
        { target: "Missing", state: "missing", candidates: [] },
      ],
    }),
  );
  const { onOpenNote } = await mount(note);
  expect(screen.queryByRole("button", { name: "Missing" })).toBeNull();
  expect(screen.getByText(/Missing/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Other note" }));
  expect(onOpenNote).toHaveBeenCalledExactlyOnceWith("ideas/other.md");
});

test("a failed read says so and Retry reads again", async () => {
  const note = vi
    .fn()
    .mockRejectedValueOnce(new Error("overloaded"))
    .mockResolvedValue(answer("ideas/plan.md", "Back again."));
  await mount(note);
  expect(screen.getByRole("alert").textContent).toBe("This note could not be read.");
  expect(screen.queryByText("Back again.")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  });
  await settled();
  expect(note).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Back again.")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an answer for another note counts as a failed read", async () => {
  const note = vi.fn().mockResolvedValue(answer("ideas/other.md", "Wrong note."));
  await mount(note);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByText("Wrong note.")).toBeNull();
});

test("a preview tab offers Keep open; a kept one does not", async () => {
  const note = vi.fn().mockResolvedValue(answer("ideas/plan.md", "Words."));
  const keep = vi.fn();
  await mount(note, { onKeep: keep });
  fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
  expect(keep).toHaveBeenCalledOnce();
  cleanup();
  await mount(note);
  expect(screen.queryByRole("button", { name: "Keep open" })).toBeNull();
});

test("leaving the tab aborts its read", async () => {
  let signal: AbortSignal | undefined;
  const note = vi.fn((_id: string, _ref: string, s?: AbortSignal) => {
    signal = s;
    return new Promise<never>(() => {});
  });
  await mount(note);
  expect(signal?.aborted).toBe(false);
  cleanup();
  expect(signal?.aborted).toBe(true);
});

test("opening the tab again reads the note again and keeps the old text meanwhile", async () => {
  let land!: (value: Record<string, unknown>) => void;
  const note = vi
    .fn()
    .mockResolvedValueOnce(answer("ideas/plan.md", "first text"))
    .mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          land = resolve;
        }),
    );
  const tab = (reread: number) => (
    <VaultNoteTab
      api={api as never}
      workspaceId={W}
      ref="ideas/plan.md"
      onOpenUrl={vi.fn()}
      onOpenNote={vi.fn()}
      onEdit={vi.fn()}
      reread={reread}
    />
  );
  const api = { note };
  const view = render(tab(1));
  await settled();
  view.rerender(tab(2));
  await settled();
  expect(note).toHaveBeenCalledTimes(2);
  expect(screen.getByText("first text")).toBeTruthy();
  await act(async () => land(answer("ideas/plan.md", "second text")));
  expect(screen.getByText("second text")).toBeTruthy();
});

const ref = "ideas/plan.md";
const props = { workspaceId: W, ref, onOpenUrl: vi.fn(), onOpenNote: vi.fn(), onEdit: vi.fn() };
const large = () => new Error("note_too_large");
const tail = (text: string, version = "v1") => ({
  text,
  size: 3_000_000,
  start: 2_000_000,
  end: 3_000_000,
  reason: null,
  version,
});

test("returning to the visible tab refreshes a note saved elsewhere", async () => {
  const note = vi
    .fn()
    .mockResolvedValueOnce(answer(ref, "Old words."))
    .mockResolvedValue(answer(ref, "New words."));
  const api = { note };
  const view = render(<VaultNoteTab {...props} api={api} />);
  await settled();
  expect(screen.getByText("Old words.")).toBeTruthy();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  view.rerender(<VaultNoteTab {...props} api={api} />);
  await settled();
  expect(screen.queryByText("Old words.")).toBeNull();
  expect(screen.getByText("New words.")).toBeTruthy();
  expect(note).toHaveBeenCalledTimes(2);
});

test("the open tab checks versions without reading idle content or polling hidden notes", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const note = vi
    .fn()
    .mockResolvedValueOnce({ ...answer(ref, "Original."), version: "v1" })
    .mockRejectedValueOnce(large())
    .mockResolvedValue({ ...answer(ref, "Small again."), version: "v3" });
  const noteVersion = vi.fn().mockResolvedValue("v1");
  const notePage = vi.fn().mockResolvedValue(tail("Large now.", "v2"));
  render(<VaultNoteTab {...props} api={{ note, noteVersion, notePage }} />);
  await settled();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(noteVersion).toHaveBeenCalledWith(W, ref, expect.any(AbortSignal));
  expect(note).toHaveBeenCalledOnce();
  visibility.mockReturnValue("hidden");
  noteVersion.mockClear().mockResolvedValue("v2");
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(noteVersion).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await settled();
  expect(screen.getByText("Large now.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(notePage).toHaveBeenCalledOnce();
  noteVersion.mockResolvedValue("v3");
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.queryByText("Large now.")).toBeNull();
  expect(screen.getByText("Small again.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(note).toHaveBeenCalledTimes(3);
});

test("an oversized preview pages as literal text and keeps the tab on navigation", async () => {
  const note = vi.fn().mockRejectedValue(large());
  const notePage = vi
    .fn()
    .mockResolvedValueOnce(tail("[[link]] <b>literal</b>"))
    .mockResolvedValueOnce({ ...tail("Older words."), start: 1_000_000, end: 2_000_000 });
  const keep = vi.fn();
  render(<VaultNoteTab {...props} api={{ note, notePage }} onKeep={keep} />);
  await settled();
  expect(notePage).toHaveBeenCalledWith(W, ref, undefined, expect.any(AbortSignal));
  expect(screen.getByText("[[link]] <b>literal</b>", { selector: "pre" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Quote" })).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Older" })));
  expect(keep).toHaveBeenCalledOnce();
  expect(notePage).toHaveBeenLastCalledWith(W, ref, 2_000_000, expect.any(AbortSignal));
  expect(screen.getByText("Older words.")).toBeTruthy();
});

test("a changed stamp on Older restarts from the newest page, even for the same size", async () => {
  const note = vi.fn().mockRejectedValue(large());
  const notePage = vi
    .fn()
    .mockResolvedValueOnce(tail("Old tail."))
    .mockResolvedValueOnce({ ...tail("Wrong offset.", "v2"), start: 1_000_000, end: 2_000_000 })
    .mockResolvedValueOnce(tail("New tail.", "v2"));
  render(<VaultNoteTab {...props} api={{ note, notePage }} />);
  await settled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Older" })));
  await settled();
  expect(screen.getByText("New tail.")).toBeTruthy();
  expect(screen.queryByText("Wrong offset.")).toBeNull();
  expect(notePage).toHaveBeenLastCalledWith(W, ref, undefined, expect.any(AbortSignal));
  expect(screen.getByRole("button", { name: "Newer" }).getAttribute("aria-disabled")).toBe("true");
});

test("switching workspaces cancels a pending page even when the note ref stays the same", async () => {
  const note = vi
    .fn()
    .mockRejectedValueOnce(large())
    .mockResolvedValueOnce(answer(ref, "Another workspace."));
  const pending = Promise.withResolvers<ReturnType<typeof tail>>();
  const notePage = vi.fn().mockReturnValue(pending.promise);
  const api = { note, notePage };
  const view = render(<VaultNoteTab {...props} api={api} />);
  await settled();
  const signal = notePage.mock.calls[0]?.[3];
  view.rerender(<VaultNoteTab {...props} api={api} workspaceId="other" />);
  await settled();
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(tail("Old tab.")));
  expect(screen.getByText("Another workspace.")).toBeTruthy();
  expect(screen.queryByText("Old tab.")).toBeNull();
});

test("a busy or unreadable note cannot fall through to paging", async () => {
  const notePage = vi.fn();
  const note = vi.fn().mockRejectedValue(new Error("target_busy"));
  render(<VaultNoteTab {...props} api={{ note, notePage }} />);
  await settled();
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(notePage).not.toHaveBeenCalled();
});

test("a busy version check keeps the text, and a denied re-open clears it", async () => {
  const note = vi
    .fn()
    .mockResolvedValueOnce({ ...answer(ref, "Visible."), version: "v1" })
    .mockRejectedValueOnce(new Error("forbidden"));
  const noteVersion = vi
    .fn()
    .mockRejectedValueOnce(new Error("overloaded"))
    .mockRejectedValueOnce(new Error("forbidden"));
  render(<VaultNoteTab {...props} api={{ note, noteVersion }} />);
  await settled();
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(screen.getByText("Visible.")).toBeTruthy();
  expect(note).toHaveBeenCalledOnce();
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(screen.queryByText("Visible.")).toBeNull();
  expect(screen.getByRole("alert")).toBeTruthy();
});

test("a slow stamp answer cannot refresh a different tab or run a second check", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<string>();
  const noteVersion = vi.fn().mockReturnValue(pending.promise);
  const note = vi
    .fn()
    .mockResolvedValueOnce({ ...answer(ref, "First."), version: "v1" })
    .mockResolvedValueOnce({ ...answer("other.md", "Second."), version: "v2" });
  const api = { note, noteVersion };
  const view = render(<VaultNoteTab {...props} api={api} />);
  await settled();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(noteVersion).toHaveBeenCalledOnce();
  view.rerender(<VaultNoteTab {...props} api={api} ref="other.md" />);
  expect(noteVersion.mock.calls[0]?.[2].aborted).toBe(true);
  await act(async () => pending.resolve("v3"));
  expect(note).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Second.")).toBeTruthy();
});
