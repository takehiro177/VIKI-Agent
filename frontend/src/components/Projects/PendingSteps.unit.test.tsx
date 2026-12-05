import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PendingSteps } from "./PendingSteps";

afterEach(cleanup);

const stateOf = (text: string) => screen.getByText(text).closest("li")?.getAttribute("data-state");

test("fetching: Fetch is current, Create worktree waits", () => {
  render(
    <PendingSteps pendingId="p1" step="fetch" error={null} base="origin/main" onRetry={vi.fn()} />,
  );
  expect(stateOf("Fetch origin/main")).toBe("current");
  expect(stateOf("Create worktree")).toBe("waiting");
  expect(screen.queryByRole("button")).toBeNull();
});

test("creating: Fetch is done, Create worktree is current", () => {
  render(
    <PendingSteps pendingId="p1" step="create" error={null} base="origin/main" onRetry={vi.fn()} />,
  );
  expect(stateOf("Fetch origin/main")).toBe("done");
  expect(stateOf("Create worktree")).toBe("current");
});

test("a missing step reads as creating", () => {
  render(<PendingSteps pendingId="p1" error={null} base="origin/main" onRetry={vi.fn()} />);
  expect(stateOf("Create worktree")).toBe("current");
});

test("offline with a last oid: words, Retry and Use last fetched", () => {
  const onRetry = vi.fn();
  render(
    <PendingSteps
      pendingId="p1"
      step="fetch"
      error="fetch_offline"
      fetch={{ base: "origin/main", oid: "a".repeat(40) }}
      base="origin/main"
      onRetry={onRetry}
    />,
  );
  expect(screen.getByText("Fetch origin/main: offline.")).toBeTruthy();
  expect(stateOf("Create worktree")).toBe("waiting");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenLastCalledWith("p1");
  fireEvent.click(screen.getByRole("button", { name: "Use last fetched origin/main" }));
  expect(onRetry).toHaveBeenLastCalledWith("p1", { useLast: true });
});

test("offline without an oid: Retry only", () => {
  render(
    <PendingSteps
      pendingId="p1"
      step="fetch"
      error="fetch_offline"
      fetch={{ base: "origin/main", oid: null }}
      base="origin/main"
      onRetry={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Use last fetched/ })).toBeNull();
});
