# Configuration

VIKI Agent reads supported path overrides when it starts. Set a variable before launching the
app; changes take effect on the next launch. Most people can use the defaults.

| Variable | Purpose | Default |
|---|---|---|
| `VIKI_VAULT` | Use a validated vault folder for this launch. | The vault selected in the app, or chat-only mode if none is selected. |
| `VIKI_CLAUDE_CLI` | Use a specific Claude Code executable. | In a source checkout, the CLI bundled with the installed SDK when it is present; otherwise your own Claude Code installation. |
| `VIKI_COPILOT_CLI` | Use an absolute path to GitHub Copilot CLI. On Windows, use a `.exe` path. | Find the installed Copilot CLI on the app’s PATH. |
| `VIKI_CODEX_CLI` | Use an absolute path to the Codex CLI. On Windows, use a `.exe` path. | Find the installed Codex CLI on the app's PATH. |
| `VIKI_EDGE` | Use a specific Chromium-family browser executable for the browser window. | Windows: Microsoft Edge. macOS/Linux: the first supported Edge, Chrome or Chromium executable found; Linux skips snap and Flatpak launchers. VIKI Agent's own window does not need a browser. |
| `VIKI_SERVER` | Start this VIKI Agent server executable from VIKI Agent's own window instead of the checkout's. An installed app ignores it and always runs its bundled server. | `uv run viki-agent` in the checkout. |
| `VIKI_DATA_DIR` | Choose where VIKI Agent keeps its local app data. | See the platform defaults below. |
| `LOCALAPPDATA` | Set the base used for the default app data folder on Windows. | The Windows local app data folder. |
| `XDG_DATA_HOME` | Set the base used for the default app data folder on Linux. | `~/.local/share`; relative values are ignored. |

Set `VIKI_EDGE` to an explicit executable path to override browser discovery, then restart.
Selecting an executable does not verify its compatibility.

For example, set a custom app data folder in PowerShell before starting:

```powershell
$env:VIKI_DATA_DIR = "D:\viki-agent-data"
uv run viki-agent
```

On macOS or Linux, set the variable in the shell before running `uv run viki-agent`:

```sh
export VIKI_DATA_DIR="$HOME/viki-agent-data"
uv run viki-agent
```

VIKI Agent can't start with `VIKI_DATA_DIR` inside a vault, `~/.claude`, `~/.codex` or `~/.copilot`, so keep the
app data folder outside them. A relative `VIKI_DATA_DIR` is resolved from the launch directory.

## App data location

By default, VIKI Agent keeps its local app data here:

- **Windows:** `%LOCALAPPDATA%\viki-agent` (usually under your user profile).
- **macOS:** `~/Library/Application Support/viki-agent`.
- **Linux:** `$XDG_DATA_HOME/viki-agent`, or `~/.local/share/viki-agent` when `XDG_DATA_HOME` is
  unset or relative.

App data includes local application state and logs. `VIKI_DATA_DIR` moves only this folder;
Claude Code's own login and configuration stay where Claude Code keeps them.

## Work home and storage

Set **Work home**, **Work home budget (GB)** and **Clean up idle worktrees** in **Settings ›
General** (keys `code.work_home`, `code.storage_budget_gb` and `workbench.worktree_cleanup`). The
work home defaults to `viki-work` in your home folder. The budget is 1 to 10000 GB and has no
default. See [Worktrees a chat makes in the work
home](using-the-app.md#worktrees-a-chat-makes-in-the-work-home) for what lives there.

The parent folder for [GitHub clones](security.md#cloning-a-github-project)
(`code.clone_folder`) defaults to `viki-projects` in your home folder. Only that default
can be created for you. A different parent must exist. The setting follows the work home's
privacy rules for settings exports and imports.

Each Claude process gets a private temp folder, `<data>/session-tmp/<8 hex>`, set as
`CLAUDE_CODE_TMPDIR` and removed when the process ends.

## Update notices

What each vault's [update notice](using-the-app.md#choose-or-create-a-vault) has dismissed, and
where a comparison starts, is kept in the app setting `vaults.updates_seen`, which no settings page
shows.

## Optional messaging

Set up Mattermost, Slack and Discord entirely in **Messaging**. Settings apply without restart.

1. Fill in a provider's fields.
2. Select **Save changes**.
3. Turn it on.

- **Bots left on:** a bot you leave on reconnects on its own the next time VIKI Agent starts in
  the vault you turned it on in. In any other vault it stays off until you turn it on
  there.
- **Off:** the switch stops a running bot.
- **On:** the switch can renew a stopped connection after cleanup and any cooldown.
- **Remove saved settings:** deletes a provider's saved settings from this computer.

See [Mattermost mobile access](mattermost.md) for trusted-server setup and
[Slack and Discord messaging](messaging.md) for app scopes, the Discord client URL and platform
commands.

## Decision settings

Decision's settings are on the **Decision** page under **How VIKI decides**, not in launch
variables. A change applies without a restart. See
[What VIKI watches](decision-engine.md#what-viki-watches) for its switches
and [What VIKI may do](decision-engine.md#what-viki-may-do) for each grant's default, daily limit
and vault policy.

## Claude Code environment

VIKI Agent uses the normal Claude Code configuration.

- **`CLAUDE_CONFIG_DIR`.** Set an absolute folder path to use that Claude Code home for Claude
  Code chats. VIKI Agent lists that home's chats. A relative path or a file blocks Claude Code
  chats until you fix or unset it.
- **Claude Code sign-in or your own model:** sign in through Claude Code the same way you do in
  the terminal, with your Claude plan, an API key or a cloud provider, or add a Magpie model or
  routing group under **Magpie routing and providers** in **Settings › Providers**. Manage provider API keys in
  Magpie.
- **Custom connections:** require Claude Code 2.1.281 or later, and support
  Chat Completions, Responses API and Anthropic Messages. To configure an endpoint without Magpie,
  open **Settings › Providers › Direct connections**.
- **Conflicts:** resolve any provider or authentication conflict reported in Providers before
  starting a chat.
- **Other sign-in methods:** **Let Claude Code use its other sign-in methods** in **Settings ›
  Chat** is on by default and applies on the next launch. On, chats, routines and Bots that use
  Claude Code's own models start on whatever sign-in your Claude Code is set up with, and that
  account is billed. Off, chats start only on the Claude subscription sign-in, and a chat that
  would bill another account does not start. A chat on a model connection still refuses when
  Claude Code's settings would bill another account, so remove that setting to use connections; the change takes effect after VIKI Agent restarts.
- **Inherited variables:** VIKI Agent starts Claude Code without inherited `ANTHROPIC_*` and
  `CLAUDE_CODE_*` variables, so set an API key or provider in Claude Code's own settings.

### Sessions running at once

**Sessions running at once** in **Settings › Chat** controls how many sessions can run at the
same time. The default is 30, and you can set any whole number from 1 to 999. All chats,
routines and Bots count. The setting applies to the next chat you
start. If you lower it, close enough running sessions to start another. Each running session
uses its own agent process. The setting is stored as `chat.max_live_sessions` in the app
settings document. Older versions with a fixed limit of 8 keep the setting without using it.

### Tasks at once per Bot

**Tasks at once per Bot** in **Settings › Chat**, 5 by default and any whole number from 1 to 10,
caps two things. A routine set to **Only when a card is waiting** keeps at most that many runs
open, one per eligible waiting card. A scheduled run for a card, or a run Decision starts, counts as the
card's first **Start**. A list sent
as task threads, or a Kanban answer to a Bot whose main chat is busy, opens threads only while the
Bot has room: the setting less its chats with a reply running and its open routine runs. Ordinary
sends and **New task thread** are not limited. Across every Bot, at most 10 routine runs go at
once. The setting is stored as `bots.max_tasks` in the app settings document. An older VIKI Agent
keeps the key but ignores it.

### Automatic cards and code landing

In a trusted project's **Settings**, turn on **Bots work on their own** to let Kanban start
eligible code cards. VIKI Agent stores the project's folder ID in `bots.auto_projects`. The
switch alone does not push anything.

To authorize pushes and merges, save a command under **Prove and merge** in the same project.
`bots.proof_commands` maps each folder ID to an argument array (`command`), a timeout
(`timeout_s`, 1 to 3,600 seconds) and a boolean `workflows` choice. The command runs project code
as you. **Remove proof command** takes the permission back, and turning the switch off clears it.
Importing settings cannot set executable commands or turn on automatic projects. Read
[the landing conditions](security.md#pull-request-writes-from-the-window) first.

`bots.daily_runs` sets the daily limit of automatic runs in each vault: starts, checks, repairs,
recovery runs and the author's turn to close a merged card. Choose 1 to 500 under **Chat** in
**Settings**. The default is 50 and the day is the UTC day.

A card without a project tag waits for your first **Start**. A run from a routine you turned
on, or from Decision, counts as that Start. `bots.manual_vaults` lists vault IDs that opted out.
[Decision](decision-engine.md#start-bots-work) has its own settings for starting routines.

### Several Claude accounts

Besides the default Claude Code home (the `CLAUDE_CONFIG_DIR` folder above, else `~/.claude`),
the app settings document can list up to 8 more as `chat.claude_accounts`: a JSON array of
`{"id", "label", "folder"}`, each a UUID, a label of 1 to 40 characters and an absolute folder
path of at most 512 characters. The list applies on the next launch. A folder that is relative,
a file, the default home or another account's folder is skipped then, and the log says how many
were skipped, without their paths.

`chat.claude_account_picks` maps `workspace:<workspace id>` and `bot:<Bot id>` to an account id
or `default`, at most 128 entries. A change applies to the next chat that starts.

Where you set them:

- **Settings › Chat › Claude accounts** lists the default account, "Default (this computer's
  Claude Code home)", which cannot be removed, and the accounts you added, each with **Remove**.
  **Add account** takes a name and the folder's full path; a path that is not absolute on this
  computer's system, or a folder already listed, is refused before anything is saved. Each
  account this launch runs has a **Sign in** button, and one whose folder does not exist yet says
  that signing in creates it. An account added since VIKI Agent started says it is not in use
  until VIKI Agent restarts.
- **Settings › Vault › Claude account per vault**, a project's **Settings** tab (**Claude account**), **Bot settings › Claude
  account** and the account select beside a new chat's message box appear while this launch
  runs at least one account besides the default. Without one, each appears only where the stored
  pick names an account that is gone. Choosing Default for a folder or a Bot removes
  its pick; a Bot without a pick follows its folder's. A new chat's select starts at "Use the
  folder's or Bot's choice", which sends nothing; any other choice is saved with that chat's
  preferences before it starts. A pick naming an account that is gone shows as "An account that
  is no longer set up" until you change it.

Which account a chat runs on:

- **A reopened chat or a fork:** the account whose home holds its transcript (a fork's source
  transcript), checked in list order with the default home first; with none, the default.
- **A new chat:** the account chosen for it before its first open (`claude_account`, `default`
  or an account id, in `PATCH /api/v2/sessions/{session_id}/prefs`), else its Bot's pick, else
  its folder's pick, else the default. The folder is the chat's recorded project when it has
  one, else the active vault. A choice that names no account of this launch answers 400 with
  `fields.claude_account` = `unknown_account`. If the server rejects the model or effort, it
  leaves the previous account choice unchanged. If saving fails, the draft keeps your choices.
  Returning to the folder or Bot choice sends `claude_account` = `inherit` on the next attempt
  to clear any override from the previous attempt.
- **A removed account:** a choice or pick naming an account that is not in this launch's list
  refuses the start with "This chat's Claude account is no longer set up." and starts no process.
  No pick changes by itself: choose another account where the pick was made.
- **A signed-out account:** the chat's error card names the account, and its **Sign in** button
  signs in that one. A plain `claude auth login` in a terminal reaches only the default account.

Claude Code gets the account only as `CLAUDE_CONFIG_DIR` in that process's environment, with the
same command line; the default account leaves the environment as it is. The chat list,
transcript lookup, search, the running-session registry and links between chats read every
account's home. Each account folder is a protected location: a vault or project inside one is
refused, exports, backups and restores do not write into one, and exports show it as
`<claude-2>`, `<claude-3>` and so on. A Sign in request can name an account
(`POST /api/v2/provider/claude/login?account=<id>`); its console then gets that account's folder as
`CLAUDE_CONFIG_DIR`. `/api/v2/capabilities` lists the accounts, the default first, as
`provider.claude.accounts`: each `{"id", "label", "folder_exists"}`, with no path. Settings imports
skip both keys.

### Where VIKI Agent looks for Claude Code

VIKI Agent does not install Claude Code. It looks for your installation, and changes it only when
you choose **Update all**. Without `VIKI_CLAUDE_CLI` set, a source checkout uses the CLI bundled with the installed SDK when it is
present. Otherwise, VIKI Agent looks for your own installation in the order Anthropic's installer
and each package manager place it:

- **Windows:** `%USERPROFILE%\.local\bin\claude.exe`, then
  `%LOCALAPPDATA%\Microsoft\WinGet\Links\claude.exe`, then the WinGet package folder, then npm's
  global install under `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`.
- **macOS:** `~/.local/bin/claude`, then `/opt/homebrew/bin/claude`, then
  `/usr/local/bin/claude`.
- **Linux:** `~/.local/bin/claude`.
- **Then, on every OS:** PATH.

When no Claude Code is found, Settings › Providers shows the install command for your OS with a
Copy button and a link to Anthropic's setup guide.

1. Install Claude Code.
2. Restart VIKI Agent. It looks again only at the next launch.

Set `VIKI_CLAUDE_CLI` to use a Claude Code executable at another location instead.

### Claude Code updates

VIKI Agent leaves your own installation's update setting as it is. Only the CLI bundled with the
installed SDK, used in a source checkout, has its automatic updates paused.

Whether your own installation updates itself depends on how it was installed:

- **Anthropic's installer and npm installs:** update themselves.
- **WinGet, Homebrew and Linux package-manager installs:** update through their package manager
  (`winget upgrade Anthropic.ClaudeCode`, `brew upgrade claude-code`).

When Claude Code updates to a newer 2.x version, you can continue an existing Bot or profile
chat. The next time Claude Code starts for that chat, VIKI Agent checks the profile against
the new version and what Claude Code reports at startup. If the new version cannot run the
profile, the chat tells you before sending your message. A new chat uses the current version.

A chat made on a version VIKI Agent was not tested with continues on a tested one when its
transcript shows that it last ran on that version or an older one. After a downgrade, or if the
chat was never sent, start a new chat.

Settings › Providers flags a version older than the tested range.

### Chat agent updates

**Update all** in **Settings › Providers** updates installed chat agents one at a time.
It runs `claude update`, `codex update` and `copilot update` for eligible installs and shows
each result. Keep VIKI Agent open until it finishes.

- **Package installs:** for a WinGet or Homebrew install, the card shows the command for you to
  run. For an app's own copy, or on macOS and Linux a folder your account cannot write, update it
  the way you installed it.
- **Open chats:** they keep their version. New chats use the new one.
- **Source checkout:** **Update all** does not change the Claude Code copy bundled with the SDK.
- **Network:** each updater contacts its own vendor or your package registry.
- **Newest release:** while **Check for updates automatically** is on in **Settings › Diagnostics
  and About**, opening Providers asks the npm registry for the newest releases
  of Claude Code, Codex and GitHub Copilot. VIKI Agent keeps the answer for an hour.

For setup and the source-checkout commands, see [Getting started](getting-started.md). For the
illustrated overview, see the [guide](index.html).
