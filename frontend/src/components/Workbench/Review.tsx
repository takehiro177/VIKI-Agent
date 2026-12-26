import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ChecksApi } from "../../clients/code/checksApi";
import {
  type ReviewApi,
  ReviewApiError,
  type ReviewEntryJson,
  type ReviewJson,
  type ReviewViewJson,
} from "../../clients/code/reviewApi";
import { useReportUnsavedWork } from "../../state/unsavedWork";
import { Loading } from "../Loading/Loading";
import { CheckEvidence } from "./CheckEvidence";
import { DiffView } from "./DiffView";
import type { ReviewPulls } from "./PullRequest";
import {
  actionRefusal,
  changeWords,
  IntegrationPanel,
  kindWords,
  PushPanel,
  reviewRefusal,
} from "./ReviewPanels";
import { rootRefusal } from "./rootRefusal";
import { useCheckout } from "./useCheckout";
import "./Review.css";

type ViewState = { path: string; integration: boolean; reread?: boolean } & (
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; data: ReviewViewJson }
);

const copy = {
  checkout: "Checkout",
  thisFolder: "This folder",
  worktree: (branch: string) => `${branch} (worktree)`,
  refresh: "Refresh",
  branchAt: (branch: string, oid: string) => `Branch ${branch} at ${oid}`,
  noChanges: "No changes to review.",
  truncated: "More than 500 changes: only the first 500 are listed. Commit the rest in a terminal.",
  noRoot: "This folder can't be changed now.",
  include: (path: string) => `Include ${path}`,
  selectAll: "Select all",
  clear: "Clear",
  selected: (n: number, m: number) => `${n} of ${m} ${m === 1 ? "file" : "files"} selected`,
  selectFirst: "Select a file first.",
  allSelected: "All files are already selected.",
  nothingToSelect: "No file here can be committed from VIKI.",
  loading: "Loading…",
  loadFailed: "The change could not be loaded.",
  readAgain: "Read again: this is the file as it is now.",
  pathsTooLong: "These files' paths are too long to commit together. Commit fewer files at a time.",
  newFile: "New file",
  downloadPatch: "Download patch",
  downloadPatchOf: (path: string) => `Download patch for ${path}`,
  back: "Back to the list",
  reasons: {
    binary: "Binary file: no text to show.",
    too_large: "Over 1 MiB: not shown.",
    no_diff: "No difference.",
    unsupported_encoding: "This file's encoding can't be shown.",
    no_commits: rootRefusal("no_commits"),
  },
  message: "Commit message",
  commit: "Commit selected files",
  committing: "Committing…",
  needFile: "Select at least one file.",
  needMessage: "Write a commit message.",
  committed: (oid: string) => `Committed ${oid}.`,
  hookChanged: (n: number) =>
    `A hook changed ${n} of the files while committing. Review the commit before you integrate or push.`,
  unexpected: (n: number) =>
    `The commit also holds ${n} ${n === 1 ? "file" : "files"} you did not select. Check it in a terminal.`,
};

// What one commit can hold, as the server counts it: files, and the characters of their paths.
const MAX_COMMIT_PATHS = 200;
const MAX_COMMIT_PATH_CHARS = 16_000;

/** The files from the top of the list that one commit can hold. */
function fitting<T extends { path: string }>(entries: T[]): T[] {
  const out: T[] = [];
  let chars = 0;
  for (const entry of entries) {
    if (out.length >= MAX_COMMIT_PATHS || chars + entry.path.length > MAX_COMMIT_PATH_CHARS) break;
    out.push(entry);
    chars += entry.path.length;
  }
  return out;
}

const codeOf = (error: unknown) => (error instanceof ReviewApiError ? error.code : "unavailable");
const oid12 = (oid: string) => oid.slice(0, 12);
const isText = (entry: ReviewEntryJson): entry is ReviewEntryJson & { digest: string } =>
  entry.kind === "text" && entry.digest !== undefined;

export function Review({
  api,
  folder,
  initialWorktree,
  onOpenUrl,
  checks,
  pulls,
  shown = true,
  reloadKey = 0,
  paused = false,
  onChanged,
}: {
  api: ReviewApi;
  checks?: ChecksApi;
  /** A change reads the checkout again (a git action elsewhere on the page changed it). */
  reloadKey?: number;
  /** A worktree's GitHub pull request in the push panel; absent, the panel shows none. */
  pulls?: ReviewPulls;
  /** False while the tab is hidden: the checks evidence waits to read until it shows. */
  shown?: boolean;
  /** True while a chat works in this checkout; when it ends the list is read as on a return. */
  paused?: boolean;
  /** A commit, an integration or a push was answered, refused or not: it may have landed. */
  onChanged?(): void;
  folder: WorkspaceJson;
  initialWorktree: string | null;
  onOpenUrl(url: string): void;
}) {
  const ids = useId();
  const headId = `${ids}-head`;
  const progressId = `${ids}-progress`;
  const reasonId = `${ids}-reason`;
  const trusted = folder.policy === "ordinary";
  const rootId = folder.root_physical_id;
  const { ready, worktreeId, choose, notice } = useCheckout(folder, initialWorktree);
  const [review, setReview] = useState<ReviewJson | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Counts answered reviews: the checks evidence reads again with each one. */
  const [answers, setAnswers] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [view, setView] = useState<ViewState | null>(null);
  /** The open view as of the last render, for a read that lands later. */
  const viewNow = useRef<ViewState | null>(null);
  viewNow.current = view;
  const [message, setMessage] = useState("");
  useReportUnsavedWork("commit", message.trim() !== "");
  const [committing, setCommitting] = useState(false);
  const [outcome, setOutcome] = useState<string[]>([]);
  const [refusal, setRefusal] = useState<string | null>(null);
  const reviewTarget = useRef<{
    api: ReviewApi;
    workspaceId: string;
    worktreeId: string | null;
  } | null>(null);
  const reviewCall = useRef<AbortController | null>(null);
  const viewCall = useRef<AbortController | null>(null);
  /** Counts checkout changes, so a commit answered after one is not shown against the new checkout. */
  const checkoutGeneration = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  /** The path button to focus once Back returns to the list: an entry's or an integration path's. */
  const returnTo = useRef<{ path: string; integration: boolean } | null>(null);

  /** What the user is working with now, for a read that decides when its answer lands. */
  const working = useRef({ ticked: false, open: false, committing: false });
  working.current = {
    ticked: selected.size > 0,
    open: view !== null,
    committing,
  };
  /** True while the read in flight is one whose answer must land (not the return read). */
  const mustLand = useRef(false);
  const busy = () => Object.values(working.current).some(Boolean);

  /** With `unlessBusy`, an answer that lands while a file is ticked or open or a commit runs is dropped. */
  function load(unlessBusy = false, panelsRead = false) {
    // A completed mutation refreshes the checkout now on screen, if this view still lives.
    const target = reviewTarget.current;
    if (target === null) return;
    mustLand.current = !unlessBusy;
    reviewCall.current?.abort();
    const controller = new AbortController();
    reviewCall.current = controller;
    target.api.review(target.workspaceId, target.worktreeId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        mustLand.current = false;
        if (unlessBusy && busy()) return;
        setReview(next);
        setLoadError(null);
        // A diff left open was read from the old review: read it again, or close it if its file is gone.
        const shownView = viewNow.current;
        if (shownView) {
          const listed = shownView.integration
            ? (next.integration?.paths.some((p) => p.path === shownView.path) ?? false)
            : next.entries.some((e) => e.path === shownView.path && e.kind === "text");
          if (listed) open(shownView.path, shownView.integration, next, true);
          else close();
        }
        // When the tab comes back, the panels below read on `shown` themselves: not twice.
        if (!panelsRead) setAnswers((n) => n + 1);
        // A fresh review is reviewed again: nothing stays ticked from the old one.
        setSelected(new Set());
      },
      (error) => {
        if (controller.signal.aborted) return;
        mustLand.current = false;
        if (!(unlessBusy && busy())) setLoadError(codeOf(error));
      },
    );
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: one read per checkout.
  useEffect(() => {
    checkoutGeneration.current += 1;
    reviewTarget.current = trusted ? { api, workspaceId: folder.workspace_id, worktreeId } : null;
    viewCall.current?.abort();
    setReview(null);
    setLoadError(null);
    setSelected(new Set());
    setView(null);
    setCommitting(false);
    setOutcome([]);
    setRefusal(null);
    load();
    return () => {
      reviewTarget.current = null;
      reviewCall.current?.abort();
      viewCall.current?.abort();
    };
  }, [api, folder.workspace_id, worktreeId, trusted]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new key reads again; the first is the mount's read.
  useEffect(() => {
    if (reloadKey !== 0) refresh();
  }, [reloadKey]);

  // The tab stays mounted while hidden, so a file changed meanwhile shows only by reading again.
  const current = shown && !paused;
  const wasCurrent = useRef(current);
  const wasShown = useRef(shown);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the list coming back reads; the rest is its state then.
  useEffect(() => {
    const back = current && !wasCurrent.current;
    wasCurrent.current = current;
    const reshown = shown && !wasShown.current;
    wasShown.current = shown;
    // A read that must land is replaced by a fresh one that must land too: its answer is as new as the return.
    if (back && !busy()) load(!mustLand.current, reshown && !mustLand.current);
  }, [current, shown]);

  const viewPath = view?.path ?? null;
  useEffect(() => {
    if (viewPath !== null) {
      backRef.current?.focus();
    } else if (returnTo.current !== null) {
      const { path, integration } = returnTo.current;
      returnTo.current = null;
      for (const button of rootRef.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-path]",
      ) ?? []) {
        if (button.dataset.path === path && (button.dataset.range !== undefined) === integration) {
          button.focus();
        }
      }
    }
  }, [viewPath]);

  /** An entry's change, or with `integration` the integration range's diff of a path. */
  function open(path: string, integration: boolean, from = review, reread = false) {
    if (!from) return;
    viewCall.current?.abort();
    const controller = new AbortController();
    viewCall.current = controller;
    const mark = reread ? { reread } : {};
    setView({ path, integration, ...mark, status: "loading" });
    api
      .view(
        folder.workspace_id,
        path,
        { worktreeId: from.worktree_id, integration },
        controller.signal,
      )
      .then(
        (data) => {
          if (!controller.signal.aborted) {
            setView({ path, integration, ...mark, status: "ready", data });
          }
        },
        () => {
          if (!controller.signal.aborted) setView({ path, integration, ...mark, status: "failed" });
        },
      );
  }

  function close() {
    viewCall.current?.abort();
    const shownView = viewNow.current;
    returnTo.current = shownView
      ? { path: shownView.path, integration: shownView.integration }
      : null;
    setView(null);
  }

  function toggle(path: string, on: boolean) {
    const next = new Set(selected);
    if (on) next.add(path);
    else next.delete(path);
    setSelected(next);
  }

  function refresh() {
    // The last commit's lines stay (a hook's warning among them): a new commit or checkout clears them.
    setRefusal(null);
    load();
  }

  const entries = review?.entries ?? [];
  const texts = entries.filter(isText);
  const chosenTexts = texts.filter((entry) => selected.has(entry.path));
  // Select all keeps what the owner ticked and adds from the top of the list while one commit can hold it.
  const fill = fitting([...chosenTexts, ...texts.filter((entry) => !selected.has(entry.path))]);
  const selectAllDone = fill.length <= chosenTexts.length;
  const selectAllReason = !selectAllDone
    ? undefined
    : texts.length === 0
      ? copy.nothingToSelect
      : chosenTexts.length === texts.length
        ? copy.allSelected
        : chosenTexts.length >= MAX_COMMIT_PATHS
          ? reviewRefusal("too_many_paths")
          : copy.pathsTooLong;
  const blocked: { words?: string; describedBy: string } | null = !review
    ? { describedBy: reasonId }
    : !rootId
      ? { words: copy.noRoot, describedBy: reasonId }
      : review.branch === null
        ? { describedBy: headId }
        : review.in_progress
          ? { describedBy: progressId }
          : chosenTexts.length === 0
            ? { words: copy.needFile, describedBy: reasonId }
            : chosenTexts.length > MAX_COMMIT_PATHS
              ? {
                  words: reviewRefusal("too_many_paths"),
                  describedBy: reasonId,
                }
              : chosenTexts.reduce((n, entry) => n + entry.path.length, 0) > MAX_COMMIT_PATH_CHARS
                ? { words: copy.pathsTooLong, describedBy: reasonId }
                : message.trim() === ""
                  ? { words: copy.needMessage, describedBy: reasonId }
                  : null;

  async function commit(event: FormEvent) {
    event.preventDefault();
    if (committing || blocked !== null || !review || !rootId || review.branch === null) return;
    const generation = checkoutGeneration.current;
    setCommitting(true);
    setOutcome([]);
    setRefusal(null);
    let words: string[] = [];
    let refused: string | null = null;
    try {
      const done = await api.commit(folder.workspace_id, {
        policy_revision: folder.policy_revision,
        root_physical_id: rootId,
        worktree_id: review.worktree_id,
        branch: review.branch,
        head_oid: review.head_oid,
        message,
        paths: chosenTexts.map((entry) => ({
          path: entry.path,
          digest: entry.digest,
        })),
      });
      words = [copy.committed(oid12(done.head_oid))];
      if (done.hook_changed.length > 0) words.push(copy.hookChanged(done.hook_changed.length));
      if (done.unexpected.length > 0) words.push(copy.unexpected(done.unexpected.length));
    } catch (error) {
      refused = codeOf(error);
    }
    onChanged?.();
    if (generation !== checkoutGeneration.current) return;
    // Words typed meanwhile are the next commit's.
    if (refused === null) setMessage((now) => (now === message ? "" : now));
    setOutcome(words);
    setRefusal(refused);
    setCommitting(false);
    load();
  }

  if (!trusted) return <p className="review-reason">{rootRefusal("trust_required")}</p>;

  return (
    <div ref={rootRef} className="review">
      <div className="review-bar">
        <label>
          {copy.checkout}
          <select value={worktreeId ?? ""} onChange={(event) => choose(event.target.value || null)}>
            <option value="">{copy.thisFolder}</option>
            {ready.map((row) => (
              <option key={row.worktree_id} value={row.worktree_id}>
                {copy.worktree(row.branch)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn txt sm"
          onClick={() => {
            refresh();
            onChanged?.();
          }}
        >
          {copy.refresh}
        </button>
      </div>
      {notice !== null && (
        <p role="status" className="review-reason">
          {notice}
        </p>
      )}
      {loadError !== null && (
        <p role="alert" className="review-refusal">
          {reviewRefusal(loadError)}
        </p>
      )}
      {review && (
        <>
          <div id={headId} className="review-head">
            {review.branch === null ? (
              reviewRefusal("detached_head")
            ) : (
              <>
                <span className="sr-only">
                  {copy.branchAt(review.branch, oid12(review.head_oid))}
                </span>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  aria-hidden="true"
                >
                  <circle cx="4" cy="3" r="1.8" />
                  <circle cx="4" cy="13" r="1.8" />
                  <circle cx="12" cy="4" r="1.8" />
                  <path d="M4 5v6M12 6c0 4-8 1-8 5" />
                </svg>
                <strong aria-hidden="true">{review.branch}</strong>
                <code aria-hidden="true" title={review.head_oid}>
                  HEAD {oid12(review.head_oid)}
                </code>
              </>
            )}
          </div>
          {review.in_progress && (
            <p id={progressId} className="review-reason">
              {reviewRefusal("in_progress")}
            </p>
          )}
          {view ? (
            <section className="review-view">
              <button ref={backRef} type="button" className="btn txt sm" onClick={close}>
                {copy.back}
              </button>
              <strong className="review-path">{view.path}</strong>
              {view.reread === true && view.status === "ready" && (
                <p className="review-reason">{copy.readAgain}</p>
              )}
              {view.status === "ready" && view.data.diff !== null && (
                <DownloadPatch path={view.path} diff={view.data.diff} />
              )}
              {view.status === "loading" && (
                <Loading className="review-reason" announce={false}>
                  {copy.loading}
                </Loading>
              )}
              {view.status === "failed" && (
                <p role="alert" className="review-refusal">
                  {copy.loadFailed}
                </p>
              )}
              {view.status === "ready" && <ViewBody data={view.data} />}
            </section>
          ) : (
            <>
              {review.truncated && <p className="review-reason">{copy.truncated}</p>}
              {entries.length === 0 ? (
                <p className="review-reason">{copy.noChanges}</p>
              ) : (
                <>
                  <div className="review-tools">
                    <strong>
                      Changes ({entries.length}
                      {review.truncated ? "+" : ""})
                    </strong>
                    <button
                      type="button"
                      className="btn txt sm"
                      disabled={selectAllDone}
                      title={selectAllReason}
                      onClick={() => setSelected(new Set(fill.map((entry) => entry.path)))}
                    >
                      {copy.selectAll}
                    </button>
                    <button
                      type="button"
                      className="btn txt sm"
                      disabled={chosenTexts.length === 0}
                      title={chosenTexts.length === 0 ? copy.selectFirst : undefined}
                      onClick={() => setSelected(new Set())}
                    >
                      {copy.clear}
                    </button>
                  </div>
                  <ul className="review-entries">
                    {entries.map((entry) => (
                      <li key={entry.path} className="review-entry">
                        {entry.kind === "text" ? (
                          <>
                            <input
                              type="checkbox"
                              aria-label={copy.include(entry.path)}
                              checked={selected.has(entry.path)}
                              onChange={(event) => toggle(entry.path, event.target.checked)}
                            />
                            <button
                              type="button"
                              className="review-path-button"
                              data-path={entry.path}
                              onClick={() => open(entry.path, false)}
                            >
                              {entry.path}
                            </button>
                          </>
                        ) : (
                          <span className="review-path">{entry.path}</span>
                        )}
                        <span className="review-stats">
                          {entry.added != null && (
                            <span className="review-added">+{entry.added}</span>
                          )}
                          {entry.deleted != null && (
                            <span className="review-deleted">−{entry.deleted}</span>
                          )}
                          <span
                            className={`review-letter review-${entry.change}`}
                            title={changeWords(entry.change)}
                          >
                            <span className="sr-only">{changeWords(entry.change)}</span>
                            <span aria-hidden="true">{entry.change[0]?.toUpperCase()}</span>
                          </span>
                        </span>
                        {entry.kind !== "text" && (
                          <span className="review-reason">{kindWords(entry.kind)}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          {entries.length > 0 && (
            <form className="review-form" onSubmit={(event) => void commit(event)}>
              <label>
                {copy.message}
                <textarea
                  value={message}
                  maxLength={4000}
                  spellCheck={false}
                  // The message being committed stays as it was sent.
                  readOnly={committing}
                  onChange={(event) => setMessage(event.target.value)}
                />
              </label>
              <span className="review-reason">
                {copy.selected(chosenTexts.length, texts.length)}
              </span>
              <button
                type="submit"
                className="btn go sm"
                aria-describedby={blocked?.describedBy}
                disabled={committing || blocked !== null}
              >
                {committing ? copy.committing : copy.commit}
              </button>
              {blocked?.words && (
                <p id={reasonId} className="review-reason">
                  {blocked.words}
                </p>
              )}
            </form>
          )}
          <p role="status" aria-live="polite">
            {outcome.map((line, i) => (
              <span key={line}>
                {i > 0 && " "}
                {line}
              </span>
            ))}
          </p>
          {refusal !== null && (
            <p role="alert" className="review-refusal">
              {actionRefusal(refusal)}
            </p>
          )}
          {checks && (
            <CheckEvidence
              api={checks}
              workspaceId={folder.workspace_id}
              worktreeId={review.worktree_id}
              headOid={review.head_oid}
              shown={shown}
              reloadKey={answers}
            />
          )}
          {review.worktree_id !== null && review.integration !== null && (
            <IntegrationPanel
              api={api}
              folder={folder}
              worktreeId={review.worktree_id}
              headOid={review.head_oid}
              integration={review.integration}
              answers={answers}
              onDone={load}
              onAnswered={onChanged}
              onOpenRange={(path) => open(path, true)}
            />
          )}
          {review.branch !== null && (
            <PushPanel
              api={api}
              folder={folder}
              branch={review.branch}
              headOid={review.head_oid}
              remote={review.remote}
              remoteState={review.remote_state}
              remoteOid={review.remote_oid}
              answers={answers}
              pullRequestUrl={review.pull_request_url}
              isWorktree={review.worktree_id !== null}
              {...(pulls && review.worktree_id !== null
                ? {
                    pullRequest: {
                      pulls,
                      worktreeId: review.worktree_id,
                      shown,
                      reloadKey: answers,
                    },
                  }
                : {})}
              onOpenUrl={onOpenUrl}
              onDone={load}
              onAnswered={onChanged}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Saves the diff as given, through an object URL: no request, and the frozen CSP allows it. */
function DownloadPatch({ path, diff }: { path: string; diff: string }) {
  function save() {
    const url = URL.createObjectURL(new Blob([diff], { type: "text/x-diff" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${path.slice(path.lastIndexOf("/") + 1)}.patch`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <button
      type="button"
      className="btn txt sm"
      aria-label={copy.downloadPatchOf(path)}
      onClick={save}
    >
      {copy.downloadPatch}
    </button>
  );
}

/** A diff, a new file's content or the reason there is neither. Server text stays text. */
function ViewBody({ data }: { data: ReviewViewJson }) {
  if (data.diff !== null)
    return <DiffView diff={{ path: data.path, text: data.diff, reason: null }} />;
  if (data.content !== null) {
    return (
      <>
        <h4 className="review-view-title">{copy.newFile}</h4>
        <pre className="review-content">{data.content}</pre>
      </>
    );
  }
  return data.reason !== null ? <p className="review-reason">{copy.reasons[data.reason]}</p> : null;
}
