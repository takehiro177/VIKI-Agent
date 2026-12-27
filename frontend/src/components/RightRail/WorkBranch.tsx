import { type ReactElement, useEffect, useState } from "react";
import { type ReviewApi, ReviewApiError, type ReviewJson } from "../../clients/code/reviewApi";
import { t, tf } from "../../i18n/t";
import { type BranchRow, branchRows } from "../../state/branchRows";
import { shortAge } from "../../state/shortAge";
import { ShowAll, WorkFold } from "./WorkFold";
import "./WorkRows.css";

export const CHANGES_FOLD = "work.changes";
export const COMMITS_FOLD = "work.commits";

type Reading =
  | { status: "loading" }
  | { status: "failed" }
  // Draws nothing: the card's main button already says Trust this project, or a server older than
  // this window does not know `range=base` (`invalid_query`) and Retry could not help.
  | { status: "untrusted" }
  | { status: "ready"; review: ReviewJson };

const LETTER_WORD = {
  A: "work_tab.change.added",
  M: "work_tab.change.modified",
  D: "work_tab.change.deleted",
} as const;

function ChangeRow({
  row,
  main,
  onOpen,
}: {
  row: BranchRow;
  main: boolean;
  onOpen: () => void;
}): ReactElement {
  const counts =
    row.added === null && row.deleted === null
      ? ""
      : tf("work_tab.changes.lines", { added: row.added ?? 0, deleted: row.deleted ?? 0 });
  return (
    <li>
      <button
        type="button"
        className="work-row"
        title={t(main ? "work_tab.changes.diff" : "work_tab.changes.open")}
        onClick={onOpen}
      >
        <span
          role="img"
          aria-label={t(LETTER_WORD[row.letter])}
          className={`work-row-letter is-${row.letter === "A" ? "added" : row.letter === "D" ? "deleted" : "modified"}`}
        >
          {row.letter}
        </span>
        <span className="work-row-name" title={row.dir ? `${row.dir}/${row.name}` : row.name}>
          {row.name}
          {row.dir ? (
            <>
              {" "}
              <span className="work-row-dir">{row.dir}</span>
            </>
          ) : null}
        </span>
        {row.uncommitted ? (
          <span
            role="img"
            className="work-row-dot"
            aria-label={t("work_tab.changes.uncommitted")}
          />
        ) : null}
        {counts ? <span className="work-row-counts">{counts}</span> : null}
      </button>
    </li>
  );
}

/** A worktree shows its changes and commits against its base. The main checkout has no
 * worktree base, so it shows its current branch and uncommitted files. It reads
 * while `shown` and again when `reloadKey` changes, never on a timer. */
export function WorkBranch({
  api,
  workspaceId,
  worktreeId,
  shown,
  reloadKey,
  folds,
  onFold,
  nowMs,
  onOpenChanges,
}: {
  api: ReviewApi;
  workspaceId: string;
  worktreeId: string | null;
  /** False while the Work tab is hidden: no read, and one read when it shows again. */
  shown: boolean;
  /** A new value reads again while shown: a reply landed. */
  reloadKey: string | number;
  folds: ReadonlyMap<string, boolean>;
  onFold: (key: string, open: boolean) => void;
  nowMs: number;
  onOpenChanges: (path: string) => void;
}): ReactElement | null {
  const [reading, setReading] = useState<Reading>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  const [place, setPlace] = useState(`${workspaceId}/${worktreeId}`);

  // A different worktree must not show the last one's files while its own read is in flight.
  if (place !== `${workspaceId}/${worktreeId}`) {
    setPlace(`${workspaceId}/${worktreeId}`);
    setReading({ status: "loading" });
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reloadKey or retry asks again.
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    const request =
      worktreeId === null
        ? api.review(workspaceId, null, controller.signal)
        : api.review(workspaceId, worktreeId, controller.signal, { range: "base" });
    request.then(
      (review) => {
        if (controller.signal.aborted) return;
        setReading(
          review.workspace_id === workspaceId && review.worktree_id === worktreeId
            ? { status: "ready", review }
            : { status: "failed" },
        );
      },
      (error) => {
        if (controller.signal.aborted) return;
        setReading(
          error instanceof ReviewApiError &&
            (error.code === "trust_required" || error.code === "invalid_query")
            ? { status: "untrusted" }
            : { status: "failed" },
        );
      },
    );
    return () => controller.abort();
  }, [api, workspaceId, worktreeId, shown, reloadKey, retry]);

  if (reading.status === "untrusted") return null;
  if (reading.status === "loading") {
    return shown ? (
      <section className="work-fold">
        <p className="work-note">{t("issues.loading")}</p>
      </section>
    ) : null;
  }
  if (reading.status === "failed") {
    return (
      <section className="work-fold">
        <p role="alert" className="work-note">
          {t("work_tab.changes.failed")}
        </p>
        <button
          type="button"
          className="work-more"
          onClick={() => {
            setReading({ status: "loading" });
            setRetry((n) => n + 1);
          }}
        >
          {t("common.button.retry")}
        </button>
      </section>
    );
  }

  const { review } = reading;
  const { rows, files, added, deleted, cut } = branchRows(review);
  const integration = review.integration;
  // Only what is not committed is known of a worktree with nothing to compare it with.
  const uncounted = worktreeId !== null && integration === null;
  const flip = (key: string, fallback: boolean) => onFold(key, !(folds.get(key) ?? fallback));
  const total = [
    files === 1
      ? t("work_tab.changes.files_one")
      : tf("work_tab.changes.files_other", { count: files }),
    ...(added + deleted > 0 ? [tf("work_tab.changes.lines", { added, deleted })] : []),
  ].join(" · ");
  return (
    <>
      {worktreeId === null && (
        <p className="rail-worktree-branch">
          {review.branch
            ? tf("work_tab.branch", { branch: review.branch })
            : t("projects.refusal.detached_head")}
        </p>
      )}
      <WorkFold
        title={t("work_tab.changes.title")}
        total={total}
        open={folds.get(CHANGES_FOLD) ?? true}
        onToggle={() => flip(CHANGES_FOLD, true)}
      >
        {rows.length === 0 && !cut && (
          <p className="work-note">
            {t(uncounted ? "work_tab.changes.clean_uncommitted" : "work_tab.changes.clean")}
          </p>
        )}
        <ShowAll total={rows.length}>
          {(count) => (
            <ul className="work-rows">
              {rows.slice(0, count).map((row) => (
                <ChangeRow
                  key={row.path}
                  row={row}
                  main={worktreeId === null}
                  onOpen={() => onOpenChanges(row.path)}
                />
              ))}
            </ul>
          )}
        </ShowAll>
        {cut ? (
          <p className="work-note">{tf("work_tab.changes.cut", { count: rows.length })}</p>
        ) : null}
      </WorkFold>
      {integration && integration.ahead > 0 ? (
        <WorkFold
          title={t("work_tab.commits.title")}
          total={
            integration.target_branch === null
              ? tf("work_tab.commits.ahead_plain", { count: integration.ahead })
              : tf("work_tab.commits.ahead", {
                  count: integration.ahead,
                  base: integration.target_branch,
                })
          }
          open={folds.get(COMMITS_FOLD) ?? false}
          onToggle={() => flip(COMMITS_FOLD, false)}
        >
          <ShowAll total={integration.commits.length}>
            {(count) => (
              <ul className="work-rows">
                {integration.commits.slice(0, count).map((commit) => {
                  const at = commit.committed_at ? Date.parse(commit.committed_at) : Number.NaN;
                  return (
                    <li key={commit.oid} className="work-row" title={commit.subject}>
                      <span className="work-row-sha">{commit.oid.slice(0, 7)}</span>
                      <span className="work-row-name">{commit.subject}</span>
                      {Number.isNaN(at) ? null : (
                        <span className="work-row-age">{shortAge(nowMs - at)}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </ShowAll>
          {integration.commits_truncated ? (
            <p className="work-note">
              {tf("work_tab.commits.cut", { count: integration.commits.length })}
            </p>
          ) : null}
        </WorkFold>
      ) : null}
      {uncounted && <p className="work-note">{t("work_tab.commits.uncounted")}</p>}
    </>
  );
}
