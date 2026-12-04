import { expect, test } from "vitest";

// Raw source of every app file outside the app tests and this one.
const SOURCES = import.meta.glob<string>(["../../**/*.{ts,tsx}", "!../../app-tests/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const REMOVED = [
  "Workbench/Workbench",
  "Workbench/Worktrees",
  "Workbench/TaskStart",
  "Workbench/TaskReview",
  "Workbench/FolderGroups",
  "Workbench/SessionFolders",
  "Workbench/TerminalLauncher",
  "clients/code/terminalApi",
];

test("no app file imports a removed Workbench module", () => {
  expect(Object.keys(SOURCES).length).toBeGreaterThan(100);
  const found: string[] = [];
  for (const [file, text] of Object.entries(SOURCES)) {
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const spec = m[1] ?? "";
      const base = spec.replace(/\.(tsx?|css)$/, "");
      const named = REMOVED.some((r) => base === r || base.endsWith(`/${r}`));
      const sibling =
        file.includes("/components/Workbench/") &&
        /^\.\/(Workbench|Worktrees|TaskStart|TaskReview|FolderGroups|SessionFolders|TerminalLauncher)$/.test(
          base,
        );
      const bare = /\/components\/Workbench$/.test(base);
      if (named || sibling || bare) found.push(`${file} -> ${spec}`);
    }
  }
  expect(found).toEqual([]);
});
