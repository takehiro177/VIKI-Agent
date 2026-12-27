import type { BotCardRun } from "../../clients/messaging/botsApi";
import { parseDisplayMetadata } from "../../state/noteMetadata";
import { SHA256 } from "../../state/vaultApi";

// Parses a card's body (the markdown under its front matter) and writes an owner's answer back
// into it. Byte-for-byte on the way out: `answerCard` edits only the lines an answer changes and keeps
// every other byte (BOM, CRLF, unrelated sections, unknown front matter) exactly as the source had
// it. `parseCardBody` is read-only and normalizes BOM/EOL away since its output is plain strings.

export interface CardOption {
  letter: string;
  label: string;
  recommended: boolean;
  effect: string | null;
}

export interface CardBody {
  what: string | null;
  now: string | null;
  needs: { question: string; options: CardOption[] } | null;
  done: { done: number; total: number } | null;
  verdict: "PASS" | "FAIL" | "PROVEN" | "NOT PROVEN" | null;
  /** Card-authored details for the owner. They carry no permission or verdict authority. */
  criteria?: string;
  findings?: string;
}

export interface CardRead {
  source: string;
  sha256: string;
  body: CardBody;
  proofKey?: string;
  checkContext?: string;
  projectTags?: readonly string[];
  completion?: "verifier" | number;
  reviewKey?: string;
  priorReviewKey?: string;
}

export type CardAnswer =
  | { kind: "decide"; option: CardOption }
  | { kind: "reply"; text: string }
  | { kind: "approve" }
  | { kind: "send_back"; note: string }
  | { kind: "review" }
  | { kind: "cancel" };

/** True for the answers that hand the card back to a Bot. Approve, Review as is and Cancel card
 * are all the owner's own save and "wake nobody" (the plan's design). */
export function answerWakes(answer: CardAnswer): boolean {
  return answer.kind === "decide" || answer.kind === "reply" || answer.kind === "send_back";
}

const BOM = "\uFEFF";
const NEEDS_NAMES = ["needs you", "needs decision"];
const CARD_SECTIONS = new Set([
  "summary",
  "request",
  ...NEEDS_NAMES,
  "done when",
  "handoff",
  "check",
]);
// The text starts with a non-space (or is empty) so the separator never gives spaces back to it,
// which keeps a long run of spaces linear.
export const OPTION_RE = /^-\s+([A-Z])\.\s+(\S.*|)$/;
// A line that is trying to be an option (bullet + letter) but isn't one OPTION_RE accepts, such
// as a bold "- **A. ...**": the whole section then falls back to free text.
const OPTION_LOOKALIKE_RE = /^-\s+\**[A-Z][.)]/;
// No leading `\s*` (the label is trimmed after), which keeps a long run of spaces linear.
const RECOMMENDED_SUFFIX_RE = /\(recommended\)$/i;
const OWNER_LINE_RE = /^\*\*Owner, \d{4}-\d{2}-\d{2}:\*\*/;
const DONE_ITEM_RE = /^-\s*\[([ xX])\]/;
const FINDINGS_VERDICT_RE = /^Verdict: (PASS|FAIL|PROVEN|NOT PROVEN)\b/;

function withoutBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/** Exported for CardReader.tsx's fold labels, which count what Kanban counts.
 * Strips `<!-- -->` spans in one linear pass, however many openers are unclosed; an unclosed
 * `<!--` stops stripping and keeps the rest verbatim. */
export function withoutComments(text: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("<!--", at);
    if (open === -1) return out + text.slice(at);
    const close = text.indexOf("-->", open + 4);
    if (close === -1) return out + text.slice(at);
    out += text.slice(at, open);
    at = close + 3;
  }
}

/** 2 for `## `, 1 for `# ` (and nothing deeper), else null. Shared by the reader and the writer. */
function headingLevel(line: string): 1 | 2 | null {
  if (line.startsWith("## ")) return 2;
  if (line.startsWith("# ")) return 1;
  return null;
}

function headingName(line: string): string {
  return line.slice(3).trim();
}

/** The run of the code fence open after `content`, "" when none; `fence` is the one open before
 * it. CommonMark, as `fence_after` of `card_body.py`: a backtick opener has no further backtick on
 * its line, and a closer is a run of the same character, at least as long, with nothing after it.
 * A card's sections read backtick fences only, its verdict `~` fences too. */
export function fenceAfter(fence: string, content: string, tildes = false): string {
  const line = content.trimStart();
  const run = /^(?:`{3,}|~{3,})/.exec(line)?.[0];
  if (run === undefined || (!tildes && run.startsWith("~"))) return fence;
  const rest = line.slice(run.length);
  if (fence === "") return run.startsWith("`") && rest.includes("`") ? "" : run;
  return run.startsWith(fence) && rest.trim() === "" ? "" : fence;
}

/** The line that closes the code fence still open at the end of `lines`, "" when none is. It keeps
 * the opening line's indent: at the margin it would end a list item and open a new fence. */
export function closingFence(lines: readonly string[]): string {
  let fence = "";
  let closer = "";
  for (const line of lines) {
    const next = fenceAfter(fence, line, true);
    if (!fence && next) closer = line.slice(0, line.length - line.trimStart().length) + next;
    fence = next;
  }
  return fence && closer;
}

/** Raw `raw.note.source`/`sha256` from a vault note response, validated and parsed, or null. */
export function readCard(raw: Record<string, unknown>): CardRead | null {
  const note = raw.note;
  if (!note || typeof note !== "object" || Array.isArray(note)) return null;
  const { source, sha256 } = note as Record<string, unknown>;
  if (typeof source !== "string" || typeof sha256 !== "string" || !SHA256.test(sha256)) {
    return null;
  }
  // Bind the proof to the same note response as its body, even if a list refresh is stale.
  const display = parseDisplayMetadata((note as Record<string, unknown>).display_metadata);
  const projectTags = display?.tags?.filter((tag) => tag.startsWith("project/"));
  return {
    source,
    sha256,
    body: parseCardBody(source),
    ...(projectTags?.length ? { projectTags } : {}),
  };
}

function stripFrontMatter(text: string): string {
  const lines = text.split("\n");
  if ((lines[0] ?? "").trim() !== "---") return text;
  const closeAt = lines.slice(1).findIndex((line) => line.trim() === "---");
  return closeAt === -1 ? text : lines.slice(closeAt + 2).join("\n");
}

function firstPrefixed(text: string, prefix: string): string | null {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith(prefix)) return line.slice(prefix.length).trim();
  }
  return null;
}

/** True when an option-lookalike line fails OPTION_RE, or a real option is followed by an
 * indented, non-blank continuation line (a sub-item). Either shape means the section's options
 * don't cleanly fit the grammar, so the fallback applies: all of it is shown as text. */
function hasMalformedOptions(rawLines: readonly string[]): boolean {
  for (let i = 0; i < rawLines.length; i++) {
    const line = (rawLines[i] ?? "").trim();
    if (line === "") continue;
    const isOption = OPTION_RE.test(line);
    if (!isOption && OPTION_LOOKALIKE_RE.test(line)) return true;
    const next = rawLines[i + 1] ?? "";
    if (isOption && /^[ \t]/.test(next) && next.trim() !== "") return true;
  }
  return false;
}

function parseNeeds(text: string): { question: string; options: CardOption[] } {
  const rawLines = text.split("\n");
  const legacy = hasMalformedOptions(rawLines);
  const options: CardOption[] = [];
  const questionLines: string[] = [];
  for (const raw of rawLines) {
    const line = raw.trim();
    if (line === "") continue;
    const m = legacy ? null : OPTION_RE.exec(line);
    if (m) {
      const letter = m[1] ?? "";
      const rest = m[2] ?? "";
      const colonAt = rest.indexOf(": ");
      const labelRaw = colonAt === -1 ? rest : rest.slice(0, colonAt);
      const effect = colonAt === -1 ? null : rest.slice(colonAt + 2).trim();
      const recommended = RECOMMENDED_SUFFIX_RE.test(labelRaw);
      const label = (recommended ? labelRaw.replace(RECOMMENDED_SUFFIX_RE, "") : labelRaw).trim();
      options.push({ letter, label, recommended, effect });
      continue;
    }
    if (OWNER_LINE_RE.test(line)) continue;
    questionLines.push(line);
  }
  return { question: questionLines.join("\n"), options };
}

/** Exported for CardReader.tsx's Done-when fold label, which needs the same N-of-M count. */
export function parseDone(text: string): { done: number; total: number } | null {
  let done = 0;
  let total = 0;
  // Not trimmed: a leading space means the item is nested, not top-level, and must not count.
  for (const line of text.split("\n")) {
    const m = DONE_ITEM_RE.exec(line);
    if (!m) continue;
    total += 1;
    if (m[1] !== " ") done += 1;
  }
  return total === 0 ? null : { done, total };
}

/** Check examples are opaque, including any headings or shorter fences they contain. */
function* verdictLines(text: string): Generator<string> {
  let fence = "";
  for (const line of withoutComments(text).split("\n")) {
    const open = fence;
    fence = fenceAfter(fence, line, true);
    if (open === "" && fence === "") yield line;
  }
}

/** Check can have round headings. Only another named card section ends it. */
function* verdictSpan(lines: readonly string[]): Generator<string> {
  let checking = false;
  for (const line of verdictLines(lines.join("\n"))) {
    const level = headingLevel(line);
    if (level !== null) {
      const name = line
        .slice(level + 1)
        .trim()
        .toLowerCase();
      if (checking && CARD_SECTIONS.has(name)) return;
      if (!checking && level === 2 && name === "check") {
        checking = true;
        continue;
      }
    }
    if (checking) yield line;
  }
}

function lastVerdict(lines: Iterable<string>): CardBody["verdict"] {
  let last = "";
  for (const line of lines) {
    if (!/^[ \t\v\f]*$/.test(line)) last = line;
  }
  const word = /^[ \t\v\f]*Verdict: (PASS|FAIL|PROVEN|NOT PROVEN)[ \t\v\f]*$/.exec(last)?.[1];
  return word === "PASS" || word === "FAIL" || word === "PROVEN" || word === "NOT PROVEN"
    ? word
    : null;
}

/** The Check fold label uses the same final-line rule on its own text. */
export function parseVerdict(text: string): CardBody["verdict"] {
  return lastVerdict(verdictLines(text.replace(/\r\n|\r/g, "\n")));
}

/** A named section's own text, comments stripped within it only (never across a heading). */
function sectionText(
  lines: readonly string[],
  section: { start: number; end: number } | null,
): string {
  return section === null
    ? ""
    : withoutComments(lines.slice(section.start + 1, section.end).join("\n"));
}

/** Keep the same evidence, ticks and author handoffs as card_body.check_context.
 * A single permitted completion can be prepended after the claim. */
export function proofContext(
  source: string,
  projectTags: readonly string[] = [],
): { text: string; completion?: "verifier" | number } {
  const lines = stripFrontMatter(withoutBom(source).replace(/\r\n|\r/g, "\n")).split("\n");
  const criteria = sectionText(lines, findSection(lines, "done when", 0)).trim();
  const handoff = sectionText(lines, findSection(lines, "handoff", 0)).trim();
  const [first = "", ...rest] = handoff.split("\n");
  const closure = first.trim();
  const verifier = /^- [0-9]{4}-[0-9]{2}-[0-9]{2} · verifier · done · this card · proven$/.test(
    closure,
  );
  const merged = closure.includes(" · done · ") && closure.match(/#([1-9][0-9]*)/);
  if (verifier || merged) {
    return {
      text: JSON.stringify([criteria, rest.join("\n").trim(), ...projectTags]),
      completion: merged ? Number(merged[1]) : "verifier",
    };
  }
  return { text: JSON.stringify([criteria, handoff, ...projectTags]) };
}

export function matchesProof(read: CardRead, run: BotCardRun): boolean {
  if (
    !read.proofKey ||
    read.proofKey !== run.proof_key ||
    !read.checkContext ||
    read.checkContext !== run.check_context
  )
    return false;
  if (!run.head_oid) return read.completion === "verifier";
  return (
    read.completion === undefined ||
    (run.landing === "merged" && read.completion === run.landing_pr)
  );
}

/** The server freezes the request and top-level criteria. Evidence and ticks may change. */
export function predicateText(source: string): string | null {
  const lines = stripFrontMatter(withoutBom(source).replace(/\r\n|\r/g, "\n")).split("\n");
  const request = sectionText(lines, findSection(lines, "request", 0)).trim();
  const criteria = sectionText(lines, findSection(lines, "done when", 0));
  const items: string[] = [];
  for (const line of criteria.split("\n")) {
    const extra = line.trim();
    if (DONE_ITEM_RE.test(line)) {
      items.push(line.replace(DONE_ITEM_RE, "").trim());
    } else if (items.length && extra && !/^(?:- )?(?:run|see|shot|src):/.test(extra)) {
      items[items.length - 1] += "\n" + extra;
    }
  }
  return !request || !items.length || items.includes("")
    ? null
    : JSON.stringify([request, ...items]);
}

/** The card's body: BOM and front matter skipped, `<!-- -->` ignored per section. Never
 * throws. */
export function parseCardBody(source: string): CardBody {
  const normalized = withoutBom(source).replace(/\r\n|\r/g, "\n");
  const lines = stripFrontMatter(normalized).split("\n");
  const summary = sectionText(lines, findSection(lines, "summary", 0));
  const needsSection = findNeedsSection(lines, 0);
  const criteria = sectionText(lines, findSection(lines, "done when", 0)).trimEnd();
  const check = sectionText(lines, findSection(lines, "check", 0));
  const findings = check
    .split("\n")
    .filter((line) => !FINDINGS_VERDICT_RE.test(line.trim()))
    .join("\n")
    .trim();
  return {
    what: firstPrefixed(summary, "What:"),
    now: firstPrefixed(summary, "Now:"),
    needs: needsSection === null ? null : parseNeeds(sectionText(lines, needsSection)),
    done: parseDone(criteria),
    verdict: lastVerdict(verdictSpan(lines)),
    ...(criteria ? { criteria } : {}),
    ...(findings ? { findings } : {}),
  };
}

/** Local `YYYY-MM-DD` for a timestamp, matching the card date an answer writes. */
export function cardDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** One physical source line, terminator (if any) still attached, so `.join("")` is lossless. */
function splitKeepEnds(text: string): string[] {
  return text.length === 0 ? [] : text.split(/(?<=\n)/);
}

function lineParts(line: string): { content: string; eol: string } {
  const m = /\r?\n$/.exec(line);
  return m ? { content: line.slice(0, m.index), eol: m[0] } : { content: line, eol: "" };
}

function frontMatterEnd(lines: readonly string[]): number | null {
  if (lines.length === 0 || withoutBom(lineParts(lines[0] ?? "").content) !== "---") return null;
  for (let i = 1; i < lines.length; i++) {
    if (lineParts(lines[i] ?? "").content === "---") return i;
  }
  return null;
}

/** The writer's lines still include front matter (unlike the reader's, which
 * `stripFrontMatter` already removed); a line in there that looks like a fence or a heading must
 * never be mistaken for a real one, so every writer section search starts right after it. */
function bodyStart(lines: readonly string[]): number {
  const end = frontMatterEnd(lines);
  return end === null ? 0 : end + 1;
}

/** Index of the front matter's `status:` line, the last one when it is repeated (the line the
 * writer rewrites), or -1; `end` is `frontMatterEnd(lines)`. */
function statusLine(lines: readonly string[], end: number): number {
  let at = -1;
  for (let i = 1; i < end; i++) {
    if (lineParts(lines[i] ?? "").content.startsWith("status:")) at = i;
  }
  return at;
}

/** The value of a `status:` line, quotes and a trailing ` #` comment removed. */
function statusValue(line: string): string {
  return lineParts(line)
    .content.slice("status:".length)
    .trim()
    .replace(/\s+#.*$/, "")
    .replace(/^(["'])(.*)\1$/, "$2");
}

/** Rewrites `status:`/`modified:` in place; inserts `modified:` after `status:` when missing. */
function rewriteFrontMatter(lines: string[], status: string, date: string, eol: string): void {
  const end = frontMatterEnd(lines);
  if (end === null) throw new Error("missing_status");
  const statusAt = statusLine(lines, end);
  let modifiedAt = -1;
  for (let i = 1; i < end; i++) {
    if (lineParts(lines[i] ?? "").content.startsWith("modified:")) modifiedAt = i;
  }
  if (statusAt === -1) throw new Error("missing_status");
  lines[statusAt] = `status: ${status}${lineParts(lines[statusAt] ?? "").eol}`;
  if (modifiedAt === -1) {
    lines.splice(statusAt + 1, 0, `modified: ${date}${eol}`);
  } else {
    lines[modifiedAt] = `modified: ${date}${lineParts(lines[modifiedAt] ?? "").eol}`;
  }
}

/** True for each line that starts already inside an unterminated `<!-- -->` span. */
function commentMask(content: readonly string[]): boolean[] {
  let inside = false;
  return content.map((line) => {
    const wasInside = inside;
    let rest = lineParts(line).content;
    for (;;) {
      if (inside) {
        const closeAt = rest.indexOf("-->");
        if (closeAt === -1) break;
        inside = false;
        rest = rest.slice(closeAt + 3);
      } else {
        const openAt = rest.indexOf("<!--");
        if (openAt === -1) break;
        inside = true;
        rest = rest.slice(openAt + 4);
      }
    }
    return wasInside;
  });
}

function asNewLines(text: string, eol: string): string[] {
  return text.split("\n").map((line) => line + eol);
}

function answerText(answer: CardAnswer): string {
  switch (answer.kind) {
    case "decide":
      return `${answer.option.letter}. ${answer.option.label}`;
    case "reply":
      return answer.text;
    case "approve":
      return "Approved.";
    case "send_back":
      return `Sent back: ${answer.note}`;
    case "review":
      return "Moved to review.";
    case "cancel":
      return "Cancelled.";
  }
}

/** `text` with a backslash, which Markdown shows only inside code, in each `<!--` that nothing closes: it
 * would hide the rest of the card, the verifier's verdict included, up to the next `-->`. */
function withoutOpenComment(text: string): string {
  return text.replace(/<!--(?![\s\S]*-->)/g, "<\\!--");
}

/** The owner's answer as the card holds it. A pasted heading line gets a backslash, which Markdown
 * does not show: as a heading it would end the section, or be read in place of the card's own. */
export function ownerLineText(answer: CardAnswer, date: string): string {
  let fence = "";
  return `**Owner, ${date}:** ${withoutOpenComment(answerText(answer))}`
    .split("\n")
    .map((line) => {
      fence = fenceAfter(fence, line);
      return !fence && headingLevel(line) !== null ? `\\${line}` : line;
    })
    .join("\n");
}

function handoffLineText(answer: CardAnswer, date: string, seat: string | null): string {
  if (answer.kind === "approve") {
    return `- ${date} · owner · done · this card · approved on Kanban · none`;
  }
  if (answer.kind === "review") {
    return `- ${date} · owner · review · this card · moved to review as is on Kanban · none`;
  }
  if (answer.kind === "cancel") {
    return `- ${date} · owner · cancelled · this card · cancelled on Kanban · none`;
  }
  const continues = seat === null ? "" : `; ${seat} continues`;
  const raw = answer.kind === "send_back" ? answer.note : answerText(answer);
  const flat = withoutOpenComment(raw.replace(/\r?\n/g, " "));
  const verb = answer.kind === "send_back" ? "sent back" : "answered";
  return `- ${date} · owner · todo · this card · ${verb} on Kanban: ${flat}${continues} · none`;
}

/** First `## <name>` heading (any case) at or after `from`, to the next `#`/`##` line or EOF
 * Fence-aware: a heading-looking line inside a ``` fence neither starts nor ends a section.
 * Shared, so the reader and the writer always locate the same section; the writer passes
 * `bodyStart(lines)` so a line inside front matter is never mistaken for one. */
function findSection(
  lines: readonly string[],
  name: string,
  from: number,
): { start: number; end: number } | null {
  let fence = "";
  for (let i = from; i < lines.length; i++) {
    const content = lineParts(lines[i] ?? "").content;
    fence = fenceAfter(fence, content);
    if (fence || headingLevel(content) !== 2 || headingName(content).toLowerCase() !== name) {
      continue;
    }
    let end = lines.length;
    let endFence = "";
    for (let j = i + 1; j < lines.length; j++) {
      const inner = lineParts(lines[j] ?? "").content;
      endFence = fenceAfter(endFence, inner);
      if (!endFence && headingLevel(inner) !== null) {
        end = j;
        break;
      }
    }
    return { start: i, end };
  }
  return null;
}

/** The Needs section to read or to answer: the first `## Needs you`, else the first
 * `## Needs decision`. One shared rule, so the reader shows the exact section the writer answers. */
function findNeedsSection(
  lines: readonly string[],
  from: number,
): { start: number; end: number } | null {
  for (const name of NEEDS_NAMES) {
    const section = findSection(lines, name, from);
    if (section) return section;
  }
  return null;
}

/** True only when this section's own (comment-stripped) text parses with real options, same
 * rule the reader uses. A legacy/malformed section parses to `options: []`, and then the writer
 * must not drop any of its option-lookalike lines either (it shows as text + a reply box). */
function sectionHasOptions(content: readonly string[]): boolean {
  const text = withoutComments(content.map((line) => lineParts(line).content).join("\n"));
  return parseNeeds(text).options.length > 0;
}

/** Decide/Reply: drop option lines outside comments (only when the section parses with options),
 * insert after the last non-blank line. */
function appendOwnerLineAfterQuestion(
  content: readonly string[],
  ownerLines: readonly string[],
): string[] {
  const dropOptions = sectionHasOptions(content);
  const mask = commentMask(content);
  const kept = content.filter(
    (line, i) => !dropOptions || mask[i] || !OPTION_RE.test(lineParts(line).content.trim()),
  );
  let insertAt = 0; // front of `kept`: "after the heading" when nothing non-blank remains
  for (let i = 0; i < kept.length; i++) {
    if (lineParts(kept[i] ?? "").content.trim() !== "") insertAt = i + 1;
  }
  if (insertAt > 0) {
    // Line `insertAt - 1` may be the source's last line with no EOL; give it one before
    // joining the owner line on, or the two join onto one line with nothing between them.
    const last = lineParts(kept[insertAt - 1] ?? "");
    if (last.eol === "") {
      kept[insertAt - 1] = last.content + (lineParts(ownerLines[0] ?? "").eol || "\n");
    }
  }
  return [...kept.slice(0, insertAt), ...ownerLines, ...kept.slice(insertAt)];
}

function replaceSectionBody(
  ownerLines: readonly string[],
  eol: string,
  hasFollowingHeading: boolean,
): string[] {
  return hasFollowingHeading ? [...ownerLines, eol] : [...ownerLines];
}

function insertMissingNeedsSection(
  lines: string[],
  ownerLines: readonly string[],
  eol: string,
): void {
  const done = findSection(lines, "done when", bodyStart(lines));
  if (done) {
    lines.splice(done.start, 0, `## Needs you${eol}`, ...ownerLines, eol);
    return;
  }
  const last = lineParts(lines[lines.length - 1] ?? "");
  // A trailing whitespace-only line with no EOL is blank (trim() === "") but still needs a
  // separator pushed, or the pushed heading glues directly onto it with no newline between.
  if (lines.length > 0 && (last.content.trim() !== "" || last.eol === "")) {
    lines.push(eol);
  }
  lines.push(`## Needs you${eol}`, ...ownerLines);
}

/** `lines.splice(start, deleteCount, ...replacement)` without spreading `replacement` into the
 * call (a 100k+-line section's replacement array blew the engine's argument-count limit).
 * Array-literal spread has no such limit, so slice/concat first, then copy back into `lines` in
 * place (callers keep using the same array reference). */
function spliceReplace(
  lines: string[],
  start: number,
  deleteCount: number,
  replacement: readonly string[],
): void {
  const merged = [...lines.slice(0, start), ...replacement, ...lines.slice(start + deleteCount)];
  lines.length = 0;
  for (const line of merged) lines.push(line);
}

function applyNeedsSection(
  lines: string[],
  answer: CardAnswer,
  ownerLines: readonly string[],
  eol: string,
): void {
  const section = findNeedsSection(lines, bodyStart(lines));
  if (!section) {
    insertMissingNeedsSection(lines, ownerLines, eol);
    return;
  }
  const { start, end } = section;
  const replacement =
    answer.kind === "approve" || answer.kind === "send_back"
      ? replaceSectionBody(ownerLines, eol, end < lines.length)
      : appendOwnerLineAfterQuestion(lines.slice(start + 1, end), ownerLines);
  spliceReplace(lines, start + 1, end - (start + 1), replacement);
}

/** The first line at or after `from` (and before `end`) past a comment block right there. */
function skipLeadingComment(lines: readonly string[], from: number, end: number): number {
  if (
    from >= end ||
    !lineParts(lines[from] ?? "")
      .content.trimStart()
      .startsWith("<!--")
  ) {
    return from;
  }
  for (let i = from; i < end; i++) {
    if (lineParts(lines[i] ?? "").content.includes("-->")) return i + 1;
  }
  return end;
}

function applyHandoffSection(lines: string[], handoffLine: string): void {
  const section = findSection(lines, "handoff", bodyStart(lines));
  if (!section) {
    const eol = lineParts(handoffLine).eol || "\n";
    const last = lineParts(lines[lines.length - 1] ?? "");
    // A trailing whitespace-only line with no EOL is blank (trim() === "") but still needs a
    // separator pushed, or the pushed heading glues directly onto it with no newline between.
    if (lines.length > 0 && (last.content.trim() !== "" || last.eol === "")) {
      lines.push(eol);
    }
    lines.push(`## Handoff${eol}`, handoffLine);
    return;
  }
  const insertAt = skipLeadingComment(lines, section.start + 1, section.end);
  if (insertAt > 0) {
    // The line right before the insertion point may be the source's last line with no EOL
    // (e.g. a one-line comment right at EOF) - give it one first so it doesn't join onto handoffLine.
    const prev = lineParts(lines[insertAt - 1] ?? "");
    if (prev.eol === "") lines[insertAt - 1] = prev.content + (lineParts(handoffLine).eol || "\n");
  }
  lines.splice(insertAt, 0, handoffLine);
}

/**
 * Rewrites exactly `status:`/`modified:`, the Needs you body, and the top of Handoff.
 * Every other byte (BOM, CRLF, other sections, unknown front matter) is kept; new lines take the
 * source's own EOL. Throws when the front matter has no `status:` line.
 */
export function answerCard(
  source: string,
  answer: CardAnswer,
  date: string,
  seat: string | null,
): string {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = splitKeepEnds(source);
  // Review as is / Cancel card are the owner's own status change, not an answer to the Needs you
  // question: they leave that section exactly as written and skip straight to Handoff.
  if (answer.kind === "review" || answer.kind === "cancel") {
    rewriteFrontMatter(lines, answer.kind === "review" ? "review" : "cancelled", date, eol);
    applyHandoffSection(lines, handoffLineText(answer, date, seat) + eol);
    return lines.join("");
  }
  rewriteFrontMatter(lines, answer.kind === "approve" ? "done" : "todo", date, eol);
  const ownerLines = asNewLines(ownerLineText(answer, date), eol);
  // A code fence the owner leaves open would swallow every section below, so it is closed here.
  const open = closingFence(ownerLines.map((line) => lineParts(line).content));
  if (open) ownerLines.push(open + eol);
  applyNeedsSection(lines, answer, ownerLines, eol);
  applyHandoffSection(lines, handoffLineText(answer, date, seat) + eol);
  return lines.join("");
}

/**
 * The owner's Merge on the worktree page finished the card: `status: done`, `modified:` and one
 * Handoff line on top; Needs you and every other byte stay. Only from review: null unless the
 * `status:` line it would replace (the writer's own, the last one) reads `review`, which includes
 * a card with no closed front matter or no `status:` line.
 */
export function mergedCard(source: string, number: number, date: string): string | null {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = splitKeepEnds(source);
  const end = frontMatterEnd(lines);
  if (end === null) return null;
  const at = statusLine(lines, end);
  if (at === -1 || statusValue(lines[at] ?? "") !== "review") return null;
  rewriteFrontMatter(lines, "done", date, eol);
  applyHandoffSection(
    lines,
    `- ${date} · owner · done · this card · merged PR #${number} on its worktree page · none${eol}`,
  );
  return lines.join("");
}

/** Every `- ` line of the fence-aware `## Handoff` section (same `findSection`/`bodyStart` the
 * writer uses), BOM and EOL removed, each trimmed, in source order: newest first. */
function handoffEntries(source: string): string[] {
  const normalized = withoutBom(source).replace(/\r\n|\r/g, "\n");
  const lines = normalized.split("\n");
  const section = findSection(lines, "handoff", bodyStart(lines));
  if (!section) return [];
  const entries: string[] = [];
  for (let i = section.start + 1; i < section.end; i++) {
    const line = (lines[i] ?? "").trim();
    if (line.startsWith("- ")) entries.push(line);
  }
  return entries;
}

/**
 * The card's newest Handoff entry: the first `- ` line of the fence-aware `## Handoff` section
 * (same `findSection`/`bodyStart` the writer uses), BOM and EOL removed, trimmed. `seat` and
 * `status` are that line's second and third " · " fields, trimmed. Null when the section, the
 * line, or either field, is missing.
 */
export function newestHandoff(
  source: string,
): { line: string; seat: string; status: string } | null {
  const [line] = handoffEntries(source);
  if (line === undefined) return null;
  const fields = line.split(" · ");
  const seat = fields[1];
  const status = fields[2];
  if (seat === undefined || status === undefined) return null;
  return { line, seat: handoffSeatName(seat), status: status.trim() };
}

/** The decision list is descriptive only. A merge also needs the server's record. */
export function cardDecisions(
  source: string,
  nowMs: number,
  merged: boolean,
  record?: { number: number; at: string },
): string[] {
  const first = new Date(nowMs);
  first.setDate(first.getDate() - 6);
  const from = cardDate(first.getTime());
  const through = cardDate(nowMs);
  const decisions = handoffEntries(source).filter((line) => {
    const [stamp, seat, status] = line.split(" · ");
    const day = stamp?.slice(2, 12) ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day > through) return false;
    return (
      /\bassumed:/i.test(line) ||
      (seat === "chief" && /\banswered:/i.test(line)) ||
      (merged && !record && status === "done" && /\b(?:merged|PR\s*#\d+)\b/i.test(line))
    );
  });
  if (merged && record) {
    const date = cardDate(Date.parse(record.at));
    if (date >= from && date <= through)
      decisions.unshift(`- ${date} · merged PR #${record.number}`);
  }
  return decisions;
}

export function hasReplanned(source: string): boolean {
  return handoffEntries(source).some((line) => /\breplanned:/i.test(line));
}

function handoffSeatName(seat: string): string {
  return seat.trim() === "checker" ? "verifier" : seat.trim();
}

/** The seat the card's newest Handoff line hands it to: that line's seat when its status is `todo`
 * and the seat is not `owner` or `verifier`, else null. */
export function handOffSeat(source: string): string | null {
  const newest = newestHandoff(source);
  if (newest === null || newest.status !== "todo") return null;
  return newest.seat === "owner" || newest.seat === "verifier" ? null : newest.seat;
}

const WAIT_LINK_RE = /\[\[([^[\]|#\n]+)(?:#[^[\]|\n]+)?(?:\|[^[\]]+)?\]\]/g;

const WAIT_ITEM_RE = /^[ \t]+-(?:[ \t]|$)/;
const WAIT_EMPTY_RE = /^(?:""|''|\[\]|\s)*$/;

/** What a card's front matter says in its last `waits:` line: the link names in order, trimmed,
 * each once; `raw`, the value as written (a block list's items joined by a space), trimmed; and
 * `unreadable`, true when `raw` is not empty (nothing, `""`, `''` or `[]`) yet gives no name. Only
 * the front matter is read (first line `---` to the next `---`, none gives no waits); BOM and CRLF
 * are removed; `#heading` and `|alias` parts are dropped. An empty value is followed by a block
 * list: the indented `- item` lines up to the first line that is not one. */
export function waitsLine(source: string): { names: string[]; raw: string; unreadable: boolean } {
  const none = { names: [], raw: "", unreadable: false };
  const lines = withoutBom(source)
    .replace(/\r\n|\r/g, "\n")
    .split("\n");
  const end = frontMatterEnd(lines);
  if (end === null) return none;
  let at = -1;
  for (let i = 1; i < end; i++) {
    if ((lines[i] ?? "").startsWith("waits:")) at = i;
  }
  if (at < 0) return none;
  const parts = [(lines[at] ?? "").slice("waits:".length).trim()];
  if (parts[0] === "") {
    for (let i = at + 1; i < end && WAIT_ITEM_RE.test(lines[i] ?? ""); i++) {
      parts.push((lines[i] ?? "").replace(WAIT_ITEM_RE, "").trim());
    }
  }
  const raw = parts.join(" ").trim();
  const names = new Set<string>();
  for (const m of raw.matchAll(WAIT_LINK_RE)) {
    const name = (m[1] ?? "").trim();
    if (name !== "") names.add(name);
  }
  return { names: [...names], raw, unreadable: names.size === 0 && !WAIT_EMPTY_RE.test(raw) };
}

/** The names a card's `waits:` line links (see `waitsLine`). */
export function cardWaits(source: string): string[] {
  return waitsLine(source).names;
}

/** The trimmed name a waits link uses for a live or archived card. */
export function nameOf(ref: string): string {
  return ref
    .slice(ref.lastIndexOf("/") + 1)
    .replace(/\.(md|markdown)$/iu, "")
    .trim();
}

/** Resolve a waits link to its exact .md filename or one unambiguous alias.
 * A null entry holds the wait even if the archive has a completed namesake. */
export function cardsByName<T extends { ref: string }>(rows: Iterable<T>): Map<string, T | null> {
  const cards = new Map<string, T | null>();
  for (const row of rows) {
    const name = nameOf(row.ref);
    const previous = cards.get(name);
    const exact = `/${name}.md`;
    if (previous === undefined || row.ref.endsWith(exact)) {
      cards.set(name, row);
    } else if (previous && previous.ref !== row.ref && !previous.ref.endsWith(exact)) {
      cards.set(name, null);
    }
  }
  return cards;
}

/**
 * The text a card's review key hashes: the card's Handoff entries that
 * split on " · " into at least three fields (the way `newestHandoff` reads seat and status) and
 * whose trimmed seat (the second field) is not `verifier`, each trimmed, in order (newest first),
 * joined by "\n". A non-entry line (such as a "- Verdict: FAIL" bullet) and the Verifier's own
 * entries never change the key; a repeated worker entry above them still does. Null when no such
 * line remains.
 */
export function handoffKeyText(source: string, skipFirst = false): string | null {
  const entries = handoffEntries(source)
    .slice(skipFirst ? 1 : 0)
    .filter((line) => {
      const fields = line.split(" · ");
      const seat = fields[1];
      return fields.length >= 3 && seat !== undefined && handoffSeatName(seat) !== "verifier";
    });
  return entries.length === 0 ? null : entries.join("\n");
}
