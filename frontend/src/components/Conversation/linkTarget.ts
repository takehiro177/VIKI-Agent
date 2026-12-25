import { Children, type ReactNode } from "react";

interface LinkTarget {
  href: string;
  host: string;
  refused: boolean;
}

// Keep the literal prefixes and whitespace rules of server.py's _valid_open_url.
const SAFE_PREFIXES = ["http://", "https://", "mailto:"];
// biome-ignore lint/suspicious/noControlCharactersInRegex: open.url refuses control characters
const UNSAFE_URL_CHARS = /[\s\x00-\x1f\x7f-\x9f\\]/;

export function linkTarget(href: string): LinkTarget | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const lower = href.toLowerCase();
  return {
    href,
    host: url.protocol === "mailto:" ? "" : url.hostname,
    refused:
      UNSAFE_URL_CHARS.test(href) ||
      !SAFE_PREFIXES.some((prefix) => lower.startsWith(prefix)) ||
      url.username !== "" ||
      url.password !== "",
  };
}

export function looksLikeAddress(text: string): string | null {
  const token = text.match(
    /(?:^|[^\p{L}\p{N}.-])(https?:\/\/[^\s<>()]+|(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+)/iu,
  )?.[1];
  if (!token) return null;
  const href = /^https?:\/\//i.test(token) ? token : `https://${token}`;
  return linkTarget(href)?.host ?? null;
}

export function plainText(children: ReactNode): string | null {
  const parts = Children.toArray(children);
  if (!parts.length || parts.some((part) => typeof part !== "string" && typeof part !== "number")) {
    return null;
  }
  return parts.join("");
}
