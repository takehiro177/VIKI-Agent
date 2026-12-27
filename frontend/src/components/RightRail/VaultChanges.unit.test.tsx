import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { GitChip } from "../../protocol";
import { VaultChanges } from "./VaultChanges";

afterEach(cleanup);

const NOW = Date.parse("2026-12-06T12:00:00Z");
const GIT: GitChip = {
  branch: "main",
  head: "abc1234",
  committed_at: "2026-12-06T09:00:00Z",
  dirty: 3,
  state: "known",
  ref_state: "branch",
};

function paths(n: number) {
  return Array.from({ length: n }, (_, i) => ({ path: `n/note${i}.md`, change: "modified" }));
}

function draw(
  over: Partial<Parameters<typeof VaultChanges>[0]> = {},
  onOpenNote = vi.fn(),
  onOpenFolder = vi.fn(),
) {
  return {
    onOpenNote,
    onOpenFolder,
    ...render(
      <VaultChanges
        changes={{
          paths: [
            { path: "n/a.md", change: "modified" },
            { path: "n/gone.md", change: "deleted" },
            { path: "00-inbox/", change: "untracked" },
          ],
          truncated: false,
        }}
        dirty={3}
        git={GIT}
        mine={["n/a.md"]}
        nowMs={NOW}
        onOpenNote={onOpenNote}
        onOpenFolder={onOpenFolder}
        {...over}
      />,
    ),
  };
}

test("draws the head, the git line and one row per path", () => {
  draw();
  expect(screen.getByText("Uncommitted changes")).toBeTruthy();
  expect(screen.getByText("3")).toBeTruthy();
  expect(screen.getByText("main · last commit 3h ago")).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
});

test("the commit line sits below the rows, and an untracked folder's name ends with a slash", () => {
  const { container } = draw();
  const note = screen.getByText("main · last commit 3h ago");
  const list = container.querySelector(".work-rows") as HTMLElement;
  expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(container.querySelector(".work-row-name")?.textContent).toBe("a.md n");
  const folder = screen.getByRole("button", { name: /00-inbox/ });
  expect(folder.querySelector(".work-row-name")?.textContent).toBe("00-inbox/");
});

test("the dot marks only the notes this chat changed", () => {
  draw();
  const dots = screen.getAllByRole("img", { name: "Changed in this chat" });
  expect(dots).toHaveLength(1);
  expect(within(dots[0]?.closest("li") as HTMLElement).getByText("a.md")).toBeTruthy();
});

test("a note opens the note, a folder opens the folder, a deleted note is no button", () => {
  const { onOpenNote, onOpenFolder } = draw();
  fireEvent.click(screen.getByRole("button", { name: /a\.md/ }));
  expect(onOpenNote).toHaveBeenCalledWith("n/a.md");
  fireEvent.click(screen.getByRole("button", { name: /00-inbox/ }));
  expect(onOpenFolder).toHaveBeenCalledWith("00-inbox");
  expect(screen.queryByRole("button", { name: /gone\.md/ })).toBeNull();
  expect(screen.getByText("gone.md")).toBeTruthy();
});

test("shows 5 then Show all, and says how many are not listed", () => {
  draw({ changes: { paths: paths(8), truncated: true }, dirty: 11 });
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Show all 8" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(8);
  expect(screen.getByText("3 more not listed")).toBeTruthy();
});

test("draws nothing when clean, without rows, or when the value is not usable", () => {
  for (const over of [
    { dirty: 0 },
    { dirty: null },
    { changes: { paths: [], truncated: false } },
    { changes: undefined },
    { changes: "x" },
  ]) {
    const { container, unmount } = draw(over);
    expect(container.textContent).toBe("");
    unmount();
  }
});

test("the git line needs a branch and a commit time", () => {
  draw({ git: { ...GIT, branch: "" } });
  expect(screen.queryByText(/ago$/)).toBeNull();
  cleanup();
  draw({ git: { ...GIT, committed_at: "" } });
  expect(screen.queryByText(/ago$/)).toBeNull();
});

test("note names render as text, not markup", () => {
  draw({ changes: { paths: [{ path: "<b>x.md", change: "added" }], truncated: false } });
  expect(screen.getByText("<b>x.md")).toBeTruthy();
});

test("this chat's changed notes are visible before expanding a long list", () => {
  draw({ changes: { paths: paths(8), truncated: false }, dirty: 8, mine: ["n/note7.md"] });
  const list = screen.getAllByRole("listitem");
  expect(list[0]?.textContent).toContain("note7.md");
  expect(list[1]?.textContent).toContain("note0.md");
});

test("a changed file the Vault view cannot open is a plain row", () => {
  draw({
    changes: {
      paths: [
        { path: "_attachments/plan.png", change: "modified" },
        { path: "n/a.markdown", change: "modified" },
      ],
      truncated: false,
    },
  });
  expect(screen.getByText("plan.png")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /Modified/ })).toHaveLength(1);
});
