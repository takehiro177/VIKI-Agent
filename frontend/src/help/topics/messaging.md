# Bots and messaging

Chat with VIKI from your phone through Mattermost, Slack or Discord, or give an agent profile its own Bot conversation.

## Messaging

Open **Messaging** in the left sidebar. It lists one row for each provider: Mattermost, Slack and Discord.

Each row shows the provider's state, **Not configured**, **Disabled**, **Connecting**, **Connected** or **Stopped**, and an On/Off switch. Select the provider's name to open its settings; an open row's source pill shows **Needs setup**, **Saved settings** or **Settings unreadable**.

1. Select **Set up** on the provider's row, or its name, and fill in the fields.
2. Select **Save changes**.
3. Turn the bot on with the switch beside its status (turn it on again if it stopped earlier).

Select **Refresh status** to read the current state without connecting. Select **Remove saved settings** to delete a provider's saved values from this computer.

## How a bridge works

Each bridge serves one configured owner, through a private direct message. It keeps its own conversation, running in auto mode, pinned to the vault VIKI started in.

Claude Code's classifier reviews most actions automatically. Whatever still needs your say arrives as a card in that same direct message.

Pick an option by number with `!viki pick`, or answer a question in your own words with `!viki answer`. Send `!viki questions on` before you leave to also get questions from your desktop chats here, and `!viki questions off` to stop; it starts off again on every reconnect.

When a request from this conversation is the only request waiting, you can answer it in plain text: `allow` or `deny` for a permission, option numbers or your own words for a question. On Mattermost, a thumbs-up or thumbs-down reaction on a permission request allows it once or denies it. Requests wait until you answer them. A message you send while Claude is working is added to the running turn.

On Mattermost, the bot marks your message 👀, shows typing and keeps one status reply updated; `!viki status` shows the same line on every provider. When a bot stops, it says why in the chat when it can, and Messaging shows the reason.

Keep VIKI Agent running and your computer awake, or a connected bridge stops working. A fresh connection never replays messages that arrived while it was offline.

Slack and Discord only take plain new top-level text: no files, and no thread replies.

## Bots

A Bot works your organization's cards in one vault, in the role its agent profile gives it. It also has its own reopenable conversation, separate from your regular chats.
Bot chats are listed in the **Bots** section of the left sidebar, above the dated **Chats** list. Starting the app lists your Bots without preparing conversations.

In **Settings › Bots**, under **Agent for new chats**, choose **Claude Code** or **Codex** for each Bot. Choose **New task thread** to start with that agent. If the first Bot in a shared thread uses Codex, remove images before sending. Existing chats keep their agent. Routines and automatic card runs use Claude Code. A Bot chat keeps its agent when it receives a card.

The **Bots** section shows each Bot of the active vault on one row, in team order. A row has an arrow, the Bot's face, its name, and at the right either how many of its chats are working or when its newest chat last changed (a time for today, a date for an earlier day). Select the row to open the Bot's main chat as a tab. The arrow folds and unfolds the Bot's chats; selecting the row does not. The Bot whose chat is in front starts unfolded.

Under an unfolded Bot, **Main chat** comes first. Chats that need you or have failed follow, then chats that are working, then the rest, newest first. A chat with a state shows that state's mark; otherwise it shows its agent's mark. Once a Bot has two or more chats that settled more than a day ago, they fold under a row such as “Show 3 older”, and **Hide older** folds them again. The chat in front stays in the list. A chat that cannot be opened, because its Bot chat is archived or its transcript is missing, is dimmed with the reason; selecting it opens that Bot on the Bots page.

The heading of the section folds it and shows how many Bots there are. Its “+” button, **Add or manage Bots**, holds **New Bot**, which opens the Bots page with its New Bot form, and **Manage Bots**, which opens the Bots page. With no Bots the section says “No Bots yet.” with **Add your team**. When the active folder is not a vault, it says “Open a vault to start your team.” If the list cannot be read, it says “Bots could not be read.” with **Retry**.

Routine runs and the turns of a shared Bot thread are not listed under a Bot. While one is live it shows at the top of the left sidebar.

1. Open the Bots page. **Core team** lists Chief, Ops, Research, Writer, Engineer, Desk and Verifier in every registered vault, including existing folders. Those that have a Bot also appear in the **Bots** section of the left sidebar. **Not started** means a conversation has no message yet.
2. Select a seat or its Bot, then **Open conversation**. On a seat with no Bot yet, this first makes the seat's profile and Bot. The conversation opens without sending anything. A vault made with **Start with VIKI** comes with those seven Bots already added. **Add missing Bots** under **Core team** adds every missing one in one step and sends nothing.
3. For any other profile, create it in **Bot settings** on the Bots page, then open **Team**, select **New Bot**, choose the profile and a vault, and select **Create Bot**.

Each routine the Bot runs opens in its own separate chat. Select **Remove Bot** once you no longer need it; if it filled a seat, the seat shows **Not started** again. Opening that seat or sending to it in a shared thread creates its missing Bot.

Open **Work** in a Bot chat to see recent tasks, worktrees and pull requests. In a shared thread
it shows the members and recent handoffs. Select **Daily totals** for the last seven days of recorded
token use in the Bot or thread. These totals and **Usage** exclude Codex calls.

For a vault-wide comparison, open **Usage** on the Bots page. Choose the last 7, 30 or
90 days. The bars beside **Daily tokens** compare cache reads with input including cache
reads and writes. The other bars compare each amount with all recorded tokens. A large
conversation can include subagent calls, so these shares can overlap. **About these numbers**
explains retention. If conversations are still being read, select **Refresh**.

### Chat or Chief?

Use a regular chat for questions, discussion or work you want to guide directly. Use Chief
when you want a task routed to a team seat. Open the Bots page, select Chief under **Core team**,
then choose **Open conversation**. Use Claude Code when Chief needs to write a card.
Type your request and send it. Opening Chief alone sends nothing.

For example: “Have Research compare three backup tools, with sources and a recommendation.”
With the Kanban pack, Chief creates a card with an `owner/research` tag and a Done when
checklist. Research compares the tools and records the evidence. You can also create
cards yourself. Regular chats need no card.

### Does a card start a Bot?

Kanban can start eligible cards without a routine. A vault card, one
without a project tag, waits for your first **Start**, even if a chat or a Bot wrote it. A
run from a routine you turned on, or from Decision, counts as that Start. Later runs can then start automatically unless its vault opted out. For code cards, turn on **Bots work on their own** in the
trusted project's **Settings**.

To schedule work separately, create, test and enable a routine for the Bot's profile and
vault. Choose **Only when a card is waiting** for its seat. For pickup between scheduled
times, turn on **Proactive VIKI** and choose **Start Bots' work** in **Decision**.
**Ask first** offers **Start** in the launcher. **Allowed** lets Decision start an eligible
routine within its limits.

Open **Kanban** in the left sidebar for a Kanban view of the notes directly in `kanban/`; it updates
on its own as cards change. Each
status has its own lane, color and glyph: **To do**, **Working**, **Blocked**, **Ready for review**
and **Done**, plus **Cancelled** once a card is cancelled. A card shows its owner's face and name and
when it last changed. It also shows either **Stopped moving** after a day in Working or three days in To do,
or, once VIKI Agent is tracking a run on it, the Bot working it or the Bot that stopped before
finishing. Open a blocked card to answer its question. A legacy review can be approved
manually. An answer saved on the card offers **Undo** for 10 seconds before the app tries
to send the Bot one message to continue. In a vault VIKI Agent doesn't save to, the click instead shows the
message Kanban would send the card's Bot, naming the card and your answer. **Send message** sends
it as your message and saves nothing in the vault, and **Cancel** sends nothing. **Send message**
turns on a moment after the message appears. Select a card to open its note. Open a routine's
result with **Open session**; it is separate from the Bot's regular conversation.

**Needs you** puts waiting chats and blocked cards first. While a Bot checks or fixes a
review card, follow it in Kanban. It returns to **Needs you** when it needs a decision.
Expand **Checklist and check notes** to read what the card records. A verdict in the note
alone does not establish that Verifier ran on this handoff. Even with a matching run, the
findings are the Bot's report. VIKI Agent asks Verifier to verify each item and describe
what it saw. If evidence is missing, **Request evidence…** prepares a note for the worker.
Edit it and choose **Send back** to proceed. **Approve** closes a card yourself when no Verifier Bot is set up, after you merged a pull request you published, or when a merged card did not close by itself. It also remains for older manual reviews. It never counts as proof, and it never publishes or merges anything.

A To do or Working card whose owner seat has a Bot of the vault shows **Start**. A card with one `project/<slug>` tag naming a registered, trusted project gets one worktree, which the Engineer and the Verifier share. A card with no project tag is worked in the vault. A push guard refuses a Bot's pushes and GitHub changes in the spellings it recognises (a guard rail, so protect important branches on GitHub too). In a project with **Bots work on their own** on, the card's Engineer, Verifier and fix sessions run in auto mode (Claude Code's auto mode decides most of their commands instead of you, unless the Bot's profile pins a mode); a card whose chat still waits for you shows under **Needs you** with **Open chat**.

The active vault's server starts eligible cards, checks dependencies and retries a stopped card once. The daily limit includes the author's turn to close a merged card. **Stop all** pauses starts and can interrupt that turn. Card work that is running when you close the last window keeps the app going for up to 12 hours.

Verifier checks each Done when item in a fresh chat. The server ties proof to the original request and, for code, the commit. A typed verdict cannot finish a card by itself. Missing proof returns to the author for up to two repairs. Chief can then re-plan once. See **Decided for you** for recent assumptions, answers and merges on loaded cards.

A proven vault card goes to Done. Code stays in review until it lands. VIKI Agent pushes and merges by itself only with **Bots work on their own** turned on and a command saved under **Prove and merge** in the trusted project's settings. A public repository makes the work public. Review any hold before using **Let it land**. A hold lasting 24 hours appears in **Needs you**.

A vault card that a chat or a Bot wrote waits for your first **Start**. Replying to a blocked card never counts as that Start. A review card whose check waits for your approval says to change its status to To do and choose **Start**. Starting a task lets the Verifier check it and send it back for up to two repairs. A run you stop waits for you.

A proven code card has one route at a time. With automatic work on and a saved proof command, VIKI Agent lands it and **Publish** is hidden. Otherwise choose **Publish** when there is no pull request. With one open, merge it on GitHub, then choose **Approve**, or turn automatic merging back on. Once it is merged, choose **Approve**.

**Approve** also shows when the vault has no Verifier Bot, when a merged card did not close by itself, when a card has no code change to merge, when the main branch wasn't checked after a merge and when the card was merged on GitHub with changes Verifier hasn't checked. A card in that last state doesn't count as proven: check the main branch, then approve it or send it back. Removing the Verifier Bot lets a merge already under way carry on, and you can still close its card.

**Stop all** holds starts and merges for one check interval only. To stop automatic merges in a project for good, choose **Remove proof command** or turn off **Bots work on their own**.

A paused merge says why and what to do on the card. **Waiting for GitHub's checks** and **Waiting for another card's merge in this project** clear by themselves. A held change waits for **Let it land**. So does a pull request on which GitHub ran no checks, unless VIKI Agent can tell that none should run. A merge is tried at most three times; after **GitHub refused the merge**, fix the reason and choose **Let it land**. For **The project's check hasn't passed on its main branch**, repair the branch and VIKI Agent resumes once it passes. An open or merged pull request that waits for you shows in **Needs you** at once; other pauses that need you appear there after 24 hours. Quitting VIKI Agent ends a running proof command, and landing resumes at the next start.

Switching the project off stops the card's auto chat at its next start or resume, unless your default mode is Auto. A card chat's process closes when its run ends, and your next message reopens it. A second session of the card is refused until the first has fully closed; it doesn't wait or queue. **Approve** or **Cancel** releases the worktree, and the card asks for the release only then. Cleanup then removes it once its work is proven merged, keeps it while its pull request is open, and otherwise archives it with its branch kept. After a release, while the worktree is still on disk (for example kept for its open pull request), a reopened card's **Start** continues on the same worktree and branch.

Kanban is optional. New seat profiles include instructions for working without it:

- Chief drafts a task brief.
- Ops summarizes the notes you name.
- Specialists handle your requests in their own conversation and, in a shared Bot thread, hand finished work to Verifier.

Saved profiles
keep their instructions; use **Edit profile**
if they expect Kanban skills your vault does not have. Verifier has its own Bot profile. The optional native verifier subagent is available only
when installed in the vault.

## Shared Bot threads

A shared thread opens as a tab beside your chat tabs; **Task threads** lists one Bot's own chats.
The left sidebar's **Bots** section lists this vault's threads under the Bots. A row shows the
thread name prefixed with **#**, a working or needs-you mark and its
age. Select a row to open its tab. A thread without a title reads "New thread" until its first
message names it.

Choose **New shared thread** in the **Bots** section's **+** menu to start one. It has Chief and
Verifier and opens its tab; the item is off, with its reason, without a persistent vault, while
threads load, or at 20 threads. Type **@** to pick the first Bot, write the outcome and
press Enter or choose **Send to team**. Files you attach go to that Bot.

The tab can be dragged, moved to another pane or split beside a chat; it cannot be pinned. Its
menu has **Rename thread** and **Remove thread…**. Remove asks first and is off, with its reason,
while the thread runs. One thread is live at a time: the tab in front loads its history and has the
message box, and another thread tab says "Select this tab to load its history." With a thread's tab
in front, **Participants** in the right sidebar's **Home** tab has a row per Bot with a checkbox to
include it (up to 64) and a button that opens that Bot's own chat. **Connectors** and **Files** say
a shared thread has none of its own: each Bot's turn runs in a chat of that Bot. A thread that
needs you also shows under **Needs you**; select it to open the tab.
Bots hand off concise task details, criteria, artifact references and evidence. The log shows
their replies, result summaries, questions and permission requests. Thinking and tool steps stay in each Bot's own chat. Each Verifier review starts in a fresh chat;
completion requires PROVEN with criteria and evidence. Turning Verifier off leaves review pending.
Finished turns release their live slots. Each handoff starts a fresh chat with the recipient's
current agent. The task and results can reach another provider. Earlier source chats remain available.

While a Bot works, press Enter or choose **Steer** to send it a message right away: it reads it
after its current step, and its reply continues under your message. This works in Codex and in
Claude Code 2.1.281, 2.1.332 or 2.1.358. On other Claude Code versions, your text goes back in the box.
Steer takes text only. While
files are in the box it is off, and the files go with your next message after the run.

**Stop** in the message box, or Esc, stops the current Bot and further handoffs; a message still
waiting then runs next in that Bot's chat. Turning a participant off also stops
the handoff. A chain pauses after 24 turns, two handoffs without changed progress, a failed or
uncertain send, a connection or vault change, a reply with nothing to act on after one
repair message, or Verifier's third NOT PROVEN.

Threads are saved and reopen paused. A thread tab comes back after a reload and after a restart;
its history loads when the tab is in front. If the thread was removed, or the vault is another one,
the tab says "This thread is not in this vault." with **Close tab**.
Unsent text and files are kept only in the window, which asks before you close or refresh it. Replies come from the existing source chats,
searching up to 16 older pages for a saved reply. If a source chat contains
an empty reply, its native history cannot establish whether that reply is complete.
Choose **Remove thread…** in the tab's menu to review a confirmation. It
removes only the grouping and closes the tab. The Bot chats and their transcripts stay.
Unsent text and files in that thread are discarded.
Forgetting a source chat or resetting **Send history** in **Data** also removes the affected grouping. Save
conflicts pause the thread; **Reload saved threads**, a button in the tab, waits for pending saves, then reloads the saved grouping and
keeps unsent text and files in threads that are still saved. After a **Send history** reset, an idle thread reloads automatically;
if it has unsent text or files, it stays on screen until you reload. Copy them first: a thread the
reset removed goes with them.
A saved thread that cannot be read is left out, and thread tabs say how many were.
VIKI Agent saves up to 20 threads in each vault, each with up to 200 messages.

## Add Kanban to a vault you already have

To use the Kanban workflow, take these from a vault made with **Start with VIKI** and copy them into your vault without replacing existing files:

- `_templates/card.md`
- `_templates/daily.md` (including its `## Log` section)
- `.claude/agents/verifier.md`
- `.claude/skills/kanban/`
- `.claude/skills/standup/`
- for your own chats, merge the Team section, `card` in the note schema and the `kanban/` row of its `AGENTS.md` into your vault's instructions; Bots skip them and take the card rules from `/kanban`

Create `kanban/`, `60-calendar/` and `system/` folders if missing. Create `system/log.md` with a
`# Operation log` heading if it does not exist; keep an existing log. Have Claude Code load the
merged instructions, for example with an `@AGENTS.md` import in `CLAUDE.md`. You can do this
by hand, or ask VIKI in a chat in that vault. Afterward, reopen the Bots page.
Use `/kanban` for cards.

## Privacy

Everything sent through a bridge leaves this computer and passes through the service you chose. Review that service's own retention policy before you treat it as private.
