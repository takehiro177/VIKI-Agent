import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { WorktreeChip } from "./WorktreeChip";

afterEach(cleanup);

test("shows name and stage word, with no PR number", () => {
  render(<WorktreeChip worktreeId="w1" name="Login fix" stage="working" onOpen={() => {}} />);
  const button = screen.getByRole("button", { name: "Login fix · Working" });
  expect(button.textContent).toBe("Login fix · Working");
  expect(button.textContent).not.toMatch(/#\d/);
});

test("a click opens the worktree by id", () => {
  const onOpen = vi.fn();
  render(<WorktreeChip worktreeId="w1" name="Login fix" stage="needs_you" onOpen={onOpen} />);
  fireEvent.click(screen.getByRole("button", { name: "Login fix · Needs you" }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("w1");
});
