# What's new

## Unreleased

- **Merged worktrees.** Projects says whether each worktree is merged. A merged, clean one that no chat, terminal, check or preview is using is usually removed within about 10 minutes, with its ignored files and scratch folder.
- **Monthly routines.** Pick days of the month; 31 means the last day.
- **Run now.** One button replaces **Test run** and **Run now**, which started the same run. A manual routine no longer asks to be enabled.
- **Capabilities opens on your chat.** Skills, Tools and Plugins show what the chat you were last in can use, without choosing it first, and a notice names a connection that failed or needs sign-in.
- **Codex chats that wait.** VIKI suggests a Codex chat whose card has waited five minutes, and its time under **Needs you** stays right after a reload.
- **Messages during a reply.** A message that a running reply can't take is no longer dropped. It waits in the chat and is sent when that reply ends.
- **Codex questions.** Pick an option or write your own answer on the same question card you use with Claude Code.
- **Vault updates.** When a new version changes its vault files or your team Bots' text, a notice says so in a vault made with **Start with VIKI** or one with team Bots. Review the changes, or dismiss it until the next version. In a vault you built yourself, **Review in a chat** compares and asks before changing anything.
- **Agents hand work to each other.** Ask a Claude Code chat to have Codex do a part, or a new Codex chat to have Claude Code do one. It shows as a card with both logos, you answer the other agent's requests there, and the result comes back into the same reply, or by itself when that reply has ended. It can change what your chat can, shared projects included, or just the one project or worktree your chat gives it. **Hand work to other agents** in Settings › Chat replaces **Worker permissions** and is **Ask** until you choose something else. With **Auto**, the other agent works without asking only when your chat does, and can then push or change GitHub without you seeing it first.
- **One chat, two agents.** Change between Claude Code and Codex as often as you like: it stays one chat with one row, a line shows where the agent changed, and the agent you go back to learns only what it missed. Work the chat handed over goes along.
- **A second look.** Ask a chat to have its change checked by the agent that did not write it, for example "Have Codex check my change". That agent reads a copy of the folder with the change as one diff, and can change nothing.
- **Message another chat.** Ask a chat to tell another one what to do, for example "Tell the release chat to rebase on main". A card shows the whole message, and one click sends it.
- **See who works for which chat.** A chat that was handed work stands under the chat that asked, in the left sidebar and beside the subagents on the right, with its agent's logo and its state. Type `@` in the message box to name an agent.
- **What needs you comes first.** The left sidebar lists your live work as **Needs you**, **Finished** and **Working**, the longest first, and each row says how long. Kanban cards, Bot threads, terminals and routines that wait for you are in the same list, and one number counts them all.
- **Answer in one place.** **Decide** opens the Decision page on what waits, the longest first. Answer a chat's question, plan or permission there and the next one opens; a double click or a held key never answers the next one, and a half-made answer stays while you look elsewhere. What VIKI suggests is listed under it, and the settings are on the page's second tab.
- **More tabs in view.** Chat tabs shrink again. With four or more, **All** at the end of the strip lists every tab and can close the ones with nothing new. **Pin** and **Rename…** are in each tab's menu.
- **Go to the longest wait.** Press `Ctrl`+`K`, then `Enter`. Before you type, the search lists your live chats in the same order.
- **Usage limits.** When Claude Code or Codex stops at its usage limit, the chat says when usage resets and offers one button to go on with the other agent. You still press **Send** yourself.
- **One look.** Every page starts its title at the same place, with Back as an arrow beside it. Fields and buttons look the same everywhere, and a button that is off on a worktree's page says why. A note in the Vault is written in a box as wide as the page. **Display size** in Settings › Appearance and Accessibility goes down to 75%.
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
- **Verifier.** Checker is now Verifier. It checks each **Done when** item in a fresh chat, reports **PROVEN** or **NOT PROVEN** and sends gaps back for up to two repairs, then Chief can re-plan once. Choose **Settings › Bots › Update all** to rename your seat. Cards tagged `owner/checker` still work.
- **Prove and merge.** Save a test command in a project with **Bots work on their own** on, and VIKI Agent pushes proven work, merges it and runs the command again on the base. Without a command, nothing is pushed by itself: choose **Publish** on the proven card, merge the draft on GitHub, then **Approve**. A failed check after a merge can be undone, and some changes wait for **Let it land**.
- **Work with the window closed.** A card that is already running can finish its check and landing for up to 12 hours after you close the last window. Quitting the app stops it.

- **Choose a chat model.** Settings › Providers separates Claude Code sign-in, Magpie routing and direct connections to local servers or cloud APIs.
- **Chat and settings.** Work in lines up with the message box. The app menu follows the sidebar, and changing settings pages brings the new page into view.
- **Usage.** Claude Code and Codex show weekly usage.
- **Navigation.** New icons distinguish the right sidebar tabs. The card guide is available in Help and has been removed from Bots settings.
- **Archived worktrees.** Check the branch and date in Projects before restoring a worktree and its saved changes.
- **Routines from a chat.** A chat can add, test and turn on a routine by itself, and scheduled routines run in protected vaults. Each one a chat adds shows with Pause and Remove.

- **Review Bot lessons together.** See proposed lessons and facts with their evidence on the Bots page. Apply one or use **Apply all** for the listed additions. Protected and read-only vaults keep new Bot records on this computer, outside the vault.

- **Codex permissions.** New chats start with Full access, even in protected and read-only vaults. Choose Ask for approval or Approve for me to use a sandbox. Set each agent’s default separately in Settings › Chat.
- **Switch agents.** Continue a conversation in the same trusted projects and worktrees. You can change agents while drafting your first message.
- **Follow up while Codex works.** Use Steer to send another instruction.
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
- **Window recovery.** If the window stops displaying your chats after an unexpected error, you can choose **Try again**, which keeps your unsaved code edits, or **Reload window**.

Fixes across the app, from a review of all of its code:

- **Saving.** If a save stops partway and the file goes missing, choose **Finish this save**: for a note in Vault's **Recovery**, for a code file under **Stopped saves**. A note whose last save left a copy behind can be saved again.
- **Drafts.** A half-written message keeps its tab when something else opens over it, and **New worktree** keeps your first message. A file, paste or dictation that does not fit is reported. A reply typed on a card stays while you look elsewhere, and **Undo** gives it back. Words typed right after **Enter** stay as your next message. VIKI Agent asks before it drops a commit message, a new check, a preview command or an answer in Approvals that is not sent yet. When the same chat is open in two windows and one changes the draft, **Send** in the other leads to the review of the saved draft.
- **Worktrees.** **Remove** keeps a worktree that holds a commit nothing else names or another Git repository, and **Reclaim** skips one with a protected vault inside. **Remove** and **Clean up** say that the scratch folder goes too, and tell you when a worktree was kept even if you have left Projects. A refused name opens the form again with what you typed, and a worktree made from a branch you have not pushed shows its commits and says to push that branch first. A merged worktree with new work in it offers **Commit…** again, and **Commit…** takes a deletion Git already staged.
- **Code.** Files with very long Windows paths stay in **Review**. In a terminal on a Mac, Ctrl+V, and Ctrl+C with text selected, reach the program. A second new worktree gets its setup check. **Checks** and **Previews** have a **Refresh** button, and say when the worktree you picked is gone.
- **Chats.** After you open a search result, **Return to latest** brings back the newer messages, and an Outline row or a run's **Jump** brings the chat in front of a terminal or file tab. A chat, terminal, thread or file you choose also comes in front of an open saved copy or file preview. Switching agents passes on the messages you added during the reply. An effort you pick for your next message stays shown when you switch chats. An image dropped anywhere around the message box is attached. **Peek** follows an agent that starts again, ends with the report the agent handed back, and shows the messages the chat sent it. **Restore text** also brings back the vault excerpts, and `!` commands show as you typed them. What a chat writes after its background agents end shows under **Finished**, and an agent that completed says so after a restart. A chat in its own window keeps its text when the connection drops. When you switch agents after background agents reported, the next agent gets that later answer too. A chat goes on after it reads a PDF of several megabytes. `/clear`, `/new` and `/reset` are refused with a reason, because Claude Code would go on in a session the chat cannot follow. `/model` and `/effort` with a choice are refused too: pick it with the button at the message box, which keeps it.
- **Accounts.** When one Claude account is refused, chats on your other accounts go on. When a chat on an added Claude account is signed out, its card names that account and **Sign in** signs in that one. **Reset** keeps your Claude accounts, where each one is used, the agent each Bot runs on and your choice in **Let Claude Code use its other sign-in methods**. It also leaves **Clean up idle worktrees** off when you turned it off. With several Claude accounts, the pause at plan usage now follows the account each automatic start would run on.
- **Messaging.** Long questions in Japanese reach your chat app, and Slack shows bold and italic in Japanese replies. Tabs in a reply's code block stay tabs. A Mattermost status stops saying it is working when VIKI Agent closes in the middle.
- **Voice.** Hands-free says why it stopped, and a sentence that was cut off stays in the message box. It ends when a file or terminal tab covers its chat, or when Claude Code cannot start. One window at a time holds a voice conversation. Settings › Chat can repair a damaged dictation model. Dictation leaves the cursor in another field you type in, and says when the microphone was unplugged as it started.
- **Bots.** Removing or resetting a Bot waits until its chats have finished. Clearing a chat's writing restrictions works at once. A dream can merge two copies of one lesson, a learning run says when the proposal list is full, and Bots with a very large memory can reflect again. A shared thread keeps the Bot you picked when you leave its tab. The memory card drops the edit, change and forget requests, which a Bot was not allowed to carry out: change an old note in your own editor, or bring it in with **Import earlier memory**. A Bot's name after @ also works with Japanese text right behind it.
- **Kanban.** A card in Ready for review keeps "Verifier passed" and **Publish**, a check that could not start runs later, and a stopped card whose Bot cannot start a chat comes back to **Needs you**. **Stop all** also stops a check that had not begun, and it is there whenever work VIKI Agent started is running. A card you start in one window goes on in the others, and a Bot's Home lists the cards that wait for your **Start**.
- **Codex.** A worktree made or removed in a shared project leaves your open chats running, and you can still send a message or approve a request during a reply. Also, a chat starts even when a project you shared with it is gone. **Send history** says "Not sent." for a message that did not leave the app.
- **Terminals.** The mouse works after a reload, a terminal that cannot start says why, and Ctrl+Shift+C copies. Closing a window asks first while an agent in a terminal works or waits for you. A terminal that waits for you keeps its mark when you only look at it.
- **Notes and files.** Links with an alias, spaces or a title work in tables too, code is not taken for a link, and a web address in a reply ends at Japanese punctuation. A folder inside a folder opens in Vault. **Save to vault** says why it could not save. Text from Word-made PDFs, Word files and slides comes through in order. Text taken from a LaTeX PDF keeps its spaces.
- **Never send.** A folder typed with a space around its name is held back too.
- **Decision.** "A plan is ready for you" goes once you answer or stop that plan, and the report of a chat VIKI started stays until you close it. A repeating task shows again with its new date. Once you have answered the listed items, the next due task, card or check shows. A chat VIKI started ends at its time limit. A task that is still due may show once more after this update. The Suggestions list in **Data** keeps its rows while a check runs, and when Decision starts several runs of a routine, each gives its own notice.
- **Approvals.** The page says why an answer could not be recorded and keeps your typed reason for another try.
- **Slack, Discord and Mattermost.** `&`, `<` and `>` arrive as you typed them, and replies keep `*` where it is not emphasis. `!viki new` can be used as often as you like. An answer sent while VIKI Agent is busy is asked for again, and the bot stays on.
- **Pull requests.** A new branch gets its publish button in a repository with 100 or more pull requests too, and a busy repository whose list GitHub does not finish is read branch by branch. A pull request with more than 100 checks counts them all before **Merge**. A Bot's Home says when a card's publish still waits.
- **Between chats.** The list in the right sidebar's **Home** tab shows the messages your chats received again. Claude Code writes them without a time of their own, and the list left those out.
- **Search.** Sessions finds chats by the names you gave them, and in capital or small letters of any alphabet. It also finds a chat by the slash command you sent. The search inside a chat keeps the newest 100 matches and says when there are more. Help finds text as the page shows it. **Search note contents** and **Backlinks** in the Vault read much more of a large vault; before, a big folder could use up the time and leave nothing found.
- **Skills and commands.** The `/` menu lists skills whose description runs over several lines before you send the first message, and a connector's prompts once it has connected. Such a skill also stopped every new skill proposal in its vault, and now does not.
- **Questions.** When Claude adds a preview to an option, such as a layout or a piece of code, the question card shows it.
- **Long chats keep their beginning.** A chat Claude Code compacted opened without what came before the compaction when Claude Code's own record of it had a gap. The older part is back, and so is search in it.
- **Paid extra usage.** A routine or Bot run that goes on past a plan's limit on extra usage counts as finished and gives its result, and a chat says once that it goes on with extra usage.
- **Learning from Bot threads.** A Bot's learning reads what you asked in a shared thread; before, it read only the thread's rules.
- **Commands.** What `/context` and other commands answered is there when you open the chat again, and the `/` menu leaves out more commands that only work in a terminal.
- **Subagents and tags.** The Library lists subagents kept in subfolders and reads every way of writing their tools. A note with up to 64 tags keeps its title, type and tags in the lists.
- **Finding a chat by name.** Search compares the title of every chat before it reads any text, so an old chat is found in a vault with many long ones.
- **Claude Code's PowerShell tool.** Turning it on in Claude Code's settings no longer reads as another way to pay for chats.
- **Inbox age.** A capture dated without a time zone, or with a date alone, counts as this computer's local time, so its age and links reach Decision.
- **Local models.** Thinking from Ollama and vLLM is shown, and a reply through LiteLLM ends without an error. **List models** shows a large catalogue whole, up to 4,096 models.
- **Dates and numbers.** They read the same on every computer, and days follow your own calendar.
- **Contrast themes and large text.** The chosen tab, row or button is outlined in a Windows contrast theme, VIKI's button shows an alert there, and menus and panels fit the window at every text size.
- **Networks with a proxy.** Chats on a local model reach it without going through your network's proxy.
- **Several windows.** A setting you change in one window reaches the others when you go back to them.
- **When an answer is lost.** If your computer sleeps or the connection drops while something is saved, started or sent, VIKI Agent looks at what happened and says when it can't tell.
- **Several Claude accounts.** The plan use in the status bar and in a Bot's Home is that chat's or Bot's own account's, and a Bot's learning runs use its account. **Pause automatic starts at Claude plan usage** holds automatic learning too. Work a chat hands to Claude Code follows the plan of the account it runs on.
- **Decision in several windows.** Suggestions count as seen by what each window shows, and all open proposals are listed.
- **Protected vaults.** The policy card says that **Protected** is final, and a Bot's memory proposal there can be approved for the app.
- **Word files and slides.** Hyphens that hold a line together stay in the text you insert, and a symbol the text cannot show is marked.
- **Screen readers.** The `/` menu and the command you are about to pick are announced.
- **When something stops.** If the desktop app's server crashes on Windows, a message says so. If a window stops working, you can reload or close it.
- **Japanese and other input methods.** Shortcuts leave a key alone while you compose text, long Japanese searches and quotes work, and titles and tags with Japanese punctuation are read.
- **Updated libraries.** VIKI Agent ships newer versions of the libraries it is built with.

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
- **Vaults you opened work on their own too.** A vault you opened from an existing folder now gets cards that start by themselves, the Verifier's automatic runs and draft pull requests after a passed check, as a vault VIKI Agent created does.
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
- **A stricter Verifier.** Verifier reads the request and Done when first and re-runs a test or build command a Done when item names in a code copy. When a Bot has already met an item Verifier failed, it answers with proof under that item and one question to you instead of changing anything.
- **Ops and Desk at Medium.** New Ops and Desk profiles start at Medium effort; a saved profile keeps its effort, which you set in **Edit profile**.
- **Why a card doesn't start.** A Kanban card that can't start because of its tag or its Bot says what is missing, with **Open Bots** when no Bot works its seat; and **Settings › Bots** shows the three settings that let a card start by itself.
- **Worker chats.** VIKI can start up to 3 worker chats in worktrees it made; Settings › Chat › **Worker chats** sets their mode.
- **A Bot's Home shows more.** A Bot's Home shows the plan's weekly usage (or **Paused until** a time) and the next run, the lessons waiting for you, where each card works and how closed cards ended.
- **A chat's Home shows its status, an outline of your prompts and the background commands Claude Code reports.** The commands show in a chat that is not a Bot's or a thread's.
- **A fuller Work tab.** In a worktree chat, the right sidebar's **Work** tab shows the pull request with its checks, the **Changes** against the base and the **Commits** ahead of it, and its name carries a mark while the worktree needs you; it ends with **Branches · {project}**, the project's worktrees as a branch tree. In a vault chat it lists the notes changed since the last commit and the projects shared with the chat.
- **A checked card publishes by itself.** In a project switched to **Bots work on their own**, a code card the Verifier passed pushes the checked commit and opens its draft pull request without asking you, once per check, and shows "Draft PR opened by itself"; services connected to the repository, such as preview deploys, can run on it, and a public repository makes the work public. After an app restart, or when a hold applies, the card waits for your **Publish**. **Merge #n** on the card's worktree page now finishes the card too; a merge made on GitHub shows "Merged. Approve to finish".
- **Bots work on their own.** A project switch lets a To do code card start by itself while a window is open, at most 2 at once (a stopped card tries once more by itself about a minute later, unless you stopped it yourself, then goes to Ops when a Bot holds the Ops seat; a card you stopped, one Ops couldn't unstick, or any once Ops has had 6 cards that day, waits for you), and lets Claude Code's auto mode decide most commands of a code card's Bots instead of you; a push guard refuses their pushes and GitHub changes in the spellings it recognises, so protect important branches on GitHub too. **Needs you** also shows a card whose chat waits for you.
- **Start a code card on Kanban.** Engineer and Verifier share one worktree, and you publish its draft pull request from the card.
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
- **Bots and Kanban.** Chief turns your request into Kanban cards, the specialists work them, and Verifier checks finished work against its **Done when** items. Each Bot keeps its own memory and follows VIKI Agent's Bot rules instead of the vault's own instructions.
- **Setup.** **Help** › **Setup guide** shows what is set up and what is left.
