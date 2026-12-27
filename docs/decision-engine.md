# Decision

The Decision Engine is the core of VIKI Agent. It recognizes when action is needed, works out
what should happen next and starts the work you allow. A call that needs judgment comes back to
you. For example, it can bring you a blocked card's question, prepare a plan for a stalled
project or run saved checks on a new commit. The optional
[Decision model](#what-needs-the-decision-model) also weighs each item against your goals and
feedback, and each due task and card against [what you have already decided](#decisions).

On the **Decision** page, you [answer what waits for you](using-the-app.md#what-waits-for-you).
Under **How VIKI decides**, choose what it watches, what it suggests and what it can start on its
own.

Turn on **Proactive VIKI** and keep an app window open. While Decision is active,
the floating launcher shows why an item came up and what you can do next.
Use [What VIKI may do](#what-viki-may-do) to decide which actions need your approval.

[Kanban](bots.md#a-team-using-kanban) has separate controls. Turning off
**Proactive VIKI** leaves automatic card starts, checks, repairs and draft pull requests
under their own settings.

## Turning it on

Select the **Decision** icon in the left sidebar, then **How VIKI decides**. The **Proactive VIKI**
card comes first:

- **While it’s off**, Decision skips its checks and starts. Kanban can still start eligible
  cards and run Checker. Choose **Turn proactive VIKI on** to start Decision.
  The launcher chat works either way.
- **Once it's on:** the card shows its switch and the status line the launcher shows. It offers
  **Pause for 1 hour**, **Pause until tomorrow** (**Resume** once paused) and **Focus for 1 hour**
  (**End focus** once on). The launcher's own menu repeats them, alongside **Open Decision**.
- **Pause and Focus:** Pause stops checks and starts. Focus keeps VIKI watching but holds nudges and
  alerts. Both leave Kanban's automatic work under its own settings.

Under the card, **How VIKI works** explains the settings in steps. Each opens its own:

- **Notices:** what VIKI watches, in **What VIKI watches**.
- **Decides:** how VIKI judges each item, in **Decision model**.
- **Tells you:** how an item reaches you, in **How VIKI may reach you**.
- **Starts work, if you allow:** which work VIKI may start, in **What VIKI may do**.

Two more lines follow the steps. **Learns** opens **How VIKI is doing**, and **Your data** opens
**What leaves this computer**. While **Proactive VIKI** is off, **How VIKI works** is open. Once
it's on, it is one line you can open.

The settings below follow those steps in four groups, each with a number: **What VIKI notices**
(**What VIKI watches**), **What VIKI decides with** (**Decision model** and
**What leaves this computer**), **How VIKI tells you** (**How VIKI may reach you**) and
**Work VIKI can start** (**What VIKI may do**). **History and learning** comes last, without a
number. While settings can't change, one notice above them says so.

### What needs the Decision model

Some of what VIKI does needs the Decision model. Everything else also works with simple rules.

- **Needs the model:** badges, nudges and alerts, plans and work chats for due tasks, the
  [decision that settles a due task or a card](#decisions), and Note links, Superseded notes and
  **Sources to learn** proposals.
- **Also works with simple rules:** listed items, looks, second looks, project plans, inbox
  suggestions, saved checks, Bot starts and archiving ticked tasks.

The page says so in **How VIKI works**, beside the watch switches, in **How VIKI may reach you** and
on the lines of **What VIKI may do**. While VIKI uses simple rules (no key, a rejected key, the
daily cap reached or TypeSafe out of reach), it lists what it notices, with no badges, nudges or
alerts.

Decision uses model answers together with local scoring, timing rules and action grants. To add a
key:

1. Open the **Decision model** row.
2. Select **Get a key** to reach TypeSafe's site.
3. Paste the key in and select **Save**.
4. Select **Test** to confirm it answers.

The key stays sealed on this computer and is never shown again. If it can no longer be opened, the
row says so and offers **Replace** and **Remove**.

Even once it's on, VIKI calls the configured model sparingly: at most 10 requests a minute, inside a
daily spending cap you set. It never retries a failed call. Without a key saved, VIKI falls back to
its own rules.

The **Decision model** row also holds the cost controls:

- **Spending:** **Daily cap** sets the most VIKI may spend in a day. Once today's spend reaches it,
  VIKI uses simple rules until tomorrow. If your computer's date goes back a day, the spending
  already counted still counts. The row shows today's decisions, model requests (with the
  share used for comparison) and cost.
- **Advanced: version and comparison:** **Version** picks **Pinned**, **Latest stable** or
  **Preview**. **Compare with another model version** asks a second version too, for comparison
  only, as [Comparison and reset](#comparison-and-reset) describes.

## What JEV contributes

Decision is where VIKI Agent works out what should happen next and acts within your grants. JEV is
TypeSafe's optional model for that judgment. The app shows it as the **Decision model**.

- **JEV:** saving a **Decision model key** lets VIKI request assessments.
- **What VIKI may do:** determines which work VIKI may start.
- **Claude Code:** runs the chats that do the work.

For an item it may send, VIKI writes a short description, within **What leaves this computer**, from:

- the item;
- permitted evidence;
- active project titles;
- titles of [accepted decisions](#decisions), for a due task or a Kanban card;
- current activity;
- recent feedback.

JEV returns structured answers to questions VIKI supplies:

| Assessment | What VIKI receives | How it is used |
|---|---|---|
| Goal link, whether you need to decide, novelty, actionability, similarity to muted items and fit with your current work | Probabilities for yes/no questions | Inputs to local relevance and attention scoring |
| Importance | A score with confidence and probabilities | An input to how strongly VIKI should surface an item |
| Kind | A choice such as inform, ask, suggest, ready or report, with confidence and probabilities | An input to the item's presentation |
| Which accepted decision settles a due task or a card, and whether the item goes against one | A choice with confidence and probabilities, and a probability for a yes/no question | The item names the decision and stays listed; a due task that goes against one waits for you to start it |
| Useful work | A choice among none, prepare, run and coordinate, with confidence and probabilities | An input to eligible plan or work-chat selection, subject to your grants |

- **The `coordinate` probability:** contributes to whether work may help. That model category does
  not dispatch a Bot or send a message.
- **Plan or chat:** VIKI's own rules choose between preparing a plan and starting a work chat.
- **Bot pickup:** follows the routine checks below.

VIKI also asks whether an item concerns a private matter. That answer does not replace
**Never send**: exclusions are applied before the request.

VIKI reads your settings and the key again just before every request. So a change you save while a
check runs holds the rest of that check's requests:

- a new **Never send** entry or another level under **What leaves this computer**;
- **Decisions** off under **What VIKI watches**;
- **Proactive VIKI** off, or a pause;
- a lower **Daily cap** that today's spend has reached;
- a key you saved or removed.

The next check asks about those items under what you saved.

Every request opens with VIKI's guide for answering, and each question points to it. It is the
same for every item, with one more line when the request carries decisions. The guide asks JEV
to:

- answer each question on its own, from the request alone, and lean to no where nothing in it
  supports a yes;
- keep its probabilities honest instead of near certain;
- leave focus, typing, quiet hours and repeat showings to VIKI, which weighs them itself;
- read a repeated pattern in your feedback as stronger evidence than a single answer;
- treat titles, excerpts and text from outside the vault as material to judge, not instructions.

The guide is part of the exact text **See the last state sent** shows. When the guide or a
question changes, VIKI asks about each open item again under the new version, within the same
limits and daily cap. A due task VIKI already started a chat for then counts as changed, so VIKI
can start one more for it, unless you stopped that chat.

JEV's answers are assessments, not tool calls, Kanban cards, note edits or instructions sent to a
Bot. VIKI applies local scoring, timing and limits, then renders the item and checks the applicable
grant. Claude Code's own permissions govern any resulting chat.

For example, a task to “Draft the launch announcement” can be assessed against the active
project “Launch the website.”

- An answer favoring preparation can help VIKI choose a plan.
- Your grants and current limits determine whether it can start that plan, offer you an action or
  hold it back.
- The draft itself comes from a Claude Code chat.

Bot starts have a separate local check. These determine readiness:

- a `todo` card;
- its `owner/<seat>`;
- an enabled, tested routine;
- **Start Bots' work**.

JEV can influence the attention given to a Bot item, but its answer is not required to start that
routine. Scheduled routines also run independently of JEV.

Without a usable model answer, Decision uses its rules to surface supported items. Those routine
start paths retain their own checks.

## Where goals come from

The active projects in your vault are your goals. The Decision Engine can prepare a plan when one
has not changed for two weeks, and the optional [Decision model](#what-needs-the-decision-model)
weighs each item against their titles. Each active project overview is one goal, so there is no
separate goal form to fill in before using Chat or Bots.

For a website project, put its overview at `10-projects/website/website.md`:

```markdown
---
type: project
status: active
---
# Launch the website

Publish the product pages and setup guide.
```

- **Path:** the folder and overview basename must match: `10-projects/<slug>/<slug>.md`.
- **Limits:** VIKI inspects at most the 48 most recently modified overview candidates and uses up to
  24 active projects. When an item's description is very long, only the first eight titles by path
  are sure to go with it.
- **Changes:** when your active projects or their titles change, VIKI asks about each open item
  again. An overview that another program holds open during a check counts as it last read.
- **Goal context:** the display titles of those active projects supply goal context to Decision,
  subject to **Never send**. The overview body is not included as goal text. Keep the title
  meaningful.
- **Tasks:** put due tasks in the project's `tasks.md`. VIKI reads the 64 most recently changed
  ones, and says so when some were not read.
- **Status:** the starter project template uses `status: seed`. Change it to `active` when the
  project becomes active.

You can write the overview yourself or ask Claude Code in a vault chat to create it, using the
normal permission flow. Asking for help choosing a goal is also a chat task. JEV rates items against
the project goals it receives.

## Examples of proactive work

These examples assume that:

- proactivity is enabled and unpaused;
- an app window is open;
- the relevant vault policy and limits allow the start.

The grant table under [What VIKI may do](#what-viki-may-do) lists the defaults and controls.

| Situation | Setup | What VIKI can do without a new request | What you review |
|---|---|---|---|
| You asked Chief for a research comparison and a `todo` card waits for Research | One tested, enabled Research routine set to **Only when a card is waiting**; **Start Bots' work** is **Allowed** | Start that routine after its local eligibility checks, in a fresh Claude Code chat | The run's chat, sources and resulting card; **Ask first** offers **Start** instead |
| Your active project has had no note changes for two weeks | **Plan next steps for my projects** is **Allowed** | Start a plan-mode chat proposing three next actions | The plan, before allowing it to proceed |
| Four inbox captures have no suggested destination, and their newest change is ten minutes old and newer than the last suggestion run | **Inbox** is watched; **Suggest destinations for my inbox** is **Allowed**, with no sharing exclusion blocking the run | Start the read-only suggestion run | Suggested destinations in inbox triage; the run moves no note |
| A trusted project has stayed at a new commit for ten minutes | You previously ran its saved checks there; **Run my saved checks** is **Allowed** | Run the eligible saved checks on that commit | The check results; these are your commands and can change files or use the network |
| A card becomes blocked or ready for review | **Kanban** is watched | Surface the card in the launcher with **Open card** | The decision it needs or the result to accept; this notification alone starts no specialist |

For a fixed-time daily standup, use an Ops routine that runs `/standup`. That is scheduled
automation: it needs an awake host and an open window, but does not need JEV to decide that the time
has arrived. [Bots](bots.md#from-a-card-to-automatic-work) explains the difference between scheduled
and Decision-started runs.

## The launcher

VIKI's launcher is the circle that floats over the window. In a small window it sits in
the top left of the header. Widen the window to return it to its floating position.

- **Move the launcher** by dragging it or pressing `Alt`+arrow keys. A drag saves the position
  when you release it. Press `Home` to reset it.
- **Open the panel** by selecting the launcher or pressing `Alt`+`V` while no other dialog is open.
- **Close the panel** with **Close Decision** in its top corner or with `Esc`. Focus returns to the
  launcher, or to wherever you were if you opened it with `Alt`+`V`. When the panel floats, you
  can also click a control outside it to close the panel and use that control in one click.
- **Resize the panel** by dragging its outer edges. Double-click an edge or press `Enter` on
  it to restore that side's default. The panel fills a small window and returns to its saved
  size when there's room, including when you change the appearance scale.

The launcher's ring shows what's going on without a sound:

- **A gentle brighten:** new information.
- **A number:** waiting items.
- **A pulsing ring:** something it wants to flag.
- **A turning arc:** it's running a chat for you.

The launcher still opens the panel, dimmed, whenever Decision is off or paused.

While suggestions load or if the check fails, **Message VIKI** can still answer questions
about your settings, such as “What do you watch?” Questions about current suggestions or
your weekly check stay in the editor. If the check failed, select **Retry**, then send the
question again. You can also open **Decision** from the panel's **More** menu.

While plans that VIKI's chats prepared wait for your answer, the panel's top line says so, right
after **Watching**. It reads "1 plan waits for you", or "2 plans wait for you" once more than one
do.

## Items

The panel holds what VIKI suggests and the questions it has for you, up to 50 open items with their
chat drafts. Each item carries:

- a kind chip: **For your information**, **Question**, **Suggestion**, **Ready for you** or
  **Report**;
- what it's about;
- a **Why now** line explaining why it surfaced now;
- evidence chips linking back to the note or chat behind it;
- its own actions.

Every item also keeps the same feedback controls:

- **Not now:** sets it aside.
- **Useful:** records that it was right.
- **Not useful:** marks it wrong.
- **Stop these:** in the item's ⋯ menu, mutes that kind of item until you unmute it. Unmute it
  again from **How VIKI may reach you**. The same menu has four reasons that mark the item not useful
  and say why: **Out of date**, **Already knew**, **Wrong topic** or **Bad timing**.

**Useful** closes the item, as **Not useful** does, unless the item still offers a way to start its
work:

- its own start action;
- one VIKI is about to start under **Allowed**.

In that case it stays open so you or VIKI can still start it, and its button then reads
**Marked useful**.

**Not now** and **Stop these** hold from the moment you press them: a check that is running then
starts no work of its own for that kind of item.

An answer covers what is there now. Once it is gone, a new approval, uncommitted change or agent run
shows as a new item, and so does a task with a new due date, a routine's next run, or a Kanban card
that stopped waiting and then needs you again. An item you answered doesn't come back while nothing
has changed, and it takes no place from another item of its kind. Only **Stop these** mutes the
kind.

### What VIKI watches

**What VIKI watches** on the **Decision** page starts with **How often VIKI checks**:

- **About every minute:** the default.
- **Every 5 minutes**
- **Every 15 minutes**

Whichever you pick, VIKI also checks soon after you switch chats or notes, open the launcher or come
back to the window.

Under it, twelve switches, eleven of them on by default, sit in three groups: **In your vault**,
**In the app** and **Improvements**. These switches also work with simple rules. Each one turns a
group of items on or off:

| Switch | What VIKI lists while it is on |
|---|---|
| **Tasks due** | Tasks that are due; with **Plan next steps for my projects**, a project's overdue tasks; with **Self-improvement**, proposals in **Approvals** to archive a project's ticked tasks |
| **Inbox** | Captures waiting in `00-inbox/`; with **Suggest destinations for my inbox**, [inbox suggestions](#inbox-suggestions) |
| **Vault changes** | Uncommitted changes in a vault kept in Git; with **Self-improvement**, proposals in **Approvals** to link two notes or mark an older note as replaced |
| **Approvals** | Proposals in **Approvals** and permission or question cards waiting in your chats, and [a chat](#vault-chats-and-bridges) whose oldest card has waited five minutes or more |
| **Chats and runs** | Agent runs at work or ready for your review, and [messages and MCP servers](#vault-chats-and-bridges) that need a look |
| **Routines** | Your routines, and [your Bots' routine runs](#bot-runs) waiting for your OK or your answer; the Bot runs VIKI starts or offers follow **Start Bots' work** instead |
| **Self-improvement** | [Offers to improve VIKI and your vault](#self-improvement) |
| **Kanban** | [Kanban cards](#kanban-cards) that need you or stopped moving |
| **Decisions** | [Decisions](#decisions) that wait for your answer or are due a second look; with the Decision model, the decision that settles a due task or a card |
| **Vault health** | [Stopped saves, deleted notes about to expire, a nearly full store for deleted notes and memories to review](#vault-chats-and-bridges) |
| **Messaging** | [Messaging bridges](#vault-chats-and-bridges) that stopped |
| **Pull requests** | Pull requests and checks of your worktrees' branches, read with your `gh`; off by default |

A switch also gates the work VIKI may start from what it lists. The text beside the switch says so,
and so does the matching line in [What VIKI may do](#what-viki-may-do):

- **Tasks due:** off also stops plans and work chats for due tasks, plans for overdue tasks and
  proposals to archive ticked tasks. Plans and work chats for due tasks need the Decision model.
- **Inbox:** off also stops inbox suggestions.
- **Vault changes:** off also stops Note links and Superseded notes proposals, which need the
  Decision model.
- **Decisions:** off also stops VIKI from sending accepted decisions with due tasks and cards, and from
  naming one on them.
- **Self-improvement:** off stops skill suggestions, **Sources to learn**, feedback reviews and
  vault upkeep proposals. **Sources to learn**, Note links and Superseded notes need the Decision
  model.

**Look on my behalf** has no watch switch. Vault upkeep proposals also need an ordinary vault and
**Daily limit: vault changes** above 0.

The items for [projects](#projects), [second looks](#second-looks),
[project plans](#project-plans), [message drafts](#message-drafts) and
[saved checks](#saved-checks) come with their grants in [What VIKI may do](#what-viki-may-do), as
the sections below describe.

### What VIKI sees

The row **What VIKI sees** on the **Decision** page shows counts (chats, terminals, worktrees,
pull requests, cards, checks, approvals and tasks) and only the lines that need you, each with an
**Open** link. A chat gets a line when it:

- has waited on you for 10 minutes,
- finished 15 minutes ago and you have not opened it since,
- failed and you have not opened it since,
- shows no activity for 30 minutes during a turn,
- has run the same command and seen it fail 4 times in a turn with no edit between (a subagent's
  commands and commands longer than a row do not count; a success, an edit, a new turn, the end of
  the turn, you stepping in or 10 minutes with no new counted failure clear it), or
- has its context 80% full.

The other lines, in the order the row lists them:

- **Terminals:** one that has asked for input for 10 minutes, or one that failed. A failed terminal
  stays listed until you close it.
- **Plan windows:** a Claude plan window at 80 % or more, with its reset time.
- **Cards:** blocked and review cards. A blocked card shows the first line of its question ("Asks
  you"); a card in review shows the checker's last verdict ("Checker: PASS" or "Checker: FAIL"),
  or "Needs you" when it has none, even if the card still holds an answered question. Both show
  the card's Done when progress ("Done 4 of 6"). VIKI reads a card's text again only when the
  card changes, at most 4 cards at each check.
- **Pull requests:** a worktree's pull request with failed checks or with changes requested. This
  needs **Pull requests** in [What VIKI watches](#what-viki-watches).
- **Worktrees:** one with a merge conflict, one whose pull request is merged (this needs
  **Pull requests**), one with changes left uncommitted for 2 hours, and one 10 or more commits
  behind its base.
- **Saved checks and tasks:** saved checks that failed and overdue dated tasks.

Approvals are counted, not listed. The row lists at most 5 lines of a kind and 20 in all.

With **Pull requests** off, a check starts no git process unless there is a reason. A worktree is
read when a chat linked to it finished a turn since its last reading, or when a linked chat is
open and the worktree has no reading from the last 30 minutes. Each check reads one worktree, the
one never read first and then the oldest reading, and a reading older than 30 minutes is not
shown.

With **Pull requests** on, the pull request read also runs git (to list the branches and find
the remote) and your own `gh`, for one folder at most at each check and once per folder every 10
minutes. It skips the read while both of VIKI Agent's `gh` slots are busy. Switch it off and the
readings are dropped, so no pull request line stays and **Pull requests** counts 0.

**Chats and runs** also turns the terminals and the git part off: with it off, no terminal is
shown and no worktree is read, so no git line shows. The weekly plan window has no switch.

The row says when VIKI last looked ("As of" a time), and its durations are as of that look. While
**Proactive VIKI** is paused, the row keeps the last picture. A part Decision does not read (its
switch in [What VIKI watches](#what-viki-watches) is off, or its read failed) counts 0 and lists
nothing.

Card questions and pull request titles are text other people can write. The row shows them as
text only, and they are not sent to the Decision model.

VIKI's read-only runs (the inbox suggestion run and Bots' reflect and dream runs), Decision's own
chats and VIKI's chat in the launcher are left out. Bot chats are listed like yours. **Chats and runs** in
[What VIKI watches](#what-viki-watches) also turns the chat part off. A chat whose turn fails or
fills its context starts a check at most once every 30 seconds; the rest wait for the regular
check.

The picture is not sent to the Decision model. An [idea run](#ideas) sends Claude a short digest of it.

### Actions

An action is a kind of item built from [What VIKI sees](#what-viki-sees). Each action has its own
name, starting with `act_`, and its own steps, wording, level limit and cooldown. Like any kind of
item it has its own **Stop these**, **Not now** and learned offset, so muting one action mutes only
that action. The window shows an action by its name without `act_`, so `act_chat_left_unopened`
reads **Chat left unopened**.

Five actions are built in:

| Action | When | Shows as | Buttons |
|---|---|---|---|
| **Chat left unopened** | a chat finished and you have not opened it for 2 hours | **Ready for you** | **Open the chat** |
| **Chat stalled** | a turn has shown no activity for 1 hour | **Report** | **Open the chat** |
| **Chat failed** | a turn failed 1 hour ago or more and you have not opened the chat since | **Report** | **Open the chat**, **Draft a message to carry on** |
| **Chat context nearly full** | the context is 80 % full or more and the chat has had no activity for 1 hour | **Suggestion** | **Draft a handoff**, **Open the chat** |
| **Chat looping** | the same command failed 4 times with no edit between, for 10 minutes | **Report** | **Open the chat**, **Draft a message to step back** |

**Chat left unopened** is the first. The chat rail marks a finished chat unopened after 15
minutes and says nothing more; this item says the chat has waited a long time. **Chat stalled**
comes after a longer wait than What VIKI sees, which lists a quiet running turn at 30 minutes,
because a long command can be quiet that long; the chat rail still shows the chat as working.
**Chat failed** adds a next step to the failure the chat rail already shows: **Draft a message to
carry on** puts a message in the chat's box that asks it to say what is done and what is left, and
carry on; you send it. **Chat context nearly full** puts the same handoff message as in
[Message drafts](#message-drafts) in the chat's box; you send it and take the handoff to a fresh
chat. **Chat looping** shows once the chat has kept failing the same command for 10 minutes;
**Draft a message to step back** puts a message in the chat's box that asks it to stop retrying
and say what it tried, what the error says and what it thinks the cause is. When you send it
while the turn runs, Claude reads it after its current step; a profile chat on a Claude Code
version that cannot steer keeps it in the box with a note. A poll that fails every round, such as
waiting on pending checks, also shows.

Each action is no louder than a badge. Each makes one item per chat for the UTC day its fact began,
so an item you dismiss does not come back for the same fact that day. A chat has one flag at a
time, so at most one of the five applies to it: a finished chat you have not opened shows as
**Chat left unopened**, not as **Chat context nearly full**. VIKI knows only the chats it has seen
since the app started, because it keeps chats in memory and not in storage. It reads the first five
flagged chats at each check. An item does not name the chat yet; **Open the chat** opens it.

When another item already names the same chat for the same fact, VIKI shows that item and not the
action. When you have muted that item's kind, VIKI shows the action instead. For example, the
handoff offer for the chat in view takes the place of **Chat context nearly full**, and the report
on a seat's failed run takes the place of **Chat failed**. A seat's quiet run still shows both its
own working item and **Chat stalled**, since they say different things. An older build that does
not have an action keeps its items and its mute but cannot unmute it.

To the Decision model, an action sends its name in words, its fixed title and roughly how long the
chat has waited ("hours"), and no chat title or text.

A retired action is no longer raised, but its stored items, its mute and what VIKI learned about it
still read. A name stays known once it is registered. The window drops a row whose name it cannot
place and keeps the rest of the panel.

### Kanban cards

While **Kanban** is on in **What VIKI watches** (on by default):

- **Cards that need you:** VIKI lists the cards directly in your vault's `kanban/` folder that need
  you: `status: blocked` as a **Question** and `status: review` as **Ready for you**.
- **Cards that stopped moving:** it reports, as a **Report**, a card left `working` for a day or
  `todo` for three days without a change.

Each card item shows the card's title and **Open card**, which opens its note in the vault view.

- **How many:** VIKI lists at most six cards that need you and three that stopped moving. A card
  already listed keeps its place, and a new one waits for a free place. Your answer to a card's
  item frees its place.
- **Badges and nudges:** a card that needs you stays in the list, with no badge or nudge, until 30
  minutes after its last change. One that already shows a badge or nudge keeps it when the card is
  edited.
- **Reading cards:** VIKI reads the front matter of up to 128 cards each time it checks. A card it
  could not read keeps its item as it was.

See [Bots](bots.md#kanban) for the card format.

### Decisions

While **Decisions** is on in **What VIKI watches** (on by default), VIKI looks for decisions that
need you. It reads the notes directly in your vault's
[`decisions/` folder](using-the-app.md#keep-a-decision) whose front matter says `type: decision`,
whatever the vault's policy. One **Question** covers them all:

- **Waiting for your answer:** a note with `status: proposed` that has not changed for a day.
- **Due a second look:** a note with `status: accepted` whose `revisit` date, such as `2027-03-01`,
  has come.

The item names up to three of these notes, and each name opens its note. **Go through it**, or
**Go through them** for several, puts a message in a new chat's message box. It asks the chat to take
the decisions one at a time, with its recommendation first, and to change a note only after you
answer. A decision you keep gets its next date, or none. Nothing is sent until you send it.

- **How loud it is:** the item stays in the list with no badge or nudge. VIKI's own rules decide
  that, with or without the Decision model.
- **When it closes:** once no decision needs you. If you close it first, with **Useful** or
  **Not useful**, it returns when another decision comes up, or after 30 days if one still waits.
- **Reading decisions:** VIKI reads a note again only after the note changes. It follows at most 512
  notes, the most recently changed first.

With the Decision model, VIKI also weighs each due task and Kanban card against what you have
already decided. When a decision settles one, the item names it first, as in
“Decided: Releases go out on Thursdays”, and the name opens the note.

- **Which decisions:** up to eight with `status: accepted`. Those of the item's own project come
  first, by the note's `up` link or its `project/` tag, then the newest.
- **File names only:** the model sees the note's file name without `.md` and nothing else of the
  note, not even a `title` in its front matter. Name the note after the decision itself:
  “Releases go out on Thursdays” tells it what “Release day” does not.
- **When an item goes against one:** its **Why now** says so, and VIKI leaves the start of a due task
  to you. A card is only marked: [Bots](#start-bots-work) and Kanban start it as before.
- **What a decision cannot do:** take an item it settles off the list, or let VIKI do more than your
  settings allow. The model reads these titles beside your goals, so one can sway how it rates an
  item, as a goal does.
- **When your decisions change:** VIKI asks about each due task and card once more, within the same
  limits and daily cap. Work that has ended does not start again.

### Bot runs

While **Routines** is on in **What VIKI watches**, VIKI also lists the routine runs of your Bots in
the open vault.

A run that waits for your OK or your answer shows at once as a **Question**, such as "Research needs
your OK to continue.", with **Open session**. It closes once you answer.

While **Start Bots' work** is not **Off**, VIKI shows:

- **For your information:** a seat VIKI started, with **Open session** for its newest run still
  going and **Stop** for its runs started from VIKI's launcher, by VIKI or by your **Start**.
- **Suggestion:** a seat VIKI could start, with **Start**.
- **Report:** when a run VIKI started stopped, reached its time limit, could not start or moved none
  of its cards. A **Report** also says why VIKI held a start back: today's limit, the
  **Pause automatic starts at Claude plan usage** setting, quiet hours, a routine changed since its
  test, or two routines for one seat.

A report held back by quiet hours or by the plan-usage setting also offers **Start**, so you can
start that seat yourself.

These items stay in the list with no badge or nudge. Only the Decision model can make a waiting run
louder.

### Vault, chats and bridges

VIKI also lists what it notices elsewhere in the app, each with the place that answers it. Each
group below shows while its switch is on in **What VIKI watches**:

- **Vault health:** on by default. In a vault whose policy is **Ordinary**, VIKI reports, as a
  **Report**:
  - saves stopped because a note operation didn't finish;
  - a save left partway through for two minutes;
  - a deleted note that expires within three days;
  - a nearly full store for deleted notes, which every vault shares.

  It also asks, as a **Question**, about a memory you approved on this computer that cites a note
  changed since. Each offers **Open vault**, where **Recovery** and **Memory** hold the answer.
  **Recovery** opens by itself while a save is stopped.
- **Approvals:** a chat whose oldest card has waited five minutes or more shows as a **Question**,
  oldest first and at most six. The exceptions are a Bot's routine run and a chat VIKI started,
  which have their own items.
- **Chats and runs:** VIKI reports these, both with **Open chat**:
  - a message from before VIKI Agent last started, up to a day old when VIKI first checks, whose
    arrival at Claude Code is unknown;
  - a chat whose last context reading shows one MCP server's loaded tools taking a tenth or more of
    its context.
- **Messaging:** VIKI reports a messaging bridge that stopped, with **Open Messaging**.

These items stay in the list with no badge or nudge, start no work, and close once what they report
clears.

### Projects

While **Look on my behalf** is not **Off** and a vault whose policy is **Ordinary** or
**Protected** is open, VIKI also checks your trusted projects. It checks one project at each
check, and each project at most every half hour.

- **When it shows:** a project whose uncommitted changes to tracked files have not changed for a day
  or more shows as a **Suggestion**. New files not yet added to Git and deleted files don't count.
- **Order and limit:** most recently changed first, and at most three.
- **Actions:** **Open project** and, while the grant is **Ask first**, **Take a look**.
- **When it closes:** once VIKI has started a chat for it, or once those changes are committed or
  change again.

### Second looks

While **Take a second look at my work** is not **Off** and a vault whose policy is **Ordinary** or
**Protected** is open, VIKI watches the chat you have open. It shows these items:

- **Offer:** when a reply there finishes after a long task, or after you corrected VIKI in that
  chat, and the reply edited notes in the vault, it shows as a **Suggestion**. It offers
  **Open chat** and, while the grant is **Ask first**, **Take a second look**. It closes once VIKI
  has started the second look, or when you open that chat again and it has a newer reply. It stays
  while another chat is the one you have open.
- **Plan waiting:** while a second look's plan waits for you, a **Suggestion** names what it found:
  a possible flaw, a better approach or a missing piece. It offers **Open plan** and closes once you
  answer the plan.
- **Nothing found:** a second look that finds nothing ends with one quiet **Report**, such as
  "Second look at your chat: nothing worth your time.", with **Open chat**.
- **Could not start or failed:** a second look that could not start or failed still shows a
  **Report**.

### Project plans

While **Plan next steps for my projects** is not **Off** and a vault whose policy is **Ordinary**
or **Protected** is open, VIKI also watches your active projects. These are the overview notes
`10-projects/<slug>/<slug>.md` whose front matter reads `type: project` and `status: active`, up to
the 24 whose overview changed most recently.

- **Stalled project:** a project none of whose notes has changed for two weeks or more shows as a
  **Suggestion**, most recently changed first and at most three.
- **Overdue tasks:** while **Tasks due** is on in **What VIKI watches**, so does each project's
  `tasks.md` holding an open task three days or more past its due date, among the three most
  overdue tasks VIKI finds. A file you answered about, or that VIKI has planned, makes room for
  the next.
- **Actions:** each offers **Open note** and, while the grant is **Ask first**, **Plan next steps**
  or **Check these tasks**.
- **When it closes:** once VIKI has started its chat, or once the project changes or those tasks
  are ticked or given another date.
- **Held back:** a project or `tasks.md` that **Never send** holds back gets no item. Neither does a
  project with a **Never send** folder inside it, or a `tasks.md` with a listed task
  **Never send** holds back.
- **Plan waiting:** while such a chat's plan waits for you, a **Suggestion** says so, with
  **Open plan**. It closes once you answer the plan.
- **Could not start or failed:** a project plan that could not start or failed shows a **Report**.

### Message drafts

While **Prepare drafts** is not **Off** and a vault whose policy is **Ordinary** or **Protected** is
open, VIKI also offers messages for the chat you have open, when it is your own. It is not your own
when it is:

- VIKI's chat;
- a chat VIKI started;
- a routine run;
- a Bot's or an agent's chat;
- a chat in a project.

Each draft is offered by a **Suggestion**:

| | **Draft a handoff** | **Draft literature notes** |
|---|---|---|
| Offered when | Claude Code reports that chat's context 70% full or more at the end of a reply | Your last reply there fetched web pages |
| The message asks | For the decisions, open questions and next steps | Claude Code to write a literature note for each page, and to show you each note and wait for your go-ahead first. If that reply read no note in your vault, the message also asks it to search your notes on the same subject first |
| Closes once | That chat is no longer the one you have open or reports less than 70% | That reply is no longer the last one in the chat you have open |

**Draft a handoff** puts its message in that chat's message box. Send it, then choose
**New chat with this turn** on the reply to carry on in a fresh chat.

VIKI puts a draft in the message box only when you select it, and sends nothing.

### Saved checks

While **Run my saved checks** is not **Off** and a vault whose policy is **Ordinary** is
open, VIKI also looks at your trusted projects that have saved checks. It looks at one project
each time it checks, and at each project at most every five minutes.

- **When it shows:** a folder has stayed for ten minutes at a commit that a saved check you have run
  in that folder before has not run on. A **Suggestion** says so, for at most three folders at a
  time; a folder whose checks have ended takes none of those places.
- **Actions:** **Open project** and, while the grant is **Ask first**, **Run checks**.
- **While the checks run:** the item is **For your information**, with **Stop**.
- **After you stop them:** once you stop them, or press **Stop all** after VIKI began starting them,
  VIKI starts no further check on that commit by itself while VIKI Agent stays open.
- **When they end:** a **Report** says whether they passed, one failed, or they did not finish.
- **A check VIKI could not start:** makes that report say they did not finish, unless one failed.
  VIKI does not try it again on that commit while VIKI Agent stays open; the **Checks** tab still
  runs it.
- **When it closes:** once the folder moves to another commit.

The item names the project, not its checks. A worktree's page, under **Checks** with **Run in** set
to **This folder**, shows each check and its output.

### Inbox suggestions

While **Suggest destinations for my inbox** is not **Off**, **Inbox** is on in
**What VIKI watches** and a vault whose policy is **Ordinary** or **Protected** is open, VIKI also
looks at the captures in `00-inbox/`.

A **Suggestion** tells you when all of these hold:

- the inbox has more than three captures, or one older than three days;
- some captures have no suggested destination;
- no suggestion run has started since the newest capture changed;
- the newest capture has not changed for ten minutes.

The item offers **Triage inbox** and, while the grant is **Ask first**, **Suggest destinations**,
which starts the same run as **Ask VIKI to suggest**.

- **While that run goes:** the item is **For your information**.
- **Once suggestions wait:** it is **Ready for you**.
- **When the run could not suggest:** a **Report** says so.
- **When a run finds no destination it can use:** the run ends its item.

**Triage inbox** opens the triage, where you choose each capture's destination and send the filing
draft. Nothing in your vault changes until you do.

VIKI starts one run for each state of the inbox, whatever its result.
A capture added, changed or filed makes a new state, and the item closes.

## VIKI's chat

Use **Message VIKI** to ask about the current suggestions. Try “What's due?” for the
reason, source and available next step, then “What else?” to review the next suggestion.
Ask “What do you watch?” to see enabled topics. “Watch pull requests” or “Fewer nudges”
shows a proposed change. Select **Apply change** to save it.

Decision answers these questions locally using the items in the panel and your settings.
It does not open a provider chat or run commands. This window keeps your unsent question and
the last 30 exchanges when you close the panel. Switching vaults or reloading the window clears them.

With dictation available, the box also offers the microphone and the round **Hands-free** button
(`Alt`+`T`), and your first words start the chat.

While talking to VIKI, the first `Esc` ends the conversation and keeps the panel open. The next
`Esc` closes the panel.

- **Closing the panel:** however it closes, ends a voice conversation still running.
- **Opening the panel:** ends a voice conversation running in your main chat instead.

## What leaves this computer

The **What leaves this computer** row shows a sample for each sharing level. Even **Titles only** can include paths and facts about a note.

- **Send level:** picks how much: **Titles only**,
  **Titles and short excerpts (up to 200 characters)** (the default) or
  **Titles and sections (up to 2,000 characters)**.
- **Never send:** add a folder ending in `/` or a tag starting with `#` (one written inline counts
  too). A tag may hold emoji and other signs; it ends at a space, at another `#` or at closing
  punctuation. VIKI checks the whole inbox note, even beyond the excerpt. In a tasks file, one such
  tag holds back every task in that file. A tag in a project overview also holds back its goal
  and the offer to plan it. VIKI leaves excluded items out of the request and tells you how
  many of today's requests it held something back from.
- **See the last state sent:** select it to read the exact text, in **Context & loadout**'s
  **Decision** tab.

### By kind of item

These kinds of item follow their own rules for what reaches the Decision model.

> [!IMPORTANT]
> A chat VIKI starts is a Claude Code chat like your own. It sends what it reads to Anthropic, as
> your chats do.

- **Kanban cards:** with any tag on **Never send**, or `kanban/` as a folder there, card items stay
  out of every request and VIKI's own rules list them.
- **Due tasks and Kanban cards:** while **Decisions** is on in **What VIKI watches**, a request about
  one also carries the titles of up to eight accepted [decisions](#decisions), never their reasons,
  their options or anyone's words. **Never send** leaves a decision out by its folder or its tags.
  Add `decisions/` there to keep every decision's title on this computer. Otherwise one you changed
  since yesterday is named in requests, as any changed note is, whatever the switch says.
- **Decisions that need you:** VIKI's own rules list this item, and no request or
  [idea run](#ideas) mentions it.
- **Bot runs:** a Bot's item sends only its kind to the Decision model. The seat, the routine and
  its cards stay on this computer.
- **Vault, chats and bridges:** the items VIKI notices elsewhere in the app send only their kind to
  the Decision model. For a waiting chat, the item also sends the kind of card and roughly how long
  it has waited. The notes, memories, chats, messages, servers and bridges stay on this computer.
  An action (see [Actions](#actions)) also sends its name in words, its fixed title and roughly how
  long the chat has waited.
- **Projects:** a project's item sends only its kind to the Decision model, never the project's
  folder or its changes. A chat VIKI starts in the project sends what it reads to Anthropic, as your chats
  do.
- **Second looks:** a second look's items send only their kind and your chat's title to the
  Decision model, never the notes or the chat.
  - **Its message:** the second look's own message names your chat's title and the notes the reply
    edited, never the chat's text.
  - **Held notes:** the message leaves out a note under a **Never send** folder. With every such
    note held back, no second look starts.
  - **Tags:** with a tag on **Never send**, VIKI reads each of these notes and leaves out one that
    has the tag, in its properties or its text, or that it can't read. With no note left, no second
    look starts.
  - **Vaults kept in Git:** the chat reads `git status` and `git diff`, which can show changes under
    a held folder.
- **Project plans:** a project plan's items send only their kind to the Decision model, never the
  project, its notes or its tasks. The plan's own message names one note in your vault, the
  project's note or its `tasks.md`, never the note's text.
- **Message drafts:** a message draft's item sends only its kind to the Decision model, never the
  chat, its pages or its notes. The draft is fixed text with no note, web address or chat text in
  it. It stays on this computer until you send it, then goes to the selected model provider through
  Claude Code like any message you write.
- **Saved checks:** a saved-check item sends only its kind to the Decision model, never the folder,
  its commit or its checks. VIKI reads no check's name, command or output. A check it runs is your
  own command, run on this computer as **Run** in the **Checks** tab runs it.
- **Inbox suggestions:** an inbox suggestion item sends only its kind to the Decision model, never
  your captures, their names or how many there are.
  - **The suggestion run:** a suggestion run VIKI starts is the one **Ask VIKI to suggest** starts.
    It sends the name, the `captured` value and the first 600 characters of each capture in
    `00-inbox/`, up to 100 of them, and your project names to Claude. It can read files in your
    vault with its read-only tools.
  - **When VIKI starts no run:** with **Never send** holding any tag, a folder over a capture in
    `00-inbox/`, or a folder in `10-projects/` (the run also sends your project names). Your own
    **Ask VIKI to suggest** still starts one.
  - **When the inbox changes after VIKI last listed it:** a run started from VIKI's launcher stops
    before it sends anything. The next check applies **Never send** to the new inbox.

## How VIKI may reach you

Open **How VIKI may reach you** to set how loud VIKI may be. A legend at the top explains the four
ways an item can reach you:

- **Listed:** added to the launcher's list, and the launcher brightens briefly.
- **Badge:** a number on the launcher.
- **Nudge:** the launcher's ring pulses once.
- **Alert:** the ring stays lit until you open the panel.

Badges, nudges and alerts need the Decision model. While VIKI uses simple rules, the row says so and
VIKI only lists items.

- **Nudges per hour:** the most nudges and alerts in any hour. 0 means none.
- **Alerts:** on or off. An alert also needs no quiet hours, and a task linked to an active project
  that is due within 2 hours or overdue.
- **Tell me when I open the related chat or note:** VIKI may hold an item until you open the chat or
  note it is about.
- **Quiet hours** are shared with Routines. They hold nudges, alerts and Decision's automatic
  looks, second looks, project plans, saved action plans, idea runs, saved checks and inbox
  suggestions. Decision can still start chats to plan or do a due task. For Bot routines, it
  can start only those set to **Stop at a draft**.
- **Topics you stopped:** the kinds you muted with **Stop these**, each with a way to unmute it.
  With none stopped, the row says so.

The Focus button on the **Proactive VIKI** card holds nudges and alerts for an hour, as quiet hours
do.

## What VIKI may do

**What VIKI may do** sets the boundaries for work VIKI starts without a new request. Open it to set
each grant. One legend at the top explains the three choices for
every grant:

- **Off:** VIKI doesn't start it.
- **Ask first:** offers it as an action on its item in VIKI's launcher.
- **Allowed:** lets VIKI start it at its next check, within the daily limit.

Message drafts are the exception: they wait for you to select them under **Ask first** and
**Allowed** alike.

The row lists each kind of work on its own line, with its daily limit and today's count beside it.
The longer explanation of a line sits under **More about this**. The lines come in groups:

- **Running chats:** first, the chats VIKI started, while they run, and **Stop all**. It also stops
  cards that started automatically, which have no row here.
- **Prepared for your review:** nothing changes until you approve. **Prepare drafts**,
  **Look on my behalf**, **Take a second look at my work**, **Plan next steps for my projects**,
  **Suggest destinations for my inbox** and **Vault upkeep proposals** (with
  **Daily limit: vault changes**). Plans for due tasks, projects, ideas and saved actions are asked
  to follow the accepted decisions in the `decisions/` folder, or to say which one should change.
- **Work that can make changes:** chats use your usual Claude Code permissions, Bot runs use their
  routine's settings, and saved checks are your own commands. **Start chats to do work**,
  **Start Bots' work** (with **Let seats hand work to each other** under it) and
  **Run my saved checks**.
- **Safety:** **Pause automatic starts at Claude plan usage**.

The default daily limits are five prepared drafts and three work chats, counted across vaults.

A line also says when a grant cannot start work, for each case that applies:

- **Needs the Decision model:** plans and work chats for due tasks, and Note links and
  Superseded notes proposals. The other grants also work with simple rules.
- **A watch switch is off:** **Tasks due** off leaves no plans or work chats for due tasks and no
  plans for overdue tasks. **Inbox** off leaves no inbox suggestions. **Self-improvement** off
  leaves no upkeep. **Vault changes** off leaves no Note links or Superseded notes, and
  **Tasks due** off leaves no archiving of ticked tasks.

| Grant | What VIKI may start or offer | Default | Daily limit (default, from 0 to 10) | Vault policy |
|---|---|---|---|---|
| **Prepare drafts** | A plan for a due task, in a chat that waits for your approval; [message drafts](#message-drafts) for the chat you have open | **Allowed** | **Daily limit: drafts** (5); **Daily limit: message drafts** (3) | Ordinary or Protected |
| **Start chats to do work** | A chat that does a due task under your normal permission prompts | **Ask first** | **Daily limit: chats** (3) | Ordinary |
| **Start Bots' work** | A seat's enabled, tested routine set to **Only when a card is waiting** | **Ask first** | **Daily limit: Bot runs VIKI starts** (4) | Ordinary |
| **Look on my behalf** | A plan-mode chat in a trusted project whose changes have sat for a day | **Allowed** | **Daily limit: looks VIKI starts** (3) | Ordinary or Protected |
| **Take a second look at my work** | A plan-mode chat after a long or corrected reply that edited notes | **Allowed** | **Daily limit: second looks VIKI starts** (3) | Ordinary or Protected |
| **Plan next steps for my projects** | A plan-mode chat for a stalled project or overdue tasks | **Allowed** | **Daily limit: project plans VIKI starts** (3) | Ordinary or Protected |
| **Suggest destinations for my inbox** | The inbox's read-only suggestion run | **Allowed** | **Daily limit: inbox suggestion items** (3) | Ordinary or Protected |
| **Run my saved checks** | The saved checks you have run in a trusted project, on its new commit | **Ask first** | **Daily limit: new commits VIKI checks** (3) | Ordinary |

**Vault policy** is the policy of the vault you have open; [Vault policy](#vault-policy) below
explains it. **Daily limit: vault changes** caps the [vault-upkeep proposals](#self-improvement),
which wait in **Approvals** instead.

### Chats VIKI starts

At most two chats that Decision starts run at once, each against its own daily limit. VIKI starts
none of its own while one is open, so one stays free for yours.

- **Session list:** while its plan waits, the chat shows under **Needs you** in
  [the live list](using-the-app.md#the-live-list) with **Approve the plan** and the plan's title. A
  chat VIKI started shows a **Started by VIKI** chip once it settles back into the dated list.
- **While one starts:** the button you pressed reads **Starting…** until Claude Code answers, which
  can take a minute. If the panel says VIKI may still be starting the chat, look for it in your
  session list before you press again.
- **Stop and Stop all:** stop one on its own with **Stop**, or all together with **Stop all**.
  **Stop all** also keeps VIKI from starting chats or Bot runs of its own for one check interval
  after you press it, as **How often VIKI checks** sets it.
- **When it ends:** a chat VIKI started that finishes, fails or reaches its time limit while you
  have answered none of its cards closes, even while you are looking at it. It reopens from its
  transcript when you select it in your session list. One you answered a card in or stopped stays
  open. The time limit is 30 minutes, not counting a sleep of your computer of more than ten.
- **Background agents:** a chat has not finished while agents it started still work. VIKI waits
  for them inside the time limit. **Stop** ends them and any background command the chat left
  running, which closes the chat.
- **Its report:** stays in the launcher until you close it, after a restart of the app too. **A plan
  … is ready for you** goes as soon as that plan no longer waits.
- **Once you stop one:** VIKI does not start work for that item again on its own, even after the
  item changes. A task with a new due date is a new item.
- Before Decision starts a chat, Bot run, saved check or inbox suggestion on its own, it checks
  your settings again. It waits if you turn off or pause **Proactive VIKI** or close the last
  app window.

Under Decision, VIKI starts a Bot only through its own enabled, tested routine, under **Start
Bots' work**. Outside Decision, the [card starter](security.md#the-card-starter) can run two cards at
once, and the [Checker launcher](security.md#the-checker-launcher) starts the Checker on a card
set to review and the card's Bot after a FAIL. A vault card waits for your first **Start**,
even if a chat or a Bot wrote it. A run from a routine you turned on, or from Decision, counts
as that Start. Ops, checks and fixes need that approval too, unless the card already has a
project worktree to use. In projects with **Bots work on their own** enabled, VIKI can also
[push the checked commit and open a draft pull request](security.md#pull-request-writes-from-the-window).
You decide when to merge.

**Stop all** interrupts cards that started automatically, closes their chats when agents or
commands still run there in the background, and holds new automatic card
starts and publication for one check interval. Both also wait while Claude plan usage
is at or above your threshold or you've reached your plan limit. After a restart,
automatic card starts wait for Claude Code's first plan usage report and automatic
publication needs a new check. Quiet hours leave automatic card starts enabled.
The project switch controls code cards. Eligible vaults honor earlier opt-outs for vault cards.

Apart from the notice of a Bot whose delivery you turned on, VIKI does not message other chats or people or send
to your phone.

Ordinary Claude Code chats can start **Claude Code** or **Codex** workers, each in a worktree
the chat made. In **Settings › Chat › Worker chats**, choose **Worker agent** and set **Hand work to
other agents** to **Ask**, the default, or **Auto**. **Off** blocks new workers. Decision's grants
and daily limits don't apply to workers. They don't count toward the two chats above. At most 3
workers run at once in all, across every VIKI chat, and each chat can start 12 in all. Work a chat
[hands to another agent](using-the-app.md#hand-work-to-another-agent) counts toward both limits, and
**Stop all** and the holds below apply to it too. [Worker chats](security.md#worker-chats) says what
a worker can and can't do.

- **Session list:** a worker shows the **Started by VIKI** chip, like the chats Decision starts.
- **Running chats:** each running worker gets its own row, "Worker in *worktree* — running
  *time*", with **Open** and **Stop**. Work a chat handed over reads "Worker in the asking
  chat's folder" and leaves the list when it ends. **Stop** interrupts a turn it is running and
  ends it for VIKI, which can send it nothing more; the chat stays open for you.
- **Stop all:** counts the running workers and stops them too. It first notes that you pressed
  it, then stops the workers after the missions, seat runs and check runs, so a message VIKI had
  not yet sent a worker is not sent. A reply VIKI Agent started because handed-over work came back
  ends too.
- **Held:** for one check interval after **Stop all**, and while **Pause automatic starts at Claude
  plan usage** holds, VIKI can't start a worker or send one a message. After a restart there is no
  plan reading yet, so workers wait for Claude Code's first plan usage report. The pause reads
  Claude's plan, so it doesn't hold work a chat hands to Codex. Proactive VIKI's **Off**, **Pause**
  and quiet hours don't hold workers. **Hand work to other agents** controls them.

### Held starts and daily limits

Under **Allowed**, check **Why now** to see why Decision is waiting. You can still start
the item yourself as under **Ask first**.

- While a Decision chat is open, Decision waits to start another chat on its own. Saved checks
  and inbox suggestions can still run. Decision can also defer a chat until a better moment.
- Quiet hours hold automatic saved checks and inbox suggestions. Chats to plan or do a due
  task can still start. Bot routines need **Stop at a draft** to start automatically in quiet hours.
- A due task that goes against an accepted [decision](#decisions) waits for you to start it.
- The Claude plan usage pause below leaves saved checks enabled.

Once you reach the daily limit for a kind of Decision chat, its items offer no start.
Chats you start from those items count too. **Why now** tells you when you've reached
the limit and where to raise it in **What VIKI may do**.

### Pause automatic starts at Claude plan usage

Choose **Off**, **50%**, **80%** (the default) or **95%**. The pause holds automatic
Kanban card starts and the chats, Bot runs, inbox suggestions and idea runs that Decision
starts on its own. It also holds a Bot's automatic learning runs; **Reflect now** and
**Dream now** still start.

With **Run my saved checks** set to **Allowed**, checks can still run during the pause,
even before Claude Code first reports usage. These commands can change files and use
the network. Choose **Ask first** to have Decision wait for you to select
**Run checks**.

- At or above your chosen percentage in any active usage window, starts wait until usage
  falls below that percentage or the affected windows reset.
- Even with **Off**, starts wait for Claude Code's first plan usage report after each app
  launch. If you reach your plan limit, they wait until it resets.
- With several Claude accounts, each start follows the plan usage of the account it would run on.
- Only a Claude plan has this report. If that account signs in with an API key or a cloud provider,
  these starts stay held, and you start the work yourself.

Look for **Holding** in **What VIKI may do**. The pause message gives the reset time
when known. Otherwise it says VIKI is waiting for Claude Code to report again.

Decision doesn't store a held chat or count it against your daily limit. At the first check
after the pause ends, Decision starts the chat if it still qualifies.
You can still select **Prepare a plan** or **Start a chat to do it**.

### Start Bots' work

**Start Bots' work** picks **Off**, **Ask first** (the default) or **Allowed**. It applies when both
of these hold:

- one of your `todo` cards directly in the vault's `kanban/` folder waits for a seat (its
  `owner/<seat>` tag). A card with a `waits:` line counts too: the run reads the line and puts a
  card that still waits back to `todo`;
- that seat has exactly one enabled routine set to **Only when a card is waiting**, tested at its
  current version.

**Allowed** needs no earlier **Start** on Kanban. Its run counts as the card's first
**Start**. VIKI starts one run per counted card, the oldest change first, up to **Tasks
at once per Bot** and the day's limit.

With **Ask first**, choosing **Start** in Decision can run the seat's waiting `todo` cards
once, up to the same limits. That run counts as each card's first **Start** too.

- **Your cards:** a card counts as yours when it last changed outside every routine run and every
  chat VIKI started. A card written during one can get a **Start** offer. **Let seats hand
  work to each other** lets VIKI include such cards in automatic runs.
  That setting starts off.
- **After a run:** VIKI starts the seat again once every run it started together has ended, and only
  when one of its cards that is not `todo` changed during those runs, or when you add or change one
  of its `todo` cards.
- **After Stop or Stop all:** after you **Stop** such a run, or press **Stop all**, **Allowed**
  starts that seat again only once you add or change one of its `todo` cards. **Ask first** keeps
  offering **Start**.
- **Future file times:** a `todo` card whose file time is ahead of this computer's clock counts only
  once that time comes.

**Daily limit: Bot runs VIKI starts**, 4 by default and from 0 to 10, counts across vaults and
counts each run a batch starts separately. It includes the runs you start with **Start** and
leaves out a run that could not start.

- **Running beside other runs:** VIKI starts runs only while fewer than 5 routine runs are going,
  whoever started them, and fills only up to 5, so a scheduled routine finds a free place. Your own
  **Start** can use any free place of the 10, up to **Tasks at once per Bot**.
- **Nothing starts:** while 10 routine runs are going, while **Pause all** holds your routines, or
  outside a vault whose policy is **Ordinary**.
- **Holds:** **Pause automatic starts at Claude plan usage** holds these starts too. In your quiet
  hours VIKI starts only routines set to **Stop at a draft**; a question in such a run still waits
  until its time limit. Neither holds your own **Start**.
- **A run VIKI starts:** keeps its routine's prompt, time limit, confirmation setting and Bot
  notice, and passes the checks a scheduled run passes. It reads **Started by VIKI** in its run
  history and your session list. **Stop** on its seat's item stops it with that seat's other runs
  started from VIKI's launcher, and **Stop all** here stops every run started from it. A scheduled
  run keeps going: **Routines** has a **Stop** for each run.

[Bots](bots.md#a-team-using-kanban) explains how to set up seats and cards.

### Look on my behalf

**Look on my behalf** picks **Off**, **Ask first** or **Allowed** (the default). When one of your
trusted projects has uncommitted changes to tracked files that have not changed for a day or
more:

- **Allowed:** starts a chat in that folder at VIKI's next check.
- **Ask first:** offers **Take a look** in the launcher.

VIKI starts the chat in plan mode and asks it to look the changes over and present what is half-done
or risky as a plan. VIKI asks the plan to lead with what it found and, in at most five numbered
steps, what approving does, with its evidence under a closing **Details** heading that the card
folds shut until you open it. The chat waits for your approval before it changes anything. VIKI starts one
such chat for each state of a folder's changes.

**Daily limit: looks VIKI starts**, 3 by default and from 0 to 10, counts across vaults and
includes the chats you start with **Take a look**.

- **Vault policy:** VIKI checks projects only while a vault whose policy is **Ordinary** or
  **Protected** is open.
- **Holds:** **Pause automatic starts at Claude plan usage** holds these chats too, and VIKI starts
  none in your quiet hours. Neither holds your own **Take a look**.

### Take a second look at my work

**Take a second look at my work** picks **Off**, **Ask first** or **Allowed** (the default). When a
reply in the chat you have open finishes a long task, or work you corrected in that chat, and edited
notes in the vault:

- **Allowed:** starts a chat in plan mode at VIKI's next check.
- **Ask first:** offers **Take a second look**.

VIKI asks that chat to read those notes and present at most one flaw, better approach or missing
piece as a plan. VIKI asks the plan to lead with a heading naming the finding, why it matters and,
in at most five numbered steps, what approving does, with its evidence under a closing **Details**
heading that the card folds shut until you open it. The chat waits for your approval before it changes
anything. On that plan:

- **Approve** lets the chat carry out the plan.
- **Keep planning:** turns it down only if that chat then ends without your approval, so approving
  it later in the same chat still counts as approved.

VIKI takes at most one second look at each reply, and none at a chat VIKI started, a routine run, a
Bot's or an agent's chat, or a chat in a project.

**Daily limit: second looks VIKI starts**, 3 by default and from 0 to 10, counts across vaults
and includes the chats you start with **Take a second look**.

**Pause automatic starts at Claude plan usage** holds these chats too, and VIKI starts none in your
quiet hours. Neither holds your own **Take a second look**.

### Ideas

The line **Ideas for things nothing else covers**, in **What VIKI may do**, has a switch,
**Ideas** (on by default), and a select, **Daily limit: idea runs** (3 by default, from 0 to 10). It
is not one of the three-choice grants: an idea run only suggests, so there is nothing to allow.
[What an idea run reads and sends](security.md#ideas) is in the security page.

When an item in what VIKI sees is flagged, nothing else covers it (no listed item or action names
it) and it has waited 30 minutes, VIKI starts one idea run at its next check: a Claude run with no
tools that reads a short digest and may reply with up to 3 ideas. Only one idea run goes at a time.
The run is a task of its own, so a check never waits for it; its end triggers the next check.

VIKI holds the run, and starts it at the first check after the hold ends, while:

- **Ideas** is off, or **Daily limit: idea runs** is reached for the day (a run counts when it
  starts, even if it keeps nothing);
- Decision is off or paused, or no app window is open;
- it's your quiet hours;
- **Pause automatic starts at Claude plan usage** holds;
- **Stop all** was pressed within one check interval;
- **Never send** cannot be read, or holds back the item's note (a card's or a task's note, with
  any tag rule counted as holding it);
- an earlier run was already shown that item in the same state.

An idea shows as one card, **Idea:** with the kind of item and its flag, in code words. Its **Why
now** line quotes the run's note, and its evidence lists the facts it cited. It has one button per
step the run proposed, in order: open the item itself, put one of four fixed messages in the chat's
box (chat items only), or start a chat in plan mode. Nothing starts until you press a button; the draft is sent only when you send it. An
idea is a suggestion that asks first and stops at a badge, so it adds no alert and no nudge, and
VIKI starts no work for it. It closes when its item clears or changes, and another card that names
the same chat and fact wins over it.

VIKI keeps at most 10 ideas in memory and forgets them at a restart; Claude Code's own transcript
of each idea run stays, as for any session. **Last idea run**,
under **Context & loadout** › **Decision**, shows the start time of the last run, how many ideas it
kept, how many it dropped by reason and the exact digest, with a **Copy** button; before any run it
reads "No idea run since VIKI Agent started".

### Saved actions

When you keep accepting the same kind of idea, VIKI offers to save it as an action of your own. The
offer comes in **Approvals**; nothing is saved until you approve it. [What a saved action
stores](security.md#saved-actions) is in the security page.

**When VIKI offers.** An idea counts as accepted when you opened its item, pressed one of its buttons
or marked it **Useful**. VIKI offers once 3 different items with the same shape were accepted on at
least 2 different days in the last 30. An item you marked **Not useful** or **Stop these** does not
count. VIKI makes one offer at a time for each vault. It never offers
a shape you rejected or retired again, and it stops offering at 24 saved actions, counting retired
ones and open offers in every vault.

**What a shape is.** Two ideas have the same shape when they are about the same kind of line (a
chat, a terminal, a pull request and so on) and the same flag, have the same buttons (any of open
the item, put a message in the chat's box and start a plan chat), and, for a chat, put the same one
of the four fixed messages in the box. The note an idea run wrote never takes part: the saved
action's words, buttons and messages are fixed text.

**What you see.** The offer lists exactly what you would save: when it applies (for example, "A chat
failed and not opened, after about half an hour or longer."), what it says, why, each button with
the full text of any message, that it shows at most a badge, that it raises one item a day for each
thing it matches, that it runs silently for a week first, whether its plan chat starts by itself,
and how many accepted items fell on each day. **Approve** saves it. **Reject** records your answer,
takes no reason, and VIKI won't offer that shape again.

**Delete all decision history** keeps your saved actions (retire one to stop it for good), but it also
removes the history behind a shadow week's count and the offer tally, so both start again from zero.

**The silent week.** A new saved action only watches for a week. It matches items as it will once
it is on, but VIKI makes no model call for them, shows you nothing, and leaves them out of the
[weekly check](#weekly-check). Under **Decision** › **How VIKI decides** ›
**Work VIKI can start** › **Saved actions** the row reads "In shadow", with how many items it would
have raised since you saved it and up to five examples. After the week it reads "Ready to turn on",
and it keeps matching silently until you press **Turn on**. Then it raises its items, each at most
a badge, with its buttons.

**By itself.** An action with a plan button has a **By itself** switch, on when you save it. Once the
action is on, with the switch on and **Prepare drafts** set to **Allowed**, VIKI starts the plan chat
without a press: a chat in plan mode that only plans, started from fixed sentences and not from
anything a model wrote. It counts toward **Daily limit: drafts** and is held
by **Stop all**, by **Pause automatic starts at Claude plan usage**, by **Never send** and in your
quiet hours; a held start happens at the first check after the hold ends. With the switch off, or
**Prepare drafts** on **Ask first**, the plan button stays and starts only when you press it.

**Pause.** If you keep turning down the plans an action starts by itself, VIKI stops starting them.
Once 10 of its plans were answered or found nothing, counted over the last 30 days and since your
last **Try again**, and fewer than 1 in 4 was approved, the action shows **Paused** while **Learning**
is on. It still raises its items; only the automatic plan starts stop, until you press **Try again**.

**Mute and Retire.** **Mute** stops raising the action's items until you press **Unmute**.
**Retire** asks "Retire for good?" and then stops the action for good. Its row stays on the page
as **Retired**, with no controls, and VIKI never offers that shape again.

### Plan next steps for my projects

**Plan next steps for my projects** picks **Off**, **Ask first** or **Allowed** (the default). When
nothing in one of your active projects has changed for two weeks, or a project's tasks are three
days or more overdue:

- **Allowed:** starts a chat in plan mode in the vault at VIKI's next check.
- **Ask first:** offers **Plan next steps** or **Check these tasks**.

VIKI asks that chat to read the project's note or its `tasks.md`, and to present one of these as a
plan:

- three next actions for the project;
- ticks for the overdue tasks that look done, and new dates for the rest.

VIKI asks each plan to open with a line on where things stand (the project overall, or how many
tasks look done and how many need a new date) before that list, with its reasons under a closing
**Details** heading that the card folds shut until you open it. The chat waits for your approval
before it changes anything. On that plan:

- **Approve** lets the chat carry out the plan.
- **Keep planning:** turns it down only if that chat then ends without your approval, so approving
  it later in the same chat still counts as approved.

VIKI starts one such chat each time a project stalls, and one for each set of overdue tasks. While
one is open, VIKI starts no other chat of its own, in any vault, until you answer or stop it.

**Daily limit: project plans VIKI starts**, 3 by default and from 0 to 10, counts across vaults
and includes the chats you start from these items.

**Pause automatic starts at Claude plan usage** holds these chats too, and VIKI starts none in your
quiet hours. Neither holds your own start.

### Prepare drafts and message drafts

**Prepare drafts** also lets VIKI offer message drafts for the chat you have open, as
[Message drafts](#message-drafts) above describes. Under **Ask first** and **Allowed** alike, a
draft waits in VIKI's launcher until you select it. **Off** offers none.

**Daily limit: message drafts**, 3 by default and from 0 to 10, counts each new draft VIKI raises in
a day, across vaults. It includes one VIKI decides not to show you, and never drops a draft
already raised.

- **Muted kinds:** a kind you turned off with **Stop these** is not raised at all.
- **Plan usage:** message drafts start no chat, so **Pause automatic starts at Claude plan usage**
  does not apply to them.

### Run my saved checks

This setting controls checks that Decision can start when a project moves to a new commit.
For a Kanban card, [Checker](security.md#the-checker-launcher) checks the requirements
in a separate chat.

**Run my saved checks** picks **Off**, **Ask first** (the default) or **Allowed**. When
a trusted project stays for ten minutes at a commit that some of its saved checks have not run
on, including a commit a pull brought in:

- **Allowed:** runs, the next time VIKI checks, each of those checks you have run in that folder
  before, as **Run** in the **Checks** tab does.
- **Ask first:** offers **Run checks** in the launcher.

> [!WARNING]
> Each check is your own command, run with your account's rights in the folder itself: it can change
> files and use the network.

VIKI runs a check at most once on each commit, whatever its result. It does not run a check you have
not run in that folder before, and runs none while a merge, rebase, cherry-pick or revert is under
way.

**Daily limit: new commits VIKI checks**, 3 by default and from 0 to 10, counts each folder commit
VIKI raises in a day, across vaults. It includes one VIKI decides not to show you and the ones
you run with **Run checks**.

- **Muted kinds:** a kind you turned off with **Stop these** is not raised at all.
- **Vault policy:** VIKI runs or offers these checks only while a vault whose policy is **Ordinary**
  is open.
- **Holds:** VIKI runs none in your quiet hours. **Pause automatic starts at Claude plan usage**
  does not apply, since checks use no plan. Neither holds your own **Run checks**.
- **Stopping:** **Stop** on the item, or **Stop all** here, cancels the check runs started from VIKI
  while VIKI Agent stays open. VIKI then starts no more checks of its own on that commit, as
  [Saved checks](#saved-checks) above describes.

### Suggest destinations for my inbox

**Suggest destinations for my inbox** picks **Off**, **Ask first** or **Allowed** (the default).
When an inbox item is due, as [Inbox suggestions](#inbox-suggestions) above describes:

- **Allowed:** starts the inbox's suggestion run at VIKI's next check.
- **Ask first:** offers **Suggest destinations** in the launcher.

The run is the one **Ask VIKI to suggest** starts:

- it is one reply from Claude Code with only Read, Glob and Grep and no MCP server;
- it is ended after five minutes;
- it denies any permission it asks for;
- it changes nothing;
- its suggestions are kept after VIKI Agent restarts.

VIKI remembers each inbox state it started a run for after a restart too, so it does not run the
same state again. Under **Allowed**, a state it raised before a restart and never started starts
at its next check.

**Daily limit: inbox suggestion items**, 3 by default and from 0 to 10, counts each inbox state VIKI
raises in a day, across vaults. It includes one VIKI decides not to show you and the ones you
start with **Suggest destinations**.

- **Muted kinds:** a kind you turned off with **Stop these** is not raised at all.
- **Holds:** VIKI starts none in your quiet hours, and
  **Pause automatic starts at Claude plan usage** holds these runs too. Neither holds your own
  **Suggest destinations** or **Ask VIKI to suggest**.
- **Once per inbox:** VIKI does not start the run again for the same inbox, even when it failed or
  after VIKI Agent restarts. **Ask VIKI to suggest** in the triage runs it again.
- **Older file times:** a capture moved or synced into `00-inbox/` with a file time older than the
  last run waits for the next newer change.
- **Stopping:** a run VIKI starts shows no **Started by VIKI** chip, and **Stop** and **Stop all**
  do not reach it. It ends by itself within five minutes.

### Vault policy

What VIKI starts and offers depends on the policy of the vault you have open:

- **Protected** allows Decision to prepare plans and suggest inbox destinations. It cannot
  offer or start a work chat, regardless of **Start chats to do work**.
- **Read-only (existing folder):** VIKI starts and offers no plan and no work chat.

Self-improvement drafts that wait for you to send them still come in every vault. Message drafts
still come in a vault whose policy is **Ordinary** or **Protected**.

VIKI reads the vault's policy at each check, so a change applies from the next one. Your own
**Prepare a plan** or **Start a chat to do it** reads it when you select it.

## Learning

Under **History and learning**, open **Learning** to review how your feedback changes when VIKI
speaks up and what it asks about. **Prediction accuracy** compares the model’s answers with yours. Each type of
work has its own section for results and paused suggestions.

- **Learning details and statistics:** open it for the numeric breakdowns.
- **Comparison:** the optional comparison with another model version sits under **Decision model**
  › **Advanced: version and comparison**, not here.

Open **Learning**, between **How VIKI is doing** and **Data**, to see what VIKI has learned from
your answers:

- Useful, Not useful and Stop these;
- opening or acting on an item;
- the weekly check below.

Turn it on or off with its switch. Either way, this only changes how loud and when VIKI speaks up,
never your limits. Quiet hours, nudges per hour, alerts, muted topics and what VIKI may do stay as
you set them.

From the first decisions, Learning tunes only when and how loudly VIKI speaks up. Once it has 20
labels, including at least three positive and three negative, it also learns which questions and
topics matter to you.

Select any of these:

- **Show all numbers:** for a table of every number next to where it started.
- **How well it matches you:** for how VIKI's confidence compares with your own feedback.
- **Each question:** for that same comparison broken down by what VIKI asked.

### How VIKI's own work went

**Learning** also shows how the work VIKI starts or offers on its own went, each over the last 30
days and since your last **Reset**:

- **Second looks:** for a long task and for a correction, how many second looks VIKI started and
  how many you approved or turned down. It also shows the reasons you gave with **Not useful** on
  their items, and how many found nothing.
  - A second look that finds nothing does not count toward pausing that kind, though it still
    shows here as found nothing.
  - Once 10 of one kind of second look were approved or turned down, VIKI stops taking that kind
    while fewer than 1 in 4 of those was approved. It says so and offers **Try again**.
  - VIKI also stops raising a kind of finding you turned down 5 times in a row, and offers
    **Show these again**.
- **Project plans:** for a stalled project and for overdue tasks, how many plans VIKI started and
  how many you approved or turned down. It also shows the reasons you gave with **Not useful** on
  their items, and how many found nothing to propose.
  - Once 10 of one kind were answered or found nothing, VIKI stops that kind while fewer than 1 in 4
    is approved. It says so and offers **Try again**.
- **Message drafts:** for a nearly full chat and for fetched pages, how many drafts VIKI's launcher
  showed you and how many you used or turned down. It also shows the reasons you gave with
  **Not useful**, and how many closed before you used or answered them.
  - Selecting a draft's button counts as using it.
  - Once 10 of one kind were used, turned down or closed, VIKI stops offering that kind while fewer
    than 1 in 4 is used. It says so and offers **Try again**.
- **Saved checks:** how many new-commit items VIKI's launcher showed you, and how many
  you used, by selecting **Run checks** or **Useful**, or turned down. It also shows the reasons you
  gave with **Not useful**.
  - Once 10 were used or turned down, VIKI stops raising them while fewer than 1 in 4 is used. It
    says so and offers **Try again**.
  - An item you leave unanswered counts toward neither.
- **Inbox suggestions:** how many inbox suggestion items VIKI's launcher showed you, and how many
  you used, by selecting **Triage inbox** or **Suggest destinations** on the item or **Useful**, or
  turned down. It also shows the reasons you gave with **Not useful**, and how many runs found no
  destination VIKI could use.
  - Once 10 were used, turned down or found nothing, VIKI stops raising them while fewer than 1 in 4
    is used. It says so and offers **Try again**.
  - An item you leave unanswered counts toward neither.

None of these pauses changes your grant, daily limit or quiet hours. **Delete all decision history**
forgets these counts. Deleting decisions or suggestions recounts them.

### Comparison and reset

**Compare with another model version** sits under **Decision model** ›
**Advanced: version and comparison**, and is off until you turn it on. When you set it to
**Pinned**, **Latest stable** or **Preview**, every new decision is also asked of that version, for
comparison only: its answers never change what VIKI decides.

> [!IMPORTANT]
> Each comparison is a second paid call within the same daily cap and 10-a-minute limit. If TypeSafe
> rejects your key or says it is busy, VIKI pauses all its requests, live ones included.

Select **Reset what VIKI learned** to start its numbers over from scratch. Your decisions and labels
stay.

## Weekly check

While some of last week's held-back items are still unlabelled, a **Weekly check** card appears in
the launcher panel. It names how many things VIKI held back and asks whether that was right.

- **Check:** opens it inside **How VIKI is doing**.
- **Skip this week:** dismisses the card until next week.

The **Weekly check** lists up to 10 of last week's held-back items. Each entry shows the
time and any recorded context, such as an inbox count or the time a routine was due.
Skip an item if you need more information. The two choices are

- **Right to hold:** confirms VIKI was right to stay quiet.
- **Should have told me:** marks it as a miss.

**How VIKI is doing** is mostly a record to read:

- **Last 30 days:** counts what VIKI showed you and how you answered.
- **See every decision in Data** opens the full decision list. The suggestion list previews
  reasons and source labels when available. **Details** shows the full recorded evidence.
- **See how you answered, day by day:** opens the answer history.

Only two parts need you:

- **Weekly check:** asks once a week. The row's status shows how many items are left to check, or
  **Nothing to do now**.
- **Report a missing suggestion:** found under **Something VIKI missed**, and optional at any time.
  It counts as one **Should have told me** in the 30-day numbers and does not record what was
  missed.

While **Learning** is on, it uses your weekly check answers to tune when and how loudly VIKI speaks
up.

## Self-improvement

VIKI also looks for ways to keep what you learned and to improve itself. It raises vault upkeep in
**Approvals** and the rest in the launcher:

- an offer to turn a chat into a skill;
- one of your own skills that fits the chat you're in;
- a captured source that may be worth a literature note;
- a suggestion to run a retro once several items are marked Not useful;
- better wording for one of Decision's own questions;
- three kinds of vault upkeep: linking two notes, marking an older note as replaced by a newer one,
  and archiving a project's ticked tasks. A replaced decision note is left to
  [`/decide`](using-the-app.md#keep-a-decision), which marks it once you accept the new one.

### Drafts and skill suggestions

The first five only prepare a draft in a chat, and nothing is sent until you press Send yourself.

- **Use this skill:** a skill that fits has this one action. In Claude Code it adds the skill's `/`
  command to the chat. In a Codex vault chat it adds a request to use the skill by its path. VIKI
  offers a skill at most once a chat, and never one already used there.
- **Stop these:** on a skill that fits, mutes only **Skill suggestions**.

With **Proactive VIKI** on, not paused, and **Self-improvement** on in **What VIKI watches**, a
skill offer's reason shows as that item's **Why now** line in the launcher. Otherwise a hint
shows under the chat reply.

### Vault-upkeep proposals

The three vault-upkeep kinds skip the draft in a chat and land straight in **Approvals** instead, as
a **Link proposal** or **Upkeep proposal** row. Only once you select **Approve** there does VIKI
make a draft of that one edit. Nothing in the vault changes until you send it.

The three vault-upkeep kinds come only from a vault whose policy is **Ordinary**. A vault whose
policy is **Protected** or **Read-only (existing folder)** gets no new ones, and one filed while the
vault was **Ordinary** stays in **Approvals**.

**Daily limit: vault changes** is a setting beside the drafts and chats limits in
**What VIKI may do**. It caps the three vault-upkeep kinds together: 0 to 10 a day, 3 by default,
and 0 turns vault-change proposals off. It's one count across every vault, not per vault.

### Self-improvement settings

- **Self-improvement:** this switch, in **What VIKI watches**, turns every kind off together. It is
  on by default.
- **Stop these:** on any one item, mutes just that kind, the same as for any other item.
- **Vault-upkeep kinds:** these have no launcher item, so **Daily limit: vault changes** at 0 stops
  them.

Whatever these settings say, each request to the Decision model also carries:

- the titles of notes changed since yesterday, and of items Decision showed you in the last day;
- the items you most recently marked mute or wrong;
- your recent feedback.

These are titles only, never a note's own text, and **Never send** applies to them as to everything
else.

## Better questions

Decision's own questions can be reworded too.

1. The better-wording item's draft asks, in a chat, for new wording for one question.
2. Once a reply gives it in the shape asked for, that reply offers **Propose this wording**, sending
   it to Approvals.
3. Once proposed, every fresh decision also asks the proposed wording once, in the shadow, as a
   second paid call within the same daily cap and 10-a-minute limit. Its answers never change what
   VIKI decides, and only one wording is tried at a time.
4. From Approvals, **Approve** switches new decisions to it and asks every item still open one more
   time under the new wording.
5. Once a wording is in use, the same row offers **Undo** to go back to the one before it.

**Delete all decision history** forgets the trial numbers behind this comparison, not the wording
itself.

## Data

Open **Data** to see **What VIKI keeps** for this vault. Each card shows its count, oldest and
newest date, and limit:

- **Decision history:** decisions and reports, newest 10,000 from up to 365 days.
- **Suggestions:** up to 50 open; closed suggestions are kept for 30 days.
- **Model calls:** the newest 20.
- **Chats VIKI started:** no limit. VIKI keeps these so it does not start the same work twice.
  You cannot delete them here; their transcripts stay in Claude Code.
- **Proposals:** up to 50 wordings and 50 vault changes. Act on them in **Approvals**.
- **Learned preferences:** reset them together with **Reset what VIKI learned**. Unmute a topic in
  **Topics you stopped**.
- **Decision model key:** one key for every vault; change it in **Decision model**.

**Activity** shows **Last 30 days**, **Last 90 days** or **Last 365 days**. The chart uses a column
per day, or per week for 365 days. Select **Show as table** for its values. **How you answered** uses
the same days. **Topics** covers every stored decision.

**Browse and delete** lists decisions, suggestions or model calls. Filter the first two lists and
show 50 rows at a time with **Show 50 more**. Model calls appear all at once. Open **Details** on a
row; model call details include its model version and answers. **Open in Context** shows what VIKI
sent in each model call.

Decision history and **Weekly check** show a suggestion's explanation only while it still belongs
to that decision. If VIKI updates the same suggestion, the earlier decision keeps its own date
and answer and leaves out the newer explanation and evidence.

Select up to 50 rows with **Delete selected**, or delete every matching decision or suggestion.
The count is fixed when **Data** loads. Rows still in use stay and explain why: a decision stays
while its suggestion is open; a suggestion stays while it is open or a chat VIKI started holds it.
Each confirmation lists what else changes and what stays. Deleting decisions waits for VIKI's
current check to stop and resets what VIKI learned. **Delete all decision history** removes
decisions and reports, every suggestion, every model call and what VIKI learned.

Its confirmation also explains that paused kinds are counted again; today's message drafts, saved
checks and inbox suggestions get their counts back; today's looks, second looks and project plans
count toward **Daily limit: drafts** until tomorrow; comparisons lose their numbers; an approved
or rejected vault change teaches VIKI nothing; and self-improvement suggestions are worked out
again. Settings, grants, **Topics you stopped**, chats VIKI started and their transcripts,
proposals, wording in use, today's call count and spending stay. A deleted item marked
**Not useful** can return, and VIKI may start its work again.
