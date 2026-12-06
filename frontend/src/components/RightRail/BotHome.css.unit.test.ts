import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "BotHome.css");
const lessonsCss = readCss(import.meta.url, "BotHomeLessons.css");

test("Bot-written text in Home breaks anywhere instead of widening the rail", () => {
  // A card title, question or option with a long path or URL and no spaces would otherwise make
  // the whole Home panel scroll sideways at the rail's narrowest content width (208px).
  expect(ruleIn(css, ".bot-home :is(h3, p, button, li)")).toMatch(/overflow-wrap:\s*anywhere/);
});

test("the card chip and the result line truncate on one line and hold at 240px", () => {
  expect(ruleIn(css, ".bot-home-chip")).toMatch(/max-width:\s*100%/);
  expect(ruleIn(css, ".bot-home-chip .worktree-chip")).toMatch(/max-width:\s*100%/);
  // The name gives way first (a huge shrink weight, as Sessions.css does for a tab's root label),
  // so a short name stays whole beside the PR number and the glyph.
  const name = ruleIn(css, ".bot-home-chip .worktree-chip-name");
  expect(name).toMatch(/flex:\s*0 1000000 auto/);
  expect(name).toMatch(/min-width:\s*0/);
  expect(name).toMatch(/text-overflow:\s*ellipsis/);
  // Below a 300px sidebar (the branch tree's breakpoint) the facts take a line of their own, and the
  // name starts from nothing and grows to its own width at most, so "name · stage" stays one line
  // (a long name truncates beside the stage) and the facts stay whole at 240px.
  expect(css).toMatch(
    /@container not \(min-width: 267px\) \{\s*\.bot-home-chip \.worktree-chip \{[^}]*flex-wrap:\s*wrap;[^}]*\}[^{]*\.bot-home-chip \.worktree-chip-name \{[^}]*flex:\s*1 1 0;[^}]*max-width:\s*max-content;[^}]*\}\s*\.bot-home-chip \.worktree-chip-facts \{[^}]*flex-basis:\s*100%;/,
  );
  // The facts are a row of their own: the text truncates, the glyph keeps its size.
  const facts = ruleIn(css, ".bot-home-chip .worktree-chip-facts");
  expect(facts).toMatch(/display:\s*flex/);
  expect(facts).toMatch(/min-width:\s*0/);
  const factsText = ruleIn(css, ".bot-home-chip-facts-text");
  expect(factsText).toMatch(/min-width:\s*0/);
  expect(factsText).toMatch(/overflow:\s*hidden/);
  expect(factsText).toMatch(/text-overflow:\s*ellipsis/);
  expect(factsText).toMatch(/white-space:\s*nowrap/);
  expect(ruleIn(css, ".bot-home-chip .worktree-chip")).toMatch(/min-width:\s*0/);
  expect(ruleIn(css, ".bot-home-chip .stage-mark")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".bot-home-chip .work-pr-glyph")).toMatch(/flex:\s*none/);
  const result = ruleIn(css, ".bot-home-result");
  expect(result).toMatch(/text-overflow:\s*ellipsis/);
  expect(result).toMatch(/white-space:\s*nowrap/);
  expect(css).toContain(".bot-home-auto,\n.bot-home-result {");
});

test("Started by itself in a Needs you card matches the In progress line", () => {
  // Kanban's `.kanban-needs-item > p` (13px, body colour) would otherwise win on specificity.
  const rule = ruleIn(css, ".kanban-needs-item > p.bot-home-auto");
  expect(rule).toMatch(/font-size:\s*12px/);
  expect(rule).toMatch(/color:\s*var\(--t3\)/);
});

test("the group counts of Needs you and Lessons use the accent", () => {
  // One rule serves both, so the two counts cannot drift apart.
  const rule = ruleIn(
    css,
    '.bot-home-lessons .bot-home-group-count,\n.bot-home-group[data-group="needs"] .bot-home-group-count',
  );
  expect(rule).toMatch(/color:\s*var\(--bot-home-count\)/);
  expect(css).toMatch(/--bot-home-count:\s*var\(--or\)/);
});

test("the Lessons section has the divider the card groups have", () => {
  expect(ruleIn(css, ".bot-home-lessons")).toMatch(/border-bottom:\s*1px solid var\(--hair\)/);
});

test("the lesson cards line up with the Needs you card's left edge", () => {
  expect(ruleIn(lessonsCss, ".bot-home-lesson")).toMatch(/margin:\s*0 0 6px/);
  expect(ruleIn(lessonsCss, ".bot-home-lesson-error")).toMatch(/margin:\s*0 0 6px/);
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
