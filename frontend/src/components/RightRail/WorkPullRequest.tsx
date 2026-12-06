/**
 * The Work tab's pull request card for a worktree chat. Everything GitHub sends (title, number,
 * check names, url) is drawn as text nodes; the url goes to `onOpenUrl` as it came, never into an
 * anchor. The card has no action of its own beyond Open on GitHub and, after a failed read, Retry:
 * the worktree card above it keeps the one main button.
 */
import type { ReactElement } from "react";
import { t, tf } from "../../i18n/t";
import type { PullRead } from "../../state/projects";
import { pullSummary } from "../../state/pullSummary";
import { shortAge } from "../../state/shortAge";
import { pullRefusal } from "../Workbench/PullRequest";
import "./WorkPullRequest.css";

/** How many failed check names the card lists before "+N more". */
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
  if (read === undefined)
    return section(null, <p className="work-pr-note">{t("issues.loading")}</p>);
  if (read.refusal === "gh_missing" || read.refusal === "gh_signed_out")
    return section(null, <p className="work-pr-note">{pullRefusal(read.refusal)}</p>);
  if (read.refusal !== null) return null;

  const row = read.byWorktree.get(worktreeId);
  const pull = row !== undefined && "pull" in row ? row.pull : null;
  const failed = read.status === "failed";
  // A row error (branch_missing, not_github, ...) and "no pull request" draw nothing; only a read
  // that did not answer at all still owes the owner a Retry.
  if (pull === null && !failed) return null;
  if (row !== undefined && "error" in row && !failed) return null;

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
              <span className="work-pr-glyph is-passed" aria-hidden="true">
                ✓
              </span>
              {tf("work_tab.pr.passed", { count: s.passed })}
            </span>
          )}
          {s.failed > 0 && (
            <span className="work-pr-count is-failed">
              <span className="work-pr-glyph is-failed" aria-hidden="true">
                ✗
              </span>
              {tf("work_tab.pr.failed", { count: s.failed })}
            </span>
          )}
          {s.running > 0 && (
            <span className="work-pr-count">
              <span className="work-pr-glyph is-running" aria-hidden="true">
                ○
              </span>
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
              ✗ {name}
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
