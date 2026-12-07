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

VIKI Agent is a local app for proactive coding. **Decision** notices work worth doing and can start
it within the limits you set. **Claude Code** does the work, on the model you bring. A **Bot team**
works your Kanban cards, and a **Markdown vault** keeps what you learn for the next task. In the
app, your assistant is called VIKI, pronounced Vicky (VIK-ee), and you can rename it.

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
Take a look with one click, or let VIKI start it on its own within the grants and daily limits you
set. **Proactive VIKI** starts off; several grants start as **Allowed**, so review **What VIKI may
do** before you turn it on.

[Decision guide →](docs/decision-engine.md)

</td>
<td width="50%">
  <a href="docs/decision-engine.md"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/decision.poster.jpg"><source srcset="docs/assets/readme-features/decision.webp" type="image/webp"><img src="docs/assets/readme-features/decision.poster.jpg" alt="VIKI's launcher shows that ingest-pipeline has uncommitted changes, untouched for a day or more, held for quiet hours; Take a look starts VIKI's plan-mode look and the item clears" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Looks VIKI starts while you work

While you work in your own chat, VIKI looks over code you left half-done in a plan-mode chat of its
own. **Live now** marks it **Needs you**, and its plan leads with what it found, with the evidence
folded under **Details**.

[Look on my behalf →](docs/decision-engine.md#look-on-my-behalf)

</td>
<td width="50%">
  <a href="docs/decision-engine.md#look-on-my-behalf"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/plan.poster.jpg"><source srcset="docs/assets/readme-features/plan.webp" type="image/webp"><img src="docs/assets/readme-features/plan.poster.jpg" alt="Your chat about the 11-21 duplicate rows cites two vault notes while Live now marks VIKI's ingest-pipeline chat Needs you, waiting for plan approval; the plan leads with what it found, Approve makes the change and runs python -m pytest -q: 14 passed, and the chat's Home reads Done" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Worker chats

Ask VIKI for a change too big for one chat, and it splits the work: up to three worker chats run at
once, each in a worktree VIKI made. Watch them under **Live now**, stop any of them, and VIKI reads
their results back when they finish. They stay off until you turn on **Settings › Chat › Worker
chats**.

[Worker chats →](docs/decision-engine.md#chats-viki-starts)

</td>
<td width="50%">
  <a href="docs/decision-engine.md#chats-viki-starts"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/workers.poster.jpg"><source srcset="docs/assets/readme-features/workers.webp" type="image/webp"><img src="docs/assets/readme-features/workers.poster.jpg" alt="In the chat Ingest 1.4 release, the user asks VIKI to split the 1.4 work into three parallel pieces; VIKI makes three worktrees and starts a worker chat in each, Live now lists the three workers running, and Decision's Running chats shows each one with Open and Stop; VIKI then reads their results back: 14 tests passed, a regression test that fails on main and passes with the fix, and a release-notes draft, with nothing pushed" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Your Bot team

Add the core team from the left sidebar: Chief, Ops, Research, Writer, Engineer, Desk and Checker.
A Bot's **Home** lists its Kanban cards by state, and you answer the ones that need you right
there; **Files** shows its memory, skills and what it wrote.

[Your team →](docs/bots.md#your-team)

</td>
<td width="50%">
  <a href="docs/bots.md#your-team"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/bots.poster.jpg"><source srcset="docs/assets/readme-features/bots.webp" type="image/webp"><img src="docs/assets/readme-features/bots.poster.jpg" alt="The left sidebar lists the core team; Chief's chat opens with its Home in the right sidebar, where the user approves Confirm the 1.4 release scope and the closed cards say Checker passed; Files shows Chief's memory and skills and the four cards written by Chief" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bot thread with Chief

Give Chief one outcome in a shared Bot thread, which opens as a tab beside your chats. Bots hand
the work to one another until Checker reports PASS with evidence, or the thread needs you.

[Shared Bot threads →](docs/bots.md#shared-bot-threads)

</td>
<td width="50%">
  <a href="docs/bots.md#shared-bot-threads"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/botthread.poster.jpg"><source srcset="docs/assets/readme-features/botthread.webp" type="image/webp"><img src="docs/assets/readme-features/botthread.poster.jpg" alt="A Bot thread with Chief, Engineer and Checker: the user asks Chief to ship the resume-from-offset fix this week, Engineer's fix passes all 14 tests, and Checker's PASS finishes the thread" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bots work on their own

Bots work the Kanban cards tagged for them. Switch a project to **Bots work on their own**, and its
code cards start by themselves: Engineer works in the card's own worktree, Checker checks it against
**Done when**, and the draft pull request opens by itself. Merging stays yours.

[Bots guide →](docs/bots.md#kanban)

</td>
<td width="50%">
  <a href="docs/bots.md#kanban"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/kanban.poster.jpg"><source srcset="docs/assets/readme-features/kanban.webp" type="image/webp"><img src="docs/assets/readme-features/kanban.poster.jpg" alt="ingest-pipeline's project settings switch on Bots work on their own; on Kanban, the code card Resume retries from the saved offset starts by itself and moves to Working while Engineer fixes it in the card's worktree, Checker passes it with 4 of 4 done, and the card reads Draft PR opened by itself, In review" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Projects

Add a project and see every worktree with its stage and one next step. One button takes a worktree
from **Publish draft PR** to **Merge #N** and cleanup, and its chat's **Work** tab shows the pull
request with its checks, changes and commits.

[Projects →](docs/using-the-app.md#projects)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#projects"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/projects.poster.jpg"><source srcset="docs/assets/readme-features/projects.webp" type="image/webp"><img src="docs/assets/readme-features/projects.poster.jpg" alt="The Projects tree lists ingest-pipeline's retry-fix worktree; its page shows the diff of ingest/loader.py, commits it and publishes draft pull request #42; the worktree chat's Work tab shows #42 with 2 checks passed, its changes, its commit and the branch tree; then the page merges #42 and removes the worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Vault knowledge

Browse your Markdown vault's notes, sources and maps, or let **Start with VIKI** create a ready-made
one. In a chat, Claude Code reads the notes it needs, and the reply lists them as its sources.

[The Vault view →](docs/using-the-app.md#the-vault-view)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#the-vault-view"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/vault.poster.jpg"><source srcset="docs/assets/readme-features/vault.webp" type="image/webp"><img src="docs/assets/readme-features/vault.poster.jpg" alt="The Vault front page with seven knowledge notes; the user opens Retries resume from the saved offset, not from the start, then asks a chat what caused the duplicate rows on 11-21, and the reply reads that note and the incident note and lists both as sources; the Files tab's Vault view marks the incident note as read, and it opens as a tab beside the chat" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Tabs, panes and terminals

Keep chats, files and terminals open as tabs, and show up to four panes side by side: drag a tab
onto a pane's edge to split it. Each pane keeps its own draft and Stop.

[Tabs and panes →](docs/using-the-app.md#tabs-and-panes)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#tabs-and-panes"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/panes.poster.jpg"><source srcset="docs/assets/readme-features/panes.webp" type="image/webp"><img src="docs/assets/readme-features/panes.poster.jpg" alt="Three chats open as tabs: Ingest 1.4 release, Incident 11-21 evidence and Retry plan; the user asks Retry plan to note the saved-offset fix in the release notes, drags its tab into a second pane while it answers; loader.py from the Files tab opens there as a preview tab, Keep open keeps it, and a terminal opens as a tab" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Routines

Save a prompt as a routine with its vault and profile. Test it, then enable its schedule.
Routines run while VIKI Agent is open.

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
  holds with a Claude Code process, at the top of the left sidebar, with a count of the ones that
  need you or failed.
- **[Several Claude accounts](docs/configuration.md#several-claude-accounts)**: add them under
  **Settings › Chat**, then pick one per project, vault, Bot or chat.
- **[Terminals](docs/using-the-app.md#terminals)**: your shell, or any of the 19 coding agents VIKI
  Agent knows that it finds installed, in a tab beside your chats.
- **[Issues to worktrees](docs/using-the-app.md#issues)**: a project's **Issues** tab lists its open
  GitHub issues through your own `gh`, and **New worktree from issue** drafts a worktree with the
  issue as its first message.
- **[Worktree cleanup](docs/using-the-app.md#worktree-cleanup)**: once a worktree VIKI made sits
  idle, VIKI removes it if its merge is proven, keeps it while its pull request is open, and
  otherwise archives it for 30 days with its branch kept.
- **[Hands-free voice](docs/using-the-app.md#hands-free-voice-conversation)**: talk with VIKI and
  hear each reply read aloud, or dictate into the message box.
- **[Decision model](docs/decision-engine.md#what-jev-contributes)**: Decision can also ask JEV,
  TypeSafe's optional assessment model, a separate service with its own key. You choose **What
  leaves this computer**; without a usable key, Decision uses local rules.
- **[Learning you can inspect](docs/decision-engine.md#learning)**: Decision adapts bounded
  parameters from your feedback. It does not retrain Claude or JEV, and you can inspect, turn off
  or reset it.
- **[Drafts for your review](docs/concepts.md#grants-for-drafts-and-starts)**: VIKI proposes
  reusable skills, literature notes for captured sources, retrospectives and better Decision
  questions, each as a draft for you to review.
- **[Messaging](docs/messaging.md)**: optional Slack, Discord and Mattermost bridges.

## Bring your own model

VIKI Agent runs Claude Code, Anthropic's unmodified `claude` executable, with the instructions,
skills, hooks and permissions Claude Code applies in that folder. Choose the model behind it:

- **Claude Code sign-in:** your Claude plan, or an API key or cloud provider you set up in Claude
  Code. VIKI Agent does not open Claude Code's credential file and keeps no copy of your sign-in.
- **Your own model:** in **Settings › Providers › Chat models**, pick a model or routing group from
  Magpie, a third-party model router that VIKI Agent runs for you and that keeps your provider API
  keys, or connect an endpoint directly (Chat Completions, Responses API or Anthropic Messages). The
  model must support tool calling. With a local model server, inference stays on your computer.

Either way, Claude Code runs the tools and asks for your permission, and your model usage is
billed by your own provider, not by VIKI Agent. The window runs locally on Windows, macOS and
Linux, but chats are not offline: Claude Code sends each request to the model provider you use.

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

These builds are unsigned. See
[Known issues](docs/known-issues.md#viki-agents-own-window-and-installers) for the steps Windows
and macOS ask for on first open.

**Updates:** VIKI Agent shows a notice when a newer release is ready. Choose **Download**, quit
VIKI Agent, then run the new installer.

**Support:** open an issue on the [Issues page](https://github.com/takehiro177/VIKI-Agent/issues).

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

A source checkout runs the copy of Claude Code that `uv sync` installs with the Claude Agent SDK.
To use Magpie, run `uv run python scripts/prepare_magpie.py` once. Source setup needs Python 3.14
or newer, uv, Node.js 24 with npm and a Chromium-family browser, on Windows 11, Apple-silicon macOS
or Linux x86_64/aarch64 with glibc 2.28 or later. The optional Electron window removes the browser
requirement: after building the interface, run `npm --prefix desktop ci` and
`npm --prefix desktop start`. On Linux, first give Electron's sandbox helper the permissions in
[Known issues](docs/known-issues.md#viki-agents-own-window-and-installers).
[Full setup](docs/getting-started.md) also covers the drives that note saves and worktrees need.

## Documentation

Start with the [visual guide](https://takehiro177.github.io/VIKI-Agent/) or browse the
[manuals](docs/README.md).

| Guide | What it covers |
|---|---|
| [Getting started](docs/getting-started.md) | Requirements, installation, first launch and shutdown |
| [Using the app](docs/using-the-app.md) | Chats, permissions, notes, code, worktrees and Decision's controls |
| [Product concepts](docs/concepts.md) | Profiles, Bots, routines, Decision, JEV, Claude Code and the vault |
| [Decision](docs/decision-engine.md) | JEV's role, goals, proactive examples, grants, sharing and learning |
| [Bots](docs/bots.md) | The core team, Chat or Chief, Bot threads, card pickup, routines and results |
| [Configuration](docs/configuration.md) | Settings, environment, limits and data locations |
| [Sessions and data](docs/sessions-and-data.md) | Conversation records, archives, exports and recovery |
| [Security](docs/security.md) | Trust boundaries, permissions and protection limits |
| [Troubleshooting](docs/troubleshooting.md) | Symptoms, repairs and diagnostic sharing |
| [Known issues](docs/known-issues.md) | Limits you may run into |
| [Messaging](docs/messaging.md) | Optional Slack and Discord bridges and their boundaries |
| [Mattermost](docs/mattermost.md) | Connection setup and routine delivery |

<details>
<summary>About the VIKI name</summary>

<img width="100%" alt="VIKI — Virtual Interactive Kinetic Intelligence" src="docs/assets/original-banner.png" />

</details>

## Sponsor VIKI Agent

VIKI Agent is free, open source and developed independently. If it saves you time, please
consider [sponsoring it on GitHub](https://github.com/sponsors/takehiro177), monthly or once.
Donations fund new features, fixes and testing on Windows, macOS and Linux. A sponsorship is a
donation: it comes with no rewards, goods or services, and VIKI Agent is the same for everyone.
Thank you to everyone who sponsors; public sponsors appear on the
[GitHub Sponsors page](https://github.com/sponsors/takehiro177).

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
Claude Code are trademarks of Anthropic, PBC.

## Contributing

Contributions are welcome. External contributions require acceptance of the
[Contributor License Agreement](CLA.md) before merge. Contributors keep ownership and grant the
Project Owner copyright and patent rights, including commercial relicensing rights. Using the app
does not require a CLA. See [Contributing](CONTRIBUTING.md) for the acceptance process.

For the CLA, the Project Owner is the holder of the owner account for the
[canonical repository](https://github.com/takehiro177/VIKI-Agent), as identified in the
README revision accepted by the contributor.
