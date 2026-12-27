import type { CodeDiff } from "../../clients/code/codeApi";
import "./CodeViews.css";

const REASONS = {
  binary: "Binary file: no text diff.",
  too_large: "This file is over 1 MiB, so no diff is shown.",
  no_commits: "The repository has no commits yet.",
  no_diff: "No changes against HEAD.",
  unsupported_encoding: "This file's encoding is not supported, so no diff is shown.",
};

/** A diff shows at most this many rows; a longer one is cut with words saying so. */
const MAX_DIFF_ROWS = 5000;

// Header lines (`--- a/x`) look like changed lines, so only text after a file's first `@@` is
// classified by its first character.
function lineClasses(lines: string[]): string[] {
  let inHunk = false;
  return lines.map((line) => {
    if (line.startsWith("diff ")) inHunk = false;
    if (line.startsWith("@@")) inHunk = true;
    if (!inHunk) return "diff-meta";
    if (line.startsWith("@@")) return "diff-hunk";
    if (line.startsWith("+")) return "diff-add";
    if (line.startsWith("-")) return "diff-del";
    if (line.startsWith("\\")) return "diff-meta";
    return "diff-ctx";
  });
}

/** A carriage return inside a line shows as a mark, so a change of line endings is visible. */
function withMarks(line: string) {
  const parts = line.split("\r");
  if (parts.length === 1) return line;
  return parts.flatMap((part, i) =>
    i === 0
      ? [part]
      : [
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are a fixed split of one line
          <span key={`cr${i}`} className="diff-cr" role="img" aria-label="carriage return">
            ␍
          </span>,
          part,
        ],
  );
}

export function DiffView({ diff }: { diff: CodeDiff }) {
  if (diff.text === null) {
    return (
      <section className="code-diff">
        {diff.reason !== null ? <p className="code-reason">{REASONS[diff.reason]}</p> : null}
      </section>
    );
  }
  // Only a newline starts a row: a carriage return stays in its line, where it is marked.
  const all = diff.text.split("\n");
  if (all.length > 1 && all[all.length - 1] === "") all.pop();
  const lines = all.length > MAX_DIFF_ROWS ? all.slice(0, MAX_DIFF_ROWS) : all;
  const classes = lineClasses(lines);
  return (
    <section className="code-diff">
      {lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines are a fixed split of one text
        <pre key={i} className={classes[i]}>
          {withMarks(line)}
        </pre>
      ))}
      {all.length > lines.length && (
        <p className="code-reason">
          {`Showing the first ${MAX_DIFF_ROWS.toLocaleString("en-US")} lines of ${all.length.toLocaleString("en-US")}.`}
        </p>
      )}
    </section>
  );
}
