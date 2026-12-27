# What's new

## Unreleased

- **Agents hand work to each other.** Ask a Claude Code chat to have Codex do a part, or a new Codex chat to have Claude Code do one. It shows as a card with both logos, you answer the other agent's requests there, and the result comes back into the same reply, or by itself when that reply has ended. **Hand work to other agents** in Settings › Chat replaces **Worker permissions** and is **Ask** until you choose something else.
- **One chat, two agents.** Change between Claude Code and Codex as often as you like: it stays one chat with one row, a line shows where the agent changed, and the agent you go back to learns only what it missed. Work the chat handed over goes along.
- **A second look.** Ask a chat to have its change checked by the agent that did not write it, for example "Have Codex check my change". That agent reads a copy of the folder with the change as one diff, and can change nothing.
- **See who works for which chat.** A chat that was handed work stands under the chat that asked, in the left sidebar and beside the subagents on the right, with its agent's logo and its state. Type `@` in the message box to name an agent.
- **What needs you comes first.** The left sidebar lists your live work as **Needs you**, **Finished** and **Working**, the longest first, and each row says how long. Kanban cards, Bot threads, terminals and routines that wait for you are in the same list, and one number counts them all.
- **Answer in one place.** **Decide** opens the Decision page on what waits, the longest first. Answer a chat's question, plan or permission there and the next one opens; a double click or a held key never answers the next one, and a half-made answer stays while you look elsewhere. What VIKI suggests is listed under it, and the settings are on the page's second tab.
- **More tabs in view.** Chat tabs shrink again. With four or more, **All** at the end of the strip lists every tab and can close the ones with nothing new. **Pin** and **Rename…** are in each tab's menu.
- **Go to the longest wait.** Press `Ctrl`+`K`, then `Enter`. Before you type, the search lists your live chats in the same order.
- **Usage limits.** When Claude Code or Codex stops at its usage limit, the chat says when usage resets and offers one button to go on with the other agent. You still press **Send** yourself.
- **Manage from a chat.** Ask a chat to edit, pause or delete a routine, create or delete a Bot, or change a Bot's profile. Deleting and higher-risk changes wait for your Apply.
- **Faster chats.** In an open or new chat, your message appears as soon as you send it. Long chats open and scroll with less work, and large chats slow the rest of the app less.
- **Auto mode blocks.** When auto mode judges a chat's action unsafe, the blocked line now stays after you reopen the chat and says how to try again.
- **Large files and notes.** Read project text files over 1 MiB and vault notes over 2 MiB in pages. The last page opens first. Choose Older or Newer to move through the text.
- **Codex Bots.** VIKI Agent checks commands and file changes in Full access and Ask for approval. Choose Approve for me to let Codex review requests without these checks.
- **Chat replies.** Claude Code and Codex keep recent tool calls and open results in view between steps.
- **Chat activity.** Each step has its own icon and says what it did, and a long run of steps sums up in one sentence.
- **Worker chats.** Choose Claude Code or Codex for new workers in Settings › Chat › Worker chats.
- **Chat skills.** Choose a skill with `/` before your first message. Claude Code, Codex and local LLM chats all use `/<name>` in your draft.
- **Capabilities.** Search a running chat's skills and check its tools and plugins.
- **Vault activity.** Expand the notice to see which other Claude Code sessions have the folder open.
- **Decisions.** A vault made with **Start with VIKI** keeps each decision as a note, with the person's words, the reason and the options. Chats and Bots look there before they ask you. Vaults you already made get this as a starter update.
- **Weekly review.** Run `/weekly` with the updated starter skill to check for starter changes before deciding what to update.
- **Opening VIKI Agent.** White tiles move across the window while VIKI Agent loads. With reduced motion on, the logo stays still.
- **Saved actions.** When you keep accepting the same kind of idea, VIKI offers in Approvals to save it as an action; it runs silently for a week, then you turn it on in Decision, where you can mute or retire it.
- **Bot models.** Choose the model and thinking level for Claude Code or Codex in either Bot settings or Settings › Bots. Bot settings also shows more profiles on taller screens.
- **Bot tasks.** See the task title and the pull request number for a linked worktree in the chat header and task list.
- **Vault cards.** A Kanban card without a project tag waits for your first **Start** before Bots work on it by themselves. Routines you turned on, and Decision, still pick up waiting cards, and that run counts as the Start. Cards that already ran keep going.

- **Choose a chat model.** Settings › Providers separates Claude Code sign-in, Magpie routing and direct connections to local servers or cloud APIs.
- **Chat and settings.** Work in lines up with the message box. The app menu follows the sidebar, and changing settings pages brings the new page into view.
- **Usage.** Claude Code and Codex show weekly usage.
- **Navigation.** New icons distinguish the right sidebar tabs. The card guide is available in Help and has been removed from Bots settings.
- **Archived worktrees.** Check the branch and date in Projects before restoring a worktree and its saved changes.
- **Routines from a chat.** A chat can add, test and turn on a routine by itself, and scheduled routines run in protected vaults. Each one a chat adds shows with Pause and Remove.

- **Review Bot lessons together.** See proposed lessons and facts with their evidence on the Bots page. Apply one or use **Apply all** for the listed additions. Protected and read-only vaults keep new Bot records on this computer, outside the vault.

- **Codex permissions.** New chats start with Full access, even in protected and read-only vaults. Choose Ask for approval or Approve for me to use a sandbox. Set each agent’s default separately in Settings › Chat.
- **Switch agents.** Continue a conversation in the same trusted projects and worktrees. You can change agents while drafting your first message.
- **Follow up while Codex works.** Use Steer to send another instruction. If Codex cannot take it, the text stays in the message box.
- **Connectors.** Search Codex skills by name and description, see their source and check which servers have connected.
- **Worktree cleanup.** A worktree whose folder you deleted leaves the list a day after its last change, or three days for a branch you named, and its scratch folder stays. Cleanup leaves a folder alone when it is no longer that worktree.
- **Opus 5.6 and Sonnet 5.6.** The model menu shows what your Claude Code offers, and Claude Code 2.1.358 lists both.
- **Decisions that need you.** VIKI lists the decision notes that wait for your answer or are due a second look, and drafts a message to go through them with you.
- **Work that follows your decisions.** With the Decision model, a due task or a card names the accepted decision that settles it. When an item goes against one, VIKI says so and leaves the start of a due task to you.

- **Approval cards.** Claude Code shows the full web address, command options, skill arguments or workflow script when it asks for permission.
- **Never send.** A tag anywhere in a tasks file holds back every task in it, and a tag in a project overview holds back its goal and plan offer.
- **Bot requests.** If you answer on the desktop and in Slack, Discord or Mattermost at the same time, VIKI Agent keeps the first answer and the bot stays on.
- **Review.** Refresh updates the open diff, and the Push button names the remote.
- **Editing notes.** If another app changes your note, you can compare the version on disk with your draft.
- **Database upgrades.** VIKI Agent makes one backup per upgrade and finishes an interrupted upgrade on the next start.

- **Bot profiles.** Before you archive a profile, see which Bots use it and how many routines it affects.
- **New Bots.** A notice tells you when a chat adds a Bot.
- **Shared Bot threads.** Each vault can keep up to 20 shared threads.
- **Chats on a busy computer.** A chat that opens, its first message, the model, effort or mode you pick and work handed to another agent wait while VIKI Agent saves other changes, instead of failing.
- **Permission changes.** If you send while the mode changes, your message waits for the change and stays in the box if it fails.
- **Fork drafts.** Return to a fork to finish the first message you were writing, even after opening another chat.
- **Links in replies.** When the words on a link name a different site, the reply shows where the link goes.
- **Voice.** Start dictation again after cancelling, or press Esc to close the first hands-free notice.
- **Settings.** Reset keeps your safety choices, and you can compare them before importing other settings.

- **Removing worktrees.** Clean up asks first, explains what happens to ignored files and keeps worktrees with hidden edits or unfinished Git operations.
- **Project removal.** Stop a running preview, check or terminal before removing its project.
- **Archived copies.** Projects shows saved copies in local time and tells you when to make room for another archive.
- **Terminal tabs.** A hidden terminal reconnects when you return after a lost connection.
- **Long folder names.** Find and reopen chats in vaults and projects with long paths.
- **Vault setup.** Cancelling an interrupted setup keeps files you added or edited.
- **File changes.** If another app edits a note during a move, rename or deletion, VIKI Agent asks you to check the change.
- **Memory.** Corrections and retirements stay in effect when a sync brings back earlier text.
- **Decision.** A saved action starts one plan per item, and suggestions you have seen stay quiet when a chat finishes.
- **Window recovery.** If the window stops displaying your chats after an unexpected error, you can choose Reload window.

## VIKI Agent 0.2.0

Bots that learn only what you approve, a Vault and Kanban that are easier to read, and more chats at once.

- **Switch agents in a chat.** Choose Claude Code or Codex for your next message. VIKI keeps the tab and your draft. Your next send shares up to six recent exchanges as context.
- **Codex vault edits.** Auto saves ordinary notes in a writable vault. Manual asks first. Plan leaves files unchanged. Skill changes still need review.
- **Usage and tools.** Both agents show weekly usage and reset times when available. Open **Connectors** to see MCP servers, their tools and active skills.
- **Bot review.** Check daily usage and token breakdowns in **Usage**. **Needs you** shows waiting questions, blockers and the evidence behind a review.
- **Stopped cards heal.** A card whose Bot stopped tries once more by itself, unless you stopped it yourself; one that still stalls, loops or has no Bot goes to your Ops Bot, and a healing card leaves Needs you.
- **Sentence-case labels.** Section labels such as **Live now**, **Today** and **Bots** read in sentence case in the same small mono style.
- **Chat rows show their state with the Live now marks.** A chat that is working, needs you or has finished shows the same glyphs as Live now, in place of a moving edge.
- **Flatter surfaces.** The left sidebar is one solid surface, Bot faces in a thread, a running skill call and the small wordmark show without a glow, and Kanban lanes keep their colour on the state icon and count.
- **One set of sizes.** Spacing, text sizes, weights and corners follow one set of steps, and check, close and bookmark marks are drawn as icons.
- **Ideas.** When something flagged waits and nothing else covers it, VIKI runs a Claude chat with no tools on a short digest and offers its suggestions as idea cards; nothing starts until you press a button, and **Last idea run** shows the digest.
- **No extra windows from a mistyped command.** A chat's `viki-agent` command with a word it doesn't know, such as `projects` for `project`, prints its usage instead of opening another VIKI Agent window.
- **Chats that need a push.** Decision lists a chat left unopened for two hours, a turn with no activity for an hour, a failed chat you haven't opened for an hour, a nearly full chat left quiet for an hour, and a chat that keeps rerunning a command that fails, with a button that opens it or drafts the next message. A chat does not get a second card for a fact another card already shows.
- **Fewer "busy" errors.** When several chats and Bots save at the same moment, VIKI Agent now waits for its store, usually well under a second, instead of answering "The app store is busy" at once.
- **Vaults you opened work on their own too.** A vault you opened from an existing folder now gets cards that start by themselves, the Checker's automatic runs and draft pull requests after a passed check, as a vault VIKI Agent created does.
- **Bots open while the window saves its tabs.** A Bot's chat, task thread or shared thread now opens when the window saves its tab layout at the same moment, instead of saying "This Bot changed. Refresh Bots before trying again.", and a routine run started then is no longer stopped with "The profile was changed".
- **Bots pass cards on.** A Bot hands a card to the seat that fits, or opens a card for one part and lets its own card wait; Kanban starts the next Bot by itself. Every Bot now knows its team, the seat texts are new (**Settings › Bots › Update all**), and a card run started by VIKI Agent gets the same write fence as a marked chat: its file edits to instruction, skill, settings and memory files are refused.
- **A Bot's buttons wait until the Bot is read.** In **Settings › Bots**, a Bot's buttons, and **Reset Bots in this vault** while a Bot is selected, stay off until the page has read the Bot you just made or picked. A click made too early no longer ends in "This Bot changed".
- **Every seat's card starts.** A Kanban card with no `project/<slug>` tag gets **Start** and **Resume** like a code card and is worked in the vault, with no worktree. Such a card starts by itself by default, at most 2 automatic cards at once, and its chats run in auto mode.
- **Remove worktree no longer leaves an empty folder behind.** While a closing chat or another program still has a worktree's folder open, **Remove worktree…** refuses and keeps every file; once it lets go, Remove works. On Windows it used to empty the folder and leave the worktree in the list.
- **Remove worktree works on the first click.** On Windows, Remove could answer "A chat runs there" when nothing ran there, because the Projects list was reading the worktree at that moment. Remove now tries again for about a second before it refuses.
- **Finished cards let go of their worktree in a protected vault.** A card its Bot sets to Done or Cancelled releases its worktree about 15 seconds later instead of at the next app start, and a Bot's Home offers **Resume** for a stopped card there too.
- **Quieter in the background.** VIKI Agent does less work between replies, and while its window is hidden its panels stop refreshing until you come back.
- **Smoother with many chats.** Several chats writing at once use less of your computer, so the window stays responsive while their answers stream in.
- **Changes shows what changed while you were away.** The Changes tab on a worktree's page reads the worktree again when you open it, so a file changed while you were on another tab is listed. It leaves the list alone while a file is ticked or open.
- **VIKI sees your code work.** What VIKI sees adds worktrees left uncommitted or behind, cards that ask you something, terminals waiting for input and nearly full plan windows; turn on **Pull requests** to add failed checks and changes requested.
- **What VIKI sees.** The Decision page lists the chats that wait on you, failed, stalled, finished unopened or are nearly full, with the cards, checks and tasks that need you, each with an Open link.
- **Wide tables scroll in their own box.** A wide table in a reply now scrolls sideways inside its own box, so the conversation no longer scrolls sideways with it.
- **A more finished window.** Every fold opens with the same chevron, buttons answer hover and a press, **Back** starts on the page title's edge, the right sidebar's labels and rows share one edge, empty lines and counts read the same way everywhere, and text cut short shows in full when you hover it.
- **Agents show who they are.** The terminal menu beside **New session**, each agent's terminal
tab, **Live now** and search show each coding agent's own icon, and a chat's tab leads with VIKI's
mark; hover the tab, or open its **Home**, to see the model it runs on. README lists the 19
supported agents.
- **A new chat keeps its tab through a reload.** A chat you opened a moment before reloading the
window, before its first message, keeps its tab; it used to drop out and leave an empty **New conversation**.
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
- **A Bot's Home shows more.** A Bot's Home shows the plan's weekly usage (or **Paused until** a time) and the next run, the lessons waiting for you, where each card works and how closed cards ended.
- **A chat's Home shows its status, an outline of your prompts and the background commands Claude Code reports.** The commands show in a chat that is not a Bot's or a thread's.
- **A fuller Work tab.** In a worktree chat, the right sidebar's **Work** tab shows the pull request with its checks, the **Changes** against the base and the **Commits** ahead of it, and its name carries a mark while the worktree needs you; it ends with **Branches · {project}**, the project's worktrees as a branch tree. In a vault chat it lists the notes changed since the last commit and the projects shared with the chat.
- **A checked card publishes by itself.** In a project switched to **Bots work on their own**, a code card the Checker passed pushes the checked commit and opens its draft pull request without asking you, once per check, and shows "Draft PR opened by itself"; services connected to the repository, such as preview deploys, can run on it, and a public repository makes the work public. After an app restart, or when a hold applies, the card waits for your **Publish**. **Merge #n** on the card's worktree page now finishes the card too; a merge made on GitHub shows "Merged — Approve to finish".
- **Bots work on their own.** A project switch lets a To do code card start by itself while a window is open, at most 2 at once (a stopped card tries once more by itself about a minute later, unless you stopped it yourself, then goes to Ops when a Bot holds the Ops seat; a card you stopped, one Ops couldn't unstick, or any once Ops has had 6 cards that day, waits for you), and lets Claude Code's auto mode decide most commands of a code card's Bots instead of you; a push guard refuses their pushes and GitHub changes in the spellings it recognises, so protect important branches on GitHub too. **Needs you** also shows a card whose chat waits for you.
- **Start a code card on Kanban.** Engineer and Checker share one worktree, and you publish its draft pull request from the card.
- **Pull requests from Projects.** Worktrees open draft pull requests, mark them ready and merge them from the window, then clean up.
- **Git health in Projects.** Projects show changes, ahead and behind on every worktree. Update from base, Pull, Push and Abort merge work from the worktree page.
- **Git in a folder you haven't trusted runs lighter.** Each Projects or Bot action that changes a project, and each refresh of a vault's Git status, starts one Git process fewer (about 0.1 s quicker), and trusting a project starts half as many.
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

- **Your own Claude Code.** Start a Claude Code chat with the instructions, skills, hooks and permissions it applies in that folder. When a tool needs approval, VIKI asks for your permission with **Allow once** and **Deny**.
- **Bring your own model.** Chats use the sign-in your Claude Code is set up with, such as your Claude plan, an API key or a cloud provider. To use another model, add a connection in **Settings › Providers**: a model or routing group from Magpie, or a direct connection, including a model server on this computer.
- **Vault.** Browse your notes in the Vault view and quote one into a chat. In an ordinary vault on a supported drive, you can save, rename, move, archive, delete and restore notes.
- **Decision.** Turn on **Proactive VIKI** to let VIKI suggest or start work within **What VIKI may do**. Several grants start as **Allowed**, so review them first.
- **Bots and Kanban.** Chief turns your request into Kanban cards, the specialists work them, and Checker checks finished work against its **Done when** items. Each Bot keeps its own memory and follows VIKI Agent's Bot rules instead of the vault's own instructions.
- **Setup.** **Help** › **Setup guide** shows what is set up and what is left.
