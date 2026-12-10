/**
 * Every `var(--x)` a stylesheet reads has a definition somewhere: a `--x:` declaration in CSS, or a
 * `--x` string in non-test TypeScript (inline `style` and `setProperty` calls). An undefined name
 * silently falls back to the property's initial value, so a typo such as `--orhi` ships unseen.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; see ../testing/css.ts
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/** Names a library sets at run time; no file here declares them. */
const ALLOWED_PREFIXES = ["--radix-"];

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** TypeScript without its line and block comments; the text of a string or template stays, so a
 * `"--x"` or a `"http://"` is kept whole. A prose mention of `--x` in a comment defines nothing. */
function stripTsComments(text: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    const next = text[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === quote) quote = "";
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else {
      if (c === '"' || c === "'" || c === "`") quote = c;
      out += c;
    }
  }
  return out;
}

/** Every defined name in one file's text: `--x:` in CSS, any `--x` string in TypeScript. A name
 * ending in `-` comes from a template such as `--label-${key}` and stands for a prefix. */
function definitionsIn(rel: string, text: string): string[] {
  const pattern = rel.endsWith(".css") ? /(--[\w-]+)\s*:/g : /(--[\w-]+)/g;
  const source = rel.endsWith(".css") ? stripComments(text) : stripTsComments(text);
  return [...source.matchAll(pattern)].map((m) => m[1] as string);
}

/** Names a stylesheet reads through `var(...)`. */
function usesIn(css: string): string[] {
  return [...stripComments(css).matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1] as string);
}

/** The used names that no definition or allowed prefix covers. */
function undefinedNames(used: readonly string[], defined: ReadonlySet<string>): string[] {
  const prefixes = [...defined].filter((name) => name.endsWith("-"));
  return [...new Set(used)].filter(
    (name) =>
      !defined.has(name) &&
      !prefixes.some((prefix) => name.startsWith(prefix)) &&
      !ALLOWED_PREFIXES.some((prefix) => name.startsWith(prefix)),
  );
}

// A variable, not `import.meta.url` inline: Vite rewrites that exact `new URL(...)` pattern into a
// dev-server URL (../testing/css.ts).
const here = import.meta.url;
const srcDir = fileURLToPath(new URL("../", here)) as string;

/** Every `.css` and every `.ts` or `.tsx` whose name holds no `.test.`, relative to `frontend/src`. */
function sourceFiles(): string[] {
  return (readdirSync(srcDir, { recursive: true }) as string[])
    .map((rel) => rel.replace(/\\/g, "/"))
    .filter(
      (rel) =>
        rel.endsWith(".css") || (/\.tsx?$/.test(rel) && !rel.split("/").pop()?.includes(".test.")),
    );
}

test("every var(--x) in a stylesheet has a definition", () => {
  const defined = new Set<string>();
  const used: { rel: string; name: string }[] = [];
  for (const rel of sourceFiles()) {
    const text = readFileSync(srcDir + rel, "utf-8") as string;
    for (const name of definitionsIn(rel, text)) defined.add(name);
    if (rel.endsWith(".css")) for (const name of usesIn(text)) used.push({ rel, name });
  }
  const missing = new Set(
    undefinedNames(
      used.map((u) => u.name),
      defined,
    ),
  );
  expect(used.filter((u) => missing.has(u.name)).map((u) => `${u.rel}: ${u.name}`)).toEqual([]);
});

test("the scan fails an undefined name and passes a defined, templated or allowed one", () => {
  const defined = new Set(["--or", "--label-"]);
  expect(undefinedNames(usesIn("a { color: var(--orhi); }"), defined)).toEqual(["--orhi"]);
  expect(undefinedNames(usesIn("a { color: var( --or, red); }"), defined)).toEqual([]);
  expect(undefinedNames(usesIn("a { color: var(--label-blue); }"), defined)).toEqual([]);
  expect(undefinedNames(usesIn("a { color: var(--radix-x); }"), defined)).toEqual([]);
  expect(undefinedNames(usesIn("/* var(--ghost) */ a { color: var(--or); }"), defined)).toEqual([]);
  expect(definitionsIn("a.css", "a { --w: 1px; }")).toEqual(["--w"]);
  // A name only a TypeScript comment mentions is not defined; one in a string beside a comment marker is.
  expect(definitionsIn("a.ts", "// sets --ghost\n/* --ghost2 */ const a = 1;")).toEqual([]);
  expect(definitionsIn("a.ts", 'const u = "http://x"; const s = "--kept"; // --gone')).toEqual([
    "--kept",
  ]);
  expect(definitionsIn("a.tsx", 'const s = { "--w": 1, "--label-": 2 };')).toEqual([
    "--w",
    "--label-",
  ]);
});
