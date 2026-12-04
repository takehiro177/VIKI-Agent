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

// B1b's removals (AC-13): Settings › Workspaces and its rows, the "+N folders" chip, and the
// saved folder groups.
const REMOVED_B1B = [
  "Settings/WorkspacesPage",
  "Settings/WorkspaceList",
  "Settings/WorkspaceRowMenu",
  "Conversation/ChatFoldersChip",
  "Workbench/groupSettings",
  "i18n/folderGroups",
];

/** Every import specifier in `text`, without its extension. */
function imports(text: string): string[] {
  return [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) =>
    (m[1] ?? "").replace(/\.(tsx?|css)$/, ""),
  );
}

test("no app file imports a removed Workbench module", () => {
  expect(Object.keys(SOURCES).length).toBeGreaterThan(100);
  const found: string[] = [];
  for (const [file, text] of Object.entries(SOURCES)) {
    for (const base of imports(text)) {
      const named = REMOVED.some((r) => base === r || base.endsWith(`/${r}`));
      const sibling =
        file.includes("/components/Workbench/") &&
        /^\.\/(Workbench|Worktrees|TaskStart|TaskReview|FolderGroups|SessionFolders|TerminalLauncher)$/.test(
          base,
        );
      const bare = /\/components\/Workbench$/.test(base);
      if (named || sibling || bare) found.push(`${file} -> ${base}`);
    }
  }
  expect(found).toEqual([]);
});

test("AC-13: B1b's removed files are gone and nothing imports them", () => {
  const present = Object.keys(SOURCES).filter((file) =>
    REMOVED_B1B.some((r) => new RegExp(`/${r}(\\.[a-z.]+)?\\.tsx?$`).test(file)),
  );
  expect(present).toEqual([]);
  const found: string[] = [];
  for (const [file, text] of Object.entries(SOURCES)) {
    for (const base of imports(text)) {
      const leaf = base.split("/").at(-1) ?? "";
      if (REMOVED_B1B.some((r) => base.endsWith(`/${r}`) || r.endsWith(`/${leaf}`)))
        found.push(`${file} -> ${base}`);
    }
  }
  expect(found).toEqual([]);
});

// The old words and wiring, as source text: the folders chip's catalog, the conversation-context
// note App printed for extra folders, the session row's old hook, and Settings › Workspaces' list.
const GONE = [
  "shell.chat_folders.",
  "shell.chat_only.registered_code",
  "workspaces.list.",
  "workspaces.row.",
  "workspaces.summary.",
  "accounts.pick.folders_",
  "Selected folders provide conversation context",
  "onNewChatInWorkspace",
  "Manage workspaces in Settings",
];

test("AC-13: the old folders words and hooks stay gone from every app file", () => {
  const found: string[] = [];
  for (const [file, text] of Object.entries(SOURCES))
    for (const word of GONE) if (text.includes(word)) found.push(`${file}: ${word}`);
  expect(found).toEqual([]);
});
