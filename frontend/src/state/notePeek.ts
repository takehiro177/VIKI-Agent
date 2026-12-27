import { plainSummary } from "./plainSummary";

export interface NotePeek {
  title: string;
  summary: string | null;
  modified: string | null;
  confidence: string | null;
}

/** A `#tag` is text: a heading needs a space. */
const HEADING = /^#{1,6}(?:\s|$)/;

/**
 * Extract peek information from a note's text and frontmatter.
 * @param text - The full text content of the note
 * @param frontmatter - A key-value mapping from the YAML frontmatter
 * @param title - The display title of the note
 * @returns NotePeek with extracted title, summary, modified, and confidence
 */
export function peekNote(
  text: string,
  frontmatter: Record<string, string>,
  title: string,
): NotePeek {
  return {
    title,
    summary: extractSummary(text),
    modified: extractFrontmatterField(frontmatter, "modified", 32),
    confidence: extractFrontmatterField(frontmatter, "confidence", 16),
  };
}

/**
 * Extract the summary from note text.
 * Finds the first line matching `^##\s+Summary\s*$` (case-insensitive),
 * then collects non-blank lines until the next blank line or heading.
 * Collapses whitespace and cuts at 280 code points with "…".
 */
function extractSummary(text: string): string | null {
  const lines = text.split(/\r?\n/);

  let summaryIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line && /^##\s+summary\s*$/i.test(line)) {
      summaryIndex = i;
      break;
    }
  }

  if (summaryIndex === -1) return null;

  let contentStart = summaryIndex + 1;
  while (contentStart < lines.length && lines[contentStart]?.trim() === "") {
    contentStart++;
  }

  if (contentStart >= lines.length) return null;
  const nextLine = lines[contentStart];
  if (nextLine && HEADING.test(nextLine)) return null;

  const contentLines: string[] = [];
  for (let i = contentStart; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) break;

    if (line.trim() === "") break;

    if (HEADING.test(line)) break;

    contentLines.push(line);
  }

  if (contentLines.length === 0) return null;

  // Join lines, collapse whitespace and drop the Markdown marks, as the note's card does
  let summary = plainSummary(
    contentLines
      .join("\n")
      .replace(/[\s\0]+/g, " ")
      .trim(),
  );

  const codePoints = Array.from(summary);
  if (codePoints.length > 280) {
    summary = codePoints.slice(0, 280).join("") + "…";
  }

  return summary;
}

/**
 * Extract a field from frontmatter, trim it, remove one pair of surrounding quotes,
 * and truncate to maxLength. Returns null if empty after processing.
 */
function extractFrontmatterField(
  frontmatter: Record<string, string>,
  field: string,
  maxLength: number,
): string | null {
  let value = frontmatter[field];
  if (!value) return null;

  value = value.trim();

  if (
    value.length >= 2 &&
    ((value[0] === '"' && value[value.length - 1] === '"') ||
      (value[0] === "'" && value[value.length - 1] === "'"))
  ) {
    value = value.slice(1, -1);
  }

  value = value.trim();

  if (!value) return null;

  return value.substring(0, maxLength);
}
