/**
 * Work tab layout: vault tiles, notes, shared projects, the code folder, then the pull request and
 * branch sections. Each slot is a node the caller builds; a falsy slot draws nothing.
 */
import type { ReactElement, ReactNode } from "react";
import "./RailSections.css";

export interface WorkTabProps {
  tiles?: ReactNode;
  /** Count of vault changes not yet committed to git. Shown only while `notes` is absent. */
  uncommitted?: number;
  notes?: ReactNode;
  shared?: ReactNode;
  code?: ReactNode;
  pull?: ReactNode;
  branch?: ReactNode;
  /** The project's branch tree, after the branch sections. */
  tree?: ReactNode;
}

export function WorkTab({
  tiles,
  uncommitted,
  notes,
  shared,
  code,
  pull,
  branch,
  tree,
}: WorkTabProps): ReactElement {
  const showUncommitted = !notes && uncommitted !== undefined && uncommitted > 0;
  if (!tiles && !notes && !shared && !code && !pull && !branch && !tree && !showUncommitted) {
    return <p className="rail-empty">No vault or project to show.</p>;
  }
  return (
    <>
      {tiles}
      {notes}
      {showUncommitted ? (
        <p className="rail-uncommitted" title="Vault changes not yet committed to git">
          {uncommitted} uncommitted
        </p>
      ) : null}
      {shared}
      {code}
      {pull}
      {branch}
      {tree}
    </>
  );
}
