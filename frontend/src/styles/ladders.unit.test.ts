// @vitest-environment node
/**
 * Ratchet: every stylesheet keeps to the space, type, weight, radius, easing and label ladders
 * written down in tokens.css. A value off a ladder is a named exception in ALLOWED or a failure.
 * The allowlist only shrinks: an entry that no longer occurs fails.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; see ../testing/css.ts
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

// Read through Node's fs, as breakpoints.unit.test.ts does: `?raw` yields empty `.css` strings.
const here = import.meta.url;
const ROOT = fileURLToPath(new URL("../", here)) as string;
const SHEETS: Record<string, string> = Object.fromEntries(
  (readdirSync(ROOT, { recursive: true }) as string[])
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".css"))
    .map((file) => [file, readFileSync(ROOT + file, "utf-8") as string]),
);
const PATHS = Object.keys(SHEETS).sort();

const TYPE = [11, 12, 13, 14, 16, 18, 20, 24];
const RADIUS = [0, 4, 6, 8, 12, 999];
const WEIGHTS = ["400", "500", "normal", "inherit"];

/** Where 600 is the one heavier weight: a page title and the chat's markdown headings. */
const WEIGHT_600 = [
  { file: "styles/base.css", selector: ".page-title" },
  { file: "Settings/Settings.css", selector: ".settings-page-title" },
  { file: "Conversation/Conversation.css", selector: ".md h1, .md h2, .md h3, .md h4" },
  { file: "Conversation/Conversation.css", selector: ".md strong" },
];
/** The only sheet that carries 700 (syntax highlighting). */
const WEIGHT_700 = "Workbench/codemirror.css";

type Allowed = { file: string; selector: string; prop: string; value: string; reason: string };

const ALLOWED: Allowed[] = [
  {
    file: "Sessions/Sessions.css",
    selector: ".session-tab-dirty",
    prop: "font-size",
    value: "8px",
    reason: "the unsaved mark is a dot glyph sized by font-size (icon art), not text",
  },
  {
    file: "LeftRail/StateMark.css",
    selector: ".state-mark-dot",
    prop: "margin",
    value: "0 3.5px",
    reason: "centres the 7px working dot in the 14px slot",
  },
  {
    file: "AgentMark/AgentMark.css",
    selector: ".mark-tile",
    prop: "font-size",
    value: "10px",
    reason: "a letter inside a 16px agent icon tile",
  },
  {
    file: "AgentMark/AgentMark.css",
    selector: ".mark-tile",
    prop: "font-weight",
    value: "600",
    reason: "a letter inside a 16px agent icon tile",
  },
  {
    file: "AgentMark/AgentMark.css",
    selector: '.mark-tile[data-size="14"]',
    prop: "font-size",
    value: "9px",
    reason: "a letter inside a 14px agent icon tile",
  },
  {
    file: "TopBar/TopBar.css",
    selector: ".wordmark",
    prop: "font-size",
    value: "17px",
    reason: "the brand slot's lettering",
  },
  {
    file: "TopBar/TopBar.css",
    selector: ".wordmark",
    prop: "font-weight",
    value: "600",
    reason: "the brand slot's lettering",
  },
  {
    file: "TopBar/TopBar.css",
    selector: ".wordmark",
    prop: "letter-spacing",
    value: "0.18em",
    reason: "the brand slot's lettering",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".md",
    prop: "font-size",
    value: "15px",
    reason: "chat reading size",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".user-turn, .outgoing-text",
    prop: "font-size",
    value: "15px",
    reason: "chat reading size",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".md h4",
    prop: "font-size",
    value: "15px",
    reason: "chat reading size",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".md-inline-code",
    prop: "font-size",
    value: "0.9em",
    reason: "inline code sizes against its text",
  },
  {
    file: "Avatar/Avatar.css",
    selector: '.avatar[data-shape="rounded"]',
    prop: "border-radius",
    value: "25%",
    reason: "the rounded avatar's corner scales with its size",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".routing-tools",
    prop: "margin-left",
    value: "calc(18px + 8px)",
    reason: "clears the 18px face plus the row's 8px gap",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".routing-meta",
    prop: "margin-left",
    value: "calc(18px + 8px)",
    reason: "clears the 18px face plus the row's 8px gap",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".routing-summary",
    prop: "margin-left",
    value: "calc(18px + 8px)",
    reason: "clears the 18px face plus the row's 8px gap",
  },
  {
    file: "Conversation/Conversation.css",
    selector: ".routing-summary-toggle",
    prop: "margin",
    value: "4px 0 0 calc(18px + 8px)",
    reason: "clears the 18px face plus the row's 8px gap",
  },
  {
    file: "Composer/Composer.css",
    selector: ".composer-box",
    prop: "padding",
    value: "15px 0",
    reason:
      "centres the 24px line in the 54px single-line box (Composer.tsx) inside the frozen 56px composer",
  },
];

type Rule = { selector: string; decls: { prop: string; value: string }[] };

const norm = (text: string) => text.replace(/\s+/g, " ").trim();
const inFile = (path: string, file: string) => path === file || path.endsWith(`/${file}`);

/** The style rules of a stylesheet, nested at-rules flattened. A quote or a parenthesis (a
 * `url(data:...;...)`) never ends a declaration. */
function rulesOf(css: string): Rule[] {
  const out: Rule[] = [];
  const stack: Rule[] = [];
  let buf = "";
  let depth = 0;
  let quote = "";
  const decl = () => {
    const at = buf.indexOf(":");
    const open = stack[stack.length - 1];
    if (open && at > 0) {
      const value = norm(buf.slice(at + 1).replace(/!important/i, ""));
      open.decls.push({ prop: buf.slice(0, at).trim().toLowerCase(), value });
    }
    buf = "";
  };
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
    } else if (depth === 0 && ch === "{") {
      const rule = { selector: norm(buf), decls: [] };
      out.push(rule);
      stack.push(rule);
      buf = "";
      continue;
    } else if (depth === 0 && (ch === ";" || ch === "}")) {
      decl();
      if (ch === "}") stack.pop();
      continue;
    }
    buf += ch;
  }
  return out;
}

const pxOf = (value: string) => [...value.matchAll(/(-?\d*\.?\d+)px/g)].map((m) => Number(m[1]));
const tokensOf = (value: string) => {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of `${value} `) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && (ch === " " || ch === "/")) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  return out;
};

const SPACE_PROP = /^(padding|margin|inset)(-[a-z-]+)?$|^(row-|column-)?gap$/;
/** A space value is off the ladder for a px number off 0, 1, 2, 6 or a multiple of 4, or for any rem/em number. */
const offSpace = (value: string) =>
  /(?:^|[^\w.-])-?\d*\.?\d+r?em\b/.test(value) ||
  pxOf(value).some((n) => ![0, 1, 2, 6].includes(Math.abs(n)) && n % 4 !== 0);
/** The custom properties a sheet's space properties read through `var(--x)`, resolved one level:
 * the `--x` declaration in the same sheet is then held to the space ladder. */
const spaceVarsOf = (rules: Rule[]) =>
  new Set(
    rules.flatMap((r) =>
      r.decls
        .filter((d) => SPACE_PROP.test(d.prop))
        .flatMap((d) => [...d.value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1] ?? "")),
    ),
  );

/** The reasons a declaration is off its ladder (empty when it is on one). */
function problem(
  path: string,
  rule: Rule,
  prop: string,
  value: string,
  spaceVars: Set<string>,
): boolean {
  if (SPACE_PROP.test(prop)) return offSpace(value);
  if (prop.startsWith("--")) return spaceVars.has(prop) && offSpace(value);
  if (prop === "transition-property" || prop === "transition-duration") {
    // Alone, it runs on the implicit `ease`; the shorthand or the timing function names the easing.
    return (
      value !== "none" &&
      !rule.decls.some((d) => d.prop === "transition" || d.prop === "transition-timing-function")
    );
  }
  if (prop === "font-size") {
    if (/^(inherit|var\(|clamp\(|calc\()/.test(value)) return false;
    const m = /^(-?\d*\.?\d+)px$/.exec(value);
    if (!m) return true; // %, rem, em, a keyword or any other unit: only an ALLOWED entry stands
    const n = Number(m[1]);
    return !(TYPE.includes(n) || (n > 24 && n % 4 === 0));
  }
  if (prop === "font-weight") {
    if (WEIGHTS.includes(value) || value.startsWith("var(")) return false;
    if (value === "600")
      return !WEIGHT_600.some((w) => inFile(path, w.file) && w.selector === rule.selector);
    return !(value === "700" && inFile(path, WEIGHT_700));
  }
  if (/^border(-[a-z]+)*-radius$/.test(prop)) {
    const dot = rule.decls.some(
      (d) =>
        /^(width|height)$/.test(d.prop) &&
        /^\d*\.?\d+px$/.test(d.value) &&
        parseFloat(d.value) <= 8,
    );
    return tokensOf(value).some((t) => {
      if (t === "inherit" || t === "50%" || /^(var|calc)\(/.test(t)) return false;
      const n = /^(-?\d*\.?\d+)(px)?$/.exec(t);
      if (!n || (!n[2] && Number(n[1]) !== 0)) return true;
      return !(RADIUS.includes(Number(n[1])) || (dot && [1, 2].includes(Number(n[1]))));
    });
  }
  if (prop === "transition" || prop === "transition-timing-function") {
    if (value === "none") return false;
    let depth = 0;
    const items = [""];
    for (const ch of value) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) items.push("");
      else items[items.length - 1] += ch;
    }
    return items.some(
      (item) =>
        !item.includes("var(--motion-ease-out)") ||
        /\b(ease|linear|cubic-bezier|steps)/.test(item.replace(/var\([^)]*\)/g, "")),
    );
  }
  if (prop === "text-transform") return value === "uppercase";
  if (prop === "letter-spacing")
    return /^\+?\d*\.?\d+[a-z%]*$/i.test(value) && parseFloat(value) > 0;
  return false;
}

const same = (a: Allowed, path: string, s: string, prop: string, value: string) =>
  inFile(path, a.file) && a.selector === s && a.prop === prop && a.value === value;

/** "path [selector] prop: value" for each declaration off a ladder and not allowed. */
function offLadder(path: string, css: string, allowed: Allowed[] = ALLOWED): string[] {
  const rules = rulesOf(css);
  const spaceVars = spaceVarsOf(rules);
  return rules.flatMap((rule) =>
    rule.decls
      .filter((d) => problem(path, rule, d.prop, d.value, spaceVars))
      .filter((d) => !allowed.some((a) => same(a, path, rule.selector, d.prop, d.value)))
      .map((d) => `${path} [${rule.selector}] ${d.prop}: ${d.value}`),
  );
}

test.each(PATHS)("%s keeps to the ladders", (path) => {
  expect(offLadder(path, SHEETS[path] ?? "")).toEqual([]);
});

test("every allowlist entry still occurs", () => {
  const seen = (prop: string, ok: (path: string, rule: Rule, value: string) => boolean) =>
    PATHS.some((p) =>
      rulesOf(SHEETS[p] ?? "").some((r) =>
        r.decls.some((d) => d.prop === prop && ok(p, r, d.value)),
      ),
    );
  const stale = [
    ...ALLOWED.filter((a) => !seen(a.prop, (p, r, v) => same(a, p, r.selector, a.prop, v))).map(
      (a) => `${a.file} [${a.selector}] ${a.prop}: ${a.value}`,
    ),
    ...WEIGHT_600.filter(
      (w) =>
        !seen(
          "font-weight",
          (p, r, v) => inFile(p, w.file) && r.selector === w.selector && v === "600",
        ),
    ).map((w) => `${w.file} [${w.selector}] font-weight: 600`),
    ...(seen("font-weight", (p, _r, v) => inFile(p, WEIGHT_700) && v === "700")
      ? []
      : [`${WEIGHT_700} font-weight: 700`]),
  ];
  expect(stale).toEqual([]);
});

test("the ratchet flags an off-ladder value and passes an on-ladder one", () => {
  const bad = (css: string, path = "components/X/X.css") => offLadder(path, css, []);
  const rule = (decl: string) => `.a { ${decl} }`;
  // space: 0, 1, 2, 6 and multiples of 4, inside calc() too
  expect(bad(rule("padding: 0 6px 4px 1px; margin: -8px; gap: 2px 24px;"))).toEqual([]);
  expect(bad(rule("margin-left: calc(12px + 16px + 6px);"))).toEqual([]);
  expect(bad(rule("padding: 5px;"))).toEqual(["components/X/X.css [.a] padding: 5px"]);
  expect(bad(rule("margin-inline: 0 3.5px;"))).toHaveLength(1);
  expect(bad(rule("gap: calc(100% - 10px);"))).toHaveLength(1);
  expect(bad(rule("inset: 3px;"))).toHaveLength(1);
  // space: a rem or em number fails whatever it multiplies
  expect(bad(rule("padding: 0 4px;")).concat(bad(rule("gap: 0;")))).toEqual([]);
  for (const v of ["padding: 1rem", "margin: 0 0.5em", "gap: calc(1em + 4px)", "inset: -0.25rem"]) {
    expect(bad(rule(`${v};`))).toHaveLength(1);
  }
  // space through a custom property: its declaration in the same sheet is held to the ladder
  expect(bad(".a { --g: 44px; padding-right: var(--g); }")).toEqual([]);
  expect(bad(".a { --g: 42px; } .b { padding-right: var(--g); right: var(--g); }")).toEqual([
    "components/X/X.css [.a] --g: 42px",
  ]);
  expect(bad(".a { --g: 42px; } .b { margin: 0 var(--g, 0); }")).toHaveLength(1);
  expect(bad(".a { --g: 42px; } .b { right: var(--g); }")).toEqual([]);
  expect(bad(".a { --g: 1rem; gap: calc(var(--g) * 2); }")).toEqual([
    "components/X/X.css [.a] --g: 1rem",
  ]);
  expect(bad(".a { --g: 42px; z-index: 1; width: var(--g); }")).toEqual([]);
  // type
  expect(bad(rule("font-size: 11px;")).concat(bad(rule("font-size: 28px;")))).toEqual([]);
  expect(bad(rule("font-size: var(--x, 10px);")).concat(bad(rule("font-size: inherit;")))).toEqual(
    [],
  );
  expect(bad(rule("font-size: clamp(20px, 8cqi, 76px);"))).toEqual([]);
  for (const v of ["12.5px", "26px", "0.85rem", "0.9em", "10px", "90%", "small", "larger", "1.2"]) {
    expect(bad(rule(`font-size: ${v};`))).toHaveLength(1);
  }
  // weight
  expect(bad(rule("font-weight: 400;")).concat(bad(rule("font-weight: normal;")))).toEqual([]);
  expect(bad(rule("font-weight: 600;"))).toHaveLength(1);
  expect(bad(rule("font-weight: 700;"))).toHaveLength(1);
  expect(bad(".page-title { font-weight: 600; }", "styles/base.css")).toEqual([]);
  expect(bad(".page-title { font-weight: 600; }", "styles/app.css")).toHaveLength(1);
  expect(
    bad(".md strong { font-weight: 600; }", "components/Conversation/Conversation.css"),
  ).toEqual([]);
  expect(bad(rule("font-weight: 700;"), "components/Workbench/codemirror.css")).toEqual([]);
  // radius
  expect(bad(rule("border-radius: 8px 8px 0 0;")).concat(bad(rule("border-radius: 50%;")))).toEqual(
    [],
  );
  expect(bad(rule("border-radius: 999px; border-top-left-radius: calc(var(--r) * 2);"))).toEqual(
    [],
  );
  for (const v of ["3px", "5px", "10px", "0 0 4px 3px", "25%"]) {
    expect(bad(rule(`border-radius: ${v};`))).toHaveLength(1);
  }
  expect(bad(rule("border-radius: 2px;"))).toHaveLength(1);
  expect(bad(rule("width: 6px; height: 6px; border-radius: 2px;"))).toEqual([]);
  expect(bad(rule("width: 12px; border-radius: 2px;"))).toHaveLength(1);
  // easing: only var(--motion-ease-out) and no keyword; animations are not checked
  expect(bad(rule("transition: opacity var(--motion-fast) var(--motion-ease-out);"))).toEqual([]);
  expect(bad(rule("transition: none; animation: a 1s ease infinite;"))).toEqual([]);
  expect(bad(rule("transition-timing-function: var(--motion-ease-out);"))).toEqual([]);
  for (const v of [
    "opacity 1s ease",
    "opacity 1s linear",
    "color var(--motion-fast) var(--motion-ease)",
  ]) {
    expect(bad(rule(`transition: ${v};`))).toHaveLength(1);
  }
  expect(bad(rule("transition: a 1s var(--motion-ease-out), b 1s ease-in;"))).toHaveLength(1);
  expect(
    bad(rule("transition: color 0.12s, background 0.12s var(--motion-ease-out);")),
  ).toHaveLength(1);
  expect(
    bad(rule("transition: a 1s var(--motion-ease-out), b 1s var(--motion-ease-out);")),
  ).toEqual([]);
  expect(bad(rule("transition-timing-function: cubic-bezier(0, 0, 1, 1);"))).toHaveLength(1);
  // a longhand without the shorthand or a timing function runs on the implicit `ease`
  expect(bad(rule("transition-property: opacity; transition-duration: 1s;"))).toHaveLength(2);
  expect(bad(rule("transition-duration: var(--motion-fast);"))).toHaveLength(1);
  expect(
    bad(
      rule(
        "transition-property: opacity; transition-duration: 1s; transition-timing-function: var(--motion-ease-out);",
      ),
    ),
  ).toEqual([]);
  expect(bad(rule("transition: a 1s var(--motion-ease-out); transition-duration: 2s;"))).toEqual(
    [],
  );
  expect(bad(rule("transition-property: none;"))).toEqual([]);
  // labels: no uppercase, no positive tracking
  expect(
    bad(rule("letter-spacing: 0; text-transform: none;")).concat(
      bad(rule("letter-spacing: -0.01em;")),
    ),
  ).toEqual([]);
  expect(bad(rule("text-transform: uppercase;"))).toHaveLength(1);
  for (const v of ["0.08em", "1px", "0.05rem", "2%", "0.5pt", ".1em", "1"]) {
    expect(bad(rule(`letter-spacing: ${v};`))).toHaveLength(1);
  }
  expect(bad(rule("letter-spacing: normal; letter-spacing: -0.5px;"))).toEqual([]);
  // parsing: at-rules flatten, a data URI's `;` and comments do not end a rule
  const nested = `/* a { padding: 5px } */ @media (min-width: 800px) { .b { padding: 5px; } }
    .c { mask: url("data:image/svg+xml;utf8,<svg/>") center; gap: 3px }`;
  expect(bad(nested)).toEqual([
    "components/X/X.css [.b] padding: 5px",
    "components/X/X.css [.c] gap: 3px",
  ]);
  // a quote hides `;` and `)` from the parser: a quoted `)` inside url() must not close it early
  const quoted = `.d { content: "a;b"; background: url("data:image/svg+xml;utf8,<svg a=')'/>"); gap: 3px }
    .e { padding: 5px }`;
  expect(bad(quoted)).toEqual([
    "components/X/X.css [.d] gap: 3px",
    "components/X/X.css [.e] padding: 5px",
  ]);
  // the allowlist matches exact text
  const entry = { file: "X/X.css", selector: ".a", prop: "padding", value: "5px", reason: "r" };
  expect(offLadder("components/X/X.css", rule("padding: 5px;"), [entry])).toEqual([]);
  expect(offLadder("components/X/X.css", rule("padding: 5px 5px;"), [entry])).toHaveLength(1);
  expect(offLadder("components/Y/Y.css", rule("padding: 5px;"), [entry])).toHaveLength(1);
});

test("a size near the whole window is divided by the text size", () => {
  // `html { zoom }` leaves viewport units as they are, so at 1.5 an 80vh box is 120% of the window.
  const near = /[\w-]+:[^;{}]*\b(?:[789]\d|100)d?v[wh]\b[^;{}]*;/g;
  const loose = PATHS.flatMap((file) =>
    [...(SHEETS[file] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(near)]
      .map((match) => match[0])
      .filter((rule) => !rule.includes("--font-scale"))
      .map((rule) => `${file}: ${rule}`),
  );
  // The same for a style written in a component, `maxHeight: "90vh"`.
  const inline = (readdirSync(ROOT, { recursive: true }) as string[])
    .filter((file) => /(?<!\.test)\.tsx$/.test(file))
    .flatMap((file) =>
      (readFileSync(ROOT + file, "utf-8") as string)
        .split("\n")
        .filter((line) => /\b(?:[789]\d|100)d?v[wh]\b/.test(line))
        .filter((line) => !line.includes("--font-scale"))
        .map((line) => `${file}: ${line.trim()}`),
    );
  expect([...loose, ...inline]).toEqual([]);
});
