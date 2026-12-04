// @vitest-environment node
import { parseAst } from "vite";
import { describe, expect, it } from "vitest";
import { en } from "./i18n";

// Guards the words the app retired in what the window says to people. The window says Vault,
// Project, Main checkout, Worktree, Work home, Stage and Bot worktree. The eight retired words
// below must not come back in a catalog value, a help topic's prose or a string or JSX text in
// a non-test source. A hit fails with `file:line: "<text>"  [word]`, grouped by file, so a sweep
// can fix each one; `tests/test_retired_words.py` is the server, CLI and docs side.
//
// Not scanned: code spans, fenced blocks, link targets and URLs in the help topics, catalog keys,
// and, in sources, a lowercase literal without a space (an id such as "workspaces", the Settings
// page id). A word glued to an identifier (`workspace_id`, `workspaces.add.button`,
// `/api/v2/workspaces`, `workspace-row`, `{workspace}`) is not a hit. ALLOW lists the rest.

// Boundaries: a word glued to an identifier character, a path separator, a dotted key, a hyphen
// join or a placeholder brace is an id, not prose. `\s+` lets a phrase wrap across lines.
const BEFORE = String.raw`(?<![\w/.{])(?<!\w-)`;
const AFTER = String.raw`(?![\w/}])(?!\.\w)(?!-\w)`;
const RETIRED: ReadonlyArray<readonly [string, RegExp]> = Object.entries({
  workspace: "workspaces?",
  "code folder": String.raw`code\s+folders?`,
  Workbench: "workbench(?:es)?",
  "Code view": String.raw`code\s+views?`,
  "ticked folders": String.raw`ticked\s+folders?`,
  "folder group": String.raw`folder\s+groups?`,
  "task across folders": String.raw`tasks?\s+across\s+folders?`,
  "Bot code copy": String.raw`bot\s+code\s+cop(?:y|ies)`,
}).map(([name, body]) => [name, new RegExp(BEFORE + body + AFTER, "gi")] as const);

// file (repo-relative, "*" for every file) -> exact text or catalog key -> reason it stays. A hit
// is allowed when it begins inside that text, or sits in the value of that catalog key.
const ALLOW: Record<string, Record<string, string>> = {
  "*": {
    "Slack workspace": "Slack's own product term for a team's account (third party)",
  },
};

interface Hit {
  start: number;
  end: number;
  word: string;
}

function findRetired(text: string): Hit[] {
  const hits: Hit[] = [];
  for (const [word, pattern] of RETIRED) {
    for (const match of text.matchAll(pattern)) {
      hits.push({ start: match.index, end: match.index + match[0].length, word });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

/** Entries of `ALLOW` that a hit has used, so a stale entry fails its own test. */
const used = new Set<string>();

function isAllowed(file: string, text: string, hit: Hit, key?: string): boolean {
  for (const scope of ["*", file]) {
    for (const allowedText of Object.keys(ALLOW[scope] ?? {})) {
      if (key !== undefined && allowedText === key) {
        used.add(`${scope}\u0000${allowedText}`);
        return true;
      }
      for (let at = text.indexOf(allowedText); at !== -1; at = text.indexOf(allowedText, at + 1)) {
        if (at <= hit.start && hit.start < at + allowedText.length) {
          used.add(`${scope}\u0000${allowedText}`);
          return true;
        }
      }
    }
  }
  return false;
}

function countNewlines(text: string, end: number): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at !== -1 && at < end; at = text.indexOf("\n", at + 1)) {
    count += 1;
  }
  return count;
}

/** The lines the hit sits on, collapsed to one line and cut to about 160 characters. */
function lineText(text: string, start: number, end: number): string {
  const first = text.lastIndexOf("\n", start - 1) + 1;
  const last = text.indexOf("\n", end);
  const line = text
    .slice(first, last === -1 ? text.length : last)
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
  if (line.length <= 160) return line;
  const word = text.slice(start, end).split(/\s+/)[0] ?? "";
  const at = Math.max(line.toLowerCase().indexOf(word.toLowerCase()), 0);
  const cut = Math.max(0, at - 70);
  return `${cut > 0 ? "..." : ""}${line.slice(cut, cut + 160)}...`;
}

/** `file:line: "<text>"  [word]` for each retired word in `scanned` that `ALLOW` does not cover.
 * `firstLine` is the line `text` starts on; `scanned` is `text` with the parts to skip blanked. */
function reportHits(
  file: string,
  text: string,
  firstLine: number,
  scanned: string = text,
  key?: string,
): string[] {
  const lines: string[] = [];
  for (const hit of findRetired(scanned)) {
    if (isAllowed(file, text, hit, key)) continue;
    const line = firstLine + countNewlines(text, hit.start);
    lines.push(`${file}:${line}: "${lineText(text, hit.start, hit.end)}"  [${hit.word}]`);
  }
  return lines;
}

function grouped(hits: string[]): string {
  const groups = new Map<string, string[]>();
  for (const hit of [...hits].sort((a, b) => lineOf(a) - lineOf(b))) {
    const file = hit.slice(0, hit.indexOf(":"));
    groups.set(file, [...(groups.get(file) ?? []), `  ${hit}`]);
  }
  return [...groups]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([file, rows]) => `${file} (${rows.length})\n${rows.join("\n")}`)
    .join("\n");
}

function failWithHits(what: string, hits: string[]): void {
  if (hits.length === 0) return;
  throw new Error(
    `${hits.length} retired word(s) in ${what}. Reword each (Vault, Project, Main checkout, ` +
      "Worktree, Work home, Stage, Bot worktree) or add a reasoned entry to ALLOW:\n" +
      grouped(hits),
  );
}

// ---- catalogs: the merged English table every module feeds ----

const CATALOG_SOURCES = import.meta.glob<string>(["./i18n/*.ts", "!./i18n/*.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** `key` -> [repo-relative file, line] for every `"key":` entry in the catalog modules. */
function catalogLocations(): Map<string, [string, number]> {
  const locations = new Map<string, [string, number]>();
  for (const [path, source] of Object.entries(CATALOG_SOURCES)) {
    const file = `frontend/src/${path.slice(2)}`;
    source.split("\n").forEach((line, index) => {
      const key = /^\s*"([^"]+)":/.exec(line)?.[1];
      if (key !== undefined && !locations.has(key)) locations.set(key, [file, index + 1]);
    });
  }
  return locations;
}

function catalogHits(entries: Record<string, string>, locations: Map<string, [string, number]>) {
  const hits: string[] = [];
  for (const [key, value] of Object.entries(entries)) {
    const [file, line] = locations.get(key) ?? ["frontend/src/i18n/(unknown)", 0];
    hits.push(...reportHits(file, value, line, value, key));
  }
  return hits;
}

// ---- help topics: Markdown prose ----

const HELP_SOURCES = import.meta.glob<string>("./help/**/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

const blank = (text: string) => text.replace(/[^\n]/g, " ");
const FENCE = /^[ \t]*(`{3,}|~{3,}).*?(?:^[ \t]*\1[`~]*[ \t]*$|(?![\s\S]))/gms;
const CODE_SPAN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
const MASKED = [
  /(?<=\])\([^)\n]*\)/g, // link and image targets
  /^[ \t]*\[[^\]\n]+\]:[ \t]*\S+/gm, // reference definitions
  /<[A-Za-z/][^>\n]*>/g, // HTML tags and autolinks
  /https?:\/\/[^\s)>\]]+/g, // bare URLs
];

/** `text` with fenced blocks, code spans, link targets and URLs blanked, offsets and line breaks
 * kept so a hit's position still maps to the original. */
function maskMarkdown(text: string): string {
  let masked = text.replace(FENCE, blank).replace(CODE_SPAN, blank);
  for (const pattern of MASKED) masked = masked.replace(pattern, blank);
  return masked;
}

function helpHits(): string[] {
  const hits: string[] = [];
  for (const [path, text] of Object.entries(HELP_SOURCES)) {
    hits.push(...reportHits(`frontend/src/${path.slice(2)}`, text, 1, maskMarkdown(text)));
  }
  return hits;
}

// ---- sources: string literals and JSX text, the walk englishOnly.unit.test.ts uses ----

const SOURCES = import.meta.glob<string>(
  [
    "./**/*.{ts,tsx}",
    "!./**/*.test.{ts,tsx}",
    "!./**/*.d.ts",
    "!./accept/**",
    "!./app-tests/**",
    "!./testing/**",
    "!./test*.ts",
    "!./i18n/**", // the catalogs are scanned by value above
  ],
  { query: "?raw", import: "default", eager: true },
);

/** A literal is prose when it has a space or starts with a capital; a lowercase word on its own
 * is an id (a page id, a CSS class, a type tag). */
const isProse = (value: string) => /\s/.test(value) || /^[A-Z]/.test(value);

interface Text {
  line: number;
  value: string;
}

/** String `Literal` values (never regex literals), `TemplateElement` cooked parts and `JSXText`
 * in `code` that read as prose, each with the line it starts on. Comments never reach the AST. */
function proseStrings(code: string, filePath: string): Text[] {
  const lang = filePath.endsWith(".tsx") ? "tsx" : "ts";
  const ast = parseAst(code, { lang });
  const found: Text[] = [];
  const lineAt = (offset: number) => 1 + countNewlines(code, offset);

  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    const start = typeof record.start === "number" ? record.start : 0;
    if (record.type === "Literal" && typeof record.value === "string") {
      if (isProse(record.value)) found.push({ line: lineAt(start), value: record.value });
    } else if (record.type === "TemplateElement") {
      const cooked = (record.value as { cooked?: string | null } | undefined)?.cooked;
      if (typeof cooked === "string" && isProse(cooked)) {
        found.push({ line: lineAt(start), value: cooked });
      }
    } else if (record.type === "JSXText" && typeof record.value === "string") {
      if (record.value.trim() !== "") found.push({ line: lineAt(start), value: record.value });
    }
    for (const key of Object.keys(record)) {
      if (key === "type") continue;
      const child = record[key];
      if (child && typeof child === "object") visit(child);
    }
  };

  visit(ast);
  return found;
}

function literalHits(file: string, code: string): string[] {
  const hits: string[] = [];
  for (const { line, value } of proseStrings(code, file)) {
    hits.push(...reportHits(file, value, line));
  }
  return hits.sort((a, b) => lineOf(a) - lineOf(b));
}

const lineOf = (hit: string) => Number(hit.split(":")[1]);

function sourceHits(): string[] {
  const hits: string[] = [];
  for (const [path, code] of Object.entries(SOURCES)) {
    hits.push(...literalHits(`frontend/src/${path.slice(2)}`, code));
  }
  return hits;
}

describe("the scanners work, on inline text", () => {
  it("finds each word in any case, singular and plural", () => {
    const sample =
      "Add a workspace. Your Workspaces. Pick a Code folder; the code folders. " +
      "Open the WORKBENCH or Code view. Ticked folders, a folder group, a task across folders, " +
      "and the Bot code copy.";
    expect(findRetired(sample).map((hit) => hit.word)).toEqual([
      "workspace",
      "workspace",
      "code folder",
      "code folder",
      "Workbench",
      "Code view",
      "ticked folders",
      "folder group",
      "task across folders",
      "Bot code copy",
    ]);
  });

  it("finds a phrase wrapped over two lines", () => {
    expect(findRetired("the code\nfolder list").map((hit) => hit.word)).toEqual(["code folder"]);
  });

  it("ignores identifiers, keys, routes, class names and placeholders", () => {
    for (const text of [
      "workspace_id",
      "workspaceId",
      "the workspaces.add.button key",
      "GET /api/v2/workspaces/abc",
      "workspaces_table",
      "a code_folder and a folder_groups key",
      "the workbenchOpen flag",
      "workspace-row and app-workspace classes",
      "Added to {workspace}.",
    ]) {
      expect(findRetired(text), text).toEqual([]);
    }
  });

  it("catches a word planted in a catalog value and not an id in another", () => {
    const locations = new Map<string, [string, number]>([
      ["x.planted", ["frontend/src/i18n/x.ts", 4]],
      ["x.id", ["frontend/src/i18n/x.ts", 5]],
    ]);
    expect(
      catalogHits(
        { "x.planted": "Open your Workspace page.", "x.id": "Uses workspace_id here." },
        locations,
      ),
    ).toEqual(['frontend/src/i18n/x.ts:4: "Open your Workspace page."  [workspace]']);
  });

  it("allows a catalog key by name and a third-party term by text", () => {
    ALLOW["frontend/src/i18n/x.ts"] = { "x.kept": "a test entry" };
    try {
      const locations = new Map<string, [string, number]>([
        ["x.kept", ["frontend/src/i18n/x.ts", 1]],
        ["x.slack", ["frontend/src/i18n/x.ts", 2]],
        ["x.mixed", ["frontend/src/i18n/x.ts", 3]],
      ]);
      expect(
        catalogHits(
          {
            "x.kept": "The workspace stays.",
            "x.slack": "Pick a Slack workspace.",
            "x.mixed": "Your workspace, not the Slack workspace.",
          },
          locations,
        ),
      ).toEqual([
        'frontend/src/i18n/x.ts:3: "Your workspace, not the Slack workspace."  [workspace]',
      ]);
    } finally {
      delete ALLOW["frontend/src/i18n/x.ts"];
    }
  });

  it("skips code, fences, link targets and URLs in Markdown but keeps prose", () => {
    const sample = [
      "Plain workspace prose.",
      "A `workspace_id` and ``a workspace`` span.",
      "```bash",
      "viki-agent --workspace ws1",
      "```",
      "[the guide](https://example.com/workspace/code-folder) names a Workbench.",
      "Visit https://example.com/workspace now.",
      "[ref]: https://example.com/workspace",
    ].join("\n");
    const masked = maskMarkdown(sample);
    expect(masked.length).toBe(sample.length);
    expect(masked.split("\n").length).toBe(sample.split("\n").length);
    expect(reportHits("synthetic.md", sample, 1, masked)).toEqual([
      'synthetic.md:1: "Plain workspace prose."  [workspace]',
      'synthetic.md:6: "[the guide](https://example.com/workspace/code-folder) names a Workbench."  [Workbench]',
    ]);
  });

  it("walks literals, template parts and JSX text with their lines, and skips ids and comments", () => {
    const sample = [
      "// a workspace comment",
      'const id = "workspaces";',
      'const cls = "workspace-row";',
      'const label = "Open the workspace";',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: this is source text for the parser, not an interpolation
      "const note = `${n} workspaces here`;",
      "const el = <div>\n  Your Code view\n</div>;",
      "const pattern = /workspace here/;",
    ].join("\n");
    expect(literalHits("synthetic.tsx", sample)).toEqual([
      'synthetic.tsx:4: "Open the workspace"  [workspace]',
      'synthetic.tsx:5: "workspaces here"  [workspace]',
      'synthetic.tsx:7: "Your Code view"  [Code view]',
    ]);
  });
});

describe("retired words", () => {
  it("scans the merged catalog, the help topics and the non-test sources", () => {
    expect(Object.keys(en).length).toBeGreaterThanOrEqual(1500);
    expect(Object.keys(CATALOG_SOURCES).length).toBeGreaterThanOrEqual(30);
    expect(Object.keys(HELP_SOURCES)).toContain("./help/topics/projects.md");
    expect(Object.keys(HELP_SOURCES)).toContain("./help/whats-new.md");
    expect(Object.keys(SOURCES).length).toBeGreaterThanOrEqual(200);
    expect(Object.keys(SOURCES)).toContain("./App.tsx");
    expect(Object.keys(SOURCES).some((path) => path.startsWith("./i18n/"))).toBe(false);
    expect(Object.keys(SOURCES).some((path) => path.includes(".test."))).toBe(false);
  });

  it("finds a catalog key's file and line for every value it scans", () => {
    const locations = catalogLocations();
    const missing = Object.keys(en).filter((key) => !locations.has(key));
    expect(missing.slice(0, 5)).toEqual([]);
  });

  it("has no retired word in a catalog value", () => {
    failWithHits("catalog values", catalogHits(en, catalogLocations()));
  });

  it("has no retired word in help topic prose", () => {
    failWithHits("help topics", helpHits());
  });

  it("has no retired word in a string or JSX text of a non-test source", () => {
    failWithHits("non-test sources", sourceHits());
  });

  it("keeps every ALLOW entry in use and with a reason", () => {
    used.clear();
    catalogHits(en, catalogLocations());
    helpHits();
    sourceHits();
    const unused: string[] = [];
    for (const [scope, entries] of Object.entries(ALLOW)) {
      for (const [text, reason] of Object.entries(entries)) {
        expect(reason.trim().length > 0, `${scope}: ${text} needs a reason`).toBe(true);
        // "*" entries are third-party terms that may be absent today; a file's own entry is
        // there because a hit needs it.
        if (scope !== "*" && !used.has(`${scope}\u0000${text}`)) unused.push(`${scope}: ${text}`);
      }
    }
    expect(unused).toEqual([]);
  });
});
