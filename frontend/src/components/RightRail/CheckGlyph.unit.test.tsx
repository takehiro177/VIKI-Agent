import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { CheckGlyph } from "./CheckGlyph";

afterEach(cleanup);

test.each([
  ["passed", "check"],
  ["failed", "close"],
  ["running", "statusTodo"],
] as const)("%s draws its icon in a hidden span", (state, icon) => {
  const { container } = render(<CheckGlyph state={state} />);
  const glyph = container.querySelector(".work-pr-glyph");
  expect(glyph?.className).toBe(`work-pr-glyph is-${state}`);
  expect(glyph?.textContent).toBe("");
  expect(glyph?.querySelector(".ico")?.getAttribute("data-icon")).toBe(icon);
  expect(glyph?.getAttribute("aria-hidden")).toBe("true");
  expect(container.querySelector(".sr-only")).toBeNull();
});

test("a label goes into an sr-only span beside the glyph", () => {
  const { container } = render(<CheckGlyph state="failed" label="2 checks failed" />);
  const word = container.querySelector(".sr-only");
  expect(word?.textContent).toBe("2 checks failed");
  expect(container.querySelector(".work-pr-glyph")?.getAttribute("aria-hidden")).toBe("true");
});
