/**
 * The Work tab's "Needs you" mark: a narrow exclamation stroke. `StateMark`'s own icon is 14 px
 * wide, which on a 240 px sidebar wraps the fourth tab onto a second row; this one is 4 px wide
 * (see the width sum under `.rail-tab-mark` in RailTabs.css). The words stay for assistive tech.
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
