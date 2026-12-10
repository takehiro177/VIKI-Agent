// @vitest-environment node
/**
 * Ratchet for the global fold marker in `base.css` (`summary::before`): no other stylesheet
 * restyles a `<summary>`'s marker, and no `<summary>` carries a second icon of its own unless it
 * opts out with `no-caret`. Same file walk as `tokens.unit.test.ts`.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; see ../testing/css.ts
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const here = import.meta.url;
const srcDir = fileURLToPath(new URL("../", here)) as string;

/** Every `.css` and every non-test `.tsx` under `frontend/src`, as `/`-separated relative paths. */
const files = (readdirSync(srcDir, { recursive: true }) as string[])
  .map((rel) => rel.replace(/\\/g, "/"))
  .filter((rel) => rel.endsWith(".css") || (rel.endsWith(".tsx") && !rel.includes(".test.")));

/** Each place a stylesheet restyles a summary's marker, as `"selector"` strings: a `list-style`
 * declaration, or a `::marker`, `::-webkit-details-marker`, `::before` or `::after` pseudo, on a
 * selector that ends in `summary` (a pseudo-class after it, such as `:hover`, still counts). */
function markerRestyles(css: string): string[] {
  const hits: string[] = [];
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, list = "", body = ""] of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const raw of list.split(",")) {
      const selector = raw.trim().replace(/\s+/g, " ");
      const onSummary = /\bsummary(?::[\w-]+(?:\([^)]*\))?)*$/.test(selector);
      const pseudo =
        /\bsummary(?::[\w-]+(?:\([^)]*\))?)*::(?:marker|-webkit-details-marker|before|after)$/;
      if ((onSummary && /\blist-style/.test(body)) || pseudo.test(selector)) hits.push(selector);
    }
  }
  return hits;
}

/** The `<summary>` elements that hold an `<Icon` or `<svg` and do not carry `no-caret`. */
function doubleCarets(tsx: string): string[] {
  return [...tsx.matchAll(/<summary\b[\s\S]*?<\/summary>/g)]
    .map((match) => match[0])
    .filter((span) => /<Icon\b|<svg\b/.test(span) && !/\bno-caret\b/.test(span));
}

test("no stylesheet but base.css restyles a summary's marker", () => {
  const failures: string[] = [];
  for (const rel of files) {
    if (!rel.endsWith(".css") || rel === "styles/base.css") continue;
    for (const selector of markerRestyles(readFileSync(srcDir + rel, "utf-8") as string)) {
      failures.push(`${rel}: ${selector}`);
    }
  }
  expect(failures).toEqual([]);
});

test("no summary carries its own icon unless it opts out with no-caret", () => {
  const failures: string[] = [];
  for (const rel of files) {
    if (!rel.endsWith(".tsx")) continue;
    for (const span of doubleCarets(readFileSync(srcDir + rel, "utf-8") as string)) {
      failures.push(`${rel}: ${span.slice(0, 60)}`);
    }
  }
  expect(failures).toEqual([]);
});

test("the stylesheet rule flags each planted marker restyle and passes the plain ones", () => {
  expect(markerRestyles(".a > summary { list-style: none; }")).toEqual([".a > summary"]);
  expect(markerRestyles(".a summary:hover { list-style-type: disc; }")).toEqual([
    ".a summary:hover",
  ]);
  expect(markerRestyles("summary::marker { color: red; }")).toEqual(["summary::marker"]);
  expect(markerRestyles(".a summary::-webkit-details-marker { display: none; }")).toEqual([
    ".a summary::-webkit-details-marker",
  ]);
  expect(markerRestyles(".a > summary::before { content: ''; }")).toEqual([".a > summary::before"]);
  expect(markerRestyles(".a > summary::after { content: ''; }")).toEqual([".a > summary::after"]);
  expect(markerRestyles("/* summary { list-style: none; } */ .a { list-style: none; }")).toEqual(
    [],
  );
  expect(markerRestyles(".a > summary { cursor: pointer; } .a li::marker { color: red; }")).toEqual(
    [],
  );
});

test("the summary rule flags a planted icon and passes a no-caret one", () => {
  expect(doubleCarets('<summary><Icon name="chevron" />Title</summary>')).toHaveLength(1);
  expect(doubleCarets('<summary>\n  <svg className="ico" />Title</summary>')).toHaveLength(1);
  expect(doubleCarets('<summary className="no-caret"><Icon name="x" />T</summary>')).toEqual([]);
  expect(doubleCarets("<summary>Title</summary><Icon name='x' />")).toEqual([]);
});
