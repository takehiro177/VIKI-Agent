# Approvals and permissions

Answer the requests from chats and Bots that need your judgment, and set what they may do.

## Why VIKI asks

Claude Code runs under its own permissions and hooks. When Claude Code asks for your
decision, VIKI Agent shows a permission card. In **Ask for approval**, Codex can ask to run
a command or make a file change outside its sandbox. Check the command and working
folder or the proposed changes before approving. An approved command may use files,
network access and local services outside the starting folder.

## Answer a request

A **Waiting for approval** card names the tool, its target and the reason it is asking. Choose **Allow once** to let it try that one action, or **Deny** to refuse it. The card's note says **Permission applies to this request only**, so check the conversation afterward to see what happened.

The card shows a command on the lines it was written on. A character that hides or reorders text is shown as its code, such as `<U+202E>`, and the card says so; a card whose text runs past its box says that part of it is out of view. For a tool VIKI Agent has no summary for, such as an MCP tool, the card lists every argument, and says so first when they were shortened to fit.

## Plans and questions

Your agent can ask on a question card. If no choices appear, select **Other**, type your answer and choose **Submit**. Codex can ask even in Default mode. The card has no countdown. If the agent asks in the chat instead, reply there.

A plan card asks **Proceed with this plan?** Choose **Approve** to exit plan mode and continue, or **Keep planning** to keep going. When a plan's text has a **Details** heading, the card folds that heading and what follows it behind a closed disclosure you open yourself; a plan with none shows in full, as before. A question card lists its choices as buttons. Pick one (or several, where the question allows it), change your picks as often as you like, then choose **Submit**; or use **Other** to answer in your own words.

## Everything waiting in one place

While something waits for you, **Needs you** shows above the right sidebar's tabs with how many items wait, the same number as at the top of the left sidebar. Select **Decide** to answer them on the **Decision** page: a question, a plan or a permission on its own card, with the next one after it. Everything else that waits is listed there with a button that opens it.

**Open Approvals** on that page opens the **Approvals** dialog, where you review every request and proposed change in one place.

An agent run that waits for a tool permission comes first under **Working** in the VIKI panel. Open the run to answer with **Allow once** or **Deny**. It shows the whole command beside the buttons, on the lines it was written on. A long command scrolls, and a line under it says when part of it is out of view. For half a second after the buttons appear or move, a mouse click on them is ignored and they look dimmed; the keyboard still works.

When new requests arrive together, VIKI Agent announces them once for the batch: one request gets a short description, and several requests get a count.

When the window is too narrow to dock the right sidebar, the **VIKI panel** toggle shows a dot when something needs you. Its accessible description and tooltip give the waiting count.

## Proposed changes

In a protected vault, a note edit offers **Propose** instead of a direct save. A reply can also offer **Propose this skill**, or, for one of Decision's own questions, **Propose this wording**. Approving a note edit or skill proposal creates a draft for you to review and send. A skill for `.claude/skills/` opens in Claude Code even if you chose another default agent. Approving a question proposal is different: it applies the new wording right away, with no chat draft.

Decision can also raise a vault-change proposal on its own, before any reply offers one, to link two notes, mark an older one as replaced, or archive a project's ticked tasks. **Approve** makes a chat draft of that one edit, and nothing in the vault changes until you send it. Once a draft has been made, the same row instead offers **Draft again**, opening another copy of it. **Reject**, with an optional reason, withdraws the proposal, and the vault is not changed.

## Permission modes

A new Claude Code chat starts in the mode set by **Claude Code permissions** in **Settings** › **Chat**, or by a profile's own **Permission mode** setting. To switch an open chat, use the mode chip in its header; a profile's chat keeps its profile's mode. **Manual** asks before edits and commands that Claude Code's settings do not allow. Reading files in the chat's folders does not need a card. **Accept edits** lets Claude edit files and run `rm`, `mv`, `cp` and `sed` in those folders without asking. **Auto** lets Claude Code's own classifier review actions first; a request it still makes arrives as a card. **Plan** has VIKI plan first, for you to approve before it acts. See [Claude Code's permission guide](https://code.claude.com/docs/en/permissions) for the rest.

Set **GitHub Copilot permissions** in **Settings** › **Chat**. Changing the mode between turns restarts Copilot for the same chat.

- **Ask** is the default. Copilot can read files in this chat’s folders. VIKI Agent asks before edits, shell commands, web requests and calls to MCP servers.
- **Accept edits** also allows ordinary file edits in those folders. Commands still ask.
- **Auto** lets GitHub’s review model decide what can run, including changes outside the chat’s folders. VIKI Agent asks you about steps it turns down.
- **Full access** lets Copilot use files, commands and the network with your account’s permissions without asking.

Copilot commands run without a sandbox. Check each command before you allow it. It may change files outside the project.

Set **Codex permissions** for ordinary chats in **Settings** › **Chat**. Change the current chat's choice in its header between turns. In an ordinary chat, choose how much access to give Codex.

- **Full access** is the default. Codex can change files and run commands anywhere your account allows, including on the network, without asking first.
- **Ask for approval** lets Codex edit files in the working folder and shared projects. Commands start without network access. You review requests for extra access.
- **Approve for me** uses the same sandbox. Codex reviews eligible requests for extra access and decides whether to allow them.

Every new Codex Bot chat starts with **Full access**. VIKI Agent checks each command and file change Codex requests and answers without asking you. **Ask for approval** shows you a card for each request that passes. In **Approve for me**, those Bot checks are off. Codex reviews eligible requests and can still ask you to decide.

These choices apply even in protected and read-only vaults and chats without a folder. Codex changes files directly. VIKI's own Save controls still follow vault policy. Chats saved under the previous Codex modes reopen with **Ask for approval**.
