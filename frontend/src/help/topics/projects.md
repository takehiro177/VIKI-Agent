# Projects

See every worktree of your projects with its stage and the one next step, from one view.

## Open Projects
Select **Projects** in the left sidebar. The view lists each project you have added, with its worktrees under it. A project is a code repository; its **Main checkout** is the folder you added.
Select **Add project…** and choose a source.

- **Folder on this computer** opens the system picker when you select **Add project…**.
- **From GitHub** downloads a repository into a new folder. Pick one of your 100 most recently pushed repositories. Type in **Repository** to filter the list. To see the list, sign in to the GitHub CLI with `gh auth login`. You can enter `owner/name` or a GitHub address even without the list. In **Clone into**, type the parent folder or choose **Browse…**. Check the path beside **Folder**, then select **Clone**.

You can close the dialog and reopen **Add project…** to check progress or see the result. A result you've seen is gone the next time. **Cancel** stops the download or file writing until **Adding project** begins.

VIKI uses Git to clone the project and check its identity. Until you trust a project, VIKI starts no session there. Choose **Trust…** to review its permissions. Trust a project only if you're willing to run its commands yourself.
In a window narrower than 800 pixels, the page you open replaces the tree. **← Projects** brings the tree back.

## The tree and its first line
The first line says where things stand: **Nothing needs you.**, or counts such as "2 need you", "1 merged" and "3 working", then **Next**: with the main button of the first worktree that needs you or is ready to finish, and its name.
Each project shows its name, its worktree count, and **Not trusted** or **Folder not found** when that applies. Under it, each worktree shows its stage, its name, its purpose when it has one, one line of why, and one main button.
**Refresh** reads everything again. Projects also reads again about once a minute while it is open.

## Changes, ahead and behind
Every worktree row shows a Git line such as "2 changed ↑3 ↓1": changed files, commits ahead (↑) and behind (↓) its base, such as `origin/main`. **Git status unknown.** means Git couldn't be read; **Refresh** tries again. **Main checkout** shows its branch and change count. VIKI reads this when you open Projects, select **Refresh**, return to the window, or a chat's turn ends in a worktree, at most once every 10 seconds.
On a worktree's page, the main button can be **Update from base**, **Pull**, **Sync**, **Push 1 commit**, **Push {count} commits** or **Fix conflicts in chat** (an unsent draft in the worktree's chat). **⋯ More** has **Update from base** and, while a merge is stopped, **Abort merge…**, which asks first and covers merges only. These Git actions are unavailable during a chat turn and on Bot worktrees. You can still see a Bot worktree's health.

## Stages and the one main button
A worktree is in one stage. The tree sorts stages in this order: Needs you, Merged, Ready to merge, Working, In review, Setting up, Idle, Missing. Those without a pull request are listed here; **Ready to merge** and **In review** are under "Pull requests".
- **Needs you**: a creation failed, a chat in this worktree waits for your answer or approval, a merge or rebase stopped partway, or its pull request has failed checks, requested changes, a conflict or a branch behind its base. Button: **Retry** for a failed creation, **Answer in chat** for a waiting chat.
- **Merged**: its work is proven merged. Button: **Clean up**.
- **Working**: a reply is running in a chat here. Button: **Open chat**.
- **Setting up**: the worktree is being made. No button.
- **Idle**: nothing is running. Button: **Open chat** when a chat exists there, otherwise **Start chat**.
- **Missing**: the folder is gone. Button: **Remove from list**.

The worktree's own page can offer more, once it has read Git:

- **Commit…** when there are changes.
- **Commit in chat** when VIKI cannot commit them itself (a Git operation is in progress, or the change list is too long).
- **Integrate into** the base branch when the branch is ahead, has no remote and can fast-forward.

**Commit…** and **Integrate** take you to the **Changes** tab.
**Clean up** appears only for a merged worktree.

Each worktree in the list and the table also says **Merged** (with the pull request's number when one is known), **Not merged**, or **Not checked** when VIKI Agent couldn't tell. A row VIKI Agent hasn't judged yet says none of them. The confirmations for **Clean up** and **Remove worktree…** say this too.

## Pull requests
Two more stages follow the pull request:

- **Ready to merge** (open, checks passed, approved or no review needed, head matches) with **Merge** and the pull request's number (Merge #41, for example).
- **In review** with **Mark ready for review** for a draft, or **Waiting for checks** and **Waiting for review** as text.

**Publish draft PR** pushes the branch and opens a draft; **Open draft PR** opens one for a branch already pushed. Both ask first, showing the branch, the base and the title, which is the worktree's purpose or name; anyone who can see the repository can see it.
**Merge** with the number (Merge #41, for example) asks first, naming the pull request, its title, the base and the commit. It then squash-merges only that commit and removes the worktree, its scratch folder, its local branch and the files Git ignores there, such as .env or local notes, when its work is proven merged. Otherwise the worktree stays and the page says why.
A failed check or a review sends nothing by itself: **Send failures to chat** and **Send review to chat** leave an unsent draft. **Remove worktree** appears when the pull request was closed without a merge.
Without `gh`, or signed out, the buttons read **Push, then open on GitHub** or **Open on GitHub**, with **Install gh**. VIKI Agent never uses `--admin` or `--auto`, and never closes, comments on or reviews a pull request.

## A project's page
Select a project's name. Its page shows the folder, the branch of the main checkout when known, **Trusted** or **Not trusted**, and **New worktree**. Its tabs:
- **Worktrees**: a table of the project's worktrees with stage, branch and base, Git state and the main button. Under **Archived worktrees**, find a branch and date and select **Restore** within 30 days to recover the worktree with its uncommitted changes and untracked files. Git-ignored files and the worktree's scratch folder are not restored. Under **Worktrees made outside VIKI Agent**, you can **Adopt** or **Remove** worktrees Git lists that VIKI did not make.
- **Files**: the project's folder tree and quick open. A file opens as a kept tab beside the chat's tabs. In a trusted project, **Edit** changes it.
- **Issues**: the project's open GitHub issues, read through your own GitHub CLI (`gh`). **New worktree from issue** opens New worktree named for the issue, with the issue's title, link and text, quoted as text from GitHub, as the first message. Nothing is sent until you send it. If `gh` isn't installed, select **Get the GitHub CLI**; if it isn't signed in, run `gh auth login` in a terminal, then select **Refresh**.
- **Settings**:
  - **Trust**: trust or stop trusting the project.
  - **Share with vault chats**: chats that start in your vault can also work in this project and its worktrees, for up to 3 projects. The switch is off with a reason when the project isn't trusted or 3 are already shared.
  - **Claude account**: the account new chats in this project run on.
  - **Bots work on their own**: off by default. Bots work in every project, so the switch needs no setting on a Bot.
    - While VIKI Agent is running, for the active vault:
      - A To do code card with one project tag, and a Bot on its owner seat, starts by itself within about a minute, at most 2 at once.
      - A stopped or failed card tries once more by itself about a minute later, unless you stopped it yourself, then goes to Ops when a Bot holds the Ops seat.
      - A card you stopped, one Ops couldn't unstick, or any once Ops has had 6 cards that day, waits for you.
    - **Stop all** in Decision interrupts cards that started automatically and holds new starts and merges for one check interval.
    - The Claude plan usage pause holds new automatic starts while usage stays at or above your threshold. After a restart, one eligible card may start first to get Claude Code's plan usage report, and the others wait for it.
    - Turning off or pausing **Proactive VIKI** and setting quiet hours leave automatic card starts enabled. The project switch controls code cards.
    - Verifier checks the result in a fresh chat and reports **PROVEN** or **NOT PROVEN**, with up to two repairs.
    - Under **Prove and merge**, enter a trusted executable and one argument per line. Saving it lets VIKI Agent run project code, push proven commits and merge pull requests by itself. A push to a public repository makes the work public. Choose **Remove proof command** to stop.
    - Workflow triggers need separate permission. Inspect a held change before choosing **Let it land** for that commit.
    - The project's code cards run task, Verifier and repair chats in auto mode unless a Bot profile sets another mode. VIKI blocks push and GitHub commands it recognizes in those chats. Protect important branches on GitHub too.
    - Auto mode applies from the next card session, and a chat's change waits for **Apply**.
  - **Remove from list**: asks you to confirm and changes nothing on disk.

A shared project shows **Shared with vault chats** in its header.

## A worktree's page
Select a worktree's name. The page shows its stage, one line of why, the main button, the branch and its base, and the chats there with **New chat**. Its tabs:
- **Changes**: The branch and HEAD commit appear above the file list. Each row shows A (added), M (modified) or D (deleted), with line counts when Git reports them. Review the changed files, commit, integrate and push. The tab reads the worktree again when you open it, unless a file is ticked or open.
- **Checks**: your saved checks and their runs in this worktree.
- **Pull request**: the branch's GitHub pull request, read through your own `gh`: its state, review decision and checks, each with a **Details** link. **Send to chat** puts the review comments and failed checks in the message box of the worktree's chat, quoted as text from GitHub; nothing is sent until you send it.
- **Previews**: run a preview of this worktree.
Checks and previews run with your permissions. You can ship even if these checks fail.
**⋯ More** has **Open terminal**, **Copy path** and **Remove worktree…**.

## New worktree
For a new Claude Code or Codex chat, choose a trusted project under **Work in**. The first **Send** creates a worktree named `chat-…` on a new `viki/chat-…` branch from the last commit in the project's local checkout. You can change the selection while drafting without creating anything. If VIKI cannot confirm the worktree, select **Send** again to check for it or start a new session.

To name the worktree, choose another starting point or work across projects, select **New worktree** in **Projects** or on a project's page.
- **Project**, and **Name**: lowercase letters, numbers and `.` `_` `-`, up to 64 characters.
- **Start from**: **Current checkout**, or **Branch**.
- **Also in**, when you start from **Current checkout** and other trusted projects exist: tick projects to make the same branch `viki/<name>` in each. Up to 8 projects at once. All are made or none; a refusal names the project, and the name stays used after a failed try, so choose another.
- **Purpose**, and **First message (not sent)**.
With a remote and no typed branch, New worktree first fetches the base (**{base}, fetched now**); offline, it offers **Retry** or **Use last fetched {base}**.
Select **Create worktree**. The dialog closes at once and the worktree shows as **Setting up**. VIKI makes it at `<work home>/<project>/<name>` on the branch `viki/<name>`. The work home is the folder **Settings** › **General** › **Work home** sets (default `viki-work` in your home folder).
When it can't be made, the row says why and offers **Retry** and **Dismiss**. After a refused name or branch, **Retry** opens the form again with what you typed:
- **Trust this project first.**
- **That name was used before in this project. Choose another.**
- **VIKI Agent keeps at most 32 worktrees. Remove one first.**
- **Less than 5 GB free in the work home.**
- **A branch with that name already exists.**
- **Can't use the work home. Check its location in Settings.**
A name or branch with characters outside those rules is refused with the rule's words.

## Clean up and Remove from list
**Clean up** on a merged worktree asks first. The card names the worktree and says that its folder goes, git-ignored files such as `.env` and build output included, and that its scratch folder is deleted and never archived. It then removes it with its local branch when its work is proven merged; otherwise it archives it for 30 days with its branch kept. The page then says **The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted too, unless a program still had it open.** or **Its work is archived and its branch is kept. Ignored files were deleted, and so was its scratch folder, if it had one, unless a program still had it open.** Restore an archived one from its project's **Worktrees** tab.
**Remove from list** on a missing worktree drops its record at once, keeps its branch and deletes its scratch folder. On a project whose folder is gone, remove it from the project's **Settings** tab; nothing on disk changes.
**Remove worktree…** in **⋯ More** deletes the worktree's folder, including ignored files such as build output, and its scratch folder; the branch and its commits stay. It refuses when files are changed or new (commit or discard them first), or when a chat runs there. It also keeps the worktree, and says why, when files may hold changes Git does not show (marked assume-unchanged or skip-worktree, or edited with the same size and time), when commits exist only on a detached HEAD, when Git state only this worktree has (such as a bisect) is present, when a merge, rebase, cherry-pick or revert is in progress, or when a protected folder such as a vault is inside it.

## Storage
**Storage** in the Projects header opens the Storage panel: the work home's size against an optional budget (**Work home budget (GB)** in Settings), the free space, and a **Size** for each worktree. New worktrees are refused under 5 GB free.
**Reclaim build output…** previews build output and caches in idle worktrees; **Delete** removes only those. It deletes git-ignored folders such as `node_modules`, `dist`, `__pycache__` and `.venv`, and caches such as `.pytest_cache`, `.ruff_cache` and `.mypy_cache`, matched by name. Other ignored folders, such as local notes or editor settings, stay, and so do ignored files such as `.env`, folders named in `.worktreeinclude`, and folders that are links or junctions. On Windows, a folder that can't be moved because a program holds files in it is left whole. A worktree's setup runs again next time you use it.

## In a chat and on Kanban
Open **Work** in the right sidebar to review the ready worktree linked to this chat. Select its name to open its page. The card shows its stage, **{branch} from {base}**, how far it is ahead and behind, and the main action. Check the pull request's state, review decision and checks, the **Changes** against the base and the **Commits** ahead of it. **Open on GitHub** opens the pull request. A chat started in the project's own folder shows **{project} · main checkout**. If the linked checkout is unavailable, **Work** says so.

Open **Overview** for **Branches · {project}**. Each worktree under the base branch shows its stage, how far it is ahead and behind, its pull request and checks, and who works there. The chat's own worktree comes first, marked **here**, under the worktree it stacks on if any. A long tree folds to about five rows, keeping stacked worktrees together. Select **Show N more** for the rest. Select a row to open its chat or, if it has none, its worktree page.

The chat's header identifies the location with **{project} › {name}** with its stage, **{project} · main checkout**, **{project} · Bot worktree**, or **{n} projects** for a vault chat that also works in shared projects, with **Manage in Projects**. A chat's menu offers **New chat in this worktree** or **New chat in main checkout**. **Clean up** and **Remove from list** open the worktree's page, where their answer shows.
The **Files** tab opens with an Explorer: **This chat**, **Project**, **Vault** and **Bot** views, **Find a file** and **Changed only**. Letters show Git changes, a dot what the chat changed and a ring what it read; **Open in Projects** opens the project's page. A click on a file previews it as a tab beside your chats and a double click, or Enter, keeps it; a changed file opens with its diff. A vault note opens as a tab with its title and body, its links to other notes open them as preview tabs, and **Edit** opens the note in **Vault**. When no tab can hold a file or a note, for example when the window draws no panes, a file opens in the middle pane and a note in **Vault**. In a trusted project, **Edit** changes it. Select some lines and choose **Quote in chat** to add the exact reference to your draft, without sending it. As a tab, close it with **Close file** or its ×; in the middle pane, use **Close code preview** or **Back to chat**.
Project text files over 1 MiB open on the last page. If you see a diff, select **File**. Choose **Older** or **Newer** to move through the file. The byte range shows your place. Pages are read-only and cannot be quoted into a chat.

A Kanban card shows one chip per worktree made for it, as "name · stage". Select a chip to open the worktree's page. At the top of the left sidebar, a chat that needs you and works in a worktree reads "name · stage" under its title. A chat ties a worktree to a card when it makes one with `viki-agent worktree new --project <project> --name <name> --card kanban/<card>.md`; if the card has `project/<slug>` tags, one must name the project.

## Good to know
A merged, clean worktree VIKI made that no chat, check, preview or terminal is using is usually removed within about 10 minutes of the merge. It waits like an idle one when you restored it from an archive, its last commit was not made on its own branch, its pull request is open, or GitHub could not be asked. Other idle worktrees are cleaned up automatically: an auto-named one 24 hours after its last change, one you named after 72 hours. Turn this off with **Clean up idle worktrees** in **Settings** › **General**. A cleaned-up worktree loses its scratch folder and git-ignored files. One whose work is proven merged is removed with its local branch (proof: its commits are already in the main branch, merging what it changed would change nothing there, or GitHub shows a merged pull request with the same last commit or one that contains it; any doubt reads "not proven"). One whose pull request is still open is kept. Any other is archived for 30 days with its branch kept. Without `gh` only the Git checks count, and a worktree only a pull request could prove is archived, never removed; the content check needs Git 2.38 or later.
A chat can make its own worktree with `viki-agent worktree new`; those go in the work home. A pinned one is kept. In a vault chat, **Work** shows the newest linked worktree when it is ready. If you switch agents, a worktree from the earlier conversation can still appear when its project remains shared with the chat. The chat keeps running in the vault. **Files** shows the project in **This chat** and **Project**, and the chat's header shows the worktree. The worktree counts that chat as its own: its stage follows the chat, and **Open chat** opens it.
In **Settings** › **Chat** › **Worker chats**, choose a **Worker agent** and set **Hand work to other agents** to **Ask** or **Auto**. A Claude Code chat can start one worker per worktree it made, with up to 3 workers at once.
A new worktree can copy the git-ignored files that a `.worktreeinclude` file in the main checkout names, and run your saved check that has **Run in every new worktree** ticked. VIKI Agent runs it on its own only in a worktree you make in the window. A **Restore** gets its files only: in the window its setup is one click in **Checks**, and a chat's restore still waits for **Apply**. A chat's new worktree gets its files at once, but its check waits for **Apply** too.
Under **Worktrees made outside VIKI Agent**, each row has a verdict such as **Clean** or **Locked in Git**. **Remove** deletes a worktree proven merged with its local branch, keeps one whose pull request is open, and archives any other for 30 days with its branch kept. **Adopt** tracks one where it is and VIKI Agent never cleans it up. An adopted worktree has **Move in**, which moves it into the work home. Removing a worktree deletes its git-ignored files and an archive never holds them: a row says when its folder has some, and the confirm repeats it, so copy anything you want first. A tree that holds a submodule is listed but gets no actions. Nothing here runs by itself.

## Bot worktrees
A code card's Bot worktree is made in the project its `project/<slug>` tag names, and the project's **Worktrees** tab labels each one **Bot worktree: {bot} · {chat}**, or **Bot thread copy: {thread}** for a shared thread. A Bot worktree a Bot chat still uses is kept. When its chat, thread or Bot is deleted, VIKI removes the Bot worktree when its work is proven merged, keeps it while its pull request is open, and otherwise archives it with its branch kept, even with cleanup off. Choose the branch and date under **Archived worktrees** and select **Restore** to bring the worktree back with its uncommitted changes. A Bot worktree VIKI can't clean up safely, such as one with a submodule, a switched branch or a merge in progress, stays in the **Worktrees** tab marked **Released** until you remove it with **Remove**. Removing a Bot worktree discards whatever is only in it. If Git refuses, clean it up in a terminal or run `git worktree remove --force <worktree path>` in the project's folder, then select **Remove** again.

A code card on Kanban gets one Bot worktree, shared by its Engineer and Verifier. In **Worktrees** its row offers **Open card**. Use **Mark ready for review** on a draft and **Merge** when the pull request is ready. **Approve** or **Cancel** on the card releases its worktree. While the worktree is still on disk (for example kept for its open pull request), a reopened card's **Start** continues on the same worktree and branch. A second session of the card is refused until the first has fully closed. Resetting or deleting the Engineer's chat, or the Engineer Bot, releases it too. While cleanup is acting on it, **Start** answers "This card's earlier worktree is still being cleaned up." Once cleanup has removed or archived it, a later **Start** begins from the project folder's current branch, not necessarily main. Cleanup removes a released Bot worktree once its work is proven merged, keeps it while its pull request is open, and otherwise archives it with its branch kept.

Once a project has had a Bot worktree, any change to its Git settings, hooks or attributes makes VIKI's own Git actions there refuse until you undo the change or select **Confirm the current settings** in the **Worktrees** tab. This is expected after `git push -u`, an editor's publish action, switching to a branch that sets upstream tracking, adding or changing a remote, or `git config` for your name or e-mail, whether you or Claude Code runs it. Confirming means you have looked at the current settings and accept them as the new baseline. The check goes on after the last Bot worktree is removed, until you remove the project from the list.
