import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned. Every row must hold at 240px (a 207px
// container): text truncates, times and marks keep their size.
const css = readCss(import.meta.url, "ChatHome.css");

test("the card's word truncates and its time stays on the line", () => {
  expect(ruleIn(css, ".chat-home-word")).toMatch(/min-width:\s*0/);
  expect(ruleIn(css, ".chat-home-word")).toMatch(/text-overflow:\s*ellipsis/);
  expect(ruleIn(css, ".chat-home-time")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".chat-home-time")).toMatch(/white-space:\s*nowrap/);
});

test("an outline row's text truncates, its time is 34px mono and its marks never shrink", () => {
  expect(ruleIn(css, ".chat-home-outline-text")).toMatch(/text-overflow:\s*ellipsis/);
  expect(ruleIn(css, ".chat-home-outline-text")).toMatch(/min-width:\s*0/);
  expect(ruleIn(css, ".chat-home-outline-time")).toMatch(/width:\s*34px/);
  expect(ruleIn(css, ".chat-home-outline-time")).toMatch(/font-family:\s*var\(--font-mono\)/);
  expect(ruleIn(css, ".chat-home-outline-time")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".chat-home-outline-mark")).toMatch(/flex:\s*none/);
});

test("the Outline fold keeps a bottom margin so its last row clears the divider", () => {
  expect(ruleIn(css, ".chat-home-outline")).toMatch(/margin-bottom:\s*8px/);
});

test("the card's text and notes break long words, and no colour literal is drawn", () => {
  expect(ruleIn(css, ".chat-home-line")).toMatch(/overflow-wrap:\s*anywhere/);
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});
