import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { DiffView } from "./DiffView";

afterEach(cleanup);

const view = (text: string) =>
  render(<DiffView diff={{ path: "a.txt", text, reason: null }} />).container;
const rows = (container: HTMLElement) => [...container.querySelectorAll("pre")];

describe("DiffView carriage returns", () => {
  test("a line ending with a carriage return is one row with a visible mark", () => {
    const container = view("diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-one\r\n+one two\r\n");
    expect(rows(container)).toHaveLength(4);
    const added = rows(container)[3] as HTMLElement;
    expect(added.className).toBe("diff-add");
    expect(added.textContent).toBe("+one two␍");
    expect(added.querySelector(".diff-cr")?.getAttribute("aria-label")).toBe("carriage return");
  });

  test("a lone carriage return inside a line does not start a new row", () => {
    const container = view("diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n+one\rtwo\n");
    expect(rows(container)).toHaveLength(3);
    expect((rows(container)[2] as HTMLElement).textContent).toBe("+one␍two");
  });

  test("a change of line endings only shows as different from the same text without them", () => {
    const plain = view("@@ -1 +1 @@\n-a\n+a\n");
    const marked = view("@@ -1 +1 @@\n-a\n+a\r\n");
    expect(plain.querySelectorAll(".diff-cr")).toHaveLength(0);
    expect(marked.querySelectorAll(".diff-cr")).toHaveLength(1);
  });
});

describe("DiffView row cap", () => {
  test("shows at most 5,000 rows and says how many lines there are", () => {
    const lines = 6000;
    const container = view(
      `diff --git a/a.txt b/a.txt\n@@ -0,0 +1,${lines} @@\n${"+\n".repeat(lines)}`,
    );
    expect(rows(container)).toHaveLength(5000);
    expect(screen.getByText("Showing the first 5,000 lines of 6,002.")).toBeTruthy();
  });

  test("a diff of 200,000 blank lines builds no more rows than the cap", () => {
    const lines = 200_000;
    const container = view(
      `diff --git a/big.txt b/big.txt\n@@ -0,0 +1,${lines} @@\n${"+\n".repeat(lines)}`,
    );
    expect(rows(container).length).toBeLessThanOrEqual(5000);
    expect(screen.getByText("Showing the first 5,000 lines of 200,002.")).toBeTruthy();
  });

  test("a diff of exactly 5,000 lines shows no cap line", () => {
    const container = view(`@@ -0,0 +1,4999 @@\n${"+\n".repeat(4999)}`);
    expect(rows(container)).toHaveLength(5000);
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});
