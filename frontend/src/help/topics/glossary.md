# Glossary

Plain definitions for the words VIKI Agent uses throughout the app.

## Terms

### Approvals
Where permission requests and questions from a running chat wait for you. Open it with
**Open Approvals** on the **Decision** page. A tool permission can be answered there with **Allow once** or **Deny**; a plan or a question is answered on the **Decision** page or in its chat.

### Archive
Hides a chat from the active list. Each agent keeps its own transcript.

### Between chats

A folded section of the right sidebar's **Home** tab, a read-only list of messages your chats received from other Claude Code sessions.

### Kanban
Each note directly in a vault's `kanban/` folder is a card. **Kanban** groups cards by
status. **Needs you** lists the ones that need your attention. VIKI's launcher also lists
these cards when **Kanban** is on under **What VIKI watches** in **Decision**.

### Bot
An agent with a saved profile and its own Claude Code or Codex conversation. With the Kanban
pack, Chief assigns a card to a specialist Bot. Verifier reviews the work and reports
what it found. Routines and automatic card runs use Claude Code. To send routine
results to Mattermost, enable delivery for that Bot each time you start VIKI Agent.

The Bots page lists Chief, Ops, Research, Writer, Engineer, Desk and Verifier under
**Core team** in every registered vault, before you create any Bot. Their conversations
work without the optional Kanban skills.

### Card
A note directly in `kanban/`. Its lowercase `status` (`todo`, `working`, `blocked`, `review`,
`done` or `cancelled`) says where it stands, and an `owner/<seat>` tag names the seat that should
pick it up; the card template also sets `type: card`.

### Chat
What you see as a tab in VIKI Agent's window. Opening an old session's chat resumes it; closing the tab leaves its record untouched.

### Context window
How much context a chat has used, shown as a percentage in a ring beside the model when
the agent reports it. In a Claude Code chat, select the ring and choose **Open Context & loadout**
for the full report.

### Decision
Where you answer what waits for you, and where you set what VIKI's Decision Engine may do. The
engine weighs what changed against your goals and feedback. It suggests what to do next, with the
reason, and starts work you allow, such as a plan for an overdue task. Its optional model assesses
the work. Local rules, your permissions and daily limits determine what can start.

### Decision model
TypeSafe's optional assessment model used by Decision. It returns probabilities, scores and
choices; Claude Code runs the resulting chats under its own permissions.

### Decision note
What was decided and why, as one note in `decisions/`. A vault made with **Start with VIKI**
has the template and `/decide`, which records a decision or finds the one already made.

### Export
**Export Markdown**, or a JSON archive with attachments, from a chat's own tools; an imported archive is read-only.

### Goal
An outcome you choose. Decision reads active project overview titles from
`10-projects/<slug>/<slug>.md` as goal context when their front matter has `type: project`
and `status: active`. Chat and Bots can be used without a goal note.

### Live list
The groups at the top of the left sidebar: **Needs you**, **Finished**, **Working** and **Terminals**. Each shows only while it has rows, the longest first.

### Main checkout
The folder you added as a project, as opposed to a worktree of it. A chat there reads **{project} · main checkout**.

### MCP server
A tool server Claude Code can call during a chat. Turn one on or off from the chat bar's **MCP servers** dialog, or for one Bot in **Bot settings** on the Bots page, then **MCP servers**.

### Permission mode
Choose Manual, Accept edits, Auto or Plan for Claude Code. Codex offers Ask for approval, Approve for me and Full access. GitHub Copilot offers Ask, Accept edits, Auto and Full access.
Set each agent's default in **Settings** › **Chat**. Profile chats keep their profile's mode.

### Profile
A saved set of launch settings (provider, model, tools and instructions) you can start a session from.

### Project
A code repository you added to VIKI Agent. Trust it before starting a chat there. A code card's author and Verifier share one worktree in separate chats. Manage worktrees in **Projects**.

### Proposal
A suggested change to a note in a protected vault, or to a skill, shown as a
diff. You decide whether it is applied.

### Routine
A job VIKI runs on a schedule while the app is open. Open **Routines** in the left
sidebar; one that needs you is also a row under **Needs you** there.

### Seat
A Bot's role on Kanban, such as `research`, named in its profile's instructions and in its
cards' `owner/<seat>` tag. A routine set to **Only when a card is waiting** skips a scheduled
time when no `todo` card waits for its seat. **Not started** on a seat means its conversation has no message yet.

### Session
A conversation with a chat agent. Its turns and tool activity belong to the session
even when you close its tab.

### Skill
Packaged instructions an agent can load for a task. Start a message with `/` to see
the skills available in that chat.

### Stage
Where a worktree stands: Needs you, Merged, Ready to merge, Working, In review, Setting up, Idle or Missing. Most stages have one main button in **Projects**.

### Subagent
An agent a chat calls for one task, such as the verifier in your vault's `.claude/agents/`. The right sidebar's **Home** tab lists them under VIKI and subagents (your **Assistant name** in place of VIKI, if you changed it), and the header counts the ones running.

### Terminal
A shell or coding agent that runs on this computer in a tab beside your chats. Start one from the terminal button beside **New session**; **End terminal** stops it.

### Vault
A folder of Markdown notes that holds what your organization knows: what people learned,
what they decided and why, and the sources. People can share it through Git. You can save
notes directly in an **Ordinary** vault that VIKI Agent created and finished setting up.
In a **Protected** vault, the editor lets you propose changes. Approving a proposal
creates a chat draft asking VIKI to apply it. Switch vaults from the **App menu**.

### Work home
The folder that holds the worktrees VIKI Agent makes, one folder per project. Set it under **Work home** in **Settings** › **General**; **Storage** in **Projects** shows its size.

### Worktree
A separate working copy of a project on its own branch, so a chat or a Bot can change code without touching your main checkout. VIKI Agent makes them in the work home; you manage them in **Projects**.
