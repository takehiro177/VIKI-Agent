/**
 * The thread pane's layout rules, pinned against the source: jsdom lays nothing out, so a card
 * cut by a shrinking flex item can only be caught by reading the rule (e2e measures the real box).
 */
import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

const css = readCss(import.meta.url, "BotThreadWorkspace.css");

test("the open questions never shrink, so only the log gives way and the card's buttons stay whole", () => {
  const rule = ruleIn(css, ".bot-thread-pane > .bot-thread-questions");
  expect(rule).toMatch(/flex:\s*0 0 auto/);
  // Taller than 60% of the pane, the section scrolls inside itself instead: at a 571 px pane 40%
  // cut the card's buttons off, and the card is what needs an answer.
  expect(rule).toMatch(/max-height:\s*60%/);
  expect(rule).toMatch(/overflow-y:\s*auto/);
});

test("an empty thread's line takes the room the log would, so the message box stays at the bottom", () => {
  const rule = ruleIn(css, ".bot-thread-pane > .bot-thread-empty");
  expect(rule).toMatch(/flex:\s*1 1 auto/);
  expect(rule).toMatch(/min-height:\s*0/);
});

test("the log is the one flex item of the pane that gives way", () => {
  const rule = ruleIn(css, ".bot-thread-pane > .bot-thread-log");
  expect(rule).toMatch(/flex:\s*1 1 auto/);
  expect(rule).toMatch(/min-height:\s*0/);
});

test("the empty line takes the pane's dim text", () => {
  expect(ruleIn(css, ".bot-thread-empty")).toMatch(/color:\s*var\(--t2\)/);
});
