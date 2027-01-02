# Sessions and data

Reopen a chat from the sidebar to see its history. Each agent keeps its own sessions.
VIKI Agent keeps chat preferences and recovery records separately.

## Conversations and local state

Claude Code writes and removes conversation transcripts under `~/.claude/projects/`. VIKI Agent
reads them to build the session list, history, search and Between chats. It does not keep a
second transcript database.

- **Closing or archiving a chat in VIKI Agent:** does not preserve its transcript.
- **Removed transcripts:** if Claude Code removes a transcript, that conversation disappears from
  the list and search and cannot be resumed there. If you had only archived it, VIKI Agent also
  deletes that archive label, unless it is a profile chat. Otherwise it is listed under
  **Conversations whose record is missing**, where **Remove** deletes its labels; a profile chat
  that has not started is listed there with **Open** instead. In a chat whose agent changed, only
  that part goes, and the chat shows what the next agent was told of it.
- **Archiving:** hides a chat from the active sidebar list. You can archive a listed chat even
  when it shows "This conversation is unavailable."

> [!WARNING]
> Claude Code's `cleanupPeriodDays` setting controls its cleanup; the documented default is 30
> days after last activity. Export conversations you need to keep before that cleanup.

For Between chats, VIKI Agent also reads Claude Code's list of running sessions in
`~/.claude/sessions` to name the chat a message came from. It reads only the `.json` files there.

Codex stores its sign-in and chats under `codex/` in the app data folder. VIKI reads the history
through the installed Codex CLI. Reopen a Codex chat from the sidebar to resume its thread.

GitHub Copilot keeps its settings, hooks, servers and sessions in `<data>/copilot`, where
`<data>` is the app data folder. Keep server settings in `mcp-config.json` there. VIKI Agent
writes `settings.json` and `hooks/viki-agent.json` itself. See
[Copilot sign-in and project files](security.md#github-copilot-sign-in-and-project-files).

To show history without starting Copilot, VIKI Agent also keeps a private chat record in
`<data>/chats/copilot`. It writes each message before sending it. If the record cannot be
written, the chat stops. Check **Send history** before trying again.

When you change agents, each agent’s history holds the part it answered. VIKI Agent shows
the parts as one chat. The links between parts hold ids, order, times, agents and models.
The message text stays in the chat records.

Work a chat [hands to another agent](using-the-app.md#hand-work-to-another-agent) is a chat of its own
in that agent's history. VIKI Agent adds a record of ids, times and how the work ended, without
the task, title or result.

### The app's own data folder

The app's own data folder holds `app.sqlite3`, images used by drafts and submitted turns, logs,
a browser profile, `session-tmp/`, the private temp folders of running Claude Code and Copilot processes, and
`review-runs/`, the copies that [checks](using-the-app.md#have-a-change-checked) read. The
**Data locations** view shows the paths of your vaults, the database and its backups, images, logs,
the browser profile, the scratch folder, the chats VIKI Agent keeps itself and Claude Code's folder.
It does not list `session-tmp/`, `review-runs/`, `codex/`, `copilot/` or `magpie/` in the same app
data folder.

The database holds vault and project registrations, settings, session labels and bookmarks, sealed drafts
and submitted text, recorded card answers, queues, routines, task records, Bot usage counts and
other app state. Each agent stores its conversation transcript outside the database.

In a [shared vault](using-the-app.md#share-a-vault-through-git), pulling a card brings in
its text, including any verdict written there. Git leaves the app's run records, locks and
project settings on each computer. Two computers can pick up the same card. Choose one
computer to run the shared queue and leave other clones on **Read-only (existing folder)**
where possible. **Protected** vaults can still run cards.

Default app-data folders are:

| Platform | App-data folder |
|---|---|
| Windows | `%LOCALAPPDATA%\viki-agent` |
| macOS | `~/Library/Application Support/viki-agent` |
| Linux | `$XDG_DATA_HOME/viki-agent`, or `~/.local/share/viki-agent` when `XDG_DATA_HOME` is unset or relative |

`VIKI_DATA_DIR` can select another app-data folder, outside vaults, `~/.claude`, `~/.codex` and `~/.copilot`.

To make a cold copy:

1. Close VIKI Agent.
2. Copy the entire folder together, including SQLite sidecars and, on macOS and Linux,
   `sealing-key-id`.

Sealed values depend on the Windows account or on the matching macOS/Linux keychain item, so
copying the files alone may not make those values readable under another account or path.

### Worktrees and the work home

Worktrees VIKI makes live in the work home, outside the app-data folder. The vault backup does not
touch them, and a **Settings** reset does not turn **Clean up idle worktrees** back on. Archived
worktrees are kept as Git refs under `refs/viki/archive/` for 30 days. The app-data folder also
holds `session-tmp/` and `review-runs/`, which VIKI clears at launch.

### Bot usage log

The Bot usage log stores Claude Code calls as token counts and ids. It excludes message text
and Codex calls. A capture runs at the end of each chat turn and before each usage dashboard or CLI
read; closing VIKI Agent stops a running capture before its next write, and what it had not yet
written is read again next time.

- **Outlives transcript cleanup:** a logged call stays even after Claude Code's own cleanup
  (30 days by default, above) removes the transcript it came from. See
  [Bots](bots.md#token-usage) for how long VIKI Agent itself keeps a call.
- **Not a Reset category:** **Reset** does not clear it; see [Reset](#reset).
- **Not exported:** **Export settings** and **Export diagnostics** omit it.

### Bot learning

For each Bot, the database also keeps what [Learning](bots.md#learning) needs, never message text:

- **Episodes:** each finished Bot turn's time, outcome, kind of chat and tool names, the newest
  2,000 per Bot.
- **Web and MCP marks.** VIKI Agent records which chats read external content and which card
  runs only inherited a write restriction. The mark remains until you clear it.
- **Runs and proposals:** the latest 200 runs per Bot and their proposals, each proposal's text
  sealed like drafts; a run with a proposal still waiting is kept. At most 100 proposals wait per
  Bot.
- **Use counts:** how often each memory record was recalled and judged helpful or harmful, and
  for each score its turn and chat, kept while that turn's episode is kept.

An ordinary vault keeps new records in `memory/`. For protected and read-only vaults, VIKI Agent
stores new Bot records in `<data>/bot-records/<workspace id>/memory/`. To keep those records,
back up the whole app data folder. Removing a Bot deletes the learning rows above but its marks,
which stay until you clear them; unregistering its vault deletes the marks too. Both leave the
record files in place. **Reset** keeps the rows. **Export settings**
and **Export diagnostics** omit them.

### Magpie data

The bundled Magpie process keeps its configuration, provider keys, usage records, history and
caches under the app-data folder's `magpie/` directory. The installed app also extracts its
verified Magpie executable into that directory's `runtime/` folder. Magpie owns its data files;
its provider keys do not use VIKI Agent's encrypted connection store. Its own logs and any
agent configuration it manages can be outside that directory.

VIKI Agent settings exports and settings reset do not include Magpie data. Use Magpie's own
controls to manage its accounts, history and backups. To remove its local data, close VIKI Agent
and delete only the app-data folder's `magpie/` directory. This does not undo agent settings
Magpie changed or remove accounts from other applications.

### Drafts and images

Drafts and submitted turns use local sealed storage.

- **The agent's image copy:** Claude Code, Codex and Copilot also keep a sent picture in their own
  history. Clearing a draft or send history in VIKI Agent does not clear that copy.
- **Unused images:** VIKI Agent may delete an image once no draft or sent turn uses it, so save
  any attachment you need elsewhere before a reset.

### VIKI Agent's own window profile

VIKI Agent's own window keeps a separate Chromium profile outside this app-data folder, in
Electron's own per-OS location:

| Platform | Profile folder |
|---|---|
| Windows | `%APPDATA%\VIKI Agent` |
| macOS | `~/Library/Application Support/VIKI Agent` |
| Linux | `~/.config/VIKI Agent`, or `$XDG_CONFIG_HOME/VIKI Agent` when that is set |

It holds that window's own caches and its saved microphone choice. **Reset** does not clear it;
delete it yourself while VIKI Agent is closed.

## Finding and exporting a conversation

Browse the sidebar to open a chat. Use `Ctrl`+`K` (⌘+`K` on macOS) to
search Claude Code transcripts.

- **Search covers:** session titles, your messages and finished replies.
- **Search omits:** tool input, tool output and thinking. It also excludes the **Other** session
  group.
- **Partial results:** large or unreadable transcripts can produce partial results.
- **Transcripts larger than 256 MiB:** read in bounded windows. Old content may be unavailable in
  the app's history or search even while the file exists.

Open a chat's own tools to **Export Markdown** or export a JSON archive with attachments.

- **Cut text:** if the window says a long prompt's displayed text was cut, inspect the prompt
  before relying on an archive. Use the full submission or transcript view first.
- **Importing an archive:** opens a read-only copy for reference.
- **Settings export and diagnostics export:** contain no conversation transcript.

## Backups, import and Reset

The Data view's vault backup copies a vault's notes, not every file in it.

- **Preview:** review the preview's note count, skipped items and instruction files.
- **Folders left out:** a folder whose name starts with a dot, such as `.agents`, is not copied.
- **Stopped saves:** a skipped `.viki-` file was left by a save that stopped partway, and a note's
  text may be only there. Resolve the save under **Recovery** in the Vault view, then back up again.
- **Limits:** a backup holds at most 2,000 notes and 256 MB, from a vault of at most 20,000 files
  and folders. A larger vault is refused; nothing is copied.
- **Destination:** must be outside registered vaults, the app data folder, `~/.claude`,
  `~/.codex` and `~/.copilot`.
- **Protection:** the backup is not encrypted, and a folder on the same disk does not protect
  against losing that disk.
- **Restore:** verifies a backup into a new folder and registers it read-only. It does not
  overwrite an existing vault. A restore that stopped can leave a folder ending in `.partial`,
  which VIKI Agent does not delete: restoring under the same name is refused until you delete or
  rename that folder.

### Settings and diagnostics files

**Export settings** and **Export diagnostics** each produce a JSON file after a preview.

- **Diagnostics:** can include selected local facts such as paths, settings, vault and project
  registrations or a log tail.
- **Redaction:** VIKI Agent applies a redaction filter, but the output may still describe your
  machine or work. Inspect the file before sharing it. Vault and project names, and their folders
  when you tick **Folder paths**, are kept whole unless they look like they hold a secret.
- **Import settings:** previews and validates settings values. It does not import transcripts,
  vault notes or routines.

The preview shows the current and incoming values side by side. Check each safety setting you
want to change. Those boxes start empty. You can still apply the preview after changing an
unrelated setting such as the pane layout. If a value you selected has changed, make a new
preview. VIKI Agent never imports saved model connections or other credentials.

The backup total in **Data locations** includes upgrade backups and the database and journal
copies kept after an interrupted update. See [Troubleshooting](troubleshooting.md) before
using a backup.

### Reset

Choose the categories to reset and type `RESET` to confirm. The result lists each category
separately. A refusal for one category leaves any completed resets in effect.

- **Settings** removes saved model connections and their API keys and resets other preferences
  to their defaults. It keeps permission modes, the switch for unchecked Copilot versions,
  your Claude accounts and where each is used, the
  choice in **Let Claude Code use its other sign-in methods**, whether idle worktrees are cleaned
  up, Never send rules, the send level, what Decision watches, its permissions and limits, and
  paused routines. It also keeps which agent runs worker chats and each Bot, Bot task limits, the
  daily run limit, automatic learning and project choices, the vaults where Bots ask first, and
  disabled MCP servers.
- **Send history** removes affected Bot thread groupings and releases the Bot worktree of
  each chat whose send history it deletes. A shared thread's worktree is released when none
  of its chats retains send history, even when automatic cleanup is off.
- You can also clear drafts, approval records and chat-only scratch files.
- **Refusals:** the running browser profile is refused, and a scratch folder in use is refused.
  A scratch folder reached through a link is refused too, since the files are somewhere else.
- **Retained items:** an in-flight submission or an answer recorded during this launch can be
  retained, so the result may say **partial**.
- **Other app data:** other data kept by VIKI Agent, including routines, queues, task records and
  bookmarks, is outside these Reset categories. Use **Delete all decision history** or delete
  chosen rows under **Data** on the **Decision** page to clear Decision data.

Reset does not erase Claude Code transcripts or registered vaults. It also keeps other agents’
chat histories, including Copilot’s private records. Reset does not undo changes already made
to files in a vault. It leaves the
database copies that updates made in the app-data folder (`app.sqlite3.v<N>-backup-<id>.sqlite3`),
and those still hold what the app stored at that time. Delete them yourself to remove it there too.

> [!CAUTION]
> Reset is irreversible for the rows it removes. Export any conversation you need and make a cold
> copy of the app-data folder before resetting.

- **Clearing drafts:** can orphan an attachment held only by a draft.
- **Clearing send history:** can remove the app's recoverable copy of sent text and an image's
  original name; its local image copy can then expire.

See [Using VIKI Agent](using-the-app.md) for the controls and
[Troubleshooting](troubleshooting.md) for safe recovery when storage cannot open.
