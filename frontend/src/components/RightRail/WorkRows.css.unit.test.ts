import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "WorkRows.css");

test("a row is a flex line that may shrink below its content, so the right rail never scrolls sideways at 240px", () => {
  const row = ruleIn(css, ".work-row");
  expect(row).toMatch(/display:\s*flex/);
  expect(row).toMatch(/gap:\s*8px/);
  expect(row).toMatch(/min-width:\s*0/);
});

test("the name truncates with an ellipsis on one line", () => {
  const name = ruleIn(css, ".work-row-name");
  expect(name).toMatch(/flex:\s*1/);
  expect(name).toMatch(/min-width:\s*0/);
  expect(name).toMatch(/overflow:\s*hidden/);
  expect(name).toMatch(/text-overflow:\s*ellipsis/);
  expect(name).toMatch(/white-space:\s*nowrap/);
});

test("counts, letters, dots and ages keep their size and never wrap under the name", () => {
  for (const selector of [
    ".work-row-counts",
    ".work-row-letter",
    ".work-row-dot",
    ".work-row-age",
  ]) {
    expect(ruleIn(css, selector)).toMatch(/flex:\s*none/);
  }
  expect(ruleIn(css, ".work-row-counts")).toMatch(/white-space:\s*nowrap/);
});

test("the fold head is a mono label and its title truncates", () => {
  expect(ruleIn(css, ".work-fold-title")).toMatch(/text-overflow:\s*ellipsis/);
  expect(ruleIn(css, ".work-fold-total")).toMatch(/flex:\s*none/);
});

test("only tokens colour the rows: no colour literal is drawn", () => {
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});

test("the branch line's arrows never split from each other", () => {
  expect(ruleIn(css, ".work-arrows")).toMatch(/white-space:\s*nowrap/);
});

test("the shared-project cue keeps its size while the name line truncates", () => {
  const cue = ruleIn(css, ".work-row-needs");
  expect(cue).toMatch(/flex:\s*none/);
  expect(cue).toMatch(/white-space:\s*nowrap/);
  expect(cue).toMatch(/color:\s*var\(--or\)/);
});

test("Show all has the type, colour and hover of the sidebar's Show more control", () => {
  const bot = readCss(import.meta.url, "BotHome.css");
  const take = (source: string, selector: string, property: string) =>
    new RegExp(`${property}:\\s*([^;]+);`).exec(ruleIn(source, selector))?.[1];
  for (const property of ["font-size", "color", "min-height"]) {
    expect(take(css, ".work-more", property)).toBe(take(bot, ".bot-home-more", property));
  }
  expect(take(css, ".work-more:hover", "color")).toBe(take(bot, ".bot-home-more:hover", "color"));
  expect(ruleIn(css, ".work-more")).toMatch(/font:\s*inherit/);
  expect(ruleIn(css, ".work-more")).toMatch(/cursor:\s*pointer/);
});
