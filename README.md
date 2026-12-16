<div align="center">

<a href="https://takehiro177.github.io/VIKI-Agent/">
  <img src="docs/assets/brand-mark.png" alt="VIKI Agent logo" width="120" height="120" />
</a>

# VIKI Agent

**Proactive coding. Decisions you control.**

[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-1f1f1f?style=flat-square)](LICENSE)
[![Python 3.14 or newer](https://img.shields.io/badge/python-3.14%2B-1f1f1f?style=flat-square&logo=python&logoColor=white)](docs/getting-started.md#what-you-need)
[![Platforms: Windows, macOS and Linux](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-1f1f1f?style=flat-square)](docs/getting-started.md#what-you-need)
[![Documentation: visual guide](https://img.shields.io/badge/docs-visual%20guide-1f1f1f?style=flat-square)](https://takehiro177.github.io/VIKI-Agent/)
[![Pull requests welcome](https://img.shields.io/badge/PRs-welcome-1f1f1f?style=flat-square)](CONTRIBUTING.md)
[![Sponsor VIKI Agent on GitHub](https://img.shields.io/badge/sponsor-VIKI%20Agent-1f1f1f?style=flat-square&logo=githubsponsors&logoColor=ea4aaa)](https://github.com/sponsors/takehiro177)
[![FOSSA license scan](https://app.fossa.com/api/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent.svg?type=shield&issueType=license)](https://app.fossa.com/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent?ref=badge_shield&issueType=license)
[![FOSSA security scan](https://app.fossa.com/api/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent.svg?type=shield&issueType=security)](https://app.fossa.com/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent?ref=badge_shield&issueType=security)

[Download](#download) · [Visual guide](https://takehiro177.github.io/VIKI-Agent/) ·
[Showcase](https://takehiro177.github.io/VIKI-Agent/showcase/) · [Get started](docs/getting-started.md) ·
[Manual](docs/using-the-app.md) · [Security model](docs/security.md) ·
[Sponsor](https://github.com/sponsors/takehiro177)

</div>

VIKI Agent is a local app for proactive coding and working with a **Markdown vault**. Start a
chat with **Claude Code** or **Codex** to work on notes and code. **Decision** starts eligible
work within the limits you set. A **Bot team** uses Claude Code to handle Kanban cards.

[![Watch the VIKI Agent launch film: Vault, Decision, Bots and Kanban](docs/assets/videos/viki-agent-cinematic-launch.png)](https://takehiro177.github.io/VIKI-Agent/#cinematic-launch)

**[Watch the launch film](https://takehiro177.github.io/VIKI-Agent/#cinematic-launch)** · 1 min 33 sec, with captions ·
[Transcript](docs/assets/videos/viki-agent-cinematic-launch-paced-transcript.md) ·
[Narrated demo](https://takehiro177.github.io/VIKI-Agent/#chat-launcher-demo), 2 min 37 sec

## Features

Each clip shows the app working through a scripted example with sample data.

<table>
<tr>
<td width="50%" valign="middle">

### Decision

VIKI notices work worth doing, such as code you left half-done for a day, and shows you why now.
Take a look in one click, or let VIKI start it within the grants and daily limits you set.
**Proactive VIKI** starts off; review **What VIKI may do** before you turn it on.

[Decision guide →](docs/decision-engine.md)

</td>
<td width="50%">
  <a href="docs/decision-engine.md"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/decision.poster.jpg"><source srcset="docs/assets/readme-features/decision.webp" type="image/webp"><img src="docs/assets/readme-features/decision.poster.jpg" alt="VIKI's launcher shows that ingest-pipeline has uncommitted changes, untouched for a day or more, held for quiet hours; Take a look starts VIKI's plan-mode look and the item clears" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Looks VIKI starts while you work

While you work, VIKI looks over code you left half-done in a plan-mode chat of its own. Its plan
leads with what it found, and **Live now** tells you when it needs you.

[Look on my behalf →](docs/decision-engine.md#look-on-my-behalf)

</td>
<td width="50%">
  <a href="docs/decision-engine.md#look-on-my-behalf"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/plan.poster.jpg"><source srcset="docs/assets/readme-features/plan.webp" type="image/webp"><img src="docs/assets/readme-features/plan.poster.jpg" alt="Your chat about the 11-21 duplicate rows cites two vault notes while Live now marks VIKI's ingest-pipeline chat Needs you, waiting for plan approval; the plan leads with what it found, Approve makes the change and runs python -m pytest -q: 14 passed, and the chat's Home reads Done" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Worker chats

VIKI splits a big change across worker chats, up to three at once, each in a worktree it made, then
reads their results back. Turn it on in **Settings › Chat › Worker chats**.

[Worker chats →](docs/decision-engine.md#chats-viki-starts)

</td>
<td width="50%">
  <a href="docs/decision-engine.md#chats-viki-starts"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/workers.poster.jpg"><source srcset="docs/assets/readme-features/workers.webp" type="image/webp"><img src="docs/assets/readme-features/workers.poster.jpg" alt="In the chat Ingest 1.4 release, the user asks VIKI to split the 1.4 work into three parallel pieces; VIKI makes three worktrees and starts a worker chat in each, Live now lists the three workers running, and Decision's Running chats shows each one with Open and Stop; VIKI then reads their results back: 14 tests passed, a regression test that fails on main and passes with the fix, and a release-notes draft, with nothing pushed" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Your shell and any coding agent

Start your shell, or any of 19 known coding agents you have installed, such as Codex, Gemini CLI or
OpenCode ([all 19](#supported-agents)), as a tab in the project or worktree you choose. Each tab,
and its row in **Live now**, shows whether the program is working, waiting for you or ready; for an
agent that reports no status of its own, that mark is a guess from its output.

[Terminals →](docs/using-the-app.md#terminals)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#terminals"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/terminals.poster.jpg"><source srcset="docs/assets/readme-features/terminals.webp" type="image/webp"><img src="docs/assets/readme-features/terminals.poster.jpg" alt="In this demo the agents are stand-in programs, and a caption says so; no real agent runs. The terminal button beside New session opens a menu with Shell, Claude Code, Codex, Gemini CLI and OpenCode, More agents with fifteen more to get, and Run in ingest-pipeline's retry-fix worktree; a Codex tab opens there, and when the stand-in asks whether to run the test suite, the tab and its Live now row show Needs input; a Shell tab beside it lists the last three commits; after yes, the stand-in runs python -m pytest -q: 14 passed, and both terminals read Ready" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Your Bot team

Add the core team of seven, Chief to Checker, from the left sidebar. Each Bot's **Home** shows its
Kanban cards and the ones waiting on you; **Files** shows its memory, skills and what it wrote.

[Your team →](docs/bots.md#your-team)

</td>
<td width="50%">
  <a href="docs/bots.md#your-team"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/bots.poster.jpg"><source srcset="docs/assets/readme-features/bots.webp" type="image/webp"><img src="docs/assets/readme-features/bots.poster.jpg" alt="The left sidebar lists the core team; Chief's chat opens with its Home in the right sidebar, where the user approves Confirm the 1.4 release scope and the closed cards say Checker passed; Files shows Chief's memory and skills and the four cards written by Chief" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bot thread with Chief

Give Chief one outcome in a shared Bot thread. Bots hand the work along until Checker reports PASS
with evidence, or the thread needs you.

[Shared Bot threads →](docs/bots.md#shared-bot-threads)

</td>
<td width="50%">
  <a href="docs/bots.md#shared-bot-threads"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/botthread.poster.jpg"><source srcset="docs/assets/readme-features/botthread.webp" type="image/webp"><img src="docs/assets/readme-features/botthread.poster.jpg" alt="A Bot thread with Chief, Engineer and Checker: the user asks Chief to ship the resume-from-offset fix this week, Engineer's fix passes all 14 tests, and Checker's PASS finishes the thread" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bots work on their own

In a project you switch to **Bots work on their own**, code cards start by themselves and run in
auto mode. Engineer works in the card's own worktree, Checker checks it against **Done when**, then
VIKI Agent pushes the checked commit and opens a draft pull request without asking. Merging stays
yours.

[Bots guide →](docs/bots.md#kanban)

</td>
<td width="50%">
  <a href="docs/bots.md#kanban"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/kanban.poster.jpg"><source srcset="docs/assets/readme-features/kanban.webp" type="image/webp"><img src="docs/assets/readme-features/kanban.poster.jpg" alt="ingest-pipeline's project settings switch on Bots work on their own; on Kanban, the code card Resume retries from the saved offset starts by itself and moves to Working while Engineer fixes it in the card's worktree, Checker passes it with 4 of 4 done, and the card reads Draft PR opened by itself, In review" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Projects

See every worktree of a project with its stage and next step. One button takes it from **Publish
draft PR** to **Merge #N** and cleanup; the chat's **Work** tab shows the pull request's checks.

[Projects →](docs/using-the-app.md#projects)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#projects"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/projects.poster.jpg"><source srcset="docs/assets/readme-features/projects.webp" type="image/webp"><img src="docs/assets/readme-features/projects.poster.jpg" alt="The Projects tree lists ingest-pipeline's retry-fix worktree; its page shows the diff of ingest/loader.py, commits it and publishes draft pull request #42; the worktree chat's Work tab shows #42 with 2 checks passed, its changes, its commit and the branch tree; then the page merges #42 and removes the worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Vault knowledge

Keep notes, sources and maps in a Markdown vault: your own, or a ready-made one from **Start with
VIKI**. Chats read the notes they need and list them as sources.

[The Vault view →](docs/using-the-app.md#the-vault-view)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#the-vault-view"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/vault.poster.jpg"><source srcset="docs/assets/readme-features/vault.webp" type="image/webp"><img src="docs/assets/readme-features/vault.poster.jpg" alt="The Vault front page with seven knowledge notes; the user opens Retries resume from the saved offset, not from the start, then asks a chat what caused the duplicate rows on 11-21, and the reply reads that note and the incident note and lists both as sources; the Files tab's Vault view marks the incident note as read, and it opens as a tab beside the chat" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Tabs and panes

Chats, files and terminals open as tabs. Drag a tab to a pane's edge to show up to four side by
side.

[Tabs and panes →](docs/using-the-app.md#tabs-and-panes)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#tabs-and-panes"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/panes.poster.jpg"><source srcset="docs/assets/readme-features/panes.webp" type="image/webp"><img src="docs/assets/readme-features/panes.poster.jpg" alt="Three chats open as tabs: Ingest 1.4 release, Incident 11-21 evidence and Retry plan; the user asks Retry plan to note the saved-offset fix in the release notes, drags its tab into a second pane while it answers; loader.py from the Files tab opens there as a preview tab, Keep open keeps it, and a terminal opens as a tab" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Routines

Save a prompt as a routine, test it, then put it on a schedule. Routines run while VIKI Agent is
open.

[Routines →](docs/using-the-app.md#routines)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#routines"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/routines.poster.jpg"><source srcset="docs/assets/readme-features/routines.webp" type="image/webp"><img src="docs/assets/readme-features/routines.poster.jpg" alt="The routine Morning load check shows its profile, vault, first message and next runs; Test run comes back Tested with a Done run in its history, and Enable puts it on the schedule" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Choose the model

Use your Claude plan, or pick another tool-calling model for a chat: one routed through Magpie, or
a local or cloud endpoint you connect directly.

[Using your own model →](docs/using-the-app.md#using-your-own-model)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#using-your-own-model"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/models.poster.jpg"><source srcset="docs/assets/readme-features/models.webp" type="image/webp"><img src="docs/assets/readme-features/models.poster.jpg" alt="The message box's model menu lists a Magpie model, a local Llama server and a cloud API; after choosing the local server, the reply says the chat runs on llama3.1-70b-instruct" width="100%" /></picture></a>
</td>
</tr>
</table>

**Also in the box:**

- **[Live now](docs/using-the-app.md#live-now)**: the chats, Bot turns and routine runs this window
  is running, at the top of the left sidebar.
- **[Several Claude accounts](docs/configuration.md#several-claude-accounts)**: pick one for each
  project, vault, Bot or chat.
- **[Issues to worktrees](docs/using-the-app.md#issues)**: a project's open GitHub issues, read
  through your own `gh`, each one a click from a new worktree.
- **[Worktree cleanup](docs/using-the-app.md#worktree-cleanup)**: once a worktree VIKI made sits
  idle, VIKI removes it if its merge is proven, keeps it while its pull request is open, and
  otherwise archives it for 30 days.
- **[Hands-free voice](docs/using-the-app.md#hands-free-voice-conversation)**: talk with VIKI and
  hear replies read aloud, or dictate.
- **[Decision model](docs/decision-engine.md#what-jev-contributes)**: JEV, TypeSafe's optional
  assessment model, with its own key; you choose what leaves this computer.
- **[Learning you can inspect](docs/decision-engine.md#learning)**: Decision adapts to your
  feedback without retraining Claude or JEV; inspect, turn off or reset it.
- **[Drafts for your review](docs/concepts.md#grants-for-drafts-and-starts)**: skills, literature
  notes, retrospectives and better Decision questions that VIKI proposes.
- **[Messaging](docs/messaging.md)**: optional Slack, Discord and Mattermost bridges.

## Supported agents

Choose **Claude Code** or **Codex** beside the message box in a new chat. Both use the same
conversation view, vault and project controls, and tool activity. To take recent messages to the other
agent, open the agent menu in an existing chat and choose **Continue with Codex** or
**Continue with Claude Code**. Your next send includes up to six recent exchanges as context.
Your draft stays unchanged and you continue in the same tab.

In a terminal tab, you can start your shell or any of these 19 installed coding agents.

<p>
  <a href="https://claude.com/claude-code"><kbd><img src="frontend/public/logos/agents/claude.svg" alt="" width="16" height="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://github.com/openai/codex"><kbd><img src="frontend/public/logos/agents/codex.svg" alt="" width="16" height="16" valign="middle" /> Codex</kbd></a> &nbsp;
  <a href="https://github.com/google-gemini/gemini-cli"><kbd><img src="frontend/public/logos/agents/gemini.png" alt="" width="16" height="16" valign="middle" /> Gemini CLI</kbd></a> &nbsp;
  <a href="https://opencode.ai"><kbd><img src="frontend/public/logos/agents/opencode.png" alt="" width="16" height="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://github.com/github/copilot-cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="frontend/public/logos/agents/copilot-dark.svg"><img src="frontend/public/logos/agents/copilot.svg" alt="" width="16" height="16" valign="middle" /></picture> GitHub Copilot CLI</kbd></a> &nbsp;
  <a href="https://cursor.com/cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="frontend/public/logos/agents/cursor-dark.svg"><img src="frontend/public/logos/agents/cursor.svg" alt="" width="16" height="16" valign="middle" /></picture> Cursor CLI</kbd></a> &nbsp;
  <a href="https://aider.chat"><kbd><img src="frontend/public/logos/agents/aider.png" alt="" width="16" height="16" valign="middle" /> Aider</kbd></a> &nbsp;
  <a href="https://github.com/block/goose"><kbd><img src="frontend/public/logos/agents/goose.png" alt="" width="16" height="16" valign="middle" /> Goose</kbd></a> &nbsp;
  <a href="https://ampcode.com"><kbd><img src="frontend/public/logos/agents/amp.svg" alt="" width="16" height="16" valign="middle" /> Amp</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="frontend/public/logos/agents/qwen.png" alt="" width="16" height="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://github.com/MoonshotAI/kimi-cli"><kbd><img src="frontend/public/logos/agents/kimi.png" alt="" width="16" height="16" valign="middle" /> Kimi Code</kbd></a> &nbsp;
  <a href="https://github.com/charmbracelet/crush"><kbd><img src="frontend/public/logos/agents/crush.png" alt="" width="16" height="16" valign="middle" /> Crush</kbd></a> &nbsp;
  <a href="https://cline.bot"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="frontend/public/logos/agents/cline-dark.svg"><img src="frontend/public/logos/agents/cline.svg" alt="" width="16" height="16" valign="middle" /></picture> Cline</kbd></a> &nbsp;
  <a href="https://www.augmentcode.com"><kbd><img src="frontend/public/logos/agents/auggie.svg" alt="" width="16" height="16" valign="middle" /> Auggie</kbd></a> &nbsp;
  <a href="https://factory.ai"><kbd><img src="frontend/public/logos/agents/droid.svg" alt="" width="16" height="16" valign="middle" /> Droid</kbd></a> &nbsp;
  <a href="https://github.com/NousResearch/hermes-agent"><kbd><img src="frontend/public/logos/agents/hermes.png" alt="" width="16" height="16" valign="middle" /> Hermes Agent</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="frontend/public/logos/agents/vibe.png" alt="" width="16" height="16" valign="middle" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://kilocode.ai"><kbd><img src="frontend/public/logos/agents/kilo.svg" alt="" width="16" height="16" valign="middle" /> Kilo Code</kbd></a> &nbsp;
  <a href="https://www.codebuff.com"><kbd><img src="frontend/public/logos/agents/codebuff.png" alt="" width="16" height="16" valign="middle" /> Codebuff</kbd></a>
</p>

Each icon comes from the agent maker's own site: [where each one comes from](docs/agent-logos.md).

## Bring your own model

Claude Code uses the sign-in, instructions, skills, hooks and permissions it applies in that
folder. **Settings › Providers › Chat models for Claude Code** also connects Claude Code to a tool-calling model
through Magpie or directly through a Chat Completions, Responses API or Anthropic Messages
endpoint. A local model server keeps inference on your computer.

Codex uses the installed Codex CLI. Open **Settings › Providers › Codex** and select
**Sign in with ChatGPT** to use its separate profile in VIKI Agent. Set each agent’s permissions
in **Settings › Chat**. New Codex chats start with **Full access**, even in protected
and read-only vaults. Codex can use your account’s files and network without asking.
Choose **Ask for approval** or **Approve for me** to start with a sandbox.
See the [chat and permission guide](docs/using-the-app.md#chat-and-approve-work).

## Download

| Platform | Download |
|---|---|
| Windows 11 x64 | [viki-agent-windows-x64-setup.exe](https://github.com/takehiro177/VIKI-Agent/releases/latest/download/viki-agent-windows-x64-setup.exe) |
| macOS, Apple silicon | [viki-agent-macos-arm64.dmg](https://github.com/takehiro177/VIKI-Agent/releases/latest/download/viki-agent-macos-arm64.dmg) |
| Linux x64 (.deb), glibc 2.28+ | [viki-agent-linux-amd64.deb](https://github.com/takehiro177/VIKI-Agent/releases/latest/download/viki-agent-linux-amd64.deb) |

- **Windows:** run the downloaded setup. It adds Start menu and desktop shortcuts.
- **macOS:** drag VIKI Agent to Applications.
- **Linux:** `sudo apt install ./viki-agent-linux-amd64.deb`, then open VIKI Agent from the app
  menu.
- **Linux on aarch64:** no installer yet; [build it from source](#set-up-viki-agent).

These builds are unsigned: [Known issues](docs/known-issues.md#viki-agents-own-window-and-installers)
has the steps Windows and macOS ask for on first open. VIKI Agent shows a notice when a newer
release is ready: download it, quit VIKI Agent, then run the new installer. Questions and bugs go
to the [Issues page](https://github.com/takehiro177/VIKI-Agent/issues).

## Set up VIKI Agent

Clone the repository and run these commands from its root:

```sh
git clone https://github.com/takehiro177/VIKI-Agent
cd VIKI-Agent
uv sync
npm --prefix frontend ci
npm --prefix frontend run build
uv run viki-agent
```

You need Python 3.14 or newer, uv, Node.js 24 with npm and a Chromium-family browser, on Windows 11,
Apple-silicon macOS or Linux (x86_64 or aarch64, glibc 2.28 or later). A source checkout runs the
Claude Code that `uv sync` installs. To use Codex, install Codex CLI 0.166.0 or later. For
Magpie, run `uv run python scripts/prepare_magpie.py` once.
[Full setup](docs/getting-started.md) covers the optional Electron window and the drives that note
saves, worktrees and Git actions need.

## Documentation

Start with the [visual guide](https://takehiro177.github.io/VIKI-Agent/) or the
[manuals](docs/README.md): [Getting started](docs/getting-started.md) ·
[Using the app](docs/using-the-app.md) · [Product concepts](docs/concepts.md) ·
[Decision](docs/decision-engine.md) · [Bots](docs/bots.md) · [Configuration](docs/configuration.md) ·
[Sessions and data](docs/sessions-and-data.md) · [Security](docs/security.md) ·
[Troubleshooting](docs/troubleshooting.md) · [Known issues](docs/known-issues.md) ·
[Messaging](docs/messaging.md) · [Mattermost](docs/mattermost.md).

<details>
<summary>About the VIKI name</summary>

<img width="100%" alt="VIKI — Virtual Interactive Kinetic Intelligence" src="docs/assets/original-banner.png" />

</details>

## Sponsor VIKI Agent

VIKI Agent is free, open source and developed independently. If it saves you time, please
consider [sponsoring it on GitHub](https://github.com/sponsors/takehiro177). A sponsorship is a
donation: it comes with no rewards, goods or services, and VIKI Agent is the same for everyone.
Public sponsors appear on the [GitHub Sponsors page](https://github.com/sponsors/takehiro177).

## License

VIKI Agent is free software: you can redistribute it and modify it under the terms of the
[GNU Affero General Public License](LICENSE) as published by the Free Software Foundation, either
version 3 of the License or, at your option, any later version. You may use it for any purpose,
at work included. If you distribute a modified version, or let other people use one over a
network, you must offer them its source code under the same license.

VIKI Agent comes without any warranty, as the license's sections 15 and 16 state: no copyright
holder is liable for damages arising from its use, as far as the law allows.

Copyright (C) 2026 VIKI Agent contributors.

### Third-party software and trademarks

Third-party components keep their own licenses and notices. Claude Code is Anthropic's software,
not part of VIKI Agent, and Anthropic's terms govern its use: a source checkout runs the copy the
Claude Agent SDK installs, and other builds run the Claude Code you install. Your model
providers' terms govern your model usage, including Anthropic's terms for using a Claude plan
with other applications, and the providers can change those terms. VIKI Agent is an independent
project and is not affiliated with, endorsed by or sponsored by Anthropic. Claude and
Claude Code are trademarks of Anthropic, PBC. The other agent names, logos and icons under
[Supported agents](#supported-agents) are trademarks of their respective owners. VIKI Agent shows
them only to identify those agents and starts an agent only when you have installed it; it is not
affiliated with, endorsed by or sponsored by their owners. [Where each icon comes
from](docs/agent-logos.md).

## Contributing

Contributions are welcome. External contributions require acceptance of the
[Contributor License Agreement](CLA.md) before merge. Contributors keep ownership and grant the
Project Owner copyright and patent rights, including commercial relicensing rights. Using the app
does not require a CLA. See [Contributing](CONTRIBUTING.md) for the acceptance process.

For the CLA, the Project Owner is the holder of the owner account for the
[canonical repository](https://github.com/takehiro177/VIKI-Agent), as identified in the
README revision accepted by the contributor.
