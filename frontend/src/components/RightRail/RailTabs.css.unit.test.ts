import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const tabsCss = readCss(import.meta.url, "RailTabs.css");
const railCss = readCss(import.meta.url, "RightRail.css");

test("the tab row's parent is a size container, so the tabs follow the sidebar's width, not the window's", () => {
  expect(ruleIn(railCss, ".right-rail-workspace")).toMatch(/container-type:\s*inline-size/);
});

test("below 293px of sidebar the tabs narrow their padding and the row its gap", () => {
  // Four labels measure 159.5px at 13px IBM Plex Sans; the default 28px of padding per tab
  // plus 3 gaps of 4px needs 283.5px, more than the 287px row at a 320px sidebar leaves room for
  // with a margin, and far more than the 207px row at 240px.
  const block = tabsCss.slice(tabsCss.indexOf("@container (max-width: 292px)"));
  expect(block).toMatch(/\.rail-tabs\s*\{[^}]*gap:\s*2px/);
  expect(block).toMatch(/\.rail-tab\.btn\s*\{[^}]*padding:\s*0 8px/);
});

test("below 239px of row the padding narrows once more so the row fits the 240px sidebar", () => {
  const block = tabsCss.slice(tabsCss.indexOf("@container (max-width: 238px)"));
  expect(block).toMatch(/\.rail-tab\.btn\s*\{[^}]*padding:\s*0 4px/);
});

test("a marked tab adds at most the 9.5px the 240px row has to spare", () => {
  // The row holds 197.5px of tabs in 207px. The mark's margin plus the Work mark's drawing is what
  // one marked tab adds; StateMark's 14px icon would not fit and wrapped the fourth tab.
  const margin = Number(
    ruleIn(tabsCss, ".rail-tab-mark").match(/margin-left:\s*(\d+(?:\.\d+)?)px/)?.[1],
  );
  const drawing = Number(
    ruleIn(readCss(import.meta.url, "NeedsMark.css"), ".needs-mark svg").match(
      /width:\s*(\d+(?:\.\d+)?)px/,
    )?.[1],
  );
  expect(margin).toBe(3);
  expect(margin + drawing).toBeLessThanOrEqual(9.5);
});

test("at the narrowest sidebar the note tiles narrow so their labels stay whole", () => {
  // Three tiles share the 207px row of a 240px sidebar, about 64px each. With the default 10px of
  // side padding "knowledge" was cut; in a browser it shows whole at 4px and 10.5px type.
  const block = railCss.slice(railCss.indexOf("@container (max-width: 238px)"));
  expect(block).toMatch(/\.tile\s*\{[^}]*padding:\s*8px 4px/);
  expect(block).toMatch(/\.tile-l\s*\{[^}]*font-size:\s*10\.5px/);
  expect(ruleIn(railCss, ".tile-l")).toMatch(/text-overflow:\s*ellipsis/);
});

test("wrapping stays the fallback for large font scales, and no colour literal is drawn", () => {
  expect(ruleIn(tabsCss, ".rail-tabs")).toMatch(/flex-wrap:\s*wrap/);
  expect(tabsCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});
