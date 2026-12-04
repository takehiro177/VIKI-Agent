/** Files tab layout: the chat's sources, then its code folder, or a one-line empty state; then a Bot's
 * "Written by" section. */
import type { ReactElement, ReactNode } from "react";

export interface FilesTabProps {
  sources?: ReactNode;
  /** The chat's code folder: its quick open and file tree. */
  folder?: ReactNode;
  /** The subject is a shared thread: its turns run in the Bots' own chats, so no rows are drawn. */
  thread?: boolean | undefined;
  /** A Bot's "Written by" section, drawn after the sources or the empty line, never with `thread`. */
  written?: ReactNode;
}

export function FilesTab({ sources, folder, thread, written }: FilesTabProps): ReactElement {
  if (thread)
    return (
      <p className="rail-empty">
        A shared thread lists no files: each Bot's turn keeps them in its own chat.
      </p>
    );
  return (
    <>
      {sources || folder ? (
        <>
          {sources}
          {folder}
        </>
      ) : (
        <p className="rail-empty">No files in this chat yet.</p>
      )}
      {written}
    </>
  );
}
