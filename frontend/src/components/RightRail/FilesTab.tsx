/** Files tab layout: the chat's sources, or a one-line empty state. */
import type { ReactElement, ReactNode } from "react";

export interface FilesTabProps {
  sources?: ReactNode;
}

export function FilesTab({ sources }: FilesTabProps): ReactElement {
  if (sources) return <>{sources}</>;
  return <p className="rail-empty">No files in this chat yet.</p>;
}
