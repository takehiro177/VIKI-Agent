import type { ReactNode } from "react";
import "./StatusBar.css";

export interface StatusBarProps {
  /** The git chip (components/StatusBar/GitChip.tsx), rendered first. */
  git?: ReactNode;
  notice?: string;
  /** The plan-limit meter (`components/StatusBar/PlanLimitMeter.tsx`), after the notice. */
  planLimit?: ReactNode;
}

/** Chat status keeps Git, current notices and the active agent's reported plan usage. */
export function StatusBar({ git, notice, planLimit }: StatusBarProps) {
  return (
    <footer className="statusbar mono" data-region="statusbar">
      {git}
      {notice ? <span>{notice}</span> : null}
      {planLimit}
    </footer>
  );
}
