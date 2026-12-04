import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";
import { StatusBar } from "./StatusBar";

afterEach(cleanup);

test("the status bar's declared height folds in the hairline (border-box, jsdom applies no CSS)", () => {
  const css = readCss(import.meta.url, "StatusBar.css");
  const rule = css.match(/\.statusbar\s*\{[^}]*\}/)?.[0];
  expect(rule).toMatch(/height:\s*27px/);
});

test("renders nothing but the region wrapper when every field is absent", () => {
  const { container } = render(<StatusBar />);
  const bar = container.querySelector('[data-region="statusbar"]');
  expect(bar).not.toBeNull();
  expect(bar?.textContent).toBe("");
});

test("shows only the fields it is given", () => {
  const { container } = render(<StatusBar vaultCounts={{ knowledge: 1, sources: 2, inbox: 0 }} />);
  const bar = container.querySelector('[data-region="statusbar"]');
  expect(bar?.textContent).toContain("1 knowledge");
  expect(bar?.textContent).not.toContain("last commit");
});

test("renders no context field", () => {
  const { container } = render(
    <StatusBar vaultCounts={{ knowledge: 1, sources: 2, inbox: 0 }} notice="offline" />,
  );
  const bar = container.querySelector('[data-region="statusbar"]');
  expect(bar?.querySelector(".statusbar-context")).toBeNull();
  expect(bar?.textContent?.toLowerCase()).not.toContain("context");
});

test("below 800px the bar wraps instead of clipping, and keeps 27px as its minimum", () => {
  const narrow = narrowBlock(readCss(import.meta.url, "StatusBar.css"));
  expect(narrow).toMatch(/flex-wrap:\s*wrap/);
  expect(narrow).toMatch(/height:\s*auto/);
  expect(narrow).toMatch(/min-height:\s*27px/);
  // Nothing in the S block hides a field; the fields the bar is given are the fields it shows.
  expect(narrow).not.toMatch(/display:\s*none/);
});

test("the plan-limit slot renders right after the notice", () => {
  const { container } = render(
    <StatusBar notice="offline · retrying" planLimit={<span data-region="limit">limit</span>} />,
  );
  const spans = [...container.querySelectorAll("span")];
  expect(spans.map((node) => node.textContent)).toEqual(["offline · retrying", "limit"]);
});

test("the limit span pushes right", () => {
  const css = readCss(import.meta.url, "StatusBar.css");
  const limitRule = css.match(/\.statusbar-limit\s*\{[^}]*\}/)?.[0];
  expect(limitRule).toMatch(/margin-left:\s*auto/);
});

test("the limit span is colored for its warning and rejected statuses", () => {
  const css = readCss(import.meta.url, "StatusBar.css");
  const warningRule = css.match(
    /\.statusbar-limit\[data-status="allowed_warning"\]\s*\{[^}]*\}/,
  )?.[0];
  expect(warningRule).toMatch(/color:\s*var\(--or\)/);
  const rejectedRule = css.match(/\.statusbar-limit\[data-status="rejected"\]\s*\{[^}]*\}/)?.[0];
  expect(rejectedRule).toMatch(/color:\s*var\(--err\)/);
});

test("the git slot renders first, before every other field", () => {
  const { container } = render(
    <StatusBar git={<span data-region="git">chip</span>} notice="offline" />,
  );
  const bar = container.querySelector('[data-region="statusbar"]');
  expect(bar?.firstElementChild?.getAttribute("data-region")).toBe("git");
});

test("the git chip is contained at every width, with a 20px label row (moved from TopBar.test.tsx)", () => {
  const css = readCss(import.meta.url, "StatusBar.css");
  expect(ruleIn(css, ".git-chip")).toMatch(/min-width:\s*0/);
  expect(ruleIn(css, ".git-chip")).toMatch(/overflow:\s*hidden/);
  expect(ruleIn(css, ".git-chip")).toMatch(/height:\s*20px/);
  expect(css).toMatch(/\.git-chip span:not\(\.git-dot\)\s*\{[^}]*text-overflow:\s*ellipsis/);
});
