# What's new

## VIKI Agent 0.2.0

Bots that learn only what you approve, a Vault and Kanban that are easier to read, and more chats at once.

- **Every seat's card starts.** A Kanban card with no `project/<slug>` tag gets **Start** and **Resume** like a code card and is worked in the vault, with no worktree. With **Settings › Vault › Bots work on their own** on (off by default), such a card starts by itself, at most 2 automatic cards at once, and its chats run in auto mode.
- **Finished cards let go of their worktree in a protected vault.** A card its Bot sets to Done or Cancelled releases its worktree about 15 seconds later instead of at the next app start, and a Bot's Home offers **Resume** for a stopped card there too.
- **Quieter in the background.** VIKI Agent does less work between replies, and while its window is hidden its panels stop refreshing until you come back.
- **Smoother with many chats.** Several chats writing at once use less of your computer, so the window stays responsive while their answers stream in.
- **VIKI sees your code work.** What VIKI sees adds worktrees left uncommitted or behind, cards that ask you something, terminals waiting for input and nearly full plan windows; turn on **Pull requests** to add failed checks and changes requested.
- **What VIKI sees.** The Decision page lists the chats that wait on you, failed, stalled, finished unopened or are nearly full, with the cards, checks and tasks that need you, each with an Open link.
- **A more finished window.** Every fold opens with the same chevron, buttons answer hover and a press, **Back** starts on the page title's edge, the right sidebar's labels and rows share one edge, empty lines and counts read the same way everywhere, and text cut short shows in full when you hover it.
- **Agents show who they are.** The terminal menu beside **New session**, each agent's terminal
tab, **Live now** and search show each coding agent's own icon, and a chat's tab leads with VIKI's
mark; hover the tab, or open its **Home**, to see the model it runs on. README lists the 19
supported agents.
- **Why a Bot can't start.** A card says why it won't start, from the server's own check; a Bot whose profile pins a model Claude Code no longer lists is flagged, and **Settings › Bots** switches it to the closest listed model in one click. A start whose chat can't open no longer counts as the card's start.
- **Bots start cards in a protected vault.** **Start**, **Resume** and a card starting by itself work in a protected vault as in an ordinary one, and a card one Bot hands to another in a Bot thread still starts by itself. A refused **Resume** says why.
- **Bots work in every project.** A code card starts with its owner seat's Bot in the project its `project/<slug>` tag names, and **Bot settings** no longer has a **Project** control.
- **Chats keep their project.** A vault chat that makes a worktree with `viki-agent worktree new` shows it in the right sidebar and in its header: **Work** shows the worktree with its pull request and branch, and **Files** shows its project.
- **Lessons need real scores.** A Bot's lesson rests after five helpful or harmful scores with more harmful than helpful, or after 60 days unused, and is offered as a skill at ten uses, three more helpful than harmful, from two conversations. After the upgrade a lesson nobody scored is recalled again until it has enough scores (or goes unused for 60 days), and an existing lesson needs helpful scores from two new conversations before it is offered as a skill.
- **The team keeps your words.** Chief quotes your request on the card under `## Request`, and each Bot in a shared thread sees your newest message and, when it differs, your first.
- **A stricter Checker.** Checker reads the request and Done when first and re-runs a test or build command a Done when item names in a code copy. When a Bot has already met an item Checker failed, it answers with proof under that item and one question to you instead of changing anything.
- **Ops and Desk at Medium.** New Ops and Desk profiles start at Medium effort; a saved profile keeps its effort, which you set in **Edit profile**.
- **Why a card doesn't start.** A Kanban card that can't start because of its tag or its Bot says what is missing, with **Open Bots** when no Bot works its seat; and **Settings › Bots** shows the three settings that let a card start by itself.
- **Worker chats.** VIKI can start up to 3 worker chats in worktrees it made; Settings › Chat › **Worker chats** sets their mode.
- **A Bot's Home shows more.** A Bot's Home shows the plan's 5-hour use (or **Paused until** a time) and the next run, the lessons waiting for you, where each card works and how closed cards ended.
- **A chat's Home shows its status, an outline of your prompts and the background commands Claude Code reports.** The commands show in a chat that is not a Bot's or a thread's.
- **A fuller Work tab.** In a worktree chat, the right sidebar's **Work** tab shows the pull request with its checks, the **Changes** against the base and the **Commits** ahead of it, and its name carries a mark while the worktree needs you; it ends with **Branches · {project}**, the project's worktrees as a branch tree. In a vault chat it lists the notes changed since the last commit and the projects shared with the chat.
- **A checked card publishes by itself.** In a project switched to **Bots work on their own**, a code card the Checker passed pushes the checked commit and opens its draft pull request without asking you, once per check, and shows "Draft PR opened by itself"; services connected to the repository, such as preview deploys, can run on it, and a public repository makes the work public. After an app restart, or when a hold applies, the card waits for your **Publish**. **Merge #n** on the card's worktree page now finishes the card too; a merge made on GitHub shows "Merged — Approve to finish".
- **Bots work on their own.** A project switch lets a To do code card start by itself while a window is open, at most 2 at once (a stopped card waits for your **Start**), and lets Claude Code's auto mode decide most commands of a code card's Bots instead of you; a push guard refuses their pushes and GitHub changes in the spellings it recognises, so protect important branches on GitHub too. **Needs you** also shows a card whose chat waits for you.
- **Start a code card on Kanban.** Engineer and Checker share one worktree, and you publish its draft pull request from the card.
- **Pull requests from Projects.** Worktrees open draft pull requests, mark them ready and merge them from the window, then clean up.
- **Git health in Projects.** Projects show changes, ahead and behind on every worktree. Update from base, Pull, Push and Abort merge work from the worktree page.
- **Storage.** See how much space each worktree takes, set a budget, and reclaim build output from idle worktrees.
- **Projects** replaces the earlier page for code: every worktree with its stage and one next step.
- Settings › Vault keeps your vault; trust, sharing and the Claude account for a project live on its page. **Also in** on **New worktree** makes the same branch in other trusted projects.
- **One Explorer in Files.** The right sidebar's **Files** tab browses this chat's folder, the project, the vault or the Bot, with Git letters and marks for what the chat changed or read. A click previews a file as a tab and a double click keeps it, and a vault note opens as a tab with its title and body, with **Edit** to open it in **Vault**.
- **A Bot's files.** In a Bot's chat, the right sidebar's **Files** tab lists the files the Bot wrote across its chats under **Written by** the Bot, newest first.
- **Small fixes.** A Bot's **Files** list and **Search sessions** now include a chat whose reply is still running. The right sidebar's four tabs stay on one row when the sidebar is narrow, and a Bot's chat no longer shows a plain chat's **Home** for a moment while it opens. Scrolling up a chat with a mouse wheel or a touchpad now stays where you scroll, also while a reply is still arriving.
- **Bots learn only what you approve.** On a Bot's page, **Reflect now** and **Dream now** propose what the Bot should remember, with the evidence quoted. Nothing is kept until you **Apply** it. **Import earlier memory** offers a Bot's older memory files the same way.
- **Vault reader.** On **Knowledge**, **Sources**, **Maps** and **Everything else**, an opened note sits beside the list in a wide window. With no note open, **Knowledge**, **Sources** and **Maps** show the section at a glance.
- **Kanban answers.** **Needs you** lists the cards waiting for you, with one-click answers and 10 seconds to undo. In a vault VIKI Agent doesn't save to, your answer goes to the card's Bot as a message you see before it is sent.
- **Files open as tabs.** Files open as tabs beside your chats, with a preview tab, **Keep open** and `Ctrl`+`P` to find a file.
- **Shared threads open as tabs.** A shared Bot thread is a tab beside your chats: open it from the **Bots** section in the left sidebar, or start one with its **+** menu's **New shared thread**. The **Bot threads** screen and its icon are gone, and **Participants** now sit in the right sidebar's **Home** tab. The thread tab comes back after a restart, paused. A build older than this one that starts while a thread tab is saved opens with a single pane and then saves its own layout, so the saved tabs are forgotten.
- **Bot threads.** A working Bot shows one status line, and a finished Bot shows its message; **Open Bot chat** still shows every step.
- **More chats at once.** Up to 30 Claude Code sessions run at the same time, up from 8. Change it in **Settings › Chat › Sessions running at once**.
- **Answer first.** Decision's plans, Kanban cards and Bot messages lead with the answer, and the evidence folds under **Details**.
- **Bot usage.** **Usage** on the Bots page shows how many tokens your Bots used, by day, Bot, model and conversation, for the last 7, 30 or 90 days.
- **Ask a chat to change settings.** It can also add and test routines and create Bots; turning on a routine and safety-list changes wait for your Apply.
- **Starter updates.** A vault made with **Start with VIKI** can take newer starter files without losing your edits: see **Settings › Instructions and Persona**.
- **Right sidebar tabs.** The right sidebar now has **Home**, **Work**, **Connectors** and **Files** tabs, and a ring beside the model in the message box shows how full the chat's context window is. In a Bot's chat, **Connectors** follows that Bot's own MCP switches.
- **Bots in the left sidebar.** The **Bots** section lists your Bots; select one to open its main chat, or use its arrow to see its other chats. Chats that need you or are working come first. A Bot's chat shows the Bot's icon on its tab, and every chat tab shows its state mark. The **Bots** icon and the row of Bots in the right sidebar are gone: open the Bots page from **Manage Bots** under **Add or manage Bots**.
- **Icons in the left sidebar.** The areas of the app, such as **Chat**, **Kanban** and **Vault**, are a row of icons under **Search sessions**, so the list of chats gets more room. Hover an icon to read its name.
- **A Bot's Home.** With a Bot's chat open, the right sidebar's **Home** shows the Bot's Kanban cards by state, and you answer a card that needs you right there. Its routines are under **Automations**, and **Memory**, **Settings** and the Bot's other actions sit at the top, so the bar over the chat shows only the Bot. The **Kanban** icon shows how many cards wait for you.
- **Inbox suggestions** are kept when VIKI Agent restarts.
- **Worktrees go only when their work is proven merged.** A clean worktree is removed with its local branch when its commits are already in the main branch, a merge would change nothing there, or GitHub shows a merged pull request with the same last commit; one whose pull request is open is kept, and any other is archived for 30 days with its branch kept. The outside list shows **Merged as PR #n** or **Merged (git proof)**.
- **See and clean up worktrees made outside VIKI Agent.** The **Worktrees** tab lists them with a verdict; **Remove**, **Adopt**, **Forget** and **Move in** act on the ones you select. A row and the confirm say when a worktree holds git-ignored files, which a removal deletes and never archives.
- **New worktrees are ready to run.** A `.worktreeinclude` file copies your git-ignored local files into a new worktree, and a saved check ticked **Run in every new worktree** sets it up. The setup runs on its own only in a worktree you make in the window. A worktree a chat makes or restores gets its files at once, and its setup waits for your **Apply**. A worktree you restore in the window gets its files only; its setup is one click in **Checks**.
- **A worktree can name its Kanban card.** `viki-agent worktree new --card kanban/<card>.md` ties a chat's new worktree to one card of the open vault, and worktree lists show it as `card`. The card's `project/<slug>` tags, when it has any, must name the project; nothing is written to the card.
- **Projects shared with vault chats reach their worktrees.** Once VIKI Agent has made a project's folder in the work home, a new vault chat with that project shared gets the project folder too, so it reaches every worktree and scratch folder. You can share up to 3 projects, down from 7; a saved list of more than 3 reads as none shared, so turn on **Share with vault chats** again for up to three, on each project's Settings tab.
- **Live now replaces At a glance.** The left sidebar's **Live now** lists the chats, runs and terminals that need you or are working. A Kanban card a Bot is working also gets **Open chat**.
- **Terminals open as tabs.** Start one from the menu beside **New session**: **Shell** or an installed coding agent, in a worktree or a main checkout. The **Terminals** page is gone.
- **One MCP servers list per Bot.** **Bot settings** shows a switch for each server, and **Capabilities › Connectors** is gone.
- **Several Claude accounts.** Add accounts under **Settings › Chat › Claude accounts**, then pick one per vault, project, Bot or new chat.
- **Hands-free voice and dictation without a GPU.** Dictation and hands-free conversation also run on the CPU, on any supported system.
- **Start a worktree from a GitHub issue.** **New worktree from issue** on a project's **Issues** tab opens New worktree with the issue's text as the first message.
- **Fable 5.2.** The model menu shows what your Claude Code offers, and Claude Code 2.1.332 lists Fable 5.2.
- **A Bot works several tasks at once.** Set **Tasks at once per Bot** in **Settings › Chat**. A Bot's work no longer stalls silently.

## VIKI Agent 0.1.0

The first public release of VIKI Agent.

- **Your own Claude Code.** Every chat runs Claude Code with the instructions, skills, hooks and permissions it applies in that folder, and asks for your permission with **Allow once** and **Deny**.
- **Bring your own model.** Chats use the sign-in your Claude Code is set up with, such as your Claude plan, an API key or a cloud provider. To use another model, add a connection in **Settings › Providers**: a model or routing group from Magpie, or a direct connection, including a model server on this computer.
- **Vault.** Browse your notes in the Vault view and quote one into a chat. In an ordinary vault on a supported drive, you can save, rename, move, archive, delete and restore notes.
- **Decision.** Turn on **Proactive VIKI** to let VIKI suggest or start work within **What VIKI may do**. Several grants start as **Allowed**, so review them first.
- **Bots and Kanban.** Chief turns your request into Kanban cards, the specialists work them, and Checker checks finished work against its **Done when** items. Each Bot keeps its own memory and follows VIKI Agent's Bot rules instead of the vault's own instructions.
- **Setup.** **Help → Setup guide** shows what is set up and what is left.
