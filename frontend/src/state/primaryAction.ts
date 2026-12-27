import type { PrFacts, PrPull } from "./pullFacts";
import { type GitFacts, isMerged, type ProjectFacts } from "./stage";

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
  | { kind: "open_card" }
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

/** What the main button reads: a worktree's facts plus whether its Bot copy was made for a Kanban
 * card, and whether the user adopted it. `card` counts only together with `bot`; a card link on a
 * plain worktree changes nothing. */
export type ActionFacts = ProjectFacts & { card?: boolean; adopted?: boolean };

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

/** Whether GitHub may have no such base branch: only a copy from the remote shows that it does. */
const baseUnseen = (g: GitFacts): boolean => (g.baseCopy ?? "remote") !== "remote";

/** Whether commits wait here for a pull request that cannot open until the base is pushed. */
export function waitsForBase(f: ActionFacts): boolean {
  const g = f.git;
  if (g === null || f.bot || !g.remote || g.ahead === 0 || !baseUnseen(g)) return false;
  return f.pr?.read === "ok" && (f.pr.pull === null || f.pr.pull.state === "merged");
}

/** Rows 20 to 26 for a pull request that is not merged at this head. A card's copy is fixed and
 * removed through its card, so rows 20 to 22 read Open card there. */
function pullAction(p: PrPull, cardCopy: boolean): PrimaryAction {
  if (p.state === "closed") return cardCopy ? { kind: "open_card" } : { kind: "remove_worktree" };
  if (p.checks === "failed") {
    return cardCopy ? { kind: "open_card" } : { kind: "send_failures", number: p.number };
  }
  if (p.review === "changes_requested") {
    return cardCopy ? { kind: "open_card" } : { kind: "send_review", number: p.number };
  }
  // The server refuses Mark ready (`pr_changed`) when the pull request's head is not the worktree's.
  if (p.draft && p.headMatches) return { kind: "mark_ready", number: p.number };
  if (p.checks === "pending") return { kind: "waiting_checks" };
  if (p.review === "required" || !p.headMatches || p.mergeState === "blocked") {
    return { kind: "waiting_review" };
  }
  return { kind: "merge", number: p.number, headOid: p.headOid };
}

/** The main-button table's rows, first match wins. Merge is row 26: only an open pull request that
 * `stage` calls ready to merge reaches it. A Bot's worktree never gets a git kind (rows 6, 12, 14,
 * 16-18): the worktree page offers it none. A plain Bot's worktree gets no pull request kind
 * either (rows 15, 19 and 20-26). A card's copy (`bot` and `card`) gets rows 23-26, and rows 15, 19
 * and 20-22 read Open card: Publish, the fixes and the removal live on the Kanban card. */
export function primaryAction(f: ActionFacts): PrimaryAction {
  if (!f.trusted) return f.protected ? { kind: "none" } : { kind: "trust" };
  if (f.phase === "setting_up") return { kind: "none" };
  if (f.phase === "failed") return { kind: "retry" };
  if (f.missing) return { kind: "remove_from_list" };
  // A chat that waits or runs there comes first. The server cleans up only the worktrees VIKI
  // Agent made.
  const busy = f.chats.waitingId !== null || f.chats.runningId !== null;
  if (!busy && isMerged(f)) return { kind: f.adopted ? "remove_worktree" : "clean_up" };
  const g = f.git;
  const midOperation = g !== null && ((g.conflicts ?? 0) > 0 || (g.operation ?? null) !== null);
  if (!f.bot && midOperation) return { kind: "fix_conflicts" };
  if (f.chats.waitingId !== null) return { kind: "answer_in_chat" };
  if (f.chats.runningId !== null) return { kind: "open_chat" };
  const chat: PrimaryAction = f.chats.count > 0 ? { kind: "open_chat" } : { kind: "start_chat" };
  if (g === null) return chat;
  if (g.changes > 0) return g.committable ? { kind: "commit" } : { kind: "commit_in_chat" };
  const cardCopy = f.bot === true && f.card === true;
  const pr = f.bot && !cardCopy ? undefined : f.pr;
  // A merged pull request of an older head is none: the branch was reused.
  const readPull = pr?.read === "ok" ? pr.pull : null;
  const pull = readPull !== null && readPull.state !== "merged" ? readPull : null;
  const up = g.upstream ?? null;
  const level = up === null || (up.ahead === 0 && up.behind === 0);
  if (pull === null && g.ahead === 0 && level) return chat;
  // After an update the merge waits here, and GitHub keeps its old answer until it is pushed.
  const updated = (g.behind ?? 0) === 0 && up !== null && up.ahead > 0;
  if (
    pull?.state === "open" &&
    !updated &&
    (pull.mergeable === "conflicting" || pull.mergeState === "behind")
  ) {
    return f.bot ? chat : { kind: "update_from_base" };
  }
  if (!g.remote) {
    if (g.fastForward) return { kind: "integrate", base: g.base };
    // An update merges the remote's copy of the base, and an unpushed one has none.
    const updates = (g.behind ?? 0) > 0 && g.baseCopy !== "unpushed";
    return updates && !f.bot ? { kind: "update_from_base" } : chat;
  }
  if (up !== null && (up.ahead > 0 || up.behind > 0)) {
    if (f.bot) return chat;
    if (up.ahead > 0 && up.behind > 0) return { kind: "sync" };
    if (up.behind > 0) return { kind: "pull" };
    return { kind: "push", count: up.ahead };
  }
  // A Bot copy mid-operation has no Fix conflicts button: it stays in chat, never Merge.
  if (f.bot && midOperation) return chat;
  if (pull !== null) return pullAction(pull, cardCopy);
  if (pr === undefined || g.upstream === undefined) return chat;
  const open = openPr(f, g.base, pr);
  if (open === null) return chat;
  if (cardCopy) return { kind: "open_card" };
  // The compare page's link is null already when the server saw no copy of the base.
  if (open.via === "gh" && baseUnseen(g)) return chat;
  return { kind: g.upstream === null ? "publish" : "open_draft", ...open };
}
