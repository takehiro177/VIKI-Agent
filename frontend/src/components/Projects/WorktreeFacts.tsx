/** The worktree page's facts: what the project's git health says about one worktree (read by
 * `useHealth`), the one line of why (`whyText`) and the facts line (`WorktreeFacts`). */
import { type ReactElement, useEffect, useState } from "react";
import type { DecisionJson } from "../../clients/code/rootsApi";
import {
  type HealthBaseJson,
  type HealthWorktreeJson,
  type SyncApi,
  SyncApiError,
} from "../../clients/code/syncApi";
import { en } from "../../i18n";
import { t, tf, tn } from "../../i18n/t";
import { primaryAction, waitsForBase } from "../../state/primaryAction";
import { arrowWords, gitFactsOf, keptReasonText } from "../../state/projects";
import { type GitFacts, openPull, type ProjectFacts, type Stage } from "../../state/stage";

/** "idle" before anything is read (or when git is not asked), "unknown" after a failed read, an
 * older server's answer included. `health` and `base` are what the facts came from. */
export interface GitRead {
  status: "idle" | "loading" | "ready" | "unknown";
  facts: GitFacts | null;
  health: HealthWorktreeJson | null;
  base: HealthBaseJson | null;
}

const IDLE: GitRead = { status: "idle", facts: null, health: null, base: null };
const LOADING: GitRead = { ...IDLE, status: "loading" };
const UNKNOWN: GitRead = { ...IDLE, status: "unknown" };

/** Reads the worktree's health while `enabled` and `api` is given, and again whenever `stamp`
 * changes. A row the server could not read (it answers a code) counts as unknown. */
export function useHealth(
  api: Pick<SyncApi, "health"> | undefined,
  workspaceId: string,
  worktreeId: string,
  enabled: boolean,
  stamp: string,
): GitRead {
  const on = enabled && api !== undefined;
  const [read, setRead] = useState<GitRead>(on ? LOADING : IDLE);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stamp asks again.
  useEffect(() => {
    if (!on || api === undefined) {
      setRead(IDLE);
      return;
    }
    const controller = new AbortController();
    setRead((now) => (now.status === "ready" ? now : LOADING));
    api.health(workspaceId, worktreeId, controller.signal).then(
      (json) => {
        if (controller.signal.aborted) return;
        const row = json.worktrees.find((item) => item.worktree_id === worktreeId);
        setRead(
          row === undefined || "error" in row
            ? UNKNOWN
            : {
                status: "ready",
                facts: gitFactsOf(row, json.base),
                health: row,
                base: json.base,
              },
        );
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // A busy server keeps the last good read, as the projects store does.
        const busy = error instanceof SyncApiError && error.code === "overloaded";
        setRead((now) => (busy && now.status === "ready" ? now : UNKNOWN));
      },
    );
    return () => controller.abort();
  }, [api, workspaceId, worktreeId, on, stamp]);
  return read;
}

/** What a stopped merge or other operation says; null when git stopped nothing. */
function stoppedGitText(g: GitFacts | null): string | null {
  const conflicts = g?.conflicts ?? 0;
  const operation = g?.operation ?? null;
  if (g === null || (conflicts === 0 && operation === null)) return null;
  if (operation === "rebase") return t("projects.why.rebase");
  if (operation === "merge" && conflicts === 0) {
    return tf("projects.why.operation", { operation: "merge" });
  }
  // Conflicts can stay with no operation open, as after `git stash pop`.
  if (operation === null) return tn("projects.why.unmerged", conflicts, { n: conflicts });
  if (operation === "merge") {
    return conflicts === 1
      ? t("projects.why.conflicts_one")
      : tf("projects.why.conflicts", { n: conflicts });
  }
  return tf("projects.why.operation", { operation: operation.replace("_", "-") });
}

/** Why the button opens GitHub's page instead of a pull request: `gh` is missing or signed out.
 * Null when the main button is anything else (no compare link gives the chat's button). */
function ghText(f: ProjectFacts): string | null {
  const action = primaryAction(f);
  if ((action.kind !== "publish" && action.kind !== "open_draft") || action.via !== "page") {
    return null;
  }
  return t(`projects.why.${action.reason}`);
}

/** Which cause of the open pull request needs the user, in the main button's order; null for
 * none. */
function pullText(f: ProjectFacts): string | null {
  const pull = openPull(f);
  if (pull === null) return null;
  if (pull.mergeable === "conflicting") return t("projects.why.pull_conflict");
  if (pull.mergeState === "behind") return t("projects.why.pull_behind");
  if (pull.checks === "failed") return t("projects.why.pull_failed");
  if (pull.review === "changes_requested") return t("projects.why.pull_changes");
  return null;
}

/** A stage's own line; Needs you names its cause, and Ready to merge names passed checks only
 * where there are some. Idle has none: the word beside it says it all. */
export function stageWhy(f: ProjectFacts, s: Stage): string | null {
  if (s === "idle") return null;
  if (s === "needs_you" && f.chats.waitingId === null) {
    const cause = stoppedGitText(f.git) ?? pullText(f);
    if (cause !== null) return cause;
  }
  if (s === "ready_to_merge" && f.pr?.read === "ok" && f.pr.pull?.noChecks)
    return t("projects.why.ready_no_checks");
  return t(`projects.why.${s}`);
}

/** Which wait an open pull request is in: only checks pending, only review pending, else both or
 * not known. */
function inReviewText(f: ProjectFacts): string {
  const pull = f.pr?.read === "ok" ? f.pr.pull : null;
  if (pull === null) return t("projects.why.in_review");
  const checks = pull.checks === "pending";
  const review = pull.review === "required";
  if (review && !checks)
    return t(
      pull.noChecks ? "projects.why.in_review_review_only" : "projects.why.in_review_review",
    );
  if (checks && !review) return t("projects.why.in_review_checks");
  return t("projects.why.in_review");
}

/** Line 3's words: why the worktree stands where it does; null when the stage beside it says it
 * all. An untrusted project says so first. */
export function whyText(f: ProjectFacts, s: Stage): string | null {
  if (f.protected) return t("projects.why.protected");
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
      return stageWhy(f, s);
    case "working":
      return t("projects.why.working");
    case "ready_to_merge":
      return stageWhy(f, s);
    case "in_review":
      return inReviewText(f);
    case "idle":
      if (waitsForBase(f)) return tf("projects.why.base_unpushed", { base: f.git?.base ?? "" });
      return ghText(f);
  }
}

export interface WorktreeFactsProps {
  branch: string | null;
  git: GitRead;
  onRefresh: () => void;
}

/** The base's own branch name: "main" for "origin/main". */
export function baseBranch(base: HealthBaseJson): string {
  return base.remote !== null && base.name.startsWith(`${base.remote}/`)
    ? base.name.slice(base.remote.length + 1)
    : base.name;
}

/** A health row's change count in words: "clean", "3 changed", or "2000+ changed" when the server
 * cut the change list short, since the count is then only a floor. */
export function changedWords(changes: number, truncated: boolean): string {
  if (changes <= 0) return t("projects.line.clean");
  return tf(truncated ? "projects.line.changed_more" : "projects.line.changed", { count: changes });
}

/** Line 4:"{branch} from {base} · {n} changed · ↑{ahead} ↓{behind} {base}", or "Git status unknown."
 * and Refresh. The arrows count commits against the base's name and show only when not zero, or as
 * "↑? ↓?" with no name when there is nothing to count against. */
export function WorktreeFacts({ branch, git, onRefresh }: WorktreeFactsProps): ReactElement {
  const f = git.facts;
  const { base } = git;
  const from =
    branch !== null && base !== null
      ? tf("projects.line.from", { branch, base: baseBranch(base) })
      : (branch ?? "");
  const arrows = f === null ? "" : arrowWords(f);
  const parts = [
    from,
    ...(f === null
      ? []
      : [
          changedWords(f.changes, f.truncated ?? false),
          arrows !== "" && !f.uncounted ? `${arrows} ${f.base}` : arrows,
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

/** Why a Done kept the worktree, as a sentence that stands alone: a protected folder gets the full
 * "Kept the worktree: …" words, any other reason its catalog words. */
export function keptWords(decision: DecisionJson): string {
  return decision.reason === "protected_inside"
    ? t("projects.remove.protected_inside")
    : keptReasonText(decision);
}

/** `done`'s refusal codes that stand for a keep reason. */
const KEEP_CODES: Readonly<Record<string, string>> = {
  worktree_in_use: "live",
  trust_required: "untrusted",
};

/** A refused Clean up in the words of the reason that kept the worktree; null when the code names
 * none. A refusal carries no date, so `recent` ends at "Changed recently.". */
export function refusedKeepWords(code: string): string | null {
  const reason = KEEP_CODES[code] ?? code;
  if (!Object.hasOwn(en, `worktrees.reason.${reason}`)) return null;
  const words = keptWords({
    worktree_id: "",
    action: "keep",
    reason: reason as DecisionJson["reason"],
    idle_since: null,
    eligible_at: null,
    bytes: null,
  });
  return reason === "recent" ? words.replace("; eligible from .", ".") : words;
}
