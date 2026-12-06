import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ShowAll, WorkFold } from "./WorkFold";

afterEach(cleanup);

function fold(open: boolean, onToggle = vi.fn()) {
  render(
    <WorkFold title="Things" total="3" open={open} onToggle={onToggle}>
      <p>inside</p>
    </WorkFold>,
  );
  return onToggle;
}

test("a closed fold draws the head only", () => {
  fold(false);
  expect(screen.getByRole("button", { name: "Things" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(screen.queryByText("inside")).toBeNull();
});

test("an open fold draws its children and the head calls the toggle", () => {
  const onToggle = fold(true);
  expect(screen.getByText("inside")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Things" }));
  expect(onToggle).toHaveBeenCalledTimes(1);
});

function rows(total: number) {
  render(
    <ShowAll total={total}>
      {(count) => (
        <ul>
          {Array.from({ length: count }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed test rows
            <li key={i}>row</li>
          ))}
        </ul>
      )}
    </ShowAll>,
  );
}

test("six rows or fewer all show with no Show all control", () => {
  rows(6);
  expect(screen.getAllByText("row")).toHaveLength(6);
  expect(screen.queryByRole("button")).toBeNull();
});

test("more than six rows show five and Show all reveals the rest", () => {
  rows(9);
  expect(screen.getAllByText("row")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: /9/ }));
  expect(screen.getAllByText("row")).toHaveLength(9);
  expect(screen.queryByRole("button")).toBeNull();
});
