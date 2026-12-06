/** The Work tab's branch tree: one project's worktrees as rows with their facts, nesting, order and
 * fold. Pure: the component draws it, App feeds it. */
import type { WorktreeJson } from "../clients/code/rootsApi";
import type { BotRow } from "../clients/messaging/botsApi";
import type { ProfileIdentityV1 } from "../clients/profiles/profileApi";
import type { CardRunView } from "../components/Kanban/kanbanCards";
import { baseBranch } from "../components/Projects/WorktreeFacts";
import { runChat, shownRows } from "../components/RightRail/botHomeGroups";
import { t, tf } from "../i18n/t";
import type { ProjectGroup, ProjectRow, PullRead } from "./projects";
import { pullSummary } from "./pullSummary";
import { type Stage, stageRank } from "./stage";

export interface TreeInput {
  group: ProjectGroup;
  worktrees: readonly WorktreeJson[];
  pulls: PullRead | undefined;
  hereId: string | null;
  healthFailed: boolean;
  bots: readonly BotRow[];
  chatsIn: (worktreeId: string) => readonly { session_id: string; title: string }[];
}

export type TreePull =
  | { kind: "none" }
  | { kind: "open"; number: number; checks: "failed" | "passed" | "running" | null }
  | { kind: "merged" | "closed"; number: number };

export type TreeWho =
  | { kind: "bot"; name: string; profileId: string | null; identity: ProfileIdentityV1 | null }
  | { kind: "chat"; title: string };

export interface TreeRow {
  worktreeId: string;
  name: string;
  stage: Stage;
  depth: 0 | 1;
  here: boolean;
  /** "↑3 ↓1": each arrow only when its count is above 0; "" when git is unknown. */
  arrows: string;
  /** Null when the pull request is unknown (no read, a refusal or a row error). */
  pull: TreePull | null;
  who: TreeWho | null;
  openChat: string | null;
}

export interface BranchTree {
  state: "ok" | "untrusted" | "gone";
  baseName: string | null;
  mainState: string | null;
  gitFailed: boolean;
  rows: TreeRow[];
  /** How many leading rows show before "Show more": max(shownRows(total), rows through the last
   * needs-you family), whole families, all rows when one would stay hidden. */
  shown: number;
  /** The "Show N more" words, null when every row shows. */
  more: string | null;
}

const QUIET: ReadonlySet<Stage> = new Set<Stage>(["idle", "merged"]);

function arrowsOf(row: ProjectRow): string {
  const g = row.facts.git;
  if (g === null) return "";
  return [
    ...(g.ahead > 0 ? [tf("projects.line.ahead", { count: g.ahead })] : []),
    ...((g.behind ?? 0) > 0 ? [tf("projects.line.behind", { count: g.behind ?? 0 })] : []),
  ].join(" ");
}

/** The pull request of one worktree as the tree shows it, plus the branch it targets. */
function pullOf(
  pulls: PullRead | undefined,
  id: string,
): { pull: TreePull | null; base: string | null } {
  if (pulls === undefined || pulls.refusal !== null) return { pull: null, base: null };
  const entry = pulls.byWorktree.get(id);
  if (entry === undefined || "error" in entry) return { pull: null, base: null };
  if (entry.pull === null) return { pull: { kind: "none" }, base: null };
  const { number, state } = entry.pull;
  const base = entry.pull.base_ref_name ?? null;
  if (state === "MERGED") return { pull: { kind: "merged", number }, base };
  if (state === "CLOSED") return { pull: { kind: "closed", number }, base };
  const s = pullSummary(entry.pull);
  const checks =
    s.failed > 0 ? "failed" : s.running > 0 ? "running" : s.passed > 0 ? "passed" : null;
  return { pull: { kind: "open", number, checks }, base };
}

function whoOf(
  row: ProjectRow,
  worktree: WorktreeJson | undefined,
  input: TreeInput,
  id: string,
): { who: TreeWho | null; openChat: string | null } {
  const card = row.card ?? worktree?.card ?? null;
  if (card !== null) {
    const runs = new Map<string, CardRunView>();
    for (const bot of input.bots) {
      const run = bot.card_runs?.find((r) => r.ref === card.ref && r.state === "live");
      if (
        bot.workspace_id === card.vault_id &&
        bot.profile !== null &&
        run !== undefined &&
        !runs.has(card.ref)
      ) {
        runs.set(card.ref, { bot, run });
      }
    }
    const hit = runs.get(card.ref);
    if (hit?.bot.profile) {
      const identity = hit.bot.profile.identity;
      return {
        who: { kind: "bot", name: identity.name, profileId: hit.bot.profile_id, identity },
        openChat: runChat(runs, card.ref),
      };
    }
  }
  const copy = worktree?.bot_copy;
  if (copy !== undefined && !copy.released && copy.bot_name !== null && copy.bot_name !== "") {
    const named = input.bots.filter((b) => b.profile?.identity.name === copy.bot_name);
    const first = named[0];
    const one = first !== undefined && named.every((b) => b.profile_id === first.profile_id);
    return {
      who: {
        kind: "bot",
        name: copy.bot_name,
        profileId: one ? first.profile_id : null,
        identity: one ? (first.profile?.identity ?? null) : null,
      },
      openChat: null,
    };
  }
  const chats = input.chatsIn(id);
  const wanted = row.facts.chats.waitingId ?? row.facts.chats.runningId;
  const chat = chats.find((c) => c.session_id === wanted) ?? chats[0];
  if (chat !== undefined) {
    return { who: { kind: "chat", title: chat.title }, openChat: chat.session_id };
  }
  return { who: null, openChat: null };
}

/** The five-row rule over the ordered families: target = max(shownRows(total), rows through the
 * last family holding a needs-you row); whole families only; one hidden row shows too. `more` is
 * the quiet label when every hidden row is idle or merged. The here family leads, so it always
 * shows. */
function foldOf(groups: readonly TreeRow[][]): { shown: number; more: string | null } {
  const total = groups.reduce((n, g) => n + g.length, 0);
  let needs = 0;
  let seen = 0;
  for (const g of groups) {
    seen += g.length;
    if (g.some((r) => r.stage === "needs_you")) needs = seen;
  }
  const target = Math.max(shownRows(total), needs);
  let shown = 0;
  for (const g of groups) {
    if (shown >= target) break;
    shown += g.length;
  }
  if (total - shown === 1) shown = total;
  const hidden = total - shown;
  if (hidden === 0) return { shown, more: null };
  const hiddenRows = groups.flat().slice(shown);
  const allQuiet = hiddenRows.every((r) => QUIET.has(r.stage));
  return {
    shown,
    more: tf(allQuiet ? "work_tab.tree.more_quiet" : "work_tab.tree.more", { count: hidden }),
  };
}

export function branchTree(input: TreeInput): BranchTree {
  const { group, pulls } = input;
  const state = group.gone ? "gone" : !group.trusted ? "untrusted" : "ok";
  const baseName =
    group.main?.branch ??
    (group.base
      ? baseBranch({ name: group.base, remote: group.baseRemote ?? null, oid: null })
      : null);
  const mainState = group.main
    ? group.main.changes > 0
      ? tf("projects.line.changed", { count: group.main.changes })
      : t("projects.line.clean")
    : null;
  const head = { state, baseName, mainState, gitFailed: input.healthFailed } as const;
  if (state !== "ok") return { ...head, rows: [], shown: 0, more: null };

  const source = group.rows.filter((r) => r.kind === "worktree" && r.worktreeId !== null);
  const byBranch = new Map<string, ProjectRow>();
  for (const r of source)
    if (r.branch !== null && !byBranch.has(r.branch)) byBranch.set(r.branch, r);
  const pullAt = new Map(source.map((r) => [r.key, pullOf(pulls, r.worktreeId ?? "")]));

  // A row's candidate parent: the row whose branch its pull request targets (any pull state).
  const candidate = (r: ProjectRow): ProjectRow | null => {
    const base = pullAt.get(r.key)?.base;
    const parent = base === null || base === undefined ? undefined : byBranch.get(base);
    return parent !== undefined && parent !== r ? parent : null;
  };
  // One level at most: a row whose own parent is itself nested stays on top.
  const parentOf = new Map<string, ProjectRow>();
  for (const r of source) {
    const p = candidate(r);
    if (p !== null && candidate(p) === null) parentOf.set(r.key, p);
  }

  // A quiet (idle or merged) member adds nothing to its family's rank: an all-quiet family is
  // ordered by its tier, not by this number.
  const rankOf = (r: ProjectRow): number =>
    QUIET.has(r.stage) ? Number.POSITIVE_INFINITY : stageRank(r.stage);
  type Family = { rows: ProjectRow[]; rank: number; name: string };
  const families: Family[] = [];
  const familyOf = new Map<string, Family>();
  for (const r of source) {
    if (parentOf.has(r.key)) continue;
    const fam = { rows: [r], rank: rankOf(r), name: r.name };
    families.push(fam);
    familyOf.set(r.key, fam);
  }
  for (const r of source) {
    const p = parentOf.get(r.key);
    const fam = p === undefined ? undefined : familyOf.get(p.key);
    if (fam === undefined) continue;
    fam.rows.push(r);
    fam.rank = Math.min(fam.rank, rankOf(r));
  }
  for (const fam of families) {
    const [parent, ...kids] = fam.rows;
    if (parent === undefined) continue;
    kids.sort(
      (a, b) =>
        stageRank(a.stage) - stageRank(b.stage) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    fam.rows = [parent, ...kids];
  }
  // The chat's own family leads, then families with a live member (best member's rank, then the
  // parent's name), then all-quiet families: idle ones before merged-only ones, by name.
  const tier = (f: Family): number => {
    if (f.rows.some((r) => r.worktreeId === input.hereId)) return 0;
    if (f.rows.some((r) => !QUIET.has(r.stage))) return 1;
    return f.rows.some((r) => r.stage === "idle") ? 2 : 3;
  };
  families.sort(
    (a, b) =>
      tier(a) - tier(b) ||
      (tier(a) === 1 ? a.rank - b.rank : 0) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );

  const worktrees = new Map(input.worktrees.map((w) => [w.worktree_id, w]));
  const toRow = (r: ProjectRow): TreeRow => {
    const id = r.worktreeId ?? "";
    const here = id === input.hereId;
    const who = here ? { who: null, openChat: null } : whoOf(r, worktrees.get(id), input, id);
    return {
      worktreeId: id,
      name: r.name,
      stage: r.stage,
      depth: parentOf.has(r.key) ? 1 : 0,
      here,
      arrows: arrowsOf(r),
      pull: pullAt.get(r.key)?.pull ?? null,
      ...who,
    };
  };
  const built = families.map((f) => f.rows.map(toRow));
  return { ...head, rows: built.flat(), ...foldOf(built) };
}

/** "↑3 ↓1 · #41", "#38 merged", "↑2 · no PR", or "" when nothing is known. The check glyph is the
 * component's. */
export function factsText(row: TreeRow): string {
  const p = row.pull;
  const pull =
    p === null
      ? ""
      : p.kind === "none"
        ? t("work_tab.tree.no_pr")
        : p.kind === "open"
          ? `#${p.number}`
          : tf(p.kind === "merged" ? "work_tab.tree.merged" : "work_tab.tree.closed", {
              number: p.number,
            });
  return [row.arrows, pull].filter((part) => part !== "").join(" · ");
}
