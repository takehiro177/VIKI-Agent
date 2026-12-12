import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the 240px rules are pinned by their source.
const css = readCss(import.meta.url, "Explorer.css");

test("the view switch is a four-column grid sized by its labels, which truncate only when they must", () => {
  // Equal 1fr columns cut "This chat" at 240px; auto columns give each label the room it needs.
  expect(ruleIn(css, ".explorer-switch")).toMatch(
    /grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*auto\)\)/,
  );
  const seg = ruleIn(css, ".explorer-seg");
  expect(seg).toMatch(/text-overflow:\s*ellipsis/);
  expect(seg).toMatch(/white-space:\s*nowrap/);
  expect(seg).toMatch(/min-width:\s*0/);
});

test("a view that does not apply is dimmed, never `disabled`, so its reason can show", () => {
  expect(css).toMatch(/\.explorer-seg\[aria-disabled="true"\]\s*\{[^}]*opacity/);
  expect(css).not.toMatch(/\.explorer-seg:disabled/);
});

test("a dimmed view stays readable (opacity .6 or more) and its reason line is muted", () => {
  const dimmed = css.match(/\.explorer-seg\[aria-disabled="true"\]\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(Number(dimmed.match(/opacity:\s*([\d.]+)/)?.[1])).toBeGreaterThanOrEqual(0.6);
  expect(ruleIn(css, ".explorer-reason")).toMatch(/color:\s*var\(--t3\)/);
});

test("in a narrow container the main checkout's note drops its branch and keeps its count", () => {
  const block = css.slice(css.indexOf("@container (max-width: 266px)"));
  expect(block).toMatch(/\.explorer-branch\s*\{[^}]*display:\s*none/);
});

test("the caption wraps to two lines and cuts there, not mid-word on one line", () => {
  const caption = ruleIn(css, ".explorer-caption");
  expect(caption).toMatch(/-webkit-line-clamp:\s*2/);
  expect(caption).toMatch(/overflow-wrap:\s*anywhere/);
  expect(caption).not.toMatch(/white-space:\s*nowrap/);
});

test("a row is a five-column grid with a 26px floor and an indent of 6px plus 12px a level", () => {
  const row = ruleIn(css, ".explorer-row");
  expect(row).toMatch(/grid-template-columns:\s*13px minmax\(0,\s*1fr\) auto auto auto/);
  expect(row).toMatch(/min-height:\s*26px/);
  expect(row).toMatch(/padding:[^;]*calc\(6px \+ 12px \* var\(--explorer-depth,\s*0\)\)/);
});

test("the name truncates; the note, mark and letter never wrap or shrink under it", () => {
  const name = ruleIn(css, ".explorer-name");
  expect(name).toMatch(/min-width:\s*0/);
  expect(name).toMatch(/text-overflow:\s*ellipsis/);
  expect(name).toMatch(/white-space:\s*nowrap/);
  const note = ruleIn(css, ".explorer-note");
  expect(note).toMatch(/max-width:\s*96px/);
  expect(note).toMatch(/white-space:\s*nowrap/);
  expect(ruleIn(css, ".explorer-letter")).toMatch(/white-space:\s*nowrap/);
  expect(ruleIn(css, ".explorer-read")).toMatch(/display:\s*inline-block/);
});

test("in a container of 266px or less the note narrows to 64px", () => {
  const block = css.slice(css.indexOf("@container (max-width: 266px)"));
  expect(block).toMatch(/\.explorer-note\s*\{[^}]*max-width:\s*64px/);
});

test("a row's focus ring sits inside the row, where the panel's clip cannot cut its sides", () => {
  expect(css).toMatch(/button\.explorer-row:focus-visible\s*\{\s*outline-offset:\s*-2px;\s*\}/);
});

test("no colour literal and no hue word in a colour declaration", () => {
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  expect(css).not.toMatch(
    /(?:color|background|border(?:-color)?|outline(?:-color)?|fill|stroke)\s*:[^;]*\b(?:red|green|blue|orange|purple|yellow|pink|slate)\b/i,
  );
  expect(css).not.toMatch(/--accent-/);
});

test("no class of the right rail's frozen `chip` is used", () => {
  expect(css).not.toMatch(/\.chip\b/);
});
