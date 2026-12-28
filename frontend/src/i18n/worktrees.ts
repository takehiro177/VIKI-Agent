/**
 * The Worktrees tab's words: cleanup, archive chip, restore and why a worktree is kept. The other
 * refusal codes of the worktree and session-root routes are worded in `WorktreeTable.tsx`.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "worktrees.cleanup.on":
      "Idle worktrees are archived and removed: 24 hours after the last change for auto-named ones, 72 hours for ones you named. A merged, clean one that no chat, check, preview or terminal is using doesn't wait: it is removed within about 10 minutes, with its ignored files and scratch folder. Restore an archive here for 30 days.",
    "worktrees.cleanup.off":
      "Automatic cleanup of idle worktrees is off; turn it on in Settings › General. Copies in use by a Bot chat are kept, and copies of deleted chats are still removed, or archived when they hold changes. A copy VIKI Agent can't safely clean up stays here, marked Released.",
    "worktrees.archived_chip": "Archived {date}",
    "worktrees.restore": "Restore",
    "worktrees.restoring": "Restoring…",
    "worktrees.restored": "Restored the worktree with its uncommitted changes.",
    "worktrees.checking": "Checking…",
    "worktrees.action.remove": "Will be removed",
    "worktrees.action.archive": "Will be archived, then removed",
    "worktrees.action.keep": "Stays",
    "worktrees.reason.unknown": "VIKI couldn't read its state.",
    "worktrees.reason.adopted":
      "You adopted this worktree, so VIKI doesn't clean it up. Use Remove worktree instead.",
    "worktrees.reason.pinned": "Pinned to keep",
    "worktrees.reason.untrusted": "Its folder isn't trusted now.",
    "worktrees.reason.live": "A session, check or preview is using it.",
    "worktrees.reason.locked": "Git has it locked.",
    "worktrees.reason.missing": "Its folder is already gone.",
    "worktrees.reason.recent": "Changed recently; eligible from {date}.",
    "worktrees.reason.submodule": "It has submodules.",
    "worktrees.reason.embedded_repo": "Another repository is inside it.",
    "worktrees.reason.worktree_refs":
      "It holds Git state only this worktree has, such as a bisect or rebase.",
    "worktrees.reason.hidden_changes":
      "Some files may hold changes Git doesn't show: they are marked assume-unchanged or skip-worktree, or were edited with the same size and time.",
    "worktrees.reason.in_progress": "A merge, rebase, cherry-pick or revert is in progress.",
    "worktrees.reason.branch_changed": "Its checked-out branch isn't the one VIKI made.",
    "worktrees.reason.merged": "No changes, and its work is proven merged.",
    "worktrees.reason.not_merged": "Its commits aren't proven merged; its branch stays.",
    "worktrees.reason.pr_open": "Its pull request is still open.",
    "worktrees.reason.filtered":
      "Its changes are under a Git filter that VIKI doesn't run in a Bot copy, so it can't archive them.",
    "worktrees.reason.large_untracked": "Its untracked files are too large to archive.",
    "worktrees.reason.dirty": "It has uncommitted changes.",
    "worktrees.reason.unpushed": "It has commits on no other branch or remote.",
    "worktrees.reason.busy": "Its folder was busy; VIKI tries again next time.",
    "worktrees.reason.changed": "It changed while VIKI checked it.",
    "worktrees.reason.in_use": "A program has a file or folder open inside it.",
    "worktrees.reason.git_refused": "Git refused to remove it.",
    "worktrees.reason.protected_inside":
      "A protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
    "worktrees.refusal.no_archive": "This worktree has no archive to restore.",
    "worktrees.refusal.home_changed":
      "This worktree was archived from another work home. Set Work home back in Settings › General, restore it, then change it again.",
    "worktrees.refusal.branch_moved":
      "Its branch has moved since the archive. Restore it with Git by hand.",
    "worktrees.refusal.branch_in_use": "Its branch is checked out in another worktree.",
    "worktrees.refusal.restore_limit":
      "VIKI Agent keeps at most 32 worktrees, 16 of them made by chats. Remove one of the same kind first.",
    "worktrees.refusal.restore_branch_exists":
      "Another branch is in the way: it has the same name as this worktree's branch, or the two names can't both exist (like feat and feat/b). Rename or delete that branch with Git, then restore.",
    "worktrees.bot.copy": "Bot worktree: {bot} · {chat}",
    "worktrees.bot.thread_copy": "Bot thread copy: {thread}",
    "worktrees.bot.released": "Released",
    "worktrees.reason.bot_chat": "In use by a Bot chat",
    "worktrees.bot.remove_warning":
      "This chat or Bot thread cannot continue in the copy after you remove it.",
    "worktrees.refusal.git_settings_changed":
      "This folder's Git settings or hooks changed after a Bot copy was made, so VIKI Agent stopped its own Git actions here. Undo the change, or confirm the current settings in the Worktrees tab.",
    "worktrees.git_settings.confirm": "Confirm the current settings",
    "worktrees.git_settings.confirm_body":
      "VIKI Agent will use this folder's current Git settings and hooks as its new baseline. Review them before confirming.",
    "worktrees.git_settings.confirming": "Confirming…",
    "worktrees.git_settings.confirmed": "The current settings are confirmed.",
    "worktrees.archive.title": "Archived worktrees",
    "worktrees.archive.description":
      "VIKI keeps snapshots of these removed worktrees for 30 days. Restore recreates the worktree on its branch with any uncommitted changes, including untracked files. Git-ignored files are excluded.",
    "worktrees.archive.same_time": "{date} ({number} of {total})",
    "worktrees.archive.restore_branch": "Restore worktree on {branch} archived {date}",
    "worktrees.archive.restore_label": "Restore worktree archived {date}",
    "worktrees.refusal.bot_copy_root":
      "This worktree belongs to a Bot chat. Open that chat instead.",
    "worktrees.refusal.too_many_sessions":
      "The most sessions allowed at once are running. Close one, or raise the limit in Settings › Chat.",
    "worktrees.outside.review": "Review",
    "worktrees.outside.results": "Results",
    "worktrees.outside.kept": "Kept.",
    "worktrees.outside.no_answer": "The answer did not arrive. The list shows what is there now.",
    "worktrees.outside.unanswered": "No answer: {count}.",
    "worktrees.checkout_gone": "The worktree {branch} is gone. This folder is selected now.",
    "worktrees.outside.removed": "Removed.",
    "worktrees.outside.archived": "Archived for 30 days; its branch stays.",
    "worktrees.outside.forgotten": "Git forgot it.",
    "worktrees.outside.adopted": "Adopted.",
    "worktrees.outside.adopting": "Adopting {done} of {total}…",
    "worktrees.outside.adopt_done": "Adopted {adopted}, kept {kept}.",
    "worktrees.outside.other": "That did not work. Try again.",
    "worktrees.adopted_chip": "Adopted",
    "worktrees.adopted_note": "VIKI Agent never cleans up an adopted worktree by itself.",
    "worktrees.move.name": "Name for the worktree",
    "worktrees.move.hint": "Lowercase letters, numbers and . _ - (1 to 64 characters).",
    "worktrees.move.submit": "Move",
    "worktrees.move.cancel": "Cancel",
    "worktrees.move.moving": "Moving…",
    "worktrees.move.invalid_name":
      "A name starts with a lowercase letter or number and uses lowercase letters, numbers and . _ - (up to 64 characters). It cannot end in a dot or .lock, contain .., or be a Windows name such as con.",
    "worktrees.outside.title": "Worktrees made outside VIKI Agent",
    "worktrees.outside.empty": "Git lists no worktrees made outside VIKI Agent for this project.",
    "worktrees.outside.loading": "Checking the worktrees Git lists…",
    "worktrees.outside.error": "Couldn't read the worktree list.",
    "worktrees.outside.refused":
      "This project's folder isn't trusted now, so the list can't be read.",
    "worktrees.outside.claude_count": "{count} worktrees made by Claude Code are not listed.",
    "worktrees.outside.claude_count.one": "{count} worktree made by Claude Code is not listed.",
    "worktrees.outside.select_clean": "Select all proven merged or gone",
    "worktrees.outside.selected": "{count} selected",
    "worktrees.outside.remove": "Remove",
    "worktrees.outside.adopt": "Adopt",
    "worktrees.outside.move": "Move in",
    "worktrees.outside.unlock_remove": "Unlock and remove",
    "worktrees.outside.unlock_forget": "Unlock and forget",
    "worktrees.outside.progress": "Removing {done} of {total}…",
    "worktrees.outside.confirm.title": "Remove {count} worktrees?",
    "worktrees.outside.confirm.title.one": "Remove {count} worktree?",
    "worktrees.outside.confirm.merged":
      "{count} proven merged: folders are removed and VIKI Agent tries to delete the local branches.",
    "worktrees.outside.confirm.archived":
      "{count} not proven merged: archived for 30 days, branches stay.",
    "worktrees.outside.confirm.pr_open": "{count} with an open pull request: kept.",
    "worktrees.outside.confirm.forget": "{count} gone: Git forgets them.",
    "worktrees.outside.confirm.kept": "{count} locked: kept.",
    "worktrees.outside.confirm.ignored":
      "{count} of these hold git-ignored files (for example build output, local notes). Those files are deleted with the worktree and are not archived.",
    "worktrees.outside.confirm.ignored_one":
      "One of these holds git-ignored files (for example build output, local notes). Those files are deleted with the worktree and are not archived.",
    "worktrees.outside.confirm.ignored_this":
      "It holds git-ignored files (for example build output, local notes). Those files are deleted with the worktree and are not archived.",
    "worktrees.outside.confirm.unlock_title": "{action} {path}?",
    "worktrees.outside.confirm.unlock_body": "Git has it locked; this overrides the lock.",
    "worktrees.outside.went": "{count} ignored files or folders went with it.",
    "worktrees.outside.went.one": "{count} ignored file or folder went with it.",
    "worktrees.outside.done":
      "Removed {removed}, archived {archived}, forgot {forgotten}, kept {kept}.",
    "worktrees.outside.verdict.holds_base": "Holds {branch}",
    "worktrees.outside.verdict.protected": "VIKI Agent or a project folder needs this location.",
    "worktrees.outside.verdict.detached": "Detached HEAD; VIKI Agent leaves it alone.",
    "worktrees.outside.verdict.locked": "Locked in Git",
    "worktrees.outside.verdict.locked_reason": "Locked in Git: {reason}",
    "worktrees.outside.verdict.gone": "Its folder is gone.",
    "worktrees.outside.verdict.gone_unique":
      "Its folder is gone and its commit is on no branch, tag or remote; kept.",
    "worktrees.outside.verdict.has_changes": "{count} uncommitted changes",
    "worktrees.outside.verdict.has_changes.one": "{count} uncommitted change",
    "worktrees.outside.verdict.only_here": "{count} commits on no other branch or remote",
    "worktrees.outside.verdict.only_here.one": "{count} commit on no other branch or remote",
    "worktrees.outside.verdict.clean": "Clean",
    "worktrees.outside.verdict.merged_pr": "Merged as PR #{number}",
    "worktrees.outside.verdict.merged_git": "Merged (git proof)",
    "worktrees.outside.pr_open": "Pull request #{number} is open",
    "worktrees.outside.ignored":
      "Also holds {count} ignored files or folders that are not archived.",
    "worktrees.outside.ignored.one":
      "Also holds {count} ignored file or folder that is not archived.",
    "worktrees.outside.ignored_names":
      "Also holds {count} ignored files or folders that are not archived: {names}",
    "worktrees.outside.ignored_names.one":
      "Also holds {count} ignored file or folder that is not archived: {names}",
    "worktrees.outside.ignored_more":
      "Also holds {count} ignored files or folders that are not archived: {names} and {more} more",
    "worktrees.outside.ignored_unread": "Ignored files were not checked.",
    "worktrees.outside.verdict.unreadable": "VIKI couldn't read this worktree.",
    "worktrees.outside.verdict.not_checked": "Not checked yet; the list ran out of time.",
    "worktrees.outside.verdict.submodule": "Holds a submodule. VIKI Agent leaves it alone.",
    "worktrees.outside.verdict.unknown": "Unknown state; no action.",
    "worktrees.outside.reason.dirty": "It has uncommitted changes.",
    "worktrees.outside.reason.git_refused": "Git refused to remove it.",
    "worktrees.outside.reason.unknown_state": "VIKI couldn't read its state.",
    "worktrees.outside.reason.locked": "Git has it locked.",
    "worktrees.outside.reason.changed":
      "It changed after the list was read; refresh and try again.",
    "worktrees.outside.reason.in_use": "A program has a file or folder open inside it.",
    "worktrees.outside.reason.pr_open": "Kept: its pull request is still open.",
    "worktrees.outside.reason.protected_inside":
      "A protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
    "worktrees.outside.reason.unknown": "It was kept for a reason this version can't name.",
    "worktrees.outside.refusal.not_listed": "Git no longer lists this worktree.",
    "worktrees.outside.refusal.git_failed": "Git couldn't list the worktrees.",
    "worktrees.outside.refusal.main_worktree": "This is the project's main checkout.",
    "worktrees.outside.refusal.already_managed": "VIKI Agent already has a record of this folder.",
    "worktrees.outside.refusal.denied_location":
      "This folder is outside the places VIKI Agent may manage.",
    "worktrees.outside.refusal.holds_base": "It holds the base branch.",
    "worktrees.outside.refusal.detached_head": "It has a detached HEAD.",
    "worktrees.outside.refusal.invalid_branch": "Its branch name can't be used.",
    "worktrees.outside.refusal.invalid_name": "That name can't be used.",
    "worktrees.outside.refusal.name_taken": "Another worktree already has that name.",
    "worktrees.outside.refusal.locked": "Git has it locked. Unlock it first.",
    "worktrees.outside.refusal.submodule": "It has submodules, so it can't be moved.",
    "worktrees.outside.refusal.has_chats":
      "A chat's history is tied to this folder, so moving it would cut the chat off from it.",
    "worktrees.outside.refusal.worktree_in_use": "A chat, check or preview is using it.",
    "worktrees.outside.refusal.other_volume": "It is on another drive, so it can't be moved.",
    "worktrees.outside.refusal.work_home_unusable": "The worktree home folder can't be used.",
    "worktrees.outside.refusal.changed":
      "It changed after the list was read; refresh and try again.",
  },
});
