# Troubleshooting

Start with the message shown in VIKI Agent. Then:

1. Open **Diagnostics** for provider and storage readiness.
2. Open **Data locations** if you need the active app-data path.

If the window cannot open, a startup message may name the log. The log is `logs/viki-agent.log`
under the app-data folder. It records warnings and errors; an empty file is possible after a
healthy launch.

| What you see | What to do |
|---|---|
| A [GitHub clone](security.md#cloning-a-github-project) stops | Keep at least 5 GiB free during download and checkout. The time limit is 30 minutes. For SSH sign-in, check your key and run `ssh -T -l git github.com` in a terminal. |
| A `.viki-clone-<id>` folder remains | A crash can leave this folder behind. On macOS and Linux Git may still be running. Wait for Git to exit and inspect the folder before removing it. VIKI Agent does not remove it on restart. If publishing or registration failed, check the reported path for the downloaded files. |
| **Claude Code is not ready to start a session** | Open **Settings › Providers**. A missing CLI shows the install command for your OS; install it, then restart VIKI Agent so it is found. Still signed out? Send a message and use the chat's **Sign in** button, or run `claude` and use its login flow yourself. For Claude Code's own diagnostics, run `claude doctor` in a terminal. With **Let Claude Code use its other sign-in methods** turned off, a billing-related readiness warning means Claude Code is signed in to, or set up to bill, an account other than your Claude subscription. Sign in with your Claude subscription, remove the setting that Settings › Providers lists, or turn that switch back on in **Settings › Chat**. After any of the three, restart VIKI Agent. To sign in, run `claude auth login` in a terminal; the billing message has no **Sign in** button. A listed setting also blocks chats on a model connection; a sign-in to another account alone does not. |
| **claude: update needed** | Claude Code is older than the range VIKI Agent has tested. Choose **Update all** in **Settings › Providers**. You can also run `claude update`, or upgrade it with WinGet, Homebrew or your Linux package manager, then select **Check Claude Code**. **Update all** does not change the copy bundled with a source checkout's SDK. |
| Codex shows **CLI not found** or **Update needed** | To update an installed Codex CLI, choose **Update all** in **Settings › Providers**. Otherwise install or update it to 0.166.0 or later, then open **Settings › Providers › Codex** and select **Check Codex**. If VIKI did not inherit the CLI's PATH, restart it. See [Configuration](configuration.md) to set an explicit executable path. |
| GitHub Copilot shows **CLI not found** or **Update needed** | [Install GitHub Copilot CLI](getting-started.md) 1.0.127 or later or use **Update all**. In **Settings › Providers**, select **Check GitHub Copilot**. If needed, set [the CLI path](configuration.md) and restart VIKI Agent. |
| Copilot names a file in `.github/hooks/` | The file could run without asking. Use a different agent or a project without that hook. Check shared folders and parent folders too. |
| GitHub Copilot would use a file **which VIKI Agent did not write** | Move the file that the message names out of VIKI Agent's data folder, then select **Check GitHub Copilot** in **Settings › Providers**. |
| Copilot cannot start after an update | Read the [version check and permissions](using-the-app.md#choose-github-copilot-permissions). A failed check blocks that version even with the switch on. |
| **Update all** says a file was in use | Close other windows using that agent, including VS Code, then choose **Update all** again, or run the command the card shows. |
| Codex shows **Signed out** | Select **Sign in with ChatGPT** in **Settings › Providers › Codex** and finish in your browser. This sign-in is separate from the Codex CLI you run in a terminal. |
| **Profile launch refused** (…_unconfirmed) in a profile or Bot chat | Claude Code did not confirm the profile's settings when it started, so nothing was sent. Edit the Bot or its profile in **Bot settings** on the Bots page (**Manage Bots** under **Add or manage Bots**), then start again. Other launch refusals say the same next step, or "Choose an available model connection in Providers." or "Start this profile from its Bot." as the message gives it. A refusal with "This chat started with an MCP server that was since removed or changed. Start a new chat." needs a new chat. A refusal asking you to "Send again. If it fails again, restart VIKI Agent; if it still fails, check that the data folder's mcp folder is private to you." means the app could not write the Bot's server file. |
| **You can run at most 30 sessions at the same time. Close one, or raise the limit in Settings › Chat, then send again.** | Your limit shows in place of 30. Close a running session or raise **Sessions running at once** in Settings › Chat (1 to 999). The limit counts all chats, Bots, and routines. |
| **Disconnected. Reconnecting…** | Wait for the window to reconnect. Check **Send history** before resending a turn whose delivery is uncertain. |
| **Something went wrong** | Select **Try again** first. It draws the window again and keeps the code edits you haven't saved. If the message comes back, select **Reload window**. Your chats and their saved drafts are kept. Unsaved edits and the text of a chat you haven't started are lost. |
| **This window belongs to a previous launch** | Close that window and open VIKI Agent again. Open your chat from the sidebar to resume its history. |
| **Couldn't load past conversations. Select Try again.** | Select **Try again**. If it fails again, look in `logs/viki-agent.log` for the reason code on the history line. That line holds no chat ids or text. |
| **12 older steps in this reply aren't shown.** (your number shows) | A very long reply does not fit in one history page of 2 MiB, so older tool steps are left out and the messages stay. Some older Codex chats can only be read a whole reply at a time. There, a reply over 64 MiB with its tool output, or one in a chat too slow to read in time, shows your first message and its last answer, with a note that starts **Note from VIKI Agent** in place of a step count. In a Codex or Copilot chat, a reply whose text alone is over 2 MiB is shown the same way. When those two messages are over 2 MiB themselves, they are shortened, and the answer keeps its beginning and its end. A Claude Code reply whose text is over 2 MiB does not load, and the chat says **Couldn't load past conversations.** |
| A reply is still running | Select **Stop** or press `Esc` in the message box. Check the result of the turn before sending again. |
| A note save reports a conflict | Reopen the current note and compare it with your draft. Save only after reviewing the newer version; the app did not replace it. |
| Save says the drive does not support saving notes | The drive is not NTFS (Windows), APFS (macOS) or ext4, XFS, Btrfs or tmpfs (Linux), such as a network or exFAT drive. The vault stays read-only there; browse and search still work, or ask Claude Code to make a change under its own permissions. |
| A routine says **Missed**, **unknown** or **blocked** | Open that routine's run history and its chat, when present. A missed schedule is not run later automatically; an unknown result needs inspection before a manual retry. |
| A routine says **Skipped** (No card was waiting on Kanban) | A scheduled run set to **Only when a card is waiting** found no `todo` card tagged for that seat. Add one, or check its `owner/<seat>` tag. A partial check can run without a named card. **Run now** runs without checking. See [Bots](bots.md#when-a-card-is-waiting). |
| A routine says **Skipped** (No note changed in its folder) | The routine is set to **Only when a note changed**. It found no note at any depth in its folder with a file time after the start of its last run at this version that succeeded or stopped for your decision. Check the folder's spelling: a folder with no notes, or a misspelled one, never counts as changed. A note moved or synced in can keep an older file time; edit it or use **Run now**. When VIKI Agent cannot list the whole vault, the time runs as usual. See [Bots](bots.md#create-and-run-routines). |
| A routine says **Stopped for your decision** | The routine is set to **Stop at a draft**, and Claude asked for a permission or a plan. Open the run's session for the draft and its report, and ask it to continue there once you decide. For later runs to wait for your OK instead, set **When a confirmation is needed** to **Wait until the time limit**. |
| Kanban shows no cards | Kanban, routines and VIKI read only notes directly in `kanban/` (lowercase). Move the cards there, or ask a chat in that vault to. If a **Never send** rule names the folder they were in, change it to `kanban/`. Bookmarks to moved cards show as missing. |
| A Kanban card shows under **Couldn't read** | Kanban could not read the card, and the card names the reason. When the reason is the front matter, keep it as simple as `/kanban` and the card template write it: the title in the card's `# ` heading with no `title:` line, and `tags:` on one line. When the card says Kanban tries again, it does so on its own, at first after 1 second and then at most 30 seconds apart. See [Bots](bots.md#kanban). |
| A `todo` card does not start on Kanban | Keep VIKI Agent running with the ordinary or protected vault active. Check the card's **Start** message, its `owner/<seat>` tag, dependencies and assigned Bot. For code, check that its single `project/<slug>` tag names a trusted project with **Bots work on their own** enabled. Check the plan usage pause. [Kanban](bots.md#kanban) can start eligible cards without a routine. |
| Verifier passed a code card but it is still in review | Read the status under the card. Automatic merging needs **Bots work on their own** and a command saved under [Prove and merge](bots.md#prove-and-merge). For a hold, inspect the change, then choose **Let it land**. Without a command, choose **Publish** on the card, merge the draft on GitHub, then choose **Approve**. With a pull request already open, merge it on GitHub, then choose **Approve**. For **GitHub refused the merge**, fix the reason, then choose **Let it land**; a merge is tried at most three times. For **The project's check hasn't passed on its main branch**, repair the branch and VIKI Agent resumes once it passes. An open or merged pull request that waits for you shows in **Needs you** at once; other pauses that need you appear there after 24 hours. **Stop all** pauses landing for one check interval only; choose **Remove proof command** to switch it off. If you merged on GitHub, choose **Approve** on [Kanban](using-the-app.md#kanban) to finish. |
| Decision does not start a Bot's routine for a `todo` card | A **Report** in VIKI's launcher can explain why Decision held the routine. The reasons are today's limit, the **Pause automatic starts at Claude plan usage** setting, quiet hours, a routine changed since its test, or two routines for one seat. Decision starts a Bot's routine automatically only while **Start Bots' work** is **Allowed**. **Ask first**, the default, offers **Start** instead. The seat needs exactly one enabled routine set to **Only when a card is waiting**, tested at its current version. The vault's policy must be **Ordinary**. VIKI also starts none, without a **Report**, while **Proactive VIKI** is off or paused, while 5 or more routine runs are going, whoever started them, or while **Pause all** holds your routines. A card written during a routine run or a chat VIKI started gets **Start** instead, unless **Let seats hand work to each other** is on. See [Start Bots' work](decision-engine.md#start-bots-work). |
| **What VIKI may do** reads **Holding** | **Pause automatic starts at Claude plan usage** is holding the chats, Bot runs and inbox suggestion runs VIKI starts on its own, and the row says until when. Your own starts still work. VIKI also holds them until Claude Code first reports your plan use after VIKI Agent starts, and while your plan limit is reached, at every setting. See [Pause automatic starts at Claude plan usage](decision-engine.md#pause-automatic-starts-at-claude-plan-usage). |
| **Less than 5 GB free in the work home.** | A new worktree or a restore needs that much free space. Select **Reclaim build output…** in **Storage** on **Projects**, or free the drive. |
| **VIKI Agent keeps at most 32 worktrees. Remove one first.** | Remove a worktree you no longer need in **Projects**, then try again. |
| **Can't use the work home. Check its location in Settings.** | Check **Settings › General › Work home**. It must be a private folder outside every project, with no link in its path. |
| **Commit or discard this worktree's changes first.** or **The merge stopped partway.** | **Update from base** and **Pull** need a clean tracked tree and can stop partway. Commit or discard the changes, or undo the merge as the message says. See [Changes, ahead and behind](using-the-app.md#changes-ahead-and-behind). |
| A worktree says to install the GitHub CLI, or that `gh` isn't signed in | Pull request actions use your own `gh`. Install it, then run `gh auth login` in a terminal. |
| **16 terminals are open…**, **Terminals start only in a trusted folder.** or **This worktree is not ready.** | End or close a terminal you no longer need; at most 16 stay open, ended ones included. Trust the project in its **Settings** tab, or wait until the worktree is ready. |
| Dictation or read-aloud has no voice | Check **Settings › Chat** and the operating system's microphone or installed voices. Dictation depends on its local model and engine; read-aloud depends on a browser-reported local voice. |

## When the app cannot open normally

A missing browser, occupied port 8765, unavailable data folder or missing built UI can stop
startup. Follow the startup message.

- **A browser left open after an earlier crash (macOS and Linux):** it can block a new launch.
  Quit that browser, then start VIKI Agent again.
- If a second launch opens another window, it belongs to the copy already running, even if
  that copy is an older version. The copy you just started quits. To switch versions, quit
  the running copy first, then start the version you want.

### Read-only recovery window

A damaged, locked or newer app store opens a read-only recovery window with Diagnostics and the
refusal reason, without starting a chat.

> [!WARNING]
> Do not use Reset or delete `app.sqlite3` to clear that screen. The database can contain drafts,
> submissions and preferences that exports do not recreate.

Instead:

1. Close VIKI Agent.
2. Copy the entire app-data folder to a separate safe location, including database sidecars and
   retained backups.
3. Inspect the reported cause.

An older build may not open data upgraded by a newer one.

- **Rolling back:** if you need to roll back, return to the matching build or a complete cold
  backup. Changes made after that backup will be absent.
- Each upgrade leaves one verified copy of the database in the app-data folder.
  In `app.sqlite3.v<N>-backup-<id>.sqlite3`, `<N>` is the version the upgrade started from.
  VIKI Agent keeps these copies, including the copies earlier versions made at each step.
  Once the app works, you can delete the ones you no longer need.
- If a crash or forced shutdown interrupts an upgrade, VIKI Agent rolls back the unfinished
  change on its next start and finishes the upgrade. It keeps the state at the interruption
  in `app.sqlite3.hot-journal-<id>.sqlite3` and its `-journal` file for recovery help.
  You can delete both once the app works. Do not use either file to replace the database.

Before you [restore a backup](security.md#sharing-diagnostics-and-backups) in place of
`app.sqlite3`, close VIKI Agent and move any `app.sqlite3-journal` file out of that folder.
If VIKI Agent then says the store needs recovery and `app.sqlite3-journal` is still beside
the database, close VIKI Agent, move that file out of the folder and start again. Your
restored copy is unchanged.

### Updating a source checkout

Closing the last window alone can leave a turn running. Before updating a source checkout:

1. Stop running chats.
2. Close VIKI Agent, and wait for its process to exit.
   - **Windows:** confirm in Task Manager that the VIKI Agent process you launched has exited.
   - **macOS:** quit the browser VIKI Agent opened if it remains open.
   - **Linux:** wait until the command you started VIKI Agent with, such as
     `uv run viki-agent`, returns to the prompt.
3. Keep a complete cold copy of the app-data folder and any vault backup you depend on.
4. Follow the install and build steps in [Getting started](getting-started.md).
5. Reopen the app and check Diagnostics.

A newer build can upgrade app state, so keep the matching build with a backup intended for
rollback.

### Sealed values on macOS and Linux

On macOS and Linux, sealed local values depend on the platform keychain and the `sealing-key-id`
record in the app-data folder.

- **Keychain locked or unavailable:** unlock or restore it and restart the app.
- **Data folder moved:** restore its original path before retrying.
- **Key-id file:** keep it with the folder. Deleting it while the keychain is merely locked can
  strand existing drafts and other sealed values.

### Unfinished saves and note operations

When the Vault view's **Recovery** panel still lists a save or note operation that didn't finish
after you restart VIKI Agent:

1. Copy the vault and the app-data folder before changing either one.
2. For a save that offers **Finish this save**, choose it. The note may be missing until then. It
   puts the text you saved into the note, and never overwrites a version another program wrote.
3. For a save that names a hidden `.viki-stage-` file, that file in the note's folder may hold the
   only copy of what you typed. Copy out what you need, then choose **Discard record**.
4. Otherwise, compare the note at each path involved and any entry in **Recovery**. An interrupted
   operation or another program may have changed the note.

Do not delete a hidden temporary file or a backup of the previous version in the vault, and do
not overwrite a note to force the operation through. VIKI Agent stops an operation it cannot be
sure of so you can decide which version to keep.

Until the save or operation is resolved, VIKI Agent refuses to add or remove a vault or project or
to change its policy or trust. For a project's file, resolve it under **Stopped saves** while you
edit a file of that project.

### Sharing a diagnostics report

For a report you choose to share, use **Export diagnostics** and inspect the JSON before sending
it. Redaction may miss context you consider private.

See [Known issues](known-issues.md) for limits you may run into and
[Sessions and data](sessions-and-data.md) before Reset.
