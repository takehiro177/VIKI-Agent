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
  expect(margin).toBe(2);
  expect(margin + drawing).toBeLessThanOrEqual(9.5);
});

test("at the narrowest sidebar the note tiles narrow so their labels stay whole", () => {
  // Three tiles share the 207px row of a 240px sidebar, about 64px each. With the default 10px of
  // side padding "knowledge" was cut; in a browser it shows whole at 4px and 11px type.
  const block = railCss.slice(railCss.indexOf("@container (max-width: 238px)"));
  expect(block).toMatch(/\.tile\s*\{[^}]*padding:\s*8px 4px/);
  expect(block).toMatch(/\.tile-l\s*\{[^}]*font-size:\s*11px/);
  expect(ruleIn(railCss, ".tile-l")).toMatch(/text-overflow:\s*ellipsis/);
});

test("wrapping stays the fallback for large font scales, and no colour literal is drawn", () => {
  expect(ruleIn(tabsCss, ".rail-tabs")).toMatch(/flex-wrap:\s*wrap/);
  expect(tabsCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});

/** Class, attribute and pseudo-class count of one selector; `:where(...)` weighs nothing. */
function weight(selector: string): number {
  const bare = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "");
  return (bare.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length;
}

test("the selected tab's accent outranks the text button's hover and press colours whatever the load order", () => {
  const baseCss = readCss(import.meta.url, "../../styles/base.css");
  const selected = '.rail-tab.btn[aria-selected="true"]';
  expect(ruleIn(tabsCss, selected)).toMatch(/color:\s*var\(--or\)/);
  const states = [":hover", ":active"].map(
    (state) => `:where(.btn:not(:disabled, [aria-disabled="true"])).txt${state}`,
  );
  for (const state of states) {
    expect(ruleIn(baseCss, state)).toMatch(/color:/);
    expect(weight(selected)).toBeGreaterThan(weight(state));
  }
});

test("the scroll boxes keep a 4px gutter, taken back by a negative margin, so a ring on edge-0 text is not clipped", () => {
  for (const selector of [".right-rail-details", ".right-rail-pinned", ".right-rail-panel"]) {
    const rule = ruleIn(railCss, selector);
    expect(rule).toMatch(/margin-inline:\s*-4px/);
    expect(rule).toMatch(/padding-inline:\s*4px/);
  }
});

test("an enabled tile answers hover, a hot one in the accent tint; a disabled tile keeps its look", () => {
  expect(ruleIn(railCss, ".tile:enabled:hover")).toMatch(/background:\s*var\(--fill-hi\)/);
  expect(ruleIn(railCss, ".tile-hot:enabled:hover")).toMatch(
    /background:\s*rgb\(var\(--or-rgb\) \/ 0\.1\)/,
  );
  expect(railCss).not.toMatch(/\.tile:disabled/);
});

test("the Work and Bot Home fold carets turn as the left rail's chevron: 0.12s, motion-safe, with the reduce twin", () => {
  for (const [file, selector] of [
    ["WorkRows.css", ".work-fold-caret"],
    ["BotHome.css", ".bot-home-group-caret"],
  ] as const) {
    const css = readCss(import.meta.url, file);
    expect(css).toContain(
      `@media (prefers-reduced-motion: no-preference) {\n  ${selector} {\n    transition: transform 0.12s var(--motion-ease-out);`,
    );
    expect(css).toContain(`html[data-motion="reduce"] ${selector} {\n  transition: none;`);
  }
});
