import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { CheckGlyph } from "./CheckGlyph";

afterEach(cleanup);

test.each([
  ["passed", "✓"],
  ["failed", "✗"],
  ["running", "○"],
] as const)("%s draws its character in a hidden span", (state, char) => {
  const { container } = render(<CheckGlyph state={state} />);
  const glyph = container.querySelector(".work-pr-glyph");
  expect(glyph?.className).toBe(`work-pr-glyph is-${state}`);
  expect(glyph?.textContent).toBe(char);
  expect(glyph?.getAttribute("aria-hidden")).toBe("true");
  expect(container.querySelector(".sr-only")).toBeNull();
});

test("a label goes into an sr-only span beside the glyph", () => {
  const { container } = render(<CheckGlyph state="failed" label="2 checks failed" />);
  const word = container.querySelector(".sr-only");
  expect(word?.textContent).toBe("2 checks failed");
  expect(container.querySelector(".work-pr-glyph")?.getAttribute("aria-hidden")).toBe("true");
});
