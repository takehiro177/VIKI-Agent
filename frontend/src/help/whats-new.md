# What's new

## Unreleased

- Turn the mouse wheel over a crowded row of tabs to scroll it sideways.
- In **Projects**, select **Add project…** and **From GitHub**. Pick one of your 100 most recently pushed repositories or enter its address. Choose its parent folder in **Clone into** and select **Clone**. Review the new project before you trust it.
- Chat with **GitHub Copilot**. Sign in under **Settings › Providers**, then start a chat with it or go on with it in an existing one. New chats start in **Ask**.

## VIKI Agent 0.3.0

Claude Code and Codex work together in one chat, Bots prove and merge their own work, and code work has its own Projects page.

### New

- **One chat, two agents.** Switch between Claude Code and Codex in the same chat, hand one a part of the work, or ask it to check the other's change. A chat can also message another chat after you click to send.
- **What needs you comes first.** The left sidebar lists your live work as **Needs you**, **Finished** and **Working**. **Decide** lets you answer questions, plans and permissions in one place.
- **Projects.** See every worktree with its next step, open and merge pull requests, start from a GitHub issue, and check storage.
- **Tabs for your work.** Files, terminals and shared Bot threads open as tabs beside your chats.
- **Bot teams.** Bots hand cards to each other, Verifier checks each **Done when** item, and you can set how many tasks each Bot works at once.
- **Manage from a chat.** Ask a chat to change routines, Bots or profiles. Deleting and higher-risk changes wait for your **Apply**.
- **Large files and notes.** Read text files over 1 MiB and vault notes over 2 MiB in pages.
- **Accounts and usage.** Add several Claude accounts. At a usage limit, a chat says when it resets and offers to go on with the other agent.
- **Also new.** Faster long chats, monthly routines, vault decision notes, dictation without a GPU, and Opus 5.6, Sonnet 5.6 and Fable 5.2 where your Claude Code lists them.

### Permissions and automatic actions

- **Codex chats.** Ordinary chats default to Full access, even in protected and read-only vaults. Change it in **Settings › Chat**.
- **Codex Bots.** New Bot chats start in Full access. VIKI Agent checks commands and file changes in Full access and Ask for approval. Approve for me turns off these checks. Codex reviews eligible requests and may still ask you to decide.
- **Hand work to other agents** replaces **Worker permissions** and is **Ask** until you choose. The other agent can change what your chat can, shared projects included. With **Auto**, it works without asking only when your chat does, and can then push or change GitHub without you seeing it first.
- **Routines from a chat.** A chat can now add, test and turn on many routines without your **Apply**, and each shows with **Pause** and **Remove**. A routine that takes waiting cards still needs **Apply**. Scheduled routines now run in protected vaults.
- **Bots work on their own.** With this project switch on, To do code cards start by themselves, at most 2 at once, and auto mode decides most of their commands. A push guard refuses the pushes it recognises, so protect important branches on GitHub too.
- **Prove and merge.** If you also save a test command in that project, VIKI Agent pushes proven work, merges it and tests the base again. Some changes wait for **Let it land**.
- **Cards that start by themselves.** This now includes vaults you opened from existing folders and protected vaults. A card without a project tag waits for your first **Start**, unless a routine you turned on or Decision picks it up. A card that one Bot hands to another starts by itself.
- **Card runs.** A Bot's card that stops tries once more unless you stopped it, then may go to your Ops Bot. A running card can finish for up to 12 hours after you close the last window. Quitting stops it.
- **VIKI starts some work.** It can run a Claude chat with no tools to suggest ideas, and start up to 3 worker chats in worktrees it made. A saved action runs silently for a week before you can turn it on.

### Data, deletion and upgrading

- **Merged worktrees are removed.** A clean, merged worktree that VIKI Agent made and nothing is using can be removed, often within about 10 minutes, with its local branch, ignored files and scratch folder. Turn this off with **Clean up idle worktrees** in **Settings › General**.
- **Other idle worktrees** may be archived for 30 days with their branch kept. Ignored files and scratch folders are not restored.
- **Your own worktrees.** **Remove** on a worktree made outside VIKI Agent deletes its ignored files without archiving them.
- **New worktrees.** A `.worktreeinclude` file copies ignored local files in. A saved setup check can run by itself in worktrees you make in the window.
- **Shared projects.** You can now share up to 3 projects with vault chats, down from 7. A saved list of more than 3 reads as none, so share them again.
- **Bot memory.** Lessons now rest, or are offered as skills, based on their scores, so an older lesson needs new scores before it is offered. A Bot also learns from what you ask in shared threads. Protected and read-only vaults keep new Bot records on this computer, outside the vault.
- **Never send.** A tag anywhere in a tasks file holds back all its tasks, and a tag in a project overview holds back its goal and plan offer.
- **Update your Bots.** Checker is now **Verifier**. Choose **Settings › Bots › Update all** for the new name and seat texts.
- **Moved or gone.** The **Terminals** page, **Bot threads** screen, **Capabilities › Connectors** and a Bot's **Project** setting are gone. Chats refuse `/clear`, `/new`, `/reset` and typed `/model` or `/effort` choices.
- **Going back to an older version** after saving a thread tab loses your saved tabs.

### Fixes

- **Fewer lost words and files.** Fixes cover saving, drafts, worktrees, chats, voice, search, messaging apps, Japanese input and accessibility, from a review of all the code.
- **Also updated.** VIKI Agent keeps one database backup per upgrade, ships newer libraries and uses your computer less with many chats. A **Settings** reset keeps your safety choices, and chats on a local model skip your network's proxy.

## VIKI Agent 0.2.0

Bots that learn only what you approve, a Vault and Kanban that are easier to read, and more chats at once.

- **Bots learn only what you approve.** On a Bot's page, **Reflect now** and **Dream now** propose what the Bot should remember, with the evidence quoted. Nothing is kept until you **Apply** it. **Import earlier memory** offers a Bot's older memory files the same way.
- **Vault reader.** On **Knowledge**, **Sources**, **Maps** and **Everything else**, an opened note sits beside the list in a wide window. With no note open, **Knowledge**, **Sources** and **Maps** show the section at a glance.
- **Kanban answers.** **Needs you** lists the cards waiting for you, with one-click answers and 10 seconds to undo. In a vault VIKI Agent doesn't save to, your answer goes to the card's Bot as a message you see before it is sent.
- **Bot threads.** A working Bot shows one status line, and a finished Bot shows its message; **Open Bot chat** still shows every step.
- **More chats at once.** Up to 30 Claude Code sessions run at the same time, up from 8. Change it in **Settings › Chat › Sessions running at once**.
- **Answer first.** Decision's plans, Kanban cards and Bot messages lead with the answer, and the evidence folds under **Details**.
- **Bot usage.** **Usage** on the Bots page shows how many tokens your Bots used, by day, Bot, model and conversation, for the last 7, 30 or 90 days.
- **Ask a chat to change settings.** It can also add and test routines and create Bots; turning on a routine and safety-list changes wait for your Apply.
- **Starter updates.** A vault made with **Start with VIKI** can take newer starter files without losing your edits: see **Settings › Instructions and Persona**.
- **Inbox suggestions** are kept when VIKI Agent restarts.

## VIKI Agent 0.1.0

The first public release of VIKI Agent.

- **Your own Claude Code.** Start a Claude Code chat with the instructions, skills, hooks and permissions it applies in that folder. When a tool needs approval, VIKI asks for your permission with **Allow once** and **Deny**.
- **Bring your own model.** Chats use the sign-in your Claude Code is set up with, such as your Claude plan, an API key or a cloud provider. To use another model, add a connection in **Settings › Providers**: a model or routing group from Magpie, or a direct connection, including a model server on this computer.
- **Vault.** Browse your notes in the Vault view and quote one into a chat. In an ordinary vault on a supported drive, you can save, rename, move, archive, delete and restore notes.
- **Decision.** Turn on **Proactive VIKI** to let VIKI suggest or start work within **What VIKI may do**. Several grants start as **Allowed**, so review them first.
- **Bots and Kanban.** Chief turns your request into Kanban cards, the specialists work them, and Verifier checks finished work against its **Done when** items. Each Bot keeps its own memory and follows VIKI Agent's Bot rules instead of the vault's own instructions.
- **Setup.** **Help** › **Setup guide** shows what is set up and what is left.
