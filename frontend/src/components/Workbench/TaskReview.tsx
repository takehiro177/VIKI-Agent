import { useEffect, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type ReviewApi,
  ReviewApiError,
  type ReviewJson,
  type ReviewViewJson,
} from "../../clients/code/reviewApi";
import type { SessionRootJson } from "../../clients/code/rootsApi";
import { t, tf } from "../../i18n/t";
import { useRoots } from "../../state/sessionRoots";
import { Loading } from "../Loading/Loading";
import { ViewBody } from "./Review";
import { changeWords, kindWords, reviewRefusal } from "./ReviewPanels";

type Row =
  | { status: "waiting" }
  | { status: "loading" }
  | { status: "failed"; code: string }
  | { status: "ready"; review: ReviewJson };
type Shown = { index: number; path: string } & (
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; data: ReviewViewJson }
);

/** Each folder of a task with its worktree, primary first. */
export function taskFolders(root: SessionRootJson): { workspaceId: string; worktreeId: string }[] {
  if (root.worktree_id === null) return [];
  const others = root.additional_workspace_ids ?? [];
  const trees = root.additional_worktree_ids ?? [];
  return [
    { workspaceId: root.workspace_id, worktreeId: root.worktree_id },
    ...others.map((workspaceId, index) => ({ workspaceId, worktreeId: trees[index] ?? "" })),
  ].filter((pair) => pair.worktreeId !== "");
}

const codeOf = (error: unknown) => (error instanceof ReviewApiError ? error.code : "unavailable");

/** Review's "This task" view: every folder of a task with its worktree's changes, read one
 * folder after another so the server's few review slots stay free for the rest of the app.
 * Commit, integrate and push stay in each folder's own Review. */
export function TaskReview({
  api,
  task,
  folders,
  onReviewFolder,
}: {
  api: ReviewApi;
  task: SessionRootJson;
  folders: readonly WorkspaceJson[];
  onReviewFolder(workspaceId: string, worktreeId: string): void;
}) {
  const pairs = taskFolders(task);
  const pairsKey = pairs.map((pair) => `${pair.workspaceId}:${pair.worktreeId}`).join();
  const worktrees = useRoots().worktrees;
  const [rows, setRows] = useState<Row[]>(() => pairs.map(() => ({ status: "waiting" })));
  const [reload, setReload] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const viewCall = useRef<AbortController | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: one sequential read per task and refresh.
  useEffect(() => {
    const controller = new AbortController();
    const setRow = (index: number, row: Row) =>
      setRows((current) => current.map((old, at) => (at === index ? row : old)));
    setRows(pairs.map(() => ({ status: "waiting" })));
    setShown(null);
    void (async () => {
      for (const [index, pair] of pairs.entries()) {
        if (controller.signal.aborted) return;
        setRow(index, { status: "loading" });
        try {
          const review = await api.review(pair.workspaceId, pair.worktreeId, controller.signal);
          if (!controller.signal.aborted) setRow(index, { status: "ready", review });
        } catch (error) {
          if (!controller.signal.aborted) setRow(index, { status: "failed", code: codeOf(error) });
        }
      }
    })();
    return () => {
      controller.abort();
      viewCall.current?.abort();
    };
  }, [api, pairsKey, reload]);

  function open(index: number, path: string) {
    const pair = pairs[index];
    if (!pair) return;
    viewCall.current?.abort();
    const controller = new AbortController();
    viewCall.current = controller;
    setShown({ index, path, status: "loading" });
    api
      .view(
        pair.workspaceId,
        path,
        { worktreeId: pair.worktreeId, integration: false },
        controller.signal,
      )
      .then(
        (data) => {
          if (!controller.signal.aborted) setShown({ index, path, status: "ready", data });
        },
        () => {
          if (!controller.signal.aborted) setShown({ index, path, status: "failed" });
        },
      );
  }

  const nameOf = (id: string) =>
    folders.find((folder) => folder.workspace_id === id)?.name ?? t("groups.missing");

  if (shown) {
    const pair = pairs[shown.index];
    return (
      <section className="review review-view">
        <button
          type="button"
          className="btn txt sm"
          onClick={() => {
            viewCall.current?.abort();
            setShown(null);
          }}
        >
          {t("task.review.back")}
        </button>
        {pair && <strong>{nameOf(pair.workspaceId)}</strong>}
        <strong className="review-path">{shown.path}</strong>
        {shown.status === "loading" && (
          <Loading className="review-reason" announce={false}>
            {t("task.review.loading")}
          </Loading>
        )}
        {shown.status === "failed" && (
          <p role="alert" className="review-refusal">
            {t("task.review.view_failed")}
          </p>
        )}
        {shown.status === "ready" && <ViewBody data={shown.data} />}
      </section>
    );
  }

  return (
    <div className="review task-review">
      <div className="review-bar">
        <p className="review-reason">{t("task.review.note")}</p>
        <button type="button" className="btn txt sm" onClick={() => setReload((n) => n + 1)}>
          {t("task.review.refresh")}
        </button>
      </div>
      <ol className="task-review-folders">
        {pairs.map((pair, index) => {
          const row = rows[index] ?? { status: "waiting" };
          const listed = folders.some((folder) => folder.workspace_id === pair.workspaceId);
          const branch =
            (row.status === "ready" ? row.review.branch : null) ??
            worktrees.find((item) => item.worktree_id === pair.worktreeId)?.branch ??
            null;
          const name = nameOf(pair.workspaceId);
          return (
            <li key={`${pair.workspaceId}:${pair.worktreeId}`} className="task-review-folder">
              <section aria-label={name}>
                <div className="review-bar">
                  <h3>{name}</h3>
                  {branch !== null && (
                    <span className="review-reason">{tf("task.review.branch", { branch })}</span>
                  )}
                  {listed && (
                    <button
                      type="button"
                      className="btn txt sm"
                      aria-label={tf("task.review.open_label", { folder: name })}
                      onClick={() => onReviewFolder(pair.workspaceId, pair.worktreeId)}
                    >
                      {t("task.review.open")}
                    </button>
                  )}
                </div>
                {row.status === "waiting" && (
                  <p className="review-reason">{t("task.review.waiting")}</p>
                )}
                {row.status === "loading" && (
                  <Loading className="review-reason" announce={false}>
                    {t("task.review.loading")}
                  </Loading>
                )}
                {row.status === "failed" && (
                  <p role="alert" className="review-refusal">
                    {reviewRefusal(row.code)}
                  </p>
                )}
                {row.status === "ready" &&
                  (row.review.entries.length === 0 ? (
                    <p className="review-reason">{t("task.review.no_changes")}</p>
                  ) : (
                    <>
                      {row.review.truncated && (
                        <p className="review-reason">{t("task.review.truncated")}</p>
                      )}
                      <ul className="review-entries">
                        {row.review.entries.map((entry) => (
                          <li key={entry.path} className="review-entry">
                            {entry.kind === "text" ? (
                              <button
                                type="button"
                                className="review-path-button"
                                onClick={() => open(index, entry.path)}
                              >
                                {entry.path}
                              </button>
                            ) : (
                              <span className="review-path">{entry.path}</span>
                            )}
                            <span className="chip">{changeWords(entry.change)}</span>
                            {entry.kind !== "text" && (
                              <span className="review-reason">{kindWords(entry.kind)}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </>
                  ))}
              </section>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
