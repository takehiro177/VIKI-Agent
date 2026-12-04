# Code

Open a code project in VIKI Agent, read it from a chat, or edit it.

## Add a code folder
Select **Add folders…** on **Settings** › **Workspaces and Vault** to register one or more: pick them in your system's folder picker, holding `Ctrl` (⌘ on macOS) or `Shift` to pick several, or choose **Type a path instead** to type one.
VIKI then shows each as **Trusted** or **Not trusted**.
Until you trust a folder, VIKI starts no session there and runs no Git command on it; you can still browse its files.
To trust one, select **Trust…** on its row in **Workspaces and Vault**, then **Trust this folder**. Trust a folder only if you're willing to run its commands yourself.
Tick a trusted folder's row to let each new chat from **New session** read and edit it too, up to 3 at a time, with no restart; a chat already open keeps the folders it started with. Once VIKI Agent has made that project's folder in the work home, a new chat gets it too, so it reaches every worktree of the project; a folder made later reaches a chat at its next start. Chats started from the Code workbench, Bot conversations and routine runs don't get ticked folders. A chat with extra folders names them in a chip on its header.
Each row's menu offers **Details and trust**, **Open in Code** and, except on a protected folder or the folder chats start in, **Remove from list…**, which asks you to confirm **Remove** and leaves nothing on disk changed.
**Browse…** beside a folder field, such as a new vault's parent folder, opens the same system picker.

## Look at code from a chat
In an open chat, the right panel's **Work** tab shows this chat's code below your note counts.
Pick a **Code folder**, then open an item from **Files** or **Changes**.
The file opens read-only, beside the chat when there's room, or in the middle pane otherwise.
Select some lines and choose **Quote in chat** to add the exact reference to your draft, without sending it.
Close with **Close code preview**, or select **Back to chat**.
Select **Open workbench** for the full Code view.

## The workbench
There, select **Edit** to change a file in a trusted, ordinary folder.
Select **Save** or **Revert**. An unsaved edit stays in the window even if you browse to another file.
A save that didn't finish shows under **Stopped saves**.
Under **Folders for this conversation**, tick up to 7 more folders, then select **New session with selected folders**.
**Saved folder groups** keeps a selection: **Save selection as group**, then **Use**, **Rename** or **Delete** a saved group. A folder removed since shows as **Missing folder**.
**New task across folders** makes a new worktree in each selected folder, 2 to 8, all on one **Task branch**, and starts the chat in the first folder's worktree. If a folder refuses after some worktrees were made, those are removed again; try again with a new branch name.
In **Review**, **This task** lists every folder of a task chat with its worktree's changes; commit, integrate and push in each folder's own Review with **Review this folder**.
When **Review** shows a worktree, its push panel shows the branch's GitHub pull request, read through your own GitHub CLI (`gh`): its state, review decision and checks, each with a **Details** link. Select the pull request's number to open it on GitHub, or **Refresh** to read it again.
**Send to chat** puts the pull request's review comments and failed checks in the message box of the worktree's chat, quoted as text from GitHub; with several chats there you choose one, and with none a new chat starts in the worktree. Nothing is sent until you send it.

## Issues
The workbench's **Issues** tab lists a trusted folder's open GitHub issues, or a worktree's from its **Checkout** list, read through your own GitHub CLI (`gh`). Search with GitHub's search words, such as `label:bug`, and press Enter.
**Open a chat** starts a new chat in that checkout with the issue's title, link and text in the message box, quoted as text from GitHub. Nothing is sent until you send it.
If `gh` isn't installed, select **Get the GitHub CLI**; if it isn't signed in, run `gh auth login` in a terminal, then select **Refresh**.

## Good to know
Checks and previews are not sandboxes, and VIKI Agent does not require them to pass before you ship.
Tip: The Code sidebar shows whichever folder you choose — it doesn't automatically switch to a chat's own worktree.
Idle worktrees VIKI made are cleaned up automatically. One whose work is proven merged is removed with its local branch (proof: its commits are already in the main branch, merging it would change nothing there, or GitHub shows a merged pull request with the same last commit; any doubt reads "not proven"). One whose pull request is still open is kept. Any other is archived for 30 days with its branch kept: restore it from the **Worktrees** tab. Without the GitHub CLI (`gh`) only the Git checks count, and a worktree only a pull request could prove is archived, never removed; the content check needs Git 2.38 or later.
A chat can make its own worktree with `viki-agent worktree new`; those go in the work home, a folder per project that **Settings** › **General** › **Work home** sets (default `viki-work` in your home folder). A pinned one is kept. Add `--card kanban/<card>.md` to tie the worktree to one Kanban card of the open vault; if the card has `project/<slug>` tags, one must name the project.
A new worktree can copy the git-ignored files that a `.worktreeinclude` file in the main checkout names, and run your saved check that has **Run in every new worktree** ticked. VIKI Agent runs it on its own only in a worktree you make in the window. A **Restore**, in the window or by a chat, gets its files only: in the window its setup is one click in **Checks**, and a chat's restore still waits for **Apply**. A chat's new worktree gets its files at once, but its check waits for **Apply** too.
Worktrees you or another tool made with Git are listed under **Worktrees made outside VIKI Agent** in the **Worktrees** tab, each with a verdict such as **Clean** or **Locked in Git**. **Review** opens the list: select rows to **Remove** (a worktree proven merged is deleted with its local branch, one whose pull request is open is kept, and any other is archived for 30 days with its branch kept) or **Adopt**, which tracks one where it is and is never cleaned up by VIKI Agent. A row reads "Merged as PR #n" or **Merged (git proof)** when its work is proven merged, and **Select all proven merged or gone** picks those rows and folders that are gone; a row's "Pull request #n is open" line means Remove keeps it. A locked worktree needs its own **Unlock and remove**, and **Forget** drops Git's record of a folder that is gone. An adopted worktree has **Move in**, which moves it into the work home. Removing a worktree deletes its git-ignored files (build output, virtual environments, local notes) and an archive never holds them: a row says when its folder has some (up to five names, ordinary files and folders before caches and dependency folders), and the confirm repeats it, so copy anything you want from those folders first. Remove keeps a tree whose ignored files grew since the list was read. A tree that holds a submodule is listed but gets no actions. Nothing here runs by itself. A chat can do the same with `viki-agent worktree outside`, `adopt`, `outside-remove` and `move`, each waiting for your Apply except the first. The Apply card for a removal says whether the tree holds git-ignored files.

## Bot copies
A Bot you gave a code folder works in a copy of it, and the **Worktrees** tab labels each copy **Bot copy** or **Bot thread copy**. A copy a Bot chat still uses is kept. When its chat, thread or Bot is deleted, VIKI removes the copy when its work is proven merged, keeps it while its pull request is open, and otherwise archives it with its branch kept, even with cleanup off; **Restore** brings archived changes back from **Archived changes**. A copy VIKI can't clean up safely, such as one with a submodule, a switched branch or a merge in progress, stays in the **Worktrees** tab marked **Released** until you remove it with **Remove**. Removing a copy discards whatever is only in it. If Git refuses, clean the copy up in a terminal or run `git worktree remove --force <copy path>` in the code folder, then select **Remove** again.

Once a folder has had a Bot copy, any change to its Git settings, hooks or attributes makes VIKI's own Git actions there refuse until you undo the change or select **Confirm the current settings** in the **Worktrees** tab. This is expected after `git push -u`, an editor's publish action, switching to a branch that sets upstream tracking, adding or changing a remote, or `git config` for your name or e-mail, whether you or Claude Code runs it. The Code view's Git actions and a new Bot chat refuse, and the status bar's Git chip shows an unknown status. Confirming means you have looked at the current settings and accept them as the new baseline. The check goes on after the last copy is removed, until you remove the folder from the list.
