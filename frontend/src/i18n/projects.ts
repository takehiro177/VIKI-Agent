import { defineCatalog } from "./defineCatalog";

/**
 * The Projects view's words: the tree, the worktree page and New worktree with
 * its refusals. Retired words stay out of every value.
 */
export const catalog = defineCatalog({
  en: {
    "projects.title": "Projects",
    "projects.add": "Add project…",
    "projects.add.heading": "Repository",
    "projects.add.close": "Close",
    "projects.add.local": "Folder on this computer",
    "projects.add.github": "From GitHub",
    "projects.clone.repository": "owner/name or GitHub address",
    "projects.repos.loading": "Loading repositories…",
    "projects.repos.empty": "No repositories found.",
    "projects.repos.noMatch": "No matching repositories.",
    "projects.repos.gh_missing": "Install the GitHub CLI (gh) to list repositories.",
    "projects.repos.gh_signed_out": "Run gh auth login in a terminal to list repositories.",
    "projects.repos.overloaded": "The GitHub CLI is busy.",
    "projects.repos.failed": "Could not load repositories.",
    "projects.repos.retry": "Retry",
    "projects.repos.limit": "Showing the 100 most recently pushed repositories.",
    "projects.repos.private": "Private",
    "projects.repos.fork": "Fork",
    "projects.repos.archived": "Archived",
    "projects.clone.parent": "Clone into",
    "projects.clone.folder": "Folder",
    "projects.clone.start": "Clone",
    "projects.clone.cancel": "Cancel",
    "projects.clone.checking": "Checking for a running clone…",
    "projects.clone.retry": "Can't reach VIKI Agent. The window will try again in a few seconds.",
    "projects.clone.starting": "Starting clone…",
    "projects.clone.busy": "Wait for this clone to finish before starting another.",
    "projects.clone.enter": "Enter a repository to clone.",
    "projects.clone.choose": "Choose a folder or type a path.",
    "projects.clone.downloading": "Downloading",
    "projects.clone.writing": "Writing files",
    "projects.clone.adding": "Adding project",
    "projects.clone.cancelled": "Cancelled. The partial download was removed.",
    "projects.clone.stopped": "Cancelled.",
    "projects.clone.kept": "Files remain in {path}.",
    "projects.clone.submodules":
      "Submodules were not downloaded. Review their addresses, then run git submodule update --init --recursive in the project folder.",
    "projects.clone.lfs":
      "Git LFS files were not downloaded. Install Git LFS, then run git lfs pull in the project folder.",
    "projects.clone.error.git_missing":
      "VIKI Agent couldn't find Git. Install Git and restart VIKI Agent.",
    "projects.clone.error.not_github":
      "That repository address isn't valid. Enter owner/name or a GitHub HTTPS or SSH address.",
    "projects.clone.error.sign_in_needed":
      "Git couldn't sign in. For HTTPS, sign in to GitHub CLI and run gh auth setup-git. For SSH, run ssh -T {sshHost} to check your key.",
    "projects.clone.error.not_found_or_no_access":
      "Git couldn't open the repository. Check the name and your access on GitHub.",
    "projects.clone.error.destination_exists":
      "A folder already exists there. Add it with Folder on this computer or choose another location.",
    "projects.clone.error.denied_location":
      "VIKI Agent can't clone here. Choose another folder outside your projects, vaults and Git repositories.",
    "projects.clone.error.low_disk":
      "There isn't enough disk space. Free at least 5 GiB or choose another drive.",
    "projects.clone.error.clone_busy":
      "A clone is running or VIKI Agent is closing. Wait for it to finish and try again.",
    "projects.clone.error.timed_out":
      "The clone took longer than 30 minutes. Check your connection and try again.",
    "projects.clone.error.clone_failed":
      "VIKI Agent couldn't clone the project. Check your connection and folder permissions, then try again.",
    "projects.clone.error.command_conflict":
      "VIKI Agent received two different requests for one clone. Check the latest result and try again.",
    "projects.clone.error.unknown_clone":
      "That clone is no longer active. Check the latest result.",
    "projects.clone.error.too_late": "It's too late to cancel. Wait for the clone to finish.",
    "projects.clone.error.invalid_body":
      "VIKI Agent couldn't read the request. Check the repository and folder and try again.",
    "projects.clone.error.too_large":
      "The request was too long. Shorten the repository address or folder path.",
    "projects.clone.error.unauthorized":
      "This window lost access to VIKI Agent. Reopen the app and try again.",
    "projects.clone.error.forbidden_origin":
      "VIKI Agent refused the request from this window. Reopen the app and try again.",
    "projects.clone.error.invalid_query":
      "VIKI Agent didn't recognize the request format. Reload the window and try again.",
    "projects.clone.error.intake_timeout":
      "The request didn't reach VIKI Agent in time. Check the latest result and try again.",
    "projects.clone.error.disconnected":
      "The window disconnected during the request. Reopen Add project to check the result.",
    "projects.clone.error.unavailable":
      "VIKI Agent couldn't check the clone. Reopen Add project and try again.",
    "projects.clone.error.other":
      "VIKI Agent couldn't complete the request. Check the repository and destination, then try again.",
    "projects.new_worktree": "New worktree",
    "projects.new_worktree.off": "Add a project first, or trust one in the list.",
    "projects.refresh": "Refresh",
    "projects.dismiss": "Dismiss",
    "projects.back": "← Projects",
    "projects.back_to": "← {project}",

    // The first line of the tree: where things stand, and the one next action.
    "projects.summary.quiet": "Nothing needs you.",
    "projects.summary.needs_you": "{count} need you",
    "projects.summary.needs_you_one": "1 needs you",
    "projects.summary.ready_to_merge": "{count} ready to merge",
    "projects.summary.merged": "{count} merged",
    "projects.summary.working": "{count} working",
    "projects.summary.next": "Next: {action}, {name}",

    "projects.state.empty": "No projects yet. Add a code repository to give chats a place to work.",
    "projects.state.loading": "Loading projects…",
    "projects.state.read_failed": "Projects could not be read.",
    "projects.state.merged_unchecked": "Merged work could not be checked.",
    "projects.state.no_worktrees": "No worktrees yet.",
    "projects.folder_gone": "Folder not found",
    "projects.not_trusted": "Not trusted",
    "projects.main_checkout": "Main checkout",
    // The right sidebar's Work tab for a chat in a project's own folder.
    "projects.work.main_checkout": "{project} · main checkout",
    "projects.worktrees.one": "1 worktree",
    "projects.worktrees.other": "{count} worktrees",

    // The stage word beside its mark; colour is never the only signal.
    "projects.stage.missing": "Missing",
    "projects.stage.setting_up": "Setting up",
    "projects.stage.needs_you": "Needs you",
    "projects.stage.merged": "Merged",
    "projects.stage.working": "Working",
    "projects.stage.idle": "Idle",
    "projects.stage.ready_to_merge": "Ready to merge",
    "projects.stage.in_review": "In review",

    // The main button, one row per kind of `primaryAction`. Setting up has no button.
    "projects.action.trust": "Trust this project",
    "projects.action.retry": "Retry",
    "projects.action.remove_from_list": "Remove from list",
    "projects.action.clean_up": "Clean up",
    "projects.action.answer_in_chat": "Answer in chat",
    "projects.action.open_chat": "Open chat",
    "projects.action.commit": "Commit…",
    "projects.action.commit_in_chat": "Commit in chat",
    "projects.action.start_chat": "Start chat",
    "projects.action.open_card": "Open card",
    "projects.action.integrate": "Integrate into {base}",
    "projects.action.fix_conflicts": "Fix conflicts in chat",
    "projects.action.update_from_base": "Update from base",
    "projects.action.sync": "Sync",
    "projects.action.pull": "Pull",
    "projects.action.push": "Push {count} commits",
    "projects.action.push_one": "Push 1 commit",
    "projects.action.publish": "Publish draft PR",
    "projects.action.open_draft": "Open draft PR",
    "projects.action.mark_ready": "Mark ready for review",
    "projects.action.merge": "Merge #{number}",
    "projects.action.remove_worktree": "Remove worktree",
    "projects.action.send_failures": "Send failures to chat",
    "projects.action.send_review": "Send review to chat",
    "projects.action.waiting_checks": "Waiting for checks",
    "projects.action.waiting_review": "Waiting for review",
    "projects.action.publish_page": "Push, then open on GitHub",
    "projects.action.open_page": "Open on GitHub",
    "projects.action.install_gh": "Install gh",

    // A row's one line of why, and the worktree page's lines 3 and 4.
    // A row's merge state, and the sentence a delete confirmation opens with.
    "projects.merge.merged": "Merged",
    "projects.merge.merged_pr": "Merged #{number}",
    "projects.merge.not_merged": "Not merged",
    "projects.merge.unchecked": "Not checked",
    "projects.merge.lead.merged": "Its work is merged.",
    "projects.merge.lead.merged_pr": "Its work is merged (PR #{number}).",
    "projects.merge.lead.not_merged": "Its work is not merged.",
    "projects.merge.lead.unchecked": "Whether its work is merged has not been checked.",

    "projects.why.missing": "The folder is gone. Remove it from the list.",
    "projects.why.setting_up": "Creating the worktree…",
    "projects.why.failed": "The worktree could not be created.",
    "projects.why.merged": "Its work is merged. Clean up to remove it.",
    "projects.why.needs_you": "A card waits in a chat here.",
    "projects.why.pull_conflict": "The pull request conflicts with its base.",
    "projects.why.pull_behind": "The pull request is behind its base.",
    "projects.why.pull_failed": "Checks failed on the pull request.",
    "projects.why.pull_changes": "Changes were requested on the pull request.",
    "projects.why.working": "A reply is running in a chat here.",
    "projects.why.ready_to_merge": "Checks passed and the pull request is ready to merge.",
    "projects.why.ready_no_checks": "The pull request is ready to merge.",
    "projects.why.in_review": "The pull request is open and waiting on checks or review.",
    "projects.why.in_review_review": "Checks passed; waiting on review.",
    "projects.why.in_review_review_only": "Waiting on review.",
    "projects.why.in_review_checks": "Waiting on checks.",
    "projects.why.gh_missing": "Install the GitHub CLI (gh) to open pull requests from here.",
    "projects.why.gh_signed_out":
      "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, or open the pull request on GitHub.",
    "projects.why.base_unpushed":
      "VIKI Agent sees no copy of {base} on GitHub. Push {base} first (git push -u) to open a pull request from here.",
    "projects.why.untrusted": "Trust this project to work in it.",
    "projects.why.protected":
      "This project is protected: VIKI Agent doesn't work in it, and it can't be trusted.",
    "projects.why.protected_match":
      "This project can't be trusted: its CLAUDE.md, AGENTS.md or Git history matches a protected folder on your list, so VIKI Agent protects it as a copy. If it isn't one, remove it from the list, give it its own CLAUDE.md and AGENTS.md, then add it again.",
    "projects.why.conflicts": "A merge stopped with {n} conflicts.",
    "projects.why.conflicts_one": "A merge stopped with 1 conflict.",
    "projects.why.unmerged": "{n} files have conflicts.",
    "projects.why.unmerged.one": "1 file has conflicts.",
    "projects.why.rebase": "A rebase is in progress.",
    "projects.why.operation": "A {operation} is in progress.",
    "projects.line.from": "{branch} from {base}",
    "projects.line.changed": "{count} changed",
    "projects.line.changed_more": "{count}+ changed",
    "projects.line.clean": "clean",
    "projects.line.ahead": "↑{count}",
    "projects.line.behind": "↓{count}",
    "projects.line.uncounted": "↑? ↓?",
    "projects.chats": "Chats",
    "projects.chats.new": "New chat",
    "projects.chats.waiting": "waiting",
    "projects.chats.working": "working",
    "projects.git_unknown": "Git status unknown.",
    "projects.git_waits": "A chat is working here. Wait until its turn ends.",
    "projects.off.busy": "Wait until the current step ends.",

    "projects.page.trusted": "Trusted",
    "projects.page.shared": "Shared with vault chats",
    "projects.page.worktrees": "Worktrees",
    "projects.page.files": "Files",
    "projects.page.issues": "Issues",
    "projects.page.settings": "Settings",
    "projects.page.tabs": "Project sections",
    "projects.page.trusted_line": "This project is trusted: chats can work in it.",

    "projects.settings.trust": "Trust",
    "projects.settings.share": "Share with vault chats",
    "projects.settings.share_desc":
      "Chats that start in your vault can also work in this project and its worktrees.",
    "projects.settings.share_cap":
      "Up to 3 projects. Turn another one off first. A shared project whose folder is missing keeps its place.",
    "projects.settings.share_count":
      "Shared with vault chats: {n} of {max}. Applies to chats you start from now on; open chats keep theirs.",
    "projects.settings.auto": "Bots work on their own",
    "projects.settings.auto_desc":
      "Starts up to two cards at once, even with the window closed. Claude Code's auto mode decides most commands. A proof command is also required for automatic publication and merge. Turning this off clears this project's command.",
    "projects.settings.proof_title": "Prove and merge",
    "projects.settings.proof_desc":
      "With autonomous work on, saving a command allows VIKI Agent to run project code on your computer, push proven commits and merge pull requests automatically. A public repository makes the changes public. Enter the executable first, then one argument per line. Leave the command blank to stop automatic publication.",
    "projects.settings.proof_command": "Proof command",
    "projects.settings.proof_timeout": "Time limit in seconds (1 to 3600)",
    "projects.settings.proof_workflows":
      "Allow proven commits to start this repository's workflows",
    "projects.settings.proof_save": "Save proof command",
    "projects.settings.proof_clear": "Remove proof command",
    "projects.settings.proof_error":
      "Could not read or save the proof command. Check the arguments and reopen settings.",
    "projects.settings.account": "Claude account",
    "projects.settings.account_hint":
      "New chats in this project run on the account chosen here, unless the chat or its Bot chooses another.",
    "projects.settings.remove_label": "Remove {name}",
    "projects.settings.remove_confirm":
      "Remove {name} from VIKI Agent? Nothing on disk changes, and you can add the project again later. Its chats can't continue then, and its archived worktrees can't be restored here.",

    "projects.also_in": "Also in",
    "projects.also_in.branch": "One branch: {branch}",
    "projects.also_in.none": "No other trusted projects.",
    "projects.also_in.cap": "Up to 8 projects at once.",

    "projects.tab.list": "Worktree sections",
    "projects.tab.changes": "Changes",
    "projects.tab.checks": "Checks",
    "projects.tab.pull_request": "Pull request",
    "projects.tab.previews": "Previews",
    "projects.more": "More",
    "projects.more.open_terminal": "Open terminal",
    "projects.more.copy_path": "Copy path",
    "projects.more.remove": "Remove worktree…",
    "projects.more.update_from_base": "Update from base",
    "projects.more.abort_merge": "Abort merge…",

    // Clean up asks first: the card names what goes, ignored files included.
    "projects.cleanup.title": "Clean up {name}?",
    "projects.cleanup.body":
      "This deletes the worktree's folder, including git-ignored files such as .env and build output. Its scratch folder, if it has one, is deleted too and is never archived.",
    "projects.cleanup.branch.merged":
      "With no uncommitted changes, VIKI Agent tries to delete the local branch {branch}. Otherwise it archives the work and keeps the branch.",
    "projects.cleanup.branch.not_merged":
      "VIKI Agent archives the work for 30 days and keeps the branch {branch}. If all its commits are already in the main branch, it removes the worktree and may delete the branch instead.",
    "projects.cleanup.branch.unchecked":
      "If it proves merged and has no uncommitted changes, VIKI Agent tries to delete the local branch {branch}. Otherwise it archives the work and keeps the branch.",
    "projects.cleanup.confirm": "Clean up",
    "projects.done.removed":
      "The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted too, unless a program still had it open.",
    "projects.done.archived":
      "Its work is archived and its branch is kept. Ignored files were deleted, and so was its scratch folder, if it had one, unless a program still had it open.",
    "projects.done.working": "Cleaning up…",
    "projects.done.failed": "The worktree could not be cleaned up. Try again.",
    "projects.done.no_answer":
      "The answer did not arrive. The worktree may already be removed or archived; the list shows what is there now.",

    "projects.abort.confirm_label": "Abort merge",
    "projects.abort.confirm":
      "This stops the merge and returns the worktree to how it was before. Nothing from the base is kept.",
    "projects.sync.working": "Working…",
    "projects.sync.merged": "Updated from {source}.",
    "projects.sync.merged_unfetched":
      "Updated from the last fetched {source}. The remote could not be read.",
    "projects.sync.up_to_date": "Already up to date.",
    "projects.sync.up_to_date_unfetched":
      "Already up to date with the last fetched {source}. The remote could not be read.",
    "projects.sync.conflict": "The merge stopped with {n} conflicts. Fix them in a chat.",
    "projects.sync.conflict_one": "The merge stopped with 1 conflict. Fix it in a chat.",
    "projects.sync.pulled": "Pulled from {source}.",
    "projects.sync.pulled_unfetched":
      "Pulled from the last fetched {source}. The remote could not be read.",
    "projects.sync.synced": "Synced with {source}.",
    "projects.sync.pushed": "Pushed {count} commits.",
    "projects.sync.pushed_one": "Pushed 1 commit.",
    "projects.sync.aborted": "The merge was aborted.",
    "projects.sync.pushed_failed_after_pull":
      "Pulled from {source}. The push did not go through: {reason}",
    "projects.sync.failed": "That did not work. Nothing changed. Try again.",
    "projects.sync.pulled_then": "Pulled from {source}. {result}",
    "projects.sync.no_answer":
      "The answer did not arrive, so it may have finished or still be running. Git status was read again; choose Refresh for the latest.",
    "projects.sync.push_unknown": "The push may not have finished. Status was read again.",
    "projects.fix.draft":
      "A merge into this worktree stopped with {n} conflicts. Resolve them, then commit the merge.",
    "projects.fix.draft_one":
      "A merge into this worktree stopped with 1 conflict. Resolve it, then commit the merge.",
    "projects.fix.draft_rebase":
      "A rebase in this worktree stopped with {n} conflicts. Resolve them, then continue the rebase.",
    "projects.fix.draft_rebase_one":
      "A rebase in this worktree stopped with 1 conflict. Resolve it, then continue the rebase.",
    "projects.fix.draft_operation":
      "A {operation} in this worktree stopped partway. Check git status, then finish the {operation}.",

    "projects.table.no_answer":
      "The answer did not arrive. It may have finished; the list shows what is there now.",
    "projects.table.stage": "Stage",
    "projects.table.worktree": "Worktree",
    "projects.table.branch": "Branch → base",
    "projects.table.git": "Git",
    "projects.table.action": "Action",
    "projects.table.no_root": "This folder can't be changed now.",
    "projects.table.kept": "Kept: removal did not finish",
    "projects.table.kept_archive": "Kept: its work is in an archive",
    "projects.table.size": "Size",
    "projects.header.storage": "Storage",

    "projects.storage.title": "Storage",
    "projects.storage.header": "Work home: {size} of {budget} budget · {free} free",
    "projects.storage.header_no_budget": "Work home: {size} · {free} free",
    "projects.storage.header_at_least":
      "Work home: at least {size} of {budget} budget · {free} free",
    "projects.storage.header_no_budget_at_least": "Work home: at least {size} · {free} free",
    "projects.storage.over_budget": "The work home is over its budget by {over}.",
    "projects.storage.floor": "New worktrees are refused under {floor} free.",
    "projects.storage.col.worktree": "Worktree",
    "projects.storage.col.size": "Size",
    "projects.storage.col.scratch": "Scratch",
    "projects.storage.col.idle": "Idle since",
    "projects.storage.col.cleanup": "What cleanup does",
    "projects.storage.rules": "Rules",
    "projects.storage.rule.removed":
      "Removed, usually within about 10 minutes, with ignored files and scratch: clean, proven merged, nothing using it",
    "projects.storage.rule.archived":
      "Archived for 30 days: idle 24 h (72 h for a branch you named), with changes or unproven commits",
    "projects.storage.rule.kept":
      "Always kept: a chat, check, preview or terminal runs there · locked · kept (pinned) · adopted · a Git operation in progress · submodules",
    "projects.storage.rule.matches": "matches {count} now",
    "projects.storage.cleanup_switch":
      "Clean up merged and idle worktrees automatically (checked every 10 minutes)",
    "projects.storage.temp": "Temporary files of running chats: {size}",
    "projects.storage.empty": "Nothing in the work home yet.",
    "projects.storage.error": "Sizes could not be measured. Last measured {time}.",
    "projects.storage.reclaim": "Reclaim build output…",
    "projects.storage.reclaim_hint":
      "Deletes build output and caches, such as node_modules, dist, __pycache__ and .venv, in idle worktrees. Other ignored folders, such as notes or editor settings, and ignored files such as .env stay.",
    "projects.storage.reclaim_confirm.one":
      "Delete {bytes} of build output and caches in 1 worktree? Other ignored folders and files, and files named in .worktreeinclude, are kept.",
    "projects.storage.reclaim_confirm.many":
      "Delete {bytes} of build output and caches in {count} worktrees? Other ignored folders and files, and files named in .worktreeinclude, are kept.",
    "projects.storage.reclaim_delete": "Delete",
    "projects.storage.more": "and {n} more folders",
    "projects.storage.more.one": "and {n} more folder",
    "projects.storage.reclaim_none": "No build output or caches to reclaim.",
    "projects.storage.reclaim_done.one": "Reclaimed {bytes} in 1 worktree.",
    "projects.storage.reclaim_done.many": "Reclaimed {bytes} in {count} worktrees.",
    "projects.storage.reclaim_skipped": "{skipped} skipped.",
    "projects.storage.reclaim_all_skipped": "Nothing was reclaimed. These worktrees were skipped:",
    "projects.storage.reclaim_left.one": "1 folder could not be deleted and was left.",
    "projects.storage.reclaim_left.many": "{left} folders could not be deleted and were left.",
    "projects.storage.skipped": "Skipped",
    "projects.storage.skip.include_unreadable": "The .worktreeinclude file could not be read.",
    "projects.storage.skip.not_reached": "Not reached in time.",
    "projects.storage.skip.unmeasured": "Its build output couldn't be measured.",
    "projects.storage.skip.git_failed": "Git failed.",
    "projects.storage.skip.recent": "Changed recently.",
    "projects.storage.skip.outside_home": "Not in the work home.",

    "projects.remove.confirm_label": "Remove",
    "projects.remove.confirm":
      "This deletes the worktree's folder, including ignored files such as build output. Its scratch folder, if it has one, is deleted too. The branch {branch} and its commits stay.",
    "projects.remove.removed":
      "Removed the worktree, and its scratch folder, if it had one, unless a program still had it open. The branch {branch} stays.",
    "projects.remove.dirty.one": "Not removed: 1 changed or new file. Commit or discard it first.",
    "projects.remove.dirty":
      "Not removed: {count} changed or new files. Commit or discard them first.",
    "projects.remove.has_archive":
      "VIKI Agent stopped while it restored or cleaned up this worktree. Its earlier work is saved in an archive. Copy out anything newer, delete the folder, then select Remove. After that you can restore the archive.",
    "projects.remove.git_refused":
      "Git did not remove the worktree. Check its folder, then try again.",
    "projects.remove.git_refused_path":
      "Git did not remove the worktree. Check its folder, then try again. If another folder stands at the worktree's path, delete that folder, then remove again.",
    "projects.remove.kept": "Kept the worktree. {reason}",
    "projects.remove.protected_inside":
      "Kept the worktree: a protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
    "projects.remove.embedded_repo":
      "Kept the worktree: the ignored folder {folder} holds another Git repository, and its commits may exist nowhere else. Move or delete that folder, then remove again.",
    "projects.remove.trash_left":
      "Kept the worktree. A folder from an earlier removal is still beside it (.trash-…), and it may hold files that exist nowhere else. Move out anything you need, delete the folder, then remove again.",

    "projects.new.title": "New worktree",
    "projects.new.project": "Project",
    "projects.new.name": "Name",
    "projects.new.name_hint": "A name for the worktree",
    "projects.new.start_from": "Start from",
    "projects.new.start_head": "Current checkout",
    "projects.new.start_branch": "Branch",
    "projects.new.purpose": "Purpose",
    "projects.new.first_message": "First message (not sent)",
    "projects.new.name_rule":
      "Use lowercase letters, digits, dots, dashes and underscores, up to 64 characters.",
    "projects.new.name_use": "Use {name}",
    "projects.new.project_removed": "This project was removed. Choose another one.",
    "projects.new.choose_project": "Choose a project",
    "projects.new.cancel": "Cancel",
    "projects.new.discard": "Discard what you wrote for this worktree?",
    "projects.new.create": "Create worktree",
    "projects.new.start_fetched": "{base}, fetched now",
    "projects.new.step.fetch": "Fetch {base}",
    "projects.new.step.create": "Create worktree",
    "projects.new.fetch_offline": "Fetch {base}: offline.",
    "projects.new.fetch_retry": "Retry",
    "projects.new.fetch_use_last": "Use last fetched {base}",

    // Why a create was refused.
    "projects.refusal.trust_required": "Trust this project first.",
    "projects.refusal.name_taken": "That name was used before in this project. Choose another.",
    "projects.refusal.worktree_limit": "VIKI Agent keeps at most 32 worktrees. Remove one first.",
    "projects.refusal.low_disk": "Less than 5 GB free in the work home.",
    "projects.refusal.branch_exists": "A branch with that name already exists.",
    "projects.refusal.work_home_unusable":
      "Can't use the work home. Check its location in Settings.",
    "projects.refusal.invalid_name":
      "Names can use lowercase letters, numbers, and . _ - (up to 64 characters).",
    "projects.refusal.invalid_branch":
      "Branch names can use letters, numbers, and . _ - / (up to 100 characters).",
    "projects.refusal.project_unavailable": "Can't read the project's folder. Check its location.",
    "projects.refusal.worktree_in_use":
      "A chat, check, preview or terminal is using it. Close it first.",
    "projects.refusal.checkout_busy": "A chat is working in this folder. Try again once it stops.",
    "projects.refusal.ref_not_found": "Can't find that branch or commit.",
    "projects.refusal.invalid_base":
      "VIKI Agent can't start from a branch with this name. It can use names with letters, numbers, and . _ - / (up to 100 characters).",
    "projects.refusal.invalid_purpose": "Keep the purpose to 200 characters or fewer.",
    "projects.refusal.bot_copy": "A Bot's copy changes only through its Bot.",
    "projects.refusal.reclaim_expired": "This preview has expired. Preview again.",
    "projects.refusal.reclaim_busy": "Storage is already being checked or reclaimed.",
    "projects.refusal.no_answer":
      "No answer came. Some folders may already be deleted. Reading the sizes again.",
    "projects.refusal.dirty_worktree": "Commit or discard this worktree's changes first.",
    "projects.refusal.source_missing": "There's nothing to update from yet.",
    "projects.refusal.update_refused": "Git refused the merge. Nothing changed.",
    "projects.refusal.update_failed":
      "The merge stopped partway. Undo it in a chat or terminal with git reset --merge, then try again.",
    "projects.refusal.merge_committed": "This merge was already committed. Nothing was undone.",
    "projects.refusal.update_stopped":
      "The merge stopped before it finished. Abort it, or finish it in a chat.",
    "projects.refusal.no_merge": "No merge is in progress.",
    "projects.refusal.other_operation":
      "A rebase or cherry-pick is in progress. Finish it in a chat or terminal.",
    "projects.refusal.abort_failed": "The merge could not be aborted.",
    // The push routes' own words (`integration_api.py` `_MESSAGES`).
    "projects.refusal.push_rejected":
      "Git, a hook or the remote refused the push. Run git push in a terminal to see why.",
    "projects.refusal.push_failed": "Couldn't connect to the remote.",
    "projects.refusal.stale_review": "This changed since you reviewed it. Review it again.",
    "projects.refusal.in_progress": "An operation such as a merge is in progress.",
    "projects.refusal.embedded_repo":
      "This worktree holds another Git repository inside it. Move that folder out, then try again.",
    "projects.refusal.not_adopted": "Adopt this worktree first, then move it in.",
    "projects.refusal.detached_head": "No branch is checked out.",
    "projects.refusal.identity_missing": "Git has no name and email address set.",
    "projects.refusal.no_remote": "There's no remote.",
    "projects.refusal.remote_unsupported": "VIKI can't push to this remote.",
    "projects.refusal.overloaded": "Busy right now. Wait a moment, then try again.",
    "projects.refusal.other": "The worktree could not be made. Try again.",

    // A worktree that was made while its chat did not start; the first message stays in the note.
    "projects.created.chat_failed":
      "The worktree {name} was made, but its chat did not start. {reason}",
    "projects.created.draft": "Your first message: {message}",
    "projects.created.unopened": "No chat has this text yet, so it is kept here.",

    // Refusal codes of the worktree and session-root routes that no other row words.
    "projects.refusal.generic": "That did not work. Try again.",
    "projects.refusal.git": "Git could not do this. Try again later.",
    "projects.pr.unsupported_branch":
      "VIKI Agent can't use this branch name. Rename the branch with Git, then try again.",
    "projects.pr.not_repository":
      "This folder is not the top folder of a Git repository. Add the repository's top folder as a project, then try again.",
    "projects.refusal.folder_changed": "This folder changed. Reopen the project and try again.",
    "projects.refusal.not_ready": "This worktree is not ready.",
    "projects.refusal.top_folder": "Worktrees need the repository's top folder.",
    "projects.refusal.no_commits": "This folder has no commit yet.",
    "projects.refusal.busy": "The folder is busy. Try again in a moment.",
    "projects.refusal.unsupported_drive":
      "This folder's drive doesn't support worktrees from VIKI Agent.",

    "projects.pr.publish_confirm":
      'Push {branch} and open a draft pull request into {base} on GitHub, titled "{title}"? Anyone who can see the repository can see it.',
    "projects.pr.open_draft_confirm":
      'Open a draft pull request from {branch} into {base} on GitHub, titled "{title}"? Anyone who can see the repository can see it.',
    "projects.pr.merge_confirm":
      'Squash-merge PR #{number} "{title}" into {base} at commit {commit}? VIKI Agent then removes this worktree, its scratch folder, its local branch and the files Git ignores there, such as .env or local notes.',
    "projects.pr.created": "Draft pull request #{number} is open on GitHub.",
    "projects.pr.created_plain": "The draft pull request is open on GitHub.",
    "projects.pr.ready": "Pull request #{number} is ready for review.",
    "projects.pr.merged_cleaned": "Merged PR #{number} and cleaned up the worktree.",
    "projects.pr.merged_kept": "Merged PR #{number}. The worktree stays: {reason}",
    "projects.pr.queued":
      "PR #{number} is in GitHub's merge queue. It merges when the queue gets to it.",
    "projects.pr.card_done": "The card is done.",
    "projects.pr.card_not_done": "Approve the card on Kanban to finish.",

    // Refusal codes of the pull request routes.
    "projects.refusal.pr_busy": "This pull request is already being changed.",
    "projects.refusal.not_pushed": "Push this branch first.",
    "projects.refusal.pr_exists": "This branch already has an open pull request.",
    "projects.refusal.no_base": "This project's base branch isn't on the same GitHub repository.",
    "projects.refusal.pr_changed": "The pull request changed on GitHub. Refresh and try again.",
    "projects.refusal.create_refused":
      "The draft pull request wasn't opened. The branch is on GitHub: open the pull request there, or run gh pr create in a terminal to see why.",
    "projects.refusal.ready_refused":
      "GitHub didn't accept it. Open the pull request on GitHub to see why.",
    "projects.refusal.merge_refused":
      "GitHub didn't accept it. Open the pull request on GitHub to see why.",
    "projects.refusal.gh_missing": "Install the GitHub CLI (gh) to open pull requests from here.",
    "projects.refusal.gh_signed_out":
      "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, or open the pull request on GitHub.",
    "projects.refusal.not_github": "This project's remote isn't on GitHub.",
    "projects.refusal.workspace_changed": "This project changed. Reopen it and try again.",
    "projects.refusal.worktree_not_ready": "This worktree is not ready.",
    "projects.refusal.worktree_moved": "This worktree moved. Refresh and try again.",
    "projects.refusal.gh_timeout":
      "GitHub didn't answer in time. Refresh to see whether it went through.",
    "projects.refusal.gh_failed":
      "GitHub may have finished it. Refresh to see whether it went through.",
    "projects.refusal.may_have_finished":
      "GitHub may have finished it. Refresh to see whether it went through.",
    "projects.refusal.merge_unconfirmed":
      "GitHub may have finished it. Refresh to see whether it went through.",
    "projects.refusal.adopt_changed":
      "The worktree changed since you chose it. Look at it again, then adopt it.",
    // A draft chat's project changed after the pick (the picker's own option reads the same).
    "projects.draft.changed": "Project changed. Choose again.",
    "projects.refusal.branch_changed":
      "This worktree is on another branch now. Review it again before you publish.",
    "projects.refusal.unknown_worktree": "That worktree is no longer in the list.",
    "projects.refusal.invalid_body": "That request was not valid. Try again.",
    "projects.refusal.unauthorized":
      "The window isn't signed in to VIKI Agent. Reload it and try again.",
    "projects.refusal.forbidden_origin": "That request didn't come from the VIKI Agent window.",
    "projects.table.pr": "PR",
    "projects.table.no_pr": "—",
    "projects.pr.row_draft": "PR #{number} draft",
    "projects.pr.row_plain": "PR #{number}",
  },
});
