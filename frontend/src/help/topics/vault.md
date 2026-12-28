# Vault

The vault holds what your organization knows, what it decided and why. Browse, search and edit its notes here for the next person, chat or Bot.

## Keep a decision

A vault made with **Start with VIKI** keeps each decision as a note in `decisions/`, with the person's words, the reason and the options that were turned down. Tell a chat what you decided, or use `/decide`. Chats and Bots look there before they ask you. **Everything else** and **All notes** list these notes.

## Vault updates

When a new version of VIKI Agent changes the files **Start with VIKI** ships, a notice says so. **Review files** lists the changes under **Settings** › **Instructions and Persona**. In a vault you built yourself that has a team Bot, **Review in a chat** drafts a comparison that asks before changing anything. **Dismiss until the next version** hides the notice for this vault.

## Share a vault through Git

People in your organization can share one private Git repository for the vault. Each
contributor opens a separate local clone as a vault. Use Git outside VIKI Agent to pull
the latest changes, commit your edits and push them for others to use.

Opening an existing folder makes it read-only for VIKI saves. You can still edit the
Markdown files in your usual editor.

## Layout
The tabs under the search box switch between the **Front page**, **Knowledge**, **Sources**, **Maps**, **Everything else** and **All notes**. The number beside a tab counts the listed files in that folder, or in the whole list for **All notes**. In a window 800 pixels wide or more, the list sits on the left and the note you open sits on the right, and each side scrolls on its own. Until you open a note, the right side of **Knowledge**, **Sources** and **Maps** shows the section at a glance: its notes by status, its most linked maps, and its topics. Drag the divider between the two sides to resize them; **Reset** on the divider restores the default split. In a narrower window the note replaces the list; select a tab or search to see the list again.

## Front page
When the vault has notes in `30-knowledge/`, `40-sources/` or `50-maps/`, the **Front page** brings together **Featured**, **Latest**, **Topics**, **This week**, **Rediscover** and your **Bookmarks**. **Latest** groups recently added or updated notes by day. **Rediscover** lists Knowledge files whose modification time is at least 30 days old. A newer note in another folder does not appear in **Latest**.

**Featured**, **Latest**, **Topics** and **This week** cover notes read from Knowledge, Sources and Maps; when that read is partial, their counts are lower bounds. The **Overview** tab's Knowledge, Sources and Inbox tiles count listed files, so their counts can differ from the front page's note counts. **Topics** lists maps and their linked-note counts, and tags found in the covered notes; tag counts do not cover the whole vault. **Rediscover** uses Knowledge file modification times. **Bookmarks** use saved exact paths and can point to notes outside those folders. **Inbox** shows captures in `00-inbox/` and their age; **Triage inbox** opens inbox triage.

A card shows the note's exact relative path, except when the note sits directly in its folder under its own file name, where the path would only repeat the title; the reader always shows the path. Titles do not change file names or link targets. Dates, status and summaries come from the note's opening text when available; otherwise a card can show its file-change date. An unsupported or truncated header shows **Some details in this note's header could not be read.** If a note has no overview row, its card says **Details not read**; this does not say why the row is missing. The front page may show a global notice that some note details could not be read. **Show latest** restores the latest ordering after an updated overview arrives while you are focused on a card. **Bookmarks** shows the five newest saved paths.

**Bookmarks** point to exact paths. If a note is moved or renamed, its bookmark can appear as missing; it does not follow the note to another path. **Related** shows resolved or ambiguous links and backlinks with their exact paths. Missing links remain text and are not matched to another note.

## Sections, all notes and search
**Knowledge**, **Sources** and **Maps** browse the notes in those folders. **Everything else** appears when the list has another folder to show. These sections can show a file-name title with **Details not read** when overview details are unavailable. A partial list may not include every folder. **All notes** lists readable notes; filter by folder, change the sort order, or show only your bookmarks. **Search note contents** searches the text of the notes, not their file names. Rows show the exact relative path, including in search results, so notes with the same title remain distinct. A header that could not be read says **Some details in this note's header could not be read.**

## Reading a note
A note opens with its title and available details, followed by its text without the header block. A link written as `[[Note name]]` opens a matching note. **Related** includes links and backlinks, with exact paths; missing links remain text. **Bookmark** saves the current path, and a moved note stays missing at that bookmark. **History** opens the note's edit history.

## Creating and changing notes
A note over 2 MiB opens on its last page in the Vault view or a note tab. Choose **Older** or **Newer** to read the plain text. These pages are read-only. An open note tab checks for changes while it is visible, and returns to the last page when the note changes.

You can edit smaller notes here in an **Ordinary** vault that VIKI Agent created and finished setting up.
Changing an existing clone to **Ordinary** leaves the Vault view read-only.
Select **New note**, enter a path and its Markdown content, then select **Create note**.
Nothing is written until you select **Create note**. Review the path first, since it becomes the note's saved location.
Open a note and select **Edit note** to change it.
Or open its **Note actions** menu to attach an excerpt to your message, or for **Rename**, **Move**, **Archive** or **Delete**.
Archived notes move into the vault's archive folder (`90-archive/` in a vault started with VIKI, `archive/` in others) and can be moved back.
Deleting a note creates a recovery copy when there's room, restorable for 30 days while that copy lasts.
Select **Save note** to write your change.
If the note changed elsewhere first, saving stops, your draft stays, and the version on disk is shown beside it. Choose **Use this version** or **Keep my draft**, then save again.
A note with invisible control characters can't be saved until you remove them; **Remove them** does it for you.
The `bot-memory/` folder is read-only here; it holds notes Bots saved with Claude Code's auto memory, which Bots don't use. **Recovery** and **Memory** sit at the end of the page; Recovery opens by itself when a save or note operation did not finish, and stays open until you close it.

## A protected vault
A vault with the **Protected** policy is never written by the app directly.
Here the note editor offers **Propose** instead of **Save note**.
Proposing records the change for review in Approvals.
Approving it creates a chat draft asking VIKI to apply the change.

## macOS and Linux
Saving and the note actions work on APFS (macOS) and on ext4, XFS, Btrfs or tmpfs (Linux). On another drive, such as a network drive, the vault is read-only.
