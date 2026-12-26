/**
 * One window of a text file, as the server's page routes answer it (server:
 * src/viki_agent/text_pages.py `page_json`). Code file and vault note routes share this
 * shape. `text` is null exactly when `reason` is set.
 */
export const TEXT_PAGE_BYTES = 1_048_576;

export type TextPageReason = "binary" | "unsupported_encoding";

export interface TextPage {
  size: number;
  start: number;
  end: number;
  text: string | null;
  reason: TextPageReason | null;
}

const KEYS = ["size", "start", "end", "text", "reason"];

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Check a page body; any other shape throws `invalid_response`. */
export function parseTextPage(body: unknown): TextPage {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("invalid_response");
  }
  const value = body as Record<string, unknown>;
  const { size, start, end, text, reason } = value;
  if (Object.keys(value).length !== KEYS.length || !KEYS.every((key) => key in value)) {
    throw new Error("invalid_response");
  }
  if (!integer(size) || !integer(start) || !integer(end)) throw new Error("invalid_response");
  if (!(start >= 0 && start <= end && end <= size) || end - start > TEXT_PAGE_BYTES) {
    throw new Error("invalid_response");
  }
  if (reason !== null && reason !== "binary" && reason !== "unsupported_encoding") {
    throw new Error("invalid_response");
  }
  if (text !== null && (typeof text !== "string" || text.length > TEXT_PAGE_BYTES)) {
    throw new Error("invalid_response");
  }
  if ((text === null) === (reason === null)) throw new Error("invalid_response");
  return { size, start, end, text, reason };
}
