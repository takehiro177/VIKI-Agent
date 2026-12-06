# Projects

See every worktree of your projects with its stage and the one next step, from one view.

## Open Projects
Select **Projects** in the left sidebar. The view lists each project you have added, with its worktrees under it. A project is a code repository; its **Main checkout** is the folder you added.
Select **Add project…** to open a dialog over Projects, where you pick a repository folder or type its path, then offer **Trust…** for it.
Until you trust a project, VIKI starts no session there and runs no Git command on it. Its row says **Not trusted**, and its one button is **Trust this project**; its **Settings** tab holds the rest. Trust a project only if you're willing to run its commands yourself.
In a window narrower than 800 pixels, the page you open replaces the tree. **← Projects** brings the tree back.

## The tree and its first line
The first line says where things stand: **Nothing needs you.**, or counts such as "2 need you", "1 merged" and "3 working", then **Next**: with the main button of the first worktree that needs you, and its name.
Each project shows its name, its worktree count, and **Not trusted** or **Folder not found** when that applies. Under it, each worktree shows its stage, its name, its purpose when it has one, one line of why, and one main button.
**Refresh** reads everything again. Projects also reads again about once a minute while it is open.

## Changes, ahead and behind
Every worktree row shows a Git line such as "2 changed ↑3 ↓1": changed files, commits ahead (↑) and behind (↓) its base, such as `origin/main`. **Git status unknown.** means Git couldn't be read; **Refresh** tries again. **Main checkout** shows its branch and change count. VIKI reads this when you open Projects, select **Refresh**, return to the window, or a chat's turn ends in a worktree, at most once every 10 seconds.
On a worktree's page, the main button can be **Update from base**, **Pull**, **Sync**, **Push 1 commit**, **Push {count} commits** or **Fix conflicts in chat** (an unsent draft in the worktree's chat). **⋯ More** has **Update from base** and, while a merge is stopped, **Abort merge…**, which asks first and covers merges only. These are off while a chat's turn runs there, and a Bot's worktree shows its health with no actions.

## Stages and the one main button
A worktree is in one stage. The tree sorts stages in this order: Needs you, Merged, Ready to merge, Working, In review, Setting up, Idle, Missing. Those without a pull request are listed here; **Ready to merge** and **In review** are under "Pull requests".
- **Needs you**: a creation failed, or a chat in this worktree waits for your answer or approval. Button: **Retry** for a failed creation, **Answer in chat** for a waiting chat.
- **Merged**: its work is proven merged. Button: **Clean up**.
- **Working**: a reply is running in a chat here. Button: **Open chat**.
- **Setting up**: the worktree is being made. No button.
- **Idle**: nothing is running. Button: **Open chat** when a chat exists there, otherwise **Start chat**.
- **Missing**: the folder is gone. Button: **Remove from list**.
The worktree's own page can offer more, once it has read Git: **Commit…** when there are changes, **Commit in chat** when VIKI cannot commit them itself (a Git operation is in progress, or the change list is too long), and **Integrate into** the base branch when the branch is ahead, has no remote and can fast-forward. **Commit…** and **Integrate** take you to the **Changes** tab.
**Clean up** appears only for a merged worktree.

## Pull requests
Two more stages follow the pull request: **Ready to merge** (open, checks passed, approved or no review needed, head matches) with **Merge** and the pull request's number (Merge #41, for example), and **In review** with **Mark ready for review** for a draft, or **Waiting for checks** and **Waiting for review** as text.
**Publish draft PR** pushes the branch and opens a draft; **Open draft PR** opens one for a branch already pushed. Both ask first, showing the branch, the base and the title, which is the worktree's purpose or name; anyone who can see the repository can see it.
**Merge** with the number (Merge #41, for example) asks first, naming the pull request, its title, the base and the commit, then squash-merges only that commit and removes the worktree, its scratch folder, its local branch and the files Git ignores there, such as .env or local notes, when its work is proven merged. Otherwise the worktree stays and the page says why.
A failed check or a review sends nothing by itself: **Send failures to chat** and **Send review to chat** leave an unsent draft. **Remove worktree** appears when the pull request was closed without a merge.
Without `gh`, or signed out, the buttons read **Push, then open on GitHub** or **Open on GitHub**, with **Install gh**. VIKI Agent never uses `--admin` or `--auto`, and never closes, comments on or reviews a pull request.

## A project's page
Select a project's name. Its page shows the folder, the branch of the main checkout when known, **Trusted** or **Not trusted**, and **New worktree**. Its tabs:
- **Worktrees**: a table of the project's worktrees with stage, branch and base, Git state and the main button. Below it are archived changes you can **Restore**, and **Worktrees made outside VIKI Agent**, where you **Adopt** or **Remove** worktrees Git lists that VIKI did not make.
- **Files**: the project's folder tree and quick open. A file opens as a kept tab beside the chat's tabs. In a trusted project, **Edit** changes it.
- **Issues**: the project's open GitHub issues, read through your own GitHub CLI (`gh`). **New worktree from issue** opens New worktree named for the issue, with the issue's title, link and text, quoted as text from GitHub, as the first message. Nothing is sent until you send it. If `gh` isn't installed, select **Get the GitHub CLI**; if it isn't signed in, run `gh auth login` in a terminal, then select **Refresh**.
- **Settings**: **Trust** (trust or stop trusting the project); **Share with vault chats** (chats that start in your vault can also work in this project and its worktrees, for up to 3 projects, and the switch is off with a reason when the project isn't trusted or 3 are already shared); **Claude account** (the account new chats in this project run on); **Bots work on their own** (off by default; while a VIKI Agent window is open on the vault, a To do code card with one project tag whose Bot has this project starts by itself within about a minute, at most 2 at once, and a stopped or failed card waits for your **Start**; **Stop all** in Decision stops these cards and holds new automatic starts for one check interval, as does the plan-usage pause; after an app restart none starts until a chat has run a turn; Proactive VIKI's Off, Pause and quiet hours don't hold them, the project switch does; the card shows "Started by itself" until the app restarts; when the Checker passes any code card in the project, including ones you started, VIKI Agent pushes the checked commit and opens a draft pull request by itself, without asking you, within about a minute and once per check ("Draft PR opened by itself"; connected services such as preview deploys can run on it, and a public repository makes the work public; Stop all, the plan-usage pause, an app restart, a change under `.github/` and workflows that run on a push or pull request leave the card to your **Publish**); **Merge** on a card's worktree page also finishes the card, while a queued or GitHub merge shows "Merged — Approve to finish"; the project's code cards run their Engineer, Checker and fix sessions in auto mode, and a push guard refuses their pushes and GitHub changes in the spellings it recognises, a guard rail, so protect important branches on GitHub too; auto mode applies from the next card session, and a chat's change waits for **Apply**); **Open in VS Code**; and **Remove from list**, which asks you to confirm and changes nothing on disk. A shared project shows **Shared with vault chats** in its header.

## A worktree's page
Select a worktree's name. The page shows its stage, one line of why, the main button, the branch and its base, and the chats there with **New chat**. Its tabs:
- **Changes**: review the changed files, commit, integrate and push.
- **Checks**: your saved checks and their runs in this worktree.
- **Pull request**: the branch's GitHub pull request, read through your own `gh`: its state, review decision and checks, each with a **Details** link. **Send to chat** puts the review comments and failed checks in the message box of the worktree's chat, quoted as text from GitHub; nothing is sent until you send it.
- **Previews**: run a preview of this worktree.
Checks and previews are not sandboxes, and VIKI Agent does not require them to pass before you ship.
**⋯ More** has **Open terminal**, **Copy path** and **Remove worktree…**. **Open in VS Code** opens the worktree's own folder once it is ready; a Bot's worktree has none.

## New worktree
Select **New worktree**, on **Projects** or on a project's page. Fill in:
- **Project**, and **Name**: lowercase letters, numbers and `.` `_` `-`, up to 64 characters.
- **Start from**: **Current checkout**, or **Branch**.
- **Also in**, when you start from **Current checkout** and other trusted projects exist: tick projects to make the same branch `viki/<name>` in each. Up to 8 projects at once. All are made or none; a refusal names the project, and the name stays used after a failed try, so choose another.
- **Purpose**, and **First message (not sent)**.
With a remote and no typed branch, New worktree first fetches the base (**{base}, fetched now**); offline, it offers **Retry** or **Use last fetched {base}**.
Select **Create worktree**. The dialog closes at once and the worktree shows as **Setting up**. VIKI makes it at `<work home>/<project>/<name>` on the branch `viki/<name>`. The work home is the folder **Settings** › **General** › **Work home** sets (default `viki-work` in your home folder).
When it can't be made, the row says why and offers **Retry** and **Dismiss**:
- **Trust this project first.**
- **That name was used before in this project. Choose another.**
- **VIKI Agent keeps at most 32 worktrees. Remove one first.**
- **Less than 5 GB free in the work home.**
- **A branch with that name already exists.**
- **Can't use the work home. Check its location in Settings.**
A name or branch with characters outside those rules is refused with the rule's words.

## Clean up and Remove from list
**Clean up** on a merged worktree removes it with its local branch when its work is proven merged; otherwise it archives it for 30 days with its branch kept. The page then says **The worktree is removed.** or **Its work is archived and its branch is kept.** Restore an archived one from its project's **Worktrees** tab.
**Remove from list** on a missing worktree does the same for the record of a folder that is gone. On a project whose folder is gone, remove it from the project's **Settings** tab; nothing on disk changes.
**Remove worktree…** in **⋯ More** deletes the worktree's folder, including ignored files such as build output; the branch and its commits stay. It refuses when files are changed or new (commit or discard them first), or when a chat runs there.

## Storage
**Storage** in the Projects header opens the Storage panel: the work home's size against an optional budget (**Work home budget (GB)** in Settings), the free space, and a **Size** for each worktree. New worktrees are refused under 5 GB free.
**Reclaim build output…** previews build output and caches in idle worktrees; **Delete** removes only those. It deletes git-ignored folders such as `node_modules`, `dist`, `__pycache__` and `.venv`, and caches such as `.pytest_cache`, `.ruff_cache` and `.mypy_cache`, matched by name. Other ignored folders, such as local notes or editor settings, stay, and so do ignored files such as `.env`, folders named in `.worktreeinclude`, and folders that are links or junctions. On Windows, a folder that can't be moved because a program holds files in it is left whole. A worktree's setup runs again next time you use it.

## In a chat and on Kanban
In an open chat, the right sidebar's **Work** tab shows the worktree the chat works in: its name (select it to open its page), its stage, **{branch} from {base}** with how far it is ahead and behind, and its main button, then the pull request (state, review decision and checks, read again about every 60 seconds while the tab is on screen, with **Open on GitHub**), the **Changes** against the base and the **Commits** ahead of it. Nothing is written to GitHub from there. A chat in a project's own folder shows **{project} · main checkout** instead. The tab ends with **Branches · {project}**, a tree of the project's worktrees under its base branch: each row shows its stage, how far it is ahead and behind, its pull request and checks, and who works there, in a worktree chat, the chat's own worktree comes first marked **here** (under the worktree it stacks on, if any), and a long tree folds to about five rows, keeping a worktree with the ones stacked on it, with the rest behind **Show N more**. Select a row to open the chat working there, or the worktree's page when none is. The chat's header shows the same place: **{project} › {name}** with its stage, **{project} · main checkout**, **{project} · Bot worktree**, or **{n} projects** for a vault chat that also works in shared projects, with **Manage in Projects**. A chat's menu offers **New chat in this worktree** or **New chat in main checkout**. **Clean up** and **Remove from list** open the worktree's page, where their answer shows.
The **Files** tab shows that folder's file tree and quick open; **Open in Projects** opens the project's page. A file opens as a tab beside your chats, or in the middle pane when no tab can hold it, for example when the window draws no panes. In a trusted project, **Edit** changes it. Select some lines and choose **Quote in chat** to add the exact reference to your draft, without sending it. As a tab, close it with **Close file** or its ×; in the middle pane, use **Close code preview** or **Back to chat**.
A Kanban card shows one chip per worktree made for it, as "name · stage". Select a chip to open the worktree's page. In Live now, a chat that works in a worktree reads "name · stage" under its title. Tie a worktree to a card with `viki-agent worktree new --card kanban/<card>.md`; if the card has `project/<slug>` tags, one must name the project.

## Good to know
Idle worktrees VIKI made are cleaned up automatically. One whose work is proven merged is removed with its local branch (proof: its commits are already in the main branch, merging it would change nothing there, or GitHub shows a merged pull request with the same last commit; any doubt reads "not proven"). One whose pull request is still open is kept. Any other is archived for 30 days with its branch kept. Without `gh` only the Git checks count, and a worktree only a pull request could prove is archived, never removed; the content check needs Git 2.38 or later.
A chat can make its own worktree with `viki-agent worktree new`; those go in the work home. A pinned one is kept.
VIKI can start a worker chat in a worktree it made, one worker per worktree. Turn this on under **Worker chats** in Settings › Chat.
A new worktree can copy the git-ignored files that a `.worktreeinclude` file in the main checkout names, and run your saved check that has **Run in every new worktree** ticked. VIKI Agent runs it on its own only in a worktree you make in the window. A **Restore** gets its files only: in the window its setup is one click in **Checks**, and a chat's restore still waits for **Apply**. A chat's new worktree gets its files at once, but its check waits for **Apply** too.
Under **Worktrees made outside VIKI Agent**, each row has a verdict such as **Clean** or **Locked in Git**. **Remove** deletes a worktree proven merged with its local branch, keeps one whose pull request is open, and archives any other for 30 days with its branch kept. **Adopt** tracks one where it is and VIKI Agent never cleans it up. An adopted worktree has **Move in**, which moves it into the work home. Removing a worktree deletes its git-ignored files and an archive never holds them: a row says when its folder has some, and the confirm repeats it, so copy anything you want first. A tree that holds a submodule is listed but gets no actions. Nothing here runs by itself.

## Bot worktrees
A Bot you gave a project works in a Bot worktree of it, and the project's **Worktrees** tab labels each one **Bot worktree: {bot} · {chat}**, or **Bot thread copy: {thread}** for a shared thread. A Bot worktree a Bot chat still uses is kept. When its chat, thread or Bot is deleted, VIKI removes the Bot worktree when its work is proven merged, keeps it while its pull request is open, and otherwise archives it with its branch kept, even with cleanup off; **Restore** brings archived changes back from **Archived changes**. A Bot worktree VIKI can't clean up safely, such as one with a submodule, a switched branch or a merge in progress, stays in the **Worktrees** tab marked **Released** until you remove it with **Remove**. Removing a Bot worktree discards whatever is only in it. If Git refuses, clean it up in a terminal or run `git worktree remove --force <worktree path>` in the project's folder, then select **Remove** again.

A code card on Kanban gets one Bot worktree, shared by its Engineer and Checker. In **Worktrees** its row offers **Open card**; **Merge** works from its page, and **Approve** or **Cancel** on the card releases it, and the card asks for the release only then; while the worktree is still on disk (for example kept for its open pull request), a reopened card's **Start** continues on the same worktree and branch. A second session of the card is refused until the first has fully closed. Resetting or deleting the Engineer's chat, or the Engineer Bot, releases it too. While cleanup is acting on it, **Start** answers "This card's earlier worktree is still being cleaned up." Once cleanup has removed or archived it, a later **Start** begins from the project folder's current branch, not necessarily main. Cleanup removes a released Bot worktree once its work is proven merged, keeps it while its pull request is open, and otherwise archives it with its branch kept.

Once a project has had a Bot worktree, any change to its Git settings, hooks or attributes makes VIKI's own Git actions there refuse until you undo the change or select **Confirm the current settings** in the **Worktrees** tab. This is expected after `git push -u`, an editor's publish action, switching to a branch that sets upstream tracking, adding or changing a remote, or `git config` for your name or e-mail, whether you or Claude Code runs it. Confirming means you have looked at the current settings and accept them as the new baseline. The check goes on after the last Bot worktree is removed, until you remove the project from the list.
