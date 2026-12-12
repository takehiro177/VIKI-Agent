/** One check result as a mark: the pull request card and the branch tree draw it the same way.
 * The icon is hidden from screen readers; `label` gives them the words where the row has none. */
import type { ReactElement } from "react";
import { Icon, type IconName } from "../Icon/Icon";
import "./WorkPullRequest.css";

export type CheckState = "passed" | "failed" | "running";

const ICON: Record<CheckState, IconName> = {
  passed: "check",
  failed: "close",
  running: "statusTodo",
};

export interface CheckGlyphProps {
  state: CheckState;
  label?: string;
}

export function CheckGlyph({ state, label }: CheckGlyphProps): ReactElement {
  const glyph = (
    <span className={`work-pr-glyph is-${state}`} aria-hidden="true">
      <Icon name={ICON[state]} size={12} />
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
