/** `kanban.*`: the Kanban page's strings (KanbanView, KanbanNeedsYou, kanbanMessage, CardReader and App's Kanban fallback); its missing-skill line is Bots' `READINESS_TEXT.missing`. */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "kanban.empty":
      "No cards yet. A card is a note directly in this vault's kanban/ folder with type: card, status: todo, working, blocked, review, done or cancelled, and an owner/<seat> tag.",
    "kanban.title": "Kanban",
    "kanban.loading": "Loading Kanban…",
    "kanban.error": "Kanban couldn't read the cards. It tries again on its own.",
    "kanban.coverage": "The vault listing may be incomplete, so some cards may be missing.",
    "kanban.coverage.detail":
      "The vault listing may be incomplete ({detail}), so some cards may be missing.",
    "kanban.coverage.omitted": "at least {count} omitted",
    "kanban.empty.ask": "Ask the Chief to make the first card.",
    "kanban.open_chief": "Open Chief",
    "kanban.lane.todo": "To do",
    "kanban.lane.working": "Working",
    "kanban.lane.blocked": "Blocked",
    "kanban.lane.review": "Ready for review",
    "kanban.lane.done": "Done",
    "kanban.lane.cancelled": "Cancelled",
    "kanban.lane.other": "Other",
    "kanban.lane.unread": "Couldn't read",
    "kanban.lane.heading": "{lane} ({count})",
    "kanban.lane.empty": "No cards.",
    "kanban.card.owner": "Owner:",
    "kanban.card.owners": "Owners:",
    "kanban.card.no_owner": "No owner",
    "kanban.card.status": "Status: {status}",
    "kanban.card.updated_today": "Updated today",
    "kanban.card.updated_yesterday": "Updated yesterday",
    "kanban.card.updated_days": "Updated {days} days ago",
    "kanban.card.stale": "Stopped moving",
    "kanban.card.run_live": "{bot} is working on it",
    "kanban.card.run_stopped": "{bot} stopped before finishing",
    "kanban.card.run_checking": "{bot} is checking it",
    "kanban.card.started_itself": "Started by itself",
    "kanban.card.published_itself": "Draft PR opened by itself",
    "kanban.card.merged_approve": "Merged — Approve to finish",
    "kanban.card.open_chat": "Open chat",
    "kanban.card.open_chat_label": "Open {bot}'s chat",
    "kanban.card.needs_you": "Needs you",
    "kanban.card.done_of": "{done} of {total} done",
    "kanban.card.checker_pass": "Checker passed",
    "kanban.card.checker_fail": "Checker failed",
    "kanban.card.reported_pass": "Card reports PASS",
    "kanban.card.reported_fail": "Card reports FAIL",
    "kanban.card.waiting": "Waiting for {card}",
    "kanban.card.handed": "Handed to {bot}",
    "kanban.unread.unsupported": "The front matter uses a form Kanban cannot read.",
    "kanban.unread.truncated": "The front matter is longer than Kanban reads.",
    "kanban.unread.changed": "The note changed while it was read.",
    "kanban.unread.unreadable": "The note could not be read ({reason}).",
    "kanban.unread.stopped": "The read stopped early ({reason}).",
    "kanban.unread.retry": "Not read yet. Kanban tries again on its own.",
    "kanban.unread.name": "Not read: Kanban cannot read this name.",
    "kanban.unread.cap": "Not read: Kanban reads at most {cap} cards.",
    "kanban.no_vault": "Open a vault to view Kanban.",
    "kanban.needs.title": "Needs you",
    "kanban.needs.title_count": "Needs you · {count}",
    "kanban.needs.summary": "{blocked} blocked · {review} to review",
    "kanban.needs.waiting_start": "{count} waiting for Start",
    "kanban.needs.review_unapproved":
      "To let Bots work on this card, change its status to To do and choose Start.",
    "kanban.needs.summary_stopped": "{blocked} blocked · {review} to review · {stopped} stopped",
    "kanban.needs.summary_asking":
      "{asking} waiting in a chat · {blocked} blocked · {review} to review",
    "kanban.needs.summary_stopped_asking":
      "{asking} waiting in a chat · {blocked} blocked · {stopped} stopped · {review} to review",
    "kanban.needs.no_write":
      "This vault doesn't take saves from VIKI Agent, so answer in the card's note.",
    "kanban.needs.unread": "Kanban couldn't read this card's text. Open the card to answer.",
    "kanban.needs.open": "Open card",
    "kanban.needs.recommended": "Recommended.",
    "kanban.needs.reply_open": "Reply in your own words…",
    "kanban.needs.reply_label": "Your answer",
    "kanban.needs.reply_send": "Send answer",
    "kanban.needs.cancel": "Cancel",
    "kanban.needs.reply_hint": "Your answer goes on the card word for word, and {bot} picks it up.",
    "kanban.needs.reply_hint_plain": "Your answer goes on the card word for word.",
    "kanban.needs.review_question": "Accept it and close the card?",
    "kanban.needs.stopped_question": "{bot} stopped before finishing this card. What next?",
    "kanban.needs.asking_question": "{bot} is waiting for you in its chat.",
    "kanban.needs.open_chat": "Open chat",
    "kanban.needs.approve": "Approve",
    "kanban.needs.send_back_open": "Send back…",
    "kanban.needs.send_back_label": "What to change",
    "kanban.needs.send_back": "Send back",
    "kanban.needs.review_hint":
      "Approve moves it to Done. Send back returns it to {bot} with your note.",
    "kanban.needs.review_hint_plain":
      "Approve moves it to Done. Send back returns it to To do with your note.",
    "kanban.needs.resume": "Resume",
    "kanban.needs.review_as_is": "Review as is",
    "kanban.needs.cancel_card": "Cancel card",
    "kanban.needs.check_capped": "Checker failed this card three times. Decide what happens next.",
    "kanban.needs.check_missing": "Checker finished without a current result.",
    "kanban.needs.check_eligible": "This handoff is eligible for a check. No run has started yet.",
    "kanban.needs.fix_eligible": "The worker can try a fix. No fix has started yet.",
    "kanban.needs.check_failed": "The check failed. Review the findings before closing.",
    "kanban.needs.no_check": "No Checker result matches this handoff.",
    "kanban.needs.no_criteria": "The card has no completion checklist.",
    "kanban.needs.incomplete": "Some checklist items are still open.",
    "kanban.needs.no_findings": "Checker recorded a verdict without supporting details.",
    "kanban.needs.details": "Checklist and check notes",
    "kanban.needs.unlinked": "The card says {verdict}. No matching check is available.",
    "kanban.needs.no_question": "This card is blocked, but it doesn’t say what you need to decide.",
    "kanban.needs.ask_recommendation": "Ask for a recommendation…",
    "kanban.needs.clarify_note":
      "Check what you can and record the results. If you still need me, ask one specific question and explain your recommendation and its effect.",
    "kanban.needs.request_evidence": "Request evidence…",
    "kanban.needs.evidence_request":
      "Check each completion criterion and record what you tested and the result. Fix failures and check again. If you need my decision, explain the remaining gap and recommend a next step.",
    "kanban.needs.check_no_worker": "Checker failed this card, and no Bot works its seat.",
    "kanban.notice.saved": "Saved your answer on {title}.",
    "kanban.notice.undo": "Undo",
    "kanban.notice.changed":
      "{title} changed since Kanban read it, so nothing was saved. Kanban is reading it again.",
    "kanban.notice.failed":
      "Kanban couldn't save {title}, so nothing changed. Open the card to answer there.",
    "kanban.notice.save_unknown":
      "Kanban couldn't tell whether your answer on {title} was saved. Open the card to check.",
    "kanban.notice.missed": "{title}: {ending}",
    "kanban.notice.undone": "Undone: {title} is back as it was.",
    "kanban.notice.undo_refused":
      "Undo did nothing: {title} changed again or couldn't be saved. Your answer stands.",
    "kanban.notice.woke": "Sent your answer to {bot}.",
    "kanban.notice.busy": "{bot} is busy; the answer waits on the card.",
    "kanban.notice.thread": "{bot} was busy, so your answer went to a new task thread of {bot}.",
    "kanban.notice.full": "{bot} is full (Tasks at once per Bot); the answer waits on the card.",
    "kanban.notice.no_bot": "No Bot works owner/{seat}; the answer waits on the card.",
    "kanban.notice.no_owner": "This card names no owner; the answer waits on the card.",
    "kanban.notice.wake_failed": "Couldn't reach {bot}; the answer waits on the card.",
    "kanban.notice.wake_unknown":
      "Kanban couldn't tell whether {bot} got your answer. Open its chat to check.",
    "kanban.notice.resumed": "{bot} picked up {title} again in a new task thread.",
    "kanban.notice.resume_full":
      "{bot} is full (Tasks at once per Bot); Resume again when one of its tasks ends.",
    "kanban.notice.resume_failed": "Couldn't resume {title} with {bot}.",
    "kanban.notice.resume_refused": "Couldn't resume {title} with {bot}. {reason}",
    "kanban.wake.message":
      "Kanban: I answered one of your cards. Load /kanban, then continue the card whose newest Handoff line is mine. {check}",
    "kanban.wake.thread":
      "Kanban: I answered one of your cards. Load /kanban, then continue the card named on the next line, a JSON string; its newest Handoff line is mine. {check}\n{card}",
    "kanban.wake.resume_thread":
      "Kanban: your earlier run stopped before it finished a card. Load /kanban, then continue the card named on the next line, a JSON string, from its newest Handoff line. Never push or open a pull request; VIKI Agent publishes from the card. {check}\n{card}",
    "kanban.wake.start_thread":
      "Kanban: you start a card. Load /kanban, then work the card named on the next line, a JSON string. Work only in the worktree this chat names; commit on its branch. Never push or open a pull request; VIKI Agent publishes from the card. {check}\n{card}",
    "kanban.wake.start_plain_thread":
      "Kanban: you start a card. Load /kanban, then work the card named on the next line, a JSON string. It has no project: work in this vault. {check}\n{card}",
    "kanban.wake.handoff_thread":
      "Kanban: another seat handed you a card. Load /kanban, then continue the card named on the next line, a JSON string, from its newest Handoff line. Work only in the worktree this chat names; commit on its branch. Never push or open a pull request; VIKI Agent publishes from the card. {check}\n{card}",
    "kanban.wake.handoff_plain_thread":
      "Kanban: another seat handed you a card. Load /kanban, then continue the card named on the next line, a JSON string, from its newest Handoff line. It has no project: work in this vault. {check}\n{card}",
    "kanban.wake.wait_over_thread":
      "Kanban: the cards your card waited for are ready. Load /kanban, read each card its waits line names, then continue the card named on the next line, a JSON string. Work only in the worktree this chat names; commit on its branch. Never push or open a pull request; VIKI Agent publishes from the card. {check}\n{card}",
    "kanban.wake.wait_over_plain_thread":
      "Kanban: the cards your card waited for are ready. Load /kanban, read each card its waits line names, then continue the card named on the next line, a JSON string. It has no project: work in this vault. {check}\n{card}",
    "kanban.wake.check_seated":
      "A Checker Bot is seated here: ask for the check as /kanban says when one is seated.",
    "kanban.wake.check_unseated":
      "No Checker Bot is seated here: ask for the check as /kanban says when none is.",
    "kanban.wake.check_thread":
      "A Kanban card is ready for review. The next line names it as a JSON string. Independently check each Done when item within your permissions. Replace only the contents of ## Check. For each item, record what you tested and the result or what prevented verification. Name any decision only the owner can make. End with Verdict: PASS only for a nonempty list you fully verified. Otherwise end with Verdict: FAIL. Never push or open a pull request; VIKI Agent publishes from the card.\n{card}",
    "kanban.wake.fix_thread":
      "Kanban: Checker failed a card you set to review. Load /kanban, then fix the card named on the next line, a JSON string, as its ## Check says, and set it to review again. If a failed item is already met, leave the work as it is: put the proof under that item, then block the card with one question for me. Never push or open a pull request; VIKI Agent publishes from the card.\n{card}",
    "kanban.wake.resume_plain_thread":
      "Kanban: your earlier run stopped before it finished a card. Load /kanban, then continue the card named on the next line, a JSON string, from its newest Handoff line. It has no project: work in this vault. {check}\n{card}",
    "kanban.wake.ops_thread":
      "Kanban: a card is stuck, and VIKI Agent gives it to you as Ops. Trouble: {trouble} Load /kanban, read the card named on the next line, a JSON string, and make one move. Change nothing else on it: not its Request, Done when items, evidence or Check.\n{card}",
    "kanban.ops.stalled":
      "Its Bot stopped twice without finishing it or handing it on. Read why in its Handoff lines, then restart it with a note on what to do differently, give it to another seat, or block it with one question for me.",
    "kanban.ops.no_bot":
      "No Bot works the seat its owner tag names. Give it to a seat that has a Bot and say why, or block it with one question for me.",
    "kanban.ops.waits_dead":
      "It waits for a card that is cancelled or missing. Take that wait away if the work can go on without it, or block it with one question for me.",
    "kanban.ops.spent":
      "It was started 8 times without reaching review, so VIKI Agent won't start it again. Block it with one question for me, or cancel it if another card covers it.",
    "kanban.ops.seat_locked":
      "Its code stays with the Bot whose worktree it uses, but it was handed to another seat. Give it back to that seat and open a card for the other seat's part, or block it with one question for me.",
    "kanban.ops.check_capped":
      "Checker failed it three times. Don't set it to review again: block it with one question for me, or give it to another seat if a different craft should redo it.",
    "kanban.ops.check_missing":
      "Checker ended without a verdict. Set it to review again with a Handoff line, so the Checker runs once more.",
    "kanban.ops.unread":
      "VIKI Agent cannot read its front matter. Repair the front matter as /kanban describes it, changing no word of the body.",
    "kanban.heal.retry_soon": "Stopped · trying again in a minute",
    "kanban.heal.ops_live": "Ops is unsticking it",
    "kanban.heal.ops_failed": "Ops couldn't unstick it",
    "kanban.needs.message_mode":
      "This vault doesn't take saves from VIKI Agent, so Kanban sends your answer to the card's Bot and shows you the message first.",
    "kanban.needs.message_hint": "{bot} gets your answer in a message you see before it goes.",
    "kanban.needs.no_bot_card": "No Bot can take this answer here, so answer in the card's note.",
    "kanban.needs.preview_label": "This goes to {bot} as your message, exactly as shown:",
    "kanban.needs.preview_send": "Send message",
    "kanban.needs.preview_sending": "Sending…",
    "kanban.needs.sent": "Sent to {bot}. The card stays here until {bot} records your answer.",
    "kanban.notice.message_busy":
      "{bot} is busy, so your answer wasn't sent. Send it again once {bot} is done.",
    "kanban.notice.message_thread":
      "{bot} was busy, so your message went to a new task thread of {bot}.",
    "kanban.notice.message_full":
      "{bot} is full (Tasks at once per Bot), so your answer wasn't sent. Send it again once one of its tasks finishes.",
    "kanban.notice.message_failed":
      "Couldn't reach {bot}, so your answer wasn't sent. Try again, or answer in the card's note.",
    "kanban.notice.message_refused":
      "Kanban won't send an answer for {title}: its name or the option is over {cap} characters, or the answer has characters it can't show. Answer in the card's note.",
    "kanban.notice.message_changed":
      "{title} changed since Kanban read it, so your answer wasn't sent. Kanban is reading it again.",
    "kanban.notice.message_unread":
      "Couldn't read {title} again, so your answer wasn't sent. Kanban is reading it again.",
    "kanban.message.continue":
      "Kanban: I answered one of your cards. Load /kanban, find the card named on the next line, write the answer on the line after it under that card's question, word for word, set status: todo, then continue the card. Both lines are JSON strings.\n{card}\n{line}",
    "kanban.message.done":
      "Kanban: I approved one of your cards. Load /kanban, find the card named on the next line, write the answer on the line after it under that card's question, word for word, and set status: done. Both lines are JSON strings.\n{card}\n{line}",
    "kanban.card.start": "Start",
    "kanban.card.publish": "Publish",
    "kanban.card.publish_waiting": "A publish is waiting",
    "kanban.publish.confirm":
      'Push {branch} and open a draft pull request into {base} on GitHub, titled "{title}", at commit {commit}? Anyone who can see the repository can see it.',
    "kanban.publish.timeout":
      "No answer came. The push or the pull request may have gone through; refresh the card to see.",
    "kanban.publish.title_invalid":
      "This card's title can't be a pull request title. Keep it to 256 characters or fewer, with no hidden characters, then try again.",
    "kanban.publish.no_link": "Pushed and opened a draft pull request. Refresh to see its link.",
    "kanban.start.several_projects":
      "This card has more than one project/ tag. Keep one, and it can start.",
    "kanban.start.no_owner": "No Bot works this card's owner seat, so it can't start.",
    "kanban.start.open_bots": "Open Bots",
    // Refusal codes of the card-line routes that `projects.refusal.*` doesn't word.
    "kanban.refusal.card_held": "Another Bot is working on this card now.",
    "kanban.refusal.not_code_card":
      "This card needs exactly one project/<slug> tag to start in a worktree.",
    "kanban.refusal.several_projects": "This card has more than one project/ tag.",
    "kanban.refusal.unknown_project": "No project here has this card's project/ tag.",
    "kanban.refusal.not_card_worktree": "This isn't the card's worktree.",
    "kanban.refusal.card_changed": "The card changed since you looked. Refresh and try again.",
    "kanban.refusal.card_busy": "A Bot is still working on this card. Try again when it stops.",
    "kanban.refusal.branch_not_ours": "This branch isn't one VIKI Agent made for a Bot.",
    "kanban.refusal.nothing_to_publish": "This branch has no commit beyond its base.",
    "kanban.refusal.card_worktree_stuck":
      "This card's worktree couldn't be made. Remove it in Projects, then Start again.",
    "kanban.refusal.card_cleaning": "This card's earlier worktree is still being cleaned up.",
    "kanban.refusal.not_repository":
      "This card's project isn't a Git repository with a commit yet, so its worktree can't be made.",
    "kanban.refusal.auto_off":
      "This project isn't switched to Bots work on their own, or isn't trusted.",
    "kanban.refusal.auto_vault_off": "This vault doesn't let its Bots work on their own.",
    "kanban.refusal.auto_held":
      "Starting cards by themselves is on hold (Stop all, the plan-usage pause, or no plan reading yet after a restart).",
    "kanban.refusal.auto_full": "Two cards have already started by themselves.",
    "kanban.refusal.card_started": "This card has already started, so it waits for your Start.",
    "kanban.refusal.card_seat":
      "This card's code stays with the Bot whose worktree it uses, so it waits for your Start.",
    "kanban.refusal.auto_budget": "This card has started 8 times, so it waits for your Start.",
    "kanban.refusal.auto_unapproved":
      "This card needs your first Start before a Bot can work on it automatically.",
    "kanban.refusal.retry_early": "This card's run ended less than a minute ago.",
    "kanban.refusal.retry_used": "This card was already tried again once.",
    "kanban.refusal.ops_busy": "Ops is already working on a card.",
    "kanban.refusal.ops_capped": "Ops has had 6 cards in the last day.",
    "kanban.refusal.ops_given": "Ops already had this card in this state.",
    "kanban.refusal.owner_stopped": "You stopped this card's run, so it waits for you.",
    "kanban.refusal.provider_unavailable":
      "Claude Code isn't ready to start chats. Check it in Settings › Providers.",
    "kanban.refusal.models_unread":
      "VIKI Agent hasn't read Claude Code's model list since it changed. Start any chat once, then try again.",
    "kanban.refusal.model_unlisted":
      "This Bot's profile pins a model Claude Code doesn't list now. Switch it in Settings › Bots.",
    "kanban.refusal.launch_blocked":
      "This Bot's profile can't start a chat now. Settings › Bots says why.",
    "kanban.refusal.auto_unchecked": "This card waits for your Publish.",
    "kanban.refusal.auto_moved":
      "The card's branch moved after its check. It waits for your Publish.",
    "kanban.refusal.auto_done": "This check's work was published before.",
    "kanban.refusal.auto_ci":
      "This change could start your repository's GitHub Actions, or it touches GitHub settings or a private file, so it waits for your Publish.",
    "kanban.refusal.auto_foreign":
      "This branch carries commits from another branch, so it waits for your Publish.",
    "kanban.refusal.card_line": "This card's work runs in its own worktree. Use Start on the card.",
    "kanban.refusal.limit":
      "VIKI Agent keeps at most 32 worktrees. Remove one in Projects, then Start again.",
    "kanban.refusal.untrusted":
      "This card's project is no longer trusted or was removed. Trust it on its page in Projects, or add it again.",
    "kanban.refusal.missing":
      "This card's project isn't where it was registered. Put the folder back, then Start again.",
    "kanban.refusal.folder_busy":
      "VIKI Agent is busy with this project for another task. Start again when it finishes.",
    "kanban.refusal.failed":
      "VIKI Agent couldn't make this card's worktree. The Worktrees tab on the project page shows anything left behind.",
    "kanban.refusal.git_settings_changed":
      "This folder's Git settings or hooks changed, so VIKI Agent stopped its own Git actions here. Review them in the Worktrees tab.",
    "kanban.refusal.git_settings_unavailable":
      "VIKI Agent can't read this folder's Git settings safely.",
    "kanban.refusal.baseline_changed":
      "These settings changed in another window. Review them again.",
    "kanban.refusal.vault_not_ordinary": "Cards start only in an ordinary or protected vault.",
    "kanban.refusal.vault_unavailable": "Can't read the vault right now. Try again in a moment.",
    "kanban.refusal.card_not_found": "Can't find this card. Refresh Kanban.",
    "kanban.refusal.invalid_input": "That request wasn't valid. Refresh Kanban and try again.",
    "kanban.refusal.main_chat":
      "A Bot's main chat can't work on a card. Start it from the card instead.",
    "kanban.refusal.push_unknown":
      "The push didn't finish in time. Refresh to see whether it went through.",
    "kanban.refusal.unavailable": "Couldn't complete that. Try again.",
    "kanban.refusal.not_found":
      "This version of VIKI Agent can't do that yet. Restart it, then try again.",
    "kanban.refusal.disconnected": "The connection was interrupted. Try again.",
    "kanban.refusal.intake_timeout": "The connection timed out. Try again.",
    "kanban.refusal.vault_locked": "The folder is in use. Wait a moment, then try again.",
    "kanban.refusal.unknown_workspace": "Can't find the project.",
    "kanban.refusal.root_unavailable": "Can't read the project's folder. Check its location.",
    "kanban.refusal.stale_base":
      "The folder's branch moved since you reviewed it. Review it again.",
    "kanban.refusal.unsupported_branch": "VIKI can't use this branch name.",
    "kanban.refusal.unsupported_filesystem": "Push isn't supported in this environment.",
    "kanban.refusal.git_failed": "Git couldn't complete this. Try again in a moment.",
    "kanban.refusal.git_unavailable": "Git couldn't complete this. Try again in a moment.",
    "kanban.refusal.git_common_unavailable": "Git couldn't complete this. Try again in a moment.",
    "kanban.refusal.gh_invalid_output":
      "The GitHub CLI (gh) gave an answer VIKI Agent can't read. Refresh to see whether it went through.",
    "kanban.refusal.other": "That did not work. Try again.",
    "kanban.refusal.no_answer":
      "No answer came, so it may have gone through. Refresh the card to see before you try again.",
    // Window-side card-line words: a Start with no task room, the check launcher's grant
    // refusal, and a card copy's Open card for a card of another vault.
    "kanban.refusal.tasks_full":
      "That Bot is full (Tasks at once per Bot). Start again when one of its tasks ends.",
    "kanban.check.ungranted":
      "This card's project isn't trusted any more, or was removed from VIKI Agent.",
    "kanban.open_card.other_vault":
      "This card is in another vault. Switch to that vault to see it on Kanban.",
    "kanban.reader.fold_done_when": "Done when",
    "kanban.reader.fold_done_when_count": "Done when · {done} of {total} done",
    "kanban.reader.fold_handoff": "Handoff",
    "kanban.reader.fold_handoff_count_one": "Handoff · 1 entry",
    "kanban.reader.fold_handoff_count": "Handoff · {count} entries",
    "kanban.reader.fold_check": "Check",
    "kanban.reader.fold_check_pass": "Check · PASS",
    "kanban.reader.fold_check_fail": "Check · FAIL",
  },
});
