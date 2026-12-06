import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "BotHomeUsageLine.css");

test("the line holds at 240px: label and bar keep their size rules, the text truncates", () => {
  expect(ruleIn(css, ".bot-home-usage-line .lbl")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".bot-home-usage-bar")).toMatch(/flex:\s*1 1 0/);
  // The text truncates before the bar shrinks below a visible length (a 12px stub at 240px).
  expect(ruleIn(css, ".bot-home-usage-bar")).toMatch(/min-width:\s*40px/);
  const text = ruleIn(css, ".bot-home-usage-text");
  expect(text).toMatch(/min-width:\s*0/);
  expect(text).toMatch(/text-overflow:\s*ellipsis/);
  expect(text).toMatch(/white-space:\s*nowrap/);
});

test("the section lines up with the Needs you card's left edge", () => {
  expect(ruleIn(css, ".bot-home-usage")).toMatch(/margin:\s*0 0 10px/);
});

test("the section draws no colour literal and no chip class", () => {
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  expect(css).not.toMatch(/\.chip\b/);
});
