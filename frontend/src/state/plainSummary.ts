function linkLabels(text: string): string {
  const link = /\[([^[\]\n]*)\]\(/g;
  let result = "";
  let start = 0;
  for (let match = link.exec(text); match; match = link.exec(text)) {
    let depth = 1;
    for (let i = link.lastIndex; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) {
        result += text.slice(start, match.index) + match[1];
        start = i + 1;
        link.lastIndex = start;
        break;
      }
    }
    if (depth > 0) break;
  }
  return result + text.slice(start);
}

/** A summary as plain text: `[[Note|alias]]` reads "alias", `[[Note]]` reads "Note", links read as
 * their text, inline code reads as written and the inline marks `**`, `*`, `_` are dropped. */
export function plainSummary(text: string): string {
  // Inline code is not Markdown, so the rules below see only its index, between two NULs: a
  // summary holds no control character (`parseOverviewNote`).
  const codes: string[] = [];
  const marked = text.replace(
    /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g,
    (_m, _ticks, code: string) => `\0${codes.push(code) - 1}\0`,
  );
  return linkLabels(marked)
    .replace(
      /\[\[([^[\]|#\n]+)(?:#[^[\]|\n]*)?(?:\|([^[\]]+))?\]\]/g,
      (_m, name: string, alias?: string) => (alias ?? name).trim(),
    )
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/\*(?!\s)([^*\n]+)(?<!\s)\*/g, "$1")
    .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, "$1$2")
    .split("\0")
    .map((part, index) => (index % 2 ? codes[Number(part)] : part))
    .join("");
}
