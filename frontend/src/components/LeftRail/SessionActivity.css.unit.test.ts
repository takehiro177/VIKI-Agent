import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

const css = readCss(import.meta.url, "rowState.css");
const rail = readCss(import.meta.url, "LeftRail.css");
test("the glowing edge is gone: no edge rule, property, keyframes or class remain", () => {
  for (const gone of [
    ".sess-activity",
    "sess-edge",
    "--viki-edge-turn",
    "@property",
    "conic-gradient",
    "mask-composite",
    "sess-has-activity",
  ]) {
    expect(css).not.toContain(gone);
  }
  expect(css).not.toMatch(/@keyframes/);
});
test("row state shows through the shared mark, which the selected bar and row actions leave alone", () => {
  expect(ruleIn(rail, ".sess-selected::before")).toMatch(/background:\s*var\(--or\)/);
  expect(ruleIn(css, ".sess .m.sess-meta-writing")).toMatch(/color:\s*var\(--or-hi\)/);
  expect(ruleIn(css, ".sess .sess-dot.sess-dot-live")).toMatch(/border:\s*1px solid var\(--or\)/);
});
test("forced colors mark the selected row, whose fill and bar they take away", () => {
  const forced = rail.slice(rail.indexOf("@media (forced-colors: active)"));
  expect(forced).toMatch(
    /\.sess-selected:not\(:focus-visible\)\s*\{\s*outline:\s*1px solid Highlight/,
  );
});
test("the rail is opaque: var(--g1), no gradient, no backdrop filter, no fallback blocks", () => {
  const rule = ruleIn(rail, ".left-rail");
  expect(rule).toMatch(/background:\s*var\(--g1\)/);
  expect(rule).not.toMatch(/gradient|color-mix|backdrop-filter/);
  expect(rail).not.toContain("backdrop-filter");
  expect(rail).not.toContain("prefers-reduced-transparency");
});

test("the open chat keeps the selected fill while it is live", () => {
  expect(css).toMatch(/\.sess-live:not\(\.sess-selected\) \{\s*background:/);
  expect(css).not.toMatch(/\.sess-live \{/);
});
