// A vault note as a file tab: its title and body, Edit handing the note to the Vault view, its
// wikilinks, and a failed read with Retry. The Vault view's own reader is `VaultBrowser.unit`.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { VaultNoteTab } from "./VaultNoteTab";

afterEach(cleanup);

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
