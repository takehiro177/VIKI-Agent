import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type PreviewJson,
  type PreviewsApi,
  PreviewsApiError,
} from "../../clients/code/previewsApi";
import { previewRefusal, previewStateWords } from "../../clients/code/previewWords";
import { t } from "../../i18n/t";
import { useReportUnsavedWork } from "../../state/unsavedWork";
import { visibleTimeout } from "../../state/visibility";
import { LOST_WORDS, useOutput } from "./CheckOutput";
import { rootRefusal } from "./rootRefusal";
import { useCheckout } from "./useCheckout";
import { useRowFocus } from "./useRowFocus";
import "./Previews.css";

const LIST_POLL_MS = 1000;
const PORT_MIN = 1024;
const PORT_MAX = 65535;

type View = { previewId: string; port: number };

const copy = {
  note: "A preview runs a command you type, through cmd.exe, in this folder or one of its worktrees, and opens the port you name in a separate browser window that has an empty profile, is not signed in to VIKI and sends its web requests only to that port. The command is not a sandbox: like a check, it can change files and use the network.",
  runIn: "Run in",
  thisFolder: "This folder",
  refresh: "Refresh",
  worktree: (branch: string) => `${branch} (worktree)`,
  unknownWorktree: "Unknown worktree",
  start: "Start a preview",
  command: "Command",
  port: "Port",
  submit: "Start",
  submitting: "Starting…",
  fill: `Enter a command and a port from ${PORT_MIN} to ${PORT_MAX} first.`,
  removing: "Wait until it is removed.",
  none: "No previews.",
  open: "Open preview",
  opening: "Opening…",
  opened: "Opened a preview window.",
  stop: "Stop",
  stopping: "Stopping…",
  output: "Output",
  remove: "Remove",
  back: "Back to the list",
  heading: (port: number) => `Output on port ${port}`,
  waiting: "Waiting for output…",
  noOutput: "No output.",
  dropped: "Earlier output was dropped.",
  failed: "The output could not be loaded.",
};

const codeOf = (error: unknown) => (error instanceof PreviewsApiError ? error.code : "unavailable");
/** An action's: `NO_ANSWER` when none came, so it may have been done all the same. */
const NO_ANSWER = "no_answer";
const refusalOf = (error: unknown) =>
  error instanceof PreviewsApiError && (error.refused || error.code !== "unavailable")
    ? error.code
    : NO_ANSWER;
const isLive = (preview: PreviewJson) => preview.ended_at === null;
/** Newest first; the stamps are fixed-length ISO times, so text order is time order. */
const newestFirst = (a: PreviewJson, b: PreviewJson) => b.started_at.localeCompare(a.started_at);

/** Off Windows the tab shows words and asks nothing; an untrusted folder lists live previews only. */
export function Previews({
  api,
  folder,
  canRun,
  initialWorktree,
}: {
  api: PreviewsApi;
  folder: WorkspaceJson;
  canRun: boolean;
  /** A ready worktree to run in at first; the folder when it is gone or not ready. */
  initialWorktree?: string;
}) {
  if (!canRun) {
    return <p className="previews-reason">{previewRefusal("unsupported_platform")}</p>;
  }
  return (
    <PreviewsPanel
      api={api}
      folder={folder}
      trusted={folder.policy === "ordinary"}
      initialWorktree={initialWorktree ?? null}
    />
  );
}

function PreviewsPanel({
  api,
  folder,
  trusted,
  initialWorktree,
}: {
  api: PreviewsApi;
  folder: WorkspaceJson;
  trusted: boolean;
  initialWorktree: string | null;
}) {
  const ids = useId();
  const { ready, worktreeId, choose, notice } = useCheckout(folder, initialWorktree);
  const [previews, setPreviews] = useState<PreviewJson[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Counts the reads that settled, so a failed read arms the next one too. */
  const [settledReads, setSettledReads] = useState(0);
  const [view, setView] = useState<View | null>(null);
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [command, setCommand] = useState("");
  useReportUnsavedWork("preview", command.trim() !== "");
  const [port, setPort] = useState("");
  const [starting, setStarting] = useState(false);
  const listCall = useRef<AbortController | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLHeadingElement>(null);
  const { rootRef, listRef, returnTo, giveBack, noteFocus } = useRowFocus(
    "preview",
    previews,
    startRef,
  );

  function load() {
    listCall.current?.abort();
    const controller = new AbortController();
    listCall.current = controller;
    api.list(folder.workspace_id, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setPreviews(next);
        setLoadError(null);
        setSettledReads((n) => n + 1);
      },
      (error) => {
        if (controller.signal.aborted) return;
        setLoadError(codeOf(error));
        setSettledReads((n) => n + 1);
      },
    );
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: one read per folder.
  useEffect(() => {
    setPreviews(null);
    setLoadError(null);
    load();
    return () => listCall.current?.abort();
  }, [api, folder.workspace_id]);

  // A live preview changes without an action of ours, so the list is read again until none is.
  const live = previews?.filter(isLive).length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` is the current render's.
  useEffect(() => {
    if (view !== null || live === 0) return;
    return visibleTimeout(load, LIST_POLL_MS);
  }, [settledReads, view, live]);

  const viewOpen = view !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the view opening or closing moves focus.
  useEffect(() => {
    if (viewOpen) {
      backRef.current?.focus();
    } else {
      giveBack();
    }
  }, [viewOpen]);

  function refresh() {
    setLoadError(null);
    load();
  }

  function back() {
    setView(null);
    load();
  }

  function showOutput(preview: PreviewJson) {
    returnTo.current = { id: preview.preview_id, action: "output" };
    setRefusal(null);
    setView({ previewId: preview.preview_id, port: preview.port });
  }

  /** Runs one action on a row: the row's busy flag is up while it is asked, then the list is read. */
  async function runAction(
    busy: (update: (now: ReadonlySet<string>) => ReadonlySet<string>) => void,
    preview: PreviewJson,
    call: () => Promise<unknown>,
    done = "",
  ) {
    busy((now) => new Set(now).add(preview.preview_id));
    setRefusal(null);
    setMessage("");
    try {
      await call();
      setMessage(done);
    } catch (error) {
      setRefusal(refusalOf(error));
    }
    busy((now) => {
      const next = new Set(now);
      next.delete(preview.preview_id);
      return next;
    });
    load();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (starting) return;
    setStarting(true);
    setRefusal(null);
    setMessage("");
    try {
      await api.start(folder.workspace_id, {
        worktree_id: worktreeId,
        command,
        port: Number(port),
      });
      setCommand("");
    } catch (error) {
      setRefusal(refusalOf(error));
    }
    setStarting(false);
    load();
  }

  const checkoutOf = (id: string | null) => {
    if (id === null) return copy.thisFolder;
    const row = ready.find((worktree) => worktree.worktree_id === id);
    return row ? copy.worktree(row.branch) : copy.unknownWorktree;
  };

  const portNumber = Number(port);
  const portValid =
    port.trim() !== "" &&
    Number.isInteger(portNumber) &&
    portNumber >= PORT_MIN &&
    portNumber <= PORT_MAX;
  const startable = command.trim() !== "" && portValid;
  const shown = (trusted ? previews : previews?.filter(isLive))?.toSorted(newestFirst) ?? null;

  return (
    <div ref={rootRef} className="previews">
      {trusted ? (
        <p className="previews-reason">{copy.note}</p>
      ) : (
        <p className="previews-reason">{rootRefusal("trust_required")}</p>
      )}
      {view === null ? (
        <>
          <div className="previews-bar">
            {trusted && (
              <label>
                {copy.runIn}
                <select
                  value={worktreeId ?? ""}
                  onChange={(event) => choose(event.target.value || null)}
                >
                  <option value="">{copy.thisFolder}</option>
                  {ready.map((row) => (
                    <option key={row.worktree_id} value={row.worktree_id}>
                      {copy.worktree(row.branch)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="btn txt sm" onClick={refresh}>
              {copy.refresh}
            </button>
          </div>
          {trusted && notice !== null && (
            <p role="status" className="previews-reason">
              {notice}
            </p>
          )}
          {loadError !== null && (
            <p role="alert" className="previews-refusal">
              {previewRefusal(loadError)}
            </p>
          )}
          {shown !== null &&
            (shown.length === 0 ? (
              trusted && <p className="previews-reason">{copy.none}</p>
            ) : (
              <ul ref={listRef} className="previews-list" onFocus={noteFocus}>
                {shown.map((preview) => {
                  const label = `${ids}-${preview.preview_id}`;
                  const id = preview.preview_id;
                  const running = isLive(preview);
                  return (
                    <li key={id} className="preview">
                      <code id={label} className="preview-command">
                        {preview.command}
                      </code>
                      <span className="previews-reason">{checkoutOf(preview.worktree_id)}</span>
                      <span>{previewStateWords(preview)}</span>
                      <div className="preview-actions">
                        {trusted && preview.state === "listening" && (
                          <button
                            type="button"
                            className="btn alt sm"
                            aria-describedby={label}
                            data-preview={id}
                            data-action="open"
                            disabled={opening.has(id)}
                            onClick={() =>
                              void runAction(setOpening, preview, () => api.open(id), copy.opened)
                            }
                          >
                            {opening.has(id) ? copy.opening : copy.open}
                          </button>
                        )}
                        {running && (
                          <button
                            type="button"
                            className="btn txt sm"
                            aria-describedby={label}
                            data-preview={id}
                            data-action="stop"
                            disabled={stopping.has(id)}
                            onClick={() => void runAction(setStopping, preview, () => api.stop(id))}
                          >
                            {stopping.has(id) ? copy.stopping : copy.stop}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn txt sm"
                          aria-describedby={label}
                          data-preview={id}
                          data-action="output"
                          onClick={() => showOutput(preview)}
                        >
                          {copy.output}
                        </button>
                        {trusted && !running && (
                          <button
                            type="button"
                            className="btn txt sm"
                            aria-describedby={label}
                            data-preview={id}
                            data-action="remove"
                            disabled={removing.has(id)}
                            title={removing.has(id) ? copy.removing : undefined}
                            onClick={() =>
                              void runAction(setRemoving, preview, () => api.remove(id))
                            }
                          >
                            {copy.remove}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ))}
          {trusted && (
            <form
              className="previews-form"
              aria-labelledby={`${ids}-start`}
              onSubmit={(event) => void submit(event)}
            >
              <h4 ref={startRef} id={`${ids}-start`} tabIndex={-1}>
                {copy.start}
              </h4>
              <label>
                {copy.command}
                <input
                  type="text"
                  value={command}
                  spellCheck={false}
                  readOnly={starting} // cleared once the preview has started
                  onChange={(event) => setCommand(event.target.value)}
                />
              </label>
              <label>
                {copy.port}
                <input
                  type="number"
                  min={PORT_MIN}
                  max={PORT_MAX}
                  value={port}
                  readOnly={starting}
                  onChange={(event) => setPort(event.target.value)}
                />
              </label>
              <button
                type="submit"
                className="btn go sm"
                disabled={starting || !startable}
                title={startable ? undefined : copy.fill}
              >
                {starting ? copy.submitting : copy.submit}
              </button>
            </form>
          )}
        </>
      ) : (
        <section className="previews-view">
          <button ref={backRef} type="button" className="btn txt sm" onClick={back}>
            {copy.back}
          </button>
          <PreviewOutput api={api} previewId={view.previewId} port={view.port} />
        </section>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      {refusal !== null && (
        <p role="alert" className="previews-refusal">
          {refusal === NO_ANSWER ? t("projects.table.no_answer") : previewRefusal(refusal)}
        </p>
      )}
    </div>
  );
}

/** A preview's output, polled until its end and cleaned as a check's output is. */
function PreviewOutput({
  api,
  previewId,
  port,
}: {
  api: PreviewsApi;
  previewId: string;
  port: number;
}) {
  const { shown, end, failed, lost } = useOutput(api, previewId);
  const ended = end?.preview ?? null;

  const status = failed
    ? copy.failed
    : lost
      ? LOST_WORDS
      : ended
        ? previewStateWords(ended)
        : shown.text === ""
          ? copy.waiting
          : "";
  return (
    <div>
      <h4>{copy.heading(port)}</h4>
      {shown.dropped && <p>{copy.dropped}</p>}
      {shown.text !== "" && <pre className="preview-output">{shown.text}</pre>}
      {ended && shown.text === "" && <p>{copy.noOutput}</p>}
      <p role="status" aria-live="polite">
        {status}
      </p>
    </div>
  );
}
