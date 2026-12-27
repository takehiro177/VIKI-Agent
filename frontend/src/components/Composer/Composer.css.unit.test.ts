/**
 * The composer at S (below 800px), pinned against the source: jsdom applies no CSS from
 * stylesheets and lays nothing out, so no render test can catch a pill whose contents overflow
 * it. What the composer LOSES at S is checked here; that it still fits, and that the Stop pill
 * and the model chip stay inside it, is measured in real Edge by e2e/scenarios/shell/narrow-layout.test.ts and
 * e2e/scenarios/shell/narrow-app.test.ts.
 */
import { expect, test } from "vitest";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";

const composer = readCss(import.meta.url, "Composer.css");
const chip = readCss(import.meta.url, "ModelChip.css");
const excerpts = readCss(import.meta.url, "ExcerptChips.css");

test("the pill keeps the same text floor and padding when it drops its decoration at S", () => {
  const narrow = narrowBlock(composer);
  // The plus mark and the mic are aria-hidden in Composer.tsx and do nothing when clicked; they
  // are the only things in the pill that can go without taking a control with them.
  expect(narrow).toMatch(/\.composer-icon,\s*\.composer-mic\s*\{\s*display:\s*none/);
  expect(ruleIn(composer, ".composer-box")).toMatch(/min-width:\s*min\(120px, 100%\)/);
  expect(ruleIn(composer, ".composer")).toMatch(/padding:\s*0 8px 0 12px/);
  expect(narrow).not.toMatch(/\.composer(-box)?\s*\{/);
});

test("at S the Stop pill drops the Esc hint, not the Stop button", () => {
  const narrow = narrowBlock(composer);
  expect(narrow).toMatch(/\.composer-stop \.kbd\s*\{\s*display:\s*none/);
  // Nothing hides the pill itself, and Esc goes on working: the hint was a reminder, not the key.
  expect(narrow).not.toMatch(/\.composer-stop\s*\{[^}]*display:\s*none/);
  expect(narrow).not.toMatch(/\.composer-submit\s*\{[^}]*display:\s*none/);
});

test("at S the model chip truncates at 110px and keeps its whole label", () => {
  const narrow = narrowBlock(chip);
  expect(ruleIn(narrow, ".model-chip")).toMatch(/max-width:\s*110px/);
  const rule = ruleIn(chip, ".model-chip");
  expect(rule).toMatch(/text-overflow:\s*ellipsis/);
  expect(rule).toMatch(/overflow:\s*hidden/);
  // The ellipsis is the browser's, drawn over the same text node: nothing here shortens the
  // string, so the button's accessible name is still the model's full label.
  expect(narrow).not.toMatch(/content:/);
});

test("a message box of 300px or less caps the model chip at 80px, so the context ring fits", () => {
  // A 400px window at font scale 1.5 is a 267px message box whose controls get a second row of
  // 213px: the MCP chip, the model chip at 110px and Send leave about 21px, and the context ring
  // with its gap takes 26 (e2e/scenarios/shell/narrow-app.test.ts measures Send inside the pill).
  const narrowest = narrowBlock(chip, "@container conversation (max-width: 300px)");
  expect(ruleIn(narrowest, ".model-chip")).toMatch(/max-width:\s*80px/);
  // The S block's 110px comes first in the file: at equal weight the later rule is the one applied.
  expect(chip.indexOf("@container conversation (max-width: 300px)")).toBeGreaterThan(
    chip.indexOf("max-width: 110px"),
  );
});

test("the design's own pill metrics are untouched above 800px", () => {
  expect(ruleIn(composer, ".composer")).toMatch(/max-width:\s*760px/);
  expect(ruleIn(composer, ".composer")).toMatch(/min-height:\s*56px/);
  expect(ruleIn(composer, ".composer")).toMatch(/padding:\s*0 8px 0 12px/);
  expect(ruleIn(chip, ".model-chip")).toMatch(/white-space:\s*nowrap/);
});

test("excerpt refs wrap without clipping and diagnostics stay within their card", () => {
  const label = ruleIn(excerpts, ".excerpt-chip-label");
  expect(label).toMatch(/overflow-wrap:\s*anywhere/);
  expect(label).not.toMatch(/white-space:\s*nowrap|overflow:\s*hidden/);
  expect(ruleIn(excerpts, ".excerpt-chip-details")).toMatch(/min-width:\s*0/);
  expect(ruleIn(excerpts, ".excerpt-chip-diagnostics dd")).toMatch(/overflow-wrap:\s*anywhere/);
});
