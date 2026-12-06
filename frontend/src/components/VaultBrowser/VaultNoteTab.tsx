/**
 * A vault note drawn as a file tab: its title and its body, read once when the tab mounts. It is a
 * reader, not an editor: Edit hands the note to the Vault view, where saving, its conflict and its
 * recovery handling live (`VaultBrowser`).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { VaultReadApi } from "../../state/vaultApi";
import { MAX_MARKDOWN_BYTES, Markdown } from "../Conversation/Markdown";
import { Loading } from "../Loading/Loading";
import { readerBody } from "./readerBody";
import { displayTitle, type Note, noteResult } from "./VaultBrowser";
import { linkWikilinks } from "./wikilinks";
import "./VaultBrowser.css";

export interface VaultNoteTabProps {
  api: Pick<VaultReadApi, "note">;
  workspaceId: string;
  ref: string;
  onOpenUrl: (url: string) => void;
  /** A wikilink of the note that resolves to `ref`. */
  onOpenNote: (ref: string) => void;
  /** The Edit button: the note belongs in the Vault view. */
  onEdit: (ref: string) => void;
  /** Given for a preview tab: its Keep open. */
  onKeep?: () => void;
}

type Read = { phase: "loading" } | { phase: "error" } | { phase: "ready"; note: Note };

export function VaultNoteTab({
  api,
  workspaceId,
  ref,
  onOpenUrl,
  onOpenNote,
  onEdit,
  onKeep,
}: VaultNoteTabProps) {
  const [read, setRead] = useState<Read>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is Retry's only way to read again.
  useEffect(() => {
    const controller = new AbortController();
    setRead({ phase: "loading" });
    api.note(workspaceId, ref, controller.signal).then(
      (raw) => {
        if (controller.signal.aborted) return;
        try {
          setRead({ phase: "ready", note: noteResult(raw, ref).note });
        } catch {
          setRead({ phase: "error" });
        }
      },
      () => {
        if (!controller.signal.aborted) setRead({ phase: "error" });
      },
    );
    return () => controller.abort();
  }, [api, workspaceId, ref, attempt]);

  const note = read.phase === "ready" ? read.note : null;
  const title = note ? (note.displayMetadata?.display_title ?? displayTitle(note)) : ref;
  // As the Vault view's reader builds it: the body's own first line drops when it repeats the
  // title above it, and a wikilink is a button only where the server resolved it.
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
          <button type="button" className="btn txt sm" onClick={() => onEdit(ref)}>
            Edit
          </button>
        </div>
      </header>
      <div className="code-preview-content">
        {read.phase === "loading" && <Loading>Loading…</Loading>}
        {read.phase === "error" && (
          <>
            <p role="alert">This note could not be read.</p>
            <button type="button" className="btn txt sm" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </button>
          </>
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
