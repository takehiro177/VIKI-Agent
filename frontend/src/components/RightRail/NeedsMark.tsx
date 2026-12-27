/**
 * The Work tab's "Needs you" mark: a narrow exclamation stroke. `StateMark`'s own icon is 14 px
 * wide, too much beside a tab's name on a 240 px sidebar; this one is 4 px wide. The words stay for assistive tech.
 */
import type { ReactElement } from "react";
import { t } from "../../i18n/t";
import "./NeedsMark.css";

export function NeedsMark(): ReactElement {
  return (
    <span className="needs-mark">
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox="6 1.5 4 13"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <path d="M8 3v6.5 M8 12.6h.01" />
      </svg>
      <span className="sr-only">{t("live_now.state.needs")}</span>
    </span>
  );
}
