import { expect, test } from "vitest";
import { narrowBlock, readCss, ruleIn } from "../testing/css";

// jsdom applies no stylesheet, so the source of the shared primitives is pinned.
const css = readCss(import.meta.url, "./base.css");

const FORCED = "@media (forced-colors: active) {";
const IDLE = '[aria-disabled="true"]';
const STATE = `:where(.btn:not(:disabled, ${IDLE}))`;

// Every field: the zero-specificity rule, as Biome breaks it over lines.
const FIELDS = `:where(
  select,
  textarea,
  input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])
)`;

// Every button without a class; tabs and options carry a role and their own rules.
const PLAIN = ":where(button:not([class], [role]))";

const RULES: [string, RegExp[]][] = [
  [".btn:has(> .ico)", [/gap:\s*6px/]],
  [`${STATE}.go:hover`, [/background:\s*color-mix\(in srgb, var\(--or\) 86%, var\(--g0\)\)/]],
  [`${STATE}.go:active`, [/background:\s*color-mix\(in srgb, var\(--or\) 74%, var\(--g0\)\)/]],
  [`${STATE}.alt:hover`, [/background:\s*var\(--fill-hi\)/]],
  [`${STATE}.alt:active`, [/background:\s*rgb\(var\(--or-rgb\) \/ 0\.12\)/]],
  [`${STATE}.txt:hover`, [/color:\s*var\(--t0\)/]],
  [`${STATE}.txt:active`, [/color:\s*var\(--t1\)/]],
  [".page-back", [/display:\s*flex/, /flex-wrap:\s*wrap/, /align-items:\s*center/, /gap:\s*8px/]],
  [".page-back > .btn", [/padding-inline-start:\s*0;/]],
  [".app-view .page-back", [/position:\s*absolute/]],
  [".app-view .page-back > .btn", [/width:\s*32px/, /margin-inline-start:\s*-8px/]],
  ["summary", [/list-style:\s*none/, /cursor:\s*pointer/]],
  ["summary::-webkit-details-marker", [/display:\s*none/]],
  [
    "summary:not(.no-caret)::before",
    [
      /content:\s*""/,
      /width:\s*12px/,
      /height:\s*12px/,
      /margin-inline-end:\s*6px/,
      /background-color:\s*currentColor/,
      /mask:\s*url\("data:image\/svg\+xml,[^"]*M6 3\.5 10\.5 8 6 12\.5[^"]*"\)\s+center \/ 12px 12px no-repeat/,
    ],
  ],
  ["details[open] > summary::before", [/transform:\s*rotate\(90deg\)/]],
  ["summary:focus-visible", [/outline:\s*2px solid var\(--or\)/, /outline-offset:\s*2px/]],
  [":root", [/accent-color:\s*var\(--or\)/]],
  [":where(thead th)", [/overflow-wrap:\s*normal/]],
  ["::selection", [/background:\s*var\(--or\)/, /color:\s*var\(--on-or\)/]],
  ['.btn[aria-disabled="true"]', [/cursor:\s*default/, /opacity:\s*0\.5/]],
  [
    FIELDS,
    [
      /box-sizing:\s*border-box/,
      /min-height:\s*32px/,
      /padding:\s*4px 8px/,
      /border:\s*1px solid var\(--b-alt\)/,
      /border-radius:\s*6px/,
      /background:\s*var\(--s0\)/,
      /color:\s*var\(--t0\)/,
      /font:\s*inherit/,
      /font-size:\s*13px/,
    ],
  ],
  [
    PLAIN,
    [
      /padding:\s*6px 12px/,
      /border:\s*1px solid var\(--b-alt\)/,
      /border-radius:\s*6px/,
      /background:\s*none/,
      /color:\s*var\(--t0\)/,
      /font:\s*inherit/,
      /font-size:\s*13px/,
    ],
  ],
  [`${PLAIN}:where(:hover)`, [/background:\s*var\(--fill-hi\)/]],
  [`${PLAIN}:where(:disabled, ${IDLE})`, [/background:\s*none/, /opacity:\s*0\.5/]],
  [
    '.btn.go:disabled,\n.btn.go[aria-disabled="true"]',
    [
      /border:\s*1px solid var\(--line\)/,
      /background:\s*transparent/,
      /color:\s*var\(--t3\)/,
      /opacity:\s*1;/,
    ],
  ],
  [".btn:focus-visible", [/outline:\s*2px solid var\(--or\)/, /outline-offset:\s*2px/]],
  [
    ".page-head",
    [
      /display:\s*grid/,
      /align-items:\s*start/,
      /grid-template-columns:\s*minmax\(min\(10rem, 100%\), 1fr\) auto/,
      /gap:\s*4px 16px/,
      /margin:\s*0 0 16px/,
    ],
  ],
  [".page-head > .page-title", [/grid-row:\s*1/, /grid-column:\s*1;/]],
  [".page-head > .page-actions", [/grid-row:\s*1/, /grid-column:\s*2/]],
  [
    ".page-title",
    [
      /margin:\s*0 0 0 32px/,
      /font-size:\s*24px/,
      /font-weight:\s*600/,
      /line-height:\s*32px/,
      /color:\s*var\(--t0\)/,
      /text-wrap:\s*balance/,
    ],
  ],
  [
    ".page-intro",
    [/max-width:\s*65ch/, /font-size:\s*14px/, /color:\s*var\(--t2\)/, /text-wrap:\s*pretty/],
  ],
  [".page-actions", [/display:\s*flex/, /flex-wrap:\s*wrap/, /justify-content:\s*flex-end/]],
  [".section-hint", [/font-size:\s*12px/, /color:\s*var\(--t3\)/]],
  [
    ".attention-count",
    [
      /background:\s*var\(--or\)/,
      /color:\s*var\(--on-or\)/,
      /min-width:\s*20px/,
      /height:\s*20px/,
      /border-radius:\s*999px/,
      /font-variant-numeric:\s*tabular-nums/,
    ],
  ],
];

test.each(RULES)("base.css %s", (selector, declarations) => {
  const rule = ruleIn(css, selector);
  for (const declaration of declarations) expect(rule).toMatch(declaration);
});

test("the forced-colors block marks whatever is selected, pressed or current, unlike a focus ring", () => {
  const forced = narrowBlock(css, FORCED);
  for (const state of ['[aria-selected="true"]', '[aria-pressed="true"]', "[aria-current]"])
    expect(forced.slice(0, forced.indexOf("outline: 1px dashed Highlight"))).toContain(state);
});

test("the forced-colors block outlines the count", () => {
  expect(css).toMatch(/\.attention-count\s*\{\s*outline:\s*1px solid CanvasText/);
});

test("the forced-colors block keeps the fold chevron, the fold ring and the accent visible", () => {
  const forced = narrowBlock(css, FORCED);
  expect(ruleIn(forced, "summary:not(.no-caret)::before")).toMatch(/forced-color-adjust:\s*none/);
  expect(ruleIn(forced, "summary:not(.no-caret)::before")).toMatch(
    /background-color:\s*CanvasText/,
  );
  expect(ruleIn(forced, "summary:focus-visible")).toMatch(/outline:\s*2px solid Highlight/);
  expect(ruleIn(forced, ":root")).toMatch(/accent-color:\s*Highlight/);
  expect(css.split(FORCED)).toHaveLength(2);
});

test("the fold chevron and the button colours ease only when motion is allowed", () => {
  const motionSafe = "@media (prefers-reduced-motion: no-preference) {";
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: no-preference\) \{\s*summary::before \{\s*transition:\s*transform 0\.12s var\(--motion-ease-out\);\s*\}\s*\}/,
  );
  expect(css).toMatch(/html\[data-motion="reduce"\] summary::before \{\s*transition:\s*none;\s*\}/);
  expect(ruleIn(narrowBlock(css, motionSafe), ".btn")).toMatch(
    /transition:\s*background-color var\(--motion-fast\) var\(--motion-ease-out\),\s*color var\(--motion-fast\) var\(--motion-ease-out\)/,
  );
  expect(css).toMatch(/html\[data-motion="reduce"\] \.btn \{\s*transition:\s*none;\s*\}/);
});

test("the Back row's padding and the button states follow the sizes they must beat", () => {
  expect(css.indexOf(".page-back > .btn")).toBeGreaterThan(css.indexOf(".btn.sm {"));
  expect(css.indexOf(".page-back > .btn")).toBeGreaterThan(css.indexOf(".btn.txt {"));
  expect(css.indexOf(`${STATE}.go:hover`)).toBeGreaterThan(css.indexOf(".btn.go {"));
});

// ruleIn does not escape `*`, so this selector is matched by hand.
test("base.css .page-head > * spans the grid and may shrink", () => {
  expect(css).toMatch(/\.page-head > \*\s*\{[^}]*grid-column:\s*1 \/ -1[^}]*min-width:\s*0/);
});

test("base.css fills a pressed star", () => {
  expect(css).toMatch(
    /\[aria-pressed="true"\] > \.ico\[data-icon="star"\]\s*\{\s*fill:\s*currentColor;\s*\}/,
  );
});
