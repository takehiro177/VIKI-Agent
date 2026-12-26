# VIKI Agent: contributor rules

VIKI Agent is the Decision Engine for an autonomous software factory: it keeps what an
organization knows and decides in a shared VIKI vault (`<vault>`), works out what needs to happen
next and has Bots carry it out within the user's limits. `docs/concepts.md`, "The vision", says why.
It is a local app. Its Python server
(Starlette/uvicorn, 127.0.0.1:8765) runs stock Claude Code or Codex per ordinary chat. The
Claude driver uses stream-json, and the Codex driver uses the CLI's stdio app-server protocol.
Both map their frames to the app's event protocol. The server serves a React UI in a Chromium
app window (Edge `--app` on Windows, a Chromium-family browser on macOS and Linux) or the
Electron app's own window (`desktop/`, ADR-053). VIKI Agent supports Windows 11, macOS on
Apple silicon, and desktop Linux with glibc 2.28 or later.
The composer selects the agent. An ordinary chat can go on with the other agent and back: it
stays one chat made of parts (`conversations/chat_parts.py`), and the next explicit message
carries the conversation text that agent has not seen. Each agent owns its own native session. Claude Code uses its own sign-in, instructions,
skills, hooks and permissions. A Bot session skips the vault's own instruction files (hard rule 4).
An explicitly selected model connection instead sends Claude Code's inference through the
capability-authenticated loopback gateway (`llm/gateway.py`) to the user's configured endpoint.
The gateway supports Chat Completions, Responses API and Anthropic Messages; Claude Code still
executes tools and handles permissions. The app never writes a protected vault. Apart from
bootstrap of a new or empty vault folder and backup restore into a new folder, it writes notes
only in an admitted ordinary vault through the journalled publication service (hard rule 1). It also
runs terminals in its window, each a tab beside the chat tabs: the user's shell in a
pseudoterminal in a trusted code folder or one of its ready worktrees, alone or running a CLI
agent from a fixed list (Scope).

## Roles

- **You**: whoever runs the session here, a contributor and the coding agent working for them.
- **The requester**: the person who runs the session and asks for the work. Unless a rule names a
  maintainer, a go, word or approval it requires is theirs.
- **A maintainer**: whoever keeps this repository's rules and releases it: today the Project
  Owner. A pull request from the Project Owner's own sessions merges on proof, not on a
  maintainer's review (Repository rules).
- **The user**: whoever uses VIKI Agent.

## Scope

Local-vault storage is in scope. Describe only what the code does: a planned capability is not an
implemented one.

- Stdlib SQLite is allowed for transactional session, command and draft state kept by VIKI Agent.
  Add a table only with the behavior that uses it. The Bot usage log (`bot_usage_sessions`,
  `bot_usage_calls`) keeps token counts and ids per model call of Bot-owned sessions, copied from
  their transcripts without their text; it is not a transcript index (ADR-087). No ORM, transcript
  database or vector store.
- Format 52 adds `codex_sessions`, which binds a VIKI chat id and its scope to the Codex thread
  created for it. Store the binding before the first turn goes to Codex. Claude chats keep their
  original ids and preferences. Read Codex transcript pages and titles through its app-server,
  and keep message text out of the binding table.
  Format 53 retains a legacy protected-vault opt-in column. Ignore it. Codex permissions
  use the per-chat mode in `sessions`.
- Vault bootstrap and writes, and any optional private Git synchronization, require the validated
  per-vault services and policy gates. On Windows, macOS and Linux the app bootstraps a new or
  empty vault folder, and in an admitted ordinary vault it saves single notes and renames, moves,
  archives, deletes to recovery and restores them; keep-in-vault makes a create-only copy of a
  chat attachment under `attachments/`; and the Settings instruction editor's Save replaces the
  vault's existing root `AGENTS.md` or `CLAUDE.md` in place (hard rule 1's one exception,
  ADR-082). Off Windows, only a vault on APFS (macOS) or ext4, XFS,
  Btrfs or tmpfs (Linux) accepts these writes; on any other filesystem every such request answers
  `unsupported_filesystem`. Backup restore creates a new folder outside every registered root and
  registers it read-only. The app has no Git synchronization, and no other app write reaches a
  vault. VIKI's vault services never write a protected vault (its Git metadata included) or a
  provider home (`~/.claude` or `~/.codex`). Magpie's separate agent-management features are
  governed by the bundled Magpie scope below.
- Keep the process, authentication, Claude Code permission and privacy invariants below. Nothing
  allows a provider flag, a dependency, a dynamic driver loader or an automatic retry by
  implication; the one retry it allows is a Kanban card's fresh start (see Product scope). A new integration needs its own compatibility evidence.
- Model connections are capped at 8 and sealed with `protection` in the existing app settings
  document (`chat.llm_connections`). Only keys entered by the user in Providers are unsealed;
  no provider credential store is read or copied. Settings and diagnostics exports omit this
  bundle and its qualified default. Portable imports reject qualified defaults. SQLite format
  38 fences these preference semantics from subscription-only readers (ADR-073).
  A connection-qualified model preference pins a chat to that connection; missing,
  unreadable or removed connections refuse rather than falling back to the subscription.
  Runtime capabilities are per Claude process and revoked when it closes. Upstream requests
  require HTTPS except on loopback, verify TLS, and follow no redirects or automatic retries.
  Only the model gateway may translate inference; it executes no tools and persists no history.
  Key renewal preserves connection identity; an active process keeps its key snapshot. Custom
  launches require checked Claude Code 2.1.281 or later and the host-managed provider environment.
  A failed or unfinished inference latches its runtime route until explicit close/reopen.
  Existing history without stored preferences needs an explicit model choice before a connection
  default may route it. Agents › Profiles chats, routine runs and inbox suggestions use native
  models, and so does a Bot whose profile pins no model connection. A Bot-bound session that is
  not a routine run (the Bot's main chat, its task threads and its turns in Bot threads) uses
  the model connection its profile pins as `runtime.model`; a routine run of that profile uses
  the native default model instead, an Agents › Profiles chat on that profile refuses to start,
  and the app's default model connection routes none of them (ADR-080).
- **Codex:** start the stock, user-installed `codex app-server` through `winproc` on stdio.
  Require a reported Codex CLI version of 0.166.0 or later. Sign-in uses `account/login/start`
  on the owner's button press, with the authorized OpenAI URL opened in the system browser.
  Codex owns its sign-in and transcripts under the app's private `<data>/codex` profile. VIKI
  prepares the private directory, reads its account state and models over RPC and keeps native
  credentials in Codex. This profile has its own sign-in. Bind only ordinary window chats to
  Codex. Each launch rechecks the original workspace or trusted project or ready worktree
  and any additional trusted roots selected for the chat.
  Use `chat.codex_mode` for new chats in every location, including protected and read-only
  vaults and chat-only sessions. Full access (the default) requests danger-full-access with
  approvals disabled. Ask for approval and Approve for me use workspace-write, no command
  network access by default, on-request approvals and the user or Codex auto reviewer
  respectively. Keep thread and turn permissions consistent. Check the policy returned
  by Codex before using the thread. Old shared modes reopen as Ask for approval.
  Save permission changes between turns and resume the bound thread on the next send.
  Recheck the chat's folders before completing a pending command or file approval.
  Codex writes directly with its selected permissions, outside VIKI's publication service.
  No automatic retries or
  respawns of a chat process, and no Claude launch settings or VIKI Agent CLI keys in Codex.
  Start and resume send fixed VIKI guidance asking Codex to check applicable `AGENTS.md`
  instructions. Keep local project configuration untrusted and file text out of developer
  instructions.
  A Markdown block in a Codex reply can seed the existing New note editor in an admitted ordinary
  vault. The owner chooses the ref and saves through the journalled publication service.
  The create-only Save can create missing parent folders for `.agents/skills/<name>/SKILL.md`
  under the same lease and ref checks.
- **Handovers:** an ordinary chat can hand a part of its work to the other agent or to a second
  chat of its own and read the result in the same reply (`code/handovers.py`). The other agent
  works in a worker chat in the asking chat's folder, within the worker limits. The plan brake holds
  it only for a provider whose plan it reads (`Provider.plan_pause`). The table `handovers` keeps
  ids, times and codes, no title or text. The app answers the tools itself (`drivers/app_tools.py`):
  Claude Code gets them as a server named in `initialize`, Codex as the dynamic tools of
  `thread/start`, which stay with the thread; `experimentalApi` is on for such a chat only. Codex
  still gets no key and nothing about the app in its environment. Work that ends after its reply
  starts one turn in the asking chat (`code/handover_returns.py`): once for each ask, at most
  `MAX_RETURNS` since a person's message, never for one made before the chat was closed, a Stop there
  or a Stop all, or by an earlier launch, never without a window, right after a failed turn, while
  starts are held (a missing plan reading holds none), or in a mode that reaches full.
  `handover.returned` takes the place of `user.message` for the app's message, live and from history.
  A check (role `review`, kept in `worker_chats.role`) runs in a frozen copy of the asking chat's
  folder, `<data>/review-runs/<session id>`, made before each ask (`code/review_copy.py`,
  `code/review_folders.py`). Making it writes nothing in that folder or its `.git`, and nothing
  there that an agent takes as settings or orders reaches the copy as the change left it.
- **Bundled Magpie:** `llm/magpie.py` supervises the pinned stock Magpie CLI and its dashboard.
  Magpie manages providers, routing groups, retries and failover behind the saved
  connection; pinning that connection does not pin its ultimate upstream provider or model.
  VIKI starts it with `MAGPIE_NO_ACCOUNTS=1`, so Magpie reads no agent's sign-in or credential
  file and serves no subscription account: no subscription bridge, failover between subscription
  accounts or window warm-up. Magpie may change agent configuration, execute its own plugins and
  MCP servers, and keep its own credentials, usage, history, caches and logs. Its dashboard
  exports use the system Save As dialog. Magpie-managed operations and exports use the account's
  filesystem rights, separate from VIKI's note-save publication gates. These are Magpie
  capabilities, separate from VIKI's sealed connection store, Claude session permission cards and
  publication service. VIKI code does not copy Magpie's credentials into its settings or add
  provider flags. Magpie's own files live under `<data>/magpie` through its XDG directories, with
  stock platform log paths where applicable.
  Launch only the checksum-verified bundled executable through `winproc`, on loopback, when
  explicitly opened or when its saved connection is used. A crash requires an explicit open;
  do not respawn it automatically. The dashboard has its own key and isolated desktop session,
  never VIKI's launch token. Build-time preparation pins source, binaries, notices and SBOM;
  VIKI's runtime downloads no Magpie executable. The bundled process disables its user-count
  telemetry and starts with self-updates off; stock dashboard settings and external
  catalog/icon requests otherwise follow Magpie's behavior. This scope is the exception to the
  provider-home, dependency, loader, storage, retry, remote-asset and process restrictions for
  Magpie's internals only. It does not expand VIKI's direct vault writes or Claude launch flags.
- Acceptance tests (`tests/acceptance/**`, `*.accept.test.*`) are frozen. If one looks wrong, say
  so in the pull request: an assertion change needs the Project Owner's word before the
  implementation it affects, and nobody weakens one merely to make a failing check pass.
- Claude Code is the user's own installation (`config._cli`: `VIKI_CLAUDE_CLI`, then in a source
  checkout the Agent SDK's copy, then `config.installed_cli`), and only the SDK's copy runs with
  `DISABLE_AUTOUPDATER=1` (`winproc.child_env`). The app installs neither Claude Code nor Codex and
  changes neither, with one exception: on the user's **Update all** click in Settings › Providers,
  `app/cli_updates.py` runs the installed CLI's own updater (`claude update`, `codex update`) in a
  `winproc.spawn` Job, one at a time. It never updates the SDK's copy, never runs a package manager
  itself, never starts on its own or on a schedule, and never ends a chat or another program to
  free a locked file. An install that WinGet, Homebrew or the system owns gets its command to copy.
  Updater output goes only to the window, never to a log.
- **Terminals:** `code/terminals.py` starts a terminal only on a window's `terminal.start`, through
  `winproc.start_pty`, in a trusted (`ordinary`), persistent code folder at its registered root or
  one of its ready worktrees (`code_checks.trusted_root`); a vault is refused. The terminal runs
  Windows PowerShell on Windows and the user's `$SHELL`, through `/bin/sh`, on macOS and Linux. A
  start names `shell` or an id from the static list `code/terminal_roster.py` `AGENTS`; that agent's
  program, found on VIKI Agent's own PATH (`.com`, `.exe`, `.bat` or `.cmd` on Windows, not `.ps1`),
  runs in the shell with no arguments, and the shell stays open after it ends. The app adds no flag,
  writes nothing into an agent's settings or home, installs nothing and resumes nothing; an agent
  asks for permission in its own terminal. Terminals live in the server process, at most 16, each
  keeping its last 1 MiB of output in memory only: a reloaded window reattaches, quitting VIKI Agent
  ends them, and nothing starts a terminal again by itself. Status (working, needs input, finished)
  is read from the output: OSC 7501 reports (the app answers their probe), Claude Code's and Gemini
  CLI's title glyphs, OSC 133 marks, BEL and a quiet-period fallback. Hard rules 4 to 6 govern
  VIKI's chat sessions, not a terminal's agent; what runs in a terminal acts with the user's own
  permissions, as in any terminal, and the app's own writes still follow hard rule 1. The app writes
  into a terminal only what its windows send and the OSC 7501 probe answer.

Preserve unrelated changes already in the tree; do not get a clean tree by deleting or reverting
them.

## Vault names and metadata: design constraints

How the app names and shows vault notes follows these constraints. Claim a projection, metadata
route or control only once it is implemented and tested. The read and wire contract is the one
`VaultService.metadata` (`POST /api/v2/vaults/{workspace_id}/metadata`) and
`vaults/note_metadata.py` implement and their tests pin; change it only within these constraints.

- Markdown source and canonical relative refs are authoritative. Use `(workspace_id, ref)`
  for note identity, selection, links, bookmarks and write requests; use the native catalog's
  (`profiles/native_assets.py`) `(source_id, relative_id)` for native assets. Display labels must
  not normalize, merge, rename or retarget refs or change link resolution. Every note row visibly
  exposes its exact ref, including duplicate-title, search and bookmarked rows, with accessible
  ref context.
- After supported metadata has actually been read, prefer a non-empty authored `title`, then
  `name`, then the first supported H1, then the path fallback. `name` supplies a label only.
  Preserve an authored title even when it equals `SKILL`, `README` or `index`. Before projection,
  preserve a non-generic legacy wire label. For the path fallback, ordinary files use their stem;
  generic basenames `SKILL`, `README` and `index` (case-insensitive) use `parent / filename`, or
  the filename at the root. Full refs distinguish duplicate parents and display titles.
- Display heterogeneous Markdown tolerantly. Do not impose the VIKI vault's authoring schema
  on other files, require metadata, insert titles or IDs, rename generic files, normalize tags
  or repair source for presentation. Preserve source bytes, BOM, line endings and unknown fields.
  Keep existing wire `title`, `text`, `source`, full-note hash, frontmatter/error, canonical refs
  and search/link offsets compatible; use an additive display projection, not new meanings.
- Preserve the directory scan's zero-content-read contract and current caps. First project the
  selected note from the bytes already read. List enrichment uses a separate bounded, on-demand
  prefix read with explicit metadata coverage, under the read and wire contract above. Preserve
  path/root/alias checks, private exclusions, file admission, actual byte/line budgets and handle
  lifetimes. A prefix cannot supply a full-file hash. Do not fetch every note, repeatedly call
  full-note reads to enrich rows, expand reader allowlists, add caches/indexes or dependencies.
- A display grammar is a supported subset, not general YAML validation or edit serialization.
  Unsupported, unread, truncated and failed metadata differ from absent metadata. Partial reads
  cannot establish vault-wide tag counts or filters. Render labels and metadata as text nodes;
  metadata arrival must not reorder focused rows or update another workspace, list or selection.
- Authored `tags`, `type` and `status` grant no write capability, Claude Code permission or
  memory authority. Skills use the existing native catalog's kind/source/relative ID and coverage;
  a vault `SKILL.md` is not native admission or launch evidence. Memory uses the existing service's
  effective state and exact-content approval; `status: approved` does not activate a memory.
  Keep native and memory parser contracts, allowlists, private exclusions, platform/policy gates
  and provider permissions intact. Note, native-catalog, memory and tile counts have different
  populations; label their source and coverage rather than treating them as interchangeable.
- For organization kept by VIKI Agent, reuse the existing exact-ref bookmarks. Missing or moved
  refs do not silently relink. There are no personal SQLite labels: add no table or feature for
  them before a maintainer explicitly approves a consuming API or control and a schema and
  lifecycle covering revisions, caps, forget/backup/export/reset, older binaries and moved or
  missing refs. Store no extracted metadata or Markdown content under the guise of personal labels.
- Authoring guidance applies only to writes these rules already allow. It does not expand the
  journalled publication service, ordinary-vault admission, protected-root/provider-home rules,
  platform restrictions or excluded instruction names. An instruction-file edit the user
  authorizes directly lets the app's publication service write only what hard rule 1's one
  exception allows: the existing root `AGENTS.md` or `CLAUDE.md`, on the Settings instruction
  editor's Save. Showing names and metadata allows no automatic classification, migration, source rewriting,
  metadata sidecar, storage expansion or new dependency.

## Hard rules (each one is tested once its code exists; breaking one is a review blocker)

1. **Vault writes only through bootstrap or the publication service; never protected roots
   or `~/.claude`.**
   Apart from bootstrap, which writes a welcome note and an optional `.viki/vault.json`
   (with the starter's fixed file set and its manifest) into a new or empty
   folder, and backup restore, which materialises a verified backup into a
   new folder the app creates outside every registered root and then registers it read-only, the
   app writes a vault only to an admitted ordinary vault (persistent, bootstrap complete, matching
   policy revision and root, no protected overlap), only through the journalled publication service
   (`vaults/vault_publication.py`) under the mutation lease (`vaults/vault_mutation.py`). A save,
   and every step of a rename, move, archive, delete-to-recovery
   or restore, runs only against the file's expected SHA-256, or its absence for a new name, so a
   changed file is a conflict, no step replaces an existing name, and nothing is overwritten.
   A delete copies the note's bytes into the app's private recovery store and
   verifies them before it removes the name. Besides notes, the only files it creates are the
   folders a target ref needs and, under `attachments/`, a copy of a chat attachment written
   create-only against that asset's SHA-256. Writes through it work on Windows, macOS and Linux.
   Off Windows, only a vault on APFS (macOS) or ext4, XFS, Btrfs or tmpfs (Linux) accepts them;
   elsewhere the service refuses every write with `unsupported_filesystem` before any vault
   write. A read-only, locked or another user's note refuses the write too. A replace keeps the
   note's permissions and, where the account allows it, its group, else drops group access; it
   does not keep extended attributes, Finder tags, ACLs or the creation date.
   It never writes a protected or read-only root or a provider home, and no step targets
   an excluded name at any depth (the reader's private set; `AGENTS.md`, `AGENTS.override.md`,
   `CLAUDE.md`, `CLAUDE.local.md` and `GEMINI.md` in any letter case; the stage and backup
   prefixes, reserved for the service's own temporary files) or an alias of one, but for one
   exception (ADR-082): on the user's Save in the Settings instruction editor,
   `VaultPublicationService.save_instruction` replaces in place an existing regular file named
   exactly `AGENTS.md` or `CLAUDE.md` at the root of an admitted ordinary vault, against its
   expected SHA-256 and under the same lease, journal, conflict and filesystem gates as a note
   save. It never creates either file, no rename, move, archive or delete operation targets one,
   and it never writes this way another excluded name, a deeper or differently spelled one, or a
   file in a code folder. Only `PUT /api/v2/vaults/{workspace_id}/instructions/{name}` calls it,
   and only the editor's Save calls that route; the replace passes no Claude Code permission
   prompt or hook. A new save or operation step never targets a ref whose first segment is
   `bot-memory`, in any letter case: Claude Code alone writes Bot memory (hard rule 4's fifth
   exception), and recovery still completes or rolls back a step already journalled there. What a
   Bot learns reaches an ordinary vault only as a memory record under `memory/`, written by
   `MemoryService`'s journalled save when the owner applies a sealed learning proposal (ADR-088).
   For a protected or read-only saved vault, the owner's approval writes new Bot records under
   `<data>/bot-records/<workspace id>/memory/` with separate app reviews. Facts about the owner
   require an ordinary vault. Existing records stay in their original store. No Bot, run or hook
   writes one (the write fence and the push guard of hard rule 5 refuse a Bot's
   file-tool write and shell command naming those places, a guard rail a script can get around).
   Other vault changes through a VIKI chat happen inside the native agent. Claude Code uses the
   user's hooks and log. Codex uses the native permissions selected for that chat (Scope).
   Magpie-managed features and exports follow the separate bundled Magpie scope. Vault handles are held
   only for one save, operation step, recovery step or bounded vault read; every other vault or
   provider-home read is open-read-close, and a text read names its `encoding=`.
   An MCP server switch the user flips asks claude.exe (`mcp_toggle`) to save that server's
   on/off for the chat's folder in its own `~/.claude.json`; the app itself writes nothing there.
   A Bot's MCP switch in Bot settings saves only the app's own setting `bots.mcp_off`; nothing in
   Claude Code's files changes.
2. **Every process starts in `winproc`** (`spawn`, `run`, `git`, `open_external`, `start_pty`). ruff
   TID251 bans `subprocess`, `asyncio.create_subprocess_*`, `os.system`, `os.popen` and
   `os.startfile` everywhere else in VIKI runtime code. `start_pty` starts a terminal's shell in a
   pseudoterminal inside a `Job`: on Windows a ConPTY whose process is created suspended and adopted
   before it runs; on macOS and Linux a new session that reopens the pty through `/bin/sh` so it
   becomes the controlling terminal, with no `preexec_fn`. The bundled Magpie executable owns its
   internal program launches under the Magpie scope above.
3. **git** only through `winproc.git()` (`--no-optional-locks -c core.quotepath=off`).
4. **claude argv** only from `drivers/claude/control.build_argv`. Never add a flag. The first
   exception: a single `--mcp-config=<absolute path>` element, in equals form,
   naming a file the app generated under `<data>/mcp/`, passed only (a) when a profile session's
   pinned revision lists app MCP servers and either its workspace policy is `ordinary` or it is a
   Bot-bound session (that Bot's main chat, a task thread, a Bot-thread turn or a routine run of
   that Bot) in an `ordinary`, `existing_readonly` or `protected` vault, where its write fence and
   MCP gate run (hard rule 5), or (b) by
   `scripts/capture.py`'s compatibility scenarios on the requester's recorded go. The second:
   `control.login_argv`, `<cli> auth login --claudeai`, started only by `POST
   /api/v2/provider/login` on the user's Sign in click, in a console window of its own
   (`winproc.open_console`): Windows PowerShell on Windows, Terminal through a private `.command`
   file on macOS, and `xdg-terminal-exec`, else `x-terminal-emulator -e`, on Linux; never
   `--console`, `--sso` or `--email`. The third:
   `--tools=Read,Glob,Grep` and `--strict-mcp-config`, with no
   `--mcp-config`, passed only for the inbox suggestion run's session, a Bot's reflect or dream
   run (`Launch.read_only_tools`; `messaging/bot_reflect.py`, ADR-090), Decision's idea run,
   which runs in its own new, empty private folder, `<data>/idea-runs/<session id>`, as its
   working folder (`decision_loop/idea_runs.py`), and a chat asked for a check, which runs in its
   frozen copy and is refused every permission it asks for (`Launch.reader`, always `manual`).
   None is a Bot-bound session: it gets no
   `--settings` and no system prompt, and only the idea run gets a hook, its one
   deny-every-tool `PreToolUse` callback (`Launch.no_tools`, hard rule 5).
   Never a JSON-string value, a
   relative path, a second `--mcp-config`, or `--strict-mcp-config` outside those sessions. The fourth: one `--add-dir=<absolute path>` element per entry of
   `Launch.add_dirs`, in equals form, at most 7, for at most 3 projects the user shares with vault
   chats (`chat.workspace_ids`; a chat's own change to it waits for Apply): for each, its root, a
   trusted (`ordinary`), persistent code-folder registration at its registered identity, and, when
   that folder exists, its folder in the work home, `<work home>/<slug>` (`projects.slug`), a
   private directory with no link, junction or other reparse point in its chain, holding no
   `.claude`, `CLAUDE.md` or `CLAUDE.local.md` at its top (what Claude Code loads from an added
   folder), in a work home that is, holds and lies inside neither the data folder nor the Bot
   copy area (`worktree_area`). Passed only to an ordinary chat that runs in the launch's own
   folder; never beside `--mcp-config` or `--tools`, and never for a profile chat, a bot, the
   inbox suggestion run or a chat with a session root (ADR-050). The one other
   `--add-dir` use is a Bot code copy: one `--add-dir=<absolute path>` element, in equals form,
   naming `Launch.code_worktree`, a worktree the app made with repository hooks off in its
   private worktree area (`code/worktrees.py` `worktree_area`) from the one trusted
   (`ordinary`), persistent code folder, at its registered identity, that a Kanban card's one
   `project/<slug>` tag names, for any Bot of the card's vault, and bound to that card, whose task,
   check or fix run the window claimed for that session before it started (`worktree_cards`,
   `card_runs`), or to the chat session of the Bot that had it made before (`bot_code_copies`). It is
   passed only to a Bot-bound session prepared
   in an ordinary or protected vault that runs in the launch's own folder, beside that session's
   `--settings` element and, when its profile lists app MCP servers, its `--mcp-config`; never
   beside `Launch.add_dirs` or `--tools`, and never for a routine run, a fork, the inbox suggestion
   run or a chat with a session root. Every spawn, resume included, rechecks the folder's trust and
   registered identity and the copy's `ready` state, and for a card's worktree that no other session
   of that card has a live process, and refuses the launch rather than pass another path.
   `scripts/capture.py` may pass one in its synthetic scratch scenario on the requester's recorded
   go (ADR-081).
   The fifth: one `--settings=<absolute path>` element naming a private, generated hash-named
   JSON file under `<data>/bot-memory-settings/`, holding only `autoMemoryDirectory`,
   `autoMemoryEnabled`, always `false` so Bots keep no auto memory (ADR-087), and
   `claudeMdExcludes`. Every spawn of a Bot-bound session uses it, in an ordinary, read-only or
   protected vault; resume keeps that binding. Resolve the current registered root and Bot
   identity before every spawn. The target is `<vault>/bot-memory/<bot UUID>/` for a session
   prepared in an ordinary vault, else `<data>/bot-memory/<workspace id>/<bot UUID>/`, outside
   the vault (ADR-083); a link, junction or non-folder at any of its levels refuses the launch.
   Only Claude Code creates and writes either folder and its files, under its native
   permissions. `claudeMdExcludes` holds globs naming only that vault's own instruction files
   (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `.claude/rules/`, at its top level and in its
   subfolders), whatever the policy, so Claude Code skips them (ADR-085). No inline JSON,
   other settings keys, non-Bot chat, fork or suggestion run, and no `--add-dir` beside it except
   that session's own Bot code copy (the fourth exception). `scripts/capture.py` may exercise it
   in its synthetic scratch scenarios on the requester's recorded go: alone (ADR-074), through
   the app's model gateway with an app `--mcp-config` (ADR-080), with a Bot code copy and an
   app `--mcp-config` (ADR-081), with the memory folder outside the session's working
   folder (ADR-083), with and without `claudeMdExcludes` in throwaway vault folders
   (ADR-085), and with auto memory off and the write fence's hooks (ADR-087, ADR-089).
   The sixth: `control.update_argv`, `<cli> update`, with no flag, started only by
   `POST /api/v2/cli-updates` on the user's **Update all** click. While `updates.check` is on,
   `app/cli_updates.py` also asks the npm registry for the two packages' latest versions when the
   window reads the update status.
   Explicit model connections add no flags: the existing `--model` carries the native model ID.
   Only the gateway's process-scoped capability and loopback URL enter that Claude process's
   environment; the upstream API key remains in the server. An ordinary chat opened through the
   window also gets `VIKI_AGENT_URL`, `VIKI_AGENT_KEY` and `VIKI_AGENT_CLI` in its environment: a
   per-process credential and loopback address for that chat's own `viki-agent` command, revoked
   when the process closes; every spawn, resume included, gets a fresh key (ADR-086). A profile
   chat, a Bot-bound session and a routine run share one durable origin and never get them,
   reopened from the window or not. A Decision mission, the inbox suggestion run and a bridge
   chat get none of their own while VIKI is driving them (created without the flag, with
   read-only tools, or with a session root); the owner reopening one of their transcripts from
   the window resumes it like any other chat opened there, key included (decision D-2).
   A worker chat, which a key-holding chat starts through `viki-agent chat start` in a worktree
   that chat made (`code/worker_chats.py`), is the exception to that resume: it never gets them,
   reopened from the window or not, which guards against a worker using the CLI but is no
   boundary, since a worker runs as the user's account (docs/security.md, Worker chats). Every
   spawn of a writable, non-profile chat, resume included, first asks the worker check (`SessionManager.bind_workers`, the session's `worker_chats` row),
   and a worker's launch (`Launch.worker`) drops `agent_cli`; until that check is bound, no chat
   gets a key. A worker runs at its worktree root (a session root), with no `--add-dir`:
   `build_argv` refuses a worker launch without its hooks and that folder, or beside Bot memory
   settings, `add_dirs`, an app MCP config, read-only tools, a Bot code copy, a fork, a system
   prompt or a CLI key, and adds no element for it. A chat that was handed work is such a worker,
   without a worktree, in the asking chat's folder (`WorkerChats.start_beside`).
   The app's own tool server, `viki` (`drivers/claude/app_server.py`), adds no flag, file or port:
   it is named in `initialize` (hard rule 5), only for an ordinary Claude Code chat that may hand
   work over (`app/handover_tools.py`), not for a worker, Bot-bound session, routine run, profile
   chat, read-only run or chat on a model connection.
   `winproc` strips any inherited `VIKI_AGENT_*` variable from every spawn regardless. Every
   Claude process the session manager starts also gets `CLAUDE_CODE_TMPDIR`, naming a private
   folder `<data>/session-tmp/<8 hex>` made for that process alone, or none when it cannot be
   made; the app deletes it with its contents once the process has exited, and at launch deletes
   what an earlier run left there. Sessions
   without an explicitly
   resolved gateway route start on whatever sign-in the user's Claude Code is set up with while
   **Let Claude Code use its other sign-in methods** (`chat.other_sign_in`, read once at
   launch) is on, as it is by default: an app that runs Claude Code may not restrict its
   built-in sign-in methods. The subscription billing gate applies to them only while the user
   has turned it off or the setting cannot be read, and a gateway route still refuses on a
   billing preflight conflict. Gateway starts
   do not establish subscription-login or native-model-catalog evidence.
   Programs the bundled Magpie starts follow the bundled Magpie scope; this rule governs VIKI's
   directly managed Claude sessions.
5. **Control frames only reach the SDK.** `ClaudeTransport` yields `control_*` frames to the
   SDK's Query and sends everything else to the session queue. Never call
   `receive_messages()`; never import `claude_agent_sdk._internal`. Outbound, the transport adds
   to the SDK's `initialize` request only `perTaskStopAffordance`, `sdkMcpServers` (`["viki"]`)
   for a chat that has the app's own tools (`amend_initialize`) and, for a Bot-bound session,
   `appendSystemPrompt`: that Bot's pinned profile instructions, the memory rule and the Bot
   rules (`messaging/bot_memory_rule.py`), then the team block (`messaging/bot_team.py`), then
   the approved memory records it recalls (`messaging/bot_recall.py`, ADR-087), resolved before every spawn, resume included
   (`ProfileLaunchService.bot_system_prompt`, ADR-084, ADR-085). No other session gets a system
   prompt, and no argv element or file carries one. The SDK's own `initialize` names hook
   callbacks only for a Bot-bound session (routine runs included), a worker chat and Decision's
   idea run (hard rule 4).
   A Bot-bound session's are the `PreToolUse` matchers of its
   write fence, MCP gate and push guard (`messaging/bot_fence.py`, ADR-089, ADR-094). The write
   fence also refuses the tainted places to a session with a card run the app started (a task,
   check, fix or routine row of `card_runs`, bound at any time) without marking it
   (`card_runs.app_card_run`, `MSG_CARD_RUN`), for file-tool writes only. A worker's
   are three, from `WriteFence.for_worker(...).worker_hooks()`, rebuilt at every spawn: the write
   fence, which besides its every-session rules lets a Write, Edit, MultiEdit or NotebookEdit land
   only inside the worker's worktree or `<data>/session-tmp/`; the MCP gate with every server off,
   so it refuses every MCP call; and the push guard. A worker has no taint hook. The MCP gate
   refuses a call to a server the owner turned off for that Bot in Bot settings (`bots.mcp_off`),
   read at each call. The push guard (`messaging/push_guard.py`, `messaging/shell_paths.py`) is the
   fourth `PreToolUse` callback beside them. It reads only a command's text and refuses what it
   recognises: a shell command that pushes in the spellings it recognises (including one carried in
   an environment value, in the text after `::` of a remote-helper transport, in a PowerShell
   `(...)` at Git's subcommand place, or hidden by an expansion inside the word or by PowerShell's
   typographic quotes, and any switch that turns on Git's `ext::` transport), a `gh`
   command outside a read-only list, and a command naming the vault's protected places, VIKI
   Agent's data folder (`<data>`) or Claude Code's homes. Claude Code's homes are `~/.claude`,
   `~/.claude.json`, the app's Claude home and each `chat.claude_accounts` folder
   (`bot_fence.claude_code_homes`, `FenceRoots.claude_homes`), kept for Bots and workers alike in
   a list apart from the vault's places, so a worktree's own `.claude` folder and instruction
   files stay writable. The write fence refuses a Bot's or a worker's file-tool write in `<data>`,
   except under `<data>/session-tmp/`, and in Claude Code's homes. The guard's check runs off the event loop and refuses past
   `GUARD_DEADLINE_S`. It is a guard rail, not a sandbox. It does not see encoded
   escapes (`$'\147it'`), Git config files, `include.path` and hooks, `ext::` already allowed in
   your own Git config, `git lfs pre-push`, Git plugins, `curl` with a token, `xargs` reading the
   subcommand from a file, links and junctions,
   a command on a folder that holds a protected place, or bare names after `cd`. The idea run's
   is one `PreToolUse` callback that matches every tool and answers every call with
   `permissionDecision: "deny"` (`drivers/claude/no_tools.py`, `Launch.no_tools`); `build_argv`
   refuses it without read-only tools or beside any other hook, and adds no element for it.
   All are built from
   `ClaudeAgentOptions.hooks`. A fence, gate or guard callback
   answers only nothing or `permissionDecision: "deny"`, never `allow` or `ask`, so every other
   call still reaches the permission card or the mode's own decision; an internal error denies.
6. **Permissions.** Cards offer only Allow once and Deny. The only permission
   update ever sent is `setMode`, in reply to ExitPlanMode. Never send `bypassPermissions` or
   `dontAsk`; never forward `suggestions`. The user's mode pick in a chat header is not a
   permission update: it is the SDK's `set_permission_mode` control request
   (`ClaudeControl.set_permission_mode`), only to a mode in `PERMISSION_MODES`, never for a
   profile chat. A Bot's card session gets `auto` another way: `ProfileLaunchService.prepare`
   chooses it when the card's trusted project is switched on in `bots.auto_projects`, the Bot's
   profile pins no mode, and the session's own card run (or the copy bound to this session)
   belongs to that Bot; a card run that reaches no copy, on a card with no `worktree_cards` link, gets
   `auto` when its vault is not in `bots.manual_vaults` (Bots work on their own, on by default) and is a registered, persistent ordinary or
   protected vault and the run belongs to that Bot; it is neither a header pick nor a permission
   update. Every start and
   resume rechecks the switch and the project's trust, or the vault's switch (`auto_off`) unless the default mode is
   Auto; a vault card session whose card run is no longer on record (pruned) is not rechecked.
   A worker chat's mode comes only from the owner's **Hand work to other agents** setting
   (`chat.worker_mode`, outside `CHANGE_SETTINGS`): when `WorkerChats.start` admits the worker it
   stores Ask (the default) as `manual` and Auto as `auto`, and Off starts none; the calling chat
   names no mode. A handed-over chat gets the lower rung of the asking chat's mode and that setting,
   never above auto (`worker_chats.handover_mode`, over each provider's `modes`), or is refused.
   A chat asked for a check has one mode, `Provider.reader_mode`, whatever the asking chat's is.
   Its driver holds it to reading: Codex by the `readOnly` sandbox and approval policy `never`,
   given again with each turn. The role is read from the store at every spawn, and a mode change
   or fork is refused.
   The app's own tools pass without a card for the chat's own agent and are denied to its
   subagents; `hand_over` itself shows a card before it starts a new handover, unless that setting
   is Auto and the asking chat's mode reaches auto. Every spawn of a worker, resume included, and
   each message that starts a turn in one refuse `auto` unless that setting or the default mode is
   Auto (`MSG_WORKER_AUTO_OFF`), and `chat send` answers `worker_mode_changed` before sending. For a
   handed-over chat both `auto` and Codex's
   `auto_review` also need the asking chat to reach auto at that moment (`_auto_beside`). Storing
   that mode is neither a header pick nor a permission update.
7. **Security.** Per-launch token, kept in `sessionStorage`, never logged: on Windows it rides the
   `--app` URL's fragment; on macOS and Linux the browser's argv names only a private
   redirect page (a fresh 0600 file in the 0700 `<data>/run` folder) whose meta refresh carries the
   fragment, so on macOS and Linux no argv holds the token. The WebSocket authenticates with its
   first message within 5 s; REST (the sessions, search and rails routes) uses `Bearer`. The
   separate `/api/llm/runtime/` gateway accepts only its process-scoped credential, refuses
   requests carrying an Origin, and accepts no window token; only
   the static bundle is open. The `/api/agent/` surface likewise accepts only a chat process's own
   key, refuses any Origin and accepts no window token; a safety-list change instead waits for
   Apply at `/api/v2/agent-changes`, which accepts only the window token.
   TrustedHost
   `127.0.0.1:8765`/`localhost:8765`;
   Origin checked before `accept()`; strict CSP. Markdown renders without raw HTML; links only
   http/https/mailto, opened through `open.url`; tool output, hook text, reasons, snippets and
   titles are always text nodes. Terminal messages (`terminal.*`, `code/terminal_socket.py`) ride
   only the authenticated window WebSocket and add no `/api/` route, so a chat's `viki-agent`
   command has no terminal operation; a start carries a workspace id and `shell` or a list id, not a
   path or an argument. Terminal links open only http/https, on click, through `open.url`; OSC 52
   clipboard sequences are ignored; a terminal title is a text node. With `--window-host=<pid>`
   (`__main__._window_host_pid`) the server instead writes each window's URL, its fragment included,
   only to its stdout pipe to that app (`window_host.WindowHost`), so on every OS no argv holds the
   token; that app's windows run with context isolation, the renderer sandbox and no Node.js, load
   only `http://127.0.0.1:8765` (`desktop/policy.mjs` `APP_ORIGIN`), open no other window, and grant
   only microphone audio, notifications and clipboard writes, to that origin only. The desktop
   window refuses to start at all, checked before the single-instance lock, when Chromium's sandbox
   is off (`sandboxOff`, `desktop/policy.mjs`): an error dialog shows instead of any window, telling
   a Linux user to install VIKI Agent's `.deb` package instead (ADR-055). The bundled Magpie
   dashboard is the separate-origin exception: its `WebContentsView` uses its own nonpersistent
   session, sandbox and context isolation, no preload or Node, and no access to VIKI's origin or
   launch token. Its trusted return header is separate from Magpie.
8. **Logging.** WARNING and above, to `<data>/logs`: `%LOCALAPPDATA%\viki-agent\logs` on
   Windows, `~/Library/Application Support/viki-agent/logs` on macOS, and
   `$XDG_DATA_HOME/viki-agent/logs` (`~/.local/share/viki-agent/logs` by default) on Linux.
   Never the token, prompt text, frame bodies or terminal content (output, input or titles).
   These logging restrictions govern VIKI-owned logs; Magpie owns its stock logs and usage
   records under the bundled Magpie scope.
9. **Fixtures** are scripted sessions or synthetic, scrubbed with
   `scripts/scrub_fixture.py`. Never copy anyone's real transcripts or vault text into the repo.

## Do-NOT list

- **Libraries:** no Tailwind, streamdown, assistant-ui, cmdk or shadcn. No state, query,
  router or virtualization libraries. No shiki, prism, mermaid, katex or rehype-raw. No FastAPI
  and no pydantic models of our own.
- **Storage:** only the stdlib SQLite store kept by VIKI Agent, as Scope allows it; no ORM, cache
  file, persisted transcript index or vector store. The one `sealing-key-id` record kept beside
  the store on macOS and Linux (the sealing key's id, never key material) is not a cache
  file, and neither are the Bot memory files Claude Code writes under `<data>/bot-memory/`
  (hard rule 4's fifth exception): VIKI Agent creates and writes none of them and reads them only
  through the Bot memory view's bounded, read-only route and the Learning card's import, which
  turns each into a proposal (ADR-088). App-side Bot records under `<data>/bot-records/` are
  owner-approved Markdown in the vault record grammar. Only the app publishes them, with a
  private file, exclusive creation and hash-checked replacement. The Bot learning tables hold
  no prompt or reply text:
  an episode indexes a finished turn, and a reflect or dream run reads its excerpts from the
  transcript only to build that run's prompt; a proposal's body is sealed like other private
  rows.
- **Dependencies:** add none and never edit `uv.lock` or `package-lock.json`; to propose one, ask
  a maintainer, who adds and locks each approved dependency. One change needs no further go in
  the Project Owner's own sessions (the Project Owner's decision, 2026-12-19): a version change
  that only clears a published security advisory, when the fixed version was published before
  the pin date that already applies to it (`before=` in that folder's `.npmrc`; in
  `pyproject.toml`, `exclude-newer` or the package's own `exclude-newer-package` date), so no
  date gate moves. It takes the smallest version that clears the advisory, and the rest of the
  lock moves only as the package manager resolves that version's own requirements inside the
  same gate. The approved exceptions:
  the stock Magpie CLI pinned by `desktop/build/magpie-release.json`, prepared only by
  `scripts/prepare_magpie.py` and distributed with its notices and Go-module SBOM;
  `pillow==13.0.0`, for isolated image workers only; importing Pillow in the server process is
  not allowed. `cryptography==50.0.1`, imported only by `protection.py`, for AES-256-GCM sealing
  on macOS and Linux. `electron` 44.9.3, pinned exactly in `desktop/package.json`, locked in
  `desktop/package-lock.json` and used only by `desktop/`. `nuitka==4.2.2` in the
  `build` dependency group, run by `scripts/compile.py` to compile the app and by
  `scripts/compiled_smoke_app.py` on Windows for its test stand-ins (ADR-054); it is never a
  runtime import. `electron-builder` 26.18.1, pinned exactly in `desktop/package.json` as a
  build-only devDependency, run only by `desktop/build/dist.mjs` to build the installers
  (ADR-055); that file's `overrides` give it cross-spawn 7.1.1, minimatch 11.0.10, tar 8.0.2
  and plist 5.1.3, and give it and `electron-updater` semver 7.8.6. The advisories cover
  cross-spawn 7 below 7.1.0, minimatch 7 to 11.0.9, tar below 8.0.2, plist below 5.0.1 and
  semver 7 below 7.8.6. The tar override also reaches
  node-gyp, whose header download needs tar 7's stream form, and on Windows cross-spawn 7.1.1
  runs a batch file it finds in PATH with the working folder in `%~dp0` (fixed in 7.1.2),
  which breaks `npm.cmd` and `node-gyp.cmd`; both overrides hold only while `npmRebuild`
  stays false (`desktop/test/policy.test.mjs`). `electron-updater` 6.8.10, pinned exactly in
  `desktop/package.json`, imported only by `desktop/updates.mjs`, which checks for a newer
  release with `autoDownload` off and never downloads or installs one; `build.publish` names
  the public GitHub release. `@xterm/xterm` 6.0.0, `@xterm/addon-fit` 0.11.0 and
  `@xterm/addon-unicode11` 0.9.0, pinned exactly in `frontend/package.json`, locked in
  `frontend/package-lock.json` and imported only under `frontend/src/components/Terminals/`, for
  the terminal tabs.
- **Claude CLI flags:** only those in `build_argv`, plus `login_argv` and `update_argv`. No `--append-system-prompt`,
  `--allowedTools`, `--disallowedTools`, `--strict-mcp-config`, `--max-turns`, `--bare`,
  `--setting-sources`, `--system-prompt`, `--agent`, `--agents`, and no permission-bypass
  flags. `--mcp-config` only as hard rule 4 allows; `--strict-mcp-config` only under hard rule 4's
  third exception, for the sessions it names only. `--add-dir` only as hard rule 4's fourth
  exception allows. `--settings` only as hard rule 4's fifth exception allows.
- **Files:** no vault writes except through the journalled publication service (and
  bootstrap or restore of a new folder), no instruction-file write but hard rule 1's one
  exception, none under `~/.claude` or a provider
  home, no reading provider credential stores (the app may unseal its own user-entered model
  keys as Scope allows), no remote assets (no Google Fonts link).
- **Product scope:** VIKI adds no telemetry or tray; Magpie's external services follow its
  bundled scope above. Electron is only the desktop app in `desktop/`
  (ADR-053); its installers are built only as `desktop/`'s electron-builder targets, and the app's
  own release check runs only through `desktop/updates.mjs`, asked by the server while `updates.check` is on
  or on **Check now**, which shows a notice and opens the releases page; the one other version
  lookup is `app/cli_updates.py`'s npm registry read; self-install waits for
  signed builds per OS (ADR-055). No automatic respawn of `claude` or of a terminal and no
  automatic turn retries (a Kanban card's one retry and an Ops delivery are fresh card starts, as
  an automatic first start is, and neither follows a run its owner stopped; the browser
  WebSocket's reconnect backoff is the one exception). No
  plugin loader or dynamic driver registry: the chat providers (`drivers/roster.py`, and
  `CHAT_CAPABILITIES` in `frontend/src/state/chatAgents.ts`) and the terminal agent list
  (`code/terminal_roster.py` `AGENTS`) are static data in the source, not read from disk or
  settings. A control that is not implemented must not claim a completed operation. Voice is
  optional.

## Repository rules

- Never touch a real vault, `~/.claude` or another provider home; never read secrets or
  credentials.
- Never `git stash`, `checkout` or `reset`; `git restore` only to unstage or to undo a stray edit
  to a file that was clean when the work started. One commit per change, pushed only when the
  requester approves.
- No person reviews or merges a pull request from the Project Owner's own sessions. The session
  that built it merges it, once two things hold for its exact head commit: a fresh session, one
  that wrote none of the change and was started without the builder's conversation, has returned
  PASS on that commit; and the checks this file requires for the change have run on that commit.
  The pull request records the verdict, the commit it covers and each check's exit code. The
  checks start on a head that holds main's tip of that moment; if main then gains a commit that
  touches a file the change touches, merge main in and prove the new commit. The merge is
  `gh pr merge <n> --squash --match-head-commit <full sha>`. Never `--admin`, never a force push.
  A new commit needs both again. Two kinds of pull request still need the Project Owner's word: a
  release (CONTRIBUTING.md, "Release a version"), and one from anyone else, after the acceptance
  CONTRIBUTING.md asks for. The Project Owner may always merge by hand.
- `.agents/`, `.claude/`, `docs/decisions/` (the ADRs) and the documentation media sources
  (`docs/assets/motion/`, the video manifest and provenance) are git-ignored and stay on the
  maintainer's disk; never force-add them. An `ADR-n` citation names one of those decision
  records; the rule beside it is complete without it.
- No real-data run, no screenshot shots (`frontend/e2e/*.shots.ts`) and no live or paid provider
  run without the requester's recorded go.
- Repo files never hold a home path, your username or a PR URL. Write `<repo>`, `<vault>`,
  `%LOCALAPPDATA%`, "PR #n". The owner's handle is allowed only where `tests/test_fixtures_clean.py`
  exempts it: the exact public repository URL in the root README and `docs/index.html`, the
  exact GitHub profile URL in the root README, the exact GitHub Sponsors URL in the root README
  and `docs/index.html`, the GitHub Pages site's front page URL (with an optional anchor) in the
  root README, the exact URLs of the FOSSA
  license and security badges and the FOSSA project page they link to in the root README, and the
  single rule line of `.github/CODEOWNERS` and of `.github/FUNDING.yml`. That test scans tracked
  and untracked files.
  Words that identify you beyond your account name, such as a family name or an employer, go in
  the git-ignored `.private-words.json` (`scripts/scrub_fixture.py` `PRIVATE_FILE`), never in a
  repo file.
- There is no GitHub CI (ADR-056): GitHub runs no checks on a pull request. Its one workflow,
  `.github/workflows/release.yml`, builds the installers for a pushed `v*` tag into a draft
  release, or, run by hand, into workflow artifacts with no release. A pull request's evidence is
  the full check on Windows plus
  `uv run --directory <repo> python scripts/linux_check.py`, which runs the Linux suites in
  Docker on the working tree and, for a suite where a test still fails when rerun alone, on its
  merge base with `origin/main`; only failures main does not share count (exit 1; 2 when it cannot
  run). For a change whose every path lies under `frontend/` or `docs/` or is a `.md` file in the
  repo root, the Windows check may be `scripts/check.py --since origin/main`, which skips ruff and
  pyright and runs only the Python tests that can see window files; the Linux check never takes
  `--since` and runs everything. By the Project Owner's decision of 2026-12-17, a change to
  documentation alone needs fewer checks and no Linux run. Documentation here is `docs/`, the root
  `.md` files, `.github/CODEOWNERS` and the `.md` files under `.github/`. Its checks are
  `scripts/check.py --py --since origin/main`, which runs every Python check when a changed path
  lies outside its window, as `.github/` does, and, when a file under `docs/` or the root
  `README.md` changed, the frontend's `test:docs`, `check:docs` and `test` scripts
  (`npm --prefix frontend run <script>`). The selection has the limits the script's docstring
  names, such as a test that reads only a root `.md` file other than the README: run a test it
  misses by name. A test that fails and then passes when rerun alone is reported
  as flaky and does not fail the check: the Linux check reruns every suite's failures, and
  `scripts/check.py` reruns the stages its docstring names and prints `FLAKY: <ids>`. Add
  `--suite package` or `--suite compile` for an installer or compile change. No suite runs on
  macOS. A code change under `desktop/` is covered per pull request by the Linux check's `desktop`
  suite. The run of `npm --prefix desktop run e2e` on Windows by hand, with VIKI Agent closed,
  belongs to a release (CONTRIBUTING.md, "Release a version", step 4).
  Never push a `*-ci` branch.

## Where things are

`src/viki_agent/` (the Python server), `frontend/` (Vite + React 19 + TS strict, plain CSS),
`tests/` (`replay.py` and `fake_claude.py` are the one replay engine), `scripts/`, `desktop/`
(the Electron window host: `main.mjs`, `window.mjs`, `policy.mjs`, `server.mjs`, `updates.mjs`,
`build/dist.mjs`). Find modules by symbol under `src/viki_agent/` and `frontend/src/`.
`src/viki_agent_main.py` is the compiled app's entry point (ADR-054).

## Commands (`<repo>` is the checkout the session runs in; run from anywhere)

```powershell
uv run --directory <repo> python scripts/check.py           # everything
uv run --directory <repo> pytest -q tests/test_transport.py
npm --prefix <repo>\frontend run test    # lint | typecheck | build | e2e
```

On macOS and Linux, the same commands run repo-relative from the repository root:

```bash
uv run python scripts/check.py
uv run pytest -q tests/test_transport.py
npm --prefix frontend run test
```

The desktop window (`desktop/`, ADR-053) adds `npm --prefix <repo>\desktop run test` (also
`lint`, `smoke` and `e2e`; `e2e` starts the real app and server, so it usually runs on Linux in
Docker under xvfb) and `npm --prefix <repo>\desktop start`,
with the same POSIX forms as above. `scripts/check.py`'s frontend lane also runs desktop `lint`
and `test`.

`scripts/check.py` runs pyright three times: `--pythonplatform Windows`, then
`-p pyright-posix.json --pythonplatform Linux`, then `-p pyright-posix.json --pythonplatform
Darwin`, so every `sys.platform` branch is type-checked from any one host. No CI service runs this gate
(ADR-056): run it on Windows locally and on Linux in Docker.
Run the browser e2e (`npm --prefix <repo>\frontend run e2e`) only after a fresh build; its scratch
test server takes a free loopback port. The local e2e can hit a native vitest crash (exit
3221226505, Node 24.15.0); an unchanged rerun settles it.

`scripts/compile.py` builds a standalone folder app (ADR-054); it refuses to run against an
editable install (exit 2) and prints the non-editable command to use instead.
`scripts/compiled_smoke.py` and `scripts/compiled_smoke_app.py`, each with a `--app <binary>`
option, smoke-test the compiled workers and the whole app; the app smoke refuses to start while
`127.0.0.1:8765` already answers.

`npm --prefix <repo>\desktop run dist` (`desktop/build/dist.mjs`, ADR-055) builds VIKI
Agent's installers once `scripts/compile.py` has produced `dist/compiled/`; it refuses with no
compiled backend there or on any argument outside its build-flag allowlist (`ALLOWED_ARGS`),
always appends its own `--publish never`, signs only from a complete set of `VIKI_*` secrets in
its own environment, and strips every other signing or GitHub-token variable (any letter case)
from electron-builder's environment. Output: `dist/desktop/`.

In a Bash tool on Windows, `$'\r'` can expand to nothing, so `grep -c $'\r$'` counts every line;
check line endings with `git ls-files --eol`.

## How work runs here

For every change:
- Never edit acceptance tests (`tests/acceptance/**`, `*.accept.test.*`); add your own beside
  them. Never use `--no-verify`.
- Only the complexity the task needs: no speculative options, layers or helpers used once.
  Small functions, names that say what things are, comments that say why.
- A chat feature answers for every provider. Add a field to the provider table
  (`drivers/provider.py` on the server, `CHAT_CAPABILITIES` in the window) and read it; do not
  compare with a provider's name outside that provider's folder.
  `tests/test_provider_seams.py` holds how many such comparisons each file has left.
- Tests inject timers and never sleep, except to poll real OS state in process tests. A wait for
  something that must happen uses a hang guard of at least 30 s (`HANG_GUARD_S = 30` in Python,
  `HANG_GUARD_MS` in `frontend/src/testing/hangGuard.ts`) and no shorter timeout of its own; a
  check that something does not happen advances injected time or waits for a sibling event. A
  bound on real work is not a hang guard.
- A behaviour change updates the one doc page that owns the fact (grep the symbol) in the same
  pull request.

### Docs: lookup, not reading

- Do not read `docs/` pages or ADRs for orientation. Grep by symbol and read only that section. A
  plan or brief that names a page is the exception.
- Cite file and symbol, never a line number: `tests/test_doc_policy.py` fails on a `file.py:<line>`
  cite (a number after the colon) in the shipped docs.
- State only what a test or a measurement shows. No "never", "always" or "no longer" unless a test
  pins it.
- Before writing a page a user reads (README, `docs/`, Help), read CONTRIBUTING.md › Write
  documentation. `tests/test_doc_style.py` fails on the rules a test can check: em dashes, the
  listed words, arrows on links, small labels and decorative numbers on the guide's front page,
  exclamation marks, videos, and a README feature the guide does not list.
- Release notes go in the GitHub release, one line per user-visible change, with no mechanisms
  and no test counts; the in-app **What's new** (`frontend/src/help/whats-new.md`) summarizes the
  release for users. `docs/known-issues.md`: only what a user could hit. An ADR: only a decision
  that constrains future work (a hard rule, a storage format, a protocol), in about 80 lines.
- Process records (plans, designs, progress logs, review and gate reports) are not committed. A
  plan lives in the git-ignored `docs/work/`; the PR description records the change and each
  remaining open item in one line.

## Style

Python 3.14, ruff (line length 100), pyright standard, `from __future__ import annotations`,
dataclasses rather than pydantic. TypeScript strict with Biome; React function components;
plain CSS using the tokens in `frontend/src/styles/tokens.css`. User-facing strings are English
only, with no translations: each catalog in `frontend/src/i18n/` holds one English table
(`defineCatalog`). Text in another script appears only as data the app matches or speaks, each
with its reason in `DATA` of `frontend/src/englishOnly.unit.test.ts` or
`tests/test_english_only.py`. The product, package, commands and folders are VIKI Agent
(`viki-agent`, `viki_agent` in Python); `VIKI_*` names stay, and stored values use `viki-agent`
too (the keychain service name, id namespaces, the transcript entrypoint).
`tests/test_legacy_names.py` fails on the app's former name in any tracked or untracked path or
line, with no exception. Kanban is the only name of the card folder, its skill and its settings
key; the same test fails on the former name in any tracked or untracked path or line, with no
exception.

The desktop window (`desktop/`) is plain ES modules with JSDoc, checked by the frontend's Biome
and Node's built-in test runner.
