// SessionRoots.context appends one line of path data after the optional handoff.
// Only recognize the complete generated suffix. A partial quotation stays visible.
export function withoutFolderContext(text: string): string {
  const start = "\nSelected projects for this conversation:\n";
  const end = "\nNative permissions govern access to these folders.";
  if (!text.endsWith(end)) return text;
  // A message with a picture and no words is this block alone, with no line break before it.
  const lines = `\n${text}`;
  const index = lines.lastIndexOf(start);
  if (index < 0) return text;
  try {
    const folders = JSON.parse(lines.slice(index + start.length, -end.length));
    if (
      typeof folders?.primary_cwd === "string" &&
      Object.keys(folders).length === 2 &&
      Array.isArray(folders.additional_folders) &&
      folders.additional_folders.length &&
      folders.additional_folders.every((path: unknown) => typeof path === "string")
    )
      return lines.slice(1, Math.max(index, 1));
  } catch {
    return text;
  }
  return text;
}

/** Whether `rest`, the end of a sent text, is only that suffix. */
export function isFolderContext(rest: string): boolean {
  return withoutFolderContext(`.${rest}`) === "." && rest !== "";
}
