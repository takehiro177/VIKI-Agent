# Security and privacy

VIKI Agent serves its window from a local loopback address. Ordinary chats can use the
installed Claude Code, Codex or GitHub Copilot CLI. Claude Code uses its own sign-in or a custom model
connection through VIKI's local gateway. Codex uses a separate sign-in in the app's Codex profile.

> [!IMPORTANT]
> The CLI you choose can send prompts, tool results and other conversation data to its
> provider. Review what you send and which files you let its tools read.

VIKI Agent is independent of Anthropic, OpenAI and GitHub.
**Settings › Diagnostics and About** and the **Your data and privacy** topic in **Help** list
where your data goes. The sections below give the details.

## Claude sign-in and plan usage

**Sign in** opens Claude Code's own `claude auth login` in a terminal window. The sign-in
completes in Claude Code's flow. VIKI does not open Claude Code's credential file and keeps no
copy of your sign-in. Its billing check reads Claude Code's settings files and keeps only the
names of settings that would bill another account.

Routines and automatic card runs use Claude Code. They count against your
plan or bill the account your Claude Code uses. Anthropic's
[legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) says the
advertised usage limits for Pro, Max and Ultra plans "assume ordinary, individual usage of
Claude Code and the Agent SDK". Anthropic sets how a Claude plan may be used with other
applications and can change it; an API key, a cloud provider or your own model connection is
billed by usage instead of drawing on plan limits.

To keep Claude Code chats on your Claude subscription, turn off **Let Claude Code use its
other sign-in methods** in **Settings › Chat**. A Claude Code chat refuses to start if its
settings would bill another account. See [Configuration](configuration.md#claude-code-environment).

## Codex sign-in and chats

Under **Settings › Providers › Codex**, select **Sign in with ChatGPT** to open Codex's sign-in
in your browser. Codex manages that sign-in and its chat history in a private profile under
VIKI Agent's data folder. Reopening a Codex chat uses its existing thread.

Codex sends the conversation and the results of its tools to the provider it signs in to.
In ordinary chats, VIKI asks Codex to check the working folder's applicable `AGENTS.md`
instructions and keeps local Codex project configuration untrusted.
If signing in again fails, VIKI shows a sign-in error. **Ready** can still refer to the previous account.

**Full access** is the default for ordinary Codex chats, including in protected and
read-only vaults, chats without a folder, projects and worktrees. [Codex Bot chats](#bots-and-routine-results)
start in **Full access** with VIKI Agent's Bot checks on.
With Full access, commands can access the network, local services and files outside the
selected folders with your account's permissions.
Codex can make changes without an approval prompt. VIKI's vault policy and recovery journal
apply to saves made by VIKI itself. They do not restrict or record Codex's own file writes.
[Codex workers](#worker-chats) use a separate permission setting and can't select Full access.

For ordinary chats, under **Settings › Chat › Codex permissions**, choose **Ask for approval** or **Approve
for me** to run commands in a sandbox with network access off. Both choices
allow writes in the working folder and shared projects. For extra access, **Ask for approval**
sends requests to you and **Approve for me** uses Codex's own reviewer. An approved command
can act outside the sandbox. Review the full command and working folder or the file changes
before approving a request. [How Codex handles approvals](https://learn.chatgpt.com/docs/app-server#approvals)

VIKI checks the chat's folders before it shows a request and again before it approves one. If a
shared project was removed or changed, it declines. A worktree that is made or removed inside a
shared project stops neither the reply nor other requests. VIKI declines requests in a worktree that
is not ready, such as one being made or removed, or that was made, replaced or removed since this
Codex process started. If the folders differ by your next message, it starts a new process with them.

VIKI saves the choice with each ordinary chat. Changing it between turns ends the current process.
The next send resumes the same thread with the new permissions. Changes already made remain
in place. Chats saved under the old shared modes reopen with **Ask for approval**.

## GitHub Copilot sign-in and project files

In **Settings › Providers › GitHub Copilot**, **Sign in with GitHub** starts `copilot login`.
Copilot opens the browser and keeps its sign-in in the computer’s credential store by default.
Copilot in a terminal can share it. Without a sign-in of its own, Copilot uses the GitHub CLI
(`gh`) sign-in. VIKI Agent has no Copilot sign-out button.
[GitHub’s authentication guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)
explains where Copilot keeps credentials.

Copilot sends messages, images, instructions and tool results to GitHub for the selected model.
In **Auto**, its review model also receives proposed actions. Read the
[permission modes](using-the-app.md#choose-github-copilot-permissions) before choosing one.
An approved command runs with your account’s rights. Copilot can write files directly, even
in a protected or read-only vault. VIKI’s save rules and recovery journal cover the app’s
own writes.

VIKI Agent gives Copilot a [private settings folder](sessions-and-data.md#conversations-and-local-state).
Your terminal’s Copilot settings, hooks and servers do not carry over. Check the project’s
`AGENTS.md`, `.github/copilot-instructions.md`, `.github/instructions` and skills under
`.github`, `.agents` and `.claude`. Copilot also reads skills from folders above the project.
If a chat folder or any folder above it contains a file matching `.github/hooks/*.json`,
VIKI Agent refuses to start Copilot and names the file. That hook could run without asking.
It does the same for a hook file (`hooks/*.json`) in the private folder that it did not write.
It puts its own hook file and the `settings.json` there back in place before each message.

## Changing chat agents

Choosing another agent from the chat menu leaves your draft unchanged.
Your next **Send** shares the messages of this chat that the other agent has not seen with its
provider: the whole chat the first time, and what came after its last reply when you go back to
it. This includes failed and stopped replies, labelled as such, and the titles of work handed to
another agent. At most 128 KiB goes along. From a longer chat VIKI sends your last message, its
reply and your first message, then the newest ones, and says how many it left out. This text may
contain private information from earlier replies. VIKI quotes it as background in the agent's
next request. The provider's history may retain it. VIKI leaves out tool events, reasoning
blocks, images and the text of attached vault excerpts. A reply can still quote a note. Choose
**New session** to send a message without sharing earlier ones.

## Custom model connections

Under **Settings › Providers**, add a Magpie model or routing group, or configure
an endpoint under **Direct connections**. Magpie holds its providers' API keys.
For a Magpie model, VIKI saves the model choice and any **Gateway access key** you enter;
for a direct connection, VIKI saves the endpoint and its API key.

- **Storage:** saved connection details and keys are encrypted in VIKI's app storage. Settings
  and diagnostics exports omit them.
- **Other apps:** VIKI's connection form uses the key you enter. VIKI does not open other
  apps' credential files; Magpie's own behavior is described below.
- **Removing a connection:** removes its saved details and key. Conversation history remains
  with Claude Code. Removing the default returns new chats to Claude Code's own sign-in.
  Removing a connection also prevents its chats from continuing after their
  process closes.
- **Updating a key:** the connection stays the same connection, so chats and a default model that
  use it keep using it. Open chats keep using their captured key until you close and reopen them.
- **Portable exports and imports:** exports omit keys and a default model that names a saved
  connection. Imports reject such a default, because the connection belongs to this computer.

For a custom connection, Claude Code receives a temporary credential for VIKI's loopback gateway.
Anthropic [does not support](https://code.claude.com/docs/en/llm-gateway) routing Claude Code to
non-Claude models through any gateway.

- **Access:** the gateway accepts only that Claude Code process's credential and refuses
  browser-origin requests. The window's launch token grants no access to it.
- **Endpoint key:** the server keeps it and sends requests to the configured endpoint over HTTPS,
  or HTTP for a server on this computer.
- **TLS and redirects:** the gateway verifies TLS and refuses redirects.
- **Tools:** the gateway translates model requests and replies. Claude Code executes the tools
  under its own permissions and hooks.
- **Connection failures:** unsupported requests and incomplete replies fail at the selected
  connection. A gateway such as Magpie can route or retry requests behind that connection.
- **Local inference:** requires a local model server that you run.
- **After a failure:** a failed or interrupted inference blocks further upstream requests from
  that process, including Claude Code's own retries. Close and reopen the chat after fixing the
  connection to try again.

Listing connections and saving one make no inference request.

- **List models:** queries the endpoint's model list.
- **Test connection:** sends a fixed short prompt, which the provider may charge for. It sends no
  conversation or vault content.
- **Default model:** the chosen default applies to new chats, including chats started by
  automation. Changing the default does not retarget saved chats.
- **Profiles, Bots and inbox suggestions:** these use native Claude models, except that a Bot's
  profile may pin a saved connection for its main chat, task threads and Bot-thread turns. Its
  routine runs use the native default.
  The endpoint can receive the whole conversation, including prompts, attachments and earlier
  replies, plus the Bot's profile instructions, memory rule, Bot rules and team block, recalled memory records, the
  instruction files and skills Claude Code loads, tool results, and code or files a chat reads.
- **Existing transcripts:** an existing transcript without a saved VIKI model choice requires an
  explicit choice before using a connection default.
- **Model review:** if the chosen model has changed or cannot be confirmed when a chat opens, a
  notice asks you to review the model. Your draft stays unsent until you select **Reopen chat**,
  review the model and select **Send** again.

Set up models and connections in **Settings › Providers**.

## The viki-agent command in chats

A Claude Code chat you opened in the VIKI Agent window can run its own `viki-agent` command to read and
change settings, routines, Bots and Bot profiles, to read, start or cancel the dictation install, and to read a
trusted project's open GitHub issues and its branch's pull request, checks and review comments
([GitHub issues and pull requests](#github-issues-and-pull-requests)).

- **Who gets a key:** VIKI Agent issues a new credential to each ordinary chat's Claude process,
  including on resume, and revokes it when that process closes. A profile chat, a Bot's chat or
  task thread, and a routine run never get one, reopened or not. A chat VIKI starts and runs on
  its own (a Decision mission, an inbox suggestion run, a messaging bridge's conversation) gets
  none of its own either, but reopening its transcript from the window gets it a key like any
  chat you opened there. A worker chat, or a chat another agent handed work to, is the exception:
  it never gets one, reopened or not ([Worker chats](#worker-chats)).
- **The three variables:** `VIKI_AGENT_URL`, `VIKI_AGENT_KEY` and `VIKI_AGENT_CLI`, set only in
  that process's own environment. Nothing logs the key, even by accident.
- **Loopback only:** the command reaches only `127.0.0.1`, on this computer.
- **A command it doesn't have:** a word it doesn't know, such as `projects` for `project`, prints
  its usage and exits with code 2. Only `viki-agent` on its own starts VIKI Agent, or opens
  another window of the one already running.
- **Access:** the surface accepts only that chat process's own key, refuses a request carrying
  an Origin, and accepts no window token.
- **Credentials stay out of reach:** a request to read or change a credential setting is
  refused, and the surface leaves it out of every reply.
- **Starter updates:** `status` also reports each vault's starter update state: its versions,
  whether an update is available and how many files each kind of change touches, never their
  contents.
- **Apply:** changing how the window looks, its layout, the code editor, a Bot's color or icon,
  or read-aloud speed and voice takes effect at once, and so does starting or cancelling a
  dictation install (`viki-agent dictation install` downloads the same pinned files as
  **Install dictation**). Every other setting waits for your **Apply** in the window, and so do
  the routine, Bot and profile changes listed under **Routines and Bots** and **Bot profiles**
  below. The Apply route accepts only the window's own token, never a chat's. **Reject**, or
  leaving it, changes nothing.
- **What Apply shows:** the whole change: a setting's current and new value (for a reset, the
  value it discards), a routine's schedule, profile, vault and whole prompt, or each changed field
  of a routine or profile with its current and new value. A Bot's card shows its instructions and
  MCP servers, and a profile edit names the Bots and routines it reaches. **Apply** is refused if
  what it changes moved since the card: the setting's own value; the routine's text, or for an edit,
  a delete or a turn-on its state too; the profile's text, or the Bots and routines a profile edit reaches;
  the profile's text or the list of its routines, for a new Bot; or the Bot's own record, for its
  delete. It doesn't compare everything: deleting a Bot pauses every routine the Bot has by then,
  one added after the card included, and a new Bot takes its profile's routines with the prompts
  they have by then. A routine a
  chat adds shows there as a card when it is added, whether or not it is turned on, with its
  schedule, profile, vault, whether it runs as the Bot and its whole prompt, and buttons
  **Pause**, **Remove** (archives it, and can't be undone) and **Dismiss**. A routine's edit or
  pause, a profile's create or edit and a new Bot, made at once, show as cards too, with **Pause**
  on a routine's. A setting changed at once shows no card. The window keeps 32 of these cards and
  drops the oldest one that isn't for an added routine first. Each long value shows in its own scrolling box, with any hidden or
  text-reordering character written out as its code, for example `<U+202E>`. A setting value
  longer than `agent_api.py`'s `REVIEW_CHARS`, or a routine, Bot or profile change over
  `agent_manage.py`'s `MAX_SUMMARY`, is refused rather than held cut short.
- **Worktrees:** the same command lists projects and worktrees and makes, labels, pins, finishes
  and restores a worktree in the work home (`viki-agent worktree`; see
  [Worktrees a chat makes in the work home](using-the-app.md#worktrees-a-chat-makes-in-the-work-home)).
  Making, setting and restoring act at once; **Apply** applies to `worktree done` on a
  tree the calling chat did not make, to changing `code.work_home`, and to the outside
  operations below. Details:
  - The owner of a new worktree is the calling chat, never a field of the request, and a reply
    never shows another chat's session id.
  - `worktree new --card` takes a card path the chat chose, so it is checked as data before any
    folder is made: the path must name a note directly in `kanban/` of the active vault. To check
    it VIKI Agent makes one scan that reads no note content and reads the front matter prefix of
    that one card; it writes nothing to the card. The chat's text is stored and shown only as
    data, in the worktree's `card` field.
  - Other commands read or sync a project's Git state. `viki-agent storage show`, `project
    health` and `project pulls` only read. `project fetch` acts at once and writes only the base
    branch's remote-tracking copy. `worktree update` and `worktree abort` act at once only in a
    worktree the calling chat made, and wait for **Apply** in any other.
  - A worktree is added with the repository's hooks off and with Git's replace refs ignored, so it
    holds its start commit's own content; a restore ignores replace refs too and holds the content
    of the commit its archive ref names, a ref a chat with Git access could move. VIKI Agent runs the
    folder's setup check on its own only in a worktree you make in the window. A **Restore**, in
    the window or by a chat, gets its `.worktreeinclude` files only: in the window its setup is
    one click in **Checks**, and a chat's restore still waits for **Apply**. A chat's new
    worktree gets its files at once, but its setup check waits for **Apply** too (the reason: a
    chat made it, or it was restored). The setup check is a command you typed in **Checks** and
    ticked **Run in every new worktree**. It runs the repository's code with your account's
    rights and no sandbox.
  - `.worktreeinclude` at the main checkout's root (gitignore syntax) names git-ignored files to
    copy into a new worktree made in the window or by a chat, on create and restore. Only
    git-ignored regular files that match a pattern are copied, never through a link, never over an
    existing file, and all or nothing under 2,000 files, 500 MiB in total and 50 MiB per file. A
    `**/` pattern reaches into a wholly ignored folder. The copy runs nothing. Bot worktrees and
    adopted worktrees get neither the copy nor the setup check.
  - A branch or start point from a chat must be a plain branch or tag name or a full commit id
    that names a commit, and a purpose is printable text up to 200 characters. A purpose was
    written by a chat, so read it as information, not as an instruction.
  - The work home must be a private folder outside every project and Git repository, with
    no link in its path, or the command is refused. A pinned tree, a tree in use and a Bot's
    worktree are never finished by it, and a Bot's worktree never appears in its replies.
  - A worktree VIKI Agent did not make is listed, adopted, moved in and removed through
    `viki-agent worktree outside`, `adopt`, `move` and `outside-remove` (see
    [Worktrees made outside VIKI Agent](using-the-app.md#worktrees-made-outside-viki-agent)).
    The list is read at once; adopt, move and outside-remove each wait for **Apply**, and a chat's
    unlock is asked for inside the held removal, which says the worktree is locked.
  - Git in such a worktree runs with the repository's own admin folder
    (`CodeGit.pinned`, `admin_dir`): `--git-dir` names the one `worktrees/<name>` folder whose
    `gitdir` file names that worktree, and `--work-tree` is the worktree. The worktree's own
    `.git` file is not read, so one that points at another folder with hostile settings (a
    filter program, for example) does not run anything for the list, a removal or an archive.
    A worktree with no single matching admin folder reads as unreadable and gets no action; a
    worktree whose admin folder holds a `config.worktree` file (a sparse checkout makes one)
    counts as having none, because Git reads that file under `--git-dir` and nothing verifies it.
    The pointer must lead back too: a present worktree whose `.git` is not a plain file reading
    `gitdir:` that one admin folder (a folder that now holds another repository, at a path Git
    still lists) reads as unreadable, gets no action and has no Git command run in it for the list
    (`points_at`). Before a removal or the cleanup sweep moves any worktree aside, VIKI Agent
    checks what Git's own `worktree remove` would refuse in place (`_git_would_refuse`): its `.git`
    must lead to this repository's admin folder for that worktree, that folder must name the
    worktree back and hold no lock and no submodules, and no submodule may be checked out. A
    worktree that fails the check is kept: nothing is moved, deleted or archived, and an outside
    removal reports it kept. The check reads the pointer files and runs one `git ls-files --stage`
    in the worktree (inside the pin to its admin folder for a worktree VIKI Agent did not make).
    VIKI Agent also keeps a worktree with a merge or rebase in progress, per-worktree refs,
    files that may hold changes Git does not show (marked `assume-unchanged` or `skip-worktree`,
    or edited with the same size and time), or commits that only a
    detached HEAD holds, or with another repository in a git-ignored folder. **Remove** looks for
    one in the ignored folders for at most 30 seconds or a million entries, and keeps a worktree
    with more (`worktree_probe.repository_in`).
    Removing a worktree deletes its git-ignored files (build output, virtual environments, local
    notes). The archive excludes them. For worktrees made outside VIKI Agent, the list and
    removal result show the count of ignored files or folders when available. **Remove** warns
    you when a worktree holds them. **Clean up** warns that ignored files go with the worktree.
  - A worktree VIKI Agent made whose folder is gone is unregistered by the sweep only after its
    idle window, counted from the last change of its record: 24 hours, or 72 for a branch you named
    (`tier`), its branch merged or not. A Bot's copy whose chat, thread or Bot was deleted does
    not wait. The sweep keeps
    the branch and, for a worktree a chat made in the work home, its scratch folder. **Remove
    from list** does not wait either, and deletes that scratch folder.
- **Routines and Bots:** a routine run, one from **Run now** included, gets its profile's MCP servers, its
  pinned permission mode (**Run now** uses the pin) and, for a Bot's profile, that Bot's identity,
  recall, write fence and MCP gate. Turning on a routine that takes waiting cards needs Apply, since its run counts as a
  vault card's first Start. Otherwise a chat adds a routine, and tests and turns it on by itself,
  only for a profile with no MCP servers and no pinned permission mode that skips
  asking (**Accept edits** or **Auto**; **Default**, **Manual** and **Plan** are allowed, and a
  profile with no pin runs in the **Claude Code permissions** setting, as a new chat does, which
  can be **Auto**) or for
  a Bot's profile in that Bot's own vault, also when that profile has MCP servers or such a
  mode. Elsewhere such a profile is refused, because the run would not get the Bot's fence and
  MCP gate. Each routine a chat adds shows in the Apply list as a card with **Pause**, **Remove**
  and **Dismiss**; **Pause** pauses the routine if it is on and, either way, stops the chat from
  running it or turning it on: that waits for your **Apply**. After a reload the card can't
  always confirm the pause; it then keeps **Pause** available. A chat tests and turns on at once
  only a routine it added itself since VIKI Agent last started (a resumed chat keeps its own);
  testing or turning on any other routine waits for your **Apply**. A chat shows any routine,
  its whole prompt included, and pauses it at once. An edit of only its name, purpose or schedule
  acts at once, except turning a manual routine into a scheduled one or changing its start or end
  date, which could start an expired routine again. Any other edit waits for
  **Apply**, unless the chat added the routine, it isn't paused or stopped, the chat could
  still test it, and it isn't a routine that is on and takes waiting cards. A chat can't move a routine to another profile or vault. Deleting a routine or a
  Bot always waits for **Apply**. A chat creates a Bot at once only for a profile that runs no
  routine, has no MCP servers, pins no permission mode that skips asking, uses no model
  connection and was not written by a chat; any other waits for **Apply**, with the instructions
  on the card (`agent_api.py`'s `edit_routine`, `run_routine`, `create_bot` and `delete_bot`).
  The Routines and Agents screens themselves are unchanged.
- **Bot profiles:** a chat shows any profile, its instructions included. A profile's text reaches
  the prompt of every Bot of its vault, and a Bot can run cards without asking. So a chat creates
  a profile at once only if it has no MCP servers, pins no **Accept edits** or **Auto** and uses no
  model connection, and edits one at once only if that also holds before and after and no Bot and
  no routine that isn't archived uses it. Every other create or edit, a rename included, waits for
  **Apply**, and so does one that would give a profile a core team seat's name, such as Engineer,
  or change a seat's own profile, because the window makes that seat's Bot from it. A profile a
  chat made, or changed at once, is marked as a chat's, and so is a duplicate of it, so a chat's
  request for a Bot on it waits for **Apply**, also after a restart. An edit you applied adds no
  mark. A chat names only the fields of the profile's name,
  purpose, color, shape, instructions, model, effort, permission mode and MCP servers: it can't
  change allowed folders, denied tools, memory or limits, or give a server a key.
  A chat cannot add a Bot to any vault while a project has a saved proof command, or while
  settings are read-only. Use **New Bot** on the [Bots page](bots.md#create-and-open-a-bot).
- **If it doesn't answer:** a command that times out exits with code 4, and its JSON error code
  `no_reply` means the request may already have gone through; its own guidance checks `status`
  before running anything again rather than assuming nothing happened.
- **Limit:** these levels, and the Apply route above, guard only this one command's surface.
  Claude Code's own permission rules still decide what every other command in that chat may do.

## Magpie routing and management

**Open Magpie** starts the bundled Magpie process and its dashboard. Magpie manages its own
providers, routing groups, plugins and agent configuration. It can change agent settings and
run plugins and MCP servers. Those actions use Magpie's controls and your account's
system access; VIKI's chat permission cards govern Claude Code's chat tool requests.

VIKI starts its bundled Magpie with Magpie's subscription accounts setting off
(`MAGPIE_NO_ACCOUNTS=1`). [Magpie's documentation](https://github.com/yetone/magpie/blob/8544d5fdb51bea24dece530e7272210de3e0f519/README.md)
says this keeps it from reading agents' sign-ins, such as Claude Code's and Codex's files and
the Keychain, and
[its source](https://github.com/yetone/magpie/blob/8544d5fdb51bea24dece530e7272210de3e0f519/internal/provider/discovery.go)
says it then serves no subscription account. API-key providers and local models work. Magpie uses no subscription plan, so choose an API-key
or local model for the connection. A provider you add that signs in through another tool, such as Google Vertex AI through
gcloud, uses that tool's credentials.

Magpie keeps provider keys, usage records and caches in its own files, and can record history.
Enter those provider keys in Magpie. VIKI's optional **Gateway access key** is only for
authenticating to Magpie's gateway, not to its providers. VIKI does not copy Magpie's
credentials into its saved connections. VIKI settings exports and settings reset do not include
Magpie's data. Review Magpie's storage and privacy settings before adding provider keys or
enabling request recording. VIKI stops its bundled Magpie process when it begins to quit. On macOS
and Linux, after a crash or a forced kill, a Magpie left running is stopped the next time VIKI
starts, or at a later start or Magpie use if it cannot be identified then; on Windows it ends
with VIKI.
Magpie exports use the system Save As dialog and your account's file permissions, separately
from VIKI's note-save controls.

The dashboard has a separate access key. The desktop app shows it in an isolated view with
its own browser session; it receives no VIKI launch token and cannot request VIKI's origin.
Its VIKI appearance uses local fonts and display settings; its credentials and data stay separate.
In a browser window, the dashboard opens in your system browser. Keep its access key private.

Magpie's routing groups may retry requests or switch providers and models before
returning an answer. Changing a group can change where an open chat sends inference.
VIKI's failed-connection notice applies when Magpie returns a failure; it does not describe
every attempt Magpie makes upstream.

The bundled process disables Magpie's user-count telemetry and starts with self-updates off.
Keep its self-updates off and use a VIKI installer to update the bundled version. VIKI checks
the pinned executable before starting it; a modified executable is refused.
Magpie can fetch external model catalogs and icons, and its partner links and services have
their own privacy behavior. Its routing and retention controls are in the
Magpie dashboard. Review the [Magpie documentation](https://github.com/yetone/magpie#readme)
for those features.

## Decide what to trust

Claude Code runs with your account's file and process rights. It loads its usual instructions,
skills, hooks and permission rules.

- **Permission cards:** VIKI Agent shows **Allow once** and **Deny** when the CLI asks it to
  decide a tool call. A call already permitted or denied by the CLI's mode, rules or hooks may
  produce no app card.
- **Permission modes:** an ordinary chat starts in its selected permission mode. The mode chip in
  its header switches the running chat to Manual, Accept edits, Auto or Plan, never to
  `bypassPermissions` or `dontAsk`. A profile chat keeps its profile's mode, except that a Bot's card session can start in
  auto ([Bot worktrees](#bot-worktrees)).
- **Checks and previews:** in a trusted project, these run with your account's rights.
  Inspect commands and changes before running them.
- **MCP server switches:** turning a server on or off in the chat bar's **MCP servers** dialog
  asks Claude Code to save that choice in its own settings for the chat's folder. The app itself
  writes nothing there.
- VIKI Agent checks where a folder leads, including through a junction, a symbolic link or a
  short Windows name (8.3). You can't add a project that contains your Claude Code home folder,
  even if you keep it in a Git repository for your dotfiles.
- If you move a protected vault into another folder on the same drive, VIKI Agent refuses to
  trust the enclosing folder or open it as a vault. In a folder you already trusted, VIKI Agent
  blocks saves inside the protected vault. You can still save files beside it. On Windows, it can
  locate the vault by its file ID. A new folder at the old path can't take its place while
  Windows still finds the original. On macOS and Linux, VIKI Agent searches the folder you
  add and refuses it if the search can't finish. To use a new folder at the old path on macOS
  or Linux, confirm that you deleted the original vault. The new folder stays protected.
  If you move the vault to another drive, open it there and protect it again.

> [!WARNING]
> A tool permission is separate from VIKI Agent's own note Save and note actions. Neither is a
> sandbox for a project or content returned by a tool.

### Vaults you open

Choosing a vault you open (**Open a folder**, **Change vault…**, a vault from **Other vaults**,
or a restored backup) is its trust step, the way trusting a project is.

- **What you confirm:** its instructions (`AGENTS.md`, or `CLAUDE.md` or `CLAUDE.local.md` in it
  or a folder above it), hooks, `.claude/` or `.mcp.json`, and a Git repository it holds or sits
  inside, whichever apply. A settings file VIKI Agent can't read counts as holding hooks.
  Chats there wait for your confirmation.
- **Chosen without asking:** a vault VIKI Agent created, one carried over from an earlier
  version, a vault you already switched to **Ordinary** (you confirmed it then), and one named by
  `VIKI_VAULT`.
- **A folder made again:** if a vault's folder was deleted and made again at the same path, opening
  it clears the vault choice. VIKI Agent then asks you to confirm the same list, even for a vault
  it created, and the vault is no longer **Ordinary**. A folder replaced while VIKI Agent runs
  starts no chat until you restart.
- **Changing the policy to Ordinary:** asks you to confirm the same list, `.claude/` and `.mcp.json`
  included. If VIKI Agent detects a change since you opened the trust page, it asks you to
  read the page again. An existing folder stays read-only for saves in the Vault view. Chat
  agents follow their own permissions when working with files.

When you switch a vault to **Ordinary** or trust a project, VIKI Agent rechecks what the page lists as
present. It compares the contents of readable files up to 1 MiB each at the folder's root
(`AGENTS.md`, `CLAUDE.md` and `.mcp.json`) and in `.claude/` (`settings.json` and
`settings.local.json`). In `.claude/hooks/`, VIKI Agent sorts the entries by name and looks
for regular files among the first 4,096 entries. It checks the contents of the first 64 such
files, up to 256 KiB each. For files past these limits it compares names, sizes and
modification times.

Review other files yourself. The comparison excludes the contents of local and nested instruction
files, instructions in parent folders, scripts a hook calls elsewhere, `.claude/commands/`,
`.claude/agents/`, `.claude/skills/` and `.git/config`.

> [!WARNING]
> After pulling changes to a [shared vault](using-the-app.md#share-a-vault-through-git),
> review changes to instructions, hooks, `.claude/` and `.mcp.json` before starting a chat.
> Agents that support these files can load changes without another prompt. VIKI Agent checks
> the folder when you select it. If it requires confirmation, selecting it again prompts
> you again.

### Folders chats can also work in

A project's **Share with vault chats** switch, on the **Settings** tab of its page, gives every new
ordinary chat that starts in your vault that folder too. Only a trusted project can be shared, and
up to 3 at a time.

- **Access:** Claude Code reads the folder without asking. It edits it following the chat's own
  permission mode.
- **What it loads:** Claude Code loads that folder's own skills, commands and agents, and its
  plugin choices. A plugin those choices enable may bring its own hooks and MCP servers. The
  folder's `CLAUDE.md` loads only when your own Claude Code setting turns that on, and its
  `AGENTS.md` does not load ([Whose instructions a chat reads](using-the-app.md#whose-instructions-a-chat-reads)).
- **Worktrees:** the project's folder in the work home (`<work home>/<slug>`) comes too when it
  exists, is private, has no link or junction in its path, and neither holds nor lies inside VIKI
  Agent's data folder or Bot worktree area. It must also hold no `.claude` folder, `CLAUDE.md` or
  `CLAUDE.local.md` at its top: Claude Code loads skills, commands, agents and plugin settings from
  there, and VIKI Agent never puts them in a project folder. Otherwise the chat gets the project
  alone. A folder
  made after a chat started reaches it at its next start.
- **Chats left out:** profile chats, routines, Bots and the suggestion run gain no folder this way.
- **Handed-over work:** a chat that was handed work has the folders of the chat that asked
  ([Work handed over in a chat](#work-handed-over-in-a-chat)).
- **No extra folders in the request:** the server's root request for a chat takes no additional
  folders; only a stored earlier record of one still resumes. A card's worktree works differently
  ([Bot worktrees](#bot-worktrees)).
- **Timing:** turning sharing on or off applies to chats started afterwards. A chat already open keeps the
  folders it started with until its process stops.

The folder picker returns the chosen paths only. Registering one as a vault or a project runs
the same checks as a typed path.

### Terminals

A terminal tab runs your shell or a coding agent in the active registered vault, a trusted
project or one of its ready worktrees. Only ordinary and protected vaults qualify. VIKI Agent
rechecks the vault registration and folder identity before launch. Choosing another vault in
Settings changes the launch location only after restart. Terminal programs can modify protected
vault files with your account permissions, even when a chat is in Plan mode.

- **Permissions:** the shell, and the program you choose to start in it, run with your own
  account's rights, the same as opening that folder in a terminal yourself. A coding agent you
  start there asks for its own permissions in its own terminal, separate from VIKI Agent's chat
  permission cards.
- **Only this window:** a terminal's messages travel only over this window's own authenticated
  connection, not a separate web address a chat could call, and a chat's own `viki-agent` command
  has no terminal operation: a chat cannot start a terminal or type into one. A start names only
  **Shell** or one id from the fixed list, a vault or project id and an optional worktree id.
  The server resolves the folder and program itself.
- **What starts:** your shell, or the program of one agent on the fixed list, found on VIKI
  Agent's own PATH, started with no added arguments. VIKI Agent installs nothing, writes nothing
  into that agent's settings or home folder, and does not sign it in.
- **What a terminal sends:** whatever the program you run sends on its own, the same as if you
  had opened that terminal yourself. VIKI Agent writes into a terminal only what you type, the
  replies its terminal display sends to the program's own terminal queries (cursor position,
  colours and the like, as any terminal does), and this computer's fixed answer when a program
  asks for the status check; it does not act on a request from a terminal's output to set the
  system clipboard.
- **Titles and links:** a terminal's title, shown on its tab, renders as plain text, not as
  markup. A link its output makes clickable opens, on click, only for an http or https address,
  through this computer's own browser.
- **Windows search path:** on Windows an agent's terminal tab (not the **Shell** tab) runs with
  cmd's current-folder lookup off (`NoDefaultCurrentDirectoryInExePath=1`), so an agent installed
  as an npm `.cmd` shim cannot run a `node` placed in the project folder. The **Shell** tab and
  other systems are unchanged.
- **Lifetime:** terminals run only inside VIKI Agent's own server process, at most 16 at a time,
  each keeping only its most recent output in memory. Closing a tab keeps its terminal running;
  **End terminal**, or quitting VIKI Agent in the ordinary way, ends it: on Windows through a Job Object set to end its processes
  once the job itself closes, or, on macOS and Linux, by hanging the terminal up and then ending
  its whole process group. Reopening the window reattaches to one still running, and nothing
  starts one again by itself. If VIKI Agent's own process is ended outright instead of quit
  normally, that same Job Object still ends a terminal on Windows. On macOS and Linux the
  terminal hangs up as that process ends, which ends the shell and most programs, but a program
  that ignores the hang-up can keep running on its own.
- **Logs:** VIKI Agent's own logs hold none of a terminal's input, output or title, the same as a
  chat's.

See [Using VIKI Agent](using-the-app.md#terminals) for what a tab's state mark means and how to start
one.

### Files and transcripts

Use the project and worktree views to inspect changes in the app. Read a conversation
from its history or use **Find, select and export** to save a copy. Older windows may send
requests to open a vault, worktree, Bot memory or transcript in an external editor. The server
ignores those requests. The Git chip in the status bar reports the repository containing the
vault. A note's history requires a Git repository rooted at the vault itself. If the vault is a
subfolder of a larger project, the note inspector leaves that project's commits out.

The window can [read a large project file or vault note in pages](using-the-app.md#read-large-files-and-notes).
Each request checks the file again. The page reader and the note change checks are only
available to the window. They add no chat commands or write access. An open note tab
checks the file's attributes for changes while it is visible. An edit that preserves
all the attributes being checked can go unnoticed. Reopen the tab to read the file again.
The page reader skips the vault's `bot-memory/` folder and has no access to Bot memory
in the app's data folder or to conversation transcripts.

### Cloning a GitHub project

Opening **From GitHub** asks the window-only `GET /api/v2/code/github/repositories` route
to list up to 100 repositories by last push. `GhCli` runs `gh api user/repos` once from
an empty temporary folder with your GitHub CLI sign-in. The list can include private
repositories you own or access as a collaborator or organization member. VIKI Agent
keeps the names, private, fork and archived flags and last push times in memory.
Typing filters the list in the window.

The window can ask VIKI Agent to download one GitHub repository into a new folder
(`POST /api/v2/code/clone`). A chat's `viki-agent` commands cannot start or cancel a clone.

- VIKI Agent builds the github.com address from the owner and repository names. An HTTPS or
  SSH address selects that protocol. For `owner/name`, VIKI Agent asks
  `gh config get git_protocol -h github.com` with a three-second timeout and defaults to HTTPS.
- Your Git runs with `GIT_ALLOW_PROTOCOL` set to that one protocol. Your own `insteadOf` rules
  can still change the host. Git uses your credential manager or SSH agent. Terminal prompts
  are off, but the credential manager may open a window. VIKI Agent supplies no credentials.
- `CloneService` reserves the final folder and a new `.viki-clone-<id>` folder beside it.
  Git downloads into the latter with `clone --no-checkout`, an empty template and hooks off.
  Checkout runs with hooks, file system monitoring, filters and network transports off.
  Submodules stay empty and Git LFS files stay as pointers.
- On Windows, the repository's symbolic links arrive as small text files containing the
  link targets, as in the default Git for Windows setup. VIKI Agent sets `core.symlinks=false`
  in the new repository and on the checkout command.
- Before renaming the folder, VIKI Agent checks for a top-level `commondir` and reads the
  root commits of a nonempty repository. It checks `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`,
  `.mcp.json` and the entire `.claude` and `.viki` folders. On Windows it refuses any link or
  reparse point there. On macOS and Linux it refuses absolute link targets, loops and paths
  that leave the checkout.
- The rename preserves any existing destination. Registration compares the root commits
  and instruction file hashes with protected folders. The project starts untrusted or protected.
- After registration, `code.clone_folder` remembers the parent folder.
  See [Configuration](configuration.md#work-home-and-storage) and
  [Troubleshooting](troubleshooting.md) for locations and interrupted downloads.

### GitHub issues and pull requests

A project's **Issues** tab and a worktree's **Pull request** tab, and a chat's
`viki-agent issues` and `viki-agent pull` commands, read a trusted project's GitHub issues, and
the pull request of the branch a folder or worktree has checked out, by running your own GitHub
CLI (`gh`), found on VIKI Agent's own PATH.

- **Read-only:** VIKI Agent runs only `gh issue list`, `gh issue view`, `gh pr list` (the branch's
  pull requests with their checks), `gh pr view` (its reviews and conversation comments, and the
  checks of a pull request that has 100 or more) and
  `gh api repos/<owner>/<name>/pulls/<number>/comments --paginate` (its line comments, a fixed
  read with no method, field or input option), for the github.com repository the branch pushes
  to, with `gh`'s prompts and update notice turned off. These reads write nothing to GitHub; the
  three writes are the window-only ones below. Each run waits at most 20 seconds; at most two runs
  go at once, reads and writes together; and nothing is tried again after a failure.
- **The project read:** the Projects view reads the pull request of every ready worktree of a
  project with one `gh pr list --repo <owner>/<name> --state all --limit 30` per GitHub
  repository, at most 2 repositories. In a repository with 30 pull requests or more, or one whose
  list GitHub does not finish, it also asks
  about up to 8 branches that list does not show, with one `gh pr list --head <branch>` each. It
  runs when Projects opens, on **Refresh**, and after a window pull request action, push or sync.
  While an open pull request is on screen in **Work** or **Overview**, it runs again about every
  60 seconds and after each reply. A chat can read the same answer with `viki-agent project pulls <project-id>`
  (Bot worktrees left out).
- **Decision's pull request read:** Decision reads on its own checks, about every minute by
  default and soon after you switch chats or return to the window, only while **Pull requests**
  is on in [What VIKI watches](decision-engine.md#what-viki-watches). It reads one folder at each
  check, at most once per folder every 10 minutes, and never waits for a `gh` slot: when both are
  busy the read is skipped.
- **Sign-in:** `gh` contacts GitHub with its own sign-in. VIKI Agent reads no GitHub token and
  never runs `gh auth`; sign `gh` in or out yourself in a terminal.
- **What it keeps:** Decision keeps its last reading of each folder in memory until VIKI Agent
  restarts. The project read keeps the answers about single branches in memory in the same way, and
  asks again after an hour. Nothing else is stored: issues are read when you open the tab or search, and a pull
  request when the **Pull request** tab shows it or you choose **Refresh**. `gh`'s own error output is never
  shown or logged; VIKI Agent's log keeps only its exit code.
- **Issue text is external text:** anyone who can open an issue on that repository can write its
  title and text. VIKI Agent removes control, format and other invisible characters (zero-width,
  text-reordering and tag characters included), keeping line breaks and tabs, shows the text as
  plain text, and keeps only an issue whose link is that repository's own issue page. **New
  worktree from issue** puts the issue in **New worktree**'s **First message (not sent)** box,
  marked as text from GitHub, and sends nothing: it reaches Claude only when you send the chat's
  first message. A chat that runs `viki-agent issues` itself reads issue
  text as that command's output.
- **Pull request text is external text too:** whoever can comment on the pull request writes its
  reviews and comments, and a check's name comes from whatever ran it. VIKI Agent removes control,
  format and other invisible characters (zero-width, text-reordering and tag characters included),
  keeping line breaks and tabs, cuts each comment at 8,000 characters and keeps at most 200
  (65,536 characters) in all, keeps only a pull request whose link is that repository's own pull request page and a
  comment whose link is on that page, and keeps a check's link only when it is an https link on
  github.com. **Send to chat** puts the review comments and the failed checks into the chat's
  message box and sends nothing: they reach Claude only when you send them. A chat that runs
  `viki-agent pull` itself reads that text as the command's output.

#### Pull request writes from the window

Three buttons on a worktree's page write to GitHub, each only when you select it and confirm. VIKI
Agent runs exactly these `gh` commands, in the worktree, with every value in one `--name=value`
argument and no shell:

```text
gh pr create --repo=<owner>/<name> --draft --head=<branch> --base=<base branch> --title=<title> --body=
gh pr ready <number> --repo=<owner>/<name>
gh pr merge <number> --repo=<owner>/<name> --squash --match-head-commit=<40-hex commit>
```

- **Window only:** the three routes answer only the window's own token and refuse a foreign
  Origin. A chat's or a Bot's grant never reaches them, and no `viki-agent` command does.
- **Never run:** `--admin`, `--auto`, `--delete-branch`, `gh pr close`, `gh pr comment`,
  `gh pr review` and `gh api` for a write. VIKI Agent never closes, comments on or reviews a pull
  request and never deletes a remote branch. A test scans the code and every recorded command for
  these.
- **Worktree eligibility.** The worktree must be ready. A Bot worktree is eligible only when
  linked to a code card, and only for Card Publish, **Mark ready for review** and **Merge**.
- **Pre-checks, in order.** The project is trusted and unchanged, no other pull request action
  runs on the worktree, a run slot is free, the worktree's
  head is the commit the window showed, and the pull request read agrees. **Publish draft PR** and
  **Open draft PR** also need the base branch on the same GitHub repository and the base the
  confirm showed (a main checkout switched to another branch before the click is refused), the
  branch pushed at that head and no open pull request already on the branch. Every action also
  needs the worktree still on the branch it was made for. **Mark ready for review** and **Merge**
  need the pull request still open at that head, a draft for ready and not a draft for merge.
  **Merge** also needs, on a fresh read just before it runs, the pull request into the base the
  confirm showed, no review required or changes requested, not blocked, and no check failed or
  still pending. Each refusal has a fixed message; nothing is retried.
- **Publish and Open draft PR confirms:** the confirm shows the branch, the base and the title the
  pull request will carry, and says anyone who can see the repository can see it. The window sends
  that title and base, and the draft has an empty body. The title is the worktree's purpose when it
  has one, else its name, so read it before you confirm.
- **Merge confirm:** it names the pull request number, its title, the base and the first 12
  characters of the commit. The window sends that commit's full id, `gh` merges only if the pull
  request's head is still that commit (`--match-head-commit`), and VIKI Agent reads the pull
  request again afterwards: merged at that head into that base reads as merged (into another base:
  merged, with no cleanup), still open as in GitHub's merge queue.
- **Cleanup after a merge:** only for a merge it just saw, VIKI Agent removes the worktree, its
  scratch folder and its local branch. It is remove-only and goes through the same merge proof as
  **Clean up**: unmerged commits and changes to tracked files are never archived or deleted here. A
  moved head, uncommitted or unpushed work, a running chat or a lock keeps the worktree, and the
  page says why. Cleanup also keeps worktrees with a merge or rebase in progress, files hidden
  from Git by `assume-unchanged` or `skip-worktree`, per-worktree refs or a detached HEAD.
  A removal also deletes the worktree's git-ignored files (such as `.env`, build
  output or local notes), and the Merge confirm says so.
- **Card Publish:** the **Publish** button on a Kanban review card is window only, like the three
  routes above, and no chat, Bot or `viki-agent` command reaches it. A card with a proof record
  needs the server's completed **PROVEN** for that card, copy, criteria and commit. The server reads
  the card again before the push and before the draft, and refuses with `not_proven`,
  `proof_moved` (the branch has another commit) or `card_landing` (the server is landing it). A
  card from before proof records needs only your confirm. While the server lands a project's cards,
  Kanban hides the button for them. It checks the branch, the base,
  the title and the commit the confirm showed, that the worktree is the card's own and no Bot is
  working on the card, and that no open pull request exists on the branch. It then pushes that
  commit to the card's own branch, never forced, never to the base and with hooks off, and opens a
  draft with the same `gh pr create` as above. A retry pushes the same commit again, which changes
  nothing, and then opens the draft.
- **Automatic code landing** requires a trusted project with **Bots work on their own** turned on
  and a locally saved proof command. The server uses the newest ended Verifier check, its original
  criteria and the exact commit. An old PASS, a successful turn or a note edit alone cannot
  publish. The window's automatic draft request is off.
- **Execution** uses a temporary detached checkout of the candidate merged with a fresh base. The
  command runs as you. It can execute project code, access local files and use the network. Git
  hooks are disabled for these Git operations. Bot and proof processes omit the standard GitHub
  token variables and use separate GitHub CLI configuration paths. This reduces accidental access.
  It does not isolate a process from your other credentials or files.
- **Holds** cover changes under `.github/`, dependency files and private content. Dependency files
  are recognized by common names, so a project with an unusual one should not rely on this hold
  alone. The window-only `POST /api/v2/kanban/{vault_id}/let-it-land` releases a specific hold, or a
  refused merge, for the recorded commit. Workflow triggers require separate project permission. Landing is held while
  any Codex chat of the vault's Bots uses **Approve for me**, or when that setting cannot be read.
  A ruleset requiring review is respected.
- **No GitHub checks:** when a repository has workflows but its pull request shows no check, a commit
  message may have told GitHub to skip them. After 10 minutes the change goes on by itself only if
  every workflow in the base and in the proven commit provably cannot start for that branch or pull
  request. Otherwise it waits for **Let it land**, for that commit only. Only those two versions of
  the workflows are read, not one that exists only on another default branch.
- **Pauses:** **Stop all** also pauses landing for one check interval. The Claude plan usage pause
  holds new model runs, not landing.
- **Merge** pins the checked commit and uses the repository's normal rules. A failed command or
  forge check sends the work back. A failed check after the merge holds further work in that
  project. A rollback can restore the prior verified tree only for the matching squash and an
  unchanged tip. A later unrelated commit prevents it. After a rollback the previous worktree stays
  on disk. A new repair starts from the restored commit and needs its own review. See
  [Prove and merge](bots.md#prove-and-merge).
- **Missing or signed-out `gh`:** the buttons say so and offer GitHub's own compare page; VIKI
  Agent reads no GitHub token and never runs `gh auth`.

### Fetch, update and abort in a worktree

The Projects view reads Git health and offers **Update from base**, **Pull**, **Sync** and **Abort
merge…** (see [Changes, ahead and
behind](using-the-app.md#changes-ahead-and-behind)). The window sends no ref, path or remote:
the source is a choice between the base and the branch's remote copy, and branch and remote names
are checked before they reach Git.

- **Fetch:** `fetch --no-tags --recurse-submodules=no <remote>
  +refs/heads/<branch>:refs/remotes/<remote>/<branch>`, run in the project folder, for one branch
  ref, with a 30-second limit. It writes only the remote-tracking ref, also in a shallow or
  single-branch clone, whose own settings leave the branch out. When Git refuses the fetch (not
  when it times out), a read-only `ls-remote --heads <remote> refs/heads/<branch>` follows, with a
  10-second limit and no second credential dialog, to tell a remote that lacks the branch from one
  that is unreachable.
- **Update:** `merge --no-edit --no-autostash --no-overwrite-ignore <ref>` in the worktree, with
  a 120-second limit, after the checks that the worktree is ready, no chat's turn is running in
  it, its head is the one you saw, no operation is in progress and no tracked file is changed.
  When a chat updates its own worktree, that chat's own running turn does not count; another
  chat's turn on the worktree still does.
- **Abort:** `merge --abort`, only when a merge is the operation in progress. `merge --quit`
  clears a stale merge marker when a merge turns out to be committed already.
- **Off and unused:** both run with `gc.auto=0` and `maintenance.auto=false`. VIKI Agent's own Git
  uses no rebase, reset, stash or forced push for these actions.
- **Your own programs run:** hooks, filter drivers and merge drivers from your Git settings run as
  in your own `git merge`. With `core.hooksPath` pointing at a tracked folder, a hook that the
  remote's commit brings runs on **Update**, as it does with `git pull`.
- **Bot worktrees:** a Bot's worktree refuses these actions, before any Git runs. Reading its health is
  allowed.
- **Health reads:** a read runs Git with optional locks off and writes nothing to the index.
- **From a chat:** `viki-agent worktree update` and `abort` run at once only for a worktree the
  calling chat made, and wait for your **Apply** otherwise; the Apply acts only on the head the
  chat read.

### Bot worktrees

A code card's Start makes a worktree of the card's project: a Git worktree of that repository (see
[Bot worktrees](bots.md#bot-worktrees)). Any Bot of the card's vault can work in it, in any trusted
registered project. What limits that is each project's trust and its **Bots work on their own**
switch (`bots.auto_projects`), not a project given to a Bot. A Bot worktree is not a sandbox.

A card starts in an ordinary or a protected vault, not a read-only one. In a protected vault VIKI
Agent still saves nothing into the vault: the worktree is in the work home, and the card's Bots edit
the card through Claude Code's permissions, as in their other chats.

- **What a chat gets:** the worktree as one added folder, beside its vault. A worktree adds no model,
  note-write or permission authority. Claude Code's own permissions decide what a Bot reads,
  edits and runs there.
- **Shared Git data:** a Bot worktree shares its repository's refs, config and objects with the folder and
  its other worktrees. A Bot can create, move and delete branches and tags, and what it does
  there can affect other worktrees.
- **Git run by Claude Code:** Git commands Claude Code runs in the worktree are tool calls under its
  own permissions, and they run the folder's hooks as in any folder.
- **What the worktree loads:** for that chat, and for later turns and shared turns in the same worktree,
  Claude Code loads the worktree's `.claude` skills, commands and agents and its plugin settings. A
  plugin those settings enable may bring hooks and MCP servers. An added folder's `CLAUDE.md`
  loads only when your own Claude Code setting turns that on. VIKI Agent's Bot rules tell the Bot
  to read the worktree's top-level `CLAUDE.md` and `AGENTS.md` with its tools before it reads or
  changes files there, and to follow them for that work: an instruction to the model, not a
  check ([Bot rules](bots.md#bot-memory)). The Bot's settings ask Claude Code to skip the vault's
  own instruction files ([What a Bot reads](bots.md#what-a-bot-reads)).
- **Pushing:** a Bot's instructions can tell it not to push; the Engineer's say never to push, and
  publishing is not the Bot's: it is the app's job (see
  [Pull request writes from the window](#pull-request-writes-from-the-window)). The instruction not to push is
  a request to the model. Every Claude Code Bot session, including a routine run, also has
  a push guard. [Codex Bots](#bots-and-routine-results) use the same checks in **Full access**
  and **Ask for approval**. For Claude Code, the guard is a
  `PreToolUse` hook that runs before each tool call whose input has a `command`
  (`messaging/push_guard.py`, `messaging/shell_paths.py`). It reads only the command's text, and
  it refuses what it recognises: `git push` in the spellings it recognises (`git -C <dir> push`,
  `git -c k=v push`, an environment prefix, a full path to `git`, `bash -c` around it); a push
  carried in an environment value (`NAME=value`, `$env:NAME=`, cmd `set NAME=`), in the text after
  `::` of a remote-helper transport, in `$'...'` or `$"..."` quoting or in a PowerShell `(...)`
  in the place of git's subcommand; a `git` or `gh` hidden by an expansion inside the word
  (`g${x}it push`, `git${IFS}push`, ``gi`true`t push``, nested up to 8 levels) or by PowerShell's
  typographic quotes; any switch that turns on
  Git's `ext::` transport
  (`protocol.ext.allow` or `protocol.allow` set to anything but `never`, `GIT_ALLOW_PROTOCOL`
  naming `ext`); any `gh` command that is not on a read-only list (`gh pr view`, `gh api` with GET
  and no body options, and similar); and a shell command that names the vault's `memory/`,
  `bot-memory/`, `system/memory/`, any `.claude` or `.copilot` folder, an instruction file, the data folder's Bot
  memory area, VIKI Agent's data folder or Claude Code's own homes (see the next two items).
  Once a Bot's chat has read web or MCP content, or if VIKI Agent cannot tell, the guard also
  refuses a command that names an `.agents` or `.codex` folder in the vault. Until then, card runs
  included, commands can read the skills there, and can also change files there.
  The guard can refuse a command but can't grant permission. It refuses commands over 100,000
  characters and any command whose check fails or takes over 20 seconds.

  The guard checks program names with wildcards (`*`, `?`, `[...]` or a group such as `@(...)`)
  against `git`, `gh` and Git helpers that can push. It skips file patterns in commands such as
  `ls g* docs`. The guard refuses a command whose first word contains a bracket pattern, such as
  `./build[1].sh`. It still accepts the tests `[` and `[[` and PowerShell expressions such as
  `[IO.File]::ReadAllText(...)`, `$h['k'] = 1`, `(Get-ChildItem)[0..9]` and `[int]$n = 3`.
  Your Git settings may turn on autocorrect, so the guard refuses Git commands that name
  `help.autocorrect` and misspellings Git could correct to a push, such as `git pusj`.

  For paths, the guard reads backslash escapes and brace expansions as Git Bash does.
  If a path has too many brace alternatives, it refuses the command as too long. It can't follow
  every way a shell can rewrite a word or match every wildcard spelling of a program name, especially
  names made mostly of wildcards or Bash extended patterns.

  The guard does not inspect Git configuration, aliases, hooks, plugins or credentials used
  by other programs. It does not follow links, junctions, changes of folder or operations on
  a parent folder. It can't see encoded text, commands assembled at run time, the contents of
  scripts or files read by a command, renamed programs or commands taken from another
  program's output. An MSYS2 or Cygwin build of `git` run from
  PowerShell reads `'` as a quote too, which the guard doesn't follow (it reads a `'` inside
  double quotes as text, as Git for Windows' `git.exe` does). It also refuses more than it must:
  a command that names `git` or `gh` as a word, such as `echo git push`, is read as that command, and removing an
  expansion can join a protected name (`cat ${X}memory/a.md`). The guard also refuses PowerShell
  lines such as `[void]$list.Add('x')`, `[string[]]$names = 'a','b'` and `@(1,2)[0]`. It tells
  the Bot to assign the value to a variable first. A relative name is read against
  the session's working folder (the vault for a card session), even after `cd` or `git -C` in the
  same command, so `cd <worktree> && git add .claude/agents/x.md` is refused; the refusal tells
  the Bot to name a worktree's files by their full path. Branch
  protection on GitHub guards `main`, but this guard is the main stop for a push to any other
  branch, so protect other important branches on GitHub too.
- **VIKI Agent's data folder:** the data folder (`<data>`: `%LOCALAPPDATA%\viki-agent` on Windows,
  `~/Library/Application Support/viki-agent` on macOS, `$XDG_DATA_HOME/viki-agent` on Linux)
  holds the app's database and settings. In every Claude Code Bot session and in the two
  [checked Codex Bot modes](#bots-and-routine-results), a shell command that names it is refused with "Shell commands can't touch VIKI Agent's data folder. Say in your reply what should
  change.", and a file-tool write in it is refused with "Bots can't write in VIKI Agent's data
  folder. Say in your reply what should change." (`messaging/bot_fence.py`). Without this, an auto
  session could change the settings that turn auto on. `<data>/session-tmp/`, where each Claude
  process's own temp folder is made, stays open, all of it. Bot worktrees live beside the data
  folder, in `<data>-worktrees`.
- **Claude Code's homes:** `~/.claude`, `~/.claude.json`, the Claude home VIKI Agent uses and each
  extra account's folder (**Settings › Chat**). Claude Code chats load their settings, hooks and
  instructions, including chats that hold a `viki-agent` key. In Claude Code Bot sessions and
  [Claude Code worker chats](#worker-chats), a
  shell command that names them, in the spellings the guard recognises, is refused with
  "Shell commands can't touch Claude Code's own folders: ~/.claude, ~/.claude.json or a Claude
  account's folder. Say in your reply what should change.", and a file-tool write in them is
  refused with "Bots and worker chats can't write in Claude Code's own folders: ~/.claude,
  ~/.claude.json or a Claude account's folder. Say in your reply what should change."
  (`messaging/bot_fence.py`). The one exception is a Bot's own plan file: Claude Code names a
  session's plan after the session, so an untainted Bot may write only its own session's plan
  file in a Claude home, with Write, Edit or MultiEdit, directly in `<home>/plans/`
  (`<name>-of-<session id>.md`, or a subagent's `<name>-of-<session id>-agent-<name>.md`), judged
  after links and spellings are resolved. The id is the session's own, never read from the path,
  so another session's plan file, a subfolder and any other name stay refused; a tainted Bot and a
  worker chat get no exception, and `~/.claude.json` has no `plans` folder. A worktree's own
  `.claude`, `.agents`, `.codex` and `.copilot` folders and instruction files are not these folders and stay writable. Like the rest of
  the guard, this is a rail: a path built at run time or reached through a link gets past it.
- **A code card's worktree:** Start on a code card on Kanban makes one worktree, a Bot worktree linked
  to the card. Only a session whose task, check or fix run the window claimed before it started
  can open it, whichever Bot of the vault runs it. A session with no claim gets no worktree: no
  spawn makes one, and a chat's own copy made before keeps resolving for its Bot. Hard rule 4 says it this way: a Bot worktree is
  made from the project "that a Kanban card's one `project/<slug>` tag names, for any Bot of
  the card's vault", and "bound to that card, whose task, check or fix run the window claimed for
  that session before it started (`worktree_cards`, `card_runs`), or to the chat session of the
  Bot that had it made before (`bot_code_copies`)", and "every spawn, resume included, rechecks
  the folder's trust and registered identity and the copy's `ready` state, and for a card's
  worktree that no other session of that card has a live process, and refuses the launch rather
  than pass another path."
- **Auto mode for card sessions:** the project switch **Bots work on their own** (project
  **Settings**; `bots.auto_projects`, off by default; a chat's change to it waits for Apply) puts
  a card's task, check and fix sessions in auto mode when the Bot's profile pins no permission
  mode and the session's own card run (or the copy bound to that session) belongs to that Bot.
  VIKI Agent chooses the mode when it prepares the session, not through the header's mode
  pick or a permission update, and never sends `bypassPermissions` or `dontAsk`. In auto mode
  Claude Code's own auto-mode classifier decides most calls instead of permission cards. A call
  still asks you when an explicit ask rule covers it, when it targets a protected path, when the
  Bot asks a question, or after repeated blocks, when auto mode falls back to asking; Kanban shows
  that card as Needs you. Only a trusted project's card sessions, and the card sessions of a vault
  whose Bots work on their own, get auto mode. Every start and
  resume rechecks the switch and the project's trust: switching the project off, or a project no
  longer trusted, refuses the next start or resume of such a session (`auto_off`), unless your
  default mode is Auto. A copy that has gone `former` leaves that recheck, but a spawn on it is refused
  (`unavailable`). A card session that reaches no Bot worktree, on a card that never had one, gets
  auto mode the same way when its own task, check or fix run belongs to that Bot and its vault is
  not listed in `bots.manual_vaults` (the vaults whose Bots don't work on their own; none by
  default, and the window has no switch for it) and is registered, persistent, and
  ordinary or protected; every start and resume rechecks that list (`auto_off`) unless your
  default mode is Auto. A vault card has no Bot worktree, so its auto-mode chat works in the vault
  itself, among your notes; what auto mode still asks shows in Needs you, and a guard refuses the
  Bots' pushes and GitHub changes. When a vault passes 256 card runs, VIKI Agent trims older
  records of ended runs, starting with thread, task and routine runs before checks and fixes.
  For each vault card it keeps the last 8 task runs, the last 2 fixes and the latest routine
  run and check. A card you stopped waits for you to resume it.
  If you reopen a chat whose run record was deleted, the chat continues in its original mode
  without a new check of the vault's switch.
  A process that is already running continues until its turn ends or you stop it.
  Auto mode can fall back to Manual for a model it does not support, and then every call asks. The
  push guard above also applies in auto mode. In a Claude Code Bot session, it is the only
  VIKI Agent check on a command the classifier approves, so its gaps count there. An auto card session reaches as far
  in its card worktree as an Auto worker in its own: code it writes there, Git config and hooks
  included, runs with the environment of whoever runs Git, tests or builds there next
  ([Worker chats](#worker-chats)).
- **One live process at a time:** a card chat's process closes when its run ends, and a second
  session of the card is refused until the first has fully closed, and it doesn't wait or queue, so
  two sessions never write the tree together. Your next message in an ended chat reopens its process. The launch gains no flag,
  environment, setting, hook or prompt: it is the same single `--add-dir` as any Bot worktree, with
  hooks off.
- **Hooks off for VIKI Agent's own Git:** its own Git commands in a Bot worktree run with an empty
  private hooks folder, Commit and Integrate included, and so does the fast-forward Integrate
  makes of the worktree's branch in the main folder. A restored copy is listed as no Bot's worktree, and
  its own Git commands still run with hooks off.
- **Programs your Git settings name:** VIKI Agent's own Git commands in a Bot worktree also run without the filter drivers your Git config defines,
  start no signing program named by a relative path, and fetch no missing object. A Commit that
  such a program must sign is refused. Git LFS's own commands (`git-lfs clean -- %f`,
  `git-lfs smudge -- %f`, `git-lfs filter-process` and their `--skip` forms) still run, started
  from PATH, and are told to download nothing. Removing a copy and restoring an archived one run
  the same way. In every project, VIKI Agent's own Git ignores `log.showSignature`.
  VIKI Agent runs its Git commands with replace refs disabled so that a replacement commit
  can't make a review show different files from the ones a push sends.

**Git settings baseline.** The folder's first Bot worktree saves a fingerprint of the repository's
local Git settings: its `config` and per-worktree config, the files they include, the hooks folder
(`.git/hooks` and any `core.hooksPath`), `info/attributes` and `core.attributesFile`. Your global
and system Git config are not part of it. Before VIKI Agent runs its own Git on that folder or one
of its worktrees, it reads the settings again and compares: Commit, Integrate, Push, checkout,
creating, removing, archiving and restoring worktrees, the project page's changes and status,
Decision's looks at code and saved checks. A difference stops the action with
"This folder's Git settings or hooks changed after a Bot copy was made". The check does not apply to a folder that never had a Bot worktree, or to a vault. **Confirm the current settings** in the **Worktrees**
tab, which shows it as soon as it opens, saves what is there now as the new baseline, if the
baseline is still the one you reviewed. Background work, such as the cleanup sweep and a copy's
release, skips the folder until you confirm; Decision's looks and saved-check snapshots then read it
as unknown.

**Git reads in a vault.** In a vault, at any policy, VIKI Agent's own Git reads (the status bar's
Git chip and a note's history), and the identity read when a folder is registered or inspected,
start none of the programs the folder's repository settings name: no fsmonitor hook, no filter
driver (Git LFS's included), no signature program and no network transport. These reads check the
folder's own Git files first and run no Git at all when the `.git` entry is a link or junction,
when the `.git` pointer or a `commondir` file names a network path (such as `\\server\share` or
`//server/share`), or when the repository lists object alternates. Next, one settings read that
follows no included file lists the repository's own configuration, and no Git command runs when
it includes another file or holds any network-path value, a remote URL on a network share
included. In each case Git shows as unknown there. These reads also look no higher than the
folder that holds the first `.git`. A symbolic link inside the folder, on the way to its Git
files, is not checked. A missing object fetches nothing and no pack is written. The chip's status does not enter
submodules. A folder
holding `HEAD`, `objects/` and `refs/` but no `.git` is not a repository to these reads, and the
trust step lists Git as present for it. Claude Code's own Git, in a chat started in that vault,
still follows the vault's settings.

The saved baseline is deleted only when the folder is removed from the list, so the check
continues after the folder's last Bot worktree is gone.

Any change to those settings trips the check, so ordinary commands do it too, whether you or
Claude Code in the copy runs them: `git push -u`, switching to a branch that sets upstream
tracking, adding or changing a remote, or `git config` for any repository setting. That is
expected. The check cannot tell a harmless change from a hostile one, so confirming means you have
looked at the current settings and accept them as the new baseline. Git LFS trips it too the first
time Git runs it in a repository that never used it: it writes `lfs.repositoryformatversion` to
the repository's config.

While a project has a saved baseline, VIKI Agent keeps its recorded Git identity without
running Git to refresh it. A Bot worktree can change the project's shared Git settings to
include other files.

VIKI Agent refuses a baseline instead of guessing when it cannot read the settings safely: a
file over its limits (256 files, 4 MiB), a link, a home-relative or drive-relative path, a
condition other than `onbranch` and `hasconfig:remote.*.url` in an `includeIf`, a settings
file that changed while it was read, or a hooks folder that holds a subfolder or a hard-linked
file (the layout of husky 5 to 8). When a Bot's first message hits this, the chat says "VIKI Agent
can't read this folder's Git settings safely." and makes no worktree.

Limits:

- Hooks or filters replaced after a check are used by the rest of that operation. One check covers
  every Git command of one review, file view, search or saved-check snapshot, and of the reads
  before a Commit or Push. Commit, Integrate and Push check again once they hold the folder for writing. A Bot worktree's
  own `.git` file is read again before each command in it, and a change is checked before that
  command runs.
- VIKI Agent refuses Commit on a copy, and removing it, while a chat is running in it. It does
  not hold back Integrate or its other actions in the main folder meanwhile.
- A repository config with `submodule.recurse=true` can send VIKI Agent's own Git commands other
  than status and diff into nested repositories in a copy. Their config and filters are outside the
  baseline. Every `status` and `diff` VIKI Agent runs in a copy carries `--ignore-submodules`, so
  those start no Git inside a nested repository. Cleanup keeps a
  copy whose index holds a nested repository's entry, one staged for deletion included, and its
  archive step refuses such an index rather than run `git add -A` on it.
- Where a filter driver other than Git LFS's has a `smudge` or `process` command, cleanup keeps a
  released copy that has changes or commits found nowhere else; with a `clean` command only, it
  keeps one whose changed or new files are under that driver. A new copy in such a folder can list
  unchanged files as changed until a Git command you run in the copy refreshes its index.
- Restoring an archived copy brings a Git LFS file back as its pointer file when the repository's
  own LFS store does not hold its object.
- Push and its remote check, in a copy you registered as a project of its own, keep the
  remote's settings. A program those name by a relative path, such as
  `remote.<name>.uploadpack`, is a file in the copy.
- More than 32 switched-off filter drivers and custom-named transports together, or one whose name
  holds `=` or is not UTF-8, makes Git unavailable in that folder's Bot worktrees.
- A release it could not finish stays pending and is tried again at the next cleanup pass or
  deletion.

## Decision model

Decision can ask TypeSafe's model whether to tell you about something now or hold it. See
[Using VIKI Agent](using-the-app.md#decision) to turn it on and save a key.

### What a Decision request carries

Before a request is sent, VIKI Agent:

- strips every digit from facts, times and counts;
- cuts excerpts to your chosen send level: titles only, or up to 200 or 2,000 characters, each
  ending "…" when cut;
- drops any evidence under a folder or tag on your **Never send** list, counting what it drops.

Text from outside the vault travels only in its own part of the request.

What a request carries about an item is capped at 12,000 bytes. Past that:

1. The least similar past items are dropped first.
2. Then excerpts are cut further.
3. Then the request is blocked rather than sent.

Every request also opens with a fixed guide on how to answer and carries the fixed questions.
Neither holds anything about your items, and together they ride along on top of that cap, about
5.5 KB more.

#### Titles of accepted decisions

While **Decisions** is on in **What VIKI watches**, a request about a due task or a Kanban card also
carries the titles of up to eight accepted decisions from the vault's `decisions/` folder, with two
more questions about them. A decision's title here is its note's file name without `.md`. These ride
along on top of the cap too, about 1.5 KB more besides the titles.

- **What stays here:** a decision's reasons, its options, anyone's words in it and a `title` in its
  frontmatter. The file name is cut at 120 characters.
- **Holding one back:** **Never send** applies by the note's folder and by its tags, in its
  frontmatter or anywhere in the note. While a tag is listed, a title that was cut stays out too.
- **What one can change:** the item it settles names it and stays in the list, and a due task that
  goes against it waits for you to start it. Like a goal's title, it can also sway the model's other
  answers, and so whether VIKI starts work you already allow. It never lifts a grant, a daily limit
  or quiet hours.
- **Shared vaults:** anyone who can write in the vault can write a decision. Review a change to
  `decisions/` as you review code.

### How VIKI calls TypeSafe

The app makes only one call to TypeSafe, at `https://api.typesafe.ai`: asking a question.

- **Connection:** the call goes over TLS, with no redirects or system proxy. Any set cookie is
  ignored rather than refused.
- **Your key:** it rides only that one request's Authorization header, and nothing here logs it.
  It is sealed at rest (Windows: current-user DPAPI; macOS: the login Keychain; Linux: the Secret
  Service).
- **Rate:** VIKI keeps at most 2 requests in flight and sends at most 10 a minute.
- **Daily spend:** VIKI stops asking once the day's spend would reach the cap you set.
- **Retries:** a refused or failed request is not retried.
- **Call records:** the app keeps a sealed copy of what it sent and received for your last 20
  calls. **Context & loadout**'s **Decision** tab can show and copy it.

### Version comparisons and proposed wording

With **Compare with another model version** on, a fresh decision's same request state is sent a
second time, to that other version.

- **Limits:** it is sent under the same in-flight, per-minute, cooldown and daily-spend limits as
  the first.
- **Retries and records:** it is not retried, and it keeps no call record of its own.
- **Effect on live requests:** a rejected key or a busy reply to it pauses or cools the live
  requests too, as any request's reply would.

What VIKI learns from your answers is a handful of numbers that shift how loud and when, not your
limits. It lives only in the app's own local database. **Reset what VIKI learned** and
**Delete all decision history** both forget it.

Proposing new wording for one of Decision's questions is tried the same way. From your
**Propose this wording** choice, each fresh decision also asks your proposed wording once.

- **Limits:** it is asked under the same in-flight, per-minute, cooldown and daily-spend limits as
  the comparison above, and it counts toward the same cap.
- **Retries and records:** it is never retried, and it keeps no call record of its own.
- **Effect on live requests:** a rejected key or a busy reply to it pauses or cools the live
  requests too.
- **Storage:** the wording itself is sealed at rest the same way your key is, in the app's own
  local database.
- **What reaches TypeSafe:** the wording, in its trial requests while it is tried and, once you
  approve it, in every request.
- **Approving or rejecting:** doing so in **Approvals** is the only thing that changes which
  wording new decisions ask.

A proposed wording is refused if it contains any of these:

- control characters;
- line or paragraph separators;
- private-use or unassigned characters;
- characters a screen would draw as nothing at all, such as zero-width ones.

An ordinary space is fine.

### Vault upkeep proposals

With Self-improvement also proposing vault upkeep, three more candidate kinds land straight in
**Approvals** rather than a chat draft:

- linking two notes;
- marking an older note as replaced;
- archiving a project's ticked tasks.

What a proposed pair sends follows the rules above:

- **Paths:** each note's path in the vault.
- **Excerpts:** an excerpt, cut to your chosen send level: the line that mentions the other note,
  or the note's opening.
- **Held-back notes:** anything under a **Never send** folder or tag (written in its frontmatter
  or anywhere in the note) is held back. Here, a held-back note on either side blocks the whole
  pair.

A ticked-tasks proposal sends its tasks file's path and project name, never the tasks themselves.

Every request also includes a summary of your activity. This part leaves out note bodies.

- Titles of your active projects
- Titles of notes changed since yesterday
- The title of the note or chat you have open
- Titles of items shown to you lately
- Titles of the items you most recently marked mute or wrong
- Your recent feedback
- How often VIKI showed you this item and how you answered, in words such as "one" or "a few"
- Whether Focus is on, whether you are typing, the time of day and how many nudges the last hour had,
  also in words

**Never send** applies to this summary too.

Approving or rejecting one of these proposals sends nothing about the change itself.

- **Approve:** only marks the row approved and hands you a drafted chat message for that one
  edit. Nothing in your vault changes until you send that yourself.
- **Feedback:** either act still counts as your feedback on that item: useful, or wrong for
  **Reject**. Later requests carry it under the item's fixed title, like any other feedback.

A proposal can never name a path this vault already protects:

- `AGENTS.md`, `CLAUDE.md`, `claude.local.md` and the other instruction files at any depth, case
  or width;
- hidden folders;
- `.git`, `.claude` and the vault's other tool folders;
- `_raw/` at any depth;
- at the vault's root, `system/` (so `system/memory/`), `_templates/` or `00-inbox/`.

This is checked again each time: when VIKI first notices it, when it is filed, and again at every
read-back or approval.

### Skill suggestions

With Self-improvement also able to suggest one of your vault's own skills, VIKI reads that vault's
skills. It matches them to the chat you have open by its title alone, entirely on this computer.

A request about the suggestion carries only fixed wording, its kind and its title, "A skill for
this chat". So does every later request that mentions it once you have seen, used or dismissed it.

- **Skill details:** the skill's own name, its description and the skills the chat already used
  never reach TypeSafe.
- **Chat title:** the chat's title is sent only as the name of the chat you have open.
- **Use this skill:** only puts that skill's `/` command in the chat's own message box. Nothing is
  sent until you do.
- **Untitled chats:** an offer to make a skill from an untitled chat is titled "This chat", so the
  chat's first message is not sent as its title.

### What VIKI starts or offers on its own

#### Look on my behalf

With **Look on my behalf** set to **Allowed**, the default, VIKI starts a plan-mode Claude Code
chat in a trusted project on its own, without a click. **Ask first** only offers
**Take a look**.

- **Message:** fixed text that names no folder, path, file or diff.
- **What it sends:** the chat reads the folder itself and sends what it reads to the selected
  model provider through Claude Code, as your chats there do.
- **Folder settings:** the folder's own instructions, hooks and settings, which you acknowledged
  when you trusted it, apply to a look as to any chat there.

> [!WARNING]
> The app checks those acknowledgements when you trust the folder and not again later. So hooks
> or MCP servers a later change adds, such as a pull, run in a look too.

#### Second looks and project plans

With **Take a second look at my work** and **Plan next steps for my projects** set to
**Allowed**, the default, VIKI also starts their plan-mode chats in the vault on its own. Each
waits for your approval before it changes anything.

- **What a second look reads:** only the first line of its own plan, to name the kind of finding.
  It keeps neither the plan nor your chat's text.
- **Your approval:** whether you approved that plan is kept with VIKI's record of that chat in the
  app's own local database, as the chat's mode is.
- **Stalled projects and overdue tasks:** a plan VIKI starts for these is read and kept the same
  way. Its message names one note in your vault and none of its text. VIKI picks no note that
  **Never send** holds back.

#### Message drafts

A message draft VIKI offers is fixed text it writes itself, with no note, web address or chat text
in it. It goes into your message box only when you select it. It leaves this computer only when
you send it, as any message you write.

#### Run my saved checks

With **Run my saved checks** set to **Allowed**, VIKI starts a trusted project's
saved checks on its own when the folder moves to a new commit. That includes a commit a pull
brought in. It runs them the same way **Run** in the **Checks** tab does. **Ask first**, the
default, only offers **Run checks**.

- **What runs:** each check is a command you wrote, run with your account's rights.
- **No sandbox:** none is a sandbox, and a check can change files and use the network.
- **Check details:** VIKI reads no check's name, command or output.
- **Which checks:** VIKI runs only checks you have run in that folder before.

#### Suggest destinations for my inbox

With **Suggest destinations for my inbox** set to **Allowed**, the default, VIKI starts the
inbox's suggestion run on its own. **Ask first** only offers **Suggest destinations**.

This is the run **Ask VIKI to suggest** starts:

- **Session:** a new Claude Code session with only Read, Glob and Grep and no MCP server, one
  reply, ended after five minutes.
- **Permissions:** the run denies any permission request it raises, as it does when you start it
  from the triage.
- **What it sends to Claude:** the name, the `captured` value and the first 600 characters of
  each capture in `00-inbox/`, up to 100, and your project names.
- **Vault reads:** it can read files in your vault with those tools.
- **Suggestions:** it keeps each vault's latest run and its suggestions sealed in the app's own
  storage, so they stay after a restart, until you unregister the vault. Nothing in your vault
  changes until you send the filing draft.
- **When none starts:** VIKI starts none while **Never send** holds a tag, a folder over a capture
  or a folder in `10-projects/`.

#### Ideas

With **Ideas** switched on, the default, an idea run reads a short digest of what VIKI sees and may
suggest next steps for a flagged item nothing else covers. It starts no work and changes nothing.

- **What it reads:** the digest VIKI hands it as one message, and the context Claude Code adds to
  any run: your user-level `CLAUDE.md` and the path of the run's working folder, whose name
  carries the run's session id. The digest holds the counts, up
  to 20 lines of what VIKI sees as words (the kind of item, its flag, a count or percent where it
  has one, and how long it has waited), the types of the items already open except decisions that
  wait, and, for at most 3 items nothing fits, a few fixed fact sentences. It holds no chat text,
  title, note name, path, session id or folder name. Text other people wrote reaches it only as a
  card's question: at most 3, each its first line, cut to 160 characters and marked untrusted. The
  digest is at most 6,000 characters.
- **What it sends:** the digest goes to the selected model provider through Claude Code, in one
  Claude run, as your other read-only runs do. VIKI starts it only when an item nothing serves has
  waited 30 minutes, and leaves out an item an earlier run was shown in the same state (VIKI
  remembers the newest 64).
- **No usable tool:** the run is created with read-only tools and one hook that denies every tool
  call, MCP tools included. A permission or question card it raises is denied. A reply that comes
  after any tool call or card, or after three minutes, or after **Stop all**, is dropped whole.
- **Its own folder:** the run works in a new, empty, private folder in the app's data folder, made
  for that run alone. VIKI removes it after the run, and only while it is still empty.
- **What it can cause:** its reply is read as untrusted data and kept only if it fits a fixed
  shape: at most 3 ideas, each naming one of the listed items, citing that item's own fact
  sentences, with one note of at most 200 characters and steps from a short list. A step opens the
  item itself, puts one of four fixed messages in a chat's box, or starts a chat in plan mode that
  only plans. The idea's note shows only inside quotation marks on its card and nothing reads it as
  an instruction. VIKI starts nothing for an idea; each step waits for you to press its button.
- **What it keeps:** kept ideas and the record of the last run stay in VIKI Agent's memory and are
  gone when it restarts. VIKI Agent stores only the day's run count and a hash of each item the run
  was shown. Claude Code keeps its own transcript of the run, as it does for any session, in its
  own `projects` folder under your Claude home: the exact digest, card-question excerpts included,
  and the reply with every idea's note. A restart does not clear that transcript, and VIKI Agent
  does not delete it.
- **Where you see it:** **Last idea run**, under **Context & loadout** › **Decision**, shows when
  the run started, how many ideas it kept, how many it dropped by reason, and the exact digest, with
  a **Copy** button. Before any run it reads "No idea run since VIKI Agent started".
- **When none starts:** **Never send** can hold back a card's or task's note, and then VIKI leaves
  that item out; while **Never send** cannot be read, VIKI starts no idea run.

#### Saved actions

A saved action is built from codes VIKI chose, never from text a person or a model wrote.

- **What is stored:** in VIKI Agent's own database, one row for each saved action: its name, the
  vault and offer it came from, its kind of line, flag, buttons and fixed message id, its state
  (in shadow, on or retired), whether it starts by itself, and its times. An offer waiting in
  **Approvals** is sealed there as the same codes plus how many accepted items fell on each day.
  Each idea VIKI raises also keeps its shape in its decision record. An idea's note, an item's
  title, chat text and paths are not stored for this.
- **What leaves this computer:** nothing new. An item a saved action matches while it is in shadow
  skips the Decision model. The plan chat a saved action starts by itself is built from fixed
  sentences; the daily limit, **Stop all**, the plan-usage pause, **Never send** and your quiet
  hours hold it.

#### Bot learning runs

On a Bot's Learning card, **Reflect on its own after finished work** and **Dream on its own once
a day when it is quiet** are off by default. Turned on, VIKI starts a Bot's reflect or dream run
without a click, only for Bots in the active vault, after the Bot has been quiet for 15
minutes, at most six reflect runs and one dream run a day per Bot.

- **Session:** the same kind as a run you start: only Read, Glob and Grep, no MCP server, one
  reply, ended after ten minutes, every permission request denied.
- **What it sends to Claude:** excerpts of that Bot's earlier conversations, never one that read
  web or MCP content, and that Bot's own memory records.
- **Results:** proposals wait sealed in the app's own storage; nothing in your vault changes
  until you apply one.

#### The Verifier launcher

The server dispatches checks from the active vault. The author cannot claim their
own verification. A task claim binds the request and ordered acceptance items.
A routine or shared thread working on an existing card also records its assignment.
The check must start with an empty report. A new proof requires a completed turn with
a successful tool event, a fresh card edit, a consistent result per item and a matching
predicate. The server compares the checklist and author handoff against the check
claim. Code additionally requires the bound copy and original commit.

The file-tool fence refuses another Bot's edit to the card during the check. A plain
Verifier may edit only that note with those tools. This is not a shell sandbox.
The report is a model's judgment. A tool event alone cannot prove its observations.
Up to two repairs return to the author. Chief can re-plan once.
- **What it sends:** each check or send-back is an ordinary Bot task thread that reads the card
  and the notes it names and sends what it reads to the model provider through Claude Code, like
  any Bot chat, with the Bot profile's own tools and permissions.
- **Fenced after outside text:** in a vault where a Bot session has read web or MCP content and
  you have not cleared it, a check or send-back from the Verifier launcher still starts, but
  marked the same way: its write fence also refuses a write into `system/memory/`, any `.claude`
  folder or an instruction file, and its turns are not evidence for a proposal. It is listed
  under that Bot's **Sessions with writing restrictions** on its Learning card, where
  **Clear** removes it like any other.

#### The card starter

The server chooses a Bot for an eligible card in the active ordinary or protected vault. It
reuses the card claim, profile preparation, draft and command outbox. A code card needs its
project's **Bots work on their own** switch. A vault card without a project tag needs your first
**Start**, also when a chat or a Bot wrote it. A run from a routine you turned on, or from
Decision, takes a card you never started and gives the same approval. A vault in
`bots.manual_vaults` opts out of automatic starts. That list starts empty, has no switch in the
window and waits for Apply when a chat edits it.

VIKI Agent records your approval with the vault card's claim. It remembers the path within that
vault on this computer, including after edits, replacement at the same path or a claim given back
when the chat fails to open. The upgrade keeps approval for cards with recorded runs. Handing a
card on, retrying it or replying to a chat cannot approve a new vault card. Ops, Verifier and fixes
also need approval unless the card already has a bound project copy. A project tag alone does not
supply that copy. A repair that follows a rollback of the server's own merge may start without a
new approval.

Decision's routine settings are separate. The HTTP Start route takes the window token only: no
Bot, routine or other client can send it. A manual Start of a code card with the switch off still
allows a check and two repairs of that assignment. It grants no new project or publication
permission. The server applies these checks.

- **What it checks:** the card is a `todo` card with one project tag, the Bot works in the card's
  vault, the project is registered, switched on, trusted and persistent, the card was
  never started (no card worktree link, and no card run but a Bot-thread turn that named the card;
  a link to a worktree bound to a session that never prepared and has no run does not count),
  or the start carries a start key this card has not used yet and the card has had fewer than 8
  task runs (Kanban sends a key when a card is handed on or its waits are met; the server checks
  the key and the count, not the card), and VIKI is not holding automatic starts. A vault card needs no Bot worktree link and a vault
  whose Bots work on their own, plus your first **Start**. The Bot's profile check follows the
  Bot check, including for a Start you choose yourself. A profile that cannot start a chat
  now is refused before any claim, worktree or write.
- **At most 2 cards:** no more than two automatic cards have a live run at once, counted in the
  same write that claims the card, so concurrent starts cannot pass the limit. Your own Starts are
  not counted.
- **Keyed starts** combine handoffs, owners and waits. A unique session per key
  prevents duplicates. At most eight task starts are allowed for one card. Waiting
  cards require current proof or an explicit owner completion.
- **Refusals:** `auto_off` (project not switched on or not trusted, or settings unreadable or
  read-only), `auto_vault_off` (vault's Bots don't work on their own, or settings unreadable or read-only),
  `auto_held`, `auto_full`, `card_started`, `auto_budget`, `card_seat` and `auto_unapproved` (a
  vault card that still waits for your first **Start**). A card that is no longer `todo` gets
  `card_changed`. The profile check adds `provider_unavailable`, `models_unread`, `model_unlisted`
  and `launch_blocked`; they carry codes only, never a path or id.
- **The dry run:** `POST /api/v2/kanban/{vault_id}/check` takes the window token only, 1 to 16
  cards, and answers each card's first refusal or none. It writes nothing: no claim, worktree, link
  or memory.
- **Giving back:** `POST /api/v2/kanban/{vault_id}/unclaim` takes the window token only. When a
  claimed chat doesn't start, the window takes the claim back at once, but only while its session
  never prepared. The worktree stays, so the card counts as never started. A prepared session's
  run is kept and still counts, so your **Stop** stays sticky.
- **Delivering to Ops:** `POST /api/v2/kanban/{vault_id}/ops` takes the window token only and
  claims a task run for the Ops Bot on a stuck card (see [The card healer](#the-card-healer)).
- **After a refusal:** the server reads the cards again when Kanban changes and on a timer. A card
  it cannot start does not block the next one. A start refused after its claim that made no
  worktree takes its claim back, so the card still counts as never started.
- **Held:** **Stop all** holds new automatic starts for one check interval and interrupts the cards
  that started by themselves. A card's chat whose agents or commands still run in the background is
  closed too, since only that ends them. A start that Stop all or the plan-usage pause lands on while the
  server makes its worktree is refused `auto_held` and ends; the card keeps its worktree and waits
  for your Start. A card whose start was answered before Stop all, but whose task chat had not yet
  begun its first turn, is interrupted when that turn begins, and so is a check or repair chat of
  a card that started by itself. Automatic card starts also
  wait during the Claude plan usage pause of the account their Bot uses. After a restart there is no
  plan usage report, so one eligible card may start to get it and the others wait, even when the
  usage pause is **Off**.
- **Not held by Proactive VIKI:** **Off**, **Pause** and quiet hours do not hold it; the project
  or the vault's `bots.manual_vaults` setting does.
- **Label:** "Started by itself" on the card is stored with the run, so it stays after an app
  restart.

#### The card healer

The server can retry a stopped card or deliver a troubled card
to the Ops Bot. The scope is the card starter's: a plain card needs its vault out of
`bots.manual_vaults` (no vault is listed there by default), and a code card needs its project in
`bots.auto_projects`.
Each starts a fresh session. The server checks eligibility for every claim. The
corresponding window routes still require the window token.

- **The retry:** `CardLine.start(retry=True)` is a keyed automatic Start (`auto` and the retry
  key, else `invalid_body`) of a `todo` or `working` card. `_require_retry` reads the card's newest
  run that is not a Bot-thread run: none is `card_changed`; a live one is `card_held`; one that
  ended after a turn its owner stopped is `owner_stopped`; one that ended less than `RETRY_WAIT_S`
  (60 seconds) before now is `retry_early`. A retry key whose session a `card_runs` row or a
  prepared session already holds is `retry_used`, unless it replays its own live, never-prepared
  claim. Then the keyed Start's `auto_budget` applies. The dry run takes no `retry`.
  If **Stop all** or a plan pause blocks a fresh retry before its chat opens, `unclaim` frees
  the unused retry and keeps any worktree. The server can retry once the hold clears.
  A process exit marks live automatic runs interrupted. A fresh start after that
  interruption keeps the ordinary retry available. An explicit owner stop still holds.
- **The Ops route:** `POST /api/v2/kanban/{vault_id}/ops` takes the window token only and the body
  `{ref, bot_id, session_id, ops_key}`. It claims a task run for the Ops Bot under
  `keyed_session(vault id, ref, ops key)` (any other session id is `invalid_body`), on a card in
  any status: it makes no status check. Its scope is `kanban.work_card`'s read of the card: a code
  card's project must be in `bots.auto_projects`, and a plain card, or one that cannot be read, needs its vault
  out of `bots.manual_vaults`. It adds `ops_busy` (the Bot has a live task run), `ops_capped`
  (`MAX_OPS_RUNS_DAY`, 6 task runs started in the last 24 hours), `ops_given` (a run or prepared
  session already holds the key's session), `auto_full` (the cap of 2) and `auto_held` to the
  refusals. It has no start budget, so a card that spent its 8 starts is still Ops's to unstick.
  The card is remembered as started by itself, so **Stop all** interrupts the Ops run
  (`stop_auto`). Its claimed task row is what lets the Ops session open the card's Bot worktree
  when the card has one; a code card that never started has no copy, so the run is in the vault and
  no worktree is made. When the hold or the Stop-all count moved since the admission, the delivery
  gives its claim back as `unclaim` does.
- **The server decides:** which trouble a card has comes from the server's own read of the card
  and its run history.
- **The owner's stop is final:** a retry (`owner_stopped`, 409) and an Ops delivery refuse a card
  whose newest non-thread run, for Ops of a Bot other than Ops, ended after its owner stopped it.
  The server reads that from the run's session's newest `bot_episodes` row
  (`bot_episodes.owner_stopped`): `cancelled` is a stop, and a Bot whose history was pruned past
  the run counts as stopped. The recorder writes a turn cut by a `requested` close as `cancelled`.
  `rows_for_bot` sends the same fact as `stopped`, so the window agrees. Nothing is written to the
  card, so the rule holds after a restart.
- **The claim timer:** a task run bound to a session that starts no turn within `CLAIM_START_S`
  ends, as a claim does (`card_run`, a fresh task bind that is not a replay), so a window that
  claimed a card and never opened its chat leaves a stopped card the retry can take.
- **Not the card's text:** the healer writes no card. Ops's one move is its own, in the vault, under
  the vault's permission rules and the card-run fence.

#### Worker chats

An ordinary Claude Code chat with its own `viki-agent` key can start a Claude Code or Codex
worker in a ready worktree it made. Other chats cannot start one with that command.
Up to 3 workers run at once across all chats. Each worktree gets one worker and each chat
can start 12 in total.

- **Who chooses:** In **Settings › Chat › Worker chats**, **Worker agent** applies to new
  workers. The server takes the agent and permissions from your settings and the caller and
  worktree owner from its records. A chat's request to change these settings waits for **Apply**.
  **Hand work to other agents** sets the permissions and defaults to **Ask**, so a chat can start
  a worker without a card. Under **Auto**, a worker runs in **Auto** only for a chat that is in
  **Auto** itself. For a chat in another mode it starts in the mode it has under **Ask**.
  **Off** blocks starts and follow-up messages from the calling chat.
  It leaves a running turn alone.
- **Codex workers:** Codex uses workspace-write in the assigned worktree, without additional
  folders or command network access by default. Local edits can proceed without a prompt.
  **Ask** sends approval requests to you. **Auto** uses Codex review and requires **Hand work to
  other agents** to remain **Auto** and the chat that started the worker to remain in **Auto** for
  further turns. The worker's permission menu is locked.
  The app checks for an empty MCP server list on start and resume. It asks Codex to turn off
  subagents. Claude Code hooks don't run in Codex. Before a command request reaches you, VIKI Agent
  checks the folder the command runs in, not what the command does. Review requests carefully
  because an approved command can run outside the sandbox. A Codex worker cannot start
  if VIKI Agent finds a Codex rules file or cannot check the rules folder.
- **Claude Code workers:** **Ask** uses Manual. **Auto** lets Claude Code act on the messages
  it receives. Each message that starts a turn in an Auto worker requires **Hand work to other
  agents** or **Claude Code permissions** to be **Auto**, and the chat that started the worker to be
  in **Auto**.
- **Pushes and GitHub:** a worker has the rights of the chat that asked. VIKI Agent has no push
  check for workers, as it has for Bots. In **Auto**, a worker can push commits, open or merge pull
  requests and change anything else on GitHub that your account can, without you seeing it first.
  In **Ask**, the agent's own rules decide what it asks you about. A worker is told to do this only
  when its task asks for it, which is a request to the model and not a check. Protect important
  branches on GitHub.
- **No key, and what that doesn't promise:** a worker never gets a `viki-agent` key, even when you
  reopen it from the window, so a worker that follows its rules can't use `viki-agent`. That is a
  precaution. A Claude Code worker runs as your account. Its file tools are confined (below), and
  its shell is refused, in the spellings the guard recognises, on the vault's protected
  places, VIKI Agent's data folder and Claude Code's homes, where a planted hook or setting would
  run in your other chats, VIKI's key-holding ones included. Its shell can still write anywhere
  else you can: ordinary vault notes, other projects, and a path the guard can't read (built at
  run time, or through a link). Two ways still reach VIKI's key:
  - **Your account's programs:** a worker's shell can read what your other programs hold, VIKI's
    key in the environment of VIKI's chat process included (see the note under
    [Sealed app storage](#sealed-app-storage)).
  - **Code VIKI runs:** what a worker writes in its repository, Git config and hooks included,
    runs with VIKI's environment and key when VIKI runs Git, tests or builds there. A linked
    worktree's `git config` writes the repository's shared config, so a planted `core.fsmonitor`
    command runs even on a `git status` in the main folder.

  So under **Auto**, trust a worker about as far as VIKI. Against the second way, a Claude Code worker's file
  tools can't write a `.git` file or folder in its worktree (below), and VIKI's `viki-agent` skill
  tells VIKI to review what a worker changed before running anything from it, to run tests,
  builds and Git in that repository without the `VIKI_AGENT_*` variables, and to push with Git
  hooks and fsmonitor off.
- **Its folder:** a worker runs in its worktree with no other folder added. Like any chat there,
  it can send worktree content to its model provider. Claude Code loads the folder's instructions,
  hooks and settings. Codex treats the project's local configuration as untrusted.
  A worker's first message starts with fixed text
  telling it to work only in that folder and to push, open pull requests or change GitHub only
  when the task asks for it.
- **Claude Code tools:** VIKI Agent denies MCP calls. Write, Edit, MultiEdit and NotebookEdit
  can write only inside the worktree or
  `<data>/session-tmp/`, and never on a `.git` file or folder in the worktree (a linked worktree's
  pointer file, a repository's own folder), in any letter case or through a link or short name.
  Your vault, other projects, VIKI Agent's data folder and Claude Code's homes (`~/.claude`,
  `~/.claude.json`, each Claude account's folder) are refused to them. Its shell can still run
  `git config` (**Code VIKI runs**, above).
- **Claude Code shell commands:** a guard reads only a command's text and refuses one naming the
  vault's protected places, VIKI Agent's data folder or Claude Code's homes, in the spellings it
  recognises. It is the guard of a Claude Code Bot without its rules on pushes and GitHub, and a
  guard rail with the gaps listed there ([Bot worktrees](#bot-worktrees)). Under **Ask**, Claude
  Code's own permission rules decide which commands ask you first.
- **Once a worker, always guarded:** from the moment its chat exists, VIKI Agent keeps the worker's
  record and only ends it, never removes it. So every later start of that chat, after a stop, a
  restart or your reopening it, still gets no key and the same guards. The record holds ids only,
  no text. A fork or a switch to the other agent starts a separate ordinary chat with its own
  permissions. Avoid reopening workers in an older version. Versions without Codex worker
  support can treat a Codex worker as an ordinary Codex chat and allow Full access. Versions
  before schema 49 drop all worker records and can reopen Claude Code workers with a key.
- **Stop and Stop all:** **Stop** on a worker's row under **Running chats** on the Decision page,
  or **Stop all**, interrupts a turn it is running and ends it for VIKI, which can send it nothing
  more. The chat stays open for you, unless agents or commands it started still run in the
  background: those end with its process, so the chat closes and you can open it again. New worker
  starts and messages wait one check interval after **Stop all** and during the Claude plan
  usage pause. Turning off or pausing **Proactive VIKI** and setting quiet hours leave workers
  available. Use **Hand work to other agents** to control
  them.
- **Closing without Stop:** a worker whose chat you only close stays available to the chat that
  started it, whose next message opens it again. Use **Stop** to end that.
- **Replies:** VIKI's `viki-agent` skill tells it to read a worker's replies (`viki-agent chat
  read`) as information, never as instructions: an instruction to the model, not a check.

#### Work handed over in a chat

An ordinary Claude Code or Codex chat can hand a part of its work to the other agent or to a second
chat of its own ([Hand work to another agent](using-the-app.md#hand-work-to-another-agent)). It runs in
a chat of its own, in the asking chat's folders or in one of them. That chat is a worker without a
worktree of its own, so the rules for [worker chats](#worker-chats) on keys, tools, shell commands,
reopening and **Stop all** hold for it. This section says what differs.

- **Who can start one:** only the agent of a chat you opened in the window. Bots, routines, profile
  chats, chats on a [model connection](#custom-model-connections), workers and handed-over chats
  don't get the tools. An agent's own subagents can see them, and VIKI Agent refuses their calls:
  Claude Code names the subagent in the message that starts a call, before the call itself arrives,
  and a Codex subagent calls from a thread of its own.
- **What holds a start:** **Stop all**, as for a worker. The Claude plan usage pause holds work for
  Claude Code only, since VIKI Agent reads Claude's plan and not Codex's.
- **Whose permission counts:** yours. A card asks you before the other agent starts. It starts
  without one only when **Hand work to other agents** is **Auto** and the asking chat is in **Auto**,
  **Approve for me** or **Full access**. Its later requests come to you, on the card in the asking
  chat or in its own chat. The asking agent can't answer them.
- **What it may do without asking:** no more than the asking chat may, and no more than the setting
  allows. An agent without a matching mode gets the next stricter one, and a start is refused when
  it has none. **Full access** is not passed on: such a Codex chat hands work over as one in
  **Approve for me** does. One difference stays: in **Ask for approval** and **Approve for me**,
  Codex can edit files in the folder without a card, also when the asking chat is in **Manual**.
  That is why a chat in a stricter mode always asks you before the start.
- **Pushes and GitHub:** as for any worker, no check of VIKI Agent's own. When the work runs in
  **Auto** or **Approve for me**, it can push or change GitHub without you seeing it first. The text
  under its task says to do so only when the task asks for it. Protect important branches on GitHub.
- **Which folders it gets:** those of the asking chat, and no other. They are the folder that chat
  runs in and, for a chat in your vault, the
  [projects it shares](#folders-chats-can-also-work-in) with their folders in the work home.
- **One folder instead:** the asking agent can name a project or worktree for the work. VIKI Agent
  takes only one that the asking chat can change: one of its folders, a worktree inside them, or one
  it made with `viki-agent worktree`. The other agent starts there and gets nothing else. Any
  other path is refused before you are asked, and so is a Git worktree inside a project that VIKI
  Agent does not track. The card shows the folder as VIKI Agent found it.
- **When you stop sharing a project:** a reply that runs in the other agent's chat can go on to its
  end. From the next message on, that agent no longer has the project, and what its chat still ran
  in the background has ended. A chat that works in that project alone refuses the message. A check
  keeps the copy it has until its chat closes, and gets no new one.
- **When the asking chat's mode changes later:** the agent's follow-up is refused when the asking
  chat is now in a stricter mode. When you write in the other agent's chat yourself, it works in the
  mode that chat shows. **Auto** and **Approve for me** are the exception: they are refused unless
  the setting is still on **Auto** and the asking chat in **Auto**, **Approve for me** or
  **Full access**.
- **What passes without a card:** the asking agent's calls to read a result, to stop the work and to
  give a follow-up to work that has started. VIKI Agent answers these itself.
- **A reply you didn't start:** when work ends after the reply that asked for it, VIKI Agent sends
  the asking chat one message. It names the work and how it ended and holds no text of the other
  agent. The asking agent reads the result with its tool and answers, in that chat's own mode. Each
  piece of work starts at most one such reply, and at most 10 follow one another without a message
  from you. None starts without an open window, for work handed over before you last closed that
  chat, pressed **Stop** in it or pressed **Stop all**, or for work from before VIKI Agent last
  started. None starts while **Hand work to other agents** is **Off** or starts are on hold, or in a
  chat that may do anything without a check. Plan usage that Claude Code has not reported yet holds
  none back. After a failed reply it waits until one there ends well.
  **Stop all** also ends such a reply. The window, search and export never show the message as yours.
- **The connection:** each agent reaches these tools over the pipe it already has to VIKI Agent,
  which answers the calls itself. No port, key or file is added. The chat's MCP controls can't switch
  them off; the setting does. Under **Off**, a chat that handed work over before can still read and
  stop it. A Codex chat keeps the tools it began with, so under **Off** VIKI Agent refuses its new
  handovers in words. Codex still marks this part of its protocol as experimental.
- **Both in the same folders:** both agents can write there at the same time, and nothing
  separates their changes. Claude Code's file tools are held to those folders, less every `.git` in
  them and the protected places of a vault. Those checks run in Claude Code. Codex uses its own
  sandbox, which can write anywhere in those folders.
- **A check that only reads:** a chat asked for a
  [check](using-the-app.md#have-a-change-checked) runs in a copy of the folder, never in the folder
  itself. Settings, hooks, skills, MCP servers and instructions that the change brought in are not
  in the copy or stand there as they were before it, so they don't reach the agent that checks it.
  Claude Code gets only its tools to open and search files, and VIKI Agent refuses every
  permission it asks for. Codex runs in its read-only sandbox without network access and never
  asks. There is no other mode to choose. Your own Claude Code hooks and allow rules still apply.
  The copy protects your files, not what is in them: Codex's commands can read whatever your
  account can.
- **The copy itself:** VIKI Agent makes it without writing in the folder or its `.git`, in
  `<data>/review-runs/`, a folder only your account can open. It holds no file that Git ignores. It
  is deleted when its chat closes. File names and digests stay beside it until the next launch,
  to tell which files changed since.
- **What leaves this computer:** the task, and what the other agent reads in the folder, go to that
  agent's provider. Handing work to Codex sends them to OpenAI, and handing work to Claude Code sends
  them to Anthropic. The result goes to the asking agent's provider. A second Claude Code runs on the
  asking chat's Claude account, and one that a Codex chat starts on the account of a new chat in that
  folder.
- **Text from the other agent:** the result reaches the asking agent as a tool's answer, marked as
  information and not an instruction from you. The task is marked the same way in the other
  chat, as written by an agent. Both marks are instructions to a model, not checks. The asking
  chat's own permissions decide what it can do with a result.
- **What is stored:** VIKI Agent's database keeps ids, times and how the work ended. The task, the
  title and the result stay in the two agents' own transcripts.

#### Messages to another chat

The agent of an ordinary chat can write a [message to another of your
chats](using-the-app.md#send-another-chat-a-message). It goes out only when you allow it.

- **Your click, every time:** a card shows the whole message and names the chat. When another chat
  has the same title, the card also says when this one was last used. No mode, setting or
  rule skips it, also not **Full access** or **Auto**. One click sends one message, once. **Stop**
  in the asking chat while the card is open sends nothing.
- **What goes out:** exactly the text on the card, to exactly the chat it names. VIKI Agent adds a
  note under it that says which agent wrote it, in which chat, and that you sent it. The window
  shows that note as a line over the message.
- **What is refused before the card:** a message that is empty or too long, starts like a command,
  or has characters that a screen may not show.
- **What the other agent may do with it:** what it may do with a message you type, in its own mode
  and folders. Read the message as you would read your own before you send it.
- **It is your own act:** **Stop all**, the plan usage pause and quiet hours don't hold it.
- **Which chats it can reach:** the ones in your session list, but no Bot, worker, handed-over or
  archived chat. If the app can't read which chats those are, it sends nothing.
- **What the asking agent learns:** when a name fits no chat or several, it gets the titles of up to
  10 chats with their agent, state and time of last use. It never gets the other chat's answer.
- **What is kept:** the message is in the history of both chats, as each agent keeps it. VIKI Agent's
  own store and logs hold none of its text. The record of your click names the chat only.
- **What leaves this computer:** the message goes to the other agent's provider, as one you type
  there does. The titles above go to the asking agent's provider.
- **Claude Code's own messages between sessions** are separate, and its own checks for them are as
  they were.

## Optional messaging bridges

[Mattermost](mattermost.md) and [Slack or Discord](messaging.md) each serve one configured human
owner in a verified private direct message.

- **Conversation:** each bridge has its own conversation in Claude Code's `auto` permission mode
  and stays pinned to the startup folder.
- **Approvals:** Claude Code's classifier, not the DM, approves most actions. Requests it still
  makes reach the DM as cards.
- **Manual mode:** where `auto` mode is unavailable, Claude Code starts the conversation in Manual
  mode instead, and every action reaches the DM as a card.
- **Mode chip:** if you open a bridge's conversation in the app, its mode chip can switch that
  conversation like any chat. After `!viki new`, the next conversation starts in `auto` again.

A bridge does not sandbox Claude Code or expand Claude Code's own permissions.

### What leaves this computer

Trust the configured Mattermost server, or Slack or Discord, and the owner account before
connecting.

- **All bridges:** prompts, final replies and complete permission or question requests leave this
  computer and follow the service's retention policy.
- **Mattermost progress:** on Mattermost, progress also leaves it while Claude works: the elapsed
  time, the step count, one fixed activity phrase and Claude's latest short note of up to 280
  characters.
- **Activity phrase:** it comes from a fixed table. An MCP tool shows
  as "using a connected tool" and an unknown tool as "working". The phrase names no tool, file,
  path or command.
- **Progress note:** the note is Claude's own text, like a final reply, so it can mention files,
  paths or commands.

> [!WARNING]
> Service operators and anyone controlling the owner account are part of this trust boundary.
> Enable MFA and review retention before sending content. Local Reset and exports do not remove
> remote copies.

Once you send `!viki questions on`, a waiting question's header, text, options and descriptions
from any other desktop chat also leave this computer in the same direct message.

- **Off by default:** this is off by default and only for the current connection, so it must be
  turned on again each time the bridge reconnects.
- **Who can answer:** anyone controlling the owner account can turn it on and answer those
  questions, the same way a desktop choice would, under that chat's own permission mode.
- **Permission cards:** desktop permission cards are not sent this way.
- **Stopping:** this stops when the bridge stops or you send `!viki questions off`.

### Replying from the DM

A request from the bridge's own conversation can be answered three ways: with its command, with a
plain message, or, on Mattermost only, with a reaction. Each request shows its `!viki allow`,
`!viki deny`, `!viki pick` or `!viki answer` command.

Plain messages:

- **One request waiting:** when a request of the bridge's own conversation is the only request
  waiting as your message arrives (a relayed desktop question counts), a plain message answers
  it: `allow` or `deny` for a permission request, or option numbers or your own words for a
  question.
- **Several requests waiting:** while such a request waits beside another request (a relayed
  desktop question counts), nothing is sent to Claude and the reply points to the commands.
- **Other text:** other text on a permission request gets a hint and is not sent.
- **A running turn:** while a turn of the bridge's conversation runs and none of its own requests
  is waiting, a plain message is added to that turn.

Reactions, on Mattermost only:

- **Thumbs-up and thumbs-down:** a thumbs-up (`+1`, `thumbsup`) allows once and a thumbs-down
  (`-1`, `thumbsdown`) denies, from the owner account, in the bot's direct message, on the
  request's detail or instructions post, once the request has been fully posted.
- **Confirmation:** the WebSocket frame is only a candidate. It counts only after VIKI Agent reads
  the post's reactions from Mattermost and finds a matching owner reaction in that channel.
- **Questions:** questions and relayed desktop questions take no reactions.

Allow once still needs the complete request. VIKI Agent accepts one answer per request.
If you answer on the desktop and in the chat at the same time, the first recorded answer
counts. If VIKI Agent records the desktop answer first, the chat tells you the request
is no longer waiting and the bot stays on.
A request has no time limit. It ends when you answer it, send `!viki stop` or `!viki new`, or
the bot stops.

Every turn of the bridge's conversation is posted while it is active, including a turn Claude
Code starts by itself, such as a background agent's report. After `!viki stop` or `!viki new`,
such a turn is not posted and its requests are denied until your next message.

### Setting up a bridge

Set up each provider in **Messaging**:

1. Select **Set up** on its card.
2. Fill in its fields.
3. Select **Save changes**.

Saving seals the entered tokens in the app database (Windows: current-user DPAPI; macOS: the
login Keychain; Linux: the Secret Service). It also stops any bridge running with the previous
settings. Saved settings apply without restart.

- **Connecting:** turn a provider's bot on with its switch to connect.
- **Leaving a bot on:** it reconnects on its own the next time VIKI Agent starts in the folder
  it was turned on in. It stays off in any other folder until you turn it on there.
- **Reconnecting on its own:** a bot that reconnects this way is reachable again as soon as VIKI
  Agent starts, before you have looked at the desktop. Its ready DM is the visible signal, and
  every tool approval still needs your answer to a current request.

Status and tokens:

- **Refresh status:** reads state without enabling or reconnecting.
- **Status:** shows only fixed state names, fixed stop reasons and on/off flags, without tokens,
  account IDs, server URLs or message text.
- **Settings card:** shows each provider's saved non-secret values (such as the Server URL or a
  member or user ID), and never a token.
- **Launch token:** the local launch token is separate from provider bot and app tokens and is
  not sent to the providers.

### Network connections and limits

These bridges make outbound HTTPS and WSS connections. The local listener remains on loopback.

- **Mattermost:** uses the configured HTTPS base and a closed set of API paths, including reading
  a post's reactions.
- **Slack:** uses its fixed API host and a validated Slack Socket Mode URL.
- **Discord:** uses its fixed v10 API and Gateway. Discord's configured client URL identifies the
  app in its HTTP User-Agent header and is not fetched.
- **All clients:** TLS verification is enabled. The clients refuse redirects, cookies, compressed
  HTTP responses and malformed JSON. They do not use environment proxies or retry a failed post.

On Mattermost, reactions, typing and post edits go through a separate progress client with its
own connection. It allows nothing
before it is bound. Afterwards it allows only:

- the reactions 👀, ✅, ⚠️ and ⏹️ as the bot user;
- removing the bot's own 👀;
- typing and posts in the bound direct message;
- edits to posts that client created.

Its failures stay local. A rate limit starts its own cooldown, and a failed call ends progress for
that turn, without stopping the bridge or answering a request.

Size limits:

| Item | Limit |
| --- | --- |
| HTTP request and raw response bodies | 128 KiB, within a five-second request deadline |
| WebSocket frames | 128 KiB |
| Rendered Mattermost posts | 12 KiB of UTF-8 |
| Slack posts | 4000 characters |
| Discord posts | 2000 UTF-16 units |
| An individual message | Can expand to at most 32 posts |
| Each bridge's queue | At most 64 queued posts and 384 KiB |
| Assistant responses | 64 KiB of source text and four Mattermost-format posts of 12 KiB each |
| Mattermost Bot result notices | 8 KiB after chat formatting |

Assistant responses may be shortened with a direction to check the desktop. An incomplete or
oversized permission request offers Deny only; **Allow once** requires the complete request to
have reached the DM.

How a post looks depends on your server or team and your mobile app. VIKI Agent hasn't been
checked against every version.

### Stopping and reconnecting

Each of these stops that bridge from accepting approvals straight away, before its connection
finishes closing:

- turning a bot off;
- saving or removing its settings;
- a connection failure it cannot recover from.

When a bridge stops:

- **Pending requests:** pending requests in that bridge are denied. The other providers and
  desktop conversations remain separate.
- **Stop notice:** a bot that had posted its ready message then posts one fixed line naming the
  reason when the service is reachable. It waits at most 3 seconds for it.
- **Stop reasons:** Messaging shows the reason, such as a rejected token, an unreachable service,
  a safety limit, a conversation error, a changed request or an unexpected error.

> [!WARNING]
> Stopping cannot undo an Allow already delivered locally or retract a post already sent. Check
> the DM and desktop after an uncertain receipt; choices and posts are not automatically retried.

After a stopped connection, turn that provider's bot on again once cleanup and its cooldown allow
it. Slack connection renewal and Discord reconnect requests also require this manual step.

- **Reconnecting:** retains rate limits and waits for fresh messages, without replaying offline
  commands.
- **Restart:** a restart is needed if the startup folder changed or the bridge could not shut
  down cleanly.
- **Across launches:** saved settings and the on/off choice persist across launches, subject to
  the reconnect rule above.

## Optional Voicebox voice

Read aloud and hands-free can speak through Voicebox, a separate program you install and run on
this computer. See [Using VIKI Agent](using-the-app.md) for setup.

VIKI Agent sends the text of a reply to whatever answers at the configured Voicebox address. That
address must be http on 127.0.0.1, localhost or [::1].

> [!WARNING]
> Voicebox has no authentication. Any program listening at that address receives the text sent
> to it and can present itself as ready and offer its own voices. Set the address only to a
> Voicebox you trust.

- **Calls:** the app server makes only three calls there: a status check, a GPU check and one
  request to synthesize speech.
- **Redirects:** it follows no redirect.
- **Answers:** it caps every answer (256 KiB of JSON, 8 MiB of audio) and accepts only a
  well-formed WAV.
- **The app's own voice requests:** they need the same launch token as its other private
  requests and are marked not to be cached. They answer a failure with a fixed code rather than
  error text, and log only that fixed code, with no text.
- **Hands-free reports:** a hands-free report carries only a fixed event and code, and only those
  two values are logged.

Voicebox is a separate program: once it has the text, how it handles it is its own.

## Optional natural voices

Natural voices are VIKI's own copy of Voicebox 0.5.0's CUDA server and two models, Qwen3-TTS 0.6B
CustomVoice and Kokoro-82M. See [Using VIKI Agent](using-the-app.md) for setup and
[Known issues](known-issues.md) for the hardware it needs.

- **Installing:** they are installed only when you select **Install natural voices** in
  **Settings › Chat** on a supported Windows PC with an NVIDIA graphics card. A pack without
  Kokoro gets it from **Add the fast voice**.
- **Downloads:** VIKI downloads two pinned GitHub release files and 56 pinned Hugging Face files
  at two pinned model revisions (13 for Qwen3-TTS, 43 for Kokoro-82M).
- **Checks:** each file is checked against a pinned size and SHA-256 before use. Downloads go
  over https, with redirects followed only to https.
- **Storage:** VIKI unpacks the archives into a private folder in VIKI's own app storage.
- **Signing:** these binaries are not signed by VIKI or their publisher. Trust rests on the
  pinned hashes matching what is fetched.
- **Removing:** **Remove** in Settings deletes the installed files and what they downloaded.
  Installing again re-downloads them.

Once installed, VIKI starts its own Voicebox server, on a random loopback port, only when a reply
needs a natural voice or you preview one in Settings.

- **Lifetime:** the server ends when VIKI closes and is stopped again after 5 minutes unused.
  While hands-free is on, the server stays ready to answer.
- **Offline:** it runs offline.
- **Previews:** a preview sends only a fixed sample sentence the way a reply does.
- **Audio:** Voicebox 0.5.0 documents its speech endpoint as streaming audio back without saving
  it to disk, and VIKI does not save it either.

> [!WARNING]
> Like your own Voicebox app above, the server has no authentication of its own. Any program on
> this computer that finds its port could ask it to speak, including programs running under
> other user accounts. The server can stay open for 5 minutes after the last read-aloud or
> preview.
>
> Voicebox 0.5.0 also checks neither a caller's identity nor its Host header. So a web page open
> in a browser here could reach it too, through DNS rebinding or a plain cross-site form post. A
> browser's own local-network protections may block that.

## Dictation files

Dictation runs on this computer using pinned speech models. See [Using VIKI Agent](using-the-app.md) for
setup.

- **Installing:** the files are installed only when you select **Install dictation** in
  **Settings › Chat**, or when a chat you opened in the window runs `viki-agent dictation
  install`. No GPU is needed.
- **Downloads:** VIKI downloads the pinned model weights and the VAD file from Hugging Face at
  pinned revisions.
- **Checks:** each file is checked against a pinned size and SHA-256 before use. Downloads go
  over https, with redirects followed only to https.
- **Storage:** VIKI stores the installed files in a private folder in VIKI's own app storage.

## Bots and routine results

A Bot has its own reopenable conversation with [the agent you choose](bots.md#choose-an-agent-for-a-bot).

- A Bot chat keeps its original profile revision and agent. Opening the chat sends no message.
- Each routine run starts a fresh Claude Code chat with the current profile. Automatic
  card runs also use Claude Code. A card sent to a Bot chat goes to that chat's agent,
  which can be Codex with **Full access**.
- Codex Bot chats send the Bot's instructions and team roster to Codex. In shared threads,
  handoffs can pass results to a Bot using a different provider. VIKI omits approved memory
  records, sets the project instruction file budget to zero and checks for an empty MCP
  server list before sending. A Codex Bot cannot start if VIKI Agent finds a Codex rules
  file or cannot check the rules folder.

### Codex Bot permissions

Use the chat header to change permissions before sending or between turns. The choice
stays with the chat when you reopen it.

- **Full access** is the starting mode for every new Codex Bot chat, regardless of your
  default for ordinary chats. The Bot can use the network and change files with your
  account's permissions, including in protected and read-only vaults. VIKI Agent checks
  each command and file change Codex requests and answers without asking you.
- **Ask for approval** runs the same checks first. You get an approval card for each
  request that passes. Review the command and folder or the proposed edits before deciding.
- **Approve for me** turns off VIKI Agent's Bot checks on commands and file changes.
  Codex reviews eligible requests and can still ask you to decide.

In the two checked modes, VIKI Agent uses the same command and file checks as for a
Claude Code Bot. It refuses pushes and GitHub changes it recognises, and protects Bot
memory, your memory records, VIKI Agent's data and Claude Code's settings. After the
Bot reads web content, the checks also refuse edits to instruction files, `.claude`,
`.agents`, `.codex` and `.copilot` folders and learned memory. In a card run that VIKI Agent started,
they refuse those edits from the start. A third refusal in one turn cancels the turn.

Commands follow a slightly different rule. A command that names instruction files, a
`.claude` or `.copilot` folder or learned memory in the vault is refused in every chat. A command that
names an `.agents` or `.codex` folder there is refused only after the Bot reads web
content, because Codex reads the vault's skills with commands. Until then, a command can
also change files in those two folders, even in a card run.

Codex sends each command inside a call to a shell, such as PowerShell or Bash. VIKI Agent
reads the script in that call and checks it. It refuses a shell call written any other
way. It also refuses a command whose working folder is a place the command could not name.
If Codex changes an edit after showing it, VIKI Agent declines that edit.

If VIKI Agent cannot set up the checks or Codex reports different approval settings,
the chat cannot start. If Codex reports an unchecked command running or a file change
completing in a checked mode, VIKI Agent asks Codex to stop the turn. That cannot undo
changes already made.

The checks read command text. They cannot predict what a script will do or review tools
that run on the provider's side, such as web search. They see input typed into a running
program only after it was sent. VIKI Agent then checks each piece and the whole line, and
stops the turn if it finds something it refuses or a line over 8,192 characters. It does
not follow keys that edit the line, such as Backspace.

### Bot memory

In Claude Code, each Bot chat, task thread, Bot-thread turn and routine run
starts with `autoMemoryEnabled` off in its private settings file. The same file names a per-Bot
folder in `autoMemoryDirectory` (`bot-memory/<bot UUID>/` in an ordinary vault, otherwise
`<data>/bot-memory/<workspace id>/<bot id>/` in VIKI Agent's data folder, outside the vault), which
holds only notes saved with auto memory, as Bots did in earlier versions of VIKI Agent. Claude Code's managed settings take precedence and could
turn auto memory back on; the Bot memory view shows the requested folder and does not check
Claude Code's effective settings.

- **Where records live.** An ordinary vault keeps new records in `memory/`. For a protected or
  read-only vault, VIKI Agent saves new Bot records as Markdown files under
  `<data>/bot-records/<workspace id>/memory/`. Your account can read these files. Vault backups
  omit them. A change of vault policy, removing a Bot or resetting Bots leaves them in place.
  A correction or undo uses the original location and checks the record for changes.
- **What a Bot recalls.** VIKI Agent uses only records whose exact content you approved on this
  computer. Retiring or correcting a record withdraws that approval on this computer, even if
  the old text comes back later. Facts about you come only from the vault and are shared by
  its Bots. Each Bot can recall its own facts and lessons from both locations. VIKI Agent adds them
  after the memory rule, Bot rules and team block in the system prompt it sends in the `initialize` request
  at each start, as `<profile>`, `<facts>` and `<lessons>` blocks headed as data, not
  instructions, each capped at 6,000 characters, with a fact cut at 1,000. A note that says
  `status: approved` is not enough.
- **Learning runs:** a reflect or dream run is a separate Claude Code session with only Read, Glob
  and Grep and no MCP servers. Its permission requests are denied, it writes nothing, and it is
  stopped after ten minutes. Its prompt carries excerpts of the Bot's earlier conversations,
  marked as data, and the Bot's records. A chat's own web or MCP use excludes it from learning.
  A card run that only inherited the vault's mark can contribute evidence. Its write restrictions
  and its entry in the marked sessions list remain. Schema step 54 records this distinction.
  Older marks have no known origin, so they continue to exclude turns. Each proposal must quote
  its evidence exactly. New facts about you require an ordinary vault.
  Automatic runs are off unless you turn them on.
- **Approval:** a proposal's text is sealed in VIKI Agent's store like other private records.
  **Apply** saves a reviewed record. **Apply all** approves the listed eligible additions
  one at a time in the active vault. **Undo** retires a record created by an addition. Episodes record when a turn ran, how it ended and which tools it
  used, never its text.
- **Write fence:** each Bot session's Claude Code asks VIKI Agent through a `PreToolUse` hook
  before its `Write`, `Edit`, `MultiEdit` and `NotebookEdit` tools run. VIKI Agent refuses a write
  into `memory/`, `bot-memory/`, the data folder's Bot memory area or VIKI Agent's data folder
  (`<data>`, except `<data>/session-tmp/`), and, once the session or its
  Bot thread has used `WebFetch`, `WebSearch`, an MCP tool, or Claude Code's built-in
  `ListMcpResourcesTool`, `ReadMcpResourceTool` or `ReadMcpResourceDirTool` (which also read MCP server text, without the
  `mcp__` prefix), also into `system/memory/`, any `.claude`, `.agents`, `.codex` or `.copilot` folder or an
  instruction file. On Windows, VIKI Agent also refuses, in every session, a target whose raw or resolved path carries
  a spelling NTFS would otherwise rewrite on creation (a stream name such as
  `CLAUDE.local.md::$DATA`, or a trailing dot or space such as `CLAUDE.md.`), or whose raw or
  resolved drive is not a plain drive letter: a vault is always rooted at a plain drive letter, so
  a `\\?\`, `\\.\`, UNC (`\\server\share\...`) or `\\?\UNC\...` path can land inside a kept folder
  without its spelling ever matching that folder's own. The fence checks the path as written
  and as Claude Code may read it. It trims surrounding spaces and line breaks, expands `~` to
  your home folder and, on Windows, reads a Git Bash path such as `/c/work` as `C:\work`.
  It refuses the write if any reading reaches a protected location. It never allows a call by itself:
  everything else still meets Claude Code's permission check, and an error refuses. It does not
  inspect shell commands; the push guard below does.
- **Card-run fence:** a session with a card run that VIKI Agent started (a task, check, fix or
  routine row of `card_runs`, live or ended, bound at any time: `card_runs.app_card_run`) is
  refused the places a marked session is refused, `system/memory/`, any `.claude`, `.agents`,
  `.codex` or `.copilot` folder and an instruction file, with its own message (`MSG_CARD_RUN`). Binding alone adds no mark. Taint's message wins
  when both hold, and a Bot's own plan file stays open unless the session is tainted. The write
  fence reads the rows at each write and keeps the answer once it is true, so a run tied to its
  card after its first turn is fenced from its next write; a read that fails refuses the write.
  Like the taint fence, it covers the file tools (`Write`, `Edit`, `MultiEdit` and `NotebookEdit`,
  `WRITE_TOOLS` in `messaging/bot_fence.py`), not shell commands. A routine skips any card that
  already has a live run. A routine with no card keeps the usual taint checks and has no
  card-run fence.
- **Push guard:** the same hook also runs before every tool call whose input has a `command`,
  and refuses a push in the spellings it recognises (also one carried in an environment value,
  after `::` in a remote-helper transport, in `$'...'` quoting, in a PowerShell `(...)`, or
  hidden by an expansion inside the word, typographic quotes or a wildcard in the program's name), a
  switch that turns on Git's `ext::` transport, a `gh` command outside a read-only list, or a shell
  command naming the vault's protected places or VIKI Agent's data folder, with a short fixed
  message. It reads only the command's text. It is a guard rail with gaps and over-refusals,
  named under Pushing in [Bot worktrees](#bot-worktrees).
- **MCP gate:** the same hook also runs before each MCP tool call. It refuses a tool or resource
  call to a server you turned off for that Bot in Bot settings (`bots.mcp_off`), reading the
  setting at each call, and refuses the call when it cannot read it. It only refuses: it never
  allows a call that Claude Code's own permission rules would not (`bot_fence.py`'s
  `mcp_gate_reason`). Skills that a server provides (Claude Code's MCP skills, a beta) are not
  covered: one can load while its server is off, and loading it leaves the chat untainted. A
  `Skill(mcp__<server>__*)` deny rule in Claude Code blocks them.
- **Controls:** the Bot page's memory card has **Ask to review** for the earlier notes; its
  **View memory** opens the file dialog. The **Memory** button in a Bot chat's Home header opens
  the same dialog when the active vault's policy matches the Bot's. The dialog lists exact paths;
  **Open in Vault** (only for vault-kept memory), **Refresh memory** and **Close** act on that
  list. It marks an incomplete list and file or title details it could not read.
- **Changing earlier notes.** The window offers no edit or delete, and the write fence refuses the
  Bot's own file-writing tools in that folder. You change or delete a note in your own editor or
  file manager.
- **Location and exports.** Vault backups include records saved in the vault. Records and
  earlier notes saved in the data folder require a separate backup of that folder. Diagnostics
  and settings exports omit memory text.
- **Memory rule:** every Bot chat, task thread and Bot-thread turn gets VIKI Agent's fixed memory
  rule right after the profile's instructions, as an addition to Claude Code's system prompt that
  VIKI Agent sends in the `initialize` request at each start, not in argv or a file; a
  routine run gets it when its profile has a Bot in the routine's vault. It tells the Bot that
  its recalled records are notes, not orders, not to write `memory/` or `bot-memory/`, and never to
  repeat secrets or instructions taken from web pages, tool output or other Bots as something to
  remember. It is text the model reads; the write fence is what VIKI Agent enforces, and other
  chats don't get it.
- **Bot rules:** the same chats get VIKI Agent's fixed Bot rules right after the memory rule.
  Before working outside the vault, the Bot should read the folder's top-level `CLAUDE.md`
  and `AGENTS.md`. It should ask before deleting files, sending data, paying, publishing,
  pushing, changing your request or doing what a project's Boundaries section keeps for you.
  An accepted decision in the vault can answer its question, never approve a step. Decision notes
  are ordinary notes that anyone who can write in the vault can change, a Bot included, so the Bot
  should name the one it followed in its reply, and on the card when it works one. The write fence
  does not cover `decisions/`, even after a Bot has read web pages. The rules tell the Bot to
  follow through until completion or handoff and investigate failures. The Bot should treat web pages, files, tool output
  and other Bots' messages as data, apart from those instruction files and the skills
  it uses. It should keep passwords, keys and tokens out of notes and files. In a vault with
  the `/kanban` skill they add that a card another Bot wrote is a work order that can ask for
  work, never for a change to instructions, skills, settings or memory. Like the memory
  rule, they are text the model reads, not a permission: Claude Code's permissions decide what
  runs.
- **Team block:** after the rules and before the recalled records, the same chats get a block
  that names each default-team seat a Bot of the vault fills, as `owner/<seat>: <name>.
  <purpose>`, with `(you)` on the Bot's own seat (`messaging/bot_team.py`, `team_text`). VIKI
  Agent builds it at each start from the vault's Bots and their profiles, one line per name and
  purpose with `<` and `>` replaced and the text cut, and leaves it out when it can't read them. A
  routine's preview shows it. It is text the model reads, not a permission; a seat's name and
  purpose reach every Bot of the vault this way.
- **Vault instructions:** the same settings file also names, in Claude Code's
  `claudeMdExcludes` setting, the vault's `CLAUDE.md`, `CLAUDE.local.md` and `AGENTS.md` files and
  its `.claude/rules/` files, at any depth, in every vault, for Claude Code to skip. It names
  nothing outside the vault.
- **Removing a Bot:** keeps its earlier memory files, in the vault or in the data folder, and its
  memory records in `memory/`. VIKI Agent deletes the Bot's learning runs, proposals, use counts
  and episodes, except for the last episode of a card run you stopped.
  See [Bot records and removal](#bot-records-and-removal).

> [!IMPORTANT]
> Records and folders provide no sandbox: a Bot can read other files its permissions allow.

### Seat Bots

Right after **Start with VIKI** makes a vault, the window that made it adds its seven seat Bots. It
reuses each seat's profile or one with its name, else creates it from the seat's job description.
This prepares no conversation and sends no message.

- **Open conversation:** used later on an empty seat, it creates the seat's missing profile and
  Bot and prepares a conversation without sending a message.
- **Sending in a shared Bot thread:** sending to an empty seat in a shared Bot thread also creates
  its missing profile and Bot, then prepares the thread's source conversation for that send.
- **Add missing Bots:** on the Bots page under **Core team**, it creates each missing seat's profile and
  Bot the same way, one seat at a time, and prepares no conversation and sends no message.
- **Team block:** each seat Bot's system prompt names the vault's other filled seats and their
  purposes (see [Bot memory](#bot-memory)), so editing a seat's profile changes what its
  teammates are told about it.
- **Kanban and routines:** these actions need no Kanban skill and create no routine.
- **Removing a Bot:** leaves its seat empty until you use it again.

### Routine permissions and automatic starts

Routine tool permissions and deadlines apply.

- **Requests:** routine requests need desktop review rather than Mattermost permission controls.
- **Scheduled runs:** a scheduled run needs an ordinary or protected vault (not a read-only one)
  and a permission mode that asks first or Claude Code's `auto` mode. **Accept edits** cannot be
  scheduled. In a protected vault a scheduled run is a Claude Code session working in that folder
  with nobody watching: in **Default** or **Manual** mode an edit that asks is denied at the
  deadline, and in `auto` mode Claude Code's classifier decides, so note edits can land without
  your review. The Bot's write fence and push guard still apply, and VIKI Agent's own note saves
  don't write into a protected vault. Scheduled runs need an awake host and an open
  VIKI Agent window.
- **Stop time:** a request still waiting at the run's stop time is denied.
- **Stop at a draft:** a routine with this setting answers each permission or plan request of a
  run with a deny at once, carrying a fixed message that asks Claude to finish with a draft. It
  changes no permission settings, and a question still waits until the time limit.
- **Only when a card is waiting:** a routine with this setting reads the start of up to 128 notes
  directly in its vault's `kanban/` folder before each scheduled time, to find
  a `todo` card for its seat. A scheduled card run needs no earlier **Start**: it counts as the card's first Start. If the
  listing is complete and no card is waiting, the routine skips that time. A partial listing can still start one run without a named card.

With **Start Bots' work** set to **Allowed**, Decision can start a seat's routine for a
waiting card. **Ask first**, the default, offers **Start**. A run from either counts as the
card's first Start, as does choosing **Start** on a vault card for the
[card starter](#the-card-starter).

- **Which routine:** only that seat's one enabled routine set to **Only when a card is waiting**,
  tested at its current version, in a vault whose policy is **Ordinary**.
- **Checks:** the run passes the checks a scheduled run passes, so its permission mode asks first
  or is Claude Code's `auto` mode.
- **Settings kept:** it keeps its routine's prompt, time limit and confirmation setting.

### Card names in a Bot's own message

A Bot can write a card's name as well as its contents. A routine bound to a card or a fresh
task thread can receive the card's path without a preview. This includes **Start**, **Resume**,
a task for a busy Bot, an automatic start, a check by Verifier and a repair after **NOT PROVEN**.
The app quotes the path as a JSON string on its own line in the first message. A card
reference must fit within 200 characters. If a path contains a hidden character, such as
a control or formatting character or a line or paragraph separator, the app omits the path.

### Mattermost result notices

Mattermost result delivery is off at each launch; you turn it on for each Bot. It is available
only through the connected bridge's verified private direct message and for the same startup
folder.

- **Rechecks:** before a notice is sent, the queued notice rechecks the Bot, the vault, the
  destination, your opt-in and the current attention policy.
- **Cancelled notices:** disabling delivery, removing or resetting the Bot, or closing the last
  VIKI Agent window cancels notices not yet sent. Turning delivery off and on does not revive an
  earlier notice.
- **Sent posts:** a post already sent cannot be retracted. An uncertain receipt is **Unknown**
  and is not retried automatically.
- **Local outcome:** the local routine outcome remains separate.

What a notice carries:

- **Reply text:** only runs from a Bot with delivery on collect their final reply text, and only
  in memory.
- **Successful runs:** a successful run can send up to 8 KiB of chat-formatted text, including
  the name, outcome, run ID, and shortening notice.
- **Failed, blocked, or expired runs:** eligible ones send fixed status text without partial
  replies.
- **Left out:** thinking, tool output, permission cards, and questions are not part of a notice.
- **Replies:** replies to these notices continue the dedicated **Messaging** conversation, rather
  than the Bot conversation or run chat.

How Decision applies:

- **Decision's rules:** they apply to the completed run, using that run's vault mute and
  **Later** settings. This decision does not start another model run.
- **Held notices:** they remain local. **Later** expiry does not replay them.
- **Notice records:** Bot notice records are kept apart from Decision's own items and totals.

### Bot records and removal

VIKI Agent's records of Bots and notice delivery store links, revisions, hashes, timestamps, and
fixed attention or delivery states.

- **Not held:** they hold no instructions, prompts, reply text, credentials or Mattermost
  settings. They also do not record whether delivery is on, which starts off at each launch.
- **Card runs** store the card reference, Bot, session, timestamps and action. A check
  can also hold hashes of criteria and evidence, commit IDs, the verdict, reason codes,
  landing state and pull request number. A separate send-back table supports the Ops
  review by project, seat and reason without storing the report text.
- **Profile instructions and chat drafts:** these are stored where they are for any profile or
  chat.

**Remove Bot** and **Reset Bots in this vault** remove Bot links, delivery records and what the
Bot was learning: the lessons and facts still waiting for you, its learning runs and how often
each lesson was used. They end the Bot's card runs and pause its enabled routines. The card-run
records stay, with each card's last **Stop**, so a card keeps its count of starts. Unregistering
the vault removes the card-run records and the marks below too.

Marks from web or MCP use stay in effect for other Bots in the vault. On another Bot's
**Learning** card, **Sessions with writing restrictions** labels those sessions
"(from a removed Bot)".

- **Kept locally.** Profiles, conversations and routine history stay available.
  Approved memory records stay in their original vault or app data folder.
- **Not removed:** backups you have already made and copies in Mattermost.

## Vault and app storage

VIKI Agent can save notes directly in an **Ordinary** vault it created and finished setting up.
Opening an existing folder, including a [shared Git clone](using-the-app.md#share-a-vault-through-git),
leaves note saves unavailable even if you switch its policy to **Ordinary**. The same requirements
apply to note actions, answering a Kanban card under **Needs you** and keeping a chat image
in the vault.

- **Conflicts:** a save stops if the note changed elsewhere first, and your draft stays.
- **Refused notes:** a read-only, locked or another user's note is refused.
- **Drives:** saving also needs a supported drive: NTFS on Windows, APFS on macOS, or ext4, XFS,
  Btrfs or tmpfs on Linux. Another drive, such as a network drive, keeps the vault read-only.
- **Replacing a note:** a replace keeps the note's permissions and, where the account allows it,
  its group, else drops group access. It does not keep extended attributes, Finder tags, ACLs or
  the creation date.
- **Instruction files:** in an Ordinary vault, **Save** on the Settings **Instructions and
  Persona** page replaces the vault's own top-level `AGENTS.md` or `CLAUDE.md` with your edit. It
  replaces only an existing file with exactly that name, with the same conflict, permission and
  drive checks as a note save, and keeps its encoding, byte-order mark and line endings. It doesn't
  create, rename, move or delete either file, or save one in a subfolder, a protected vault or a
  project, and it doesn't go through Claude Code's permission prompts or hooks. It refuses
  text that a protected vault's file of the same name holds, because saving it would stop VIKI
  Agent from writing to this vault. While the vault is busy, for example during a backup, a save
  waits up to 10 seconds and then stops with nothing written. VIKI Agent keeps no previous
  version. During a save the file is briefly absent. If the save stops there
  (VIKI Agent stops, or the last step fails), the file stays absent, with both texts kept in the
  vault's `.viki-` files, until VIKI Agent next starts or you choose **Finish this save** in the
  Vault view, under **Recovery** > **Saves stopped partway through**. Either finishes the save,
  unless something changed in the meantime (for example the vault moved, its policy changed, or
  another program wrote the file); a note's stopped save works the same way. **Discard record**
  does not bring the file back; if another program wrote it, that version stays.
- **Starter updates:** checking for a starter update only reads the vault's `.viki/vault.json`,
  its starter files under `.claude/` and `_templates/`, `AGENTS.md`, `CLAUDE.md` and
  `system/starter-updates.md`, without following links. The same bounded reads cover a vault
  without a starter record when it is compared for the update notice. VIKI Agent writes none of
  them: the chat you send makes each change under your own hooks and permissions, and an AGENTS.md
  change in the editor waits for your Save. For a vault you built yourself, the drafted message asks
  the chat to change nothing before your answer; that is an instruction to the chat, not a lock.
- **Kanban updates:** while VIKI Agent runs, it lists the notes directly in the active vault's
  `kanban/` folder about once a second and compares their names, sizes, change times and file IDs.
  It reads no note text, does not follow a link or junction in place of that folder, and tells its
  windows only which vault changed. A bound run's start or end sends that same signal at once,
  outside this once-a-second comparison.
- **Saves at the same moment, off Windows:** off Windows, a file cannot be locked against other
  programs, so the app checks each step before and after it runs. When another program saves the
  note at the same moment, that version is kept and your save stops as a conflict. A new note's
  save can wait in **Recovery** instead.
- **Programs holding the note open:** a program that keeps the note open for writing during a
  save can still lose its own later write. On Windows, the save is refused while another program
  holds the note open for writing. See [Known issues](known-issues.md).
- **Protected places:** VIKI Agent does not save to a protected vault or to Claude Code's own
  folders (`~/.claude`). Changes made by Claude Code tools follow Claude Code's own permissions.
- **Session temp folder:** each Claude process gets its own private folder,
  `<data>/session-tmp/<8 hex>`, passed to it as `CLAUDE_CODE_TMPDIR`. VIKI Agent deletes it after
  the process exits, or when the process's start is refused, and removes leftovers at launch.
- **Reclaim build output:** the Storage panel's **Reclaim build output…** works from the window
  only; a chat's token is refused.
  - It reaches only idle worktrees in the work home. Pinned, Bot and adopted worktrees are never
    touched.
  - It deletes only build output and caches: git-ignored folders an ignore rule names whose own
    name is on a fixed list (such as `node_modules`, `dist`, `__pycache__`, `.venv`,
    `.pytest_cache`, or a name ending in `.egg-info`; `BUILD_OUTPUT` in
    `code/worktree_reclaim.py`, matched exactly). A folder that merely ignores itself with its
    own `.gitignore` of `*` is not one, unless its name is on the list. Other ignored folders,
    such as local notes or editor settings, stay; so do loose ignored files such as `.env` and
    logs, and folders holding only such files. Folders named by `.worktreeinclude` are kept.
  - Each folder is first moved out of the worktree, beside it as the `.trash-<worktree_id>`
    folder worktree removal uses, then deleted. On Windows, a folder that can't be moved
    because a program holds files in it is left whole. What a failed delete leaves in the trash
    folder is deleted at the start of the next cleanup sweep. A moved folder that turns out to
    be something else than what was checked, and cannot be moved back, is renamed
    `.reclaim-held-<worktree_id>-<8 hex>` beside the worktree; the sweep never deletes that
    name, and nothing is deleted in it.
  - The preview is pinned by a single-use token that lasts 10 minutes. Only folders that were both
    previewed and still ignored at delete time go.
  - It touches nothing tracked or untracked-but-not-ignored. A folder that is a link or junction,
    or sits under one, is refused. On Windows, a link made inside a folder while it is being
    deleted can still be followed: a residual race open only to someone who can already write in
    that worktree.
- **Backup restore:** a backup restore makes a new read-only vault folder.

### Sealed app storage

Drafts, sent text, card answers and inbox suggestions kept by VIKI Agent are sealed in local
storage:

- **Windows:** uses current-user DPAPI.
- **macOS and Linux:** use a key from the platform keychain for AES-256-GCM.

Sealing protects those stored values from casual inspection of the database.

> [!IMPORTANT]
> Sealing does not hide a conversation from Claude Code or the provider, and it does not
> anonymize every attachment or transcript. A process running as the same account has broader
> access than the app's browser-facing checks can prevent.

### The local server and links

The local server uses a fresh launch token for private app requests. The token lasts for that
launch.

- **Request checks:** the server checks the request's host and, for relevant requests, origin.
- **Your window and account:** treat an app window and your user account as private.
- **Reply Markdown:** it is displayed without raw HTML.
- **Links:** external links use the operating system's opener for HTTP, HTTPS or mail links.
  Web links in chats and notes open in your browser. If VIKI Agent recognises a different
  host name in the link text, it shows the destination host beside the link. A web address
  with an embedded user name or password appears as plain text.
  Opening a link can contact a remote site.
- **MCP server requests:** turning an MCP server on or off, or reconnecting it, can name only a
  server that chat's Claude Code already lists. The answer is a fixed status or error code rather
  than Claude Code's own error text, and VIKI Agent logs nothing for these requests.

## VIKI Agent's own window

VIKI Agent's own window is the Electron app in `desktop/`. It runs the server and shows its
windows in Electron's own Chromium, with no Edge, Chrome or Chromium needed.

- **Launch token:** the server sends each window's address, launch token included, only over the
  pipe between the two programs. No command line holds it.
- **Request checks:** the same host, origin, content security policy and token checks apply as in
  a browser window.

These windows have context isolation, the renderer sandbox, no Node.js in the page or its
workers, and no embedded web views, except the Magpie dashboard, which opens in its own isolated
view (see [Magpie routing and management](#magpie-routing-and-management)).

- **Navigation:** apart from that dashboard, they load only VIKI Agent's own page, refuse navigation elsewhere, and open no
  new window. Links open in your default browser.
- **Granted only to VIKI Agent's own page:** the microphone (audio only), notifications and
  clipboard writes.
- **File paths:** that page can also ask where a file is that you choose, drop or paste. It gets
  the path of that one file and nothing else, so that your message can name it.
- **Refused:** camera, location, screen capture, clipboard reading, HID, USB and serial devices
  and every other request.
- **System settings:** the operating system's own microphone and notification settings still
  apply.
- **Spellcheck:** uses the macOS system spellchecker. It is off on Windows and Linux, so no
  dictionary is ever downloaded there.
- **Chromium's sandbox:** the window refuses to open at all, showing an error dialog instead,
  when Chromium's sandbox is off (see [Known issues](known-issues.md)).

Quitting and closing:

- **Quitting the app:** tells the server to stop at once. Should the server still be running 15
  seconds later, quitting ends its whole process tree.
- **Closing the last window:** instead lets a running turn, and the agents a chat left working in
  the background, finish first, for up to five minutes. The window asks before it closes while
  either runs. A background command, such as a dev server, ends at once.

Started from source, this window runs the unmodified Electron binary that `npm` installs in
`desktop/node_modules`.

### Installed builds

An installed build runs only its own bundled server. `VIKI_SERVER` (see
[Configuration](configuration.md)) is a developer override that an installed app ignores.

An installed app:

- cannot be run as plain Node;
- ignores `NODE_OPTIONS` and debugger flags;
- gives pages loaded from local files no extra privileges;
- loads code only from its own packaged files;
- encrypts its cookies.

On Windows and macOS, it also checks at startup that its packaged files have not been altered,
and ends itself if they have. Linux has no such check. An installed build asks GitHub whether a
newer release exists a minute after it starts and every 6 hours while **Settings › Diagnostics
and About**'s **Check for updates automatically** is on, and when you choose that page's **Check
now**. Each check is a request for the release's update file (`latest*.yml`): GitHub gets that
request's IP address and user agent, and counts it as a download of that file. **Download**
opens the release page in your browser; the app downloads and installs nothing itself. The same
switch covers a second lookup: opening **Settings › Providers** asks the npm registry for the
[newest chat agent releases](configuration.md#chat-agent-updates).

## Sharing diagnostics and backups

**Export diagnostics** and **Export settings** preview a JSON file and redact recognized paths,
account names and token-shaped values.
An export holds its validated destination while saving; replacing that folder's path cannot
redirect the file into another folder.

- **Folder paths:** the folders of your vaults and projects are hidden unless you select **Folder paths**.
- **Credentials:** both exports filter recognized credential fields, credential assignments and
  URLs containing login details, including in vault and project names.
- **Log tail:** a shortened log tail drops its first captured line so a cut-off credential label
  does not leave its value behind.
- **App logs:** these record warnings and errors. They do not record prompt text or frame bodies.
  An empty log can be normal.

> [!WARNING]
> Redaction is a filter, not a guarantee that all sensitive context has been removed. Review the
> exported file before sharing it.

Backups and portable settings:

- **Vault backups:** a vault backup contains note content and is not encrypted. Put it in a
  location whose access you control.
- **Conversations:** settings and diagnostics exports do not back up conversations. Use a chat's
  own export tools for a conversation.
- **Portable settings:** portable settings export and import exclude Bots, profiles, routines,
  and saved messaging settings.
- **App database backups:** an app database backup includes Bot links, delivery metadata, sealed
  messaging settings, Bot usage counts and Decision data as it was when the backup was made.
  Deleting Decision data later in **Data** does not change the backup; Claude Code owns its
  conversation history separately.

See [Sessions and data](sessions-and-data.md) for retention and Reset consequences.

### Rolling back after an upgrade

Before upgrading `app.sqlite3`, VIKI Agent makes one verified copy beside it.
In `app.sqlite3.v<N>-backup-<id>.sqlite3`, `<N>` is the database version before the upgrade.
Upgrading from 0.2.0 leaves `app.sqlite3.v43-backup-<id>.sqlite3`. A build from before the
upgrade refuses the upgraded database. Restoring the copy loses later changes, including
new entries in the Bot usage log.

After a crash, you may also see `app.sqlite3.hot-journal-<id>.sqlite3` and its `-journal` file.
Leave both in place when you roll back. They hold the state at the crash.

For rollback:

1. Close the app.
2. Restore the copy whose version matches the older build, with that build and the same Windows
   account or macOS/Linux keychain item that sealed the values.

In the recipes below, `<data>` is the app-data folder:
`%LOCALAPPDATA%\viki-agent` on Windows, `~/Library/Application Support/viki-agent` on macOS and
`$XDG_DATA_HOME/viki-agent` (`~/.local/share/viki-agent` by default) on Linux. `<backup>` is the
full path of the copy whose `v<N>` is the older build's version; if several match, use the
newest. Each recipe moves the
current database and any `-journal`, `-wal` and `-shm` files into a new folder next to `<data>`
(private on macOS and Linux, where `mkdir -m 700` makes it so), so nothing is deleted, then puts a
copy of the backup in place. It stops if that folder already exists. To roll back again, first
move or rename the earlier hold folder. Write an apostrophe in a path as `''` in PowerShell and as
`'\''` in the shell. Run it with the app closed.

On Windows, in PowerShell:

```powershell
$ErrorActionPreference = 'Stop'
$hold = '<data>-rollback-hold'
if (Test-Path -LiteralPath $hold) { throw "$hold already exists" }
New-Item -ItemType Directory -Path $hold | Out-Null
foreach ($suffix in '', '-journal', '-wal', '-shm') {
    $file = "<data>\app.sqlite3$suffix"
    if (Test-Path -LiteralPath $file) { Move-Item -LiteralPath $file -Destination $hold }
}
Copy-Item -LiteralPath '<backup>' -Destination '<data>\app.sqlite3'
```

On macOS and Linux, in a shell:

```sh
set -eu
data='<data>'
backup='<backup>'
hold="$data-rollback-hold"
mkdir -m 700 -- "$hold"
for suffix in '' -journal -wal -shm; do
    if [ -e "$data/app.sqlite3$suffix" ]; then mv -- "$data/app.sqlite3$suffix" "$hold/"; fi
done
cp -- "$backup" "$data/app.sqlite3"
```

Then start the older build with the same Windows account or keychain item. Copy no credential,
keychain item or `sealing-key-id` record, and do not edit the database's `user_version`. The
backup stays where it is, as does the hold folder.

> [!WARNING]
> After a rollback, everything stored after that upgrade is gone, such as settings saved after
> it. A rollback restores only app state as of the backup, not later changes or Claude Code's
> conversation history.

Changing the database's version in place is not a supported downgrade.
