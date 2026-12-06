import { expect, test } from "vitest";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "BranchTree.css");
const railCss = readCss(import.meta.url, "RightRail.css");
const NARROW = "@container not (min-width: 267px)";

test("the query is the sidebar's 300px less what .right-rail takes: 16px padding twice and a 1px border", () => {
  const rail = ruleIn(railCss, ".right-rail");
  expect(rail).toMatch(/padding:\s*16px/);
  expect(rail).toMatch(/border-left:\s*1px/);
  expect(300 - 2 * 16 - 1).toBe(267);
  expect(css).toContain(NARROW);
});

test("a row is one grid: elbow, mark, name, here, facts, who", () => {
  const rule = ruleIn(css, ".work-tree-row");
  expect(rule).toMatch(/display:\s*grid/);
  // On one line the facts keep their width and the name gives way.
  expect(rule).toMatch(
    /grid-template-columns:\s*10px 14px minmax\(0, max-content\) auto minmax\(max-content, 1fr\) auto/,
  );
  expect(rule).toMatch(/grid-template-areas:\s*"elbow mark name here facts who"/);
  expect(rule).toMatch(/column-gap:\s*6px/);
  expect(rule).toMatch(/min-height:\s*26px/);
  expect(ruleIn(css, '.work-tree-row[data-depth="1"]')).toMatch(/padding-left:\s*22px/);
});

test("the name and the facts truncate; the face and the chat glyph never shrink", () => {
  for (const sel of [".work-tree-name", ".work-tree-facts"]) {
    const rule = ruleIn(css, sel);
    expect(rule).toMatch(/overflow:\s*hidden/);
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/min-width:\s*0/);
  }
  expect(ruleIn(css, ".work-tree-who")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".work-tree-who")).toMatch(/grid-area:\s*who/);
});

test("the facts sit right-aligned in mono 11px on one line, the stage word hidden", () => {
  const facts = ruleIn(css, ".work-tree-facts");
  expect(facts).toMatch(/grid-area:\s*facts/);
  expect(facts).toMatch(/text-align:\s*right/);
  expect(facts).toMatch(/font-family:\s*var\(--font-mono\)/);
  expect(facts).toMatch(/font-size:\s*11px/);
  expect(ruleIn(css, ".work-tree-stage")).toMatch(/display:\s*none/);
});

test("below 300px of sidebar the facts drop to a second line led by the stage word", () => {
  const block = narrowBlock(css, NARROW);
  expect(block).toMatch(
    /grid-template-areas:\s*"elbow mark name here \. who"\s*"\. \. facts facts facts facts"/,
  );
  expect(block).toMatch(/\.work-tree-facts\s*\{[^}]*text-align:\s*left/);
  expect(block).toMatch(/\.work-tree-stage\s*\{[^}]*display:\s*inline/);
  expect(block).toMatch(/\.work-tree-stage\s*\{[^}]*font-family:\s*var\(--font-sans\)/);
  expect(block).toMatch(/\.work-tree-stage\s*\{[^}]*font-size:\s*12px/);
  // The facts span several columns there, so they truncate instead of widening the row.
  expect(block).toMatch(
    /grid-template-columns:\s*10px 14px minmax\(0, max-content\) auto minmax\(0, 1fr\) auto/,
  );
});

test("the mark cell is 14px wide and centred; the facts contain their screen-reader words", () => {
  const mark = ruleIn(css, ".work-tree-mark");
  expect(mark).toMatch(/justify-content:\s*center/);
  expect(ruleIn(css, ".work-tree-facts")).toMatch(/position:\s*relative/);
  expect(ruleIn(css, ".work-tree-chat")).toMatch(/display:\s*inline-flex/);
});

test("the here pill takes the accent and its own ink at 10.5px and 600", () => {
  const rule = ruleIn(css, ".work-tree-here");
  expect(rule).toMatch(/background:\s*var\(--or\)/);
  expect(rule).toMatch(/color:\s*var\(--on-or\)/);
  expect(rule).toMatch(/font-size:\s*10\.5px/);
  expect(rule).toMatch(/font-weight:\s*600/);
});

test("the mark and the elbow never shrink or wrap", () => {
  expect(ruleIn(css, ".work-tree-row .stage-mark")).toMatch(/white-space:\s*nowrap/);
  expect(ruleIn(css, ".work-tree-elbow")).toMatch(/grid-area:\s*elbow/);
});

test("no colour literal, no hue word in a colour declaration, no chip class", () => {
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  expect(css).not.toMatch(/\bchip\b/);
  const hue =
    /(?:color|background|border[\w-]*|outline[\w-]*)\s*:[^;{}]*var\(--[\w-]*(?:green|red|blue|amber|yellow|orange|purple|pink|teal|cyan|gray|grey)[\w-]*\)/i;
  expect(css).not.toMatch(hue);
});
