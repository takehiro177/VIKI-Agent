<div align="center">

<a href="https://takehiro177.github.io/VIKI-Agent/">
  <img src="docs/assets/brand-mark.png" alt="VIKI Agent logo" width="120" height="120" />
</a>

# VIKI Agent

**The Decision Engine for an autonomous software factory**

[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-1f1f1f?style=flat-square)](LICENSE)
[![Python 3.14 or newer](https://img.shields.io/badge/python-3.14%2B-1f1f1f?style=flat-square&logo=python&logoColor=white)](docs/getting-started.md#what-you-need)
[![Platforms: Windows, macOS and Linux](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-1f1f1f?style=flat-square)](docs/getting-started.md#what-you-need)
[![Documentation: guide](https://img.shields.io/badge/docs-guide-1f1f1f?style=flat-square)](https://takehiro177.github.io/VIKI-Agent/)
[![Pull requests welcome](https://img.shields.io/badge/PRs-welcome-1f1f1f?style=flat-square)](CONTRIBUTING.md)
[![Sponsor VIKI Agent on GitHub](https://img.shields.io/badge/sponsor-VIKI%20Agent-1f1f1f?style=flat-square&logo=githubsponsors&logoColor=ea4aaa)](https://github.com/sponsors/takehiro177)
[![FOSSA license scan](https://app.fossa.com/api/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent.svg?type=shield&issueType=license)](https://app.fossa.com/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent?ref=badge_shield&issueType=license)
[![FOSSA security scan](https://app.fossa.com/api/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent.svg?type=shield&issueType=security)](https://app.fossa.com/projects/git%2Bgithub.com%2Ftakehiro177%2FVIKI-Agent?ref=badge_shield&issueType=security)

[The vision](docs/concepts.md#the-vision) · [Download](#download) ·
[Guide](https://takehiro177.github.io/VIKI-Agent/) ·
[Get started](docs/getting-started.md) · [Manual](docs/using-the-app.md) ·
[Security model](docs/security.md) · [Sponsor](https://github.com/sponsors/takehiro177)

</div>

AI writes code faster than an organization can decide what to build, why, and which trade-offs
to accept. Those decisions stay in separate chats. The next session starts without them, and
someone answers the same question again.

VIKI Agent gives people, chats and Bots one shared **vault** of what your organization knows,
what it decided and why. Its **Decision Engine** works out what needs to happen next, then
suggests it, plans it or starts it within the limits you set. **Bots** carry the work to a
checked result and bring you the calls that need human judgment. It runs on your computer and
puts **Claude Code** and **Codex** to work together: in one chat, either can hand the other a part
of the job or check its change.

## How it works

An autonomous software factory needs collective memory, decision intelligence and proactive
execution. [The vision](docs/concepts.md#the-vision) explains why, and lists what VIKI Agent
does for each today.

<a href="docs/concepts.md#the-vision"><img src="docs/assets/diagrams/factory-line.svg" alt="People share one VIKI vault through Git. The Decision Engine reads active project titles and due tasks from the vault, works out the next step, then suggests, plans or starts it. The Chief Bot assigns a Kanban card to a specialist Bot, which can use the knowledge and decisions in the vault. The Verifier Bot checks each requirement and sends gaps back to the specialist. VIKI Agent runs the saved proof command before and after an authorized merge. Your answers go back into the vault." width="100%" /></a>

## Features

These scripted examples use sample data.

<table>
<tr>
<td colspan="2">

<h3>Collective memory</h3>

A decision made once is there for the next person, chat and Bot.

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Knowledge and decisions

Keep one Markdown vault in a private Git repository your organization shares. A vault made
with **Start with VIKI** keeps each decision as a note: the person's words, the reason and
the options they turned down. Chats and Bots look there before they ask you. Ask why a design
was chosen and a chat can cite the notes behind the answer.

[Keep a decision](docs/using-the-app.md#keep-a-decision) · [Share a vault through Git](docs/using-the-app.md#share-a-vault-through-git)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#the-vault-view"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/vault.poster.jpg"><source srcset="docs/assets/readme-features/vault.webp" type="image/webp"><img src="docs/assets/readme-features/vault.poster.jpg" alt="A chat about duplicate imports cites the saved offset rule and the incident report. The reader opens the original vault note." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td colspan="2">

<h3>Decision intelligence</h3>

The Decision Engine recognizes when action is needed, works out what should happen next
and tells you why.

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Decision Engine

The Decision Engine watches your active projects, due tasks, cards, chats and repositories.
When a project stalls, a task slips or a new commit lands, it decides whether to stay quiet,
suggest a step, prepare a plan or start work you allow. **Why now** gives the reason. The
optional Decision model also weighs each item against your goals, and each due task and card
against what you have already decided.

[Decision guide](docs/decision-engine.md) · [Where goals come from](docs/decision-engine.md#where-goals-come-from)

</td>
<td width="50%">
  <a href="docs/decision-engine.md"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/decision.poster.jpg"><source srcset="docs/assets/readme-features/decision.webp" type="image/webp"><img src="docs/assets/readme-features/decision.poster.jpg" alt="VIKI flags uncommitted changes in ingest-pipeline during quiet hours and offers Take a look." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### What VIKI sees

One picture of the work in flight: chats, terminals, worktrees, pull requests, cards,
checks, approvals and tasks. VIKI counts them all and lists the ones that need you, such as
a blocked card's question or an overdue task.

[What VIKI sees](docs/decision-engine.md#what-viki-sees)

</td>
<td width="50%">
  <a href="docs/decision-engine.md#what-viki-sees"><img src="docs/assets/shots/decision-sees.jpg" alt="What VIKI sees counts three chats, one worktree, one pull request, six cards and three tasks. It lists a question about the release window and an overdue task to review timeout logs." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### A plan before you ask

While you work on something else, VIKI investigates in its own plan-mode chat. It can look
over changes left half done or propose next steps for a stalled project. Read what it found,
then approve the plan or keep planning. Nothing changes before you approve.

[Look on my behalf](docs/decision-engine.md#look-on-my-behalf) · [Plan next steps for my projects](docs/decision-engine.md#plan-next-steps-for-my-projects)

</td>
<td width="50%">
  <a href="docs/decision-engine.md#look-on-my-behalf"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/plan.poster.jpg"><source srcset="docs/assets/readme-features/plan.webp" type="image/webp"><img src="docs/assets/readme-features/plan.poster.jpg" alt="The user opens a plan under Needs you and approves it. The chat shows icons for the file edit and the test run." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td colspan="2">

<h3>Proactive execution</h3>

Bots carry work to a checked result within the boundaries you set. A call that needs human
judgment comes back to you.

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bots work on their own

Turn on **Bots work on their own** in a trusted project and its code cards start by
themselves. A specialist Bot makes the change in the card's own worktree. Verifier tests each
requirement and sends gaps back for repair. You review the change and decide when to merge.

To let proven work merge by itself, save a proof command under **Prove and merge**. VIKI Agent
then runs your project's checks before and after the merge.

[Kanban](docs/bots.md#kanban) · [Verifier](docs/bots.md#verifier)

</td>
<td width="50%">
  <a href="docs/bots.md#kanban"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/kanban.poster.jpg"><source srcset="docs/assets/readme-features/kanban.webp" type="image/webp"><img src="docs/assets/readme-features/kanban.poster.jpg" alt="Project settings show automatic work and a proof command. The retry card moves from Working to Being verified, shows Proven during project checks, then Merged." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Questions only a person can settle

A Bot that reaches a call it should not make stops at one question, with the options and the
one it recommends. Answer on Kanban and the Bot carries on. Your words go on the card, so
the next Bot reads them too.

[Answer a card](docs/bots.md#kanban)

</td>
<td width="50%">
  <a href="docs/bots.md#kanban"><img src="docs/assets/shots/needs-you.jpg" alt="Needs you shows one blocked card from Chief. When should we release the retry fix? This week is recommended, next week allows more time for testing, or you reply in your own words." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Your Bot team

Chief turns a request into cards for the right Bots. Specialists handle research, writing,
engineering and desk work. Ops gets stalled cards moving again, and Verifier tests the
result. Each card carries its request, evidence and handoffs, so one Bot can continue where
another stopped.

[Your team](docs/bots.md#your-team)

</td>
<td width="50%">
  <a href="docs/bots.md#your-team"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/bots.poster.jpg"><source srcset="docs/assets/readme-features/bots.webp" type="image/webp"><img src="docs/assets/readme-features/bots.poster.jpg" alt="The seven Bots appear in the sidebar. Chief has a question about the release window under Needs you. Files shows the Bot’s skills." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### A shared thread with Chief

Ask Chief for one outcome in a shared thread. Follow the handoffs and read the evidence for
each requirement. Verifier reports **PROVEN** when every item passes.

[Shared Bot threads](docs/bots.md#shared-bot-threads)

</td>
<td width="50%">
  <a href="docs/bots.md#shared-bot-threads"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/botthread.poster.jpg"><source srcset="docs/assets/readme-features/botthread.webp" type="image/webp"><img src="docs/assets/readme-features/botthread.poster.jpg" alt="Chief hands the retry fix to Engineer. Verifier reports PROVEN with evidence for both requirements in the shared thread." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### A worktree for a project chat

Pick a project under **Work in**, and your first **Send** gives the chat its own worktree
and branch. The right sidebar's **Work** tab shows its changes, commits and pull request,
and VIKI Agent cleans the worktree up once its work is proven merged.

[New worktree](docs/using-the-app.md#new-worktree)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#new-worktree"><img src="docs/assets/readme-features/worktree.poster.jpg" alt="The retry-fix chat shows the new regression test and loader changes in the Work tab." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Projects

See the status of each worktree, inspect the changes and open the related chat. In project
settings, choose whether Bots can start work on code cards.

[Projects](docs/using-the-app.md#projects)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#projects"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/projects.poster.jpg"><source srcset="docs/assets/readme-features/projects.webp" type="image/webp"><img src="docs/assets/readme-features/projects.poster.jpg" alt="The ingest-pipeline project lists the retry-fix worktree. Its Changes tab shows the diff for loader.py." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Routines

Save a prompt as a routine, test it, then put it on a schedule. Routines run while VIKI
Agent is open.

[Routines](docs/using-the-app.md#routines)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#routines"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/routines.poster.jpg"><source srcset="docs/assets/readme-features/routines.webp" type="image/webp"><img src="docs/assets/readme-features/routines.poster.jpg" alt="A test run of Morning load check completes. The user enables its schedule." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td colspan="2">

<h3>Your agents, models and window</h3>

Agents and models keep improving, and the prompts and workflows built around their limits
matter less each time. What to build, why and when still decides the result. Your vault, cards
and evidence stay when you switch.

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Your shell and 19 coding agents

Start your shell, or any of 19 known coding agents you have installed, such as Codex, Gemini
CLI or OpenCode ([all 19](#supported-agents)), as a tab in the project or worktree you
choose. Each tab, and its row in the left sidebar, shows whether the program is working,
waiting for you or ready, as far as its output tells.

[Terminals](docs/using-the-app.md#terminals)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#terminals"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/terminals.poster.jpg"><source srcset="docs/assets/readme-features/terminals.webp" type="image/webp"><img src="docs/assets/readme-features/terminals.poster.jpg" alt="Simulated coding agents demonstrate the terminal menu, a tab waiting for input and a shell running alongside it." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Your model, a local LLM included

Use your Claude plan, or run a chat on another tool-calling model: a cloud API, or a local
LLM such as Ollama or LM Studio. The bundled Magpie routes requests across providers.

[Using your own model](docs/using-the-app.md#using-your-own-model)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#using-your-own-model"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/models.poster.jpg"><source srcset="docs/assets/readme-features/models.webp" type="image/webp"><img src="docs/assets/readme-features/models.poster.jpg" alt="The model menu in the composer lets the user choose a local Llama server for the next reply." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Tabs and panes

Work in up to four chats, files and terminals side by side. Each opens as a tab, and
dragging a tab to a pane's edge splits the window.

[Tabs and panes](docs/using-the-app.md#tabs-and-panes)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#tabs-and-panes"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/panes.poster.jpg"><source srcset="docs/assets/readme-features/panes.webp" type="image/webp"><img src="docs/assets/readme-features/panes.poster.jpg" alt="Two chats appear side by side, one checking the retry fix and the other drafting the release notes." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td colspan="2">

<h3>Claude Code and Codex together</h3>

Hand work from one agent to the other, have one check what the other wrote, or change agents in
the middle of a chat.

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Hand work to the other agent

Ask a Claude Code chat to have Codex write the tests, or ask a Codex chat to bring in Claude
Code. Your chat's agent hands that part over, goes on with its own part and uses the result. A
card with both logos shows the other agent's newest step. Answer its questions there, or open its
chat beside yours.

[Hand work to another agent](docs/using-the-app.md#hand-work-to-another-agent)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#hand-work-to-another-agent"><img src="docs/assets/readme-features/handover.poster.jpg" alt="A Claude Code chat is asked to fix a retry and have Codex write the timeout test. A finished card with both logos shows Codex's result, and Claude Code's answer uses it." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### A check by the other agent

Ask your chat to have its change checked, for example "Have Codex check my change". The agent
that did not write it reads a copy of the folder, with the change as one diff, reports what it
finds and can change nothing.

[Have a change checked](docs/using-the-app.md#have-a-change-checked)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#have-a-change-checked"><img src="docs/assets/readme-features/second-look.poster.jpg" alt="A user asks to have Codex check a change to the loader. The card says Reads a copy, and the reply reports one problem Codex found in ingest/loader.py." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Change agents in one chat

Switch between Claude Code, Codex and GitHub Copilot without starting over. It stays one chat, a line shows
where the agent changed, and the next agent gets what it has not seen. When an agent stops at its
usage limit, choose another agent to continue.

[Choose an agent](docs/using-the-app.md#choose-an-agent)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#choose-an-agent"><img src="docs/assets/readme-features/one-chat.poster.jpg" alt="One chat answered by Claude Code and then by Codex. A line shows where the agent changed, each reply names its agent, and the sidebar row carries both logos." width="100%" /></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Worker chats

An ordinary Claude Code chat can split a change across up to three workers at once, each in
its own worktree, then read their results. In **Settings › Chat › Worker chats**, choose
**Claude Code** or **Codex** for new workers. **Hand work to other agents** and the
chat's own mode set whether their requests come to you or go through auto mode.

[Worker chats](docs/decision-engine.md#chats-viki-starts)

</td>
<td width="50%">
  <a href="docs/decision-engine.md#chats-viki-starts"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme-features/workers.poster.jpg"><source srcset="docs/assets/readme-features/workers.webp" type="image/webp"><img src="docs/assets/readme-features/workers.poster.jpg" alt="A Claude Code chat divides the release into a fix, a regression test and release notes. The sidebar lists three workers, and the chat summarizes their results." width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Between chats

Tell a chat what another one should do, for example "Tell the release chat to rebase on main".
A card shows the whole message, and one click sends it. **Between chats**, in the right sidebar's
**Home** tab, lists the newest messages your chats received from other Claude Code sessions.

[Send another chat a message](docs/using-the-app.md#send-another-chat-a-message) · [Between chats](docs/using-the-app.md#between-chats)

</td>
<td width="50%">
  <a href="docs/using-the-app.md#between-chats"><img src="docs/assets/readme-features/between-chats.poster.jpg" alt="Between chats shows three messages about the timeout, the regression test and the cause of duplicate rows." width="100%" /></a>
</td>
</tr>
</table>

**Also in the box:**

- **[Bots learn what you approve](docs/bots.md#learning)**: a Bot proposes lessons from finished
  work with the evidence quoted, and keeps one only after you apply it.
- **[Drafts for your review](docs/concepts.md#grants-for-drafts-and-starts)**: skills, literature
  notes, retrospectives and better Decision questions that VIKI proposes.
- **[Learning you can inspect](docs/decision-engine.md#learning)**: the Decision Engine adapts to
  your feedback without retraining Claude or JEV. Inspect it, turn it off or reset it.
- **[Decision model](docs/decision-engine.md#what-jev-contributes)**: optional. JEV, TypeSafe's
  model, rates what the Decision Engine notices. It has its own key, and you choose what leaves
  this computer.
- **[What needs you comes first](docs/using-the-app.md#the-live-list)**: the top of the left sidebar
  lists every chat, Bot, card, routine and terminal that waits for you, the longest wait first,
  above what finished and what is working.
- **[Issues to worktrees](docs/using-the-app.md#issues)**: a project's open GitHub issues, read
  through your own `gh`, each one a click from a new worktree.
- **[Several Claude accounts](docs/configuration.md#several-claude-accounts)**: pick one for each
  project, vault, Bot or chat.
- **[Hands-free voice](docs/using-the-app.md#hands-free-voice-conversation)**: talk with VIKI and
  hear replies read aloud, or dictate.
- **[Messaging](docs/messaging.md)**: optional Slack, Discord and Mattermost bridges.

## Supported agents

Choose **Claude Code**, **Codex** or **GitHub Copilot** beside the message box. They share the
conversation view, vault and project controls, and tool activity.
[Choose an agent](docs/using-the-app.md#choose-an-agent) says what carries over when you change.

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
  <a href="https://github.com/MoonshotAI/kimi-code"><kbd><img src="frontend/public/logos/agents/kimi.png" alt="" width="16" height="16" valign="middle" /> Kimi Code</kbd></a> &nbsp;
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

Claude Code chats use the sign-in, instructions, skills, hooks and permissions Claude Code applies
in the chat's folder. In **Settings › Providers** you can also run Claude Code chats on another
model that streams replies and calls tools:

- **A local LLM.** **Connect a local model** has presets for Ollama and LM Studio, and accepts any
  server on this computer that speaks Chat Completions, the Responses API or Anthropic Messages. A
  local model server keeps inference on your computer.
- **A cloud API.** The same three formats, with your own key.

Routing is a separate choice. The bundled Magpie sends requests to the provider or group you set
up, with failover.

Codex uses the installed Codex CLI. Open **Settings › Providers › Codex** and select
**Sign in with ChatGPT** to use its separate profile in VIKI Agent. Set each agent’s permissions
in **Settings › Chat**. Ordinary Codex chats and Codex Bot chats default to **Full access**,
even in protected and read-only vaults. Codex can use your account’s files and network without
asking. Choose **Ask for approval** or **Approve for me** to start ordinary chats in a sandbox.
Codex workers always start in a sandbox.

For GitHub Copilot, select **Sign in with GitHub** in **Settings › Providers**.
New Copilot chats start in **Ask**.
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
Claude Code that `uv sync` installs. For Codex, install Codex CLI 0.166.0 or later. For GitHub
Copilot, install GitHub Copilot CLI 1.0.127 or later. For
Magpie, run `uv run python scripts/prepare_magpie.py` once.
[Full setup](docs/getting-started.md) covers the optional Electron window and the drives that note
saves, worktrees and Git actions need.

## Documentation

Start with the [guide](https://takehiro177.github.io/VIKI-Agent/) or the
[manuals](docs/README.md): [Getting started](docs/getting-started.md) ·
[Using the app](docs/using-the-app.md) · [Product concepts](docs/concepts.md) ·
[Decision](docs/decision-engine.md) · [Bots](docs/bots.md) · [Configuration](docs/configuration.md) ·
[Sessions and data](docs/sessions-and-data.md) · [Security](docs/security.md) ·
[Troubleshooting](docs/troubleshooting.md) · [Known issues](docs/known-issues.md) ·
[Messaging](docs/messaging.md) · [Mattermost](docs/mattermost.md).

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

Third-party components keep their own licenses.
[Third-party software and trademarks](docs/third-party.md) has the notices.

## Contributing

Contributions are welcome. External contributions require acceptance of the
[Contributor License Agreement](CLA.md) before merge. Contributors keep ownership and grant the
Project Owner copyright and patent rights, including commercial relicensing rights. Using the app
does not require a CLA. See [Contributing](CONTRIBUTING.md) for the acceptance process.

For the CLA, the Project Owner is the holder of the owner account for the
[canonical repository](https://github.com/takehiro177/VIKI-Agent), as identified in the
README revision accepted by the contributor.
