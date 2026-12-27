/**
 * A vault note drawn as a file tab, read when it mounts and again when it is opened again. Edit
 * hands a whole note to the Vault view, where saving, conflicts and recovery live. An oversized
 * note opens as read-only pages.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { VaultReadApi } from "../../state/vaultApi";
import { MAX_MARKDOWN_BYTES, Markdown } from "../Conversation/Markdown";
import { Loading } from "../Loading/Loading";
import { readerBody } from "./readerBody";
import {
  canPageNote,
  displayTitle,
  type Note,
  noteResult,
  PagedNote,
  useNoteRefresh,
} from "./VaultBrowser";
import { linkWikilinks } from "./wikilinks";
import "./VaultBrowser.css";

export interface VaultNoteTabProps {
  api: Pick<VaultReadApi, "note" | "notePage" | "noteVersion">;
  workspaceId: string;
  ref: string;
  onOpenUrl: (url: string) => void;
  onOpenNote: (ref: string) => void;
  /** The Edit button: the note belongs in the Vault view. */
  onEdit: (ref: string) => void;
  /** Given for a preview tab: its Keep open. */
  onKeep?: () => void;
  /** Raised each time the open tab is opened again; the note is read again. */
  reread?: number;
}

type Read =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "large" }
  | { phase: "ready"; note: Note };

export function VaultNoteTab({
  api,
  workspaceId,
  ref,
  onOpenUrl,
  onOpenNote,
  onEdit,
  onKeep,
  reread = 0,
}: VaultNoteTabProps) {
  const [read, setRead] = useState<Read>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const refresh = () => setAttempt((n) => n + 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` and `reread` ask to read again.
  useEffect(() => {
    const controller = new AbortController();
    // This note's shown text stays until the new read lands, and the scroll position with it.
    setRead((shown) =>
      shown.phase === "ready" && shown.note.ref === ref ? shown : { phase: "loading" },
    );
    api.note(workspaceId, ref, controller.signal).then(
      (raw) => {
        if (controller.signal.aborted) return;
        try {
          setRead({ phase: "ready", note: noteResult(raw, ref).note });
        } catch {
          setRead({ phase: "error" });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setRead({ phase: canPageNote(api, ref, error) ? "large" : "error" });
      },
    );
    return () => controller.abort();
  }, [api, workspaceId, ref, attempt, reread]);

  const note = read.phase === "ready" ? read.note : null;
  useNoteRefresh(api, workspaceId, note ? ref : null, note?.version, refresh);
  const title = note ? (note.displayMetadata?.display_title ?? displayTitle(note)) : ref;
  // As the Vault view's reader builds it: below its properties the body's own first line drops
  // when it repeats the title above it, and a wikilink is a button only where the server resolved it.
  const text = useMemo(() => {
    if (!note) return "";
    const body = readerBody(note.text, title);
    const linked = linkWikilinks(body, (target) =>
      note.links.some(
        (link) =>
          link.target === target &&
          (link.state === "resolved" || link.state === "ambiguous") &&
          link.candidates.length > 0,
      ),
    );
    return new TextEncoder().encode(linked).byteLength > MAX_MARKDOWN_BYTES ? body : linked;
  }, [note, title]);
  const openLink = useCallback(
    (target: string) => {
      const first = note?.links.find(
        (link) =>
          link.target === target &&
          (link.state === "resolved" || link.state === "ambiguous") &&
          link.candidates.length > 0,
      )?.candidates[0];
      if (first) onOpenNote(first);
    },
    [note, onOpenNote],
  );

  return (
    <section className="code-preview" aria-label="Vault note">
      <header className="code-preview-heading">
        <h2>{title}</h2>
        <div className="code-preview-actions">
          {onKeep && (
            <>
              <span className="file-tab-preview-note">Preview · the next file replaces it</span>
              <button type="button" className="btn txt sm" onClick={onKeep}>
                Keep open
              </button>
            </>
          )}
          {read.phase !== "large" && (
            <button type="button" className="btn txt sm" onClick={() => onEdit(ref)}>
              Edit
            </button>
          )}
        </div>
      </header>
      <div className="code-preview-content">
        {read.phase === "loading" && <Loading>Loading…</Loading>}
        {read.phase === "error" && (
          <>
            <p role="alert">This note could not be read.</p>
            <button type="button" className="btn txt sm" onClick={refresh}>
              Retry
            </button>
          </>
        )}
        {read.phase === "large" && (
          <PagedNote
            api={api}
            workspaceId={workspaceId}
            noteRef={ref}
            onChange={refresh}
            {...(onKeep ? { onKeep } : {})}
          />
        )}
        {note && (
          <div className="vault-note-content">
            <Markdown text={text} onOpenUrl={onOpenUrl} onOpenNoteLink={openLink} />
          </div>
        )}
      </div>
    </section>
  );
}
