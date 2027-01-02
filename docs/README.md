# VIKI Agent documentation

VIKI Agent is the Decision Engine for an autonomous software factory. Your organization keeps
what it knows, what it decided and why in one Markdown vault,
[shared through Git](using-the-app.md#share-a-vault-through-git). The Decision Engine works out
what needs to happen next, and can start work you’ve authorized. On Kanban, Chief assigns work to
specialist Bots and Verifier checks the result. [The vision](concepts.md#the-vision) explains why
these parts belong together.

1. Start with [Getting started](getting-started.md) to set up your chat agents.
2. See [Chat and approve work](using-the-app.md#chat-and-approve-work) to choose an agent,
   resume a chat and review changes. With both set up,
   [Hand work to another agent](using-the-app.md#hand-work-to-another-agent) shows how they share
   one request.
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
| [Using VIKI Agent](using-the-app.md) | Chats with Claude Code, Codex or GitHub Copilot, permissions, vaults, notes, projects with worktrees and pull requests, terminals, Bots, routines, Decision, and Claude Code with Codex |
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
**Start Bots' work**), [the Verifier launcher](security.md#the-verifier-launcher),
[the card starter](security.md#the-card-starter) or
[the card healer](security.md#the-card-healer), which can retry a failed run once and ask
Ops for help if the retry fails. Kanban respects an explicit stop. After **PROVEN**, a project
with a saved proof command can push and merge by itself
([Prove and merge](bots.md#prove-and-merge)). Without one, you decide when to merge.
Apart from the notice of a Bot whose delivery you turned on, VIKI does not send
to your phone or message other chats or people.

Messaging is configured separately. Keep the desktop host awake and the app running when you use
a messaging bridge.

## Explore

- [Guide](index.html)
- [How VIKI Agent works](concepts.md)
