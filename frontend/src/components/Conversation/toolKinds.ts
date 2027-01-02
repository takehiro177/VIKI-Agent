import type { ToolRowView } from "../../state/view";
import type { IconName } from "../Icon/Icon";

export type ToolKind =
  | "read"
  | "list"
  | "search"
  | "edit"
  | "shell"
  | "web"
  | "agent"
  | "todo"
  | "question"
  | "skill"
  | "mcp"
  | "other";

export interface ToolWords {
  icon: IconName;
  running: string;
  done: string;
  /** A call that failed, or never finished. */
  tried: string;
  /** What a group counts, as in "Read 1 file" and "Read 3 files". */
  one: string;
  many: string;
}

function words(
  icon: IconName,
  running: string,
  done: string,
  tried: string,
  one: string,
  many: string,
): ToolWords {
  return { icon, running, done, tried, one, many };
}

const KINDS: Readonly<Record<ToolKind, ToolWords>> = {
  read: words("eye", "Reading", "Read", "Tried to read", "file", "files"),
  list: words("list", "Listing", "Listed", "Tried to list", "folder", "folders"),
  search: words("search", "Searching", "Searched", "Tried to search", "time", "times"),
  edit: words("rename", "Editing", "Edited", "Tried to edit", "file", "files"),
  shell: words("terminal", "Running", "Ran", "Tried to run", "command", "commands"),
  web: words("globe", "Fetching", "Fetched", "Tried to fetch", "page", "pages"),
  agent: words("agents", "Calling agent", "Called agent", "Tried to call agent", "time", "times"),
  todo: words("check", "Updating tasks", "Updated tasks", "Tried to update tasks", "time", "times"),
  question: words("question", "Asking", "Asked", "Tried to ask", "question", "questions"),
  skill: words("star", "Using", "Used", "Tried to use", "skill", "skills"),
  mcp: words("plug", "Calling", "Called", "Tried to call", "tool", "tools"),
  other: words("wrench", "Calling", "Called", "Tried to call", "tool", "tools"),
};

const TOOL_KIND = new Map<string, ToolKind>(
  Object.entries({
    read: ["Read"],
    list: ["List"],
    search: ["Grep", "Glob", "Search"],
    edit: ["Edit", "Write", "MultiEdit", "NotebookEdit"],
    shell: ["Bash", "PowerShell", "Shell"],
    web: ["WebFetch", "WebSearch"],
    agent: ["Agent", "Task", "Workflow"],
    todo: ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"],
    question: ["AskUserQuestion", "request_user_input"],
    skill: ["Skill"],
    mcp: ["MCP"],
  }).flatMap(([kind, tools]) => tools.map((tool) => [tool, kind as ToolKind] as const)),
);

/** Tools whose kind's words would misstate what they do. */
const TOOL_WORDS = new Map<string, ToolWords>([
  [
    "TaskList",
    words("check", "Checking tasks", "Checked tasks", "Tried to check tasks", "time", "times"),
  ],
  [
    "TaskGet",
    words("check", "Checking tasks", "Checked tasks", "Tried to check tasks", "time", "times"),
  ],
  ["Write", words("rename", "Writing", "Wrote", "Tried to write", "file", "files")],
  [
    "WebSearch",
    words(
      "globe",
      "Searching the web",
      "Searched the web",
      "Tried to search the web",
      "time",
      "times",
    ),
  ],
]);

export function toolKind(row: ToolRowView): ToolKind {
  return TOOL_KIND.get(row.tool) ?? (row.tool.startsWith("mcp__") ? "mcp" : "other");
}

export function toolWords(row: ToolRowView): ToolWords {
  return TOOL_WORDS.get(row.tool) ?? KINDS[toolKind(row)];
}

/** A group of one wording takes its icon; a mixed group takes the wrench. */
export function runIcon(rows: readonly ToolRowView[]): IconName {
  const icons = new Set(rows.map((row) => toolWords(row).icon));
  const [first] = icons;
  return icons.size === 1 && first ? first : "wrench";
}

/** "Read 3 files, tried to edit 1 file": one clause per wording and outcome, in first-use order. */
export function runSentence(rows: readonly ToolRowView[], running: boolean): string {
  const clauses = new Map<
    string,
    { words: ToolWords; tried: boolean; seen: Set<string>; busy: boolean; more: boolean }
  >();
  for (const row of rows) {
    const words = toolWords(row);
    // A call that failed, or never finished in a group that has stopped, was only tried.
    const tried = row.isError || (!row.done && !running);
    const key = `${words.done} ${words.many} ${tried}`;
    let clause = clauses.get(key);
    if (!clause) {
      clause = { words, tried, seen: new Set(), busy: false, more: false };
      clauses.set(key, clause);
    }
    if (words.many === "files") {
      // Two reads of one file are one file. A Codex patch names several, up to three, cut
      // short with "…" when they are long. It is an Edit row with no known path, and so is an
      // edit outside the chat's folder, whose one name is read by the same rule.
      const path = row.artifactStart?.path;
      const patch = !path && row.tool === "Edit";
      const named = patch ? row.row.rest.split(", ").filter(Boolean) : [path || row.row.rest];
      if (patch && (named.length >= 3 || row.row.rest.endsWith("…"))) clause.more = true;
      for (const file of named[0] ? named : [row.id]) clause.seen.add(file);
    } else {
      // Two runs of one command are two commands.
      clause.seen.add(row.id);
    }
    if (!tried && !row.done) clause.busy = true;
  }
  return Array.from(clauses.values(), ({ words, tried, seen, busy, more }, index) => {
    const verb = tried ? words.tried : busy ? words.running : words.done;
    const cased = index === 0 ? verb : verb.charAt(0).toLowerCase() + verb.slice(1);
    const noun = seen.size === 1 && !more ? words.one : words.many;
    return `${cased} ${seen.size}${more ? "+" : ""} ${noun}`;
  }).join(", ");
}
