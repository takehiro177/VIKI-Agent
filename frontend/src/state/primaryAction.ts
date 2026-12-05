import type { PrFacts, PrPull } from "./pullFacts";
import { isMerged, type ProjectFacts } from "./stage";

export type PrimaryAction =
  | { kind: "trust" }
  | { kind: "none" }
  | { kind: "retry" }
  | { kind: "remove_from_list" }
  | { kind: "clean_up" }
  | { kind: "answer_in_chat" }
  | { kind: "open_chat" }
  | { kind: "commit" }
  | { kind: "commit_in_chat" }
  | { kind: "start_chat" }
  | { kind: "integrate"; base: string }
  | { kind: "fix_conflicts" }
  | { kind: "update_from_base" }
  | { kind: "sync" }
  | { kind: "pull" }
  | { kind: "push"; count: number }
  | ({ kind: "publish" } & OpenPr)
  | ({ kind: "open_draft" } & OpenPr)
  | { kind: "remove_worktree" }
  | { kind: "send_failures"; number: number }
  | { kind: "send_review"; number: number }
  | { kind: "mark_ready"; number: number }
  | { kind: "waiting_checks" }
  | { kind: "waiting_review" }
  | { kind: "merge"; number: number; headOid: string };

/** How a draft pull request is opened: through `gh` with what its confirm shows, or, when `gh` is
 * missing or signed out, on GitHub's compare page. */
type OpenPr =
  | { via: "gh"; branch: string; base: string; title: string }
  | { via: "page"; reason: "gh_missing" | "gh_signed_out"; compareUrl: string };

/** Rows 15 and 19: the draft pull request's start, or null when the facts cannot name one. */
function openPr(f: ProjectFacts, base: string, pr: PrFacts | undefined): OpenPr | null {
  if (pr?.read === "gh_missing" || pr?.read === "gh_signed_out") {
    return pr.compareUrl === null
      ? null
      : { via: "page", reason: pr.read, compareUrl: pr.compareUrl };
  }
  if (pr?.read !== "ok" || !f.branch || !f.title) return null;
  return { via: "gh", branch: f.branch, base, title: f.title };
}

/** Rows 20 to 26 for a pull request that is not merged at this head. */
function pullAction(p: PrPull): PrimaryAction {
  if (p.state === "closed") return { kind: "remove_worktree" };
  if (p.checks === "failed") return { kind: "send_failures", number: p.number };
  if (p.review === "changes_requested") return { kind: "send_review", number: p.number };
  if (p.draft) return { kind: "mark_ready", number: p.number };
  if (p.checks === "pending") return { kind: "waiting_checks" };
  if (p.review === "required" || !p.headMatches || p.mergeState === "blocked") {
    return { kind: "waiting_review" };
  }
  return { kind: "merge", number: p.number, headOid: p.headOid };
}

/** The main-button table's rows, first match wins. Merge is row 26: only an open pull request that
 * `stage` calls ready to merge reaches it. A Bot's worktree never gets a git or pull request kind
 * (rows 6, 12, 14-26 and Remove worktree): the worktree page offers it none. */
export function primaryAction(f: ProjectFacts): PrimaryAction {
  if (!f.trusted) return { kind: "trust" };
  if (f.phase === "setting_up") return { kind: "none" };
  if (f.phase === "failed") return { kind: "retry" };
  if (f.missing) return { kind: "remove_from_list" };
  if (isMerged(f)) return { kind: "clean_up" };
  const g = f.git;
  if (!f.bot && g !== null && ((g.conflicts ?? 0) > 0 || (g.operation ?? null) !== null)) {
    return { kind: "fix_conflicts" };
  }
  if (f.chats.waitingId !== null) return { kind: "answer_in_chat" };
  if (f.chats.runningId !== null) return { kind: "open_chat" };
  const chat: PrimaryAction = f.chats.count > 0 ? { kind: "open_chat" } : { kind: "start_chat" };
  if (g === null) return chat;
  if (g.changes > 0) return g.committable ? { kind: "commit" } : { kind: "commit_in_chat" };
  const pr = f.bot ? undefined : f.pr;
  // A merged pull request of an older head is none: the branch was reused.
  const readPull = pr?.read === "ok" ? pr.pull : null;
  const pull = readPull !== null && readPull.state !== "merged" ? readPull : null;
  const up = g.upstream ?? null;
  if (pull === null && g.ahead === 0 && (up?.behind ?? 0) === 0) return chat;
  if (
    pull?.state === "open" &&
    (pull.mergeable === "conflicting" || pull.mergeState === "behind")
  ) {
    return { kind: "update_from_base" };
  }
  if (!g.remote) {
    if (g.fastForward) return { kind: "integrate", base: g.base };
    return (g.behind ?? 0) > 0 && !f.bot ? { kind: "update_from_base" } : chat;
  }
  if (up !== null && !f.bot) {
    if (up.ahead > 0 && up.behind > 0) return { kind: "sync" };
    if (up.behind > 0) return { kind: "pull" };
    if (up.ahead > 0) return { kind: "push", count: up.ahead };
  }
  if (pull !== null) return pullAction(pull);
  if (pr === undefined || g.upstream === undefined) return chat;
  const open = openPr(f, g.base, pr);
  if (open === null) return chat;
  return { kind: g.upstream === null ? "publish" : "open_draft", ...open };
}
