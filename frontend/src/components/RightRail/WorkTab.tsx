/** Work tab layout: vault tiles, the uncommitted count, then the code folder. */
import type { ReactElement, ReactNode } from "react";
import "./RailSections.css";

export interface WorkTabProps {
  tiles?: ReactNode;
  /** Count of vault changes not yet committed to git. */
  uncommitted?: number;
  code?: ReactNode;
}

export function WorkTab({ tiles, uncommitted, code }: WorkTabProps): ReactElement {
  const showUncommitted = uncommitted !== undefined && uncommitted > 0;
  if (!tiles && !code && !showUncommitted) {
    return <p className="rail-empty">No vault or code folder to show.</p>;
  }
  return (
    <>
      {tiles}
      {showUncommitted ? (
        <p className="rail-uncommitted" title="Vault changes not yet committed to git">
          {uncommitted} uncommitted
        </p>
      ) : null}
      {code}
    </>
  );
}
