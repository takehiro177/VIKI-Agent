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

test("wrapping stays the fallback for large font scales, and no colour literal is drawn", () => {
  expect(ruleIn(tabsCss, ".rail-tabs")).toMatch(/flex-wrap:\s*wrap/);
  expect(tabsCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});
