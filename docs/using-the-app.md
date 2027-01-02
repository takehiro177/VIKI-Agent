# Using VIKI Agent

VIKI Agent is the Decision Engine for an autonomous software factory. Your organization keeps
what it knows, what it decided and why in one Markdown vault.
[Decision](#decision) works out the next step and can start work you allow.
[Bots](#bots) can take a card from a request to a verified result.
To guide the work yourself, start a chat with **Claude Code**, **Codex** or **GitHub Copilot**
in a vault, a trusted project or worktree, or without a folder. A chat uses the selected
agent's tools and permissions. See [Security](security.md) before trusting a project.

## Using your own model

In **Settings › Providers**, check **Current default** and choose how Claude Code gets its model.

- **Claude Code sign-in** uses the Claude plan, API key or cloud provider configured in Claude Code.
- **Magpie routing and providers** lets you choose a model or routing group. Magpie manages provider keys and routing rules.
- **Direct connections** connects to a local LLM server (Ollama on port 11434, LM Studio on port
  1234, or another server on this computer) or to a cloud API, without Magpie.

Claude Code handles tools and permissions for all three options. Other agents use their own
sign-ins and model lists. You can save up to eight Magpie models and direct connections in total.
Choose a model with tool-calling support. Image input and reasoning controls depend on the model.

Adding a model leaves your default unchanged. Select **Use for new chats** beside a saved
model to make it the default and switch new chats to Claude Code. To use it for just one
chat, choose it from that chat's model menu before sending.

### Use Qwen or another model in a chat

A custom model supplies the replies and tool requests. Claude Code remains installed and
manages the conversation, tool execution and permission prompts. The model's serving endpoint
must support streaming replies and tool calling.

For example, add a Qwen endpoint in Magpie, add its model to VIKI and select it for a new chat.
Requests travel from Claude Code through VIKI's local gateway, then Magpie, to Qwen.
You can also add the Qwen endpoint under **Direct connections**. That route uses
Claude Code and VIKI's gateway and skips Magpie; Magpie's routing groups and failover do not apply.
Use the model ID and API format exposed by your serving endpoint.

### Manage routing with Magpie

Select **Open Magpie** in **Settings › Providers** to manage providers, routing
groups and usage. In VIKI Agent's own window, the dashboard opens in VIKI's main content area and
follows VIKI's colors, typography and font size. VIKI's navigation stays available; select
**Back to chat models** to return to **Magpie routing and providers**. In a browser window, Magpie opens
in your system browser.

1. Add providers and, optionally, a routing group in Magpie. Enter provider API keys there.
2. Return to **Magpie routing and providers** and select **Choose a model or group**.
3. Select **List models**, choose a **Magpie model or routing group**, and **Add model to VIKI**.
4. Select **Use for new chats**, or choose that saved model for an individual new chat.

If you enabled authentication for Magpie's gateway, expand **Gateway access key** and enter
that key before selecting **List models**. Otherwise, leave it empty. Provider API keys belong
in Magpie; you do not need to enter them again in VIKI.

Magpie starts when you open its dashboard or use its connection, and VIKI stops it when VIKI begins
to quit. On macOS and Linux, after a crash or a forced kill, a Magpie left running is stopped the
next time VIKI starts, or at a later start or Magpie use if it cannot be identified then; on
Windows it ends with VIKI. If it stops unexpectedly, select **Open
Magpie** to restart it. Installed copies of VIKI Agent include Magpie; a copy run from source
prepares it once with `uv run python scripts/prepare_magpie.py` in the repository folder, then
you open **Settings › Providers** again. Its local ports are 3426 for the
gateway and 3431 for the dashboard; another program using either port prevents startup.
Let VIKI manage this instance's lifetime. Keep Magpie's background-service installation and
self-updates off for the bundled instance; VIKI installers carry its pinned executable.

A routing group can retry requests or switch upstream providers and models. Changes to a
group in Magpie can affect an open chat using that group. Claude Code handles VIKI chat tool
permissions. Magpie's agent configuration and plugins are managed in Magpie.
See [Magpie security and privacy](security.md#magpie-routing-and-management) before using
those features.

Use VIKI's saved connection to route its chats. Changing Claude Code's provider on Magpie's
Agents page can conflict with VIKI's provider checks. Disconnect that Claude Code
configuration in Magpie and run **Check Claude Code** again if VIKI reports a conflict.

### Connect directly without Magpie

For a local LLM server, start it and select **Connect a local model** in **Settings** ›
**Providers**. Choose **Local server** for Ollama or **LM Studio** for its local API.
Claude Code 2.1.281 or later handles the chat tools and permissions. The selected endpoint
runs inference. Changing the URL clears the unsaved key and model.

Under **Direct connections**, open **Add connection**. Enter a name, API base URL, model ID and API key if the server requires one. Choose the
server's API format: Chat Completions, Responses API or Anthropic Messages. Start your local
model server before connecting it. Direct connection keys are encrypted on this computer.

- **List models:** queries available IDs without generating a reply.
- **Test connection** checks a text reply. Your provider may charge for test requests.
- **Test tool calling** checks a simulated call and follow-up with up to two synthetic
  requests. It runs no tools and sends no files from your vault or projects.

Select **Save connection**, then **Use for new chats**, or choose the saved connection from a
new chat's model menu. Saved direct connections appear in the model menu alongside Magpie
models.

### Compact a custom-model chat

`/compact` is Claude Code's built-in command for summarizing a conversation so you can
continue with less context. When Claude Code offers it in the chat's command menu, VIKI
forwards it to Claude Code. Compaction support depends on the selected model and serving API,
even when ordinary chat replies work.

Automatic compaction follows Claude Code's context management. VIKI does not discover your
custom endpoint's configured context limit, and token counting for context checks is an
estimate. A server with a smaller context limit may reject a long conversation before
automatic compaction starts. Request compaction before that limit is reached.

## Chat and approve work

You can [change agents](#choose-an-agent) during a chat. Claude Code and Codex can also
[hand each other work](#hand-work-to-another-agent) and [check changes](#have-a-change-checked).
GitHub Copilot runs ordinary chats. It cannot use VIKI Agent’s app tools, hand work over,
take work as a worker or reviewer, or run Bots. Routines use Claude Code.

### Choose an agent

Select **New session** or press `Alt`+`N` to open a separate tab. Switch back to a draft tab
to finish its unsent message. Before sending, choose your agent beside the
message box and pick a model and effort level from the model menu. On a fresh installation,
the Claude Code menu offers model aliases until a chat reports the available models.
Codex and GitHub Copilot list the thinking levels and default for the selected model. Your choice
applies to the next turn and follows the chat when you reopen it. If you switch to a model
that lacks the saved reasoning level, the agent uses that model's default. In a running Claude Code
chat, a new effort level applies from your next message. If the chat's background agents still
work, it waits for your first message after they finish. Until then a note beside the menu names
the new level, also after a reload. To take it back, pick the current level again.

When you have a trusted project, **Work in** lets you choose where to start. Choose a
project to create a [new worktree](#new-worktree) on your first **Send**. From a chat in
a single project, **New session** selects that project by default. Choose your vault to start
there without creating a worktree.

Open an existing chat from the sidebar to resume it. For a Codex chat, the sidebar uses the
thread name or preview from Codex. If neither is available, VIKI can show the last title it
received or the start of your first message. You can still open a chat listed as **Codex chat**.

To change agents, open the agent menu and choose the agent to continue with. Your draft stays as you typed it. You can choose the new agent's model and
effort before you send. It stays one chat, with one tab and one row in the sidebar. The row shows
the current agent’s logo first. In the chat a line shows where the agent changed, and each
reply shows the logo of the agent that wrote it.

On the next **Send**, VIKI passes what the selected agent has not seen of the chat as background:
the whole chat the first time, and what came after its last reply when you go back to it. Going
back resumes that agent's own session. Failed and stopped replies are labelled as such. Up to
128 KiB goes along. From a longer chat VIKI passes your last message, its reply and your first
message, then the newest ones. It leaves out images and attached vault excerpts.

The chat keeps its trusted folders. The permission mode belongs to the agent: its default from
**Settings** the first time, and the mode it had when you go back to it. The line above the
message box names the agent and its mode before you send.

Finish the active turn and handle pending approvals first, and wait for the agent's own subagents
in the background. Claude Code and Codex can pick up the result of [handed-over work](#hand-work-to-another-agent)
when you switch between them. Wait for the result before switching to Copilot. Commands that the agent you
leave runs in the background stop with the change. Use plain text for the first message after a
change. Retry, edit, fork and **Select for export** work on the messages since the last change.
Each agent keeps its own native history. [Bot chats](bots.md#choose-an-agent-for-a-bot) and
chats that were [handed work](#hand-work-to-another-agent) keep their original agent. Profile
previews and routine runs use Claude Code.

When an agent stops at its usage limit, the card shows the reset time if known.
Choose an available agent on the card to continue. If the message box is empty, VIKI adds a
short request to continue. Nothing goes out until you press **Send**.

### Send a message

- Type a message and press `Enter`. Use `Shift`+`Enter` for a new line.
- In Claude Code or Codex, type `/` to list skills before your first send. Type part
  of a name to filter the list. Click a skill or press `Enter` to add it to your draft.
  This inserts `/<name>`, including in a local LLM chat.
- Once Claude Code or Copilot starts, the menu shows the commands it reports.
- Paste or drop a picture, [attach a file](#attachments-and-turn-actions) or add a reviewed vault excerpt.
- Press `↑` in an empty message box to recall your last message in that chat.
- Select **Stop** or press `Esc` in the message box to interrupt a running reply.

**Also using this vault** names another Claude Code session with the same folder open.
The session may be idle. Expand the notice to see all the session names.

Expand a tool group and select a running shell command to inspect its original text. Long
commands have a truncation marker. The result appears after completion. For all keyboard shortcuts, press `?` outside a text field.

### Permission mode and running agents

Choose **Default chat agent** in **Settings** › **Chat** or **Providers**. The choice applies
to new vault and project chats. Existing chats keep their agent. On both pages, look for
each agent's logo on its card. Use **Providers** to check installation and sign-in status.
In **Chat**, set each agent's permissions, model and effort separately. You can override the
defaults in a chat before sending.

Use the header to choose permissions before your first message or between turns. If you
switch agents while drafting, each keeps its own choice. VIKI remembers the permission
when you reopen a chat. If you send while Claude Code is switching modes, VIKI waits for
the chat to confirm the change. If VIKI can't confirm your choice, your message stays in
the box. Choose a mode in the header and send again.

For Claude Code, choose **Manual**, **Accept edits**, **Auto** or **Plan**. Set the
default in **Settings › Chat › Claude Code permissions** or leave it to Claude Code.
A profile chat keeps its profile's mode. When Claude Code runs agents, select their
count in the header to see their runs in the VIKI panel.

When Claude Code asks for permission, the card shows the command options, web address,
skill arguments or workflow script. VIKI Agent refuses a request if its card text exceeds
16,000 characters. This can happen with an MCP call with a 20 KB body, a long Workflow
script or a long WebFetch prompt. Ask Claude Code to split the request.

### Choose GitHub Copilot permissions

[Install GitHub Copilot CLI and sign in](getting-started.md) before your first chat.
Choose **GitHub Copilot permissions** in **Settings › Chat** for new chats. To change a
chat’s mode between replies, use the header. This ends the running process. Your next
message reopens the same chat with the new mode.

- **Ask** is the default. Copilot can read files in the chat’s folders. VIKI Agent asks
  before edits, shell commands, web requests and calls to MCP servers.
- **Accept edits** also lets Copilot create and edit ordinary files in those folders.
  Commands still ask, even if they only read files.
- **Auto** lets GitHub’s review model decide which steps can run, including changes
  outside the chat’s folders. VIKI Agent asks you about steps it turns down.
- **Full access** lets Copilot use files, run commands and reach the network with your
  account’s permissions without asking, even outside the chat’s folders.

An approved command can change files outside the project. Review the command on the card
before choosing **Allow once** or **Deny**. If a file path leads to another place through a
link, the card shows both. For a question with no choices, select **Other**, type your answer
and select **Submit**.

VIKI Agent tries each new version of Copilot on this computer without your sign-in or plan.
It checks that Copilot asks before each step, once for each version. Your first message after an
update waits for it, usually less than half a minute and at most 90 seconds. A version that
fails cannot run. A version that runs a step without asking in one of your chats is stopped in
all of them. If VIKI Agent cannot try the check, chats stay off unless you turn on **Use
versions that could not be checked** in **Settings › Chat**. Reset keeps this choice. See
[Copilot sign-in and project files](security.md#github-copilot-sign-in-and-project-files).

### Choose Codex permissions

Set the default for new ordinary chats in **Settings › Chat › Codex permissions**. This applies
in every location, including protected and read-only vaults and chats without a folder.
Change permissions in the chat header before sending or between turns. For ordinary chats,
choose the level of access you want.

- **Full access** is the initial default. Codex can run commands, use the network and
  change files anywhere your account can, without asking you first.
- **Ask for approval** lets Codex edit files in the working folder and shared projects.
  Commands start without network access. Review requests for extra access in the chat.
  Check the command and working folder or the proposed file changes before choosing
  **Allow once** or **Deny**.
- **Approve for me** starts with the same sandbox. Codex reviews eligible requests for
  extra access and decides whether to allow them.

Older Codex chats saved with Manual, Accept edits, Auto or Plan reopen with **Ask for
approval**. All three choices allow some edits. Codex changes files directly. VIKI's
own note editor still follows the vault's write policy.

[Codex Bot chats](security.md#codex-bot-permissions) always start in **Full access**
with VIKI Agent checking commands and file changes. **Ask for approval** also shows
you each request that passes these checks. **Approve for me** turns the Bot checks off.
Codex reviews eligible requests and can still ask you to decide.

### Use skills in a Codex chat

To install a Markdown project skill, ask Codex to save `.agents/skills/<name>/SKILL.md`.
For a manual save in a writable vault, select **Draft in vault** on a Markdown code block
and review it in the New note editor.

Start your message with `/<name>` and add your request. VIKI checks up to 256 enabled names
for the chat's folder. It sends matching skills at the start of the first line in Codex's
native format. A reopened Codex transcript can show `$<name>`. If the list is unavailable
or a name is missing, VIKI sends that part of the message as written.

To use an existing Claude Code skill in a Codex vault chat, open **Connectors** and expand
**Vault skills by path**. Choose **Use by path** to add the file's path to your draft.
Check the message before sending. This leaves the file and Codex's native skill list unchanged.
Only skills in this vault appear here. Personal skills and project chats are excluded.

### Send while a reply runs

Use **Steer** or Enter to add a message to a running reply. Codex and Copilot can take text into the
current reply. Claude Code reads a waiting message after the current step.

A message the reply does not take waits under it. VIKI sends it as your next message. This happens, for example, when the reply is just ending. A
worktree made or removed in one of the chat's shared projects does not stop a Codex reply. If the
list of shared folders itself changed, sending a message stops it.

- Up to eight messages can wait in a chat. They are sent in order, each after the reply before it.
- A message still waiting when you choose **Stop** runs next.
- If you close the chat, or its agent stops working, a waiting message is not sent. The chat says
  so, and the text is in **Send history**. A message from another chat has to be sent again there.
- **Stop all** in Decision drops the messages that wait in the chats it stops. One that Claude Code
  has already taken still runs next. In a chat it does not stop, a waiting message is still sent.

These messages are not steered. Each stays in the box, with a note to send it when the reply ends:

- a message that starts with a known slash command
- any message in **Message VIKI**
- any message after you choose **Fork**, until the fork's first message is sent

A profile chat steers too, only on Claude Code 2.1.281, 2.1.332 or 2.1.358. On
any other version, newer ones included, its message stays in the box with a note.

> [!IMPORTANT]
> After an error, stop, disconnect, window close or restart, check **Send history**
> in the chat header’s search panel before resending. It lists the newest message first.
> **Restore text** opens the message for review.

### Hand work to another agent

In an ordinary Claude Code or Codex chat, ask for the other agent by name, for example "Have Codex
write the tests for the parser". The chat's agent hands that part over, goes on with its own part
and uses the result in the same reply. It can also decide to hand over a long part that has its own
files. The work can go to the other agent or to a second chat of the same one, whichever is
installed and signed in when the chat's process starts.

Type `@` in the message box to pick the agent from a list. One that can't take work now says why.
The name goes into your message as plain text, such as "@Codex write the tests for the parser",
and shows with the agent's logo once sent. The chat's agent still decides what to hand over.

After you sign in to the other agent or turn the setting on, close a Claude Code chat and open it
again. In Codex, start a new chat: a Codex chat keeps the tools it began with, so one from before
can't hand work over.

A card in the chat shows the logos of both agents, the title, the time and the other agent's newest
step. It shows the model and the folder too when the chat's agent chose them.

- **When the other agent needs you:** its permission request, question or plan is on the card.
  Answer it there, or in the other agent's own chat.
- **Open:** shows the other agent's own chat beside this one. You can read all of it there and
  write to it. It works in the mode it shows. **Auto** and **Approve for me** work only while the
  setting below is on **Auto** and the chat that asked is in **Auto**, **Approve for me** or
  **Full access**.
- **Stop:** ends that work. What it changed so far stays in the folder.
- **Details:** unfold the card for the task, the last steps and, at the end, the whole result.
- **Give to this chat:** starts a reply that reads a result which still waits (below).
- **Several at once:** the cards stand together under a line with the counts. **Show more** lists
  the ones past the third.

The other agent's chat has the card's title. In the left sidebar it stands right under the chat
that asked, and on the right panel's **Home** tab beside the subagents, with **Open** and **Stop**.

While the chat's agent waits, the chat reads "Waiting for Codex" or "Waiting for Claude Code". If
you write in the chat then, the wait ends and the agent reads your message first. The other agent
goes on working.

When the work fails or stops at a usage limit, the chat's agent also reads the last error the other
chat showed. VIKI Agent keeps that error only until it closes.

If the reply ends before the other agent does, the result comes back by itself. A line in the chat
names the work that ended, then the chat's agent reads the result and answers. That reply uses your
plan like any other. The result waits on the card instead, with **Give to this chat**, when:

- you pressed **Stop** in the chat, or **Stop all**, after the work had ended;
- you closed the chat, or VIKI Agent has started again since;
- no VIKI Agent window was open when the work ended, or the chat's last reply had failed;
- **Hand work to other agents** is **Off**;
- in a Claude Code chat, your plan usage is at its limit or at the one you set in **Pause automatic
  starts at Claude plan usage**;
- a Codex chat is in **Full access**, where nothing would check what a result leads it to do;
- 10 such replies have started since your last message.

One click brings back every result that waits in the chat. Except after a stop, a closed chat or a
restart, they also come back by themselves once the chat's next reply has ended well.

**Stop** in the chat also stops the work it handed over, and so does **Stop all**. Closing the
chat's tab leaves that work running. If VIKI Agent closes first, the card reads "Stopped when
VIKI Agent closed" and nothing starts again by itself. Ask the chat's agent to send the other one on
with it.

**Settings › Chat › Worker chats › Hand work to other agents** decides how it starts:

| Choice | What happens |
|---|---|
| **Off** | Chats hand nothing over. A chat can still read what it handed over before. |
| **Ask** (the default) | A card asks you before the other agent starts. The other agent then asks for permissions as in **Manual** or **Ask for approval**. |
| **Auto** | In a chat that is itself in **Auto**, **Approve for me** or **Full access**, the other agent starts without a card and works in **Auto** or **Approve for me**. In any other mode a card asks you first, as under **Ask**. |

A follow-up to work you already allowed starts without another card. The other agent works in a
mode no wider than the asking chat's, and never in **Full access**. For example, a chat in
**Manual** starts Codex in **Ask for approval**, and a Codex chat in **Ask for approval** starts
Claude Code in **Manual**, whatever the setting says. Codex can edit files in the folder in each of
its modes, as in a chat of its own. From a chat in **Plan**, only Claude Code can take work.
In **Auto** or **Approve for me**, the other agent can push commits or change GitHub without you
seeing it first. It is told to do so only when the task asks for it. Protect important branches on
GitHub.

- **Where it works:** in your chat's folder, at the same time as the chat. It can change what the
  chat can. For a chat that runs in your vault, that includes the projects with **Share with vault
  chats** on, and their worktrees.
- **In one project or worktree:** the chat's agent can give the work just one of those, for example
  the worktree a branch is in. The other agent starts there, follows the instructions there and can
  change nothing else.
- **At the same time:** the chat's agent is told to give the other one separate files, but nothing
  locks a file that both change.
- **Limits:** at most 3 at work over all chats, and 12 from one chat. Worker chats count toward
  both. Giving the same agent a follow-up doesn't count again.
- **What it costs:** each piece of work is a chat of its own and uses that agent's plan and
  usage limits. An agent at its limit is not started, and the card says so. When it gets there
  midway, the card names the time the usage resets, if the agent gives one. **Pause automatic
  starts at Claude plan usage** holds work for Claude Code, not for Codex. Until a Claude Code chat
  has reported your plan usage after VIKI Agent opened, the pause doesn't know it. A Codex chat then
  asks you before each start of Claude Code, also under **Auto**.
- **Who can't hand work over:** chats on a model connection such as a local LLM, Bots, routines,
  profile chats, a chat that was itself handed work, and an agent's own subagents.

#### Have a change checked

Ask for a check by the agent that did not write the change, for example "Have Codex check my
change to the parser". The other agent reads a copy of the folder and can change nothing.
The card says **Reads a copy**, and the result comes back like that of any other work. A chat in
**Plan** can ask Claude Code or Codex for a check.

- **What it reads:** the chat's folder, or the project or worktree the chat's agent names, as it
  was when the check started. That includes your uncommitted work, and the change is there as one
  diff. On a branch of its own, the diff holds everything since the branch left the one it goes
  into. On the main branch, or with no branch checked out, it holds only what is not committed yet.
- **What the copy leaves out:** files Git ignores, such as build output or `.env`, and the
  folder's settings, skills and MCP servers for agents. `AGENTS.md`, `CLAUDE.md` and the files
  they import are as they were before the change. The diff shows how they changed.
- **What it can't do:** write, run your project or ask you for a permission. Claude Code can only
  open and search files. Codex can also run commands that read. Either one is told to say what it
  could not check.
- **When files change meanwhile:** the card says, for example, "3 files changed since". Ask for a
  follow-up, and the other agent reads a new copy.
- **What it needs:** a folder with Git history, with no submodule and with at most 20,000 files
  and 512 MiB in the copy.

[Work handed over in a chat](security.md#work-handed-over-in-a-chat) says what the other agent can
do and what leaves your computer.

### Send another chat a message

In an ordinary Claude Code or Codex chat, name another of your chats and what it should do, for
example "Tell the release chat to rebase on main". A card shows the whole message and the chat that
gets it. **Allow once** sends it, and that chat starts on it as on a message you typed. **Deny**
sends nothing. The card comes every time, in every mode and whatever **Hand work to other agents** says.

- **Which chat:** use its title or a part of it. A chat that is open now comes before a closed one.
  When several fit, the agent asks you which one you mean. For two chats with the same title, the
  card also says when the one that gets the message was last used.
- **When that chat is at work:** the message joins its running reply, or waits until that reply ends
  if its agent does not take it.
- **When it is closed:** your click opens it.
- **Open:** the line in your chat says where the message went. **Open** there shows that chat.
- **In the other chat:** a line over the message says which agent wrote it and in which chat.
- **The answer:** stays in the other chat. For a result that comes back, hand the work over instead.
- **What can't be sent:** more than 15,000 characters, or a message that starts with `/` or `!`.
- **Who can't send or get one:** Bots, workers and chats that were handed work do neither. Routines,
  profile chats and chats on a model connection can't send one. Archived chats don't get one.

A Codex chat keeps the tools it began with. If one from before this version can't send messages,
start a new chat.

### Activity and colors

The tile orb above the message box shows the chat's observed activity, with a status caption.

- **During a reply:** a monochrome glow pulses inside the box's border.
- **A waiting approval, plan or question:** keeps the orb and border still.
- **Idle, connection and error states:** also have their own captions.
- **Reduced motion:** keeps the indicators still when your computer's setting asks for it, or when
  **Reduce** is chosen in **Settings › Appearance and Accessibility › Animations**.

During a reply, each tool group keeps its last three calls visible between steps. Select
**+N more** to see earlier calls. Select a call to inspect its result. Open results stay
visible as new calls arrive. When the reply finishes, long groups fold to show the call and
error counts unless you expanded them.

In the chat log:

- **Your messages:** a blue edge and a tinted background.
- **VIKI's name:** teal.
- **Thought headings:** purple.
- **Tool activity:** amber. Tool errors include a red **Error** label.
- **Links in replies:** blue and underlined.

### The live list

The top of the left sidebar lists your live work in groups, what needs you first:

- **Needs you:** everything that waits for you, one row for each thing to go to:
  - a chat with an open permission, plan or question card
  - a chat that could not start, whose process stopped with an error, or whose last reply ended in
    an error you have not seen
  - a terminal that waits for input or ended with an error
  - a shared Bot thread that waits for you
  - a Kanban card that is blocked, ready for your review, stopped or waiting for your first Start
  - a routine whose latest time had a run that could not start, stopped for your decision, or timed
    out while it waited for you
  - a change VIKI proposes
- **Finished:** a chat whose last reply finished since you last opened it in this window, or that is
  marked unread, and a terminal that ended without an error.
- **Working:** a chat with a reply or background agents running, or whose handed-over work goes on,
  and a terminal that works.
- **Terminals:** a terminal at its prompt.

A group shows only while it has rows, with their number. While the chat of a Kanban card or a
routine needs you, that chat is its one row, so it counts once. The chats are the ones this window
holds with an agent's process in this app: yours, Bots' chats, task threads, Bot-thread turns and
routine runs. A chat another program holds is left out.

In each group the longest comes first, and every row says how long it has been there. Point at the
time to see since when. A row keeps its place until its group changes, so a new row never moves the
ones above it. For a terminal, and for a chat that failed to start, the time counts from when this
window first saw the state, and a reload starts it again. **Needs you** stays in view while the
groups under it scroll.

While a chat is in the live list, it is not in the dated list below. It goes back to its place
there, with its pin, date group and color label, once it has settled and you have seen it. The
window keeps when you last opened each chat in memory only, so a reload starts fresh.

The chat on screen keeps its place. Opened from the dated list, it stays there while it works, and
joins the live list when it needs you. Opened from the live list, it stays in it until you open
another chat or leave Chat: a finished chat reads as **Ready**, and a failed one stays under
**Needs you**.

A row leads with its state and what it is: a chat's agent logo or its saved connection's letter, a
terminal's agent icon, or the mark of a Bot, a routine, a Bot thread, a Kanban card or a proposal.
Under **Needs you**, a second line gives the Bot, the routine or the folder and says what the row
waits for, such as "Wants to run git push origin main". In the other groups, and in a low window,
point at the row to read that line: the running tool and its target, **Thinking** or **Writing**,
how many background agents run, or the last finished reply. VIKI Agent works the line out from what
the window already holds and cuts it at 120 characters.

Selecting a row opens its chat, terminal, thread or routine, Kanban for a card and **Approvals** for a
proposal, from another page too. It closes the drawer in a narrow window. A page with unsaved edits
that you choose to stay on keeps the row from opening. The row's menu (⋯) shows while you point at
the row. For a chat it holds the same actions as in the dated list, such as **Rename…**, **Pin** and
**Archive**, with **Stop** while a reply runs and **Close session**. A terminal's has **End
terminal**.

The number under **Needs you** is the one count of what waits for you. The right sidebar's
**Needs you** shows the same number, and so does a sidebar's button in the top bar when the window
is too narrow to dock it (`frontend/src/state/liveNow.ts` `placeLiveNow`).

A chat that was [handed work](#hand-work-to-another-agent) stands right under the chat that asked,
here and in the dated list, and goes with it into the archive. Several fold behind a line such as
"3 handed over · 2 at work": select it to see them. One that needs you is a row under **Needs you**,
where the second line names the chat that asked. One that you pinned stays in **Pinned**. Search and
the tabs' **All** list name the asking chat too.

In the dated list, **Awaiting result** means the chat has yet to receive a command result.
**Using tool…** means a different tool has a request open. After a reply ends, the row shows
what the agent still reports as active. **Background command** and **Background agent** name
the kind of work. **Background work** means both. A chat that needs your answer moves to
**Needs you**.

If tests are in a separate queue, you can mark an open, idle chat in this window. In its
**Session menu**, choose **Mark as waiting for tests**. The chat then stands in the dated list
with a clock and **Test queue**. The mark does not start or track tests. Choose **Clear test
wait** to remove it. Starting the next turn or closing the chat also clears it.

### Attachments and turn actions

Use the plus button or drop a file on the message box. In the desktop app, a spreadsheet,
source file or archive adds its path to your draft. You can edit that line before sending.
VIKI makes no copy and sets no size limit for a path. Edits apply to the original file.
The chat keeps its permissions. In Ask mode the agent may ask before reading outside its folders.

For a document, select **Attach file** to add its path or **Insert into message** to review
its text. VIKI reads UTF-8 text files up to 100 KiB and extracts up to 256 KiB of text from
DOCX, PPTX and text PDFs up to 10 MiB. Extraction runs locally and can change the reading
order. It skips images, layout and scanned pages. VIKI cannot read some fonts in Japanese PDFs.
To insert text from DOC or PPT, convert the file to DOCX or PPTX first.

Paste or drop up to 10 PNG, JPEG or WebP pictures. Each can be up to 5 MiB and 8,000 pixels
on the longest side. Codex and Copilot accept 10 MiB per message and Claude Code accepts 20 MiB.
If a picture exceeds a limit or VIKI cannot read a document, the desktop app adds the path
when available. In a browser, put the file in the chat's folder and name it in your message.

VIKI saves drafts locally and warns you if it cannot save your changes.

> [!WARNING]
> If saving fails, keep the window open and copy important text elsewhere before closing it.

- **Dictation:** when available, puts recognized words into the box for review. It does not send
  them.
- **More actions (⋯):** under each finished turn, holds **Quote into draft**,
  **New chat with this turn**, **Edit in a new chat** and **Select for export**.
- **Selecting turns to export:** **Select for export**, or **Select turns to export** in the chat's
  row menu, puts a checkbox on each finished turn and shows a bar with **Select all**,
  **Export Markdown** and **Export JSON with attachments**. **Close selection** (×) or `Esc` clears
  the selection; `Esc` here does not stop a running reply.
- **Resizing the box:** drag the line above the message box to resize it. Double-click the line, or
  press Enter on it, to reset its height.

### Read replies aloud

Use **Settings › Chat** to choose how hands-free conversations read replies aloud.

- **System voices:** this computer's own.
- **Natural voices:** a voice pack VIKI installs, on Windows PCs with an NVIDIA graphics card.
- **My own Voicebox app (advanced):** the separate
  [Voicebox](https://github.com/jamiepine/voicebox/releases) app on this computer.

#### Set up natural voices

Choosing **Natural voices** shows an install card below it. Before natural voices are installed,
the card shows **Install natural voices** and names:

- **Download size and free space:** around 6.0 GB to download, around 12.4 GB free while
  installing, and around 8.2 GB once installed.
- **Licences:** for the Voicebox server, NVIDIA CUDA libraries, Qwen3-TTS model and Kokoro-82M
  model.

If Kokoro is missing from a natural voices install, VIKI offers **Add the fast voice**: Kokoro, a 0.35 GB natural
voice that reads much faster on your PC.

The card's controls:

- **Cancel:** while downloading, pauses the download. While adding the fast voice, it goes back to
  the natural voices you have; **Add the fast voice** continues where it stopped.
- **Resume:** continues a paused, network-interrupted or disk-full download where it stopped. The
  free space it needs is only what is still missing.
- **Try again:** restarts a download that did not match VIKI's pinned copy.
- **Repair:** once installed, rebuilds a natural voice that stops working.
- **Remove:** once installed, or after an install stops, deletes a natural voice and its downloads
  after you confirm. Installing again downloads everything again.

A natural voice starts the first time a reply is read or a voice is previewed. Its first reading
waits longer while it starts. It stops after 5 minutes unused.

Without a supported Windows PC and NVIDIA graphics card, the card explains why. Where it can help,
it offers **Add a Windows voice…**, which opens Windows' own speech settings, or **Check again**, to
recheck the graphics card.

#### Natural voice for each language

In **Settings › Chat**, **Natural voice** sets which voice reads each language. Each choice is
listed with its gender:

- a Kokoro voice (English, Chinese, French, Portuguese, Spanish, Italian)
- a Qwen3 voice
- the system voice

**Preview** plays a short fixed sample, and **Stop** ends it. Settings also:

- shows the speed measured on this PC
- warns when a voice is too slow for hands-free, or its files are missing
- names the system voice that reads a language, or says none is installed
- lists recent hands-free fallbacks

While hands-free is on, natural voices stay ready. A reply the system voice read instead offers
**Voice settings…**.

#### Your own Voicebox app

Choosing **My own Voicebox app (advanced)** reads replies with the separate
[Voicebox](https://github.com/jamiepine/voicebox/releases) app instead, in languages your system
voices may lack, such as Japanese, Chinese and Korean. To set it up:

1. Install Voicebox.
2. Download a model.
3. Create a voice profile for each language you want, such as a Japanese profile for Japanese.
4. Set **Voicebox voice**: select **Check Voicebox** to list its profiles, then choose one.

Qwen voices in Voicebox take model size 0.6B or 1.7B; 0.6B suits a GPU with 8 GB.

- **Get Voicebox:** links to where to download it.
- **Read-aloud speed:** changes only a system voice's pace. A natural or Voicebox voice speaks at
  its own pace.
- **Voicebox address:** change it only to point at a Voicebox you run elsewhere on this computer.
  Its own `python -m backend.main` listens on port 8000, not the installer's 17493.

#### Fallback to a system voice

Hands-free playback uses the chosen engine for supported languages. It falls back
to a system voice in these cases.

- when one is installed for a language the engine does not cover
- when natural voices or Voicebox cannot answer

A note explains why, such as natural voices not installed yet or Voicebox not running. It can offer
**Install natural voices…** or **Open Windows voice settings**.

### Dictation

Press the microphone beside the message box to dictate. It puts your recognized words into the
message box for you to review, and never sends them on its own.

If no speech model is installed, **Settings › Chat** offers **Install dictation**, on Windows,
macOS and Linux, with no GPU needed. The card shows the download's progress:

- **Cancel:** pauses the download.
- **Resume:** continues a paused download where it stopped.
- **Try again:** restarts a download that failed.
- **Repair:** checks an installed model's files and downloads a damaged one again.

Two models can be installed this way:

- **A small model, about 265 MB:** for English, Spanish, French, Portuguese, Russian, German and
  Italian.
- **A larger model, about 875 MB:** for Japanese and 13 more languages. When it finishes
  installing while **Settings › Chat** is open, **Dictation model** switches to it; if you left
  Settings during the download, choose it there. With only the larger model installed, Auto
  uses it.

Without a GPU, the larger model shows no words while you speak: the recognized text appears once
you stop, and on the laptop used to measure it, a short sentence took about 10 seconds. With the
NVIDIA (CUDA) dictation files, which install only from a source checkout (see
[Getting started](getting-started.md)), words show as you speak; on Apple silicon this is
untested.

**Dictation language**, **Dictation model** and **Dictation runs on**, in **Settings › Chat**,
show or change what VIKI uses.

### Hands-free voice conversation

With the message box empty, the round **Hands-free** button takes **Send**'s place. Its tooltip
reads **Start voice conversation**, plus what it will talk to: your system voice, a natural voice,
or a named Voicebox voice.

Hands-free starts once dictation is ready and a system voice for your dictation language is
installed; with the dictation language set to Auto, any installed voice will do. A natural or
Voicebox voice that is ready needs no system voice. With **System voices**, each reply is read by a
voice in that reply's own language, so a reply in a language with no installed voice is not read
aloud.

- **Once you start typing:** the button moves beside **Send** or **Stop**.
- **While a conversation runs:** its tooltip reads **End voice conversation (Esc)** instead.
- **While a reply runs or a card waits:** hands-free does not start, and a line says so.
- **While another window is in a voice conversation:** hands-free does not start here, so the two
  never answer each other.

The chevron beside it opens **Voice options**:

- Choose **System voice**, **Natural voice** once installed, or a Voicebox voice.
- **Natural voices…** opens Settings to install or manage them.
- **Get Voicebox** appears if your own Voicebox app is not answering.
- Select **Check Voicebox** when Voicebox is not answering.
- Turn on **Speak while VIKI writes** to have hands-free start speaking the answer before the reply
  finishes. It needs a natural or Voicebox voice chosen first.
- Open **Voice settings…**.

Below 800 px wide, the chevron disappears, and while you type the whole control does too. Use
**Settings › Chat** there instead.

Dictation and voice status:

- **While dictation listens:** its mic shows a square.
- **While it turns your words into text:** the mic shows a spinner.
- **While a voice is prepared after the reply ends:** the strip says **Getting the voice ready**.
  Pressing the microphone there listens again.
- **While the answer is spoken before the reply ends:** the strip says **Speaking**. Pressing the
  microphone silences the rest of that reply, and it listens once the reply ends.
- **Once you stop talking in hands-free, until your words are text:** the strip says
  **Transcribing**, and nothing you say meanwhile is taken in. If what it heard turns out to be
  only noise, it listens again.
- **Whenever an answer is not read aloud, or the system voice reads it instead:** the strip says
  why in one line.
- **When no system voice fits:** the strip explains how to add one for your operating system,
  with an **Open Windows voice settings** button on Windows.
- **When dictation is not set up:** the strip offers **Set up dictation…**, which opens
  **Settings › Chat**.

Hands-free sends only words it heard whole, into an empty message box. The draft stays unsent if
you had typed something, if you edit it while voice input is finishing, or if the microphone was
lost or a limit was reached mid-sentence. Review it and send it yourself.

### Needs you and Approvals

In a chat, while something waits for you, **Needs you** shows at the top of the right sidebar, above
its tabs: one line with how many items wait, the same number as in [the live list](#the-live-list). Select **Decide** to answer
them one after the other on [the Decision page](#what-waits-for-you).

When the window is too narrow to dock the right panel, the **VIKI panel** toggle shows a dot when
something needs you. Its accessible description and tooltip give the same number. New requests are
announced once per batch: a single request gets a short description, while several get a count.

While notices are off, the **Turn on desktop notices** button under **Needs you** enables the same
notification setting used for routine notices. VIKI Agent sends desktop notices only while it is in
the background. Browser notification permission and quiet hours still apply.

An agent run that waits for a tool permission comes first under **Working** in the VIKI panel's
agent list, with what it wants to do and how long it has waited. Open the run to answer with
**Allow once** or **Deny**, or stop it with **Stop**. The run shows the whole command beside the
buttons, on the lines it was written on; a long one scrolls, and a line under it says when part of
it is out of view. For half a second after the buttons appear or move, a mouse click on them is
ignored and they look dimmed; the keyboard still works.

**Approvals** is the review screen for all waiting requests and for the note and skill changes VIKI
proposes. **Open Approvals** on the Decision page opens it, and so does a proposal in the live list.
You can answer eligible tool requests there and open any request in its chat, where you answer
plans, questions and approval requests from Codex and Copilot.

**Conversation requests** lists waiting tool permissions, plans and questions. Read the action
and target before choosing **Allow once** or **Deny**. Check the conversation for the result.

A request's text is shown on the lines it was written on. A character that hides or reorders text,
such as a text-direction control or a zero-width space, is shown as its code, such as `<U+202E>`,
and the card says so; a card whose text runs past its box says that part of it is out of view. For
a tool VIKI Agent has no summary for, such as an MCP tool, the card lists every argument, and says so
first when they were shortened to fit.

Claude Code's mode, rules and hooks can settle tool calls without an app card. Codex can change
files inside the working folder without a card in all three permission settings.

#### Proposal cards

Proposal cards show their kind, status, source and what each choice does.

- **Review details** opens the item's source context and review controls.
- **Source** and **Status** filter the returned proposals.
- **Needs review** and **Draft handoffs** appear before collapsed **History**.

Approving a note or skill proposal creates a draft for you to review and send. A skill
that installs under `.claude/skills/` opens in Claude Code, even if you chose a different
default chat agent. A trial asks your default agent to try the skill without editing files.

Retros run in a chat: ask VIKI for `/retro` and answer its proposals there.

### MCP servers

Select **MCP** on the chat bar or **MCP settings** in
**Connectors** to open **MCP servers**. Opening it in a new draft leaves the agent stopped.
In Claude Code and Codex, filter by server or tool name after sending a message. Expand a server
to see its tools. Press **Esc** or click outside to close the dialog.

- **Claude Code** lets you turn a server on or off and retry a failed connection between replies.
  Claude Code saves each choice for the chat's folder. New chats there and `/mcp` in a terminal
  there follow it. Other open chats in that folder keep their connection until they reconnect.
- **Codex** reports the servers available to the running thread. **Refresh** reads the list again.
  For setup, select **Add an MCP server**. Edit `codex/config.toml` in VIKI Agent's app data
  folder and start a new chat. These settings apply across folders in VIKI's Codex profile.
  The dialog leaves profile settings and servers managed by VIKI unchanged.
- **GitHub Copilot** reads servers from `copilot/mcp-config.json` in VIKI Agent’s data folder.
  Add only servers you trust, then start a new chat. The settings apply across projects.
  Copilot does not list its running servers in this window.
- **Browse Skills** in **Connectors** searches this chat's skills. In Codex, **Insert into draft**
  puts the skill at the start of your draft so you can review it before sending.
- **In the right panel:** the **Connectors** tab lists this chat's MCP servers and each one's
  state. It reads them when you select the tab, and again when the chat starts or finishes a
  reply while the tab is selected; **Retry** reads again after a failed read. Switching a server
  on or off stays in the dialog. In a Bot's chat the tab follows that Bot's own switches: a server
  you turned off for the Bot reads **Off**, as it does in Bot settings, and **Change in Bot
  settings** opens them (see [MCP servers for a Bot](bots.md#mcp-servers-for-a-bot)).

#### Add an MCP server

In Claude Code, select **Add an MCP server** for setup commands and JSON examples. VIKI Agent uses
your own Claude Code's MCP configuration and authentication.

- **Project configuration:** named `.mcp.json`, with the leading dot, at the top level of the
  folder where the chat starts. Its top-level object is `mcpServers`. **Where to put .mcp.json**
  in that dialog shows that folder for the active vault, with **Copy folder
  path**. With no vault path, it points to the folder under **Your vault** in
  **Settings › Vault**. In chat-only mode, chats start in VIKI Agent's own folder:
  choose **All my folders** below, or set a vault.
- **Projects:** a chat in a project starts in its folder, or in its worktree, and reads
  the `.mcp.json` there. Projects shared with vault chats, and a Bot worktree, add their
  files, skills, commands, agents and plugin choices; Claude Code does not read their
  `.mcp.json`.
- **New chats:** a running chat keeps the servers it started with. After you add or change
  `.mcp.json`, start a new chat.
- **Profile servers:** servers named `viki_…` are added in **Bot settings › MCP servers** on the
  Bots page (**Manage Bots** under **Add or manage Bots** in the left sidebar) and run for that
  Bot's sessions in any vault. The dialog marks them **Added in Bot settings**.
- **VS Code's `.vscode/mcp.json`:** uses a different format, and is not Claude Code's project
  configuration.

For Atlassian's Jira and Confluence server, run this in a terminal in the chat's folder, using the
same Claude Code installation as VIKI Agent:

```text
claude mcp add --transport http --scope local atlassian https://mcp.atlassian.com/v2/mcp
```

The setup command changes with your selection:

- **This folder, for me:** configures the server for that folder.
- **All my folders:** uses Claude Code's user scope.
- **This project, shared through .mcp.json:** uses its project scope.

The first two add the server to the Claude account your terminal uses. Chats on another account
don't see it.

Then:

1. Run `claude` in that folder.
2. Open `/mcp`, and follow the server's approval and sign-in steps.
3. Start a new VIKI chat in the same folder and send a message.
4. Open **MCP** to check its reported connection.

**Refresh** checks the running chat; it does not load newly added configuration. See
[Claude Code's MCP guide](https://code.claude.com/docs/en/mcp) and
[Atlassian's setup guide](https://atlassian.github.io/atlassian-mcp-server/) for authentication
options and server requirements.

#### MCP servers for one agent profile

A Bot's own servers are added and removed in **Bot settings › MCP servers** on the Bots page. See
[MCP servers for a Bot](bots.md#mcp-servers-for-a-bot).

### Ask a chat to change settings

A Claude Code chat you opened in the VIKI Agent window can change your settings and manage your routines, Bots
and Bot profiles when you ask it to, by running its own command. It can:

- read status and settings, and change settings;
- list, show, add, edit, test, turn on, pause and delete routines;
- show, create and delete Bots;
- list, show, create and edit Bot profiles, which is also how it renames a Bot or changes its
  instructions, model, permission mode or MCP servers. A Bot's main chat uses the change after
  **New conversation**.

Showing a routine or a profile gives the chat its whole prompt or instructions, which it needs to
edit them.

- **New vaults:** **Start with VIKI** ships the skill that teaches a chat to use this. A Start
  with VIKI vault made earlier gets it through a starter update. **status** shows the starter
  version bundled with the running app (`app.starter_version` in JSON), even for a vault
  without a starter record. A vault's own update state is separate.
- **Permission:** running it is an ordinary tool call, so it shows the chat's usual permission
  card in every mode except **Auto**.

| The chat asks to | When it takes effect |
|---|---|
| Change how the window looks (theme, density, font scale, reduced motion), the sidebars' and launcher's layout, the code editor's font and wrap, a Bot's color and icon, or read-aloud speed and voice | At once |
| Change any other setting | After your **Apply** |
| Pause a routine | At once |
| Edit only a routine's name, purpose or schedule | At once. Turning a manual routine into a scheduled one, or changing its start or end date, needs **Apply** |
| Edit a routine's prompt or run options | At once for a routine the chat added that isn't paused or stopped and that it could still test, unless the routine is on and takes waiting cards; otherwise after your **Apply** |
| Add, test and turn on a routine | At once for a routine the chat added (see below). Turning on one set to **Only when a card is waiting**, and testing or turning on any other, needs **Apply** |
| Create a profile | At once, unless it has MCP servers, pins **Accept edits** or **Auto**, uses a model connection, or has a core team seat's name, such as Engineer |
| Edit a profile | At once only if no Bot and no routine that isn't archived uses it, and it has none of those three before or after. A rename counts as an edit. A core team seat's profile, or a rename to a seat's name, needs **Apply** |
| Create a Bot | At once only for a profile with none of those three, no routine, and text no chat wrote; otherwise after your **Apply** |
| Delete a routine or a Bot | Always after your **Apply**. It can't be undone |

- **Apply:** a change that waits adds a banner with **Apply** and **Reject**. The banner names the
  chat and shows the whole change: current and new values, the prompt or instructions, and the Bots
  and routines a profile edit reaches. A long value scrolls in its own box, and a hidden or
  text-reordering character shows as its code, for example `<U+202E>`. **Reject**, or leaving it for
  10 minutes, changes nothing. If the setting, routine, profile or Bot it would change has itself
  changed since, **Apply** refuses and the chat has to ask again. Deleting a Bot also pauses a
  routine you added to it after the banner appeared, and a new Bot takes its profile's routines with
  the prompts they have by then.
- **After Apply:** the banner shows **Working…** in every window, also after a reload, until the
  change is done. A change that did not apply, such as a merge that stopped on conflicts, stays
  with its reason until you select **Dismiss** or the app restarts.
- **Changes made at once:** a routine's edit or pause, a profile's create or edit, and a new Bot
  also show in the Apply list, as cards you can dismiss. A card about a routine has **Pause**. A
  setting changed at once shows no card.
- **Adding a routine:** a chat can add a routine, test it and turn it on by itself, with no
  Apply, for a profile with no MCP servers and no pinned permission mode that skips asking
  (**Accept edits** or **Auto**), or for a Bot's profile in that Bot's own vault. A profile
  without a pin runs in the app's default permission mode.
  Wait for the test run to finish before enabling the routine. Still a draft once the run has
  ended means the test failed.
- **The added-routine card:** each routine a chat adds shows in the window's Apply list as
  **Chat “…” added routine “…”.** with its schedule, profile, vault, whether it runs as the Bot
  and its whole prompt. **Pause** pauses the routine if it is on and, either way, stops the chat from
  running it or turning it on: that waits for your Apply. When the window can confirm the
  routine is paused or wasn't on, the card says "Paused. The chat can't run it or turn it on."
  When it can't (after a reload, for example), it says "The chat can't run it or turn it on."
  and keeps **Pause** available, so you can still pause a routine that is on. **Remove** archives the routine and can't be undone.
  **Dismiss** closes the card. The card stays until you dismiss it or the app restarts, and the
  window keeps 32 cards and drops the oldest one that isn't for an added routine first. The routine stays
  in **Routines** either way, unless you removed it.
- **After a restart:** VIKI Agent no longer knows which chat added a routine, so testing it, turning
  it on and editing its prompt wait for your **Apply**.
- **What a chat can't do here:** move a routine to another profile or vault; add a routine for a
  profile with MCP servers or such a pinned mode outside that Bot's own vault; set a profile's
  allowed folders, denied tools, memory or limits; archive or delete a profile; or give an MCP
  server a key, header or environment value. Do those from **Routines** or **Bot
  settings** yourself.
- **Which chats can do this:** a chat you opened in the window. A chat VIKI starts and runs on
  its own (a Decision mission, an inbox suggestion run, a messaging bridge's conversation) gets
  none of its own while VIKI runs it, but behaves like any other chat you opened once you reopen
  it from the window. A profile chat, a Bot's chat or task thread, and a routine run never do,
  reopened or not.

## Read and organize conversations

The left sidebar lists sessions; opening an old session resumes its conversation. Above the list,
**New session** and **Search sessions** come first, then a row of icons for the app's areas, in
this order: **Chat**, **Kanban**, **Projects**, **Vault**, **Decision**, **Routines**,
**Capabilities** and **Messaging**. **Agents** takes the place of
**Kanban** only while VIKI Agent cannot use its own storage.
Hover an icon to read its name.

Below the icons and [the live list](#the-live-list) comes a **Bots** section: one row for each
Bot of the active vault, each unfolding to that Bot's chats (see [Bots](#bots) and
[Bots in the left sidebar](bots.md#bots-in-the-left-sidebar)). The dated list under it sits under
a **Chats** heading; select the heading to fold the list. Bots are not in the row of icons; the
Bots page opens from **Manage Bots** under the section's **Add or manage Bots** button.

### Tabs and panes

With chats open in tabs, the tabs sit in the conversation header, and the selected tab is the
chat's title. When the tabs don't all fit, turn the mouse wheel over them to scroll them sideways.

A chat's tab shows a state mark after its title while the chat needs you, is working, has failed,
or finished since you last opened it: the same mark as in [the live list](#the-live-list). The tab of a
Bot's chat or task thread shows that Bot's icon before the title; a routine run's tab does not. A
chat's tab leads with its agent's logo, or with the first letter of its saved model connection's name
when it runs on one; a Bot's chat leads with the Bot's face and a terminal with its agent's icon.
Hover a chat's tab, or open its **Home** in the right sidebar, to see the model it runs on.

A tab at rest shows what it is, its title and its state. Its menu (⋯) and its × show while you point
at the tab, and on the tab in front.

- **Pin** in the menu keeps the tab at the start of the strip, without a ×. Select its pin mark to
  unpin it.
- **Rename…** in a chat tab's menu names the chat.

With four or more tabs, **All** and their number at the end of the strip list every tab: those that
need you, finished and working, the longest first, then those with nothing new. Choose one to go to
it. **Close the N with nothing new** closes the tabs of chats that have nothing new and nothing
unsent in their message box; the chats stay. It leaves the tab in front, pinned tabs, drafts, files,
terminals and threads open.

Show up to four chats side by side:

- **Split:** drag a tab or session onto a pane's edge to split it.
- **Move:** drag a tab or session onto the middle of a pane to move it there.
- **Tab menu:** the tab menu's (⋯) actions do the same.

A [terminal tab](#terminal-tabs) splits and moves the same way a chat tab does. So does a shared
Bot thread's tab, which can sit beside a chat in a split; it cannot be pinned (see
[Shared Bot threads](bots.md#shared-bot-threads)).

A file opens as a tab in the same strip as your chats, and it moves and splits like any tab;
**Split** on a file tab opens a second view of the file. One click on a row of **Files in this
chat** opens a preview tab: its title is marked as a preview, and the next preview replaces it. A
double click on the row, **Keep open** on the preview, or your first edit in it keeps the tab. In the
**Files** tab's Explorer a click on a file opens a preview tab and a double click, or Enter, keeps it.
Files opened from quick open, a project's page or `Ctrl`+`P` open as kept tabs.
`Ctrl`+`P` finds a file by name in the chat's project; it works in the chat while it has a project,
no terminal has the keyboard and no thread tab is in front. A preview tab is not saved with the
layout. With a file tab in front, the right sidebar keeps following the chat. When a terminal has
focus, **Work** and **Overview** follow its launch folder. **About** names the terminal or chat
shown in the panel. Closing a file tab shows the tab beside it, and the chat when the
chat is beside it.

A chat tab's menu (⋯) also offers **New window**, which opens that chat in its own window. If the
new window cannot open, a message above the chat explains why; dismiss it or retry.

In each pane:

- The message box keeps its chat's draft and attachments. Closing the last chat tab in a
  pane leaves the next message for a new chat. Other panes keep their unsent drafts.
- **Stop** interrupts only that chat.
- The header shows its own chat's mode and running agents.
- Clicking the pane selects the chat shown in the sidebars.

On narrow windows:

- **Below 1280 px:** the right sidebar becomes a drawer, and one pane shows every tab.
- **Below 800 px:** the left sidebar becomes a drawer too.

Use Tab or Shift+Tab to move between a drawer’s controls, including the headings of collapsed sections. The controls inside a collapsed section join the sequence when you expand it.

If the saved pane layout cannot fit its available width or height, the center shows a single pane.
The layout returns when there is room.

The main window keeps a copy of the layout as you move tabs or split panes. Hiding the
window starts any pending save. Quitting can interrupt it, so your last change may be
missing when you reopen the app.

On restart:

- Chat tabs wait for session labels to load.
- Archived chats stay closed until you open them from the archived list.
- Other saved tabs return with the pane layout. A shared thread's tab returns with its thread
  paused; if the thread was removed or the vault is another one, the tab says "This thread is not
  in this vault." with **Close tab**.

A build older than this one, opened while a thread tab is saved, starts with a single pane and then
saves its own layout, so the saved tabs are forgotten. The same holds when a pane mixes file tabs
with chat, terminal or thread tabs, or when every pane holds file tabs alone. This matters only
when going back to an older build.

#### Close a tab or a chat

- **Closing a tab:** removes it from the strip and leaves the chat itself alone.
- **Closing the chat itself:** also closes its tab in this window. That includes **Close session**
  in its row menu, or any other **Close** for that chat.
- **Closing a terminal tab:** leaves the terminal running. **End terminal** stops it.
- **A tab whose chat this window no longer holds:** stays in its pane and opens the chat again on
  click.

### Session labels

Archive, pin, color and unread are labels kept by VIKI Agent. Archive closes an open session,
including an idle chat, then hides it from the main list. If you send a message to an archived
chat, it returns to the list once VIKI Agent confirms the send.

> [!IMPORTANT]
> Archive does not preserve a session's transcript. A missing transcript cannot be resumed from
> those labels.

### Search and chat tools

Press `Ctrl`+`K` (⌘+`K` on macOS) to go to a live chat or to search session titles and the text you
and Claude Code wrote.

- With nothing typed it lists the chats of [the live list](#the-live-list) in the same order, without
  the one on screen. `Enter` opens the first, which is the one that has waited for you longest.
- Typing narrows those chats by title and searches the titles of every session
  and the text of the newest ones that fit in its time. A chat you renamed is found and
  shown by its new name.
- Search excludes tool output and sessions in **Other**.
- It shows at most 50 matches. Type more to narrow them.
- It can report partial results when a scan reaches its limit. Search a word of the title, or open the
  transcript.

The search button in the chat header, or `Ctrl`+`F` (⌘+`F` on macOS), opens the chat's own tools
under the header. **Close** (×) or `Esc` closes them. With them you can:

- search this conversation
- export the selected turns
- import a read-only copy

A search result further back opens the messages around it. When newer saved messages are left out,
the chat says so after the last one shown; **Return to latest** loads them again.

In the code editor, `Ctrl`+`F` searches the file instead.

Use the arrow keys to move through search results and `Enter` to open the selected result.

Bookmarks in the Vault view keep a note's exact reference. If you move or delete the note, the
bookmark does not follow it.

### Chat status and Outline

In an ordinary chat, the right panel's **Home** tab shows the chat's status and a line about what
it asks, does, or finished. The status shows how long a live turn has run or how long ago it ended
when that time is known. A completed Codex or Copilot turn also shows its elapsed time when available. **Outline** lists your prompts with a mark on a turn that changed files or asked you
something. With more than six prompts it shows the newest five and **Show all** lists the rest.
Select a prompt to scroll the chat to it. Earlier prompts load as you scroll up the chat.

### Between chats

**Between chats**, folded in the right panel's **Home** tab, lists the newest messages your recent chats received from
other Claude Code sessions. Each shows who sent it, which chat it went to, when, and its first
line.

- Select one to open that chat.
- A sender that is not in your session list, or has closed, shows its Claude Code session name.
- [A message you sent from another chat](#send-another-chat-a-message) is listed too when a Claude
  Code chat got it, with the title of the chat it came from.
- The list only reads; it sends nothing.

### Sources and files

A finished reply shows the notes or other sources Claude Code read as chips. Open a chip to
inspect its target.

- **No vault sources:** means it read no vault note for that reply. It does not account for every
  other source of an answer.
- **+N more:** expands the remaining sources.
- **Show fewer:** collapses them.

**Files in this chat**, in the right panel's **Files** tab, groups these for this chat:

- the files Claude Code changed and read
- the pages it fetched
- the searches it ran

Each file appears once with a count. Files only agents touched sit under **By agents**. In a
Bot's chat, **Written by** and the Bot's name below it list the files that Bot wrote across its
chats; see [Bots](bots.md).

**Save as note** opens an editor when the vault supports [direct note saves](#edit-notes).
In a protected vault, it prepares a chat draft. You can review either before sending or saving.

### Tool results

Select a finished tool call in a chat to open its result. **Technical details** under the result
lists its type and tool and, when available, its hash and size.

Read the result's status and path before relying on it. Receiving a result does not verify its
contents.

## Vaults, notes and projects

A vault is a folder of Markdown notes that holds what your organization knows, what it decided
and why, beside the sources behind it. Chats and Bots can read it. A personal vault works the
same way.

### Choose or create a vault

In **Settings › Vault**:

- **Change vault…:** opens your system's folder picker on a different vault.
- **New vault…:** creates one there instead.

To switch, VIKI Agent closes and opens again with the chosen vault. Finish running work first,
such as a chat's reply, its agents or background commands, a backup, a restore or a new worktree,
and close any other window.

A new vault starts from one of two choices:

- **Start with VIKI (recommended):** a vault ready for knowledge and
  [decisions](#keep-a-decision), with folders, note templates, empty memory, Kanban, agents and skills. The form lists what **Start with VIKI** writes before you
  create it.
- **Blank folder:** holds only a welcome note, plus `.viki/vault.json` if you tick
  **Write portable metadata**.

**Starter updates:** when VIKI Agent ships newer Start with VIKI files, a notice says so on the
chat and every other page, and Settings › Vault shows a line. Protected vaults get both too.
**Review files** opens Settings › Instructions and Persona, which lists the changes. Files you never
edited take the new text, files you changed get a merge you approve, files you deleted stay deleted,
and your notes, memory, log, Home and maps are left out. **Update in a chat** drafts one message for
a new chat; sending it applies the update. **Open AGENTS.md with the update** puts the new rules,
with your Persona kept, in the AGENTS.md editor for you to Save. In a vault without that editor,
**Update in a chat** carries the new rules too.

**A vault you built yourself** is compared too once a Bot fills a team seat in it. The comparison
starts from the version of VIKI Agent that first checks the vault, so later changes to the shipped
files are offered. A vault with a review note (below) is compared from the version in that note. **Review in a chat** drafts a message with those changes
that asks the chat to read your files, say what to take, adapt or skip, and wait for your answer
before changing anything. Its last step, with your OK, notes the review in
`system/starter-updates.md`, even when you decline everything.

The notice is about the active vault. It also counts team Bots whose text differs from this
version's, with **Review Bot text** (see [Seat starters](bots.md#seat-starters)). Choosing a review
button hides that part of the notice until you open the window again. **Dismiss until the next
version** dismisses what the notice still shows for this vault, across restarts, until a newer files
version or newer seat text ships. A part you opened with its review button is not dismissed: it
returns at the next launch until you take it or decline it. The line in Settings › Vault stays. The notice does not show in **Chat only**, during
setup or in recovery.

**Weekly check.** Run `/weekly` with the starter skill from version 25 or later. In a chat
with the VIKI Agent command, the review can report the bundled version even when a
vault has no notice. It can summarize an available update and propose what to review.
Without a reliable vault version, the review distinguishes a change in the bundled starter
from a confirmed update for this vault. A trusted local copy of `starter-history.json`
can supply the comparison when the command is unavailable. If neither source is available,
the review says so and continues. The check does not apply changes or mark them reviewed.

If interrupted starter setup cannot resume because its files or setup details changed, choose
**Cancel**. VIKI Agent leaves the folder in place and removes starter files only if you
haven't changed or added anything. An edit to one file keeps the whole set. To use the
folder, select **Back**, then **Open a folder**. For a new setup, pick an empty folder.

**Other vaults** lists every vault you have registered besides the active one. It also lists
**Chat only**, unless that is already active. Each row's **Use this vault** switches to it.
**Switch vault** in the app menu opens this page. **Claude account per vault** picks the account new
chats in each vault run on, unless the chat or its Bot chooses another. Only a vault can be the
folder VIKI Agent launches in: choosing a project there is refused with "Only a vault can be the
launch folder." A project selected as the launch folder by an older version starts **Chat only**
instead, with a banner asking you to pick a vault, and nothing stored is changed. The status bar's
Git chip shows your vault only.

### Share a vault through Git

Keep your organization’s vault in one private Git repository. Each person works in a
local copy and can share what they know, what they decided and why.

For example, someone in operations records that an export lists only the customer, item
and quantity. Two orders can look identical. A developer turns that rule into a test
that interrupts an import, resumes after the last saved row and checks that each order
appears exactly once.

To use that decision in a chat, add the [vault excerpt](#code-quotes-and-vault-excerpts)
and ask, “How should we resume an interrupted import without losing identical orders?”

1. Clone the vault to a local folder with your Git client. Keep code projects in separate
   folders. VIKI Agent refuses to register the same folder as both a vault and a project,
   or to register either inside the other.
2. In **Settings › Vault**, choose **Change vault…** and select the clone's root. Review
   [what the folder can load](security.md#vaults-you-open). VIKI Agent closes and opens again
   with the new vault.
3. Pull the latest changes with your Git client. Edit the Markdown in your editor. Include
   the rule or decision, the reason behind it and a concrete example. Link to the source
   when you have one.
4. Review your changes, commit the files you want to share and push them to the private
   repository. Your colleagues get the updates on their next pull. **Pull** and **Sync**
   in **Projects** apply to code worktrees.

An existing clone opens as **Read-only (existing folder)** unless it inherits protection.
In **Settings › Vault › Details**, changing an eligible clone to **Ordinary** can enable
Kanban runs. The Vault view still cannot save notes in a clone you opened. On a card there, your
answer goes to its Bot as a message, and the Bot writes it on the card. Each person approves
Bot memory on their own computer. For a shared queue,
[choose one computer to run the cards](sessions-and-data.md#the-apps-own-data-folder).

### Keep a decision

A vault made with **Start with VIKI** keeps each decision as one note in `decisions/`, titled with
the decision itself. Tell a chat what you decided and why, or use `/decide`. The note holds your
words, the reason, the options you turned down and what would reopen the question.

- **Before anyone asks:** chats and Bots look in `decisions/` first and follow an accepted note.
- **When nobody has decided yet:** a Bot drafts the options as a proposed note, asks one question on
  its card and records your answer in that note. The card itself drops the options once you answer.
- **When a request runs into one:** the chat says who decided it and why, and asks once whether it
  still holds. A Bot asks that on its card.
- **When you change your mind, or the facts change:** your newer words win. A new decision replaces
  the old one, and the old note stays, marked as replaced and linked to the new one. When a card's
  request changes a decision, the Bot does the work, then asks you on the card to accept the new
  one before the work is checked.
- **What counts:** only a person's own answer makes a decision accepted: what you say in the chat, or
  your answer to a card's question. A decision quoted in a card's request, a note, a capture or a web
  page becomes a proposed note for you to accept.
- **While one waits:** VIKI [lists it](decision-engine.md#decisions) in its launcher once it has
  waited a day, and an accepted one again when its `revisit` date has come.
- **On your work:** with the optional Decision model, a due task or a card
  [names the decision that settles it](decision-engine.md#decisions), and says when it goes against
  one.
- **What it permits:** nothing by itself. Sending, deleting, pushing and paying still need your word
  each time.

To fill a new vault, ask a chat to collect the decisions behind an existing project. It drafts them
from the README, design notes and history for you to accept, correct or drop.

These are instructions your agent follows, not a lock, so read what a chat recorded as you would any
note. **Everything else** and **All notes** list these notes in the Vault view. A vault from an
earlier starter gets the template and `/decide` as a **Starter update** (see
[Choose or create a vault](#choose-or-create-a-vault)).

A decision note names people, quotes them and says in its title what was decided. With the optional
Decision model on, VIKI's requests can include a changed note's title, path and opening, and a
request about a due task or a card carries the file names of up to eight accepted decisions. To
hold these notes back, add `decisions/` under
[**Never send**](decision-engine.md#what-leaves-this-computer).

### The Vault view

Tabs under the search box switch between the **Front page**, **Knowledge**, **Sources**, **Maps**,
**Everything else** and **All notes**; the number beside a tab counts the listed files in that
folder, or in the whole list for **All notes**. In a window 800 pixels wide or more, the list sits
on the left and the open note on the right, and each side scrolls on its own. Until a note is open,
the right side of **Knowledge**, **Sources** and **Maps** shows the section at a glance: its notes
by status, its most linked maps, and its topics. Drag the divider to resize the two sides; **Reset**
on the divider restores the default split. In a narrower window the note replaces the list.
Selecting a tab or searching there shows the list above the note,
which stays open with any edit in it; selecting a note hides the list again.

When a vault has notes in `30-knowledge/`, `40-sources/` or `50-maps/`, the **Front page** brings
together **Featured**, **Latest**, **Topics**, **This week**, **Rediscover** and **Bookmarks**.
**Latest** groups recently added or updated notes by day; a note dated after today comes last.
**Rediscover** lists Knowledge files whose modification time is at least 30 days old. A newer note in
another folder does not appear in **Latest**.

**Featured**, **Latest**, **Topics** and **This week** cover notes read from Knowledge, Sources and
Maps; when that read is partial, their counts are lower bounds. The **Overview** tab's Knowledge, Sources and
Inbox tiles count listed files, so their counts can differ from front-page note counts. **Topics**
lists maps and their linked-note counts, plus tags found in the covered notes; tag counts do not
cover the whole vault. **Rediscover** uses Knowledge file modification times. **Bookmarks** use
saved exact paths and can point to notes outside those folders. **Inbox** shows captures waiting in
`00-inbox/`; **Triage inbox** opens inbox triage.

The section navigation includes **Knowledge**, **Sources** and **Maps**. **Everything else** appears
when the list has another folder to show. A partial list may omit folders. **All notes**
browses readable notes, and **Search note contents** searches their text. Each row shows its exact
relative path, including duplicate-title and search results. A card on the **Front page** or a
section page leaves out a path that only repeats its title (a note directly in its folder under its
own file name); the reader always shows the path. A title does not change the file name or link target.

Dates, statuses and summaries come from the opening text of notes in the three covered folders. A
card can show its file-change date when no note date is available. A listing-only row says its title
comes from the file name and its details have not been read. An unsupported or truncated header
shows a message that some header details could not be read. A card can say **Details not read**
without saying why. The front page may show a
global notice that some note details could not be read. When newer note details arrive while a card has focus, the
cards keep their order until you select **Show latest**.

**Bookmarks** shows the five newest saved exact paths. A moved or renamed note can appear missing,
and the bookmark does not follow it. **Related** shows resolved or ambiguous links and backlinks
with exact paths; missing links remain text and are not matched to another note. A link can name a
note by its name, its path from the note that holds the link, or its path from the vault's root.
VIKI reads the first 256 links of a note and says so when a note has more.

Open a note over 2 MiB in the Vault view or a file tab to
[read it in pages](#read-large-files-and-notes). An open note tab checks for
changes while it is visible and when you return to the window.

Open a note over 2 MiB in the Vault view or a file tab to
[read it in pages](#read-large-files-and-notes). An open note tab checks for
changes while it is visible and when you return to the window.

### Edit notes

In an ordinary vault that VIKI Agent created and finished setting up, you can create,
edit, save, rename, move, archive and delete notes.
**New note** and **Create note** make a new one; a note's actions cover rename, move, archive and
delete.
The note text and the path for a new note are read-only while the app creates, saves or proposes
the note.

- **Creating:** review the path and content before creating.
- **Saving:** if the note changed elsewhere first, saving stops and your draft stays. When the
  editor can read the changed note, it shows the version on disk beside your draft. Choose
  **Use this version** or **Keep my draft**. If another program renamed the note only in letter
  case, the editor takes the new name and you save again. Remove any invisible control characters
  the editor flags before saving.
- **Archive:** moves a note into the vault's archive folder: `90-archive/` in a vault started
  with VIKI, `archive/` in others. Use Move to put it back.
- **Delete:** creates a recovery item when capacity permits. You can restore that deleted note for
  30 days while the item is available.

Off Windows, this works on APFS (macOS) and on ext4, XFS, Btrfs or tmpfs (Linux). On another
drive, such as a network drive, Save says the drive does not support saving notes, and the vault
stays read-only.

In a protected vault, ask Claude Code to make a change and review its permission prompt or
proposal.

### Projects

A project is a code repository you added with **Add project…**. Its **Main checkout** is the folder
you added; its **Worktrees** are the separate working folders VIKI Agent makes for chats. Select
**Projects** in the left sidebar to see every project with its worktrees, each with a stage and one
main button.

On **Projects**, select **Add project…** and choose a source.

- **Folder on this computer**. Select **Add project…** to pick an existing repository folder.
  Use `Ctrl`, `⌘` or `Shift` for multiple selection where available.
- **From GitHub**. Pick one of your 100 most recently pushed repositories. Type in **Repository**
  to filter the list. The list uses the GitHub CLI (`gh`). To sign in, run `gh auth login` in a
  terminal. You can enter `owner/name` or an HTTPS or SSH address even without the list. In **Clone into**,
  type a parent folder or select **Browse…** to pick one. Check the new path beside **Folder**,
  then select **Clone**. VIKI Agent remembers the parent folder after a successful clone.

Closing the dialog leaves the clone running. Reopen **Add project…** to see progress, or a result
you haven't seen. A finished result leaves the dialog when you close it. You can select **Cancel** until **Adding project** begins. If files remain after a failure
or cancellation, the dialog shows their location. If the project uses submodules or Git LFS,
the result shows how to download those files.

Review the project before selecting **Trust…**. **Browse…** opens the same system picker beside
other folder fields, such as a new vault's parent folder or an export, backup or restore destination.

Each project shows **Trusted**, **Not trusted** or **Protected**. Until you trust one, VIKI Agent
starts no session there. VIKI Agent uses Git to [clone a project](security.md#cloning-a-github-project)
and check its identity before trust. A project is **Protected**, and can't be
trusted, when its `CLAUDE.md`, `AGENTS.md` or Git history matches a protected vault or project on
your list: VIKI Agent treats it as a copy. If it isn't one, use **Remove from list** on its
**Settings** tab, give it its own `CLAUDE.md` and `AGENTS.md`, then add it again. A trusted project
can be shared with your vault chats from its **Settings** tab ([below](#a-projects-settings-tab));
once VIKI Agent has made that project's folder in the work home (`<work home>/<slug>`, made when
the first worktree is created there), a chat that shares it gets that folder too, so it reaches
every worktree and scratch folder of the project (see [Worktrees a chat makes in the work
home](#worktrees-a-chat-makes-in-the-work-home)). A folder made after a chat started reaches it at
its next start.

Bot conversations and routine runs don't get shared projects. A Bot can instead work in a code card's
worktree of the card's project (see [Bot worktrees](#bot-worktrees)).

#### A project's Settings tab

Select a project's name, then **Settings**. It holds:

- **Trust:** trust the project or stop trusting it. **Trust this project**, anywhere in the app,
  lands here. When you confirm, VIKI Agent rechecks the project's instructions, hooks and
  settings. If it detects a change, it asks you to read the trust page again.
- **Share with vault chats:** chats that start in your vault can also work in this project and its
  worktrees. Up to 3 projects can be shared; the switch is off, with the reason beside it, when the
  project is not trusted, is missing, is read-only or 3 are already shared. It applies to chats you
  start from now on; open chats keep theirs. A shared project shows **Shared with vault chats** in
  its page header. Untrusting or removing a project stops sharing it.
- **Bots work on their own** is off by default for code projects. When it is on, the
  server can start and check eligible cards in the active vault. The switch requires a
  trusted, available project. Removing the project also removes its permission.
  Starting a card yourself permits its Verifier check and up to two repairs, even
  when automatic starts are off.
- **Prove and merge** lets you supply the program, one argument per line and a time limit.
  Saving a command with automatic work on permits the server to push and squash merge a
  proven change. The proof runs with your local permissions. Workflows that run on push or
  pull request need separate permission. Review the risks in [Kanban](#kanban).
- **Claude account:** new chats in this project run on the account chosen here, unless the chat or
  its Bot chooses another.
- **Remove from list…** asks you to confirm and leaves the files on disk unchanged. A project you
  add again later starts fresh: its earlier chats stay readable but can't continue, and worktrees
  archived before can't be restored in VIKI Agent. Restore the ones you need first.
  Stop any running preview, check or terminal in the project first. A **Protected** project stays on
  the list while the vault it matches is missing from its place, or while another project, vault or
  worktree holds its folder or lies inside it. The refusal names the folder to look at.

> [!WARNING]
> Trust a project only if you are willing to run its project commands with your account's rights.
> Checks and previews are not sandboxes.

#### Whose instructions a chat reads

Claude Code reads the instruction files of the folder a chat starts in: its `CLAUDE.md`, or its
`AGENTS.md` when it has no `CLAUDE.md` (Claude Code 2.1.277 or later).

- **A chat in a project's folder or worktree**, and a **Look on my behalf** chat, starts in that
  folder or worktree. It reads that folder's instructions, not your vault's.
- **A vault chat** started by choosing your vault under **Work in** or using **Message VIKI**
  in VIKI's launcher reads the vault's instructions. Shared projects join it, but Claude Code
  loads no `AGENTS.md` from an added folder, and its `CLAUDE.md` only when your own Claude Code
  setting turns that on. With no vault set, chats start in VIKI Agent's own folder instead.
- **A Bot**, in its chats, task threads, Bot-thread turns and routine runs, starts in your vault
  but does not read the vault's instructions: VIKI Agent asks Claude Code to skip them. It gets
  its profile's instructions, VIKI Agent's memory rule and its Bot rules instead
  ([What a Bot reads](bots.md#what-a-bot-reads)). For a Bot working in its worktree, its Bot rules
  tell it to read the worktree's `CLAUDE.md` and `AGENTS.md` before it reads or changes files there.
- **A vault made with Start with VIKI** tells your own chats, in its `AGENTS.md`, to read a
  folder's `CLAUDE.md` and `AGENTS.md` before working there. In another vault, add that rule to
  your instructions, or ask Claude to read them.

#### The Projects view

The first line says where things stand: "Nothing needs you.", or counts of worktrees that need you,
are ready to merge, are merged and are working, then **Next:** with the main button of the first
worktree that needs you, is merged or is ready to merge, and its name. Below it each project shows
its name, its worktree count, and **Not trusted**, **Protected** or **Folder not found** when that
applies. The worktree table has a **Size** column, which reads "—" until the size is measured.
**Refresh** reads again; the view also reads again about once a minute while it is open. In a
window narrower than 800 pixels, the page you open replaces the tree, and **← Projects** brings the
tree back.

Each worktree shows one stage, listed here in the order the tree sorts them, with its main
button:

- **Needs you:** a creation failed (**Retry**, with **Dismiss**), or a chat there waits for your
  answer or approval (**Answer in chat**).
- **Merged:** its work is proven merged ([below](#how-a-merge-is-proven)) and no chat there waits
  or runs. **Clean up**. If Git then shows uncommitted changes, a conflict, a stopped merge or
  rebase, or a new commit, the worktree is no longer **Merged**; **Refresh** checks the merge again.
- **Ready to merge:** the pull request is open, not a draft, its checks passed or it has
  none, it is approved or needs no review, and its head is the worktree's latest commit. **Merge #n**.
- **Working:** a reply is running in a chat there. **Open chat**.
- **In review:** the pull request is open and waiting on checks or review. **Mark ready for
  review** for a draft, **Waiting for checks** or **Waiting for review** (text, no action).
- **Setting up:** the worktree is being made. No button.
- **Idle:** nothing is running. **Open chat** when a chat exists there, else **Start chat**.
- **Missing:** the folder is gone. **Remove from list**, or cleanup drops it after its idle window
  ([Clean up and Remove from list](#clean-up-and-remove-from-list)).

An untrusted project has one button, **Trust this project**, on the project's line. The worktree's
own page reads Git and can also offer **Commit…**, **Commit in chat** (when VIKI Agent cannot
commit itself because an operation is in progress or the change list is truncated) and
**Integrate into** the base branch (when the branch is ahead, has no remote and can fast-forward).
**Clean up** appears only for a merged worktree. **Needs you** also covers an open pull request
with failed checks, changes requested or a conflict (**Send failures to chat**, **Send review to
chat**, **Update from base**).

#### Pull request buttons

The main button depends on the state of the pull request. For a code card, publish from
[Kanban](#kanban). The card's worktree can offer **Mark ready for review** and **Merge #n**.
Other Bot worktrees have no pull request actions.

- **Publish draft PR:** the branch has no remote copy yet. A confirm shows the branch, the base
  and the title, then VIKI Agent pushes and opens a draft pull request.
- **Open draft PR:** the branch is pushed and has no pull request. The same confirm, then the draft
  opens. The title is the worktree's purpose, else its name; the body is empty.
- **Neither is offered** while this computer holds no copy of the base branch from GitHub, since
  GitHub may not have that branch. The page says to push the base first (`git push -u`). When GitHub
  already has it, **⋯ More › Update from base** fetches the copy and merges it.
- **Mark ready for review:** a draft that is open at the branch's latest commit. No confirm.
- **Merge #n:** only at **Ready to merge**. The confirm reads "Squash-merge PR #n "title" into
  base at commit (12 characters)? VIKI Agent then removes this worktree, its scratch folder, its
  local branch and the files Git ignores there, such as .env or local notes." GitHub merges only
  that commit, into that base.
- **Send failures to chat** and **Send review to chat:** put the failed checks or the review in
  the worktree's chat as an unsent draft.
- **Waiting for checks** and **Waiting for review:** text only.
- **Remove worktree:** the pull request was closed without a merge; it opens the remove dialog.

After **Merge #n** VIKI Agent removes the worktree at once, but only when the merge proof holds
and nothing is uncommitted, unpushed or in use; its git-ignored files go with it. Otherwise the
worktree stays and the page says why. A merge queue reads "in GitHub's merge queue". When `gh` is missing the button reads
**Push, then open on GitHub** or **Open on GitHub**, with **Install gh**; when it isn't signed in
the row says to run `gh auth login` in a terminal. These write to GitHub only on your click, and
never run `--admin`, `--auto`, close, comment or review
([Pull request writes from the window](security.md#pull-request-writes-from-the-window)).

A chat can read every worktree's pull request in one project with `viki-agent project pulls
<project-id>`.

A project's page has the tabs **Worktrees** (a table with stage, worktree, branch and base, Git state,
pull request, size and the main button, plus **Archived worktrees** with **Restore**, and
[worktrees made outside VIKI Agent](#worktrees-made-outside-viki-agent)), **Files** (the folder's
tree and quick open; in a trusted project, **Edit** changes an open file), **Issues** and
**Settings** (see
[A project's Settings tab](#a-projects-settings-tab)).

A worktree's page shows its stage, one line of why, the main button, its branch and base, and the
chats there with **New chat**. Its tabs are **Changes**, **Checks**, **Pull request** and
**Previews**. **⋯ More** has **Open terminal**, **Copy path**, **Update from base**, **Abort merge…** (while a
merge is stopped) and **Remove worktree…**.

#### Changes, ahead and behind

Every worktree row, in the tree and in the project's table, has a Git line such as "2 changed ↑3
↓1": the number of changed files, the commits ahead of the base (↑) and behind it (↓). "clean"
replaces the count when nothing changed. The table's branch column reads "{branch} → {base}", for
example `viki/fix-login → origin/main`. The base is the main checkout's branch, or its copy on the
remote when the project has a remote VIKI Agent can use, such as `origin/main`; its page line reads
"{branch} from {base} · 2 changed · ↑3 ↓1 origin/main". While the remote's copy is not on this
computer, because the base was never pushed or fetched, the counts and the **Commits** in **Work**
are against your own branch, and the page line ends with its local name. "↑? ↓?" means there is no
base to count from, for example when the main checkout is on no branch. A worktree with a merge or
rebase stopped says so, for example "A merge stopped with 2 conflicts." When Git can't be read, the
row says **Git status unknown.** and the worktree's page offers **Refresh**. Under each project, **Main
checkout** shows its branch and its change count, or "clean".

VIKI Agent reads this when you open **Projects**, when you select **Refresh**, when you come back
to the window, when a chat's turn ends in a worktree, and after a Git action of the app. It reads
a project at most once every 10 seconds, except after **Refresh** or one of its own Git actions, and
has no timer. Reading changes nothing in the worktree.

On a worktree's page the main button follows its state:

- **Fix conflicts in chat** when a merge or rebase stopped with conflicts. It opens the worktree's
  chat, or a new one, with an unsent draft that says what stopped; you decide whether to send it.
- **Update from base** when the branch is behind its base. It fetches the base and merges it into
  the worktree. If the remote cannot be read (you are offline, or the sign-in is refused), it merges
  the last fetched copy and says "Updated from the last fetched {base}. The remote could not be
  read."
- **Pull** when the branch's remote copy is ahead, **Sync** when it is both ahead and behind (pull,
  then push), and **Push {n} commits** ("Push 1 commit") when only your side is ahead.

In **Review**, **Push {branch} to {remote}** names the destination. If Git's
`branch.<name>.pushRemote` or `remote.pushDefault` sends pushes to a different remote
from the one the branch fetches from, push from a terminal. VIKI Agent can't push that branch.

**⋯ More** also has **Update from base** at any time, and **Abort merge…** while a merge is stopped.
Abort asks first ("This stops the merge and returns the worktree to how it was before. Nothing from
the base is kept."), and it covers merges only; a rebase, cherry-pick or revert is finished in a chat
or terminal. Update merges and never rebases, resets or stashes. A merge that stops leaves its
conflicts in the worktree for you or a chat to resolve. While a chat's turn is running in the
worktree, or agents it started still work after the turn, the Git actions are off and the page says
"A chat is working here. Wait until its turn ends." On a Bot's worktree you can see its
health, but these Git actions are unavailable.
For a code card, see [Pull request buttons](#pull-request-buttons).

Each answer is one line on the page: "Updated from {source}.", "Already up to date.", "Pulled from
{source}.", "Synced with {source}.", "Pushed 1 commit.", "The merge was aborted." and, when a merge
stops, "The merge stopped with 2 conflicts. Fix them in a chat." When the remote could not be
read, the "up to date" and "Pulled from" answers name the last fetched copy and say so. A refusal says why and changes
nothing unless noted:

- **Commit or discard this worktree's changes first.** Update, Pull and Sync need no changed tracked
  files.
- **There's nothing to update from yet.** The base or the branch's remote copy isn't there; fetch,
  or push the branch first.
- **Git refused the merge. Nothing changed.** Git stopped before it began, for example because an
  ignored file would be overwritten.
- **The merge stopped partway.** The merge failed after it began. Undo it in a chat or terminal with
  `git reset --merge`, then try again.
- **The merge stopped before it finished.** Git left a merge in progress without conflicts. Abort it,
  or finish it in a chat.
- **The answer did not arrive, so it may have finished or still be running.** The page read the Git
  status again. Choose **Refresh** for the latest before you try again.
- **This merge was already committed. Nothing was undone.** Abort found the merge already committed.
- **No merge is in progress.** Abort found nothing to abort.
- **A rebase or cherry-pick is in progress. Finish it in a chat or terminal.**
- **The merge could not be aborted.**
- **A Bot's copy changes only through its Bot.**

A Claude Code chat you opened in the VIKI Agent window can read and change the same state
with these `viki-agent` commands.

```text
viki-agent project health <slug> | project fetch <slug>
viki-agent worktree health <id>
viki-agent worktree update <id> [--from base|remote]
viki-agent worktree abort <id>
```

`health` reads; when its base has a null `oid`, the remote's copy is not on this computer and the
counts are against your local branch. `project fetch` fetches the project's base branch. `update` and `abort` name the head
that `health` just read, and run at once only in a worktree the calling chat made. For any other
chat's or the window's worktree they wait for your **Apply**. An applied update that stops with
conflicts ends as failed, and the stopped merge stays in the worktree. A Bot's worktree is refused.

On Windows, macOS and Linux, trusted projects offer checks and terminals; previews run on
Windows. Checks use cmd.exe on Windows and /bin/sh on macOS and Linux; write commands for the
computer where they run. Review the branch, changed files and command before using these controls.
The app does not require checks to pass before integration or push.
**Refresh** on the Checks and Previews tabs reads the list again, for example to see a run that was
started in another window.

#### New worktree

For a separate worktree in one project, choose the trusted project under **Work in** in a
new chat draft. You can change your mind while drafting. The first **Send**
creates a worktree named `chat-…` on a new `viki/chat-…` branch from the last commit in the
project's local checkout. VIKI generates the name without using your message. If VIKI
cannot confirm the worktree, **Send** again to check for it or start a new session. If you go to
another chat or page while the worktree is made, the message is not sent: its draft keeps the text
and says so.

To use an existing checkout, open the chat's menu and choose **New chat in this worktree**
or **New chat in main checkout**. To choose a name, starting point or additional projects,
use **Projects**.

**New worktree**, on **Projects** or on a project's page, asks for the **Project**, a **Name**
(lowercase letters, digits, `.`, `_` and `-`, up to 64), **Start from** (**Current checkout** or a
**Branch**), **Also in** (below), a **Purpose** and a **First message (not sent)**. **Create worktree** closes the
dialog at once and shows the worktree as **Setting up**. When the project has a remote and you
typed no branch, a first step **Fetch {base}** brings the base up to date and the worktree starts
from that commit (**Start from** then reads "{base}, fetched now"); a second step, **Create
worktree**, follows. If you are offline the row says "Fetch {base}: offline." with **Retry** and
**Use last fetched {base}**. **Also in** does not fetch. The worktree is made at
`<work home>/<project>/<name>` on the branch `viki/<name>`. When the name or the
branch is refused, **Retry** opens the form again with what you typed, so you can choose another.
**Dismiss** drops the row, and **Projects** keeps its first message above the list. A refusal shows
on the row with **Retry** and **Dismiss**:

- **Trust this project first.**
- **That name was used before in this project. Choose another.**
- **VIKI Agent keeps at most 32 worktrees. Remove one first.**
- **Less than 5 GB free in the work home.**
- **A branch with that name already exists.**
- **Can't use the work home. Check its location in Settings.**

If the answer to a create is lost, VIKI Agent reads the list: a new worktree of that name counts as
made, and your first message is kept as for any other.

The chat opens with your first message in its message box, unsent. If you leave the page or have
**New worktree** open again when the worktree is made, no chat opens and **Projects** keeps your
first message above the list until you choose **Dismiss**.

**Also in** appears when you start from **Current checkout** and other trusted projects exist. Tick
projects to make the same branch `viki/<name>` at `<work home>/<project>/<name>` in each of them
too; the dialog shows "One branch: viki/\<name>". Every worktree is made or none: a refusal names
the project it came from, and a worktree already made is removed again. Its branch stays, and the
name stays used after a failed try, so choose another name to retry. The chat that starts is in
the first project's worktree only. Up to 8 projects at once: the one you chose and 7 more.

#### Clean up and Remove from list

On the worktree page, **Clean up** asks you to confirm and says that ignored files go with
the worktree. Copy any ignored files you want to keep to another folder first.
VIKI Agent checks the worktree again. If it keeps the worktree, the page says why. It answers once
the worktree is out of the list and deletes its folder after that. If "The answer did not arrive.",
look at the list: the worktree may already be gone. After the project's Git settings changed,
**Clean up** in the **Worktrees** tab offers **Confirm the current settings**. A merged worktree you
adopted has **Remove worktree** instead of **Clean up**.
When cleanup succeeds, the page shows one of two results.

- "The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted
  too, unless a program still had it open." The worktree was clean and its work was proven merged, so VIKI Agent also tries to delete
  its local branch.
- "Its work is archived and its branch is kept. Ignored files were deleted, and so was its
  scratch folder, if it had one, unless a program still had it open." You can [restore the worktree](#worktree-cleanup) for 30 days.

**Remove from list** on a missing worktree drops its record at once, keeps its branch and deletes
any scratch folder. The cleanup sweep drops such a record by itself only once the worktree has
been idle for 24 hours since its record last changed (72 hours for one you named), merged or not,
so a folder you moved by hand can still be reconnected with `git worktree repair`. It keeps the
scratch folder. On a project whose folder is gone, use **Remove from list…** on its
**Settings** tab.

**Remove worktree…** deletes the worktree's folder, including ignored files such as build
output, and its scratch folder, and keeps the branch and its commits. VIKI Agent keeps the
worktree, in use as before, if any of these apply.

- Files are changed or new, a chat runs there, or a closing chat or another program has the
  folder open.
- Git marks files `assume-unchanged` or marks files still on disk `skip-worktree`, or a file was
  edited with the same size and time.
- A merge, rebase, cherry-pick or revert is in progress, the worktree has its own Git refs,
  or a detached HEAD holds commits that exist nowhere else. That includes a worktree whose folder
  was moved or is on an unplugged drive.
- VIKI Agent finds a protected folder inside the worktree.
- An ignored folder holds another Git repository. The message names the folder: move or delete it
  first.
- A folder from an earlier removal (`.trash-…`) remains beside it. Check that folder for
  files you need before trying again.

**Kept: its work is in an archive** marks a worktree VIKI Agent was restoring or cleaning up when
it stopped. Don't commit there: files that were not written yet look deleted. Copy out anything
newer, delete the folder, then select **Remove worktree…**; the archive is then under **Archived
worktrees** again, for 30 more days.

#### In a chat and on Kanban

In a chat, **Work** shows only the ready worktree linked to the chat
or the main checkout you started it in. A draft opened in an existing checkout shows it
before the first message. If the chat has no linked checkout or VIKI cannot confirm it,
**Work** says so. In the main checkout, **Branch** names the checked-out branch, **Changes**
lists local changes, and **Pull request** shows the result for that branch. Select a changed
file to see its diff. A worktree also shows its stage, base and main action. Select its name
to open its project page.

Open **Overview** between **Work** and **Connectors** to browse project branches. In a vault
chat, you can inspect shared projects and worktrees here. When several are available,
use **Project and checkout** to switch between them. This changes only the details in
**Overview**. Your chat, permissions, files and terminal keep their original folders.

**Branches · {project}** shows the base branch and the main checkout's state, then one row per worktree
with its stage, commits ahead and behind, pull request number and checks, and who works there (a
Bot's face or the chat). In a worktree chat, the chat's own worktree comes first, marked **here**
(under the worktree it stacks on, if any), and a worktree whose pull request targets another
worktree's branch sits indented under it. A long tree folds to about five rows, keeping a worktree
with the ones stacked on it; the rest wait behind **Show N more**, and a worktree that needs you
stays in view. Each row takes one line on a sidebar 300 px or wider and two below; selecting it
opens the chat working there, or the worktree's page when none is.

For a chat in a worktree, **Work** shows the pull request (number, title, state,
review decision, checks passed, failed and running with up to five failed checks named, and how long
ago it was read), **Open on GitHub**, the **Changes** against the base (a letter per file, line
counts, five rows then **Show all**) and the **Commits** ahead of the base. The worktree's card also
shows how far it is ahead of and behind the base and why its stage is what it is. An open pull
request refreshes about every 60 seconds and after each reply while the worktree is visible
in **Work** or **Overview**. After a failed read the app waits longer. **Retry** reads at once.
Reads use your own `gh`, and the card says so when `gh` is missing or signed out. Nothing
is written to GitHub from here. **Work** carries a mark while the stage is **Needs you**.
VIKI reads the project's Git status when you open the tab and after a reply.

In a vault chat, **Overview** opens the active vault or its inbox and shows three folder counts.
A dash means the count is unavailable. **Notes in this chat** links to up to three notes,
starting with recent edits and then recent reads. The **Files** tab has the full list.

**Uncommitted changes** lists notes and files changed since the last commit, with this chat's
changes first. A letter identifies each change and a dot marks **Changed in this chat**.
**Show all** expands the first five rows. A note opens in **Vault**, a folder opens the folder, and a
deleted note is not a link. The list holds at most 200 names. Names the app treats as private, such
as `.env` files, keys and credentials, are counted but not listed, and a staged rename counts as two
changes. The list appears only when the vault folder is the top of its own Git repository; otherwise
the count alone is shown. **Shared projects** lists each project's main branch state, its worktrees
and how many need you; a row opens the project.

A chat's header shows where it works, in a chip. Select it for the branch and base, the path,
**Show worktree**, **Open terminal here** and **Manage in Projects**:

- "{project} › {name}" and its stage, for a chat in a worktree, or for a vault chat in the newest
  worktree it made with `viki-agent worktree new` that is not removed or being removed;
- "{project} · main checkout", for a chat in a project's own folder;
- "{project} · Bot worktree", for a Bot's worktree;
- "{n} projects" ("1 project"), for a vault chat that also works in shared projects;
- no chip, otherwise.

A chat's menu in the left sidebar offers **New chat in this worktree**, or **New chat in main
checkout**, which starts a chat in that same place. The right sidebar's **Files** tab opens with an
Explorer: **This chat**, **Project**, **Vault** and **Bot** views (a view that does not apply is
hidden), **Find a file** and **Changed only**. With Projects on, a project's folder also offers **Open
in Projects**. For a chat in a worktree, **This chat** shows the project's main checkout, and a
worktree row opens the worktree's page, where its own changes are. A vault chat that made a
worktree with `viki-agent worktree new` counts as working in the newest one that is not removed or
being removed. **Work** shows it when it is ready. If you switch agents, **Work** can still
show a ready worktree from the earlier conversation when its project remains shared with
this chat. **This chat** shows its project and names the worktree, and **Project** marks
the worktree **here**. In Projects and in **Work**, the worktree's stage follows the chat,
and **Open chat** opens it. The chat itself still runs in the vault. A Kanban card shows a chip "name · stage"
for each worktree made for it; the chip opens the worktree's page. In [the live list](#the-live-list), a chat that
works in a worktree reads "name · stage" under its title.

#### Review: the pull request

When a worktree's **Pull request** tab opens, it shows the GitHub pull request of the
branch the worktree has checked out: its number and title, which open the pull request on GitHub,
its state (open, closed or merged), whether it is a draft, its review decision (approved, changes
requested or review required), and each check with its result in words and a mark, and a
**Details** link to it on GitHub. VIKI Agent reads it through your own GitHub CLI (`gh`), signed
in as for the **Issues** tab, from the github.com repository the branch pushes to, when Review
opens and each time Review reads the worktree again, such as on **Refresh**; it does not read it on
a timer. It shows the pull request whose head is the branch's latest commit, else the newest open
one from that branch, marked as not on this commit, and names the branch's other pull requests by
number; with none, the panel says the branch has no pull request on GitHub, and **Open pull
request page** stays. This tab only reads; the pull request buttons below are the only writes
to GitHub.

- **Send to chat:** reads the pull request's review comments, then puts them, quoted as text from
  GitHub, with the names and links of the failed checks, in the message box of the worktree's
  chat, after anything already there, and opens that chat. Nothing is sent until you send it.
  With several chats in that worktree you choose one; with none, a new chat opens in the
  worktree. With no review comments and no failed checks, the panel says so and changes nothing.
  A chat whose message box is still saving or has a send pending, or that would grow past the
  message box's limit, refuses, and nothing changes.
- **Long discussions:** each comment longer than 8,000 characters is cut with a line saying so,
  and at most 200 comments, with 65,536 characters of text and file paths between them, are
  kept in all, the reviews first, then the line comments, then the conversation; the text Send to
  chat writes then says that only part of the comments is quoted.

A chat opened in the VIKI Agent window can read the same pull request with its
`viki-agent pull` command, `--comments` for its comments
([The viki-agent command in chats](security.md#the-viki-agent-command-in-chats)).

#### Issues

The **Issues** tab lists up to 50 open GitHub issues of the folder, or of the worktree you pick
in its **Checkout** list: each issue's number, title, labels, author and when it was last updated.
VIKI Agent reads them when you open the tab, select **Refresh** or search. Type GitHub's own
search words in the search box, such as `label:bug`, then press Enter or select **Search**; an
empty search lists every open issue again.

- **New worktree from issue:** reads that issue, then opens **New worktree** named
  `issue-<number>`, with the issue's number, title, link and text in **First message (not sent)**.
  The text is quoted and marked as written by others on GitHub. Nothing is sent until you send it.
  If the issue can't be read, nothing opens and the tab says why.
- **What it needs:** the GitHub CLI (`gh`) installed and signed in (`gh auth login` in a
  terminal). VIKI Agent runs your own `gh` to read the issues, and never signs it in or out.
  Without `gh`, the tab offers **Get the GitHub CLI**, which opens its install page.
- **Which repository:** the github.com repository the checked-out branch pushes to (its
  configured remote, else `origin`). A folder on another host, with no remote, or with no branch
  checked out (a detached HEAD) shows why there are no issues instead.
- **Long issues:** an issue's text longer than 65,536 characters is cut, with a line saying so at
  its end.

A chat opened in the VIKI Agent window can read the same issues with its `viki-agent issues`
command ([The viki-agent command in chats](security.md#the-viki-agent-command-in-chats)).
`viki-agent issues` and `viki-agent pull` need `--workspace` with a project's ID, which
`viki-agent project list` shows; without it they refuse and say so.

### Worktree cleanup

VIKI cleans up the worktrees it made. A full sweep runs at launch, after recovery, and every
6 hours. In between, a sweep every 10 minutes looks only for work that was merged since.

- **Removed:** a clean worktree whose work is **proven merged** ([below](#how-a-merge-is-proven))
  and that no chat, terminal, check or preview is using. It does not wait: the next sweep, within
  about 10 minutes of the merge, removes the worktree with its ignored files and its scratch
  folder, then tries to delete its local branch. The reason reads "No changes, and its work is
  proven merged."
- **Merged, but waiting for its idle window:** a merged, clean worktree is removed only after it
  has been idle for 24 hours (72 for one you named) in these cases.
  - Its latest commit was not made on its own branch, as in a new worktree or one only updated,
    rebased or reset to other work, and no merged pull request of that branch ends at that commit.
    Projects says **Not merged** for it.
  - You restored it from an archive and have not committed there since.
  - Its branch has an open pull request on any github.com remote of the repository.
  - GitHub could not be asked for pull requests, so an open one may be missing. A later sweep asks
    again. A remote GitHub does not know does not count, nor does a project without one.
- **Merge state:** each worktree in Projects says **Merged** (with the pull request's number when
  one is known), **Not merged** or **Not checked**, and the **Clean up** and **Remove worktree…**
  confirmations say it too.
- **Kept while its pull request is open:** a worktree whose branch has an open pull request on
  GitHub stays, changes or not ("Its pull request is still open."), unless it is clean, its work is
  proven merged and its idle window has passed.
- **Archived for 30 days, its branch kept:** an eligible worktree with uncommitted changes, or
  a clean one whose work is not proven merged ("Its commits aren't proven merged; its branch
  stays."), pushed or not. The sweep never deletes the branch of an archived worktree.
  If another copy of VIKI Agent made the archive using a separate data folder, this copy
  keeps it for 90 days.
- **The worktree's branch:** cleanup can delete the local branch even if a remote has a branch
  of the same name. It keeps the branch if another worktree has it checked out or the merge
  can no longer be confirmed. Cleanup leaves remote branches alone.
- **Ignored files:** such as build output, `node_modules` and `.venv`, are not archived. They go
  with the tree.

If VIKI Agent finds a protected folder inside the worktree, it keeps the worktree.

#### Storage

The **Storage** button in the Projects header opens the Storage panel. Its first line reads, for
example, "Work home: 12 GB of 50 GB budget · 80 GB free", and says "at least" while a measurement
is still running. The panel lists each worktree with **Size**, **Scratch**, **Idle since** and
**What cleanup does**, the **Rules** cleanup follows, and the temporary files of running chats.

- **Budget:** set **Work home budget (GB)** in Settings (key `code.storage_budget_gb`). There is no
  budget by default. With one set, the panel says when the work home is over it.
- **Free space:** a new worktree is refused when the drive has less than 5 GB free, and so is a
  restore ("New worktrees are refused under 5 GB free").
- **Reclaim build output…:** select it, read the preview of build output and caches in idle
  worktrees, then select **Delete** to remove them; **Cancel** sends nothing. Reclaim deletes
  only git-ignored folders an ignore rule names whose own name is a build output or cache name:
  `node_modules`, `__pycache__`, `dist`, `build`, `out`, `target`, `coverage`, `htmlcov`,
  `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.parcel-cache`, `.vite`, `.angular`, `.gradle`,
  `.tox`, `.nox`, `.eggs`, `.venv`, `.pytest_cache`, `.ruff_cache`, `.mypy_cache` or a name
  ending in `.egg-info`, matched exactly, case included. A folder with another name that only
  ignores itself, with its own `.gitignore` of `*`, is not deleted. Other ignored folders, such
  as local notes, a plan under an ignored `docs/work/` or editor settings like `.idea`, stay,
  and so do loose ignored files such as `.env`, folders holding only such files, and folders
  named in `.worktreeinclude`. A folder that is a link or junction, or sits under one, is left
  alone, and a worktree with a protected vault moved into it is skipped. Each folder is moved out of
  the worktree before it is deleted. On Windows, a folder that can't be moved because a program
  holds files in it is left whole, and the result counts it as left. The preview expires after 10
  minutes; select **Reclaim build output…** again for a new one.
- **After a reclaim:** setup runs again next time you use the worktree.

A chat can read the same numbers:

```text
viki-agent storage show [--json]
```

#### How a merge is proven

A worktree counts as merged only when one of four checks proves it, and any doubt reads "not
proven". The checks compare its last commit with the base branches of the project: its main
checkout's branch, the remote's default branch, `main` and `master`, each local and remote-tracking
(a worktree's own branch, local or remote, is never its own base).

1. **Already in the base:** the last commit is part of a base branch's history.
2. **Same content in the base:** merging the branch into a base branch would give exactly the
   base's own files, as after a squash merge. A branch whose commits change no file in the end (an
   empty commit, or a commit and its revert) is not proven this way. This uses `git merge-tree --write-tree`, which needs
   Git 2.38 or later; older Git reads "not proven". A conflict, a timeout or any error also reads
   "not proven", and so does any merge driver in a Git configuration the repository reads (a
   `merge.<name>.driver` setting in its own, your global or the system configuration, whether or
   not a file uses it, as in the `merge=ours` recipe): the command then doesn't run. A file Git
   merges with its built-in `union` driver, which keeps both sides' lines, also reads "not proven"
   when either side changed it. The command
   may leave a few unreferenced objects in the repository's object store; it changes no branch and
   no file.
3. **A merged pull request:** GitHub lists a merged pull request into a base branch whose last
   commit is the worktree's last commit. A merged pull request into another branch, or with a
   different last commit, proves nothing on its own.
4. **Inside a merged pull request:** the worktree's last commit is part of the history of a merged
   pull request into a base branch, as when a stacked branch lands inside another branch's pull
   request. That pull request's last commit must be on this computer.

A merged pull request counts only in a repository you work with: the one the worktree's branch
pushes to, or the one your main checkout's branch or a local base branch tracks. In any other
github.com remote, such as somebody's fork, only an open pull request counts, to keep the worktree.

The pull request check reads GitHub through your own GitHub CLI (`gh`): for each cleanup run it
lists the newest 200 pull requests of every github.com remote of the repository. One remote
failing does not stop the others. A sweep waits up to 20 seconds for `gh` if another read is using it.
Without `gh` (not installed, signed out, busy or too slow), the pull request check proves nothing
and cannot see an open pull request. A worktree only that check could prove is then archived,
never removed. The two Git checks still work.

In **Projects › Worktrees › Archived worktrees**, find the branch and archive date and select
**Restore** within 30 days. VIKI recreates the worktree on its original branch with saved
uncommitted changes and untracked files. Git-ignored files and the scratch folder are not restored.
If a restore fails part way, VIKI takes back what it had made and offers the archive again.
After you change **Work home**, set it back to restore a worktree archived from the old one.

A chat whose worktree was archived says so when you send to it, and points to the **Worktrees**
tab. **Settings › General › Clean up idle worktrees** turns this off, and the Storage panel has
the same switch. Even with cleanup off, each sweep retries deleting folders left over from
earlier removals. It keeps a folder that might hold the only copy of your work.

A copy of a project that a Bot chat or Bot thread still uses is kept, and the **Worktrees** tab
labels it **In use by a Bot chat**. A copy whose chat, thread or Bot was deleted is removed when
its work is proven merged, kept while its pull request is open, and otherwise archived with its
branch kept, even with cleanup off.

A worktree a chat made in the work home ([below](#worktrees-a-chat-makes-in-the-work-home)) goes
through the same sweep, with two differences: a tree you or the chat **pinned** is kept, and its
scratch folder is deleted with it, never archived. When its folder is already gone, the sweep
keeps the scratch folder and **Remove from list** deletes it.

### Worktrees a chat makes in the work home

A chat you opened in the VIKI Agent window can make its own worktree for code work, list the
worktrees, and finish one, by running `viki-agent`
([The viki-agent command in chats](security.md#the-viki-agent-command-in-chats)). Each trusted
project has a short name (its slug, from the folder's name), and `viki-agent
project list` shows them.

- **Where they go:** the work home, one folder per project. Its default is a `viki-work` folder
  in your home folder. **Settings › General › Work home** (`code.work_home`) names another
  absolute path; leave it empty for the default. A chat's change to this setting waits for your
  Apply, like any setting that is not about how the window looks.
- **What the folder must be:** not a project or inside one, not inside a Git repository, not
  VIKI Agent's data folder or the folder of Bot copies beside it, nor inside or around either, and
  with no link in its path. An existing folder must already be private to you, else VIKI Agent
  refuses to use it; a missing one is created private. If it can't be used, the command says so
  and points you to **Settings › General**.
- **What a chat gets:** `<work home>/<project>/<name>`, a worktree on its own branch (default
  `viki/<name>`, from the folder's last commit unless `--from` names a branch, tag or full commit
  id), and an empty private scratch folder `<work home>/<project>/.scratch/<name>`. The command
  replies with the worktree's path, scratch folder, branch and base commit. The name is 1 to 64
  letters, digits, `.`, `_` or `-` and unique within the project, even after the worktree is
  removed. A purpose is a line of text up to 200 characters.
- **Where the window shows it:** a vault chat counts as working in the newest worktree it made
  that is not removed or being removed. **Work** shows it when ready. **Overview** keeps the
  vault counts and changes. The **Files** tab's **This chat** and **Project** views show the
  worktree's project, and the chat's header shows the worktree's chip. The worktree counts
  the chat as its own in Projects and in **Work**. The chat keeps running in its own folder.
- **Hooks are off:** a worktree a chat makes is added with the repository's hooks switched off,
  as for a Bot's copy.
- **Local files:** a `.worktreeinclude` file at the main checkout's root, in gitignore syntax,
  names files to copy into a new or restored worktree made in the window or by a chat. Only
  files that are git-ignored in the main checkout and match a pattern are copied: regular files,
  never through a link, never over an existing file. It copies all or nothing, under 2,000 files,
  500 MiB in total and 50 MiB per file. A `**/` pattern does reach into a wholly ignored folder.
  The copy runs nothing. Bot copies and adopted worktrees get none.
- **Setup check:** add a saved check in the **Checks** tab with **Run in every new worktree**
  ticked. Each project has at most one; the box is set only when you add the check, so to
  change it, delete the check and add it again. VIKI Agent runs it on its own only in a worktree
  you make in the window. While the check already runs in another worktree, or four checks are
  running, the new worktree's setup waits: its row in **Checks** says so, and it starts when a run
  ends. Closing VIKI Agent drops a waiting setup: start it yourself in **Checks** then. A
  **Restore**, in the window or by a chat, gets its `.worktreeinclude` files only: in the window
  its setup is one click in **Checks**, and a chat's restore still waits for your **Apply**. A
  chat's new worktree gets its files at once, but its setup check waits for your **Apply** too;
  the reason is that a chat made it, or that it was restored. The check is a command you typed and
  runs the repository's code with your account's rights and no sandbox. The run is an ordinary run
  of that check: see its output and history in the **Checks** tab.
- **What the reply shows:** a chat's `worktree new` and `worktree restore` replies show
  `included` (copied, skipped, refused) and `setup`. `worktree list` shows each tree's `setup`:
  `none`, `held`, `running`, `passed`, `failed`, `timed_out`, `cancelled` or `interrupted`.
  `not_started` appears only in the `worktree new` and restore replies, when the hold itself was
  refused.
- **Card link:** `worktree new --card kanban/<card>.md` ties the new worktree to one Kanban card
  of the vault that is active in this launch. The card must be a note directly in `kanban/`
  whose front matter VIKI Agent can read. If the card has `project/<slug>` tags, one of them must
  name the `--project`'s slug; a card without front matter or without such tags passes. Otherwise
  the command is refused before any folder is made: `card_not_found` (status 404, not a card on
  Kanban in this vault), `card_other_project` (409, the card's project tags name another project)
  or `vault_unavailable` (409, no vault is open, or VIKI Agent can't read the vault's Kanban just
  now; run it again). Every worktree row in `worktree new`, `worktree list` and the window's
  worktree list shows `card` as `{"vault_id", "ref"}`, or `null` for a worktree with no card. The
  check writes nothing to the card, and the link is kept with an archived worktree and shown again
  after a restore. A worktree has at most one card.
- **Disk space:** a new worktree is refused when less than 5 GiB is free where it would go.
- **Limit:** chats together can hold at most 16 live worktrees, inside the 32 that VIKI Agent
  keeps in all, so a new one is refused with `worktree_limit` until one is finished with
  `worktree done`. Restoring a chat's archived worktree counts the same way. Worktrees made in
  the window and Bot copies keep the rest.
- **Commands:**

  ```text
  viki-agent chat start --worktree <id> --message <text> | chat list
  viki-agent chat read <id> | chat send <id> --message <text> | chat stop <id>
  viki-agent project list | project show <slug>
  viki-agent worktree list
  viki-agent worktree new --project <p> --name <n> [--from REF] [--branch B] [--purpose T] [--card REF]
  viki-agent worktree set <id> [--purpose T] [--pin|--unpin]
  viki-agent worktree done <id> | worktree restore <id>
  viki-agent project health <p> | project fetch <p> | worktree health <id>
  viki-agent worktree update <id> [--from base|remote] | worktree abort <id>
  ```

  The last two lines are described under [Changes, ahead and
  behind](#changes-ahead-and-behind).

- **Finishing:** `worktree done` removes the tree when its work is proven merged
  ([how](#how-a-merge-is-proven)), otherwise archives it
  with its branch kept (30 days, restorable from the project's **Worktrees** tab or `worktree restore`). It
  does not wait for the idle window and works with **Clean up idle worktrees** off. A pinned
  tree, one a chat or task is using, a Bot's copy and one whose pull request is still open are
  refused (`pr_open`, status 409: "Its pull request is still open. VIKI Agent removes it after the
  PR merges."). `done` runs at once only for
  a worktree the calling chat made. For any other chat's or the window's tree it waits for your
  Apply, which shows **Finish worktree**, and the command exits with code 3.
- **Pin:** `worktree set --pin` keeps a tree out of the cleanup sweep until `--unpin`. `set` and
  `restore` act at once.
- **Bot trees stay where they were:** the copies Bots work in still use VIKI Agent's own private folder.
  A worktree you make with **New worktree** in the window goes in the work home, like a chat's.
- **Worker chats:** Open **Settings › Chat › Worker chats**. Under **Worker agent**, choose
  **Claude Code** (the default) or **Codex** for new workers. Existing workers keep their agent.
  **Hand work to other agents** sets their permissions: **Ask**, the default, or **Auto**. **Off**
  blocks them. Ask an ordinary Claude Code chat to split the work. Up to 3 workers run
  at once across all chats, each in a worktree its chat made. **Ask** doesn't ask before a worker starts. A Codex chat
  can do the work but can't start workers. To have the result come back into the same reply, let
  the chat [hand work to another agent](#hand-work-to-another-agent) instead.
  - Claude Code workers use Manual for **Ask** and auto mode for **Auto**.
  - Codex workers can edit their worktree in both modes. **Ask** sends approval requests
    to you. **Auto** lets Codex review them. Workers don't inherit **Full access**.
  - A worker has the rights of the chat that asked. It runs in **Auto** only while that chat is in
    **Auto** too. From a chat in another mode, it starts as under **Ask**. In **Auto** it can push
    commits or change GitHub without you seeing it first, so protect important branches on GitHub.
    [Worker safeguards](security.md#worker-chats) differ by agent.
  - Open **Decision › Running chats** to open or stop a worker. **Stop all** ends them all.
    Both also end the agents and commands a worker left running in the background, which closes
    its chat. You can open it again.
  - A worker counts as working while agents it started still work after its turn.
  - If you close a worker's chat without stopping it, the next message from the chat that started
    it opens it again.
  - `chat read` shows the latest 20 messages: up to 32,000 characters of the newest reply and
    4,000 of each other one. A message that was cut has `"truncated": true`.
- An upgrade leaves one [backup](troubleshooting.md#read-only-recovery-window) at the database
  version it started from. Schema 49 added worker records, 50 added lesson scores, 51 added
  actions and 55 added saved actions. Version 56 records approvals for vault cards and keeps
  cards with recorded runs approved. Version 57 records work a chat hands to another agent, 58
  the parts of a chat whose agent changed, 59 which handed-over chats only read a copy, 60 card
  proof, and 61 one table for the chats of every agent with its own sign-in.
  Checks made before version 60 have no recorded proof, so review those cards yourself. An
  upgrade from 57 leaves `app.sqlite3.v57-backup-<id>.sqlite3`. An older VIKI Agent refuses a
  newer database. Restoring the backup loses changes made since the upgrade.
- Going back to a version before schema 49 also drops every worker's record. Don't reopen worker
  chats there. They would start as ordinary chats with a `viki-agent` key.

### Bot worktrees in the Worktrees tab

When VIKI archives a Bot worktree, it appears under **Archived worktrees**. After you select **Restore**, the restored
copy loses its Bot label.

Cleanup leaves such a released copy in place, marked **Released**, when it cannot handle it safely:
the repository has a submodule, the copy's branch was switched or its HEAD detached, a merge,
rebase, cherry-pick or revert is in progress, a bisect is in progress or it holds per-worktree or
rewritten refs, it contains another repository, it has files hidden
from Git status (assume-unchanged or skip-worktree), it has large untracked files (over 50 MB in
one file or 200 MB in total), or a change it holds is under a Git filter other than Git LFS's,
which VIKI Agent's own Git does not run in a Bot worktree. The copy stays on disk and
counts toward the limit of 32 worktrees until you remove it. **Remove** in the
**Worktrees** tab can remove a clean copy with a switched branch or an uninitialised submodule.
It refuses an initialised submodule and checks for
[work Git status can hide](#clean-up-and-remove-from-list). Finish or abort any operation
in progress and save your work before trying again. Copy out any ignored files you need.

### Worktrees made outside VIKI Agent

Git can list worktrees that VIKI Agent did not make: ones you added with `git worktree add`, or
that another tool made. Open a project's page and its **Worktrees** tab. Below the worktrees VIKI
Agent manages, **Worktrees made outside VIKI Agent** lists them for that project, with
a count, and **Review** opens the list. Each row shows its folder, its branch and a verdict. Nothing
here runs by itself: reading the list changes no branch, file or worktree, and every action waits for your selection.

- **What is listed:** every worktree Git lists for the project except its main checkout, a folder
  you registered in VIKI Agent, a worktree VIKI Agent already manages and a worktree Claude Code
  made under `.claude/worktrees`. The last kind is only counted: "n worktrees made by Claude Code
  are not listed."
- **The verdicts:**
  - **Clean:** no uncommitted changes and every commit is on another branch, tag or remote, but
    its work is not proven merged ([how](#how-a-merge-is-proven)).
  - **Merged as PR #n** or **Merged (git proof)**: no uncommitted changes and its work is proven
    merged, by a merged pull request or by one of the two Git checks. A tree still at its base
    branch's commit reads **Merged (git proof)**. The pull request number shows when GitHub's
    answer is known, even if Git proved the merge first.
  - **Pull request #n is open:** an extra line on a row whose branch has an open pull request.
    Remove keeps that tree ("Kept: its pull request is still open.") unless it is proven merged.
  - **n uncommitted changes:** changed or new files; **n commits on no other branch or remote:**
    commits that exist only in this worktree.
  - **Locked in Git** (with Git's reason, when there is one): the worktree is locked. A locked
    row that is proven merged adds the merge words on a line of its own.
  - **Its folder is gone.** Git still lists a folder that no longer exists.
  - **Its folder is gone and its commit is on no branch, tag or remote; kept.** Git's record is
    all that holds that commit, so it has no action.
  - **Holds *branch*:** it has the main checkout's branch, a remote's default branch, `main` or
    `master` checked out. No action.
  - **VIKI Agent or a project folder needs this location.** It is, or lies in or around, a
    registered folder or one of VIKI Agent's own folders. No action.
  - **Detached HEAD; VIKI Agent leaves it alone.** No action.
  - **Holds a submodule. VIKI Agent leaves it alone.** The tree is listed but gets no actions.
  - **VIKI couldn't read this worktree.** It has no action. That includes a worktree that has
    its own Git config file (`config.worktree`, which a sparse checkout creates): VIKI Agent
    does not run Git against it.
  - **Not checked yet; the list ran out of time.** The rows share one 40-second budget. A row not
    reached in time can still be removed, and is looked at in full then.
- **Ignored files:** under its verdict a row says when its folder holds git-ignored files, such as
  build output, virtual environments, a plan under an ignored `docs/work/` folder or a local
  settings file: "Also holds *n* ignored files or folders that are not archived", with up to five
  names (a trailing `/` marks a folder) and "and *m* more" for the rest. The five names put
  ordinary files and folders before caches and dependency folders. "Ignored files were not
  checked." means the folder could not be read for them. Removing the worktree deletes these
  files, and an archive never holds them. Copy anything you want to keep out of those folders
  first. The confirm repeats this when any selected worktree holds some, and the result line says
  how many "ignored files or folders went with it".
- **Remove:** select rows, or **Select all proven merged or gone**, then **Remove** and confirm
  once. That button picks proven-merged worktrees and ones whose folder is gone, but not a
  worktree with ignored files or whose ignored files could not be read: select any other row by
  hand. The window
  sends the rows one at a time ("Removing 3 of 10…") and ends with a count of removed, archived,
  forgotten and kept. Before a worktree goes, VIKI Agent looks at it again in full and asks the merge
  proof again. VIKI Agent removes a clean worktree proven merged and tries to delete its local
  branch unless another worktree has it checked out. A remote branch of the same name stays
  on the remote. VIKI Agent keeps a tree if it finds a protected folder inside it, or if
  the branch has an open pull request and its work isn't proven merged. It archives other
  eligible worktrees for 30 days, removes their folders and keeps their branches. Select
  **Restore** under **Archived worktrees** in the **Worktrees** tab. The archive holds the
  committed work, uncommitted changes to tracked files and untracked files within the
  archive's size limits. It excludes git-ignored files (see **Ignored files**).
  The confirmation lists counts. It says "n proven merged: folders are removed and VIKI Agent
  tries to delete the local branches.", "n not proven merged: archived for 30 days, branches stay.", "n with an open pull
  request: kept.", "n gone: Git forgets them." and "n locked: kept."
  The list reads GitHub once, before any row is probed, through your GitHub CLI (`gh`), and only
  while at least 20 seconds of its 40-second budget remain; a Remove reads it once for its own
  tree. Git proofs run only for a tree with no uncommitted changes; a tree with changes is asked
  only about its pull request. If the proof or `gh` fails, a row reads as it would without them.
  A worktree that changed after the list was read, or has files open, is kept with the reason.
  Each Remove also sends the number of ignored files or folders its row showed, and a tree with
  more of them now is kept ("It changed after the list was read; refresh and try again.").
  Git is never forced and nothing is pruned.
- **Locked worktrees:** **Remove** skips them. Each locked row has its own **Unlock and remove**
  (**Unlock and forget** when its folder is gone), which asks you to confirm first. If the worktree is kept after all, it is locked
  again with its reason.
- **Forget:** for a worktree whose folder is gone, the removal asks Git to drop its record of that
  one worktree and nothing else. Its branch stays.
- **Adopt:** **Adopt** *n* tracks the selected worktrees where they are, as worktrees VIKI Agent
  knows, marked **Adopted**: a chat or terminal can then use them. VIKI Agent does not move,
  change or clean them up by itself ("VIKI Agent never cleans up an adopted worktree by itself"),
  and they do not count toward the 32-worktree limit. A worktree can be adopted only when it is
  inside your home folder and not in a temp, app-data, OneDrive or drive-root place, has no link
  in its path, is not in or around a registered folder, is on a branch, is not a main checkout
  or a base-branch holder. Otherwise it can be removed but not adopted. A worktree made again in
  a folder VIKI Agent removed one from can be neither: remove it with Git.
- **Move in:** an adopted worktree has **Move in** in the managed list. Enter a name (lowercase
  letters, numbers and `. _ -`, up to 64 characters): Git moves the folder to
  `<work home>/<project>/<name>`. It is refused when the worktree is locked, has submodules, was
  used by a chat ("A chat's history is tied to this folder, so moving it would cut the chat off
  from it"), is in use by a chat, check or preview, is on another drive, has a merge, rebase
  or similar in progress, or the name is taken. It stays adopted, so cleanup still leaves it alone.
- **Git runs inside the repository's own folder:** in a worktree VIKI Agent did not make, every
  Git command uses the admin folder the repository made for it, not the worktree's own `.git`
  file ([security](security.md#the-viki-agent-command-in-chats)).
- **From a chat:** a chat opened in the window can use the same actions. The four commands are:

  ```text
  viki-agent worktree outside --project P
  viki-agent worktree adopt PATH --project P [--name N]
  viki-agent worktree outside-remove PATH --project P [--unlock]
  viki-agent worktree move ID --name N
  ```

  `outside` reads the list at once. `adopt`, `outside-remove` and `move` wait for your Apply,
  which shows the action, name, project, branch and path, and exit with code 3. For a removal the
  card also says whether the tree holds git-ignored files: "It holds *n* git-ignored files or
  folders", or "Its git-ignored files were not checked" when they were not read, and in both
  cases they are deleted with the worktree and are not archived. `--unlock` only
  asks: the card says the worktree is locked, and a locked one without `--unlock` is refused.
  When Apply finds a reason to keep the worktree, such as a new commit, the change ends as failed
  and the chat's `viki-agent status` shows it so.
  `move` takes the id of an adopted worktree from `viki-agent worktree list`. A chat's adopt,
  remove and move always wait for Apply, and so does restoring an adopted worktree from a chat:
  that puts a folder VIKI Agent did not make back to work. Removing from a chat deletes
  git-ignored files with the worktree, as the window's Remove does.

### Code preview from a chat

To inspect code from a chat:

1. Select **Files** in the right sidebar's tabs. Its Explorer shows the chat's folder; pick
   **This chat**, **Project**, **Vault** or **Bot** to browse another place. A letter marks a Git
   change, a dot what this chat changed and a ring what it read.
2. Open a file from the tree, **Find a file** or **Changed only**. A click previews it as a tab and
   a double click, or Enter, keeps it. A changed file opens with its diff. A vault note opens as a
   tab too, with its title and body; a link in it to another note opens that note as a preview tab,
   and **Edit** opens the note in the **Vault** view. Opening the note again reads it again. With
   no room for a tab, the note opens in the **Vault** view.

A file opens as a tab in the chat's strip. A click on a row of **Files in this chat** opens a
preview tab that the next preview replaces; **Keep open**, a double click or your first edit keeps
it. The middle pane shows the file when no tab can hold it: the window draws no panes, a saved copy
is open, 64 tabs are open and none can close for it, or the file's tab sits in a split file pane
while one pane shows every tab. Changes have **File** and **Diff** views. One file can be open in
two panes, with one editor at a time.

- **Your chat and draft:** are kept in place. **Close code preview** or **Back to chat** returns
  to them.
- **A file opened as a tab:** closes with **Close file**, or its tab's ×; the tab beside it shows,
  and the chat when the chat is beside it.
- **On a narrow window:** open **VIKI panel**. Selecting a file closes the drawer and leaves the
  preview open.

Browsing does not change the active vault.

Python, JavaScript and TypeScript (including JSX and TSX), and JSON use syntax colors in the
preview and editor. Other file types and large or costly previews can stay plain text.

### Read large files and notes

Open a project text file over 1 MiB or a vault note over 2 MiB to read the last part first.
For a changed project file, select **File** if you see the diff. Use **Older** to move
toward the beginning and **Newer** to return toward the end. The byte range shows your
position in the file. Changing pages keeps a preview tab open.

Each page holds up to 1 MiB of plain text. A line may continue on the next page.
Pages are read-only. They have no editor, Markdown preview or **Quote in chat**.
Use an external editor to change the file. The reader supports UTF-8 text.
Other encodings can show replacement characters. Binary files and files identified as
UTF-16 or UTF-32 cannot be read in pages.

The reader opens the current file for each page. If someone is editing the file,
different pages can show different versions. Choose **Reload** if the reader reports
a change, or close and reopen the file to see the latest page. An open vault note returns
to its last page by itself when it changes.

### Edit code

Use the pencil **Edit** button to edit a supported text file in a trusted, ordinary project.
If **Edit** is unavailable, check the file or folder's message.

- **Save** and **Revert** work in the middle pane.
- A save conflict keeps your edit for comparison.
- While VIKI Agent is busy in that folder, for example cleaning up worktrees, a save waits up to
  10 seconds, then says saving is busy and keeps your edit.
- Save or revert dirty changes before choosing the editor's **Close** button to return to the file
  preview.

Off Windows, Save and these controls need APFS on macOS, or ext4, XFS, Btrfs or tmpfs on Linux. On
another drive, such as a network drive, Save says the drive does not support saving.

#### Unsaved code edits

Unsaved code edits stay in the current window when you browse other files, return to chat or
navigate elsewhere.

- **Finding them:** the **Files** tab's **Unsaved changes** list shows their file references. The
  Explorer reads its lists when the tab shows, on a view switch and after a reply, and while you
  type in **Find a file** or open a folder.
- **Resuming:** reopen a file, then choose **Edit**.
- **A retained file that cannot be opened here:** open the file again from its project's **Files** tab to recover its edit.
- **A save that needs recovery:** points to **Stopped saves**.
- **A file renamed only in letter case:** the editor takes the new name and you save again.
- **While a save is pending or its result is uncertain:** edits and undo history remain available.
  Check the save state before retrying.
  If you reopen a file during a save, changing it back to its earlier text after that save finishes
  counts as an unsaved edit.

> [!WARNING]
> Save your edits before closing or reloading the window.

### Code quotes and vault excerpts

Select lines and use **Quote in chat** to append their exact file reference to the draft.

- The right sidebar's **Files** tab supplies the quote. It browses the chat's project folder, and
  for a chat in a worktree that is the main folder, not the worktree's own files. Add a project
  with **Add project…** on **Projects** if the chat has none.
- Quoting does not send the message.

A vault excerpt in the message box shows its exact note reference, line range, character count and
destination.
You can add or remove excerpts while a refresh is running; the refresh keeps your latest list.

- **Details:** expand it for the excerpt's modified time and full content hash.
- **A changed or unreadable note:** needs attention before sending. Its warning remains beside the
  excerpt when Details is closed.
- **The total below the excerpts:** shows the app-added content against the 12,000-character
  limit.

## Terminals

A terminal runs your shell, or a coding agent, inside VIKI Agent's own window, as a tab beside
your chat tabs. Open one from the terminal button beside **New session**, or press
`Alt`+`Shift`+`N`.
**Open terminal** in a worktree's **⋯ More** menu, and **Open terminal here** in a chat's place
chip, start a **Shell** tab in that worktree.

### Start a terminal

The terminal button opens a menu. Choose a program in it and the terminal starts at once.
`Alt`+`Shift`+`N` opens the same menu on the program you used last, so `Enter` repeats it. The
menu offers:

- **Shell:** your own shell alone.
- **Agents:** each coding agent from VIKI Agent's fixed list of 19 that it found installed on this
  computer. **More agents** lists the rest of that list, each with a link to get it; install it,
  then start it here. Each agent shows its own icon, from its maker's site ([where each icon comes
  from](agent-logos.md)).
- **Run in** lists the active registered ordinary or protected vault, trusted projects
  and ready worktrees. Choose the vault and **GitHub Copilot CLI** to start Copilot in
  VIKI's folder with the local instructions available. A terminal uses your OS account
  permissions, independently of the chat mode. Chat-only and read-only vaults are excluded.

A terminal keeps running while VIKI Agent is open, up to 16 at once, ended ones included. At the
limit, the app asks you to end or close one first. Reloading the window keeps the tabs of the
terminals that still run; quitting VIKI Agent or closing its last window ends them. Closing a
window asks first while an agent in a terminal works or waits for your input.

On Windows, an agent runs in Windows PowerShell, which stays open once the agent ends. On macOS
and Linux, an agent starts through `/bin/sh` with VIKI Agent's own environment, and your login
shell, the same shell a **Shell** tab runs, starts once the agent ends. So there the agent does
not get what your shell's startup files set, such as `PATH` additions or exported keys; to use
those, start **Shell** and type the agent's name.

The program runs with no added flags, and VIKI Agent changes none of its settings and installs
nothing. Its environment also leaves out VIKI Agent's own session variables and Claude Code's
`ANTHROPIC_*` and `CLAUDE_CODE_*` variables. An agent that expects its API key from one of those, such as `ANTHROPIC_API_KEY`,
will not find it there.

### Terminal tabs

A terminal tab shows the terminal icon, its title and, after the title, a state mark: the same
marks the rows in [the live list](#the-live-list) use. It has no pin, and it splits, moves and reorders like a chat
tab. Its pane has no message box.

With a **Shell** or coding agent tab focused, **Work** shows the project checkout you chose in
**Run in**, including its changes and pull request. **Overview** marks the launch worktree
**here**. For a terminal started in the vault, **Overview** shows the vault. The next terminal
menu starts with the focused terminal's launch folder selected. Changing directories with
`cd` leaves that selection and the sidebar unchanged.

To give an agent a separate checkout, create a worktree in **Projects** and select it under
**Run in** before choosing the agent. Opening a terminal by itself creates no worktree.
**Home**, **Files** and **Connectors** still describe the selected chat.

- **Working:** the program is doing something. The mark is a breathing dot.
- **Needs input:** the program is waiting on you. The mark is a question mark.
- **Ready:** the program looks done. The tab has no mark, and its row in the live list reads
  **Ready**.
- **Ended:** the shell itself has ended: a check mark, or the failed mark when it ended with an
  error. Starting an agent leaves the shell open once that agent ends, so a tab can read **Ready**
  long before it reads **Ended**.

The state comes from the terminal's own output: a status some coding agents report, Claude Code's
and Gemini CLI's own title, or, lacking either, a guess from output arriving shortly after you
type. See [Known issues](known-issues.md#terminals) for where that guess can mislead.

Each open terminal also has a row in [the live list](#the-live-list) with its state. A terminal waiting for input and
a terminal that ended with an error both count in its header, as the rows that need you or failed.

When, off screen, a tab's program needs input, finishes, fails or ends, a screen reader hears
**New activity** with the tab's state, and a tab that settled as **Ready** meanwhile shows the check
mark until you open it. With desktop notices on, the app also sends a notice then.

- **Close the tab:** the × or `Alt`+`W` closes the tab and keeps the terminal running.
- **End terminal:** in the tab's menu, or the menu of its row in the live list, stops the terminal.
- **A terminal that ended by itself:** its pane reads "{title} ended (exit code N)." with
  **Start again**, which restarts it in the same tab with the same folder, worktree and program,
  and **Close {title}**, for example **Close PowerShell**.
- **Search:** `Ctrl`+`K` lists open terminals in a list of their own above the sessions when you
  type part of a title, program or folder.

A link in a terminal's output opens, on click, for an http or https address.

While a terminal has the keyboard, these keys still reach VIKI Agent: `Ctrl` or `Cmd`+`K`,
`Alt`+`N`, `Ctrl` or `Cmd`+`Shift`+`O`, `Alt`+`Shift`+`N`, `Ctrl` or `Cmd`+`1` to `4`,
`Alt`+`1` to `9`, `Alt`+`W`, `Ctrl` or `Cmd`+`,` and `Alt`+`V`, `Alt`+`T`. Everything else goes
to the terminal, `Esc`, `Ctrl`+`C` and `Ctrl`+`\` included.

**Open in terminal** on a chat's menu starts a **Shell** tab in that chat's folder. A chat whose
worktree is not ready starts in the chat's own folder.

Press `Shift`+`Enter` in a terminal for a line break without sending it: it sends Alt+Enter, the
chord many coding agents read as a soft newline rather than Enter's submit. `Ctrl`+`J` works the
same way in many agents too, as their own shortcut for a literal newline.

See [Security](security.md#terminals) for what a terminal can do and what VIKI Agent logs from
one.

## Bots

Bots carry out work: Chief routes a request, a specialist does it and Verifier tests it. The Bots
page (**Manage Bots** under **Add or manage Bots** in the left sidebar) lists your team first:
Chief, Ops, Research, Writer, Engineer, Desk and Verifier. The sidebar's **Bots** section
lists each Bot with its chats; selecting a Bot's row there opens its main chat as a tab.

- **A Start with VIKI vault:** already has the seven Bots.
- **Another persistent vault:** **Open conversation** on a seat makes its profile and Bot if
  missing, and opens its chat without sending anything. **Add missing Bots** under **Core team**
  makes every missing seat's profile and Bot in one step and sends nothing.
- **Any other profile:** create it in **Bot settings** on the Bots page, then choose **Team › New
  Bot**. This gives it a dedicated conversation and access to its routines.

Under **Settings › Bots › Agent for new chats**, choose Claude Code or Codex for
each Bot, then set its **Model** and **Thinking level**. Choose **New task thread** to try
the new settings. **Open conversation** returns to
the existing chat with its original agent. [Bot setup](bots.md#choose-an-agent-for-a-bot)
explains how to start a new main conversation. Routines and automatic card runs use Claude Code.
A Bot chat keeps its agent when it receives a card.

A new Bot chat or task thread opens with the Bot's icon above the wordmark. Its header shows the
Bot's name, its seat's role, **Main Bot chat** or **Task thread** with the revision the chat was
prepared with. Task threads also show the task title and, when available, the pull request
number for the task's active worktree. The right panel shows **Needs you** first; its **Home** tab starts with the Bot's
header (**Memory**, **Settings** and a **⋯** menu), then **Usage** and **Lessons waiting for
you**, then the Bot's Kanban cards by state, answered in place (a working card shows its worktree
and a closed card how it ended), then **Automations**: the Bot's routines with **Run now**, and the latest run with
**Open latest run chat**. **Context & loadout** opens from the context ring in the message box.
A card that waits for you is also a row in [the live list](#the-live-list). See [Bots](bots.md#task-threads) for the groups and the header menu.

Each row says what its Bot is doing, and shows the same status when you point at one. See
[Bots](bots.md) for profile revisions, context limits, routine controls and removal.

### Regular chat or Chief

- **A regular chat:** use it for discussion or work you want to guide directly.
- **Chief's Open conversation:** use it when you want a request routed to a specialist. With
  the Kanban pack, Chief creates a card with an owner and a **Done when** checklist. Without
  it, a new seat profile prepares a task brief in chat.

Opening Chief sends nothing. Use Claude Code when you want Chief to write a card. See
[Choose Chat, Chief or a specialist](bots.md#choose-chat-chief-or-a-specialist).

### Bot threads

Open a shared thread from the left sidebar's **Bots** section, or start one with its **+** menu's
**New shared thread**. The thread opens as a tab. Bots hand work to one another until Verifier
reports PROVEN with evidence or the thread needs you.

- With the thread's tab in front, the right sidebar's **Home** tab shows its **Participants**; the
  message box has its own Stop control.
- Saved threads reopen paused, and a thread tab returns with the layout.
- Unsent thread text clears on refresh, which asks first.

See [Shared Bot threads](bots.md#shared-bot-threads) for its limits.

### Bot worktrees

When a code card starts, automatically or with **Start**, its assigned Bot gets a worktree
in the project named by the card's single `project/<slug>` tag. A Bot has no project setting.
A Bot's main chat, task threads, shared threads and routine runs get no new worktree.
A chat that already had its own copy keeps it.

- **In Projects:** a project's **Worktrees** tab labels each one **Bot worktree: {Bot} · {chat}**,
  or **Bot thread copy: {thread}** for a shared thread, and **Released** once its owner is gone.
- **If the folder's Git settings change:** once a folder has had a Bot worktree, any change to its Git
  settings, included files, worktree settings, hooks or attributes, or renaming or moving the
  folder and adding it again, makes VIKI Agent's own Git
  actions on the folder and its worktrees refuse until you undo the change or select **Confirm the
  current settings** in the project's **Worktrees** tab. This is expected after ordinary commands, whether you
  or Claude Code in the copy runs them: publishing a branch with upstream tracking (`git push -u`,
  an editor's publish action), switching to a branch that sets upstream tracking, adding or changing
  a remote, or `git config` for your name or e-mail. VIKI Agent's Git actions in Projects and a card's **Start**
  refuse, and the **Worktrees** tab shows the confirm control as soon
  as it opens. The check continues after the folder's last copy is gone, until
  you remove the folder from the list (**Remove from list…** in Settings). Confirming means you have looked at the
  current settings and accept them as the new baseline.

- **A code card's worktree:** the Engineer and the Verifier of a code card share one worktree, a
  Bot worktree linked to the card. See [Kanban](#kanban) for Start, Publish and Merge.

See [Bot worktrees](bots.md#bot-worktrees) for the waits, the 32-worktree limit and
what happens when a chat is deleted, and [Security](security.md#bot-worktrees) for what a Bot can
do in a copy.

### Kanban

Bots take cards on Kanban to a checked result and bring back the questions only a person can
settle. Open **Kanban** in the sidebar. It shows the notes directly in `kanban/` and updates as
cards change. Select a card to open its note. Edit the note or ask a Bot to change it.
On a card a Bot has worked on, choose **Open chat** to open that run in a tab. If the Bot
stops early, the card shows "{Bot} stopped before finishing" with **Resume**
(see [Kanban](bots.md#kanban)).

With VIKI Agent running, Kanban can start eligible cards in the active vault without a
routine. Give the card a request, a list of checkable **Done when** items and an `owner/<seat>`
tag. The specialist records evidence for each item. A Bot in the Verifier seat checks it and can
send failed work back for up to two repairs per card. A seat routine can also pick up waiting
cards: test and enable it and choose when it can start. See
[From a card to automatic work](bots.md#from-a-card-to-automatic-work).

**Code cards.** A todo card with one `project/<slug>` tag of a registered, trusted project, and a Bot
of the vault that works its owner seat, shows **Start**.

1. Turn on **Bots work on their own** in the project's **Settings** for automatic starts, or
   choose **Start** for this card. The assigned Bot and Verifier share one worktree in separate
   chats. Each process closes when its run ends. Your next message reopens it. If you try to start
   another session for the card before the first closes, the app refuses it without queuing it.
2. Verifier checks the work and records a finding for each item. A missing or failed proof sends
   it back to the author. A code card stays in review until it lands.
3. With the switch on and a command saved under **Prove and merge**, VIKI Agent runs your command
   on the proposed merge, pushes the proven commit, opens or resumes its pull request and requests
   a squash merge when the repository's checks allow it. Review any hold before choosing **Let it
   land**. That choice applies to the displayed reason and commit. See
   [Prove and merge](bots.md#prove-and-merge).
4. When the server does not land the card (no saved command, or the switch is off), choose
   **Publish** on the proven card, merge the draft pull request on GitHub, then choose **Approve**
   to close the card. Once it is merged, the card reads "Merged. Approve to finish". An older card checked before this version keeps **Publish**, **Merge** and
   **Approve**. An old **PASS** by itself cannot start a push or a merge.
5. Cleanup removes a released worktree when its work is proven merged. It keeps an open pull
   request's copy and otherwise archives the worktree with its branch. A reopened card can continue
   in a copy still on disk.

**Vault cards.** A todo or working card with no `project/<slug>` tag, and a Bot of the vault that
works its owner seat, shows **Start**. It opens that Bot's task chat in the vault, with no
worktree. After your first **Start**, or a run from a routine you turned on or from Decision,
other runs on that card can start automatically unless the vault has opted out. Automatic task,
check and fix chats run in auto mode.

When you enable **Bots work on their own** in project **Settings**, the task, check
and repair chats run in auto mode unless the Bot's profile pins a mode. Claude Code's auto
mode decides whether most commands can run without asking you. What it still asks shows in Kanban's
**Needs you** as
"\<Bot> is waiting for you in its chat." with **Open chat**. Switching the project off stops a
card's auto chat at its next start or resume, with "Bots work on their own is off for this card's
project or vault, so this auto-mode chat can't continue", unless your default mode is Auto.

With VIKI Agent running, Kanban can start eligible `todo` cards in the active vault within
about a minute. At most two automatic cards run at once. Your own **Start** clicks don't count.
A handoff or a resolved dependency can trigger another start once per handoff or change, up to
eight task runs. A shared Bot thread that names a card does not count as a start.

For a vault card without a project tag, choose **Start** on Kanban the first time, even if a chat
or a Bot wrote it. A run from a routine you turned on, or from Decision, counts as that Start. Look
in **Needs you** for “This card needs your first Start before a Bot can work on it automatically.”
VIKI Agent remembers the card's path in this vault on this computer. Editing the card at the same
path keeps that approval. Replying to a blocked card never counts as that Start. A review card
whose check waits for approval says to change its status to To do and choose **Start**. Ops, Verifier and fixes need your approval too unless the card already
has a project worktree to use. A code card needs exactly one `project/<slug>` tag and **Bots work
on their own** turned on for that project.

If a run stops early or fails, Kanban can retry once after about a minute, then ask the Ops Bot for
help. Ops can take six such cards per day. A card you stopped yourself skips the retry. If Ops
cannot help, the card waits for you. After two failed repairs, Chief can change the approach once.

Decision's **Stop all** interrupts cards that started automatically and holds new starts and
merges for one check interval. New starts also wait while Claude plan usage is at or above your
threshold. After a restart, one eligible card may start first to get Claude Code's plan usage
report, and the others wait for it. Turning off or pausing **Proactive VIKI** and setting quiet
hours leave these starts enabled. A card that started by itself shows "Started by itself", also
after a restart. Card work that is running when you close the last window keeps VIKI Agent going
for up to 12 hours.

A card that can't start because of its tag
or its Bot says why on the card, with a button when the fix is in a Bot's settings or in Bots. The
note comes from the server's own check, the same rules **Start** uses, and covers the Bot's profile
too. **Settings › Bots** lists Bots with chat launch problems under "Bots that can't start a chat".
A Claude Code Bot whose profile pins a model Claude Code doesn't list now reads "Can't
start chats: see Settings › Bots" in the Bots list, and **Switch to \<model>** there changes the
profile to the closest listed model when you click it, for every Bot on that profile. The app
reads Claude Code's version when it starts, so after a Claude Code update the flag shows once the
app has seen the new version, after a restart or its version check. A start whose chat doesn't
open doesn't count as the card's start. If the Bot's profile was the reason, a card that already
qualifies for automatic work can start again once the Bot is fixed. Otherwise press **Start**, or
reload the window.

The project switch alone does not push anything. Save a command under **Prove and merge** to
let VIKI Agent push the proven commit and request a squash merge. A public repository makes the
work public, and connected services may run as soon as the commit is pushed. Repository
protections still apply. A failed check goes back to the author. If the merged base fails your
command, VIKI Agent holds the project and tries a verified revert only when it can identify that
merge and reproduce the prior tree. **Remove proof command** withdraws the permission.

Resetting or deleting the Engineer's chat, or the Engineer Bot, also releases the worktree. A later
**Start** picks it up again while it is still on disk; once cleanup has removed or archived it,
**Start** begins from the project folder's current branch, not necessarily main, and archived work
stays with its branch. While cleanup is acting on it, **Start** answers "This card's earlier
worktree is still being cleaned up." If making the card's worktree fails and leaves a folder,
**Start** says "This card's worktree couldn't be made. Remove it in Projects, then Start again." See
[Security](security.md#bot-worktrees) for who can open the worktree.

## Routines, skills and context

This section covers routines, subagents, skills and memory, the status bar and the context report.

### Routines

In **Routines**:

1. Create a prompt.
2. Choose its vault and profile. New routines start with the active vault when it is
   available, or the first listed vault. Review the vault before saving.
3. Test it.
4. Once tested, enable its schedule.

Routines run while VIKI Agent is open.

- **Missed times:** a due time missed while VIKI Agent is closed can appear as **Missed** at the
  next launch. It does not trigger a catch-up run.
- **Waiting confirmations:** a confirmation waiting when the last window closes is denied.
- **Uncertain outcomes:** inspect a routine's run history before choosing to run it again.

You can keep 64 routines. A removed one frees its place, and the list shows the latest removed
ones only while it holds fewer than 64 in all.

Run options:

- **Only when a card is waiting:** a scheduled routine looks for cards
  waiting for its seat on Kanban. A complete check with none waiting reads **Skipped** in
  the run history. An incomplete check can start one run without a named card.
- **Stop at a draft:** ends a run with a draft instead of waiting for your OK. Its run history
  reads **Stopped for your decision** for a run that ended at a draft.

See [Create and run routines](bots.md#create-and-run-routines) and
[A team using Kanban](bots.md#a-team-using-kanban).

### Subagents and running work

**Capabilities** opens on the chat you were last in while it runs, or else on another running
chat. **Skills** shows the skills that chat's agent reports, and **Tools** and **Plugins** use the
same chat. Choose another under **Running chat**. In **Skills**, choose **Claude Code catalog**
to browse files by source; it opens there when no chat is running. In a Codex chat, choose an
MCP server under **Tools** to see the tool names it reports. If the chat reports a connection as
**Failed** or **Needs sign-in**, a notice names it on every tab. Select **Refresh inventory** to
check for changes. IDs and file paths are under **Details**. Where two skills share a name, the
list also shows each file path, and where two sources would read the same, **Source** adds the ID.

**Capabilities › Subagents** lists Claude Code subagents. Running subagents
appear on the right panel's **Home** tab, and with them the chats that your open chats handed work
to, each with its agent's logo, its state and its time. In a chat that is not a Bot's or a thread's, so do
background commands, while they run, but only those that Claude Code reports; a command it does
not report does not show.

Under **Capabilities**, choose **Subagents** for **Running work**. It lists chats open in VIKI,
including idle ones, with **Open**, **Stop** and **Close** controls. A chat whose reply is over
while its background agents still run reads "working": **Stop** ends only a reply, so use **Close**
to end them. Work shown as running elsewhere is read-only.

When Claude Code reports that a stopped agent is running again:

- its run returns to **Working** in the right panel
- it appears as running under **VIKI and subagents** (your **Assistant name** in place of VIKI, if
  you changed it)
- its next completion is available for review
- **Stop** becomes available again for that run

### Skills and memory

Put what a chat learned back in the vault for the next one: ask for a note, or approve a skill or
memory record. A vault `SKILL.md` note is just a note; it installs nothing on its own.

- **Make this a skill:** drafts a request in chat.
- **Propose this skill:** opens its exact text for review in Approvals. Approving it creates a
  Claude Code draft asking VIKI to apply the skill. Review the draft before sending.

A memory takes effect only once you approve its exact content. A note that says
`status: approved` is not enough: open **Memory** in the Vault view and choose **Approve**. For
such a note this also works in a protected vault, because it only records your approval on this
computer.

The right panel's **Connectors** tab says how many native Skills Claude Code returned.

- **Browse Skills:** opens a searchable list with each Skill's exact ref and source, plus the
  catalog's coverage.
- **In this chat:** below it, lists the latest Skill calls of the selected chat, separately from
  the catalog. It shows three, and a line under them opens the rest.

Calls show **Calling**, **Invoked**, **Failed** or **Result unknown**. A slash expansion may not
produce a recorded Skill tool call. These call rows do not identify a native source or ref.

### Status bar

The status bar starts with the Git chip, which shows your vault's branch and state.

- **Clicking the chip:** shows the repository, branch, HEAD and last commit. A project's changes
  are on the chat's **Work** tab and on its worktree page in **Projects**.
- Claude Code and Codex show weekly usage. Copilot has no plan meter. At the monthly limit,
  its card says that the reset time is unknown.
  The status bar shows available reset times in local time. A dash means the percentage is unavailable. The bar also shows notices such as
  missing Git.

Open **Overview** in the right panel for note counts.

App readiness and the Claude Code version are in **Settings › Diagnostics and About**.

### Context window and loadout

A ring beside the model in the message box shows how full the context window is, labelled
**Context window** with the percentage used. It appears once the chat has a reported percentage.
In a Claude Code chat, select the ring to open the breakdown, then choose **Open Context &
loadout** for the full report. In Codex and Copilot chats the ring shows the last reported active context
as a share of the model's window.

**Context & loadout** includes skills and memory when the CLI reports them.

- **Breakdown:** each row's small bar shows its share of the reported window.
- **Hatched space:** is reserved for auto-compact.
- **Deferred tools and free space:** keep their own notes rather than appearing as used context.

The Claude Code report updates after a reply ends, so it may lag during a running turn or
after a process restart. Other agents’ rings update when they report context use.

## Decision

**Decision** is where you answer what waits for you, and where you set VIKI's Decision Engine,
which works out what should happen next and why. Choose when VIKI suggests a step, asks first or
acts on its own. For example, you can let VIKI prepare plans for stalled projects and ask before it
runs your saved checks.

### What waits for you

With many chats at work, answer them one after the other in one place. Select **Decide** in the
right sidebar, or the **Decision** icon in the left sidebar. **Waiting for you** lists everything
that needs you, the longest wait first, beside the one you are answering:

- **A question, a plan or a permission:** read the chat's last message and answer on its own card,
  a Bot's chat too. The next one opens once the answer is taken. An answer that could not be saved
  stays, with a note.
- **Anything else:** the row says why it waits, and its button opens the place where you answer it:
  the stopped chat, the terminal, the Bot thread, the Kanban card, the routine or **Approvals**. A
  Kanban card also shows what you decided before about it, when VIKI's Decision Engine found it.
- **When you have time:** what VIKI suggests, with the same buttons as in
  [its panel](#panel-menu-and-items). A suggestion counts as seen once it was on screen.

Your picks and typed text stay with a question while you look at another one or at its chat, until
you answer it or the window reloads. For half a second after an entry opens or its chat asks for
something else, its buttons take no click and no key, so a double click never answers the next one.
When a request ends somewhere else while you work on it, the page says so and waits for you to go
on.

From the keyboard, `j` and `k` move through the list, `1` to `9` choose an option and `Enter`
submits. On a button you reached with `Tab`, `Enter` presses that button. **Open Approvals** opens
[the review screen](#needs-you-and-approvals).

### VIKI's launcher and panel

VIKI's launcher, the circle that floats over the window, shows what is going on without a sound:

- **A brighten:** new information.
- **A number:** waiting items.
- **A pulsing ring:** something it wants to flag.
- **A turning arc:** while it is running a chat for you.

Select the launcher to open VIKI's panel; it still opens, dimmed, even while Decision is off or
paused.

- `Alt`+`V` opens or closes the panel from anywhere in the window while no other dialog is open.
- `Alt`+`T` starts or ends a voice conversation with VIKI, opening the panel first if it is closed.
- Drag the panel's outer edges to resize it. The size is kept after you close it and after a
  restart.

#### Panel menu and items

The panel's **More** (⋯) menu offers:

- **Pause for 1 hour**
- **Pause until tomorrow** (**Resume** once paused)
- **Focus for 1 hour** (**End focus** once on)
- **Open Decision**. While Decision is off, **Turn on in Decision** opens it instead.

Each item carries a kind chip, what it is about, a **Why now** line, evidence chips linking back to
the note or chat behind it, and its own actions.

- **Not now:** sets an item aside.
- **Useful:** records that it was right, and closes the item like **Not useful** does. If the item
  still offers a way to start its work, it stays open instead, and its button reads
  **Marked useful**.
- **Not useful:** marks it wrong.
- **Stop these:** in an item's own **More** (⋯) menu, mutes that kind of item until you unmute it.
  Unmute it again from **How VIKI may reach you**. The same menu has four reasons that mark the item
  not useful and say why.

#### Message VIKI

Ask **Message VIKI** which suggestions need attention or type “Fewer nudges” to review a
change to your reminder limit. Select **Apply change** to save it. The panel keeps this
local Decision conversation while you work in the same vault and window. With dictation
available, **Hands-free** lets you ask out loud.

### Decision settings

Open **Decision** in the left sidebar and choose **How VIKI decides** for the full settings.
Decision checks for proactive work only while all of these hold:

- **Proactive VIKI** is enabled. The **Proactive VIKI** card at the top says VIKI checks nothing
  until you turn it on; **How VIKI works** under it says what VIKI watches and what would leave
  this computer.
- Proactivity is unpaused.
- An app window is open.

Once it's on, the card also holds **Pause for 1 hour**, **Pause until tomorrow** and
**Focus for 1 hour**. Pause stops Decision's checks and starts. [Kanban](bots.md#kanban)
runs separately and can still start eligible cards, check results and land proven code. Focus holds nudges and alerts.
**How VIKI works** under the card explains the page in steps, and each step opens its settings.

More settings:

- **Decision model:** saves a TypeSafe key. Without a working key, or once it is capped for the day
  or cannot be reached, VIKI falls back to its own rules, which list items without badges, nudges or
  alerts. **Spending** holds the **Daily cap**. **Advanced: version and comparison** picks
  **Version** (**Pinned**, **Latest stable** or **Preview**) and turns on
  **Compare with another model version**.
- **What leaves this computer:** sets how much of an item's text may be sent, and the folders or
  tags it should never send.
- **What VIKI watches:** starts with **How often VIKI checks** and chooses what Decision considers.
- **How VIKI may reach you:** sets nudges, alerts, quiet hours and the topics you stopped.

Within **What VIKI watches**:

- **Kanban:** lists Kanban cards that need you and the cards that stopped moving.
- **Decisions:** lists the decisions that wait for you. With the Decision model, a due task or a card
  also names [the decision that settles it](decision-engine.md#decisions).
- **Vault health** and **Messaging** list stopped saves, deleted notes about to expire, memories
  whose cited notes changed, and messaging bridges that stopped.

### What VIKI may do

**What VIKI may do** grants preparing drafts or starting chats to do work. Each is **Off**,
**Ask first** or **Allowed**, under one legend. Each kind of work has its own line with its daily
limit, in **Prepared for your review** or **Work that can make changes**, and the longer
explanation sits under **More about this**.

- **Default daily limits:** five prepared drafts and three work chats, counted across vaults.
- **Chats at once:** at most two chats VIKI starts run at once.
- **Pause automatic starts at Claude plan usage** defaults to **80%**. At or above that
  threshold, Decision holds its automatic chats, Bot runs, inbox suggestions and idea runs.
  Automatic Kanban starts wait too. Even with **Off**, these starts wait for Claude Code's
  first usage report after launch. If you reach your plan limit, they wait until it resets.
  Saved checks can still run during the pause.
- In a protected vault, Decision can prepare plans and suggest inbox destinations.
  It cannot start work chats. In a read-only vault it starts neither plans nor work chats.
- **Started by VIKI:** a chat VIKI starts shows this in your session list. It can be stopped from
  here.

The other settings there let VIKI start or offer more kinds of work:

- **Start Bots' work:** applies to a Bot's enabled, tested **Only when a card is waiting** routine.
  **Ask first**, the default, offers **Start** for a waiting card. **Allowed** can start the
  routine for a waiting card. A run from either counts as the card's first **Start**. **Daily limit: Bot runs VIKI starts** starts at 4.
- **Look on my behalf:** lets VIKI start a chat in plan mode in a trusted project whose
  uncommitted changes have not changed for a day or more. Its aim is to look for what is half-done
  or risky. **Allowed** by default. Capped by **Daily limit: looks VIKI starts** (3 by default).
- **Take a second look at my work:** lets VIKI start a chat in plan mode after a long task or work
  you corrected in the chat you have open. Its aim is to look for one flaw, better approach or
  missing piece in the notes the reply edited. **Allowed** by default. Capped by
  **Daily limit: second looks VIKI starts** (3 by default).
- **Plan next steps for my projects:** lets VIKI start a chat in plan mode for an active project
  none of whose notes changed for two weeks, to propose three next actions. It also lets VIKI start
  one for a project's tasks three days or more overdue, to propose ticking the done ones and new
  dates for the rest. **Allowed** by default. Capped by
  **Daily limit: project plans VIKI starts** (3 by default).
- **Prepare drafts:** also offers message drafts for the chat you have open in a vault. These are
  a handoff when its context is 70% full or more, and literature notes for the web pages your last
  reply fetched. Each is put in that chat's message box only when you select it. Capped by
  **Daily limit: message drafts** (3 by default).
- **Run my saved checks:** lets VIKI run the saved checks you have run in a trusted
  project when that project moves to a new commit they have not run on. VIKI then reports
  whether they passed. **Ask first** by default. With **Allowed**, these commands can change
  files and use the network even before Claude Code reports usage. Quiet hours hold automatic
  checks. **Daily limit: new commits VIKI checks** defaults to 3.
- **Suggest destinations for my inbox:** lets VIKI run the inbox's read-only suggestion run when
  your inbox piles up, so suggestions wait in **Triage inbox**. **Allowed** by default. Capped by
  **Daily limit: inbox suggestion items** (3 by default).

Apart from the notice of a Bot whose delivery you turned on, VIKI does not message other chats or
people or send to your phone. [What VIKI may do](decision-engine.md#what-viki-may-do) in the
Decision guide lists every grant with its default, daily limit and vault policy.

### Review, learning and data

- **How VIKI is doing:** shows the last 30 days and the weekly check of what it held back, with
  feedback buttons.
- **Learning:** tunes a few numbers to your answers without moving your quiet hours, alerts or
  other limits. It can reset back to its starting numbers.
- **Data:** shows what VIKI keeps, with charts, and deletes chosen decisions, suggestions and model
  calls or all decision history.
- **Context & loadout**'s **Decision** tab lists your last 20 calls to the configured model, with
  the exact state sent, its answers, and its cost and timing.

> [!IMPORTANT]
> Once **Compare with another model version** (under **Decision model** › **Advanced: version and
> comparison**) names a version, each new decision is also asked of that version, for comparison
> only. Its answers never change what VIKI decides, but each is a second
> paid call within the same daily cap and per-minute limit.

### Self-improvement

With **Self-improvement** on (one of **What VIKI watches**), Decision may also notice work worth
doing on itself:

- a skill worth drafting from a chat
- one of your own skills that fits the chat you're in
- a captured source worth a literature note
- a retro worth running once enough items were marked Not useful
- one of its own questions worth rewording
- three kinds of vault upkeep: linking two notes, marking an older note as replaced by a newer
  one, and archiving a project's ticked tasks

#### Suggestions that fill a message box

The first five each show like any other item. Their one action is a ready-to-send draft that only
fills a message box: in that chat for a skill, a new one otherwise. They send nothing until you
press Send yourself.

A skill that fits has one action, Use this skill, which puts its `/` command in a Claude Code draft.
In Codex, VIKI checks for the skill in the current vault and inserts a request to use its file
by path. Review the draft before sending. VIKI offers a suggestion at most once per chat. **Stop these** on it mutes only
**Skill suggestions**.

#### Vault upkeep proposals

The three vault-upkeep kinds skip that step and land straight in **Approvals** instead, as a
**Link proposal** or **Upkeep proposal** row.

- Only once you select **Approve** there does VIKI make a draft of that one edit.
- Nothing in the vault changes until you send it.
- The three kinds come only from a vault whose policy is **Ordinary**.
- **Daily limit: vault changes**, beside the drafts and chats limits in **What VIKI may do**, caps
  the three kinds together: 0 to 10 a day, 3 by default, and 0 turns vault-change proposals off.

#### New wording for Decision's questions

A reply that offers new wording for one of Decision's own questions shows **Propose this wording**
underneath it. Choosing it tries the new wording alongside your usual decisions, in the shadow,
until you act on it.

In **Approvals**, it shows both wordings and how the trial compared. From there:

- **Approve** it. Approving is what makes new decisions ask the new wording.
- **Reject** it.
- **Undo** an approved one.

## Messaging

Open **Messaging** from the sidebar for separate Mattermost, Slack and Discord cards, with their
official logos beside the provider names. **Open Capabilities** leads to skills, subagents, tools
and observed plugins; it does not install plugins.

### Save provider settings

An open card's source pill shows **Needs setup**, **Saved settings** or **Settings unreadable**.
Fill in its required fields and select **Save changes**.

- **Secret fields:** a saved secret field stays empty and is never shown again. Leaving it empty on
  a later save keeps the token already saved for the same server.
- **Mattermost Server URL:** changing it needs the bot token again.
- **Remove saved settings:** deletes a provider's settings from this computer.

Saving or removing a provider's settings turns its bot off.

### Turn a bridge on or off

Each card also shows **Not configured**, **Disabled**, **Connecting**, **Connected** or
**Stopped**. Cards start closed: select a provider's name, or **Set up** when nothing is saved, to
open its settings.

- **Turning on:** turn a provider on with the switch beside its status when you want to connect
  it.
- **Turning off:** stops that bridge and closes its dedicated conversation. You can turn it on
  again in the same launch.
- **After a stop:** turn it on again once cleanup and any cooldown allow it.
- **Next launch:** a bot you leave on reconnects on its own the next time VIKI Agent starts in the
  vault you turned it on in. In any other vault, it stays off until you turn it on there.
- **A restart-required message:** needs a new launch.
- **Refresh status:** reads state without connecting.

One provider's controls do not stop the others or a desktop chat.

### Bridge owner and limits

Each bridge serves one configured human owner in a private DM, and stays with the startup
vault.

- Keep the desktop host awake and VIKI Agent running.
- Review retention before sending content.
- Slack and Discord accept only plain new top-level text, with no files or thread replies.
- A new connection does not replay offline messages.
- Named Bot routine notices are Mattermost-only.

See [Mattermost mobile access](mattermost.md) and [Slack and Discord messaging](messaging.md) for
setup, commands, privacy and limits.

## Save and recover data

This section covers where your data lives, exports and imports, vault backups and recovery mode.

### Data locations and exports

From the app menu, open **Data locations** to find app storage and Claude Code's conversation
location.

- **Export diagnostics** and **Export settings** show a preview before writing a JSON file.
- In that preview, **Identity** includes personal settings such as Bot icon and color choices.
  Leave it unchecked to omit those values. Model connections, their keys and a default model set to one of those
  connections are excluded from settings and diagnostics exports.
- **Import settings** previews validated setting changes. If a value you selected changes after
  the preview, make a new preview and select the values again before applying them.

These exports are not a conversation backup and do not include Bots, profiles or routines. A
chat's own tools offer **Export Markdown** or a JSON archive with attachments; an imported archive
opens read-only.

### Back up and restore a vault

The Data view can back up a registered vault's notes to a folder outside registered vaults, the
app data folder, `~/.claude`, `~/.codex` and `~/.copilot`. Review its count and skipped files before running
it.

> [!WARNING]
> The backup is unencrypted.

**Restore into a new folder** verifies the backup and registers the newly created vault read-only.
It does not replace the source folder.

See [Sessions and data](sessions-and-data.md) for what each backup or export contains. See
[Troubleshooting](troubleshooting.md) before switching builds or using Reset.

### Readiness and recovery mode

If app readiness cannot be read, the window explains the failure and offers
**Retry app readiness**.

A launch whose app store could not open shows a recovery window, with the reason and
**Diagnostics**. The window is headed **VIKI is running in recovery mode.**

The recovery window's **Before you retry** steps explain how to preserve the complete app-data
folder, including SQLite journals and `state.json`, if present. See
[Troubleshooting](troubleshooting.md#when-the-app-cannot-open-normally) before changing the data.
