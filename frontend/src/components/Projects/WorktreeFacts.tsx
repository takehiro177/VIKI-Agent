/** The worktree page's facts: what its Review says about git (`gitFacts`, read by `useGitFacts`),
 * the one line of why (`whyText`) and the facts line (`WorktreeFacts`). */
import { type ReactElement, useEffect, useState } from "react";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import { t, tf } from "../../i18n/t";
import type { GitFacts, ProjectFacts, Stage } from "../../state/stage";

/** `committable` is false while a merge, rebase or the like is in progress or the change list was
 * cut short; a fast-forward counts only with a target branch to integrate into. */
export function gitFacts(review: ReviewJson): GitFacts {
  const target = review.integration?.target_branch ?? null;
  return {
    changes: review.entries.length,
    committable: !review.in_progress && !review.truncated,
    ahead: review.integration?.ahead ?? 0,
    remote: review.remote !== null,
    fastForward: target !== null && review.integration?.fast_forward === true,
    base: target ?? "",
  };
}

/** "idle" before anything is read (or when git is not asked), "unknown" after a failed read. */
export interface GitRead {
  status: "idle" | "loading" | "ready" | "unknown";
  facts: GitFacts | null;
}

const IDLE: GitRead = { status: "idle", facts: null };
const LOADING: GitRead = { status: "loading", facts: null };

/** Reads the worktree's Review while `enabled`, and again whenever `stamp` changes. */
export function useGitFacts(
  api: ReviewApi,
  workspaceId: string,
  worktreeId: string,
  enabled: boolean,
  stamp: string,
): GitRead {
  const [read, setRead] = useState<GitRead>(enabled ? LOADING : IDLE);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stamp asks again.
  useEffect(() => {
    if (!enabled) {
      setRead(IDLE);
      return;
    }
    const controller = new AbortController();
    setRead((now) => (now.status === "ready" ? now : LOADING));
    api.review(workspaceId, worktreeId, controller.signal).then(
      (review) => {
        if (!controller.signal.aborted) setRead({ status: "ready", facts: gitFacts(review) });
      },
      () => {
        if (!controller.signal.aborted) setRead({ status: "unknown", facts: null });
      },
    );
    return () => controller.abort();
  }, [api, workspaceId, worktreeId, enabled, stamp]);
  return read;
}

/** Line 3's words: why the worktree stands where it does. An untrusted project says so first. */
export function whyText(f: ProjectFacts, s: Stage): string {
  if (!f.trusted) return t("projects.why.untrusted");
  if (f.phase === "failed") return t("projects.why.failed");
  switch (s) {
    case "missing":
      return t("projects.why.missing");
    case "setting_up":
      return t("projects.why.setting_up");
    case "merged":
      return t("projects.why.merged");
    case "needs_you":
      return t("projects.why.needs_you");
    case "working":
      return t("projects.why.working");
    case "idle":
      return t("projects.why.idle");
  }
}

export interface WorktreeFactsProps {
  branch: string | null;
  git: GitRead;
  onRefresh: () => void;
}

/** Line 4: "{branch} from {base} · {n} changed · ↑{ahead}", or "Git status unknown." and Refresh. */
export function WorktreeFacts({ branch, git, onRefresh }: WorktreeFactsProps): ReactElement {
  const f = git.facts;
  const from =
    branch !== null && f !== null && f.base !== ""
      ? tf("projects.line.from", { branch, base: f.base })
      : (branch ?? "");
  const parts = [
    from,
    ...(f === null
      ? []
      : [
          f.changes > 0
            ? tf("projects.line.changed", { count: f.changes })
            : t("projects.line.clean"),
          ...(f.ahead > 0 ? [tf("projects.line.ahead", { count: f.ahead })] : []),
        ]),
  ].filter((part) => part !== "");
  return (
    <p className="worktree-facts">
      {parts.length > 0 ? <span>{parts.join(" · ")}</span> : null}
      {git.status === "unknown" ? (
        <>
          <span role="status">{t("projects.git_unknown")}</span>
          <button type="button" className="btn txt sm" onClick={onRefresh}>
            {t("projects.refresh")}
          </button>
        </>
      ) : null}
    </p>
  );
}
