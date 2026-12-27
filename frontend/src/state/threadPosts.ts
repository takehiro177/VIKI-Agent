import { displayThreadTurn } from "./botThreads";
import type { Block, TextBlock, Turn } from "./view";

export const NOTE_CHARS = 280;

export interface ThreadNote {
  id: string;
  text: string;
}

const CUT_KINDS = new Set<Block["kind"]>([
  "thinking",
  "tools",
  "routing",
  "handover",
  "handback",
  "message",
]);

function isText(block: Block): block is TextBlock {
  return block.kind === "text";
}

function isPostBlock(block: Block): boolean {
  return (
    (isText(block) && block.text.trim() !== "") ||
    (block.kind === "notice" && block.tone === "error")
  );
}

// Code spans wait in a private-use slot while the other rules run, so nothing inside one is touched.
const SLOT_OPEN = "";
const SLOT_CLOSE = "";
const SLOT = new RegExp(`${SLOT_OPEN}(\\d+)${SLOT_CLOSE}`, "g");
// An emphasis mark inside a word (snake_case, a*b) is not emphasis.
const WORD = String.raw`\p{L}\p{N}`;
const STRONG_STAR = /\*\*(\S(?:[^*]*?\S)?)\*\*/g;
const STRONG_UNDER = new RegExp(`(?<![${WORD}_])__(\\S(?:[^_]*?\\S)?)__(?![${WORD}_])`, "gu");
const EM_STAR = new RegExp(`(?<![${WORD}*])\\*(\\S(?:[^*]*?\\S)?)\\*(?![${WORD}*])`, "gu");
const EM_UNDER = new RegExp(`(?<![${WORD}_])_(\\S(?:[^_]*?\\S)?)_(?![${WORD}_])`, "gu");
const LEADING_MARK = /^(?:#{1,6}(?:\s+|$)|[-*+](?:\s+|$)|\d+\.(?:\s+|$)|>\s*)/;
// A double-backtick span (its body may hold single backticks), a single-backtick span, or a
// backslash escape of an ASCII punctuation mark: each leaves its text and is never matched again.
const LITERAL = /``(?!`)([^`]+(?:`(?!`)[^`]*)*)``(?!`)|`([^`]+)`|\\([!-/:-@[-`{-~])/g;
// Fence, thematic break and table separator lines carry no words.
const FENCE_LINE = /^\s*(?:`{3,}|~{3,})/;
const RULE_LINE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const TABLE_SEPARATOR = /^[\s|:-]+$/;
// Every line is cut to this many characters before any rule runs, so a long line of unclosed
// openers cannot make the rules slow while the page renders.
const LINE_CHARS = NOTE_CHARS * 4;

function isMarkupOnly(line: string): boolean {
  return (
    FENCE_LINE.test(line) ||
    RULE_LINE.test(line) ||
    (TABLE_SEPARATOR.test(line) && line.includes("|") && line.includes("-"))
  );
}

/** Markdown marks out of one line, by small ordered rules (no parser): code spans and escapes,
 * images and links, emphasis, then a leading heading, list or quote mark. Unbalanced marks stay. */
function plainLine(line: string): string {
  const code: string[] = [];
  const plain = line
    .replace(
      LITERAL,
      (
        _match,
        double: string | undefined,
        single: string | undefined,
        escaped: string | undefined,
      ) => {
        code.push(double?.trim() ?? single ?? escaped ?? "");
        return `${SLOT_OPEN}${code.length - 1}${SLOT_CLOSE}`;
      },
    )
    .replace(/!\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(STRONG_STAR, "$1")
    .replace(STRONG_UNDER, "$1")
    .replace(EM_STAR, "$1")
    .replace(EM_UNDER, "$1")
    .trim()
    .replace(LEADING_MARK, "");
  return plain.replace(SLOT, (_match, index: string) => code[Number(index)] ?? "");
}

/** The first line whose plain text (see `plainLine`) is not empty, whitespace collapsed to one
 * space and trimmed, cut to `NOTE_CHARS`; fence, rule and table-separator lines and lines of
 * marks only are passed over. "" when that line is a VIKI_RESULT/VIKI_HANDOFF/VIKI_DONE
 * directive, or there is none. */
export function noteLine(text: string): string {
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    const line = raw.length > LINE_CHARS ? raw.slice(0, LINE_CHARS) : raw;
    if (isMarkupOnly(line)) continue;
    const collapsed = plainLine(line).replace(/\s+/g, " ").trim();
    if (collapsed === "") continue;
    if (
      collapsed === "VIKI_DONE" ||
      collapsed.startsWith("VIKI_RESULT ") ||
      collapsed.startsWith("VIKI_HANDOFF ")
    )
      return "";
    const chars = Array.from(collapsed); // code points: a cut never splits an emoji
    return chars.length > NOTE_CHARS ? `${chars.slice(0, NOTE_CHARS - 1).join("")}…` : collapsed;
  }
  return "";
}

/** Splits a turn into its post (what the group log shows) and progress notes (the text at or
 * before the turn's last thinking/tool/subagent block). When nothing is left to post, the
 * last earlier text stands in for it instead. Pure: never mutates `turn`. */
export function threadPost(turn: Turn): { post: Turn; notes: ThreadNote[] } {
  const shown = displayThreadTurn(turn);
  const blocks = shown.blocks;
  const cut = blocks.findLastIndex((block) => CUT_KINDS.has(block.kind));
  const kept = blocks.slice(cut + 1).filter(isPostBlock);
  const before = blocks.slice(0, cut + 1).filter(isText);
  const fallback = kept.some(isText)
    ? undefined
    : before.findLast((block) => block.text.trim() !== "");
  const notes = before
    .filter((block) => block !== fallback)
    .map((block) => ({ id: block.id, text: noteLine(block.text) }))
    .filter((note) => note.text !== "");
  return { post: { ...shown, blocks: fallback ? [fallback, ...kept] : kept }, notes };
}

/** True for a tool or subagent step label; the group log shows "Working" instead of naming it. */
export function isStepLabel(label: string): boolean {
  return label.startsWith("Using ") || label === "Working with an agent";
}

/** The latest completed text block's note line for a working Bot; null until one exists. */
export function latestNote(turn: Turn): string | null {
  const block = turn.blocks
    .filter(isText)
    .findLast((candidate) => candidate.done === true && noteLine(candidate.text) !== "");
  return block ? noteLine(block.text) : null;
}
