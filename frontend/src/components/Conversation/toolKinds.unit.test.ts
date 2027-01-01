import { expect, test } from "vitest";
import type { ToolRowView } from "../../state/view";
import { runIcon, runSentence, toolKind, toolWords } from "./toolKinds";

function row(tool: string, extra: Partial<ToolRowView> = {}): ToolRowView {
  return {
    id: `${tool}-${Math.random()}`,
    tool,
    row: { head: tool, rest: "a.md", tail: "" },
    done: true,
    isError: false,
    summary: "",
    preview: "",
    ...extra,
  };
}

test.each([
  ["Read", "read"],
  ["List", "list"],
  ["Grep", "search"],
  ["Glob", "search"],
  ["Search", "search"],
  ["Edit", "edit"],
  ["Write", "edit"],
  ["MultiEdit", "edit"],
  ["NotebookEdit", "edit"],
  ["Bash", "shell"],
  ["PowerShell", "shell"],
  ["Shell", "shell"],
  ["WebFetch", "web"],
  ["WebSearch", "web"],
  ["Agent", "agent"],
  ["Task", "agent"],
  ["Workflow", "agent"],
  ["TodoWrite", "todo"],
  ["TaskGet", "todo"],
  ["Skill", "skill"],
  ["AskUserQuestion", "question"],
  ["request_user_input", "question"],
  ["MCP", "mcp"],
  ["mcp__a__b", "mcp"],
  ["ExitPlanMode", "other"],
  ["toString", "other"],
])("%s is a %s call", (tool, kind) => {
  expect(toolKind(row(tool))).toBe(kind);
});

test("Write and WebSearch say what they did", () => {
  expect(toolWords(row("Write")).done).toBe("Wrote");
  expect(toolWords(row("WebSearch")).done).toBe("Searched the web");
  expect(toolWords(row("Edit")).done).toBe("Edited");
});

test("a run reads as one sentence in first-use order, counting distinct files", () => {
  const rows = [
    row("Read"),
    row("Bash"),
    row("Read", { row: { head: "Read", rest: "b.md", tail: "" } }),
    row("Read"),
    row("Edit"),
    row("PowerShell"),
  ];
  expect(runSentence(rows, false)).toBe("Read 2 files, ran 2 commands, edited 1 file");
});

test("files are told apart by their path when the call has one", () => {
  const at = (path: string) =>
    row("Read", { artifactStart: { path } as NonNullable<ToolRowView["artifactStart"]> });
  expect(runSentence([at("x/a.md"), at("y/a.md")], false)).toBe("Read 2 files");
});

test("an unfinished kind reads in the present only while its group runs", () => {
  const rows = [row("Read"), row("Bash", { done: false })];
  expect(runSentence(rows, true)).toBe("Read 1 file, running 1 command");
  expect(runSentence(rows, false)).toBe("Read 1 file, tried to run 1 command");
});

test("MCP and unknown calls share one clause", () => {
  expect(runSentence([row("mcp__a__b"), row("ExitPlanMode")], false)).toBe("Called 2 tools");
});

test("a group of one wording takes its icon, a mixed group the wrench", () => {
  expect(runIcon([row("Read"), row("Read")])).toBe("eye");
  expect(runIcon([row("Read"), row("Bash")])).toBe("wrench");
});

test("a failed or unfinished call is counted as tried, never as done", () => {
  const failed = row("Write", { isError: true });
  expect(runSentence([row("Read"), failed], false)).toBe("Read 1 file, tried to write 1 file");
  expect(runSentence([row("Bash", { done: false })], false)).toBe("Tried to run 1 command");
});

test("a Codex patch counts the files it names, and says more when the list is full", () => {
  const patch = (rest: string) => row("Edit", { row: { head: "Edit", rest, tail: "" } });
  expect(runSentence([patch("a.md, b.md")], false)).toBe("Edited 2 files");
  expect(runSentence([patch("a.md, b.md, c.md")], false)).toBe("Edited 3+ files");
});

test("a comma in a known path is one file", () => {
  const artifactStart = {
    artifact_id: "a",
    path_state: "known",
    kind: "file",
    operation: "read",
    path: "docs/a, b.md",
  } as never;
  expect(runSentence([row("Read", { artifactStart })], false)).toBe("Read 1 file");
});

test("only a patch splits its names, and a cut list says there may be more", () => {
  const read = row("Read", { row: { head: "Read", rest: "docs/a, b.md", tail: "" } });
  expect(runSentence([read], false)).toBe("Read 1 file");
  const patch = row("Edit", { row: { head: "Edit", rest: "a.md, very-long-na…", tail: "" } });
  expect(runSentence([patch], false)).toBe("Edited 2+ files");
});
