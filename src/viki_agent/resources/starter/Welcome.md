# Welcome

<<<<<<< HEAD
This vault was set up from the VIKI starter v28. It is one place for what your organization knows, what it decided and why, so no person, chat or Bot has to ask the same question twice. A vault for one person works the same way.

The assistant `{{viki.assistant_name}}` reads `AGENTS.md` and `.claude/` when a chat starts here.

## Your first hour
1. **Keep one decision.** Take the question people ask you most, and tell a chat "we decided …, because …". /decide writes it to `decisions/`, in your words.
2. **Name a goal.** Ask for a project note and set it to `status: active`. VIKI's Decision Engine treats each active project as a goal and can plan the next step when one stands still.
3. **Bring in what you already have.** Ask /decide to collect the decisions behind an existing project, or give /learn a document. You accept or drop each draft decision.
4. **Let VIKI start work.** On the Decision page, turn on Proactive VIKI and choose what it may start. When you want the Bots on something, ask Chief for the outcome.
5. **Share it.** Keep this folder in a private Git repository. People pull, commit and push, so a decision one of them made reaches everyone.
=======
This vault was set up from the VIKI starter v28. The assistant `{{viki.assistant_name}}` reads `AGENTS.md` and `.claude/` when a chat starts here.
>>>>>>> 58f82d36dff0f2483b57b88648f3831c0ce552c1

## What is here
- `AGENTS.md`: the persona between its markers, plus the rules. Change the persona in Settings › Instructions and Persona, by hand, or by asking `{{viki.assistant_name}}`.
- `CLAUDE.md`, `Home.md` and the numbered folders: the vault's map. Search starts at `Home.md`.
- `decisions/`: one note per decision, with the person's words, the reason and the options.
- `kanban/`: the team's Kanban cards, one card per job. /kanban works a card and /standup summarizes the cards (see Team in `AGENTS.md`).
- `_templates/`: one template per note type. Copy from it rather than inventing structure.
- `system/`: empty memory changed only through /retro, the `retro/` folder, and the log.
- `.claude/agents` and `.claude/skills`: the shipped agents (librarian, curator, connector, researcher, checker) and skills (capture, inbox, daily, weekly, think, decide, research, learn, connect, lint, retro, kanban, standup, viki-agent).
- `.claude/settings.json`: deny rules only, no hooks.
- `.viki/vault.json`: the vault id, the starter version, and the file fingerprints.

## Every day
- /capture takes a thought, a link or a task. It lands in `00-inbox/`.
- /inbox files what has landed, and /daily opens today's note with what needs you.
- /weekly reviews the week, its decisions included, and checks for starter updates.

## What the app does here
The app wrote these files once and does not rewrite them on its own. A note changes when you save it in the Vault view, when you save this vault's instructions in Settings, or when a chat you start here changes it under the permissions you grant.

You can delete this note at any time.
