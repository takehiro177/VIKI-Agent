import type { Key } from "../../i18n/index";
import { t } from "../../i18n/t";

const GIT = "Git could not do this. Try again later.";
const CHANGED = "This folder changed. Reopen the project and try again.";
const NOT_READY = "This worktree is not ready.";
const TOP_FOLDER = "Worktrees need the repository's top folder.";
const OTHER = "That did not work. Try again.";
// The worktree and session-root codes no other table words; anything else gets OTHER.
const REFUSALS: Record<string, string> = {
  form_open: "The New worktree form is already open. Finish or close it, then try again.",
  trust_required: "Sessions start only in a trusted folder.",
  workspace_changed: CHANGED,
  root_unavailable: CHANGED,
  not_repository: TOP_FOLDER,
  not_repository_root: TOP_FOLDER,
  worktree_not_ready: NOT_READY,
  worktree_busy: NOT_READY,
  worktree_in_use: "A session is running in this worktree. Close it first.",
  no_commits: "This folder has no commit yet.",
  vault_locked: "The folder is busy. Try again in a moment.",
  git_unavailable: GIT,
  git_failed: GIT,
  git_common_unavailable: GIT,
  unsupported_filesystem: "This folder's drive doesn't support worktrees from VIKI.",
};

/** The refusals with catalog text (`i18n/worktrees.ts`), checked before the older `REFUSALS`
 * table: a Bot copy's folder refusal, the Git settings that changed under a
 * Bot copy, and the session limit. */
const CATALOG_REFUSAL_KEYS: Record<string, Key> = {
  bot_copy_root: "worktrees.refusal.bot_copy_root",
  git_settings_changed: "worktrees.refusal.git_settings_changed",
  too_many_sessions: "worktrees.refusal.too_many_sessions",
};

/** The words for a refusal code from the roots routes or from starting a session. Own keys only:
 * a code like "toString" gets OTHER, not an inherited property. */
export function rootRefusal(code: string): string {
  const catalogKey = Object.hasOwn(CATALOG_REFUSAL_KEYS, code)
    ? CATALOG_REFUSAL_KEYS[code]
    : undefined;
  if (catalogKey) return t(catalogKey);
  return (Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined) ?? OTHER;
}
