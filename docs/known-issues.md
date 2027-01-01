# Known issues and limits

These are limits you may run into. For an error with a
recovery step, see [Troubleshooting](troubleshooting.md).

## Claude Code and chats

These rows cover setup, sending and stopping, history and search, notices and figures, and custom
model connections.

> [!WARNING]
> Archive, pin and bookmarks do not preserve a transcript that Claude Code cleans up. Export
> important conversations before the CLI's retention period.

| Situation | What to expect |
|---|---|
| You have sent messages in 4,096 chats in one vault | VIKI Agent keeps the latest send record for each chat. If these records fill the history, sending stops. Open **Data locations** in the app menu and reset **Send history** to send again. |
| Bots, routines and cards have prepared 4,096 chats | A new one is refused with "Storage limit reached" when no finished routine run of the open vault can make room: each must be 30 days old, with its transcript already deleted by Claude Code, and must not have taken a card. Open the vault whose routines ran most and run one there, which makes room for all vaults. |
| One vault holds 100 unsent messages, or 16 MB of them | VIKI Agent can't save another one, and a message must be saved before it is sent. The text stays in the box. Send or clear a message in another chat, or open **Data locations** and reset **Drafts**, which deletes every saved draft. |
| Resetting the scratch folder | Wait for chat-only chats to finish starting before you reset the folder. A reset can remove files a new chat just created. |
| Signing in on Linux when neither `xdg-terminal-exec` nor `x-terminal-emulator` is installed | VIKI Agent can't open a sign-in console. Run `claude auth login` in a terminal instead. |
| VIKI Agent opened from Finder, the Dock or a desktop menu (macOS or Linux) | It adds `~/.local/bin`, `/opt/homebrew/bin`, `/opt/homebrew/sbin` and `/usr/local/bin` to its PATH when they exist and are not on it. It does not run your shell, so a folder that only your shell's startup files add, such as a version manager's, is missing for saved checks and for Claude Code's MCP servers and hooks. Start VIKI Agent from a terminal to keep that PATH. |
| Claude Code is installed, or moved, while VIKI Agent is open | VIKI Agent keeps using what it found at launch. Restart it to find the new installation. |
| macOS and Linux: VIKI Agent is killed or crashes while Magpie is running | Magpie can keep running until VIKI Agent starts again, which stops it. If **Open Magpie** reports its ports in use before that, quit the `magpie` process that holds 3426 and 3431. |
| Installing Claude Code plugins through **Open Capabilities** | This view lists observed plugins only. Magpie manages its own plugins in its dashboard. |
| A brand-new chat is stopped before Claude Code records its first turn | A later send can report that the conversation record was not found. Start a new session and recover any unsent text from **Send history**. |
| A background agent's **Stop** is pressed | An older Claude Code build may stop other runs in that chat as well. A still-open permission card can remain until answered or the process ends. |
| Claude sets a reminder in a chat, or you send `/loop` | It lives in that chat's Claude Code process and ends with it: when the chat closes or VIKI Agent restarts. For something that has to run later, make a [routine](bots.md#create-and-run-routines). |
| A request mixes right-to-left letters, such as Arabic or Hebrew, with digits or punctuation | Permission cards show hidden characters as codes. Right-to-left letters still follow the usual display rules, so such a command can be drawn in a different order from the one it runs in. The zero-width joiners that Persian and Indic text use are also shown as codes. |
| Two single clicks land on **Allow once** or **Deny** in the chat or **Approvals** as cards move up | The second click of a double-click is ignored. Two separate clicks each answer the card under the pointer. Read the card before the second click. |
| A waiting **Steer** message | It can't be taken back. **Stop** runs it next. Send another message to change course, or close the chat to drop one that waits for the reply to end. |
| Closing the chat while a **Steer** message is still waiting | The message shows as not sent, but Claude Code may still start it. Let the waiting rows clear before you close the chat. |
| The window changes size while text is in the message box | The message box can keep its old height until the next keystroke. |
| A chat or search says history is partial | Large transcripts and bounded searches can omit older content. A search compares every chat's title, then reads the text of the newest chats until its time runs out. Open an older chat and search inside it before concluding content is absent. |
| **Search sessions** doesn't find a message Claude read mid-reply | It shows in the conversation. |
| **Search sessions** misses letters or digits a chat has in full width | Type them in full width, as they stand in the chat. |
| Several windows are open | Each window can raise its own agent or routine desktop notification. So a notice may appear more than once. |
| More than 16 windows are open | VIKI Agent serves 16 windows at once. Another one doesn't open, or stays on **Disconnected. Reconnecting…**, until you close one. |
| Context or plan-limit figures are absent or stale | Figures appear only when Claude Code reports them. Context updates after a reply ends. A new process can show the previous trigger until its own first reply completes. |
| A custom model connection fails or is interrupted | The chat sends no more requests until you close and reopen it. Fix the connection, then close and reopen the chat to retry. |
| A custom model sends nothing for 5 minutes | VIKI Agent ends the request as `endpoint_silent`, and the chat needs a reopen as above. A slow reply that keeps arriving has no time limit. Try a faster model or a shorter chat if it happens again. |
| A custom connection encounters a native tool-search result | Chat Completions and Responses connections can't pass the result on. The model gets a note that it was there, and the chat goes on. Start a chat with an Anthropic Messages connection for those results. |
| A Gemini 3 model on a Chat Completions connection stops after its first tool call | Google wants the signature it sends with each tool call back, and VIKI Agent does not keep it. Use another model on that connection. |
| Claude reads a PDF in a chat on a custom connection | Chat Completions and Responses connections can't pass the PDF on. The model gets a note that a document was there, and the chat goes on. |
| Signing in through Magpie inside the desktop app | Some sign-in flows show a popup-blocked notice even after the sign-in page opens in your system browser. Continue in that browser and return to Magpie; it keeps checking for completion. |

## Codex chats

| Situation | What to expect |
|---|---|
| You have signed in to Codex in a terminal | The VIKI Agent profile signs in separately. Open **Settings › Providers › Codex** and select **Sign in with ChatGPT**. |
| You want to review requests for extra access | Choose **Ask for approval** in the chat header. Ordinary Codex chats can still edit files in the working folder and shared projects without asking. For [Codex Bots](security.md#codex-bot-permissions), you review each command and file change that passes VIKI Agent's checks. |
| You want new ordinary Codex chats to use a sandbox | Change **Settings › Chat › Codex permissions** from **Full access** to **Ask for approval** or **Approve for me**. Existing chats keep their choice. New Codex Bot chats always start in **Full access**. |
| You share several projects with a vault chat | Changing agents keeps the same trusted folders. Reopen the chat after changing folder access. |
| You want to send an image or steer a running reply | Use **Steer** or Enter to add text to the running Codex reply. For images, choose a Claude Code or GitHub Copilot chat. |
| You want to find a past Codex conversation | Open it from the sidebar. **Search sessions** searches Claude Code transcripts. |
| A usage percentage is missing | Claude Code and Codex show weekly usage, with the local reset time when available. A dash means the figure is unavailable or its window has reset. |
| You use [several Claude accounts](configuration.md#several-claude-accounts) | VIKI's automatic starts follow the account each one would run on, and **Holding** in **What VIKI may do** is about the vault's account. |

## GitHub Copilot chats

| Situation | What to expect |
|---|---|
| You see no usage meter | Copilot has no plan meter. At the monthly limit it gives no reset time. |
| You want to hand work over or ask another agent to check a change | Use a Claude Code or Codex chat. Copilot cannot send or receive that work. |
| The version check cannot run or the project has a hook | See [Copilot startup checks](troubleshooting.md). |

## Vault notes and app data

These rows cover where a vault folder may live, direct note Save and note actions on macOS or
Linux, choosing a vault again, a vault's Git settings, a deny rule in some **Start with VIKI**
vaults, and opening the app data with an older build.

| Situation | What to expect |
|---|---|
| A vault folder inside a cloud-synced folder | Windows refuses the OneDrive folders only. macOS refuses iCloud Drive (`~/Library/Mobile Documents`) and `~/Library/CloudStorage`, and the rest of `~/Library` as a system folder. Linux refuses no folder by name for being cloud-synced. Keep the vault outside any synced folder. |
| Moving or renaming a vault folder on the same drive | VIKI Agent can recognize the same vault at its new location. Chats, unsent drafts, send history, attachments and routines from the old location stay linked to the old path. Move the folder back to see them again. |
| Moving a protected vault to another drive | VIKI Agent treats the copy on the other drive as a new folder. Open it again and protect it there. |
| A protected vault in the Windows Recycle Bin | VIKI Agent still sees the vault in its new location. Restore the vault if you want to keep it. |
| Long paths on Windows with long paths disabled | VIKI Agent refuses to save, move or rename a note if the full path would exceed 259 UTF-16 units or a new folder path would exceed 247. Backups list entries that would exceed the limit at the destination as `too_long` and skip them. |
| Direct note Save or note actions in a vault on another drive, such as a network drive (macOS or Linux) | The vault stays read-only. |
| Direct note Save or note actions in a vault on a drive that isn't NTFS, such as an exFAT USB drive (Windows) | The vault stays read-only. The app says the vault's drive doesn't support saving notes. |
| Direct note Save or a note action that replaces a note (macOS or Linux) | The replace does not keep extended attributes or Finder tags. |
| A note save that collides with another program's save (macOS or Linux) | With no file lock from the OS, the save keeps that program's version and says the note changed. A new note's save can wait in recovery instead. |
| Another program keeps the note open for writing during a save | On macOS or Linux, with no file lock from the OS, that program can lose its own later write. On Windows, the save is refused while another program holds the note open for writing. |
| An opened vault you choose again, such as with **Change vault…** or from **Other vaults** | VIKI Agent checks its instructions, hooks, `.claude/` and Git repository only at that choice. Instructions, hooks or settings it gains afterward load in chats there without asking again, the same as a trusted project. |
| A vault that uses Git LFS or another Git filter | The status bar's Git chip counts a filtered file as changed when its timestamps changed but its contents did not. This happens, for example, after the vault was copied. Running `git status` in the vault yourself clears it. |
| A change checked in a vault that uses Git LFS or another Git filter | The copy's list of changes names the filtered files as changed, also when nobody changed them, because VIKI Agent doesn't run a vault's filters. The number of files changed since the copy is right. |
| A vault whose Git configuration includes another file, names a network path, or whose repository lists object alternates | The status bar's Git chip shows Git as unknown, and a note's history is empty. |
| An Ordinary vault whose `AGENTS.md` or `CLAUDE.md` comes to hold the same text as a protected vault's file of that name | Saving that text in **Settings › Instructions and Persona** is refused. Another program's edit, a protected vault's file that changed since VIKI Agent last read it, or a vault made protected later can still bring the files into line; VIKI Agent then refuses every save to this vault. Change the file outside VIKI Agent so the two differ. |
| A **Start with VIKI** vault whose `.claude/settings.json` denies `Edit(_raw/**)` | Claude Code applies that rule to new files too, so /learn and the researcher can't save originals into `_raw/`. Delete that line from the vault's `.claude/settings.json`. `_raw/` stays create-only through the first prime directive in the vault's `AGENTS.md`. |
| Updating VIKI Agent | A database format change leaves one verified copy of the original database beside it, even across several versions in one upgrade. VIKI Agent keeps these `app.sqlite3.v<N>-backup-<id>.sqlite3` files. |
| The first start after updating from 0.2.0 | Upgrading a large database can take a minute before the window appears. Wait for the upgrade to finish. |
| Restarting after a database write was interrupted | VIKI Agent may copy and check the database before opening the window. This can take a few seconds for a large database. |
| Opening the app data with an older build | The older build refuses it. Rolling back to the copy made before the update loses what the app stored after it, such as saved settings. See [Rolling back after an upgrade](security.md#rolling-back-after-an-upgrade). |

## Projects

These rows cover saving and Git in projects, managing folders and previews, and worktrees.

### Saving and Git

| Situation | What to expect |
|---|---|
| A project on another drive, such as a network drive (macOS or Linux) | It is not supported for Save, commit, integrate, push and worktrees. |
| A project that contains your Claude Code home folder | VIKI Agent refuses to add it. Choose a folder outside the Claude Code home that does not contain it. |
| A branch that pushes to a different remote from the one it fetches from | VIKI Agent can't push that branch. Use a terminal if you need different remotes. |
| A large Git history | Reading the full history can take several seconds or time out. VIKI Agent reads the commits directly, without Git's commit graph cache. |
| A project on a drive that isn't NTFS (Windows) | It is not supported for Save, commit, integrate, push and worktrees. |
| A save that collides with another program's write (macOS or Linux) | With no file lock from the OS, the save keeps that program's version and says the file changed elsewhere. |
| Another program keeps the file open for writing during a save | On macOS or Linux, with no file lock from the OS, that program can lose its own later write. On Windows, the save is refused with "Another app is using this file." instead. |
| A save that replaces a file (macOS or Linux) | The replace keeps the mode bits, the executable bit included. It keeps the group where the account may, else it drops group access. It drops xattrs, Finder tags, ACLs and the creation date. |
| A file with no owner write, another user's file, or a file with a macOS `uchg` or `uappnd` flag (macOS or Linux) | The save says the file is read-only or locked. |
| A file name that breaks the Win32 name rules (every OS) | The Win32 name rules apply on every OS. So a Linux file named `a?b.txt` shows in the folder tree but cannot be saved. |
| A code file name part over 255 UTF-8 bytes (macOS or Linux) | It is refused. |
| Hooks (macOS or Linux) | Hooks run as Git runs them. |

### Folders, previews and the picker

| Situation | What to expect |
|---|---|
| Removing a project with work still in progress | Stop its previews, checks and terminals and remove its worktrees before you remove the project. |
| Turning off **Share with vault chats** on a project's **Settings** tab while a chat is using it | The open chat keeps the projects it started with until its process stops. The change applies to chats started afterwards. A chat it handed work to loses the project when its next reply starts. |
| The folder picker (**Browse…**) is left open | On Windows it has no timeout, so closing VIKI Agent waits until the picker closes. Off Windows, the picker program is stopped after 600 seconds. |

### Worktrees and cleanup

| Situation | What to expect |
|---|---|
| Inspecting a chat's worktree in the right sidebar's **Files** tab | The tab browses the chat's project folder, not its worktree, so the worktree's files can differ. Its changes are on the worktree's page in **Projects**. |
| Restoring an archived worktree | A restored file comes back with the line endings a checkout writes. So a file whose endings differed from that comes back converted. |
| A worktree archive made by another copy of VIKI Agent | If the copies use separate data folders, this copy can remove the archive during cleanup once it is 90 days old. |
| `git push --mirror` on a trusted project | It also sends `refs/viki/archive/*`, worktree cleanup's archive refs, to the remote. |
| An editor or dev server has an idle worktree's folder open | Watching the folder for changes does not keep it from cleanup. Only a process whose working folder or an open file is inside the worktree does. |
| Worktree cleanup can't tell whether a program is using an idle worktree | It keeps the worktree, and the **Worktrees** tab says "A program has a file or folder open inside it." |
| A worktree whose open-program check cannot finish (macOS) | VIKI keeps it when its folder or the system's open-file query cannot be read. |
| A Bot's main chat, task thread, Bot thread or routine run | It gets no worktree. Starting a code card on Kanban creates one, whether you choose **Start** or the card starts automatically. A chat that already had its own worktree keeps it. |
| A card's **Start** | It takes longer while the worktree is made. It waits up to 10 seconds for VIKI Agent's other work in that folder. VIKI Agent keeps at most 32 worktrees, so a 33rd worktree is refused until you remove one in the **Worktrees** tab. |
| Git settings of a folder that has had a Bot worktree change | Any change does it. This includes an ordinary `git push -u`, a branch that sets upstream tracking, a changed remote or `git config` for your name or e-mail, run by you or by Claude Code in the worktree. VIKI Agent's own Git actions on that folder and its worktrees refuse until you undo the change or select **Confirm the current settings** in the **Worktrees** tab. The check goes on after the last Bot worktree is removed, until you remove the folder from the list. See [Bot worktrees](security.md#bot-worktrees) for the limits that remain. |
| Git identity after a project has had a Bot worktree | Opening the trust or policy page keeps the saved root commits and Git directory. VIKI Agent skips the Git commands that would refresh them because the worktree shares the project's Git settings. |
| A Bot runs a PowerShell command that starts with a cast or an array expression | The push guard also refuses some ordinary expressions, including `[void]$list.Add('x')`, `[string[]]$names = 'a','b'` and `@(1,2)[0]`. The refusal explains what to change. |
| A Bot whose project's hooks folder holds a subfolder or a hard-linked file (the layout of husky 5 to 8) | A card's **Start** in that project makes no worktree and answers "VIKI Agent can't read this folder's Git settings safely." Change the hooks layout. |
| A released Bot worktree cleanup can't handle safely | It stays on disk, marked **Released** in the **Worktrees** tab, and counts toward the 32-worktree limit until you remove it. This happens, for example, with a submodule, a switched branch, a merge in progress, or a changed file under a Git filter other than Git LFS. See [Worktree cleanup](using-the-app.md#worktree-cleanup) to remove one. |
| A Bot worktree in a folder whose Git filter rewrites files on checkout (not Git LFS) | The project page can list unchanged files as changed, and **Remove** then reports changes. Running `git status` in the worktree yourself clears it. |
| Restoring an archived Bot worktree that holds Git LFS files | A file whose object is not in the repository's own LFS store comes back as its pointer file. Nothing is downloaded. |
| Commit in a Bot worktree when commits are signed by a program named by a relative path | VIKI Agent does not start that program there, so Commit is refused. |
| A worktree not made by VIKI Agent | Cleanup sweeps only the worktrees VIKI made in its own area. Worktrees made outside VIKI Agent are listed under **Worktrees made outside VIKI Agent**; an adopted one is never cleaned up by itself. |
| **Update from base** in a worktree | It only merges, never rebases, and it needs a clean tracked tree. When the fetch is offline, it merges the last fetched copy of the base. |
| The proven-merged check on an older Git | It needs Git 2.38 or later. With an older Git, the same-content check (as after a squash merge) reads "not proven"; the other checks still apply. |
| A worktree that only its pull request could prove merged, with `gh` missing or signed out | Cleanup archives it and never removes it. |
| **Reclaim build output…** on Windows | A folder that a program holds files in can't be moved out of the worktree, so it is left whole and counted as left. |
| A project removed from the list and added again | VIKI Agent treats it as a new project. Its earlier chats stay readable but can't continue, and worktrees archived before can't be restored in the app. An archive is deleted 30 days after it was made once the project has a worktree again; until then `git show-ref` lists it. |
| A worktree recorded from before VIKI Agent's data folder last moved | Restoring it from the **Worktrees** tab is refused, since its folder no longer sits in the current data area. Restore it with Git by hand. |

## Terminals

These rows cover the coding agents you can run in a terminal and the state mark that tracks them.

| Situation | What to expect |
|---|---|
| Ctrl+Z in a terminal tab running a coding agent (macOS or Linux) | VIKI Agent's launch script resumes the agent in the foreground at once, so Ctrl+Z does not suspend it. A Shell tab, and a tab once its agent has ended, keep your shell's own job control, where Ctrl+Z suspends a program as usual. |
| A coding agent that reports no status of its own (no title and no status report) | The state mark is a guess from output arriving shortly after you type. It can read **Working** again once the agent prints more with no new input from you, and a second **Finished** notice can follow. As of 2026-11, this showed up with OpenCode; Hermes Agent reported no status at all. |
| Claude Code's state mark on Windows | It comes from Claude Code's own window title rather than a status report. Windows' console host does not pass VIKI Agent's reply to Claude Code's own status check back to it. |
| Terminals on macOS | This repository's automated checks run on Windows and, in Docker, on Linux; macOS is untested. |
| An agent only your shell's startup files add to PATH, such as one from a version manager (macOS or Linux), with VIKI Agent opened from Finder, the Dock or a desktop menu | It shows under **More agents** as not installed. VIKI Agent does not run your shell, so that folder is missing from the PATH it searches. Start **Shell** instead and type the agent's command there, where your login shell's own PATH applies. |
| The same terminal open in two windows at once | Each window runs its own full terminal display over that terminal's complete output. So a status or position query the running program sends can get answered twice. |
| Typing or pasting a large amount of text into a terminal whose program has stopped reading its input | Once 1 MiB is queued and not yet delivered, more input is dropped with no warning. A large paste delivers the part that fit and loses the rest. |

## VIKI's launcher and Decision

These rows cover the chats, runs, drafts and items VIKI starts or offers on its own. The
[Decision guide](decision-engine.md) explains each setting these rows name.

### What VIKI starts on its own

| Situation | What to expect |
|---|---|
| Letting VIKI prepare drafts, start chats or start Bots | Under Decision, VIKI starts a Bot only through its own enabled, tested routine, under **Start Bots' work**. Outside Decision, the [card starter](security.md#the-card-starter) can run two cards at once, with Decision off too. A vault card waits for your first **Start**, even if a chat or a Bot wrote it. A run from a routine you turned on, or from Decision, counts as that Start. Automatic code card starts require **Bots work on their own** in a trusted project. Ops, [Verifier and fixes](security.md#the-verifier-launcher) need that first Start too unless the card has a project worktree to use. Verifier can send failed work back to its author. Apart from the notice of a Bot whose delivery you turned on, VIKI does not message other chats or people or send to your phone. |
| Right after VIKI Agent starts | VIKI starts no chat, Bot run or inbox suggestion run of its own until Claude Code first reports your plan use. This applies whatever **Pause automatic starts at Claude plan usage** says. Your own starts and saved checks are not held. |
| After **Stop all** | VIKI starts no chat or Bot run of its own for one check interval. What still waits starts at the check after that. |
| A chat VIKI started that finished without your answer | VIKI closes it once it finishes, fails or reaches its time limit while you have answered none of its cards. It closes even while you are looking at it. Select it in your session list to reopen it from its transcript. |
| Stopping a chat VIKI started | VIKI does not start work for that item again on its own, even after the item changes. A task with a new due date is a new item. |
| **Delete all decision history** after marking items **Not useful** | Those items can come back, and VIKI may start their work again. A kind you turned off with **Stop these** stays off. |
| A second look or a project plan still open when you use **Delete all decision history** | If VIKI Agent closes before it ends, the next start lists it as a finished chat VIKI started. |
| Deleting a suggestion you marked **Not useful** | It can come back as a new suggestion, and VIKI may start its work again. |
| Deleting suggestions during the day | They leave today's message draft, saved check and inbox suggestion counts, so more may come that day. |
| Chats VIKI started | **Data** cannot delete them. Their transcripts stay in Claude Code. |

After **Delete all decision history** during a day, what VIKI already started or raised that day counts
like this:

| Started or raised that day | What changes |
|---|---|
| Chats for **Look on my behalf** | They count toward **Daily limit: drafts** instead of **Daily limit: looks VIKI starts**, until the next day. |
| Chats for **Take a second look at my work** | They count toward **Daily limit: drafts** instead of **Daily limit: second looks VIKI starts**, until the next day. |
| Chats for **Plan next steps for my projects** | They count toward **Daily limit: drafts** instead of **Daily limit: project plans VIKI starts**, until the next day. |
| Message drafts | Their counts are freed from **Daily limit: message drafts**. |
| New commits for **Run my saved checks** | Their counts are freed from **Daily limit: new commits VIKI checks**. |
| Inbox states | Their counts are freed from **Daily limit: inbox suggestion items**. |

### Decisions and the Decision model

| Situation | What to expect |
|---|---|
| A decision note whose file name does not say what was decided, such as `adr-014.md` | The Decision model sees only the file name, even when the note has a `title`, so no item names that decision. Name the note after the decision itself. |
| More than eight accepted decisions | A request carries eight: those of the item's own project first, then the newest. An older one from another project can be missed. |
| A card that goes against a decision | Its item says so, but **Start Bots' work** and Kanban start the card as before. Only a due task waits for you. |
| A task or card that only shares a word with a decision | The Decision model can name the wrong decision. The item stays in the list, and you can still start its work. |

### Bots and Kanban

| Situation | What to expect |
|---|---|
| A saved Bot thread reopens with no reply | Native history can show the same records after an empty reply or after reply records were removed. Open its Bot chat to inspect the available history before continuing. |
| A Bot is removed or Bots are reset while the app window is open | The Bot's chats show in the ordinary chat list again after the window reloads. |
| A Bot task thread beyond the newest 50 | It opens with its Bot's header when the chat's saved Bot identity names that Bot. In a vault whose policy is not **Ordinary** it still opens as a profile chat, and for a Bot with more than 50 threads a routine run's chat opens with the header reading **Task thread**. |
| A Bot pins a model connection and the connection is removed or unreadable | Its Claude Code chats that use the connection refuse to start. Routine runs use the native default. Codex Bot chats use their own model settings. |
| A Codex Bot reports that MCP servers must be off | Codex reported a server for the Bot's thread. Review VIKI's Codex profile settings or [choose Claude Code for a new Bot chat](bots.md#choose-an-agent-for-a-bot). |
| A Codex Bot or worker reports a problem with Codex rules | Check the folder named in the message. A rules file or a folder VIKI Agent cannot check prevents the chat from starting. Work handed to Codex says only **Codex did not take the task**. Start a Codex Bot to see the message with the folder. Review the rules with whoever manages the folder. |
| Cards in a vault synced from another computer | The card starter remembers your approval for a path in this vault on this computer. A new card synced to a path you already approved keeps that approval. A card at a new path needs its own **Start**. Decision uses file times to pick a seat's routine. A sync can change whether it offers the routine or starts one on a card. |
| A `todo` card synced in with a file time before a Bot's last run | Decision can miss the card when deciding whether to start or offer the seat's routine. Edit the card again or choose **Start** on Kanban. |
| Stopping a Bot run VIKI started | With **Start Bots' work** set to **Allowed**, VIKI starts that seat again on its own only once you add or change one of its `todo` cards. **Run now** and the routine's own times still run it. The Verifier launcher is a separate path: it can also start that seat's Bot again, with a failed review sent back to it (see [A team using Kanban](bots.md#a-team-using-kanban)). |
| A Bot session in the vault read web or MCP content and you have not cleared it, while the vault holds Kanban's Verifier seat | Each check or send-back the Verifier launcher starts is marked the same way, even though it read nothing itself. It also adds its own entry under the Verifier's or the reviewed seat's **Sessions with writing restrictions**. The vault keeps starting marked runs until every listed session there is cleared. |
| A team with thousands of Bot runs and chats VIKI started | A `todo` card older than the newest 5,000 of them counts as possibly a Bot's. A card a Bot wrote during its run counts the same way. |
| A card whose `title:` text has a comma, colon or quote, or whose tags are listed on the lines below `tags:` | VIKI reads only simple front matter, so such a card can be left unread. VIKI does not count an unread card, and a routine set to **Only when a card is waiting** runs its time as usual. Put the title in the card's `# ` heading and keep `tags:` on one line, as `/kanban` and the card template do. |
| Cards kept in a folder other than `kanban/` | They don't show or count until you move them into `kanban/`, or ask a chat in that vault to. |
| **Core team** says "This vault has no Kanban skill" | A vault can lack `.claude/skills/kanban/`, or hold its card skill under another name. Copy `.claude/skills/kanban/` from a new Start with VIKI vault, as the Help topic's "Add Kanban to a vault you already have" describes, then reopen the Bots page. |
| **Never send** folder rules and cards in `kanban/` | A folder rule covers a card only if it names `kanban/`. |
| A bookmark to a card you moved | It shows as missing. |
| A routine added, edited or turned on while the computer's clock was ahead | It starts at that later time, also after the clock is right again. Archive the routine and add it again. |
| A note moved or synced into a folder a routine waits on | A routine set to **Only when a note changed** goes by each note's file time. A move or a sync can keep that time older than the routine's last run, so the routine's next time can be skipped. Edit the note, or use **Run now**. |
| A Bot that writes a new finished card each run, without moving the `todo` card it was started for | VIKI counts as progress any of a Bot's cards that is not `todo` and changed during its run. So the Bot can be started again, up to **Daily limit: Bot runs VIKI starts**. |

### Vault, chats and bridges

| Situation | What to expect |
|---|---|
| A memory whose cited note was only rewritten | VIKI compares a cited note's change time with when you approved the memory. So a sync or tool that rewrites the file unchanged lists the memory too. |
| A Bot's memory kept in VIKI Agent's data folder | It is not part of vault backups. After a vault's policy changes, the Bot's earlier memory folder is not used. |
| A message VIKI lists as possibly not arrived | The item stays after you check the chat. Mark it **Not useful** to clear it. |
| An MCP server item after you turned the server off | VIKI reads the chat's last context reading, which updates when that chat finishes a reply. So the item stays until the chat's next reply. |

### Looks at projects

| Situation | What to expect |
|---|---|
| A project whose uncommitted changes you keep on purpose | VIKI looks at each state of those changes once. Set **Look on my behalf** to **Ask first** or **Off** to stop these chats. |
| A project with only new, untracked files | VIKI checks changes to files Git already tracks, so such a folder gets no look. |
| A project selection stored by an earlier version | VIKI Agent starts with Chat only. **Look on my behalf** checks projects only while a vault is the active one. |
| A project's look item that closes and comes back | VIKI lists a project only from a check in the last half hour that found its changes idle for a day. It checks one folder at a time. So an item can close until that folder's next check. This can happen after VIKI Agent starts, after a failed check, or with more trusted folders than checks in half an hour. |
| A project that uses Git LFS or another Git filter | VIKI's check runs `git status` there, as **Projects** does. So the folder's own Git filters run and may update their cache under `.git`. In a Bot worktree, only Git LFS's own commands run. |
| A trusted project whose `.claude` settings or `.mcp.json` change after you trusted it | Chats there, VIKI's looks included, run the new hooks and servers without asking again. Set **Look on my behalf** to **Ask first** to start every look yourself. |

### Second looks and project plans

| Situation | What to expect |
|---|---|
| A long task in a chat you are not looking at | VIKI takes a second look only at the chat open in front of you, when its last reply finishes. |
| A reply that changed files that are not notes, or changed notes with shell commands | A second look starts only when the reply edited notes in the vault with Claude Code's edit tools. |
| A chat in a project, an agent's chat or a Bot's run | These get no second look. |
| A long or corrected chat | Each later reply that edits notes can get its own second look, up to **Daily limit: second looks VIKI starts**. Set **Take a second look at my work** to **Ask first** or **Off** to stop them. |
| A second look with **Never send** folders | Its message leaves out the notes under a held folder. No second look starts when every note it would name is held, though its item can still show. |
| A second look in a vault kept in Git | The chat reads `git status` and `git diff`, which can show changes under a held folder. |
| A second look with a **Never send** tag | VIKI reads each note the reply edited. Its message leaves out a note with a held tag, in its properties or its text, and a note VIKI can't read. No second look starts when no note is left. |
| A **Never send** list saved by an older version | It can hold a tag VIKI can't use, such as `#work.team` or `#1984`. VIKI then sends nothing to the Decision model until you remove or replace the marked entries and select **Save the list**. |
| A second look or a project plan you leave unanswered | Its chat stays open until you answer the plan or select **Stop**. While it is open, VIKI starts no other chat of its own. Your own start can still use the second place. |
| A second look or a project plan that keeps failing | Each failed start shows a **Report** that notifies you, up to that kind's daily limit. Set its grant to **Ask first** or **Off** to stop them. |
| Stopping second looks or project plans | **Learning** counts a stopped one as started only, not as turned down. So stopping them does not pause that kind. Set its grant to **Ask first** or **Off**. |
| Changing the mode of a second look or a project plan yourself | VIKI counts a plan as approved when its chat leaves plan mode after you answer it. So a mode you pick by hand there counts too. |
| Closing VIKI Agent's window while a second look or a project plan waits | VIKI Agent answers that plan with **Keep planning** as the chat closes. **Learning** can count that second look or project plan as turned down. |
| An overdue task while **Prepare drafts** and **Plan next steps for my projects** are both on | One overdue task can get a chat that plans its work and another that checks whether it is done. |
| A vault VIKI cannot list in full, such as one with more than 5,000 notes | VIKI cannot tell when a project last changed, so it starts no plan for a stalled project there. |
| More than 24 active projects | VIKI reads the 24 active projects whose overview note changed most recently. So an older stalled project may get no plan. |
| Overdue tasks in more than three projects | VIKI looks at the three most overdue tasks it finds, so it checks at most three projects' tasks at a time. The others come up once those tasks are ticked or given new dates. |
| A **Never send** tag on a project note | A tag in the project overview holds back the offer to plan that project. A tag on a different note can escape that check if VIKI does not list the note. A plan chat can read notes in the project. To hold back the whole project, add its folder to **Never send**. |
| Several stalled projects or sets of overdue tasks at once | VIKI starts one chat of its own at a time, in any vault. The next comes at a later check, once you answer or stop the first. |

### Message drafts

| Situation | What to expect |
|---|---|
| A chat that is not open in front of you, or not your own | VIKI offers message drafts only for the chat you have open, while a vault whose policy is **Ordinary** or **Protected** is active. It offers none for VIKI's chat, a chat VIKI started, a routine run, a Bot's or an agent's chat, or a chat in a project. |
| **Prepare drafts** set to **Off** | VIKI then offers no message drafts either. |
| A message draft you select but do not send | **Learning** counts a message draft as used once you select its button, sent or not. |
| A message draft VIKI decides not to show you | It still counts toward **Daily limit: message drafts** that day. |
| A chat Claude Code compacts on its own | VIKI offers a handoff once Claude Code reports the chat 70% full or more at the end of a reply. A chat compacted before that gets none. |
| A literature-note draft you send | It asks Claude Code to write a note for each page in the vault you have open, a protected vault included, under your own permission prompts. It also asks Claude Code to show you each note and wait for your go-ahead first, but VIKI itself holds no write back. |
| A literature-note draft, under a permission mode that accepts edits | No prompt stops a write. |

### Saved checks

> [!WARNING]
> With **Run my saved checks** set to **Allowed**, VIKI runs every saved check you have run in a
> trusted folder when the folder moves to a new commit. If a saved check changes anything outside
> its folder, such as a deploy, keep that command out of saved checks, or keep the grant on
> **Ask first**.

| Situation | What to expect |
|---|---|
| Preview commands on macOS and Linux | Previews run on Windows only. Checks and the terminal are available on all three OSes. |
| Saved checks in a worktree | **Run my saved checks** looks only at a trusted folder's own checkout, not its worktrees. |
| A new commit that changes a folder's own scripts, such as after a pull | With **Run my saved checks** set to **Allowed**, a saved check runs those changed scripts without asking. Keep the grant on **Ask first** to look first. |
| A check that makes a commit or moves the branch | Each commit it makes is a new commit for **Run my saved checks**. So VIKI can run the checks again, up to **Daily limit: new commits VIKI checks** a day. |
| The output of a check VIKI ran in a project with no worktree | Only a worktree's page has the **Checks** tab. Make a worktree of the project, open its page, then set **Run in** to **This folder**. |
| A check run VIKI started, in the **Checks** tab | It looks like a run you started. Only its item in VIKI's launcher tells them apart. **Stop** there or **Stop all** cancels it while VIKI Agent stays open. |
| A saved-check item after **Stop** or **Stop all**, under **Allowed** | The item can keep saying VIKI can run the checks, though VIKI starts none on that commit while VIKI Agent stays open. Run them from the **Checks** tab, or set **Run my saved checks** to **Ask first** for **Run checks**. |
| A commit VIKI had not begun to check before **Stop** or **Stop all**, under **Allowed** | It can still start later. |
| **Run checks** says the checks are already running | It says so whenever none of the checks could start, also when one cannot start at all. The **Checks** tab shows why. |
| A saved-check item that still says its checks are running | VIKI looks at one folder each time it checks, and at each folder at most every five minutes. So the item can trail the **Checks** tab by five minutes or more. With many folders, or when VIKI checks less often, it can trail by about one check's interval for each folder. |
| A saved check you run many more times, such as in a worktree | VIKI judges a commit by each check's most recent kept runs. So after many later runs of the same check, it can offer or run that check again on a commit it already checked. |

### Inbox suggestions

| Situation | What to expect |
|---|---|
| An inbox suggestion run VIKI started | It is the run **Ask VIKI to suggest** starts. It sends your captures' names and opening text to Claude without a click, and denies any permission it asks for. Set **Suggest destinations for my inbox** to **Ask first** to start it yourself, or to **Off**. |
| A suggestion run VIKI starts | It shows no **Started by VIKI** chip. **Stop** and **Stop all** do not reach it. It reads only and ends by itself within five minutes. |
| A suggestion run going when VIKI Agent closes | After the restart it shows as failed. VIKI does not run the suggestions again for that inbox until a capture is added or changed. **Ask VIKI to suggest** in the triage runs them again. |
| **Suggest destinations** just after the inbox changed | When a capture was added, changed or filed since VIKI last checked, the run sends nothing. The launcher says VIKI couldn't ask for those suggestions. The next check raises the new inbox, or use **Ask VIKI to suggest** in the triage. |
| A capture moved or synced into `00-inbox/` | When its file time is older than VIKI's last suggestion run, VIKI raises no inbox suggestion item for it until a capture gets a newer change. **Ask VIKI to suggest** in the triage runs it. |
| A capture added while VIKI suggests | The item for the earlier inbox closes. VIKI raises the new inbox ten minutes after its newest capture changed. It comes as a new state that counts toward **Daily limit: inbox suggestion items**. |
| A capture a suggestion run left without a destination | VIKI does not run the suggestions again for it until a capture in `00-inbox/` is added or changed. **Ask VIKI to suggest** in the triage runs them again. |
| An inbox suggestion item that still says VIKI is suggesting | VIKI sees that the run ended at its next check. So the item can trail **Triage inbox** by one check. |
| Any tag, a folder over a capture in `00-inbox/`, or a folder in `10-projects/` on **Never send** | VIKI raises no inbox suggestion item and starts no run. **Ask VIKI to suggest** in the triage still runs it. |
| Triaging from the inbox tile or the Vault overview | **Learning** counts an inbox suggestion item as used only when you select its own **Triage inbox** or **Suggest destinations**, or **Useful**. An item you leave unanswered counts toward neither. |

## Messaging

Messaging supports optional Mattermost, Slack and Discord bridges.

| Situation | What to expect |
|---|---|
| Choosing a messaging provider | Other messaging providers are unavailable. Other server or team versions, mobile apps, Mattermost reactions, typing and the edited status reply, and installing the Discord app are untested. |
| A messaging connection stops or requests renewal | The bot says why in its chat when it can. After cleanup and any cooldown, turn it on again with the switch beside its status in Messaging. If the card says to restart VIKI Agent, restart it before connecting again. The bridge does not reconnect automatically or replay offline messages. |
| Editing or deleting a Mattermost message right after sending it | Before the bot has read the message back from Mattermost, this can stop the bot. The bot then says why in the chat. Send a new message instead of editing. |
| Bot routine notices through Slack or Discord | Named Bot routine notices are Mattermost-only, with their separate consent for each launch. |

## Voice

Voice is optional, and it is less tested outside Windows: dictation and hands-free are untested on
macOS, with no Mac to test them on. Test your microphone and installed voice before depending on
it.

| Situation | What to expect |
|---|---|
| Optional voice on a new machine | Dictation may take longer on first start, especially when a GPU driver builds its cache. |
| Dictation with the larger model on a computer without a GPU | It shows no words while you speak. The recognized text appears once you stop. |
| Linux: hands-free or the voice preview in **Settings** finds no voice | System voices need speech-dispatcher and an output module, such as espeak-ng, installed. The voice list can also arrive after VIKI Agent checks it, so the first press may find none; a second press may then find it. |
| Choosing Natural voices as the speech engine | Natural voices need Windows x64, an NVIDIA graphics card with 4 GB of memory and driver 570.65 or later. |
| Natural voices for Japanese, Korean, German or Russian | Kokoro does not read them. Qwen3 or the system voice does. |
| Natural voices through Qwen3 on a laptop graphics card | Speech can take several times longer than it plays. **Settings › Chat** shows the speed measured on this PC. It warns when hands-free answers will come from the system voice. |
| Reading aloud or hands-free speaks through a Voicebox voice | Speech starts only once Voicebox has made the first sentence. The first reading after Voicebox itself starts also waits for it to load its model. Choose a smaller model size in **Settings › Chat** if it starts too late. |
| Reading aloud or hands-free speaks through a natural voice | The first reading after natural voices start waits for the voice server to start and load its model. |
| Hands-free speaks through a natural or Voicebox voice | When no audio arrives 15 seconds after the reply ends and a system voice speaks the reply's language, the system voice reads that answer. The hands-free strip says so. |
| The window is covered or minimized during hands-free | The answer is still read, then hands-free ends instead of reopening the microphone. Covering the window while hands-free is listening ends it at once. |
| The audio device changes while hands-free speaks | The answer keeps playing on the new default device. The voice preview in **Settings** stops instead. |
| A card opens while **Speak while VIKI writes** is reading the final answer | The card stops the early speech. When the turn ends, the answer is read again from its start, so its first sentences can repeat. |

## VIKI Agent's own window and installers

These rows cover VIKI Agent's own window and installing an unsigned build.

| Situation | What to expect |
|---|---|
| Opening a code preview from VIKI Agent's own window | Code previews open in Edge, Chrome or Chromium. Without one of those installed, Preview reports that the browser is missing. |
| Starting VIKI Agent when another copy is running | A second launch asks the running copy to open a window. If that copy is an older version, quit it before starting the new one. |
| Running on macOS | The full test suites run on Windows and Linux. The release workflow starts the compiled app on macOS for a smoke test. We have not tested installing the disk image on a Mac. |
| A window stops drawing and shows **Try again** and **Reload window** | Select **Try again** first, which keeps unsaved code edits. If that fails, reload to open the app again. Chats and their saved drafts remain available. The text of a new chat you haven't started is lost, as it is when you close its **Draft** tab. A change that had yet to finish saving can be lost. |
| Spellcheck in VIKI Agent's own window | Spellcheck works only on macOS, using the system verifier. Windows and Linux show no corrections there. |
| Opening VIKI Agent's own window on desktop Linux | Electron's sandbox needs its helper binary owned by root at mode 4755. After `npm --prefix desktop ci`, run once: `sudo chown root:root desktop/node_modules/electron/dist/chrome-sandbox` and `sudo chmod 4755 desktop/node_modules/electron/dist/chrome-sandbox`. |
| Installing an unsigned build on Windows | SmartScreen shows **More info**, then **Run anyway**. |
| Installing an unsigned build on macOS | Open System Settings › Privacy & Security and choose **Open Anyway**. macOS asks for keychain access again after each new unsigned build. |

See [Using VIKI Agent](using-the-app.md) for the affected controls and
[Security](security.md) for the task and permission boundaries.
