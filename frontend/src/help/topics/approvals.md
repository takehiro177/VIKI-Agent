# Approvals and permissions

Review requests and decide what the chat may do.

## Why VIKI asks

Claude Code runs under its own permissions and hooks. When Claude Code asks for your
decision, VIKI Agent shows a permission card. In a writable vault, Codex can ask VIKI to
save a Markdown change. In a trusted project, **Manual** shows the proposed paths and
file changes together. The approval record keeps the paths and your choice. Review the exact path and text before you answer. With
**Ask for host access** on, Codex can also request approval for a command. Review its full text and working
folder in the chat.

## Answer a request

A **Waiting for approval** card names the tool, its target and the reason it is asking. Choose **Allow once** to let it try that one action, or **Deny** to refuse it. The card's note says **Permission applies to this request only**, so check the conversation afterward to see what happened.

The card shows a command on the lines it was written on. A character that hides or reorders text is shown as its code, such as `<U+202E>`, and the card says so; a card whose text runs past its box says that part of it is out of view. For a tool VIKI Agent has no summary for, such as an MCP tool, the card lists every argument, and says so first when they were shortened to fit.

## Plans and questions

A plan card asks **Proceed with this plan?** Choose **Approve** to exit plan mode and continue, or **Keep planning** to keep going. When a plan's text has a **Details** heading, the card folds that heading and what follows it behind a closed disclosure you open yourself; a plan with none shows in full, as before. A question card lists its choices as buttons. Pick one (or several, where the question allows it), change your picks as often as you like, then choose **Submit**; or use **Other** to answer in your own words.

## Everything waiting in one place

**Needs you** stays above the right sidebar's tabs and shows how many items are waiting. Select **Open Approvals** to open the **Approvals** dialog and review every request and proposed change in one place.

A tool permission from a chat that's off screen can be answered in the list with **Allow once** or **Deny**. The row shows the whole command beside the buttons, on the lines it was written on. A long command scrolls, and a line under it says when part of it is out of view. For half a second after the buttons appear or move, a mouse click on **Allow once** or **Deny** is ignored and the buttons look dimmed; the keyboard still works. An agent run opened from the VIKI panel lists its waiting tool requests the same way, with the same buttons. Open the conversation to review a Codex host command, file change or vault edit, a plan, or a question.

When new requests arrive together, VIKI Agent announces them once for the batch: one request gets a short description, and several requests get a count.

When the window is too narrow to dock the right sidebar, the **VIKI panel** toggle shows a dot when something needs you. Its accessible description and tooltip give the waiting count.

## Proposed changes

In a protected vault, a note edit offers **Propose** instead of a direct save. A reply can also offer **Propose this skill**, or, for one of Decision's own questions, **Propose this wording**. Approving a note edit or skill proposal creates a draft for you to review and send. A skill for `.claude/skills/` opens in Claude Code even if Codex is your default agent. Approving a question proposal is different: it applies the new wording right away, with no chat draft.

Decision can also raise a vault-change proposal on its own, before any reply offers one — to link two notes, mark an older one as replaced, or archive a project's ticked tasks. **Approve** makes a chat draft of that one edit, and nothing in the vault changes until you send it; once a draft has been made, the same row instead offers **Draft again**, opening another copy of it. **Reject**, with an optional reason, withdraws the proposal, and the vault is not changed.

## Permission modes

A new Claude Code chat starts in the mode set by **Default mode** in **Settings** › **Chat**, or by a profile's own **Permission mode** setting. To switch an open chat, use the mode chip in its header; a profile's chat keeps its profile's mode. **Manual** asks before edits and commands that Claude Code's settings do not allow. Reading files in the chat's folders does not need a card. **Accept edits** lets Claude edit files and run `rm`, `mv`, `cp` and `sed` in those folders without asking. **Auto** lets Claude Code's own classifier review actions first; a request it still makes arrives as a card. **Plan** has VIKI plan first, for you to approve before it acts. See [Claude Code's permission guide](https://code.claude.com/docs/en/permissions) for the rest.

Codex uses the same four mode choices and **Default mode** setting. Change the mode between turns. In trusted projects and registered protected vaults, **Manual** shows the proposed edits for review. **Accept edits** and **Auto** let Codex write inside the validated folders. Claude Code uses its own classifier for **Auto**. Codex uses its sandbox. **Plan** turns off edits and host access.

In an ordinary vault with the VIKI note editor, Codex uses VIKI to save notes. **Manual** asks about each note. **Accept edits** and **Auto** save routine changes automatically. Skills, hidden paths and memory files still need review. Shared projects in these chats require approval for edits.

**Vault read-only** means Codex has no permission to change this protected vault. Choose **Manual**, **Accept edits** or **Auto** in the mode menu to authorize that mode for this vault and shared projects. A saved default alone leaves the vault read-only. **Stop vault edits** revokes access and stops a running turn. Changes to separately shared projects can still be reviewed individually. **Plan** disables all edits.

To review a command such as a Git push from a shared project, open the Codex mode menu
and select **Ask for host access**. In a protected vault, first choose **Manual**,
**Accept edits** or **Auto** in this chat. Check the command and working folder before
choosing **Allow once** or **Deny**. An approved command can use your account's files,
network and services beyond that folder. Clearing the option stops the turn. A mode
change, a handoff or reopening a closed chat requires a fresh opt-in.
