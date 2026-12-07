# VIKI Agent: proactive coding, with decisions that adapt

About 2 minutes 37 seconds, narrated by a generated voice, with English captions. VIKI is
pronounced **Vicky (VIK-ee)**. It shows the real app working through a scripted
example, so the **Learning** numbers on screen are sample data, not anyone's real results.

While **Proactive VIKI** is on and not paused and an app window is open, VIKI Agent's Decision
notices supported opportunities, weighs relevance and timing, and chooses whether to stay quiet,
suggest work or start a chat for eligible work. Within the grants you set in **What VIKI may do**,
their daily limits and your quiet hours, VIKI can start that work at its next check without you
starting it. The film follows **Notice → Decide → Work → Learn**, from an overview of the product
through the app at work to feedback and local adaptation. Your vault supplies durable context, and
VIKI Agent shows what Claude Code is doing.

## The connected story

| Time | On screen |
| --- | --- |
| 0:00–0:46 | Meet VIKI Agent, glimpse a skill offer from 0:03, then learn about Decision and your project's context. |
| 0:46–1:13 | See a skill offer and the other offers that wait for your review. |
| 1:13–1:42 | Follow a coding example: VIKI notices a half-done change in `ingest-pipeline`, **Ask first** offers **Take a look**, and **Allowed** lets VIKI start the look itself, held for your quiet hours. At its next check VIKI starts a plan-mode chat, and **Approve** answers its plan. |
| 1:42–1:52 | Inspect the edit, the diff and the real checks. |
| 1:52–2:37 | See feedback, the Learning numbers, improvements that wait for your review, and VIKI's own safeguards. |

## Complete narration

**0:00**

VIKI Agent is a proactive coding agent with a decision engine that chooses when to help, what to suggest, and which work may start. It brings Claude Code and your Markdown project knowledge together, so a useful next step can reach you before you ask. With proactivity enabled and the app open, it considers your goals, context, timing, and granted authority. It can stay quiet, surface a suggestion, or start eligible work. Your vault provides durable goals, tasks, sources, and decisions. VIKI turns that context into opportunities to move your project forward.

**0:45**

That includes proposing work beyond your task list. After repeated API reviews, VIKI offers to turn that workflow into a reusable skill. The launcher explains why and links to the source chats. Make this a skill prepares an unsent message for your review. Other offers help you learn from captured sources, run a retrospective, or improve Decision questions. These proposals stay in your hands. Now follow a separate coding task from context to result.

**1:20**

Ask first reserves mission starts for you. Allowed lets eligible work begin within your activity limits.

**1:31**

On its next decision cycle, VIKI starts without another chat prompt.

**1:41**

The agent responses are scripted; the app workflow, disposable edit, and local checks are real. You can follow what happened and review the evidence before deciding what comes next.

**1:51**

Your responses also shape future decisions. Opening a suggestion, acting on it, or choosing Not useful gives VIKI feedback. With enough labeled decisions, local learning adapts the scoring weights; attention estimates also adjust. Learning shows what changed, the starting and current values, and the evidence behind them. You can turn it off or reset it. This adapts VIKI's decisions, without retraining Claude. Broader improvements to skills, knowledge, and Decision questions begin as drafts for review. Sensitive instruction and system files are excluded from knowledge upkeep. Discover useful work. Delegate with control. Learn from the outcome. VIKI Agent.

## How new work is suggested

This part of the film shows one kind of suggestion: turning a repeated coding workflow into a
reusable skill. After three chats that began with similar messages, the launcher offers a skill.
Its card links the similar chats, and its **Why now** line gives the reason.

**Make this a skill** puts a fixed instruction in the message box without sending it. The
instruction asks for a skill draft and says not to create or change a file. When a draft comes
back, you can send it to **Approvals** with **Propose this skill**. The film stops before Send.

The other offers the film mentions help you learn from captured sources, run a retrospective or
improve Decision's questions. They only prepare a draft in a chat, and nothing is sent until you
press Send yourself.

## The coding example

The example uses `ingest-pipeline`, a trusted project whose `ingest/loader.py` holds a change
left uncommitted for a day: the retry now reads a saved offset, but it still restarts at row 0 and
never saves the offset. While **Look on my behalf** is **Ask first**, its launcher item offers
**Take a look** and leaves the start to you. With **Allowed**, VIKI starts the chat itself at its
next check, within **Daily limit: looks VIKI starts** (3 by default, counting the looks you start
too). In the film, quiet hours (22:00 to 07:00 on the app's clock) hold that start, and the item's
**Why now** line says so and that you can start it yourself; VIKI starts the chat once they end.
The film condenses the wait and labels the cut.

VIKI checks projects while **Look on my behalf** is not **Off** and a vault whose policy is
**Ordinary** or **Protected** is open, and it starts work of its own only while **Proactive VIKI**
is on and not paused and an app window is open. At most two chats that Decision starts run at
once, and VIKI starts none of its own while one is open, so one stays free for yours. A chat VIKI
started shows a **Started by VIKI** chip in your session list.

The chat starts in plan mode, reads the changes and changes nothing. Its plan leads with what it
found: the retry still starts over at row 0, so a timeout after a partial write loads those rows
twice. Four numbered steps say what approving does, and the evidence sits under **Details**,
folded shut. The chat waits for you: **Approve** makes the change; **Keep planning** refines it
first. In the film, **Approve** lets the agent pass the saved offset to `_write_from`, save the
offset after each committed chunk, add `test_timeout_after_partial_write_loads_each_row_once` and
run `python -m pytest -q`, which reports 14 passed. Checked outside the film, the suite had 13
passing tests before the change, and against the half-done loader the new test fails, because
600 rows load twice.

The agent's replies are scripted. The app, the Decision engine's item, its hold and its start,
the plan card, the edit on disk, the diff in the file tab opened from the right sidebar's
**Files** tab and the test output are real: the
tests ran on the same code before the take, and again in the take's folder after **Approve**, with
the same count. The chat's mode chip reads **Plan** before **Approve** and **Manual** after it. The
example's project settings allow the edit and the test command, so no prompt appears.

## How decisions learn from responses

VIKI adapts how Decision scores items from how you respond, on your computer. Opening an item or
acting on it counts as positive feedback, and **Not useful** counts as negative. **Not now** sets
an item aside and counts as neither. Recent feedback also gives future Decision requests a little
context.

With **Learning** on, VIKI updates its estimates every five minutes. From the first decisions it
tunes when and how loudly it speaks up. Once 20 decisions made by the Decision model carry your
label, at least three positive and three negative, it also fits the scoring weights and topic
offsets within fixed bounds. Later decisions use the learned values while Learning is on. Decision
combines the model's answers with these local weights; learning calibrates VIKI's own choices and
does not train Claude or the model behind Decision.

**Not useful** records one piece of feedback and removes the card; it sends no chat message, and
one click does not refit Decision.

The Learning screen shows numbers computed from 20 sample decisions: 17 marked useful and linked
to a goal, and three marked **Not useful** and not linked to one. For example, the **Linked to a
goal?** weight moves from 0.6 to 1.266.

**Learning → Show all numbers** exposes starting values, current values and supporting
observations. **Each question** shows how useful each question has been. You can turn Learning
off, or select **Reset what VIKI learned** to start its numbers over; your decisions and labels
stay. Broader improvements to question wording, skills and knowledge go through review, and the
numeric fit does not rewrite instructions or install skills.

## How the vault fits

Markdown files hold your project notes, decisions, source material and guidance, and stay usable
outside the app. Selected note excerpts can enter conversations. Decision draws on supported vault
and activity signals; that does not mean every file is scanned or every note is sent to a model.
The vault diagram in the film is an illustration, not a product screen.

Chats run through the unmodified Claude Code with its applicable instructions and skills.
Decision's optional model is TypeSafe's Decision model, a separate service with its own saved key,
a **Send level** for how much it sees (titles, excerpts or sections), **Never send** and a fallback
to VIKI's own rules. The app and your notes are on your computer, but chat replies come from the
model Claude Code uses (your Claude plan, an API key, a cloud provider or a model you connect), and
the Decision model is a separate online service, so not everything runs offline.

## VIKI's own safeguards

| Safeguard | What it covers |
| --- | --- |
| Grants | **Off**, **Ask first** or **Allowed** for each kind of work VIKI may start. Proactive VIKI is off until you turn it on. |
| Daily limits | Each grant has a daily limit, shown with today's count. At the limit an item offers no start at all. |
| Quiet hours and holds | During quiet hours VIKI starts none of its own looks, second looks, project plans, saved checks or inbox runs. A held item says what holds it and that you can start it yourself. **Pause automatic starts at Claude plan usage** holds them too. |
| Plans before changes | A look runs in plan mode and changes nothing until you select **Approve**; **Keep planning** refines it first. |
| Drafts first | Offers to improve skills, notes and Decision's questions prepare an unsent message or go to **Approvals**. |
| Files kept out of upkeep | Knowledge upkeep leaves out sensitive instruction files, system files and raw sources. It is not a sandbox around every Claude Code tool. |
| Evidence and review | A diff and passing checks let you inspect an outcome. They do not prove that every requirement is met or that a source is still correct. |

None of these promises to prevent every destructive change, loss of intent, outdated fact or
unsafe command. Knowledge reviews and offers of reusable guidance support maintenance; they do not
repair or expire all old knowledge automatically.

[Watch the workflow in the guide](../../index.html#chat-launcher-demo)
