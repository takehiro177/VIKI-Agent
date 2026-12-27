/** Bot Home's card facts: which worktree a Bot's card chip shows, the chip's words, and a closed
 * card's one-line result. Pure: the facts come from `state/branchTree.ts`, never a second copy. */

import { t, tf } from "../../i18n/t";
import { branchTree, factsText, type TreeRow } from "../../state/branchTree";
import type { HealthRead, ProjectGroup, ProjectRow, PullRead } from "../../state/projects";
import type { Stage } from "../../state/stage";
import type { CardRead } from "../Kanban/kanbanBody";
import type { CheckState } from "./CheckGlyph";

export interface CardWorktree {
  workspaceId: string;
  worktreeId: string;
  name: string;
  stage: Stage;
  /** Null when the project's tree is not "ok" (untrusted or gone). */
  row: TreeRow | null;
}

/** How many projects Bot Home reads health and pull requests for at once. */
export const HOME_PROJECTS = 4;

/** One worktree per card ref of `refs` in the vault `vaultId`: the Bot's copy first, else the first
 * in group order. */
export function cardWorktrees(i: {
  groups: readonly ProjectGroup[];
  pulls?: ReadonlyMap<string, PullRead>;
  health?: ReadonlyMap<string, HealthRead>;
  vaultId: string;
  refs: ReadonlySet<string>;
}): Map<string, CardWorktree> {
  type Hit = { group: ProjectGroup; r: ProjectRow & { worktreeId: string } };
  const chosen = new Map<string, Hit>();
  for (const group of i.groups) {
    for (const r of group.rows) {
      const ref = r.card?.ref;
      if (
        r.kind !== "worktree" ||
        r.worktreeId === null ||
        r.card === null ||
        ref === undefined ||
        r.card.vault_id !== i.vaultId ||
        !i.refs.has(ref)
      )
        continue;
      const held = chosen.get(ref);
      if (held === undefined || (held.r.facts.card !== true && r.facts.card === true)) {
        chosen.set(ref, { group, r: { ...r, worktreeId: r.worktreeId } });
      }
    }
  }
  const trees = new Map<ProjectGroup, ReturnType<typeof branchTree>>();
  const out = new Map<string, CardWorktree>();
  for (const [ref, { group, r }] of chosen) {
    let tree = trees.get(group);
    if (tree === undefined) {
      tree = branchTree({
        group,
        worktrees: [],
        pulls: i.pulls?.get(group.workspaceId),
        hereId: null,
        healthFailed: i.health?.get(group.workspaceId)?.status === "failed",
        bots: [],
        chatsIn: () => [],
      });
      trees.set(group, tree);
    }
    out.set(ref, {
      workspaceId: group.workspaceId,
      worktreeId: r.worktreeId,
      name: r.name,
      stage: r.stage,
      row:
        tree.state === "ok" ? (tree.rows.find((x) => x.worktreeId === r.worktreeId) ?? null) : null,
    });
  }
  return out;
}

/** The chip's words ("↑3 ↓1 · #41") and, for an open pull request, its checks. */
export function chipFacts(w: CardWorktree): { text: string; checks: CheckState | null } {
  const { row } = w;
  if (row === null) return { text: "", checks: null };
  return {
    text: factsText(row),
    checks: row.pull?.kind === "open" ? row.pull.checks : null,
  };
}

/** The projects Bot Home reads (distinct, first seen first, at most `HOME_PROJECTS`) and those of
 * them whose chip has an open pull request. */
export function homeProjects(m: ReadonlyMap<string, CardWorktree>): {
  ids: string[];
  open: string[];
} {
  const ids: string[] = [];
  for (const w of m.values()) {
    if (ids.length === HOME_PROJECTS) break;
    if (!ids.includes(w.workspaceId)) ids.push(w.workspaceId);
  }
  const open = ids.filter((id) =>
    [...m.values()].some((w) => w.workspaceId === id && w.row?.pull?.kind === "open"),
  );
  return { ids, open };
}

function sentBack(n: number): string {
  if (n === 1) return t("bots.home.result.sentOnce");
  if (n === 2) return t("bots.home.result.sentTwice");
  return tf("bots.home.result.sentMany", { count: n });
}

/** A closed card's result: how often it was sent back, else the card's own verdict, then its pull
 * request (no arrows). Only what is known; nothing known gives "". */
export function closedResult(i: {
  read: CardRead | null;
  fixes: number | null;
  proven?: boolean;
  worktree?: CardWorktree;
}): string {
  const verdict = i.read?.body.verdict ?? null;
  const first = i.proven
    ? t("kanban.card.proven")
    : i.fixes !== null && i.fixes > 0
      ? sentBack(i.fixes)
      : verdict === "PASS"
        ? t("kanban.card.reported_pass")
        : verdict === "FAIL"
          ? t("kanban.card.reported_fail")
          : "";
  const row = i.worktree?.row ?? null;
  const pull =
    row === null || row.pull === null || row.pull.kind === "none"
      ? ""
      : factsText({ ...row, arrows: "" });
  return [first, pull].filter((p) => p !== "").join(" · ");
}
