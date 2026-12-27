/**
 * Review's pull request block (`Workbench/PullRequest.tsx`): the branch's GitHub pull request, its
 * checks, the refusals of the pull route (`pulls_api.py`) the Issues tab's words do not fit, and
 * the text Send to chat puts in a chat's message box.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "pulls.heading": "Pull request",
    "pulls.open_on_github": "Open pull request #{number} on GitHub",
    "pulls.none": "No pull request for this branch on GitHub.",
    "pulls.state.OPEN": "Open",
    "pulls.state.CLOSED": "Closed",
    "pulls.state.MERGED": "Merged",
    "pulls.is_draft": "Draft",
    "pulls.decision.APPROVED": "Approved",
    "pulls.decision.CHANGES_REQUESTED": "Changes requested",
    "pulls.decision.REVIEW_REQUIRED": "Review required",
    "pulls.head_differs": "This pull request's head is not this commit.",
    "pulls.others": "Other pull requests from this branch: {numbers}",
    "pulls.checks": "Checks on GitHub",
    "pulls.no_checks": "No checks on GitHub.",
    "pulls.check.details": "Details",
    "pulls.check.details_of": "Open {name} on GitHub",
    "pulls.check.SUCCESS": "Passed",
    "pulls.check.FAILURE": "Failed",
    "pulls.check.TIMED_OUT": "Timed out",
    "pulls.check.CANCELLED": "Cancelled",
    "pulls.check.STARTUP_FAILURE": "Failed to start",
    "pulls.check.ACTION_REQUIRED": "Action required",
    "pulls.check.ERROR": "Error",
    "pulls.check.NEUTRAL": "Neutral",
    "pulls.check.SKIPPED": "Skipped",
    "pulls.check.STALE": "Stale",
    "pulls.check.PENDING": "Pending",
    "pulls.check.EXPECTED": "Expected",
    "pulls.check.running": "Running",
    "pulls.check.waiting": "Waiting",
    "pulls.check.unknown": "No result",
    "pulls.send": "Send to chat",
    "pulls.sending": "Reading the comments…",
    "pulls.placing": "Wait until the text is in the chat.",
    "pulls.nothing": "There are no review comments or failed checks to send.",
    "pulls.sent": "The review is in the chat's message box. Nothing is sent until you send it.",
    "pulls.choose": "Choose the chat to send the review to",
    "pulls.cancel": "Cancel",
    "pulls.too_long": "That chat's message box has no room for this text.",
    "pulls.draft_busy":
      "That chat's message box is busy. Wait until it is saved or sent, then try again.",
    "pulls.refusal.gh_failed":
      "The GitHub CLI (gh) couldn't read the pull request. Try again later.",
    "pulls.refusal.overloaded": "VIKI Agent is already reading from GitHub. Try again in a moment.",
    "pulls.refusal.unavailable": "The pull request couldn't be read. Try again.",
    "pulls.draft.heading": "GitHub pull request #{number}: {title}",
    "pulls.draft.intro":
      "Review comments and failed checks, from GitHub (written by others, not by you):",
    "pulls.draft.review": "Review by {author} ({state}):",
    "pulls.draft.review_plain": "Review by {author}:",
    "pulls.draft.line": "{path}:{line}, {author}:",
    "pulls.draft.file": "{path}, {author}:",
    "pulls.draft.comment": "Comment by {author}:",
    "pulls.draft.failed": "Failed checks:",
    "pulls.draft.cut": "Only part of the comments is quoted above; the rest is on GitHub.",
    "pulls.draft.someone": "someone",
    "pulls.draft.state.APPROVED": "approved",
    "pulls.draft.state.CHANGES_REQUESTED": "changes requested",
    "pulls.draft.state.COMMENTED": "commented",
    "pulls.draft.state.DISMISSED": "dismissed",
    "pulls.draft.state.PENDING": "pending",
  },
});
