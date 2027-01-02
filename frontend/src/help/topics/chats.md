# Chats and tabs

Start, answer and organize chats from the left sidebar.

## Start a chat

Select **New session** at the top of the left sidebar, or press `Alt`+`N` (also `Ctrl`+`Shift`+`O`, or `⌘`+`Shift`+`O` on macOS). Each new session opens in its own tab. Switch back to a draft tab to finish its unsent message.

Before sending your first message, choose **Claude Code**, **Codex** or **GitHub Copilot** beside the message box. Open the model menu to choose a model and effort level. With more than one Claude account, use **Claude account for this chat** to pick one for a Claude Code chat.

Use any chat agent in a vault, a trusted project or worktree, or without a folder. A vault chat can read the decisions already made and save new ones as notes. Your agent can use the folders you shared with the chat. For Bot chats, choose Claude Code or Codex in **Settings › Bots**. Routines and automatic card runs use Claude Code. A Bot chat keeps its agent when it receives a card.

If you have a trusted project, **Work in** lets you choose where the chat starts. Pick a project to create a new worktree on your first **Send**. From a chat in a single project, **New session** selects that project by default. Choose your vault instead to stay in the vault without creating a worktree.

The controls move below the message box when space is tight. After closing the last tab, send a message to start a separate chat or reopen the original from the sidebar.

VIKI Agent runs up to 30 sessions at once by default, including chats, routines and Bots. Change **Sessions running at once** in Settings › Chat to any whole number from 1 to 999. At the limit, close a running chat or select **Change limit**.

## Resume a chat or change agents

Select a conversation in the sidebar to resume it with its agent and history. To change agents, open the agent menu and choose **Continue with** followed by an agent’s name. Your draft stays as you typed it, and it stays one chat: a line shows where the agent changed, and each reply shows the logo of the agent that wrote it. Claude Code and Codex can pick up the result of handed-over work when you switch between them. Wait for the result before switching to Copilot.

On your next **Send**, VIKI shares what the selected agent has not seen of the chat: the whole chat the first time, and what came after its last reply when you go back to it. Failed and stopped replies are labelled as such. Up to 128 KiB goes along; from a longer chat, your last message, its reply and your first message go first, then the newest ones. VIKI leaves out images, attached vault excerpts and the automatic spoken-answer request on voice messages. Use plain text for the first message. Choose **New session** to start without earlier messages.

When an agent stops at its usage limit, a card shows the reset time if known. Copilot has a monthly limit and gives no reset time. Choose an available agent on the card to switch. If the message box is empty, VIKI adds a short request to continue. Nothing is sent until you press **Send**, and VIKI Agent does not continue on its own when usage resets.

Choose the new agent's model and effort before sending the follow-up. The chat keeps its trusted folders. Each agent starts with its own default permissions and remembers the mode you chose when you switch back. If a folder has changed, VIKI checks the new selection before sending.

The sidebar uses the thread name or preview from Codex. If neither is available, VIKI can show the last title it received or the start of your first message. You can still open a conversation listed as **Codex chat**.

Select **MCP** on the chat bar or **MCP settings** in **Connectors** to open **MCP servers**. You can check setup before sending a message. In a running Claude Code or Codex chat, search by server or tool name and expand a connected server to inspect its tools. Claude Code offers switches for the current folder. Codex reads the active thread and uses VIKI Agent's separate Codex profile for setup. Copilot reads `copilot/mcp-config.json` in VIKI Agent’s data folder when you start a chat. It does not list its running servers here.

Open **Work** to check the branch, changes and pull request for this chat's ready worktree or main checkout. If the chat has no linked checkout, **Work** says so. Open **Overview** to browse branches or vault changes. In a vault chat with several choices, use **Project and checkout** there to inspect a shared checkout without changing the chat's folder or permissions.

## Hand work to another agent

In an ordinary Claude Code or Codex chat, ask for the other agent by name, for example "Have Codex write the tests". Type `@` to pick the name from a list. Your chat's agent hands that part over, goes on with its own part and uses the result in the same reply. A card shows both agents' logos, the title, the time and the newest step. If the reply ends first, the result comes back by itself and your chat's agent answers once more. When that can't happen, for example after a restart or in a Codex chat in **Full access**, the card offers **Give to this chat**.

When the other agent needs you, its permission request, question or plan is on the card. Answer it there. **Open** shows its whole chat beside yours, and **Stop** ends its work. What it changed stays in the folder. **Stop** in your own chat ends handed-over work too. Closing the tab doesn't. A handed-over chat stands under the chat that asked in the left sidebar, and beside the subagents on the right.

To have a change checked, ask for that, for example "Have Codex check my change". The other agent then reads a copy of the folder, with the change as one diff, and can change nothing. The card says **Reads a copy** and, when files changed while it read, how many. A folder needs Git history for this.

Otherwise both agents work in the same folder. At most 3 work at once over all chats, and each uses its own plan. The other agent works in a mode no wider than your chat's. Codex can edit files in the folder in each of them. In **Settings** › **Chat** › **Worker chats**, **Hand work to other agents** is **Ask** by default, so a card asks you before the other agent starts. With **Auto**, a chat that is itself in **Auto**, **Approve for me** or **Full access** starts it without that card. **Off** turns this off. Bots and routines can't hand work over. Copilot cannot give or receive work, use app tools, run workers or reviews, or run Bots. In Codex, start a new chat for it: one from before this version has no tools for it.

## Send, steer and stop

Type a message and press `Enter`. Press `Shift`+`Enter` for a new line or `↑` in an empty box to recall your last message. You can also add a reviewed vault excerpt or paste a PNG, JPEG or WebP picture.

In a Claude Code or Codex chat, start a message with `/` to list skills, even in a new chat. Type part of a name and press `Enter` to insert the highlighted skill in your draft. Claude Code, Codex and local LLM chats all insert `/<name>`. Once Claude Code or Copilot starts, the menu shows the commands it reports.

**Also using this vault** names another Claude Code session with this folder open. It may be idle. Expand the notice to see all the names.

Use **Stop** or `Esc` to interrupt a running reply. In a Claude Code chat, **Steer** waits until Claude Code reads your next message after its current step. A message still waiting when you stop runs next. A slash command or a message in **Message VIKI** stays in the box for you to send. A profile chat steers on Claude Code 2.1.281, 2.1.332 or 2.1.358. In a Codex or Copilot chat, press **Steer** or Enter to send text to the running reply. A message the reply does not take waits under it and is sent when the reply ends; if you close the chat first, its text is in **Send history**. In **Connectors**, use **Browse Skills** to search enabled skills by name, description or source. **Insert into draft** puts the skill at the start of your message without sending it. After an error, a stop or a restart, check **Send history** before sending again.

Open the search button in the chat header and expand **Send history** to check delivery or recover the message text. Restoring text opens it in a new message box.

## Add files

Choose the plus button, drop a file or paste it. In the desktop app, a spreadsheet, source file or archive adds its path to your draft. For a document, choose **Attach file** to add its path. The agent works on the original file with the chat's existing permissions.

Select **Insert into message** to add the text of a Markdown or plain text file. For a DOCX, PPTX or text PDF up to 10 MiB, VIKI extracts a text excerpt locally. Check the words and reading order before sending. Images, layout, scanned pages and some PDF fonts cannot be recovered. To insert text from an older DOC or PPT, export to DOCX, PPTX or plain text first. If VIKI cannot read the text, the desktop app adds the path when available.

## Review changes and check usage

Choose permissions in the header before your first message or between turns. Each agent keeps its own choice when you switch while drafting. VIKI remembers the setting for this chat. In **Settings** › **Chat**, set **Claude Code permissions**, **Codex permissions** and **GitHub Copilot permissions** separately.

GitHub Copilot starts in **Ask**. You can also choose **Accept edits**, **Auto** or **Full access**. Changing the mode restarts Copilot for this chat.

Claude Code offers **Manual**, **Accept edits**, **Auto** and **Plan**. Ordinary Codex chats default to **Full access**, including in protected and read-only vaults. Codex can use your account's files and network without asking. Choose **Ask for approval** to review requests for extra access or **Approve for me** to let Codex review them. Both allow edits in the working folder and shared projects. New Codex Bot chats start with **Full access** even if you change the default for ordinary chats. VIKI Agent checks Bot commands and file changes in **Full access** and **Ask for approval**. **Approve for me** turns those checks off. **Hand work to other agents** sets the mode of Codex workers, and their menu is locked.

Codex shows **Thinking** during a reasoning step and keeps an expandable **Thought** when Codex supplies a summary. Its tool rows identify reads, file listings, and searches when Codex recognizes the command. Expand a finished row to see the command and available output, the changed paths and diff, or the MCP result.

If VIKI cannot confirm the first mode, choose it again in the header before sending.

To use an existing Claude Code skill in a Codex vault chat, open **Connectors** and expand
**Vault skills by path**. Choose **Use by path** to add the file's path to your draft.
Check the message before sending. This leaves the file and Codex's native skill list unchanged.
Only skills in this vault appear here. Personal skills and project chats are excluded.

To install a Markdown project skill, ask Codex to save `.agents/skills/<name>/SKILL.md`, then start your message with `/<name>`. Skills with scripts or other files need a separate installation step. **Draft in vault** on a Markdown code block opens the New note editor for a manual save.

In a Codex or Copilot chat, the model menu shows the reasoning levels and the default for the selected model. A saved choice applies on the next turn, including when you reopen the chat. A model without that level uses its own default. The chat can show a context ring beside the model when context use is known. In Codex or Copilot, select the ring to open **Context**. Claude Code also reports a breakdown of token use. The status bar shows weekly usage for Claude Code and Codex, with local reset times when available.

## Reply actions

Select text to copy it. Under a finished turn, **More actions** (⋯) offers **Quote into draft**, **New chat with this turn**, **Edit in a new chat** and **Select for export**.

## Tabs and panes

Tabs sit in the conversation header. A tab shows a state mark after its title while its chat needs you, is working, has failed, or finished since you last opened it; a Bot's chat also shows the Bot's icon before the title. A chat's tab leads with its provider's logo, or with the first letter of its saved model connection's name when it runs on one. A Bot's chat leads with the Bot's face and a terminal with its agent's icon. Hover a chat's tab, or open its **Home** in the right sidebar, to see the model it runs on. Its menu (⋯) offers **Split right**, **Split down**, **Move to pane**, **Close pane**, and **New window**. Drag a tab or session onto a pane's edge to split it, or onto its middle to move it. VIKI Agent supports up to four panes side by side. Below 1280 px wide, one pane shows every tab; your layout returns after a restart.

A terminal opens as a tab beside your chats, from the menu of the terminal button next to **New session**. `Alt`+`Shift`+`N` opens that menu. Its tab has no pin, and it splits and moves like a chat tab. Closing the tab keeps the terminal running; **End terminal** in the tab's menu stops it. **Open in terminal** on a chat's menu starts a shell in that chat's folder.

A file opens as a tab in the same strip, and it splits and moves like any tab. One click on a row of **Files in this chat** opens a preview tab, marked as a preview, that the next preview replaces; a double click, **Keep open** or your first edit keeps it. In the **Files** tab's Explorer a click previews a file the same way and a double click, or Enter, keeps it. A preview is not saved with your layout. With a file tab in front, the right sidebar keeps following the chat and names it under **About**. Closing a file tab shows the tab beside it, and the chat when the chat is beside it. A build older than this one starts with a single pane when a pane mixes file tabs with other tabs or when every pane holds file tabs alone.

## Terminals

When you focus a terminal, **Work** and **Overview** follow its launch folder. **Run in** starts with that folder selected the next time you open the terminal menu. These stay put if you use `cd`. For a separate checkout, create a worktree in **Projects** and choose it in **Run in** before starting the agent. **Home**, **Files** and **Connectors** still follow the selected chat.

The terminal button beside **New session** opens a menu with:

- **Shell**
- Each coding agent VIKI Agent finds installed
- **More agents**: agents it did not find, with a link to get each.
- **Run in**: picks the active vault, a trusted project or a ready worktree.

To run GitHub Copilot CLI in a terminal, choose your active vault under **Run in** and select **GitHub Copilot CLI**. The terminal opens at the vault root, where Copilot can read `AGENTS.md` if present. Ordinary and protected vaults are eligible. Read-only vaults and Chat only are excluded. Shells and agents run with your account permissions and can edit files outside chat approval controls.

Each agent shows its own icon, from its maker's site. A terminal tab shows a state mark: **Working**, **Needs input**, **Ready** or **Ended**. VIKI Agent keeps at most 16 terminals, ended ones included; at the limit, end or close one first. **End terminal** in a tab's menu, or in the menu of its row in the left sidebar, stops it. **Open terminal** in a worktree's **⋯ More** menu on its page starts a **Shell** tab there.

## Find a past chat

Reopen a chat from the sidebar. Press **Search sessions** (`Ctrl`+`K`, or `⌘`+`K` on macOS) to go to a live chat, the longest wait first, or to search Claude Code transcripts. Results cover titles, your messages and finished replies. Use the arrow keys to move through results and `Enter` to open the chat.

## What needs you comes first

The top of the left sidebar lists your live work in groups. **Needs you** holds everything that waits for you: chats that ask or stopped, terminals that wait or failed, shared Bot threads, Kanban cards that are blocked, in review, stopped or waiting for your first Start, routines that could not run, and changes VIKI proposes. **Finished** holds chats that finished since you last opened them, **Working** what still runs, and **Terminals** the ones at their prompt. A chat that was handed work stands under the chat that asked, unless it needs you or you pinned it. A chat another program holds is left out.

The longest wait comes first, and each row says how long it has been in its group. A row keeps its place until its group changes, and **Needs you** stays in view while the rest scrolls. Under **Needs you** a second line says what the row waits for; for the other rows, point at the row to read it. Select a row to open it. Its menu (⋯) shows while you point at the row: a chat has the same actions as in the list below, with **Stop** while a reply runs, and a terminal has **End terminal**.

While a chat is in these groups, it is not in the dated list below. It goes back there, with its pin, date group and color label, once it has settled and you have seen it. The chat on screen keeps its place until you open another chat or leave Chat. Below 800 px wide, where the list is a drawer, the button that opens it shows a dot and how many rows need you.

## Tidy the list

A session's row menu offers **Rename…**, **Pin**, **Color label** and **Mark as unread**. It also offers **Fork**, **Select turns to export**, **Archive** and **Close session**. **Archive** closes an open chat and hides it from the list. It doesn't preserve the transcript, which Claude Code still deletes on its own schedule. **Close session** closes an open chat and its tab. The left sidebar's **Archived** count shows how many chats you have archived.

**Select turns to export** opens the chat and puts a checkbox on each finished turn. A bar shows how many are selected, with **Select all**, **Export Markdown** and **Export JSON with attachments**. Selecting **Select for export** under a reply shows the same bar. Press **Close selection** (×) or `Esc` to clear the selection and return to the message box. `Esc` here does not stop a running reply.

**Fork** arms your next message to start a copy of the chat. Select **Cancel** in the note above the message box to stop that. What you typed, attached or quoted for the fork is kept apart from the chat's own message box, and choosing **Fork** on that chat again brings it back while this window stays open. A fork that is being sent cannot be cancelled.

## Chat status and Outline

In a chat that is not a Bot's or a thread's, the right sidebar's **Home** tab opens with:

- The chat's status (needs you, working, done, failed or stopped).
- How long the turn has run or how long ago it ended, when that is known.
- One line of what it asks, does or finished.

After a turn ends, **Home** shows its elapsed time when the agent reports it. **Outline** lists your prompts, with a mark on a turn that changed files or asked you something. With more than six prompts it shows the newest five, and **Show all** lists the rest. Select a prompt to scroll the chat to it. Background commands show under **Working** on the same tab, only in a chat that is not a Bot's or a thread's and only those Claude Code reports.

## Between chats

In the right sidebar's **Home** tab, **Between chats** starts folded and reads nothing until you open it. It shows the messages your recent chats received from other Claude Code sessions, newest first. Select one to open the chat it went to. It only reads; it sends nothing.

## Good to know

When you close the last window, a reply that is still running and agents still working in the background may finish first, for up to five minutes. Agents in terminals end at once, so closing a window asks first while one works or needs input. A Bot's chat follows the Bot's own switches. **Change in Bot settings** opens those switches.
