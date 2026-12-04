import type { ReactNode } from "react";
import "./RightRail.css";

export interface RightRailProps {
  /** Content pinned above the scrolling details; the frame holds Needs you above the tabs. */
  pinned?: ReactNode;
  children?: ReactNode;
}

/** The right rail frame: pinned content, then the scrolling details the caller supplies
 * (labelled sections, see RailSection, or the tab strip).
 *
 * Below 1280px viewport width (or at 200% zoom in a 1440px window) it is not docked but opened
 * as a drawer from the top bar's VIKI panel toggle — Shell renders it inside RailDrawer and
 * useLayoutMode decides which. A `display: none` media rule here would leave the gates,
 * routines, tiles and VIKI's own status on the page with no way to reach them, so this
 * component says nothing about the viewport. */
export function RightRail({ pinned, children }: RightRailProps) {
  return (
    <aside className="right-rail" data-region="right-rail">
      {pinned ? <div className="right-rail-pinned">{pinned}</div> : null}
      <div className="right-rail-details">{children}</div>
    </aside>
  );
}
