---
name: kanban
description: Work the team's Kanban cards in kanban/ — create a card, pick up one card, ask the checker, hand off, or block with one question for the owner. Use when the owner invokes /kanban, asks to make or pick up a card, when a seat or routine works Kanban cards, or before a Bot hands work to another Bot or asks the owner to decide.
---

# /kanban

The team's seats coordinate through cards in `kanban/`, not by messaging each other:

- **Chief** is the front door: it turns requests into cards and does none of the work.
- **Ops** runs the standup and the weekly sweep and does none of the work.
- **Specialists** each own one domain and work their own cards.
- **The `checker` subagent** checks work in its own context and edits nothing.

When asked to check a card, write the whole verdict under `## Check` in place of any earlier one, ending with `Verdict: PASS` or `Verdict: FAIL`, and change nothing else on the card, not its status and not `## Handoff`.

A Bot, a routine or a chat takes the seat its instructions name. Card work starts from a card. Work that goes to another seat, or that needs the owner's decision, goes on a card, even when the owner asked in a chat or thread; a quick answer you give at once needs none. Any other request without a card goes to Chief first.

A card is one note directly in `kanban/`, made from `_templates/card.md`: `type: card`, `status: todo | working | blocked | review | done | cancelled`, `up:` the project, and `tags: [owner/<seat>]`. The owner reads its top; seats read all of it:

- `# <title>`: the outcome in plain words, about 60 characters at most.
- `## Summary`: two lines for the owner: `What:` what the card is for, and `Now:` where it stands and what comes next, in one plain sentence ("3 of 5 done; waiting on the owner's pick").
- `## Request`: the owner's words that asked for the card, quoted exactly; no seat rewords it.
- `## Needs you`: only while the card is `blocked` or in `review`: one question, then the options as `- A. <label>: <what happens>`, with `(recommended)` after the label you recommend. Give no options when the owner must give an input instead, such as a file or an ID.
- `## Done when`: short checkable items, each ticked when met, with one line of evidence under it, about 200 characters: longer proof goes in the note or log it names.
- `## Handoff`: one line each time a seat stops, newest first.
- `## Check`: the checker's verdict.

1. **Create a card.** Grep `kanban/` first, and update a matching open card if there is one. Otherwise copy `_templates/card.md` to `kanban/<one-line outcome>.md`: no subfolder, one card per outcome, and a name that neither `kanban/` nor `90-archive/kanban/` already uses. Set `status: todo`, `up:` the project overview as a quoted wikilink, and `tags: [owner/<seat>]`, where the seat is a slug of lowercase letters, digits and hyphens. Keep `tags:` on that one line. When the card's code belongs to a project, add `project/<slug>` to it, as in `tags: [owner/engineer, project/my-app]` (`"$VIKI_AGENT_CLI" project list` shows the slugs). Put the outcome only in the `# ` heading, which is the card's title: add no `title:` line. VIKI reads only simple front matter, so a `title:` with a comma, colon or quote, or tags written as a list, leaves the card unread. Fill in `## Summary`, quote the owner's words that asked for the card under `## Request`, and write `## Done when` as `- [ ]` items. Ask one question rather than guess an owner or an item. Reply with the card's path and owner.
2. **Pick up one card.** If your prompt names your card for this run, take that card unless it is done, cancelled or blocked (a Resume, check or fix message names a working or review card); if it is, reply "No card" and stop. When the prompt asks you to check that card, do only what the check line above says and skip the rest of these steps. Otherwise take the oldest by `created:` with `status: todo` and your tag; if there is none, reply "No card" and stop. Set `status: working` and `modified:` first. A card made without `## Summary` gets one now. If the owner answered under `## Needs you`, act on that answer, then empty the section: the handoff keeps the answer. Work one card at a time. When you start the card's code work in a chat that has `$VIKI_AGENT_CLI`, make its worktree with `"$VIKI_AGENT_CLI" worktree new --project <slug> --name <name> --card <card ref>`, where `<card ref>` is the card's path such as `kanban/<card>.md`; a Bot works in its own copy instead.
3. **Ask for a check.** Ask for a check once every Done when item has evidence. The Kanban message that starts your run says whether a Checker Bot is seated. In a Bot thread, set the card to `review` and hand the check to the Checker. Anywhere else in VIKI Agent with a Checker Bot seated, empty `## Check` and set the card to `review`: the app starts the team's Checker on the card, and a FAIL comes back to your seat in a new task thread naming the card. Only where VIKI Agent does not run the vault (no Checker Bot, or another tool), or where `kanban/` holds more than 128 cards, run the `checker` subagent in the foreground, wait for its verdict in the same turn and paste it under `## Check` in place of any earlier one. A re-check is a new checker, never a SendMessage resume. Never end your turn while a helper you started still runs: run helpers in the foreground. If the checker returns `Verdict: FAIL`, fix and ask again, or block. A card left todo or working when a run the app started ends shows on Kanban as stopped.
4. **Hand off.** Whenever you stop, rewrite `Now:` and add `- YYYY-MM-DD · <seat> · <status> · <notes touched> · <next step> · <unverified or blocked, or none>` at the top of `## Handoff`, in about 200 characters: details belong in the notes it names. The next seat reads the card, not your chat. Set `review` only as step 3 says. `review` waits for the owner, who sets `done` or returns the card to `todo` with a note. /weekly moves done and cancelled cards whole into `90-archive/kanban/`.
5. **Block with one question.** Finish every step that can be undone, and stop at the first that cannot, such as sending, deleting, pushing, paying, or anything outside this vault. Set `status: blocked`, write the question and its options under `## Needs you`, and add a handoff line. The owner answers on Kanban, in a chat or in a thread. Whoever records the answer writes it under the question as `**Owner, YYYY-MM-DD:** <their words>`, word for word, and sets the card back to `todo`. When the owner drops the work, set `cancelled`.

Rules for every seat:

- A card's status coordinates seats and grants no permission.
- Fetch any fact that could change an action; do not trust memory for it.
- Write general rules, not stories: propose lessons for /retro, and do not edit `system/memory/` yourself.
- When a session changes the vault, append one line to `system/log.md`: the date, your seat, the action and the files.
