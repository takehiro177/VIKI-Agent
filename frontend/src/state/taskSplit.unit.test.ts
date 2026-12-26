// @vitest-environment node
/**
 * splitTasks: turning a chat draft that is one plain Markdown list into its separate task
 * messages, and the shapes that are not "one plain top-level list" and answer `null` instead.
 * remainingTasks: the draft a partial start leaves, which splits back into the messages not
 * started. taskRoom: how many of those a running-sessions room still has space for.
 */
import { expect, test } from "vitest";
import { remainingTasks, splitTasks, taskRoom } from "./taskSplit";

test("splits a plain bullet list with no preamble into its items", () => {
  const text = ["- Task A", "- Task B"].join("\n");
  expect(splitTasks(text)).toEqual(["Task A", "Task B"]);
});

test("accepts -, *, and + as bullet markers", () => {
  const text = ["- Task A", "* Task B", "+ Task C"].join("\n");
  expect(splitTasks(text)).toEqual(["Task A", "Task B", "Task C"]);
});

test("accepts `1.` and `1)` numbered markers", () => {
  const text = ["1. Task A", "2) Task B"].join("\n");
  expect(splitTasks(text)).toEqual(["Task A", "Task B"]);
});

test("keeps the preamble on every returned item, its own trailing blank line dropped", () => {
  const text = ["Please run both of these:", "", "- Task A", "- Task B"].join("\n");
  expect(splitTasks(text)).toEqual([
    "Please run both of these:\n\nTask A",
    "Please run both of these:\n\nTask B",
  ]);
});

test("keeps indented continuation lines and nested sub-bullets inside the item they follow", () => {
  const text = [
    "- Item one",
    "  continuation of item one",
    "  - nested sub bullet",
    "- Item two",
  ].join("\n");
  expect(splitTasks(text)).toEqual([
    "Item one\n  continuation of item one\n  - nested sub bullet",
    "Item two",
  ]);
});

test("ignores a line that only looks like a list marker inside a fenced code block", () => {
  const text = ["- Item one", "```", "- not an item, just quoted code", "```", "- Item two"].join(
    "\n",
  );
  expect(splitTasks(text)).toEqual([
    "Item one\n```\n- not an item, just quoted code\n```",
    "Item two",
  ]);
});

test("answers null when unindented prose trails the list", () => {
  const text = ["- Task A", "- Task B", "Some trailing note, not a list line."].join("\n");
  expect(splitTasks(text)).toBeNull();
});

test("answers null for a single item: splitting needs at least two", () => {
  expect(splitTasks("- only one task here")).toBeNull();
});

test("a bare `- ` has nothing after its marker, so it neither starts nor continues an item", () => {
  const text = ["- Task A", "- ", "- Task B"].join("\n");
  expect(splitTasks(text)).toBeNull();
});

test("normalizes CRLF before scanning, so a CRLF-delimited list still splits", () => {
  const text = ["- Task A", "- Task B"].join("\r\n");
  expect(splitTasks(text)).toEqual(["Task A", "Task B"]);
});

const MIXED = [
  "Please run these:",
  "- Item one",
  "  continuation of item one",
  "1. Item two",
  "  - nested sub bullet",
  "",
  "* Item three",
].join("\n");

test("remainingTasks keeps the preamble and the items not started, nested lines included", () => {
  const rest = remainingTasks(MIXED, 1);
  expect(rest).toBe("Please run these:\n\n- Item two\n  - nested sub bullet\n- Item three");
  expect(splitTasks(rest ?? "")).toEqual(splitTasks(MIXED)?.slice(1));
});

test("remainingTasks leaves the one item not started as its own plain message", () => {
  expect(remainingTasks(MIXED, 2)).toBe("Please run these:\n\nItem three");
  expect(remainingTasks(MIXED, 2)).toBe(splitTasks(MIXED)?.[2]);
  expect(remainingTasks("- Task A\n- Task B", 1)).toBe("Task B");
});

test("remainingTasks answers null for a draft that is not a split list", () => {
  expect(remainingTasks("just a note", 1)).toBeNull();
});

test("taskRoom subtracts the union of running and runs ids from max", () => {
  expect(taskRoom(5, ["a", "b"], ["b", "c"])).toBe(2);
});

test("taskRoom never answers below 0", () => {
  expect(taskRoom(2, ["a", "b", "c"], [])).toBe(0);
});
