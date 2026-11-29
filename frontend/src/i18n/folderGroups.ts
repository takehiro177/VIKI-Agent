/**
 * The Code workbench's saved folder groups (`FolderGroups.tsx`), its task across folders
 * (`TaskStart.tsx`) and Review's "This task" view (`TaskReview.tsx`). Refusal codes keep their
 * words in `Worktrees.tsx`'s `rootRefusal` and `ReviewPanels.tsx`'s `reviewRefusal`.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "groups.title": "Saved folder groups",
    "groups.none": "No saved groups yet.",
    "groups.name": "Group name",
    "groups.save": "Save selection as group",
    "groups.saving": "Saving…",
    "groups.need_folders": "Select at least 2 folders to save a group.",
    "groups.full": "You can keep up to 16 groups. Delete one first.",
    "groups.use": "Use",
    "groups.use_label": "Use group {name}",
    "groups.rename": "Rename",
    "groups.rename_label": "Rename group {name}",
    "groups.rename_field": "New name for {name}",
    "groups.rename_save": "Save name",
    "groups.cancel": "Cancel",
    "groups.delete": "Delete",
    "groups.delete_label": "Delete group {name}",
    "groups.missing": "Missing folder",
    "groups.missing_note": "This folder is no longer registered.",
    "groups.not_trusted": "Not trusted",
    "groups.unavailable": "Unavailable",
    "groups.not_registered": "Not registered",
    "groups.applied": "Selected the folders of {name}.",
    "task.title": "Task across folders",
    "task.note":
      "A task makes a new worktree in each selected folder, all on one new branch. The chat runs in the primary folder's worktree; each message names the other worktrees.",
    "task.branch": "Branch name for the task",
    "task.start": "New task across folders",
    "task.starting": "Making worktrees…",
    "task.need_folders": "Select 2 to 8 trusted folders for a task.",
    "task.no_root": "A selected folder can't be changed now.",
    "task.refused_in": "{folder}: {reason}",
    "task.retry_note":
      "Worktrees already made for this task were removed again, but the branch name stays in those folders. Try again with a new branch name.",
    "task.left_out_title": "Start without some folders?",
    "task.left_out_body":
      "These folders of the group {name} can't be part of the task now. Start the task with the other folders?",
    "task.left_out_heading": "Left out",
    "task.left_out_confirm": "Start without them",
    "task.unknown_folder": "Unknown folder",
    "task.review.mode": "Review",
    "task.review.folder": "One folder",
    "task.review.task": "This task",
    "task.review.note":
      "Each folder of this task has its own worktree. Commit, integrate and push in each folder's own Review.",
    "task.review.open": "Review this folder",
    "task.review.open_label": "Review {folder} on its own",
    "task.review.branch": "Worktree on {branch}",
    "task.review.loading": "Loading…",
    "task.review.waiting": "Waiting…",
    "task.review.no_changes": "No changes.",
    "task.review.truncated": "Only the first 500 changes are listed.",
    "task.review.back": "Back to the task",
    "task.review.view_failed": "The change could not be loaded.",
    "task.review.refresh": "Refresh",
  },
});
