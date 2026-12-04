/** Files tab layout: the chat's sources, or a one-line empty state. */
import type { ReactElement, ReactNode } from "react";

export interface FilesTabProps {
  sources?: ReactNode;
  /** The subject is a shared thread: its turns run in the Bots' own chats, so no rows are drawn. */
  thread?: boolean | undefined;
}

export function FilesTab({ sources, thread }: FilesTabProps): ReactElement {
  if (thread)
    return (
      <p className="rail-empty">
        A shared thread lists no files: each Bot's turn keeps them in its own chat.
      </p>
    );
  if (sources) return <>{sources}</>;
  return <p className="rail-empty">No files in this chat yet.</p>;
}
