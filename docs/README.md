# VIKI Agent documentation

People across an organization can [share one Markdown vault through Git](using-the-app.md#share-a-vault-through-git).
Record what your team knows, what it decided and why. A chat can use those notes to
compare approaches, explain a past decision or write a test.
The Decision Engine can suggest a next step or start work you’ve authorized. On Kanban,
Chief assigns work to specialist Bots and Checker checks the result.

1. Start with [Getting started](getting-started.md) to set up Claude Code or Codex.
2. See [Chat and approve work](using-the-app.md#chat-and-approve-work) to choose an agent,
   resume a chat and review changes.
3. Open the [Decision guide](decision-engine.md) to set what VIKI watches, what it may share,
   and what work it may start. In the app, **Decision** is the icon in the left sidebar's row.

For the relationship between profiles, Bots, routines and chat agents, start with
[How VIKI Agent works](concepts.md#how-profiles-bots-and-routines-fit-together). For common
workflow questions, see:

- [Chat or Chief](bots.md#choose-chat-chief-or-a-specialist)
- [Where goals come from](decision-engine.md#where-goals-come-from)
- [Proactive examples](decision-engine.md#examples-of-proactive-work)

## Set up and use the app

| Guide | What it covers |
|---|---|
| [Getting started](getting-started.md) | Source installation, the browser window, VIKI Agent’s own desktop window, voice and optional local builds |
| [Using VIKI Agent](using-the-app.md) | Chats, permissions, vaults, notes, projects with worktrees and pull requests, terminals, Bots, routines and Decision |
| [Decision](decision-engine.md) | The Decision Engine: what it watches, goals, proactive examples, the launcher, grants, sharing and learning |
| [Configuration](configuration.md) | Launch settings, app data, saved messaging setup and CLI discovery |

## Keep control of work and data

| Guide | What it covers |
|---|---|
| [Sessions and data](sessions-and-data.md) | Conversation ownership, history, exports, backups and Reset |
| [Security and privacy](security.md) | Project trust, model sharing, chat permissions and storage boundaries |
| [Known issues and limits](known-issues.md) | Limits you may run into |
| [Troubleshooting](troubleshooting.md) | Setup failures, recovery and diagnostics |

## Bots and messaging

| Guide | What it covers |
|---|---|
| [Bots](bots.md) | Choosing Chat or Chief, profile-backed conversations, card pickup, routines, Kanban and results |
| [Mattermost mobile access](mattermost.md) | Chat with VIKI from the Mattermost mobile app, plus optional Bot result notices |
| [Slack and Discord messaging](messaging.md) | Setup, text chat and approvals for Slack or Discord direct messages |

Without a message from you, a Bot starts through a routine (on its schedule, or under Decision's
**Start Bots' work**), [the Checker launcher](security.md#the-checker-launcher),
[the card starter](security.md#the-card-starter) or
[the card healer](security.md#the-card-healer), which can retry a failed run once and ask
Ops for help if the retry fails. Kanban respects an explicit stop. After a PASS, an
eligible project can open a draft pull request automatically. You decide when to merge.
Apart from the notice of a Bot whose delivery you turned on, VIKI does not send
to your phone or message other chats or people.

Messaging is configured separately. Keep the desktop host awake and the app running when you use
a messaging bridge.

## Explore

- [Guide](index.html)
- [How VIKI Agent works](concepts.md)
