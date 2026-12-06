import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "BotHome.css");

test("Bot-written text in Home breaks anywhere instead of widening the rail", () => {
  // A card title, question or option with a long path or URL and no spaces would otherwise make
  // the whole Home panel scroll sideways at the rail's narrowest content width (208px).
  expect(ruleIn(css, ".bot-home :is(h3, p, button, li)")).toMatch(/overflow-wrap:\s*anywhere/);
});

test("the card chip and the result line truncate on one line and hold at 240px", () => {
  expect(ruleIn(css, ".bot-home-chip")).toMatch(/max-width:\s*100%/);
  expect(ruleIn(css, ".bot-home-chip .worktree-chip")).toMatch(/max-width:\s*100%/);
  // One rule serves both, so the name and the facts truncate the same way.
  expect(css).toContain(
    ".bot-home-chip .worktree-chip-name,\n.bot-home-chip .worktree-chip-facts {",
  );
  for (const part of [".worktree-chip-facts"]) {
    const rule = ruleIn(css, `.bot-home-chip ${part}`);
    expect(rule).toMatch(/overflow:\s*hidden/);
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).toMatch(/white-space:\s*nowrap/);
  }
  expect(ruleIn(css, ".bot-home-chip .stage-mark")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".bot-home-chip .work-pr-glyph")).toMatch(/flex:\s*none/);
  const result = ruleIn(css, ".bot-home-result");
  expect(result).toMatch(/text-overflow:\s*ellipsis/);
  expect(result).toMatch(/white-space:\s*nowrap/);
  expect(css).toContain(".bot-home-auto,\n.bot-home-result {");
});

test("the extra lines wrap under the title without growing a plain row", () => {
  expect(ruleIn(css, ".bot-home-row")).toMatch(/flex-wrap:\s*wrap/);
  expect(ruleIn(css, ".bot-home-row")).toMatch(/min-height:\s*32px/);
  expect(ruleIn(css, ".bot-home-row-extra")).toMatch(/flex:\s*0 0 100%/);
});

test("the card chip names no hue and the right rail never uses the class chip", () => {
  expect(css).not.toMatch(/color:\s*var\(--accent-/);
  expect(css).not.toMatch(/(^|[\s,])\.chip(\s|,|\{|:)/m);
});
