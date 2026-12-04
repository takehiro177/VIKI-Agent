/**
 * A project's Issues tab (`Workbench/Issues.tsx`): its controls, each refusal of the issues route
 * (`issues_api.py`) in words, and the text New worktree from issue puts in the new chat's
 * message box. A code the tab has no row for is worded by `reviewRefusal`.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "issues.tab": "Issues",
    "issues.checkout": "Checkout",
    "issues.this_folder": "This folder",
    "issues.worktree": "{branch} (worktree)",
    "issues.search": "Search issues",
    "issues.search_button": "Search",
    "issues.refresh": "Refresh",
    "issues.loading": "Loading…",
    "issues.none": "No open issues.",
    "issues.none_found": "No open issues match this search.",
    "issues.number": "#{number}",
    "issues.labels": "Labels",
    "issues.by": "by {author}",
    "issues.updated": "updated {date}",
    "issues.new_worktree": "New worktree from issue",
    "issues.new_worktree_on": "New worktree from issue #{number}",
    "issues.opening": "Opening…",
    "issues.too_long": "This issue's text is too long for the message box.",
    "issues.install": "Get the GitHub CLI",
    "issues.refusal.not_github": "This folder's branch doesn't push to a github.com repository.",
    "issues.refusal.gh_missing":
      "The GitHub CLI (gh) isn't installed. Install it, then sign in by running gh auth login in a terminal.",
    "issues.refusal.gh_signed_out":
      "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, then select Refresh.",
    "issues.refusal.gh_failed": "The GitHub CLI (gh) couldn't read the issues. Try again later.",
    "issues.refusal.gh_timeout": "GitHub didn't answer in time. Try again later.",
    "issues.refusal.gh_invalid_output": "The GitHub CLI (gh) gave an answer VIKI Agent can't read.",
    "issues.refusal.overloaded": "VIKI Agent is already reading issues. Try again in a moment.",
    "issues.refusal.invalid_query":
      "Search with 1 to 256 characters, without line breaks or other control characters.",
    "issues.refusal.unknown_worktree": "This worktree is gone. Choose another checkout.",
    "issues.refusal.unavailable": "The issues couldn't be read. Try again.",
    "issues.draft.heading": "GitHub issue #{number}: {title}",
    "issues.draft.intro": "The issue's text, from GitHub (written by others, not by you):",
    "issues.draft.cut":
      "Only the start of the issue's text is quoted above; the rest is on GitHub.",
  },
});
