# Routines

Routines are prompts VIKI runs in a vault you choose, on a schedule without a new request from you, or on demand.

Each attempt starts a fresh chat with the current profile instructions and the routine
prompt. For a profile that has a Bot in the routine's vault, the instructions and VIKI Agent's memory rule and Bot rules are the chat's system prompt, the prompt is its first message, and the chat skips the vault's own instruction files. A Bot lists routines using its profile and vault, but their results do not append to
its regular conversation. Use **Open session** on a run to read its result or answer a request.

## Find your routines
Open **Routines** in the left sidebar. A routine that needs you is also a row under **Needs you** at the top of that sidebar.

## Create and test
Select **New routine** and write its prompt. Then pick a profile, a vault, and a schedule: **Manual only**, **Daily**, **Weekly** or **Monthly**. A monthly day past a month's end runs on its last day, so 31 means the last day.
A routine moves through states: **Draft**, **Tested**, **Enabled**, **Paused**, **Archived**.
You can enable it only once it's **Tested** or **Paused**. Editing a **Tested** routine's prompt or schedule sends it back to **Draft**, so it needs another successful run.
**Run now** runs a routine right away. A successful run makes a **Draft** **Tested**. A **Manual only** routine needs no enabling.

A chat you opened in the window can add a routine, test it and turn it on by itself, for a profile with no MCP servers and no pinned permission mode that skips asking (**Accept edits** or **Auto**), or for a Bot's profile in that Bot's own vault. Turning on one set to **Only when a card is waiting** needs your **Apply**. Each routine a chat adds shows as a card in the Apply list with **Pause**, **Remove** (it can't be undone) and **Dismiss**.
A chat can also show, edit, pause and delete routines. Deleting one, testing or turning on a routine it didn't add, and most edits of your routines wait for your **Apply**.
Scheduled runs work in ordinary and protected vaults, not read-only ones.

## Wait for a card, or stop at a draft
A scheduled routine can wait for work: under **Scheduled runs**, choose **Only when a card is waiting** and enter its **Seat**. Before each scheduled time, VIKI Agent checks `kanban/` in the routine's vault for a note with `status: todo` and the tag `owner/<seat>`. With none, that time shows as **Skipped** and no chat starts. **Run now** runs without checking Kanban.
Or choose **Only when a note changed** and enter a **Folder** of the routine's vault, such as `00-inbox`. A scheduled time runs only when a note there was added or edited after the start of the routine's last run at this version that succeeded or stopped at a draft. Otherwise it shows as **Skipped** and no chat starts. A folder with no notes, or a misspelled one, never counts as changed. **Run now** runs without checking the folder.
Under **When a confirmation is needed**, **Stop at a draft** denies a permission or plan request at once, so Claude finishes with a draft and reports what needs your decision. A run that ends this way shows as **Stopped for your decision**. Questions still wait, and it applies to **Run now** too. **Wait until the time limit** is the default.
With **Start Bots' work** in **Decision**, VIKI can also start a Bot's enabled, tested routine set to **Only when a card is waiting** when one of your cards waits for its seat; that run shows as **Started by VIKI**.

A routine run of a Bot whose profile pins a model connection uses the native default model with your Claude Code sign-in; the preview says so. A Bot routine's preview shows the team block after the rules.

A schedule is independent of Decision and its optional model. It starts an enabled
routine at the saved time while the app is open and its conditions allow the run. Decision
can start a card-waiting routine between those times: **Ask first** offers **Start**, and
**Allowed** can start it after the local routine and grant checks. Creating a Bot or card
does not create, test or enable a routine.

## Your routine list
Routines are grouped as **Needs you**, **Scheduled** or **Not scheduled**.
At most 10 routine runs go at once across the app. Starting another shows **Only 10 routine runs can go at the same time.** A routine set to **Only when a card is waiting** can have up to **Tasks at once per Bot** runs going, one per waiting card. Any other routine runs one at a time.

## Runs only while open
Routines run only while VIKI Agent is open. Each run uses your Claude Code sign-in and its usage limits or billing, like a chat you start. Closing the last window denies any waiting confirmation at once.
A running routine then stops within 5 minutes.
A schedule that comes due while VIKI Agent is closed does not run. It shows as **Missed** the next time you open VIKI Agent, unless it's more than 7 days old.

## History and notifications
Each routine keeps a history of its past runs and their outcomes. When one time, or one start by Decision, starts several runs, one per waiting card, each gives its own notice, and the routine stays under **Needs you** while any run of the latest such start needs you.
While something waits under **Needs you** in the right sidebar and notices are off, **Turn on desktop notices** there enables the same notification setting used for routine notices. VIKI Agent sends desktop notices only while it is in the background. Browser notification permission and quiet hours still apply.
Tip: After an **Unknown** result, check the routine's run history (and its chat) before running it again.
