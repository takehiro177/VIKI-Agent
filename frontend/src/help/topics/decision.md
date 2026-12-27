# Decision

Answer what waits for you here. The Decision Engine recognizes when action is needed, works out what should happen next and tells you why.

With **Proactive VIKI** on, it suggests that step in the launcher or starts the work you allow, within daily limits. A call that needs your judgment comes back to you. The optional Decision model also weighs each item against your goals and feedback.

The Decision Engine recognizes when action is needed, works out what should happen next and tells you why.

With **Proactive VIKI** on, it suggests that step or starts the work you allow, within daily limits. A call that needs your judgment comes back to you. The optional Decision model also weighs each item against your goals and feedback.

## Waiting for you

Select **Decide** in the right sidebar, or **Decision** in the left sidebar. The page lists everything that needs you, the longest wait first, beside the one you are answering. Answer a question, a plan or a permission on its own card, and the next one opens. For anything else, the row says why it waits and its button opens the place where you answer it. **When you have time** holds what VIKI suggests.

Picks and typed text stay with a question while you look at another one. For half a second after an entry opens it takes no click and no key, so a double click never answers the next one. `j` and `k` move through the list, `1` to `9` choose an option and `Enter` submits.

## Turning it on

When you turn on Proactive VIKI, the Decision Engine can suggest a next step in the launcher or start work within your permissions and daily limits. **How VIKI decides**, the page's second tab, opens with the **Proactive VIKI** card and **How VIKI works**, then groups its controls under **What VIKI notices**, **What VIKI decides with**, **How VIKI tells you** and **Work VIKI can start**, with **History and learning** last. While settings can't change, one notice above them says so.

Open **Decision** in the left sidebar, choose **How VIKI decides** and select **Turn proactive VIKI on**. Until then Decision does not check for work or start it. You can still chat with VIKI in the launcher. Once it's on, the card shows its switch and the launcher's status line. The card also has **Pause for 1 hour**, **Pause until tomorrow** (**Resume** once paused) and **Focus for 1 hour** (**End focus** once on). The launcher's own menu repeats them alongside **Open Decision**. Pause stops Decision's checks and starts. Focus holds nudges and alerts while Decision keeps watching. Kanban runs separately. Even with Decision off or paused, Kanban can start eligible cards, run Verifier and send failed checks back to the worker.

**How VIKI works** sits under the card. Its steps are **Notices**, **Decides**, **Tells you** and **Starts work, if you allow**, then Learns and Your data; each opens its settings.

Badges, nudges and alerts, plans and work chats for due tasks, and Note links, Superseded notes and Sources to learn proposals need the Decision model. Everything else also works with simple rules, and the page says which on each line. To add the model, open the **Decision model** row, select **Get a key** to reach TypeSafe's site, paste the key in and select **Save**; select **Test** to confirm it answers. The key stays sealed on this computer and is never shown again. VIKI calls the model at most 10 times a minute, inside the **Daily cap** under **Spending**, and never retries a failed call; once today's spend reaches the cap, or without a key, VIKI uses simple rules.

## Decision and Claude Code

The Decision model assesses what needs your attention and what work could help. **What leaves this computer** controls what VIKI sends it. VIKI applies local rules, timing, limits and your permissions. Claude Code chats carry out the work. Bot starts under **Start Bots' work** and scheduled routines do not need a model answer. Kanban uses its own settings to start work.

## Where goals come from

VIKI reads active project overview titles as goal context: notes at `10-projects/<slug>/<slug>.md` with a heading such as `# Launch the website` and front matter containing `type: project` and `status: active`. Keep due tasks in that folder's `tasks.md`. VIKI uses up to 24 active projects; their titles supply goal context, subject to **Never send**, and the overview body is not sent as goal text. A starter project with `status: seed` must become `active` to qualify. Chat and Bots do not require a goal note.

## The launcher

VIKI's launcher is the circle that floats over the window. Drag it anywhere, or move it with `Alt`+arrow keys and reset it with `Home`. Select it, or press `Alt`+`V` from anywhere in the window while no other dialog is open, to open VIKI's panel; `Esc` closes the panel again. Drag the panel's outer edges to resize it; double-click an edge, or press `Enter` on it, to restore that side's default. Its ring shows what's going on without a sound:

- A gentle brighten for new information.
- A number for waiting items, or **?** when one of them asks you a question.
- A pulsing ring for something it wants to flag.
- A turning arc while it's running a chat for you.

The launcher still opens the panel, dimmed, whenever Decision is off or paused.

While plans that VIKI's chats prepared wait for your answer, the panel's top line says so, right after **Watching**.

## Items

Open the panel to see what VIKI has noticed. Each item carries:

- A kind chip: **For your information**, **Question**, **Suggestion**, **Ready for you** or **Report**.
- What it's about.
- A **Why now** line explaining why it surfaced now.
- Evidence chips linking back to the note or chat behind it.
- Its own actions.

Every item keeps the same feedback controls:

- **Not now** sets it aside.
- **Useful** records that it was right.
- **Not useful** marks it wrong.
- Its ⋯ menu has **Stop these**, which mutes that kind of item, and four reasons that mark it not useful and say why: **Out of date**, **Already knew**, **Wrong topic** or **Bad timing**.

Unmute a kind from **How VIKI may reach you**. An item that still offers a way to start its work stays open after **Useful**, and its button reads **Marked useful**.

### What VIKI watches

**What VIKI watches** starts with **How often VIKI checks**: **About every minute** (the default), **Every 5 minutes** or **Every 15 minutes**. VIKI also checks soon after you switch chats or notes, open the launcher or come back to the window. Twelve switches, eleven on by default, sit in three groups: **In your vault**, **In the app** and **Improvements**.

| Switch | What VIKI lists while it is on |
|---|---|
| **Tasks due** | Tasks that are due; with **Plan next steps for my projects**, a project's overdue tasks; with **Self-improvement**, proposals in **Approvals** to archive a project's ticked tasks |
| **Inbox** | Captures waiting in `00-inbox/`; with **Suggest destinations for my inbox**, inbox suggestions |
| **Vault changes** | Uncommitted changes in a vault kept in Git; with **Self-improvement**, proposals in **Approvals** to link two notes or mark an older note as replaced |
| **Approvals** | Proposals in **Approvals** and permission or question cards waiting in your chats, and a chat whose oldest card has waited five minutes or more |
| **Chats and runs** | Agent runs at work or ready for your review, and messages and MCP servers that need a look |
| **Routines** | Your routines, and your Bots' routine runs waiting for your OK or your answer; the Bot runs VIKI starts or offers follow **Start Bots' work** instead |
| **Self-improvement** | Offers to improve VIKI and your vault, below |
| **Kanban** | Kanban cards that need you or stopped moving |
| **Decisions** | Decisions that wait for your answer or are due a second look; with the Decision model, the decision that settles a due task or a card |
| **Vault health** | Stopped saves, deleted notes about to expire, a nearly full store for deleted notes and memories to review |
| **Messaging** | Messaging bridges that stopped |
| **Pull requests** | Pull requests and checks of your worktrees' branches, read with your `gh`; off by default |

A switch also stops the work VIKI may start from what it lists, and the text beside it says which.

The row **What VIKI sees** shows counts and only the lines that need you, each with an **Open** link:

- Chats that wait on you, failed, stalled, rerunning a failing command, finished unopened or are nearly full
- Terminals that wait for input or failed
- Plan windows at 80 % or more
- Blocked or review cards (with the card's question and the verifier's verdict)
- Failed checks and overdue tasks
- Worktrees with a conflict, changes left uncommitted for 2 hours or 10 or more commits behind

With **Pull requests** on, the row also lists failed checks and changes requested, and a worktree whose pull request is merged. **Chats and runs** also turns off the terminals and the git reads of worktrees; a worktree whose pull request is merged still shows while **Pull requests** is on. Card and pull request text shows as text only. It says when VIKI last looked ("As of" a time), and keeps the last picture while Proactive VIKI is paused. A part Decision does not read counts 0 and lists nothing. VIKI's read-only runs, Decision's own chats and VIKI's chat in the launcher are left out; Bot chats are listed like yours. The picture is not sent to the Decision model. An Ideas run sends Claude a short digest of it.

### What else VIKI lists

- Kanban cards: a `blocked` card as a **Question**, a `review` card as **Ready for you**, and a card left `working` for a day or `todo` for three days as a **Report**.
- Decisions: the notes in `decisions/` still `proposed` after a day, and the `accepted` ones whose `revisit` date has come, together as one **Question**. **Go through them** drafts a message that asks a chat to take them one at a time; a note changes only after you answer.
- Work a decision settles: with the Decision model, a due task or a card names the accepted decision that settles it, as in “Decided: Releases go out on Thursdays”. When an item goes against one, **Why now** says so, and VIKI leaves the start of a due task to you. The model sees only the note's file name, so name the note after the decision itself.
- Bot runs: a routine run that waits for your OK or your answer, as a **Question** with **Open session**. While **Start Bots' work** is not **Off**, also the runs VIKI started (with **Stop**), the seats it could start (with **Start**) and why it held a start back.
- Vault, chats and bridges: stopped saves, deleted notes about to expire, a memory that cites a changed note, a chat whose card has waited five minutes or more, and a stopped messaging bridge. Each has the place that answers it, such as **Open vault** or **Open chat**.
- Projects: a trusted project whose uncommitted changes have sat for a day, with **Open project** and **Take a look**.
- Second looks: a reply that finished a long or corrected task and edited notes, with **Take a second look**.
- Project plans: a project with no changes for two weeks, or tasks three days overdue, with **Open note** and Plan next steps or Check these tasks.
- Ideas: while the **Ideas** switch is on, a flagged item nothing else covers, after 30 minutes, gets a run with no tools that reads a short digest and may suggest next steps as an Idea card. Each step is a button, and nothing starts until you press one. **Last idea run**, in **Context & loadout**, shows the digest it read. Claude Code keeps its own transcript of each idea run, as for any session.
- Saved actions: when you accept 3 items of the same kind of idea on 2 days within 30, VIKI offers in Approvals to save it as an action; **Approve** saves it, and it then runs silently for a week. Under **Saved actions** in Decision, it reads "Ready to turn on" after the week, and **Turn on** makes it raise its items. **By itself** lets VIKI start the action's plan chat without a press, under Prepare drafts and its daily limit; if you keep turning those plans down, the action is paused until **Try again**. **Mute** stops its items; **Retire** ends it, and the row stays.
- Message drafts: Draft a handoff when your chat's context is 70% full or more, and Draft literature notes after a reply fetched web pages. VIKI puts a draft in the message box only when you select it, and sends nothing.
- Saved checks: a trusted project at a new commit your saved checks have not run on, with **Run checks**.
- Inbox suggestions: captures waiting for a destination, with **Triage inbox** and **Suggest destinations**. Nothing in your vault changes until you send the filing draft.
- Chats that need a push. Each has **Open the chat**, and VIKI knows only the chats it has seen since the app started. The kinds:
  - A chat that finished two hours ago or more and that you have not opened (**Ready for you**).
  - A turn with no activity for an hour (**Report**).
  - A turn that failed an hour ago or more in a chat you have not opened (**Report**, with a button that drafts a message asking the chat to carry on).
  - A chat that has failed the same command four times with no edit between and kept failing it for ten minutes (**Report**, with a button that drafts a message asking it to stop and explain).
  - A chat 80 % full or more and quiet for an hour (**Suggestion**, with a button that drafts a handoff).
- Worker chats: under **Running chats**, each worker chat VIKI started reads "Worker in {worktree} — running {time}", with **Open** and **Stop**. **Stop all** ends them too, along with the Bot runs VIKI started.

The start action, such as **Take a look**, shows while the grant is **Ask first**; under **Allowed** VIKI starts the work itself. Most items close once what they report clears or their work has started.

## VIKI's chat

Use **Message VIKI** to ask “What's due?” or “What else?” about current suggestions. Try “Watch pull requests” or “Fewer nudges” to preview a change, then choose **Apply change** to save it. This conversation stays in the current window and clears when you switch vaults or reload. With dictation available, use **Hands-free** (`Alt`+`T`) to ask out loud. The first `Esc` ends hands-free mode and the next closes the panel.

## What leaves this computer

The **What leaves this computer** row controls what Decision may send. **Send level** picks how much: **Titles only**, **Titles and short excerpts (up to 200 characters)** (the default) or **Titles and sections (up to 2,000 characters)**. Add a folder ending in `/` or a tag starting with `#` to **Never send**, and VIKI leaves anything under it out before anything is sent. Select **See the last state sent** to read the exact text, in **Context & loadout**'s **Decision** tab.

Each request also carries the titles of notes changed since yesterday, of items Decision showed you in the last day and of the items you most recently muted or marked wrong, with your recent feedback: titles only, never a note's text. Items for Bot runs, projects, project plans, message drafts, saved checks, inbox suggestions and what VIKI notices elsewhere in the app send only their kind. A waiting chat adds its kind of card and roughly how long it has waited, and a second look adds your chat's title. Card items stay out of every request while **Never send** holds any tag or `kanban/`. A request about a due task or a card also carries the titles of up to eight accepted decisions while **Decisions** is on in **What VIKI watches**, never their reasons or anyone's words.

A chat VIKI starts on its own uses Claude Code and sends what it reads to Anthropic. An inbox suggestion run sends the name, the `captured` value and the first 600 characters of up to 100 captures in `00-inbox/`, and your project names, to Claude. A **Never send** rule for any tag, a folder containing a capture or a folder in `10-projects/` holds those automatic runs.

## How VIKI may reach you

Open **How VIKI may reach you** to set how loud VIKI may be:

- **Listed** adds an item to the launcher's list.
- **Badge** puts a number on the launcher.
- **Nudge** pulses the ring once.
- **Alert** keeps the ring lit until you open the panel.

Badges, nudges and alerts need the Decision model. The same section also sets:

- **Nudges per hour** is the most nudges and alerts in any hour, and 0 means none.
- **Alerts** can be on or off. An alert also needs no quiet hours and a task linked to an active project that is due within 2 hours or overdue.
- **Tell me when I open the related chat or note** holds an item until you open what it is about.
- **Quiet hours**, shared with Routines, hold nudges, alerts and Decision's automatic looks, second looks, project plans, saved action plans, idea runs, saved checks and inbox suggestions. Decision can still start chats to plan or do a due task. It can start a Bot routine only if the routine uses **Stop at a draft**. Quiet hours leave automatic Kanban starts enabled.
- **Topics you stopped** lists the kinds you muted with **Stop these**, each with a way to unmute it.

## What VIKI may do

Open **What VIKI may do** to set its grants:

- **Off** means VIKI doesn't start it.
- **Ask first** offers it as an action on its item in VIKI's launcher.
- **Allowed** lets VIKI start it at its next check, within the daily limit.

Message drafts always wait for you to select them. Each grant line shows its daily limit and today's count, and **More about this**, where a line has it, holds its full rules.

| Grant | What VIKI may start or offer | Default | Daily limit (default, from 0 to 10) | Vault policy |
|---|---|---|---|---|
| **Prepare drafts** | A plan for a due task, in a chat that waits for your approval; message drafts for the chat you have open | **Allowed** | **Daily limit: drafts** (5); **Daily limit: message drafts** (3) | Ordinary or Protected |
| **Start chats to do work** | A chat that does a due task under your normal permission prompts | **Ask first** | **Daily limit: chats** (3) | Ordinary |
| **Start Bots' work** | A seat's one enabled, tested routine set to **Only when a card is waiting** | **Ask first** | **Daily limit: Bot runs VIKI starts** (4) | Ordinary |
| **Look on my behalf** | A plan-mode chat in a trusted project whose changes have sat for a day | **Allowed** | **Daily limit: looks VIKI starts** (3) | Ordinary or Protected |
| **Take a second look at my work** | A plan-mode chat after a long or corrected reply that edited notes | **Allowed** | **Daily limit: second looks VIKI starts** (3) | Ordinary or Protected |
| **Plan next steps for my projects** | A plan-mode chat for a stalled project or overdue tasks | **Allowed** | **Daily limit: project plans VIKI starts** (3) | Ordinary or Protected |
| **Suggest destinations for my inbox** | The inbox's read-only suggestion run | **Allowed** | **Daily limit: inbox suggestion items** (3) | Ordinary or Protected |
| **Run my saved checks** | The saved checks you have run in a trusted project, on its new commit | **Ask first** | **Daily limit: new commits VIKI checks** (3) | Ordinary |

Plan-mode chats wait for your approval before making changes. **Approve** lets the chat carry out its plan. A saved check runs your command with your account's rights in its folder. VIKI runs only checks you have run there before, at most once per commit. Under **Allowed**, **Start Bots' work** starts a seat's routine for a `todo` card that waits for it. A card written during a run or a chat VIKI started gets **Start** instead, unless **Let seats hand work to each other** is on.

Decision can run up to two chats at once. Each counts against its own daily limit. While one is open, Decision waits to start another chat on its own. Saved checks and inbox suggestions can still run. Look for **Started by VIKI** in your session list. **Stop** ends one chat and **Stop all** ends them all. Once you stop a chat, Decision won't restart that item on its own.

Decision starts a Bot through its enabled, tested routine under **Start Bots' work**. Kanban can run up to two automatic cards at once without a routine. A vault card needs your first **Start** before Kanban runs it by itself. A run from a routine you turned on, or from Decision, counts as that Start. Code cards require **Bots work on their own** for automatic starts. Apart from the notice of a Bot whose delivery you turned on, VIKI does not message other chats or people or send to your phone.

When Decision holds a chat under **Allowed**, **Why now** tells you why. You can start it yourself as under **Ask first**. Once you reach the daily limit for that kind of chat, the item offers no start. Chats you start from those items count too.

Set **Pause automatic starts at Claude plan usage** to **Off**, **50%**, **80%** (the default) or **95%**. At or above the threshold, Decision holds its automatic chats, Bot runs, inbox suggestions and idea runs. Automatic Kanban card starts wait too. Look for **Holding** in **What VIKI may do**.

Even with **Off**, these starts wait for Claude Code's first plan usage report after each launch, except that one Kanban card may start first to get it. If you reach your plan limit, they wait until it resets. You can still select **Prepare a plan** or **Start a chat to do it**.

With **Run my saved checks** set to **Allowed**, checks can still run during the pause, even before the first report. These commands can change files and use the network. Quiet hours hold automatic checks. Choose **Ask first** to have Decision wait for you to select **Run checks**.

### Vault policy

In a **Protected** vault, Decision can prepare plans and suggest inbox destinations. It cannot start work chats. In a vault whose policy is **Read-only (existing folder)**, it starts and offers no plan and no work chat. VIKI reads the vault's policy at each check.

## Learning

Open **Learning**, between **How VIKI is doing** and **Data**, to see what VIKI has learned from your answers and turn it on or off. It changes only when and how loudly VIKI speaks up, never your quiet hours, nudges per hour, alerts, muted topics or what VIKI may do. Once it has 20 labels, including at least three positive and three negative, it also learns which questions and topics matter to you. **Show all numbers**, **How well it matches you** and **Each question** show the details.

**Learning** also shows how the work VIKI starts or offers on its own went over the last 30 days. After 10 outcomes of one kind, VIKI stops that kind while fewer than 1 in 4 was approved or used, says so, and offers **Try again**. It also stops raising a kind of second-look finding you turned down 5 times in a row, and offers **Show these again**. None of this changes your grants, daily limits or quiet hours.

**Compare with another model version**, under **Advanced: version and comparison** in the **Decision model** row, asks every new decision of a second version for comparison only, as a second paid call within the same daily cap. **Reset what VIKI learned** starts its numbers over; your decisions and labels stay.

## Weekly check

While some of last week's held-back items are still unlabelled, a **Weekly check** card appears in the launcher panel. Select **Check** to answer up to 10 of them with **Right to hold** or **Should have told me**, or **Skip this week**. **How VIKI is doing** counts what VIKI showed you and how you answered over the **Last 30 days**. **Report a missing suggestion** records a miss at any time.

## Self-improvement

VIKI also offers:

- To turn a chat into a skill
- One of your own skills that fits the chat you're in
- A captured source worth a literature note
- A retro once several items are marked Not useful
- Better wording for one of Decision's own questions

These prepare a draft. **Use this skill** adds its `/` command in Claude Code. In a Codex vault chat, VIKI checks the skill in the current vault and adds a request to use it by path. Nothing is sent until you press Send. Three kinds of vault upkeep (linking two notes, marking an older note as replaced, and archiving a project's ticked tasks) land in **Approvals** as a **Link proposal** or **Upkeep proposal**, only from a vault whose policy is **Ordinary**. Nothing changes until you approve and send the edit. **Daily limit: vault changes** caps them, and 0 turns them off. A reply with new wording offers **Propose this wording**, which sends it to Approvals. Until you decide, each new decision also tries it as a second paid call within the same daily cap. **Approve** switches to it and **Undo** goes back.

## Data

Open **Data** to see **What VIKI keeps** for this vault, each with its count and limit:

- **Decision history**
- **Suggestions**
- **Model calls**
- **Chats VIKI started**
- **Proposals**
- **Learned preferences**
- The **Decision model key**

**Browse and delete** lists decisions, suggestions or model calls; select up to 50 rows with **Delete selected**. **Delete all decision history** removes decisions and reports, every suggestion, every model call and what VIKI learned; its confirmation lists what else changes and what stays.
