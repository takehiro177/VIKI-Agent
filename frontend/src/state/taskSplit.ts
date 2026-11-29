/**
 * Splitting a chat draft that is one plain Markdown list into the separate task messages its
 * items become (the chat composer's "split into tasks" action), rebuilding the draft from the
 * items a partial start left (`remainingTasks`), and sizing how many of them a Bot's
 * running-sessions room admits.
 *
 * `splitTasks` treats the draft as: an optional preamble, then a single top-level list of two or
 * more items. Every line is stepped through one `fenceScanner()` (markdownFences.ts) so a line
 * that only looks like a marker inside a fenced code block never starts or continues an item.
 * Once the list has started, every further line is either the next item's marker line, a
 * continuation line (blank, indented, or fenced), or the whole draft answers `null` — trailing
 * unindented prose after the list means this is not "one plain top-level list".
 */
import { fenceScanner } from "../components/Conversation/markdownFences";

/** A list item's marker: `-`, `*`, `+`, or a 1-9-digit number then `.` or `)`, then at least one
 * space or tab, then the item's first real character. A marker with nothing after its blanks
 * (a bare `- `) does not match, so it starts nothing and continues nothing. */
const ITEM_RE = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;

function dropTrailingBlankLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && (lines[end - 1] ?? "").trim() === "") end--;
  return lines.slice(0, end);
}

/** `line`, already matched by `ITEM_RE`, with its marker and the blanks after it removed: that
 * match always ends on the content's first character, one past the marker and its blanks. */
function stripMarker(line: string): string {
  const match = ITEM_RE.exec(line);
  return match ? line.slice(match[0].length - 1) : line;
}

/** `text`'s preamble and items, as `splitTasks` documents them, or `null` if it does not split. */
function parseTasks(text: string): { preamble: string; items: string[] } | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const fence = fenceScanner();
  const preamble: string[] = [];
  const items: string[][] = [];
  let inList = false;

  for (const line of lines) {
    const fenced = fence.step(line);
    if (!fenced && ITEM_RE.test(line)) {
      items.push([stripMarker(line)]);
      inList = true;
    } else if (!inList) {
      preamble.push(line);
    } else if (fenced || line.trim() === "" || /^[ \t]/.test(line)) {
      items[items.length - 1]?.push(line);
    } else {
      return null;
    }
  }
  if (items.length < 2) return null;
  return {
    preamble: dropTrailingBlankLines(preamble).join("\n"),
    items: items.map((itemLines) => dropTrailingBlankLines(itemLines).join("\n")),
  };
}

/** `body` after `preamble` and a blank line, or `body` alone when the preamble is blank. */
function withPreamble(preamble: string, body: string): string {
  return preamble.trim() === "" ? body : `${preamble}\n\n${body}`;
}

/**
 * `text` as one task message per top-level list item, or `null` when it is not a single plain
 * list of two or more items. CRLF is normalized to LF first. Lines before the first item are a
 * preamble every returned message repeats, its own trailing blank lines dropped first and the
 * whole preamble dropped when that leaves nothing but blank lines; each item keeps its own
 * trailing blank lines dropped the same way.
 */
export function splitTasks(text: string): string[] | null {
  const parsed = parseTasks(text);
  return parsed ? parsed.items.map((item) => withPreamble(parsed.preamble, item)) : null;
}

/**
 * The draft left once the first `started` (fewer than the list holds) of `text`'s task messages
 * have started, or `null` when `text` is not a split list (`splitTasks`): the preamble, then each
 * item not started as `- ` and its own lines, in order, so `splitTasks` of the result reads back
 * exactly the messages not started. With one item left, that item's own message as plain text.
 */
export function remainingTasks(text: string, started: number): string | null {
  const parsed = parseTasks(text);
  if (!parsed) return null;
  const left = parsed.items.slice(started);
  const body = left.length === 1 ? (left[0] ?? "") : left.map((item) => `- ${item}`).join("\n");
  return withPreamble(parsed.preamble, body);
}

/** How many more sessions fit in a room of `max`: `max` less the number of distinct ids across
 * `running` and `runs` together, never below 0. */
export function taskRoom(max: number, running: Iterable<string>, runs: Iterable<string>): number {
  const union = new Set<string>();
  for (const id of running) union.add(id);
  for (const id of runs) union.add(id);
  return Math.max(0, max - union.size);
}
