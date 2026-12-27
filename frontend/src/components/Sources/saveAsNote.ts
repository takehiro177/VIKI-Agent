/** Builds note text or an unsent chat hand-off from a reply. These pure builders do not access the vault or publish a note. */
import type { ToolSource } from "../../clients/conversations/conversationSearchApi";
import { plainSummary } from "../../state/plainSummary";
import type { Source } from "../../state/sources";
import { validWriteRef } from "../../state/vaultApi";
import type { TextBlock, Turn } from "../../state/view";
import { fenceFor } from "../Decisions/handoff";
import { closingFence, fenceAfter } from "../Kanban/kanbanBody";

export interface NoteDraft {
  ref: string;
  content: string;
}

// Without the space, "1.5 hours", "#1" and "-5" are the reply's own words.
const LEADING_MARKER = /^(?:>\s*|(?:#{1,6}|[-*]|1\.)(?:\s+|$))/;
// A wikilink ends its target at `#`, so a file name that held one could not be linked.
const FORBIDDEN_TITLE_CHARS = /[*_`[\]\\/:?"<>|#]/g;
const TRAILING_DOT_SPACE = /[.\s]+$/u;
const MAX_TITLE_CODEPOINTS = 60;
const NO_SOURCES = "No vault note or web page was read for this reply.";

/** Every text block's words, in arrival order, joined by a blank line, with the outer whitespace
 * trimmed, since a note's title and a hand-off message both read the first and last line. */
export function replyWords(turn: Turn): string {
  return turn.blocks
    .filter((block): block is TextBlock => block.kind === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

/** `value` cut to at most `max` code points, at a space in the last third of that cut so an English
 * title does not end mid-word. With none there it hard-cuts: Japanese puts no space between words,
 * so its last space may be right after the first one. */
function cutAtSpace(value: string, max: number): string {
  const codePoints = [...value];
  if (codePoints.length <= max) return value;
  const cut = codePoints.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return cut.slice(0, lastSpace >= (max * 2) / 3 ? lastSpace : max).join("");
}

/** The first non-blank line outside a code block, "" when there is none. */
function firstProse(lines: readonly string[]): string {
  let open = "";
  for (const line of lines) {
    const next = fenceAfter(open, line, true);
    if (!open && !next && line.trim() !== "") return line;
    open = next;
  }
  return "";
}

/** The reply's title: `line`, its leading markdown marker (a
 * heading, a blockquote, a bullet or the first numbered item) stripped and each link read as its
 * text, then every markdown or filename-hostile character and control character removed, trailing
 * dots and spaces removed, and the result cut to 60 code points. `Saved reply ${today}` when
 * nothing usable is left. */
function titleFrom(line: string, today: string): string {
  // `plainSummary` takes text without control characters.
  const plain = plainSummary(
    line
      .trim()
      .replace(LEADING_MARKER, "")
      .replace(/\p{Cc}/gu, ""),
  );
  const cleaned = plain.replace(FORBIDDEN_TITLE_CHARS, "").replace(TRAILING_DOT_SPACE, "").trim();
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return `Saved reply ${today}`; // a rule such as `---`
  return cutAtSpace(cleaned, MAX_TITLE_CODEPOINTS);
}

/** One `## Sources` line per source. A note links its stem; `withRef` also appends its ref (for
 * the hand-off message, so the agent reading it has the exact path). A search or web row prefers
 * the matching `tool-sources` resolution over the row's own display text, falling back to that
 * text when the id did not resolve. */
function sourceLines(
  sources: readonly Source[],
  resolved: ReadonlyMap<string, ToolSource>,
  withRef: boolean,
): string[] {
  if (sources.length === 0) return [NO_SOURCES];
  const lines = sources.map((item) => {
    if (item.kind === "note") {
      return withRef ? `- [[${item.label}]] (${item.ref})` : `- [[${item.label}]]`;
    }
    const match = resolved.get(item.toolUseId);
    if (item.kind === "search") {
      // A search outside the vault resolves to no path; its own label still holds the place.
      if (
        match &&
        (match.tool === "Grep" || match.tool === "Glob") &&
        match.path_state !== "unknown"
      ) {
        const path = match.path_state === "root" ? "the whole vault" : match.path;
        return `- Searched ${path} for "${match.pattern}"`;
      }
      return `- Searched: ${item.label}`;
    }
    if (match && match.tool === "WebFetch") return `- ${match.url}`;
    return `- A page on ${item.label}`;
  });
  // Two reads of one page are one line.
  return [...new Set(lines)];
}

/** A draft for a direct "New note" editor: a title and `.md` ref from the reply's first
 * line, the reply words, and a `## Sources` list. The ref falls back to `Saved reply ${today}.md`
 * when the title does not pass `validWriteRef` — only the filename gets that safer fallback; the
 * content's own `# title` heading keeps the extracted title either way. Null when the turn has no
 * words to save. */
export function noteDraft(
  turn: Turn,
  sources: readonly Source[],
  resolved: ReadonlyMap<string, ToolSource>,
  today: string,
): NoteDraft | null {
  const words = replyWords(turn);
  if (!words) return null;
  const lines = words.split("\n");
  const open = closingFence(lines);
  const title = titleFrom(firstProse(lines), today);
  const ref = `${title}.md`;
  const content = [
    `# ${title}`,
    "",
    words,
    // An open code block would take the list into itself.
    ...(open ? [open] : []),
    "## Sources",
    ...sourceLines(sources, resolved, false),
  ].join("\n");
  return { ref: validWriteRef(ref) ? ref : `Saved reply ${today}.md`, content };
}

/** A new chat draft asking VIKI to save the reply itself in a protected vault: the sources
 * read, then the reply words in a `fenceFor` fence tagged markdown. Null when the turn has no
 * words to save. */
export function handoffText(
  turn: Turn,
  sources: readonly Source[],
  resolved: ReadonlyMap<string, ToolSource>,
): string | null {
  const words = replyWords(turn);
  if (!words) return null;
  const fence = fenceFor(words);
  return [
    "Please save the reply below as a knowledge note in this vault. Follow the vault's own note conventions, and link the sources listed.",
    "",
    "Sources read for this reply:",
    ...sourceLines(sources, resolved, true),
    "",
    "Reply:",
    "",
    `${fence}markdown`,
    words,
    fence,
  ].join("\n");
}
