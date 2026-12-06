/** One check result as a mark: the pull request card and the branch tree draw it the same way.
 * The glyph is hidden from screen readers; `label` gives them the words where the row has none. */
import type { ReactElement } from "react";
import "./WorkPullRequest.css";

export type CheckState = "passed" | "failed" | "running";

const CHAR: Record<CheckState, string> = { passed: "✓", failed: "✗", running: "○" };

export interface CheckGlyphProps {
  state: CheckState;
  label?: string;
}

export function CheckGlyph({ state, label }: CheckGlyphProps): ReactElement {
  const glyph = (
    <span className={`work-pr-glyph is-${state}`} aria-hidden="true">
      {CHAR[state]}
    </span>
  );
  if (!label) return glyph;
  return (
    <>
      {glyph}
      <span className="sr-only">{label}</span>
    </>
  );
}
