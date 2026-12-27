import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type SharedProject, SharedProjects } from "./SharedProjects";

afterEach(cleanup);

const row = (over: Partial<SharedProject> = {}): SharedProject => ({
  workspaceId: "w1",
  name: "Alpha",
  main: { branch: "main", changes: 0, truncated: false },
  worktrees: 5,
  needYou: 1,
  ...over,
});

test("a row reads name then main, state, worktrees and need-you", () => {
  render(<SharedProjects rows={[row()]} onOpen={vi.fn()} />);
  expect(screen.getByText("Shared projects")).toBeTruthy();
  expect(screen.getByText("Alpha")).toBeTruthy();
  expect(screen.getByText("main · clean · 5 worktrees")).toBeTruthy();
});

test("the need-you cue sits outside the truncating line, with its words for a screen reader and as its title", () => {
  const { container } = render(<SharedProjects rows={[row({ needYou: 2 })]} onOpen={vi.fn()} />);
  const cue = container.querySelector(".work-row-needs") as HTMLElement;
  expect(cue.closest(".work-row-name")).toBeNull();
  expect(cue.querySelector(".needs-mark")).not.toBeNull();
  expect(cue.getAttribute("title")).toBe("2 need you");
  expect(screen.getByRole("button", { name: /2 need you/ })).toBeTruthy();
  expect(container.querySelector(".work-row-dir")?.textContent).not.toContain("need you");
});

test("one project needing you says 'needs', and none draws no cue", () => {
  const { container, rerender } = render(
    <SharedProjects rows={[row({ needYou: 1 })]} onOpen={vi.fn()} />,
  );
  expect(screen.getByRole("button", { name: /1 needs you/ })).toBeTruthy();
  rerender(<SharedProjects rows={[row({ needYou: 0 })]} onOpen={vi.fn()} />);
  expect(container.querySelector(".work-row-needs")).toBeNull();
});

test("a changed main counts its changes; one worktree is singular", () => {
  render(
    <SharedProjects
      rows={[
        row({ main: { branch: "main", changes: 4, truncated: false }, worktrees: 1, needYou: 0 }),
      ]}
      onOpen={vi.fn()}
    />,
  );
  expect(screen.getByText("main · 4 changed · 1 worktree")).toBeTruthy();
});

test("a change list the server cut short counts as a floor", () => {
  render(
    <SharedProjects
      rows={[row({ main: { branch: "main", changes: 2000, truncated: true }, worktrees: 1 })]}
      onOpen={vi.fn()}
    />,
  );
  expect(screen.getByText(/main · 2000\+ changed/)).toBeTruthy();
});

test("main parts are left out when main is unknown", () => {
  render(
    <SharedProjects rows={[row({ main: null, worktrees: 2, needYou: 0 })]} onOpen={vi.fn()} />,
  );
  expect(screen.getByText("2 worktrees")).toBeTruthy();
});

test("a row opens its project; no rows draws nothing", () => {
  const onOpen = vi.fn();
  const { container, rerender } = render(<SharedProjects rows={[row()]} onOpen={onOpen} />);
  fireEvent.click(screen.getByRole("button", { name: /Alpha/ }));
  expect(onOpen).toHaveBeenCalledWith("w1");
  rerender(<SharedProjects rows={[]} onOpen={onOpen} />);
  expect(container.textContent).toBe("");
});

test("a project name renders as text", () => {
  render(<SharedProjects rows={[row({ name: "<i>x</i>" })]} onOpen={vi.fn()} />);
  expect(screen.getByText("<i>x</i>")).toBeTruthy();
});

test("a project that needs you is listed first, never behind Show all", () => {
  const rows = Array.from({ length: 8 }, (_, i) =>
    row({ workspaceId: `w${i}`, name: `Project ${i}`, needYou: i === 7 ? 1 : 0 }),
  );
  render(<SharedProjects rows={rows} onOpen={vi.fn()} />);
  const names = screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(names[0]).toContain("Project 7");
  expect(names[1]).toContain("Project 0");
});
