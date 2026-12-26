/** One plain line and one next step for every state the server's landing pass can leave on a check
 * (`landing`), and for the code that keeps an unfinished merge from going on (`landing_reason`).
 * The server tries every state but `merged` and `published` again by itself, so a state is the
 * owner's (`by: "owner"`) only when nothing changes until they act. */
import type { BotCardRun } from "../../clients/messaging/botsApi";
import type { Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { LANDING_IN_FLIGHT } from "./cardChecks";

interface Line {
  text: Key;
  next: Key;
  by: "app" | "owner";
}
export interface LandingLine {
  text: string;
  next: string;
  by: Line["by"];
}

const app = (text: Key, next: Key = "kanban.landing.next.app"): Line => ({ text, next, by: "app" });
const owner = (text: Key, next: Key): Line => ({ text, next, by: "owner" });

const RETRYING = app("kanban.landing.retrying");
const SENT_BACK = app("kanban.landing.sent_back", "kanban.landing.next.bot");
const BLOCKED = owner("kanban.landing.blocked", "kanban.landing.next.worktree");
const NO_BASE = owner("kanban.landing.no_base", "kanban.landing.next.no_base");
const PULL_CHANGED = owner("kanban.landing.pr_changed", "kanban.landing.next.pull");

/** Every state by its server code; `landingLines.unit.test.ts` reads the codes from the server. */
export const LANDING_LINES: Readonly<Record<string, Line>> = {
  checking: app("kanban.landing.checking"),
  creating: app("kanban.landing.creating"),
  waiting: app("kanban.landing.waiting"),
  merging: app("kanban.landing.merging"),
  queued: app("kanban.landing.queued"),
  postcheck: app("kanban.landing.postcheck"),
  reverting: app("kanban.landing.reverting"),
  trunk_red: app("kanban.landing.trunk_red", "kanban.landing.next.trunk_red"),
  project_held: app("kanban.landing.project_held"),
  auto_held: app("kanban.landing.auto_held", "kanban.landing.next.auto_held"),
  merged: app("kanban.landing.merged", "kanban.landing.next.closing"),
  merged_other: owner("kanban.landing.merged_other", "kanban.landing.next.merged_other"),
  reverted: app("kanban.landing.reverted", "kanban.landing.next.bot"),
  sent_back: SENT_BACK,
  head_changed: SENT_BACK,
  predicate_changed: SENT_BACK,
  base_changed: SENT_BACK,
  check_failed: SENT_BACK,

  published: owner("kanban.landing.published", "kanban.landing.next.published"),
  nothing_to_publish: owner(
    "kanban.landing.nothing_to_publish",
    "kanban.landing.next.nothing_to_publish",
  ),
  merge_refused: owner("kanban.landing.merge_refused", "kanban.landing.next.merge_refused"),
  no_checks: owner("kanban.landing.no_checks", "kanban.landing.next.no_checks"),
  github: owner("kanban.landing.github", "kanban.landing.next.release"),
  dependency: owner("kanban.landing.dependency", "kanban.landing.next.release"),
  private_text: owner("kanban.landing.private_text", "kanban.landing.next.release"),
  workflows: owner("kanban.landing.workflows", "kanban.landing.next.workflows"),
  auto_off: owner("kanban.landing.auto_off", "kanban.landing.next.auto_off"),
  no_proof_command: owner("kanban.landing.no_command", "kanban.landing.next.no_command"),
  unguarded: owner("kanban.landing.unguarded", "kanban.landing.next.unguarded"),
  /** Only a reason, beside the state it holds. */
  shallow_clone: owner("kanban.landing.shallow_clone", "kanban.landing.next.shallow_clone"),
  forge: owner("kanban.landing.forge", "kanban.landing.next.forge"),
  remote_changed: owner("kanban.landing.remote_changed", "kanban.landing.next.remote_changed"),
  no_base: NO_BASE,
  no_remote: NO_BASE,
  pr_changed: PULL_CHANGED,
  pr_moved: PULL_CHANGED,
  pr_exists: PULL_CHANGED,

  failed: RETRYING,
  base_moved: RETRYING,
  card_busy: RETRYING,
  card_landing: RETRYING,
  gh_failed: RETRYING,
  git_failed: RETRYING,
  gh_invalid_output: RETRYING,
  merge_unconfirmed: RETRYING,
  not_pushed: RETRYING,
  pr_busy: RETRYING,
  push_unknown: RETRYING,
  unavailable: RETRYING,
  vault_unavailable: RETRYING,
  worktree_not_ready: RETRYING,

  auto_ci: BLOCKED,
  auto_done: BLOCKED,
  auto_foreign: BLOCKED,
  auto_moved: BLOCKED,
  auto_unchecked: BLOCKED,
  bot_copy: BLOCKED,
  branch_not_ours: BLOCKED,
  card_changed: BLOCKED,
  dirty_worktree: BLOCKED,
  invalid_body: BLOCKED,
  not_card_worktree: BLOCKED,
  stale_review: BLOCKED,
  unknown_workspace: BLOCKED,
  unknown_worktree: BLOCKED,
};

const lineOf = (code: string): Line =>
  (Object.hasOwn(LANDING_LINES, code) ? LANDING_LINES[code] : undefined) ?? RETRYING;

/** The run's landing in words, null without one. `holder`: the title of the card this project waits
 * for, when it is known. */
export function landingLine(run: BotCardRun, holder?: string): LandingLine | null {
  const { landing, landing_reason: reason } = run;
  if (landing === undefined) return null;
  const words = (line: Line): LandingLine => ({
    text: t(line.text),
    next: t(line.next),
    by: line.by,
  });
  if (landing === "merged" && reason === "base_unproven")
    return words(owner("kanban.landing.unproven_base", "kanban.landing.next.unproven_base"));
  if (landing === "merged" && run.closing !== true)
    return words(owner("kanban.landing.merged", "kanban.landing.next.approve"));
  if (landing === "reverted" && reason === "replaced")
    return words(app("kanban.landing.replaced", "kanban.landing.next.bot"));
  if (landing === "reverted" && reason === "branch_merged")
    return words(app("kanban.landing.branch_merged", "kanban.landing.next.bot"));
  if (reason === "shallow_clone" && !LANDING_IN_FLIGHT.has(landing)) return words(lineOf(reason));
  if (landing === "project_held" && holder !== undefined)
    return {
      ...words(lineOf(landing)),
      text: tf("kanban.landing.project_held_by", { card: holder }),
    };
  const line = lineOf(landing);
  // A merge that began and can't go on: what keeps it, and what the owner does about it.
  if (reason !== undefined && LANDING_IN_FLIGHT.has(landing) && lineOf(reason).by === "owner") {
    const cause = words(lineOf(reason));
    return { text: `${t(line.text)}. ${cause.text}`, next: cause.next, by: "owner" };
  }
  return words(line);
}
