import { type ReactElement, type Ref, useEffect, useRef, useState } from "react";
import type { ArchiveSummary, ChatArchivesApi } from "../../clients/conversations/chatArchivesApi";
import type { AssetsApi } from "../../clients/media/assetsApi";
import type { ReadOnlyConversationArchive } from "../../context/conversationTools";
import {
  ARCHIVE_MAX_BYTES,
  ARCHIVE_MAX_TURNS,
  deriveArchiveId,
  exportConversationArchive,
  exportConversationMarkdown,
  parseReadOnlyArchiveJson,
  withArchiveMedia,
} from "../../context/conversationTools";
import { Markdown } from "../Conversation/Markdown";
import "./ConversationTools.css";

export interface ArchiveToolsProps {
  readonly archive?: ReadOnlyConversationArchive | undefined;
  readonly onImport: (archive: ReadOnlyConversationArchive) => void;
  readonly api: ChatArchivesApi;
  readonly assets: AssetsApi;
  /** Whether the current chat has already reported a missing transcript. */
  readonly recordMissing?: boolean;
  /** The name the chat shows for its replies. */
  readonly assistantName?: string;
}

function savedTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value.replace("T", " ").slice(0, 19)
    : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** One export or import at a time, with what to say about it. Leaving aborts it. */
function useArchiveActions() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  async function run(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && cause.message === "capacity"
            ? "The saved-copy store is full (at most 64 copies or 64 MiB). Remove a saved copy, then try again."
            : "Could not process the file. Check it and try again. Limit: 8 MiB.",
        );
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setBusy(false);
      }
    }
  }
  return { busy, error, note, setNote, run };
}

type ArchiveActions = ReturnType<typeof useArchiveActions>;

function download(content: string, type: string, extension: string): void {
  if (new TextEncoder().encode(content).byteLength > ARCHIVE_MAX_BYTES)
    throw new Error("too_large");
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `conversation.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ExportButtons({
  archive,
  assets,
  assistantName,
  actions: { busy, run, setNote },
}: {
  archive: ReadOnlyConversationArchive | undefined;
  assets: AssetsApi;
  assistantName?: string | undefined;
  actions: ArchiveActions;
}) {
  const disabled = busy || !archive?.turns.length || archive.promptCut === true;
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          archive &&
          void run(async () =>
            download(exportConversationMarkdown(archive, assistantName), "text/markdown", "md"),
          )
        }
      >
        Export Markdown
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          archive &&
          void run(async (signal) => {
            const complete = await withArchiveMedia(archive, assets, signal);
            download(exportConversationArchive(complete), "application/json", "json");
            if (complete.media?.some((item) => "unavailable" in item))
              setNote(
                "Some attachments are no longer stored locally. Their names and metadata are included.",
              );
          })
        }
      >
        Export JSON with attachments
      </button>
    </>
  );
}

function ArchiveStatus({
  archive,
  recordMissing,
  actions: { busy, error, note },
}: {
  archive: ReadOnlyConversationArchive | undefined;
  recordMissing: boolean;
  actions: ArchiveActions;
}) {
  return (
    <>
      {archive?.promptCut ? (
        <p role="status">
          {`A selected prompt is incomplete. Unselect that turn to export the rest. For messages sent from this app, choose Send history → Restore text${recordMissing ? "." : ". Earlier chats may be missing from Send history."}`}
        </p>
      ) : null}
      {(archive?.turns.length ?? 0) > ARCHIVE_MAX_TURNS ? (
        <p role="status">
          {`This selection has more than ${ARCHIVE_MAX_TURNS.toLocaleString("en-US")} messages, so its JSON file cannot be imported here again. Select fewer turns for a copy you can import.`}
        </p>
      ) : null}
      {busy ? <p role="status">Processing…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {note ? <p role="status">{note}</p> : null}
    </>
  );
}

/** Selection mode's bar: what is ticked, the exports, and the way out. */
export function SelectionBar({
  count,
  archive,
  assets,
  recordMissing = false,
  assistantName,
  onSelectAll,
  onClose,
  barRef,
}: {
  count: number;
  archive: ReadOnlyConversationArchive | undefined;
  assets: AssetsApi;
  recordMissing?: boolean;
  assistantName?: string;
  onSelectAll: () => void;
  onClose: () => void;
  barRef: Ref<HTMLElement>;
}) {
  const actions = useArchiveActions();
  return (
    <section className="selection-bar" aria-label="Selection" ref={barRef} tabIndex={-1}>
      <div className="selection-bar-body">
        <div className="selection-bar-row">
          <span role="status">{count} selected</span>
          {count === 0 ? <span>Tick the replies to export</span> : null}
          <button type="button" onClick={onSelectAll}>
            Select all
          </button>
          <ExportButtons
            archive={archive}
            assets={assets}
            assistantName={assistantName}
            actions={actions}
          />
        </div>
        <ArchiveStatus archive={archive} recordMissing={recordMissing} actions={actions} />
      </div>
      <button
        type="button"
        className="selection-bar-close"
        aria-label="Close selection"
        title="Close selection"
        onClick={onClose}
      >
        ×
      </button>
    </section>
  );
}

export function ArchiveTools({
  archive,
  onImport,
  api,
  assets,
  recordMissing = false,
  assistantName,
}: ArchiveToolsProps): ReactElement {
  const [saved, setSaved] = useState<readonly ArchiveSummary[]>([]);
  const [listError, setListError] = useState(false);
  const actions = useArchiveActions();
  const { busy, run } = actions;
  function loadList(signal: AbortSignal): Promise<void> {
    return api
      .list(signal)
      .then((rows) => {
        setSaved(rows);
        setListError(false);
      })
      .catch(() => {
        if (!signal.aborted) setListError(true);
      });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadList closes over api, the only reactive input.
  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [api]);
  return (
    <section className="archive-tools" aria-label="Export / Import">
      <p>
        Export selected completed turns. JSON includes available attachment copies; Markdown
        includes a manifest. Imported copies are read-only and stay separate from provider history.
        To choose turns, pick Select for export in a reply's More actions menu.
      </p>
      <ExportButtons
        archive={archive}
        assets={assets}
        assistantName={assistantName}
        actions={actions}
      />
      <label>
        Import a read-only copy
        <input
          type="file"
          accept="application/json,.json"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            void run(async (signal) => {
              if (file.size > ARCHIVE_MAX_BYTES) throw new Error("too_large");
              const bytes = await file.arrayBuffer();
              const parsed = parseReadOnlyArchiveJson(new TextDecoder().decode(bytes));
              const id = await deriveArchiveId(bytes);
              try {
                await api.save(id, parsed, signal);
                onImport(await api.get(id, signal));
              } finally {
                await loadList(signal);
              }
            });
          }}
        />
      </label>
      <ArchiveStatus archive={archive} recordMissing={recordMissing} actions={actions} />
      {listError ? (
        <p role="alert">
          Could not load the saved copies.
          <button type="button" disabled={busy} onClick={() => void run(loadList)}>
            Reload
          </button>
        </p>
      ) : null}
      {saved.length ? (
        <details>
          <summary>Saved copies ({saved.length})</summary>
          <ul>
            {saved.map((row) => (
              <li key={row.archive_id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async (signal) => onImport(await api.get(row.archive_id, signal)))
                  }
                >
                  {savedTime(row.created_at)} · {Math.ceil(row.byte_size / 1024)} KiB
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async (signal) => {
                      await api.remove(row.archive_id);
                      await loadList(signal);
                    })
                  }
                >
                  Remove from the app
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

export function ArchivePreview({
  archive,
  onOpenUrl,
}: {
  archive: ReadOnlyConversationArchive;
  onOpenUrl: (url: string) => void;
}) {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    const map = new Map<string, string>();
    const refs = new Map(
      archive.turns.flatMap((turn) =>
        (turn.attachments ?? []).map((asset) => [asset.asset_id, asset] as const),
      ),
    );
    for (const media of archive.media ?? []) {
      const ref = refs.get(media.asset_id);
      if (ref && "base64" in media) {
        const bytes = Uint8Array.from(atob(media.base64), (char) => char.charCodeAt(0));
        map.set(media.asset_id, URL.createObjectURL(new Blob([bytes], { type: ref.media_type })));
      }
    }
    setUrls(map);
    return () => {
      for (const url of map.values()) URL.revokeObjectURL(url);
    };
  }, [archive]);
  return (
    <article className="archive-preview">
      <h2>{archive.session.title}</h2>
      <p>Read-only copy · no session is started</p>
      {archive.turns.map((turn) => (
        <section key={`${turn.turnId}:${turn.role}`}>
          <h3>{turn.role === "user" ? "You" : "Assistant"}</h3>
          {turn.role === "assistant" ? (
            <Markdown text={turn.text} onOpenUrl={onOpenUrl} />
          ) : (
            <p className="archive-user-text">{turn.text}</p>
          )}
          {turn.attachments?.map((asset) => (
            <figure key={asset.asset_id}>
              {urls.get(asset.asset_id) ? (
                <img src={urls.get(asset.asset_id)} alt={asset.name} loading="lazy" />
              ) : (
                <p>Attachment copy unavailable</p>
              )}
              <figcaption>
                {asset.name} · {asset.width} × {asset.height}
              </figcaption>
            </figure>
          ))}
        </section>
      ))}
    </article>
  );
}
