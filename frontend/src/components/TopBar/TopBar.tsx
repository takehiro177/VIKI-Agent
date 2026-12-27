import { type ReactNode, useId } from "react";
import { tf } from "../../i18n/t";
import { useIdentity } from "../Avatar/identity";
import { TileWordmark } from "../Brand/TileWordmark";
import "./TopBar.css";

/** One rail's drawer toggle: shown only for a rail this window is too narrow to dock. */
export interface RailToggle {
  open: boolean;
  onToggle: () => void;
  /** When above 0, a dot appears on the toggle to show that something needs attention. */
  attention?: number;
}

export interface TopBarProps {
  /** The drawer toggles. A rail that is docked supplies none, and none is drawn: the
   * top bar never offers to open something already on screen. */
  rails?: { left?: RailToggle; right?: RailToggle };
  /** The app menu, rendered last in `.topbar-right`. */
  appMenu?: ReactNode;
}

/** The app's top bar: identity, the app menu and the drawer toggles. Navigation and New session
 * live in the app's sidebar.
 *
 * Below 1280 it carries the VIKI panel's drawer toggle, and below 800 the sessions drawer's as
 * well. */
export function TopBar({ rails, appMenu }: TopBarProps) {
  const { assistantName, profile } = useIdentity();
  const leftRailDescriptionId = useId();
  const rightRailDescriptionId = useId();
  const leftAttention = rails?.left?.attention ?? 0;
  return (
    <header className="topbar" data-region="topbar">
      {rails?.left ? (
        <button
          type="button"
          className="rail-toggle"
          data-region="left-rail-toggle"
          aria-label="Sessions and agents"
          aria-expanded={rails.left.open}
          aria-haspopup="dialog"
          {...(leftAttention > 0
            ? {
                "aria-describedby": leftRailDescriptionId,
                title: `${leftAttention} waiting for you`,
              }
            : {})}
          onClick={rails.left.onToggle}
        >
          <svg className="ico" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
          </svg>
          {leftAttention > 0 ? <span className="rail-toggle-dot" aria-hidden="true" /> : null}
        </button>
      ) : null}
      {rails?.left && leftAttention > 0 ? (
        <span id={leftRailDescriptionId} className="sr-only">
          {tf("shell.rail.waiting", { n: leftAttention })}
        </span>
      ) : null}
      <div className="wordmark" data-region="wordmark">
        {assistantName === "VIKI" && !profile ? (
          <TileWordmark size="small" title="VIKI Agent" />
        ) : (
          assistantName
        )}
      </div>
      <div className="topbar-right" {...(appMenu ? { "data-region": "utilities" } : {})}>
        {rails?.right ? (
          <button
            type="button"
            className="rail-toggle"
            data-region="right-rail-toggle"
            aria-label="VIKI panel"
            aria-expanded={rails.right.open}
            aria-haspopup="dialog"
            {...(rails.right.attention !== undefined && rails.right.attention > 0
              ? {
                  "aria-describedby": rightRailDescriptionId,
                  title: `${rails.right.attention} waiting for you`,
                }
              : {})}
            onClick={rails.right.onToggle}
          >
            <svg className="ico" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
              <path d="M10 3v10" />
            </svg>
            {rails.right.attention !== undefined && rails.right.attention > 0 ? (
              <span className="rail-toggle-dot" aria-hidden="true" />
            ) : null}
          </button>
        ) : null}
        {rails?.right?.attention !== undefined && rails.right.attention > 0 ? (
          <span id={rightRailDescriptionId} className="sr-only">
            {tf("shell.rail.waiting", { n: rails.right.attention })}
          </span>
        ) : null}
        {appMenu}
      </div>
    </header>
  );
}
