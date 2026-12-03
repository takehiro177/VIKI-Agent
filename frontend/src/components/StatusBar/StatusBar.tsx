import type { ReactNode } from "react";
import "./StatusBar.css";

export interface VaultCounts {
  knowledge: number;
  sources: number;
  inbox: number;
}

export interface StatusBarProps {
  vaultCounts?: VaultCounts;
  /** The git chip (components/StatusBar/GitChip.tsx), rendered first. */
  git?: ReactNode;
  notice?: string;
  /** The plan-limit meter (`components/StatusBar/PlanLimitMeter.tsx`), after the notice. */
  planLimit?: ReactNode;
}

/** The bottom status bar. Every field is optional; anything absent is simply omitted
 * (no placeholder dashes) rather than guessed at. */
export function StatusBar({ vaultCounts, git, notice, planLimit }: StatusBarProps) {
  return (
    <footer className="statusbar mono" data-region="statusbar">
      {git}
      {vaultCounts ? (
        <span>
          {vaultCounts.knowledge} knowledge · {vaultCounts.sources} sources · inbox{" "}
          {vaultCounts.inbox}
        </span>
      ) : null}
      {notice ? <span>{notice}</span> : null}
      {planLimit}
    </footer>
  );
}
