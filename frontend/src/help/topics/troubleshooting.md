# Troubleshooting

What common messages in VIKI Agent mean, and what to do about each one.

## Claude Code is not ready

If you see **Claude Code is not ready to start a session.**, check the reason beside
**Set up provider**. It names the problem, such as a missing Claude Code CLI or blocked billing.
If another agent is ready, you can choose it when you open a new chat.

With **Let Claude Code use its other sign-in methods** turned off, blocked billing means Claude Code
is signed in to, or set up to bill, an account other than your Claude subscription. Sign in with
your Claude subscription, remove the setting that **Settings › Providers** lists, or turn that
switch back on in **Settings › Chat**. After any of the three, restart VIKI Agent. To sign in, run
`claude auth login` in a terminal; this card has no **Sign in** button. A setting listed there
also blocks chats on a model connection; a sign-in to another account alone does not.

## Signed out of Claude Code

Being signed out does not turn off **New session**. Instead, the message you send fails, and
the chat offers **Sign in** on Windows, macOS and Linux: VIKI Agent opens Claude Code's own
sign-in in a PowerShell window on Windows, a Terminal window on macOS, or your desktop's
terminal on Linux, and your browser shows the Claude sign-in page. Finish there, then send
your message again. On Linux without a terminal emulator VIKI Agent can use, or if the window
does not open on any OS, run `claude auth login` yourself in a terminal.

## A chat will not start or send

By default, VIKI Agent runs up to 30 sessions at once, counting chats, Bots and routines. Set **Sessions running at once** in Settings › Chat to change the limit. At the limit, close a running chat or select **Change limit** and try again.

## GitHub Copilot is not ready

In **Settings** › **Providers**, open **GitHub Copilot CLI setup**. Install version 1.0.127 or later. To update, run `copilot update`. Choose **Sign in with GitHub**, finish in your browser and select **Check GitHub Copilot**.

If a message names a file in `.github/hooks/`, the project has a hook that could run commands outside the approval cards. Choose another agent or a project without those hooks.

If Copilot fails the check that it asks before each step, try a different version. **Use versions that could not be checked** applies only when the check could not run.

## Codex is not ready

Open **Settings** › **Providers**. For a missing CLI, use **Codex CLI setup** to install Codex
CLI 0.166.0 or later. If Codex shows **Signed out**, select **Sign in with ChatGPT** and
finish in your browser. Select **Check Codex** to refresh the status. Your terminal Codex
sign-in uses a separate profile.

## Connection and windows

If the connection drops, VIKI Agent shows **Disconnected. Reconnecting…** and retries by
itself; just wait. **After reconnecting, the rest of the reply will appear.**

An old window left open after an update or restart shows **This window belongs to a previous launch.**
Open VIKI Agent again; its chats stay recorded.

## A reply seems stuck

Select **Stop**, or press `Esc` in the message box: **Stops the reply. Agents running in the background keep going.**

## Notes, routines and voice

Saving a reply as a note, and editing notes in the **Vault** view, need a supported drive: NTFS on Windows, APFS on macOS, ext4, XFS, Btrfs or tmpfs on Linux.

If a routine's scheduled time comes while VIKI Agent is closed, it does not run; its
history then shows **Missed**.

A routine set to **Only when a card is waiting** shows **Skipped** when no `todo` card for its
seat waited in `kanban/`. Check the card's spelling: `status: todo` in lowercase, the tag
exactly `owner/<seat>` with no `#` and no capitals, and the note directly in `kanban/`.
Kanban, routines and VIKI read only notes directly in `kanban/` (lowercase); move cards there or ask
a chat in that vault to. If a **Never send** rule names the folder they were in, change it to `kanban/`.
A routine set to **Only when a note changed** shows **Skipped** when no note in its folder changed
after its last completed run started. Check the folder's spelling, and edit a note you moved or
synced in, since it can keep an older file time.
A routine set to **Stop at a draft** shows **Stopped for your decision**: open its session
for the draft and the report.

If dictation or read-aloud has no voice, check **Settings** › **Chat**: dictation needs
a working microphone, and read-aloud needs a voice installed on your computer.

## What VIKI may do reads Holding

While **What VIKI may do** in **Decision** reads **Holding**, **Pause automatic starts at Claude plan usage**
is holding the chats, Bot runs and inbox suggestion runs VIKI would start on its own: your
plan use is at the share you picked, your plan limit is reached, or Claude Code has not
reported your plan use since VIKI Agent started. The row says until when, and your own starts still work.

## When the app cannot open normally

A read-only recovery window headed **VIKI is running in recovery mode.** means the
app store is damaged, locked, or newer than this build.

Note the reason the window gives, then follow its **Before you retry** steps: close VIKI Agent
and copy the complete data folder somewhere safe before you change anything in it.

## Getting help

For a report you can share, use **Export diagnostics** and look at the file before
sending it.
