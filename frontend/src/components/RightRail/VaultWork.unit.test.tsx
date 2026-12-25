import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { DigestEntry } from "../../state/sources";
import { VaultWork } from "./VaultWork";

afterEach(cleanup);

function entry(path: string | null): DigestEntry {
  const label = path ?? "raw-label.md";
  return { key: label, label, path, count: 1, agents: [], viki: true, source: null };
}

test("the Work shortcuts open the inbox and resolved notes, prioritizing edits and skipping deleted paths", () => {
  const onOpen = vi.fn();
  const onOpenNote = vi.fn();
  render(
    <VaultWork
      name="Design"
      git={{
        state: "unknown",
        ref_state: "unknown",
        committed_at: "",
        branch: "",
        head: "",
        dirty: null,
      }}
      nowMs={0}
      counts={{ knowledge: 14, sources: 4, inbox: 1 }}
      onOpen={onOpen}
      onOpenNote={onOpenNote}
      deleted={new Set(["archive.md"])}
      digest={{
        changed: [null, "archive.md", "image.png", "30-knowledge/Color.md"].map(entry),
        read: ["30-knowledge/Color.md", "New.md", "Third.markdown", "Fourth.md"].map(entry),
        web: [],
        search: [],
      }}
    />,
  );
  expect(screen.queryByText(/Folder counts unavailable/)).toBeNull();
  expect(screen.queryByText("No pending changes")).toBeNull();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByText("Edited").closest("button")?.title).toBe("30-knowledge/Color.md");
  expect(screen.getAllByText("Read").map((n) => n.closest("button")?.title)).toEqual([
    "New.md",
    "Third.markdown",
  ]);
  fireEvent.click(screen.getByText("Color"));
  expect(onOpenNote).toHaveBeenCalledExactlyOnceWith("30-knowledge/Color.md");
  fireEvent.click(screen.getByRole("button", { name: "Open inbox" }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("00-inbox");
});
