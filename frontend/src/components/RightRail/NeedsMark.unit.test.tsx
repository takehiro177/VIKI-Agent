import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";
import { NeedsMark } from "./NeedsMark";

afterEach(cleanup);

const css = readCss(import.meta.url, "NeedsMark.css");

test("the mark says Needs you in words and hides its drawing from assistive tech", () => {
  const { container } = render(<NeedsMark />);
  const svg = container.querySelector("svg");
  expect(svg?.getAttribute("aria-hidden")).toBe("true");
  const words = screen.getByText("Needs you");
  expect(words.classList.contains("sr-only")).toBe(true);
  expect(container.querySelector(".needs-mark")?.contains(words)).toBe(true);
});

test("the drawing is one stroke and one dot in the current colour", () => {
  const { container } = render(<NeedsMark />);
  const svg = container.querySelector("svg");
  expect(svg?.getAttribute("stroke")).toBe("currentColor");
  expect(svg?.querySelector("path")?.getAttribute("d")).toBe("M8 3v6.5 M8 12.6h.01");
});

test("the mark is 4px by 13px, takes the accent token and carries no colour literal", () => {
  expect(ruleIn(css, ".needs-mark svg")).toMatch(/width:\s*4px/);
  expect(ruleIn(css, ".needs-mark svg")).toMatch(/height:\s*13px/);
  expect(ruleIn(css, ".needs-mark")).toMatch(/color:\s*var\(--or\)/);
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});
