# Chats and tabs

Start, answer and organize Claude Code and Codex conversations from the left sidebar.

## Start a chat

Select **New session** at the top of the left sidebar, or press `Alt`+`N` (also `Ctrl`+`Shift`+`O`, or `⌘`+`Shift`+`O` on macOS). Choose **Claude Code** or **Codex** beside the message box before sending. Type your message and press `Enter`. Press `Shift`+`Enter` for a new line. With more than one Claude account set up, **Claude account for this chat** picks the account for a new Claude chat. In Claude chats, type `/` to pick a command or skill, or paste or drop an image onto the chat bar. Press `↑` in an empty message box to recall your last message. VIKI Agent runs up to 30 sessions at once by default, including chats, routines and Bots. To change that, set **Sessions running at once** in Settings › Chat to any whole number from 1 to 999. At the limit, starting another chat lists the running ones so you can close one, and **Change limit** opens that setting.

In an existing chat, open the agent menu and choose **Continue with Codex** or **Continue with Claude Code**. Review and edit the recent messages in the new draft before sending them to that agent. The original chat keeps its history and agent. Codex chats accept text. In a trusted project or its worktree, start a new chat there to give Codex access to edit that folder. In a writable vault, **Ask to edit** means Codex can request note changes for you to review.

## Send, steer and stop

In a Codex chat, open the model and effort menu beside the message box to see the available reasoning levels and the model's default. A change applies on the next message and survives reopening the chat. If the new model cannot use your saved level, the chat uses that model's default.

Ask Codex to create or edit a note. Check the path and text on the permission card, then choose **Allow once** or **Deny**. To install a Markdown project skill, ask Codex to save `.agents/skills/<name>/SKILL.md`, then mention `$<name>` in a Codex message. Skills with scripts or other non-Markdown assets need a separate installation step. **Draft in vault** on a Markdown code block opens the New note editor for a manual save. You can attach a reviewed note excerpt to a Codex message. Image attachments are available in Claude Code chats.

VIKI's reply streams into the conversation as it is written; **Stop** or `Esc` interrupts it. While a reply runs, **Steer** or `Enter` sends your next message right away: it waits under the conversation until Claude reads it after its current step, then shows as your message. A message still waiting when you stop runs next. A slash command isn't steered: it stays in the box for you to send when the reply ends, and so does any message in **Message VIKI**. A profile chat steers on Claude Code 2.1.281 or 2.1.332; on another version its message stays in the box with a note. After an error, a stop, or a restart, check **Drafts and send history** before sending again. The strip above the message box says what VIKI is doing. With chats side by side, a pane without the message box shows its own **Stop** while its chat runs.

## Reply actions

**Copy** and **Read aloud** sit on each reply. Under a finished turn, **More actions** (⋯) offers **Quote into draft**, **New chat with this turn**, **Edit in a new chat** and **Select for export**.

## Tabs and panes

Tabs sit in the conversation header. A tab shows a state mark after its title while its chat needs you, is working, has failed, or finished since you last opened it; a Bot's chat also shows the Bot's icon before the title. A chat's tab leads with VIKI's mark, or with the first letter of its saved model connection's name when it runs on one; a Bot's chat leads with the Bot's face and a terminal with its agent's icon. Hover a chat's tab, or open its **Home** in the right sidebar, to see the model it runs on. Its menu (⋯) offers **Split right**, **Split down**, **Move to pane**, **Close pane**, and **New window**. Drag a tab or session onto a pane's edge to split it, or onto its middle to move it. VIKI Agent supports up to four panes side by side. Below 1280 px wide, one pane shows every tab; your layout returns after a restart.

A terminal opens as a tab beside your chats, from the terminal button next to **New session** or with `Alt`+`Shift`+`N`. Its tab has no pin, and it splits and moves like a chat tab. Closing the tab keeps the terminal running; **End terminal** in the tab's menu stops it. **Open in terminal** on a chat's menu starts a shell in that chat's folder.

A file opens as a tab in the same strip, and it splits and moves like any tab. One click on a row of **Files in this chat** opens a preview tab, marked as a preview, that the next preview replaces; a double click, **Keep open** or your first edit keeps it. In the **Files** tab's Explorer a click previews a file the same way and a double click, or Enter, keeps it. A preview is not saved with your layout. With a file or terminal tab in front, the right sidebar keeps following the chat and names it under **About**; closing a file tab shows the tab beside it, and the chat when the chat is beside it. A build older than this one starts with a single pane when a pane mixes file tabs with other tabs or when every pane holds file tabs alone.

## Terminals

The terminal button beside **New session** opens a menu with **Shell**, each coding agent VIKI Agent finds installed, **More agents** (agents it did not find, with a link to get each) and **Run in**, which picks the main checkout or a worktree of a trusted project. Without a trusted project the menu says to add one in Projects. Each agent shows its own icon, from its maker's site. A terminal tab shows a state mark: **Working**, **Needs input**, **Ready** or **Ended**. VIKI Agent keeps at most 16 terminals, ended ones included; at the limit, end or close one first. **End terminal** in a tab's menu, or in the row's menu in **Live now**, stops it. **Open terminal** in a worktree's **⋯ More** menu on its page starts a **Shell** tab there.

## Find a past chat

Press **Search sessions** (`Ctrl`+`K`, or `⌘`+`K` on macOS) to search session titles, your messages and finished replies — not tool output, and not **Other**. Use the arrow keys to move through results, and `Enter` to open one. Opening an old session resumes its conversation.

## Live now

**Live now** sits at the top of the left list, under the row of icons. It shows only while it has rows. It holds your chats, Bots' chats (also listed under their Bot in the **Bots** section), task threads, Bot-thread turns, routine runs and open terminals that need you, are working (background agents included), have failed, or finished since you last opened them. A chat another program holds is left out. Its header counts the rows that need you or failed. A chat's row leads with VIKI's mark, or with its saved connection's letter, and a terminal's row with its agent's icon; Bot and routine rows keep their own icons.

While a chat is in **Live now**, it is not in the list below. It goes back to its place there, with its pin, date group and color label, once it has settled and you have seen it. The chat on screen keeps its place until you open another chat or leave Chat.

Rows that need you or failed come first, then the rest by title. A row shows a state mark, the title, and the time it entered its state when the window knows it. Under the title you see the Bot's name, the routine's name or the folder, and one line on what the chat is doing or waiting for. Point at the line to read more of it, up to 120 characters. Select a row to open that chat. Its actions button (⋯) offers **Stop** while a reply runs, and **Close session**. A terminal's menu offers **End terminal** instead of **Close session**. Below 800 px wide, where the list is a drawer, the button that opens it shows a dot and how many rows wait for you.

## Tidy the list

A session's row menu offers **Rename…**, **Pin**, **Color label** and **Mark as unread**. It also offers **Fork**, **Select turns to export**, **Archive** and **Close session**. **Archive** hides a chat from the list but keeps no transcript. **Close session** also closes its tab. The left sidebar's **Archived** count shows how many chats you have archived.

## Chat status and Outline

In a chat that is not a Bot's or a thread's, the right sidebar's **Home** tab opens with the chat's status (needs you, working, done, failed or stopped), how long the turn has run or how long ago it ended when that is known (a chat that needs you, a turn loaded from history and a turn Claude Code started itself show no time), and one line of what it asks, does or finished. **Outline** lists your prompts, with a mark on a turn that changed files or asked you something. With more than six prompts it shows the newest five, and **Show all** lists the rest. Select a prompt to scroll the chat to it. Background commands show under **Working** on the same tab, only in a chat that is not a Bot's or a thread's and only those Claude Code reports.

## Between chats

In the right sidebar's **Home** tab, **Between chats** starts folded and reads nothing until you open it. It shows the messages your recent chats received from other Claude Code sessions, newest first. Select one to open the chat it went to. It only reads; it sends nothing.

## Good to know

When you close the last window, a turn that is still running may finish first, for up to five minutes. The chat bar's **MCP** button opens **MCP servers** for the current chat's connections. The right sidebar's **Connectors** tab lists this chat's MCP servers and their state. In a Bot's chat it follows that Bot's own switches: a server turned off for the Bot reads **Off**, and **Change in Bot settings** opens the switches.
