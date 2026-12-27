/**
 * The Work tab's pull request card for the selected checkout. Everything GitHub sends (title, number,
 * check names, url) is drawn as text nodes; the url goes to `onOpenUrl` as it came, never into an
 * anchor. The card has no action of its own beyond Open on GitHub and, after a failed read, Retry:
 * the worktree card above it keeps the one main button.
 */
import { type ReactElement, useEffect, useRef, useState } from "react";
import { type PullStatusJson, type PullsApi, PullsApiError } from "../../clients/code/pullsApi";
import { t, tf } from "../../i18n/t";
import type { PullRead } from "../../state/projects";
import { usePullSchedule } from "../../state/pullRefresh";
import { pullSummary } from "../../state/pullSummary";
import { shortAge } from "../../state/shortAge";
import { pullRefusal } from "../Workbench/PullRequest";
import { CheckGlyph } from "./CheckGlyph";
import "./WorkPullRequest.css";

const NAMES_SHOWN = 5;

export interface WorkPullRequestProps {
  read: PullRead | undefined;
  worktreeId: string;
  nowMs: number;
  onOpenUrl: (url: string) => void;
  onRetry: () => void;
}

export function WorkPullRequest({
  read,
  worktreeId,
  nowMs,
  onOpenUrl,
  onRetry,
}: WorkPullRequestProps): ReactElement | null {
  const row = read?.byWorktree.get(worktreeId);
  return (
    <PullCard
      read={read}
      result={row && "pull" in row ? row : undefined}
      issue={row && "error" in row ? row.error : null}
      nowMs={nowMs}
      onOpenUrl={onOpenUrl}
      onRetry={onRetry}
    />
  );
}

type Reading = Pick<PullRead, "status" | "refusal" | "readAt">;

/** The project batch excludes the main checkout. Read that branch through the existing
 * single-checkout route, cancelling pending reads when hidden or replaced. Key by registration. */
export function MainCheckoutPull({
  api,
  workspaceId,
  shown,
  cue,
  nowMs,
  onOpenUrl,
}: Pick<WorkPullRequestProps, "nowMs" | "onOpenUrl"> & {
  api: PullsApi;
  workspaceId: string;
  shown: boolean;
  cue: string;
}) {
  const [read, setRead] = useState<(Reading & { result?: PullStatusJson }) | undefined>();
  const pending = useRef<AbortController | null>(null);
  const { retry } = usePullSchedule({
    active: shown,
    workspaceId,
    worktreeId: null,
    cue,
    read,
    open: read?.result?.pull?.state === "OPEN",
    ask: () => {
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      api.status(workspaceId, null, controller.signal).then(
        (result) => {
          if (!controller.signal.aborted)
            setRead({ status: "ok", refusal: null, result, readAt: Date.now() });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          const code = error instanceof PullsApiError ? error.code : "unavailable";
          if (
            [
              "gh_missing",
              "gh_signed_out",
              "not_github",
              "branch_missing",
              "trust_required",
            ].includes(code)
          )
            setRead({ status: "ok", refusal: code, readAt: Date.now() });
          else setRead((known) => ({ refusal: null, ...known, status: "failed" }));
        },
      );
    },
  });
  useEffect(() => {
    if (!shown) pending.current?.abort();
    return () => pending.current?.abort();
  }, [shown]);
  return (
    <PullCard
      read={read}
      result={read?.result}
      issue={null}
      nowMs={nowMs}
      onOpenUrl={onOpenUrl}
      onRetry={retry}
    />
  );
}

function PullCard({
  read,
  result,
  issue,
  nowMs,
  onOpenUrl,
  onRetry,
}: Pick<WorkPullRequestProps, "nowMs" | "onOpenUrl" | "onRetry"> & {
  read: Reading | undefined;
  result: PullStatusJson | undefined;
  issue: string | null;
}) {
  if (read === undefined)
    return section(null, <p className="work-pr-note">{t("issues.loading")}</p>);
  const refusal = read.refusal ?? issue;
  if (refusal && read.status === "ok")
    return section(null, <p className="work-pr-note">{pullRefusal(refusal)}</p>);
  const pull = result?.pull ?? null;
  const failed = read.status === "failed" || !result;
  if (pull === null && !failed)
    return section(null, <p className="work-pr-note">{t("pulls.none")}</p>);

  const age =
    read.readAt === undefined
      ? null
      : tf("work_tab.pr.read_ago", { age: shortAge(nowMs - read.readAt) });
  const retry = failed ? (
    <>
      <p className="work-pr-note">{t("pulls.refusal.unavailable")}</p>
      <button type="button" className="work-pr-link" onClick={onRetry}>
        {t("common.button.retry")}
      </button>
    </>
  ) : null;
  if (pull === null) return section(age, retry);

  const s = pullSummary(pull);
  const shown = s.failedNames.slice(0, NAMES_SHOWN);
  return section(
    age,
    <div className="work-pr-card">
      <div className="work-pr-head">
        <span className="work-pr-number">#{pull.number}</span>
        <span className="work-pr-title">{pull.title}</span>
      </div>
      <div className="work-pr-state">{s.stateLine}</div>
      {s.passed + s.failed + s.running > 0 && (
        <div className="work-pr-counts">
          {s.passed > 0 && (
            <span className="work-pr-count">
              <CheckGlyph state="passed" />
              {tf("work_tab.pr.passed", { count: s.passed })}
            </span>
          )}
          {s.failed > 0 && (
            <span className="work-pr-count is-failed">
              <CheckGlyph state="failed" />
              {tf("work_tab.pr.failed", { count: s.failed })}
            </span>
          )}
          {s.running > 0 && (
            <span className="work-pr-count">
              <CheckGlyph state="running" />
              {tf("work_tab.pr.running", { count: s.running })}
            </span>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <ul className="work-pr-failed-list">
          {shown.map((name, i) => (
            // A repeated check name is possible (one per matrix cell), so the position keys it.
            // biome-ignore lint/suspicious/noArrayIndexKey: names repeat; the list never reorders
            <li key={i} className="work-pr-failed">
              <CheckGlyph state="failed" />
              {name}
            </li>
          ))}
          {s.failed > shown.length && (
            <li className="work-pr-more">
              {tf("work_tab.pr.more", { count: s.failed - shown.length })}
            </li>
          )}
        </ul>
      )}
      <button type="button" className="work-pr-link" onClick={() => onOpenUrl(pull.url)}>
        {t("work_tab.pr.open")}
      </button>
      {retry}
    </div>,
  );
}

function section(age: string | null, body: ReactElement | null): ReactElement {
  return (
    <section className="work-pr">
      <div className="work-pr-bar">
        <span className="lbl work-pr-label">{t("pulls.heading")}</span>
        {age !== null && <span className="work-pr-age">{age}</span>}
      </div>
      {body}
    </section>
  );
}
