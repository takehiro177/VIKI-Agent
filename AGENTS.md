# VIKI Agent contributor rules

VIKI Agent runs local chat agents, Bots and terminals alongside a Markdown
vault. The server lives in `src/viki_agent/`, the React window in `frontend/src/` and the
Electron host in `desktop/`. Support Windows 11, Apple silicon macOS and desktop Linux with
glibc 2.28 or later. The requester approves work unless a rule names the Project Owner,
who is the maintainer. The user is the person running the app.

## Repository rules

- Preserve unrelated changes. Never use `git stash`, `checkout`, `reset` or `--no-verify`.
  Use `git restore` only to unstage or undo your own stray edit to a file that started clean.
  One commit per change. Push only with the requester's approval. Never force push or push
  a `*-ci` branch.
- Keep real vaults, provider homes (including `~/.claude` and `~/.codex`), credentials and
  secrets off limits. Real-data runs, screenshot runs (`frontend/e2e/*.shots.ts`) and live
  or paid provider runs require the requester's recorded approval.
- Leave acceptance tests (`tests/acceptance/**`, `*.accept.test.*`) intact. Add coverage beside
  them. Flag a suspect assertion in the PR. Changing it requires the Project Owner's approval
  before implementation. Never weaken one to pass a check.
- Keep home paths, usernames, PR URLs and identifying details out of repository files. Use
  `<repo>`, `<vault>`, `%LOCALAPPDATA%` and “PR #n”. Use the ignored `.private-words.json`
  for private terms. Preserve only the exact public identity exceptions in
  `tests/test_fixtures_clean.py`. Never force-add local `.agents/`, `.claude/`,
  `docs/decisions/` or documentation media sources, manifests or provenance.
- Run checks locally. GitHub provides no PR checks. Follow **Before submitting** in
  `CONTRIBUTING.md` for reruns, reporting, generated docs and the Linux comparison base.

| Change | Windows, from the repo root | Linux in Docker |
| --- | --- | --- |
| Default | `uv run python scripts/check.py` | `uv run python scripts/linux_check.py` |
| Only frontend, docs or root Markdown | Windows may add `--since origin/main` | Full run |
| Documentation alone | `uv run python scripts/check.py --py --since origin/main` plus the scripts below | Skip |

Documentation alone covers `docs/`, root Markdown, `.github/CODEOWNERS` and Markdown under
`.github/`. If it touches `docs/` or root `README.md`, also run `npm --prefix frontend run`
with each of `test:docs`, `check:docs` and `test`. Run tests missed by the selection by name,
especially those reading only other root Markdown. See `scripts/check.py` for selection limits.
Add `--suite package` or `--suite compile` to the Linux run for installer or compile changes.
No macOS suite. Build fresh before browser e2e. Reserve Windows desktop e2e for release with
the app closed. For focused checks use `uv run pytest -q tests/test_transport.py` or
`npm --prefix frontend run test -- <file>`.

For a PR from the Project Owner's own session, the builder merges on proof without human
review. Start checks on a commit containing the current main tip. Require both a PASS from
a fresh session that wrote none of the change and lacks the builder's conversation, and the
required checks, all on that exact head. Record the verdict, SHA and each exit code in the PR.
If main advances over a touched file, merge main in. Repeat both proofs for any new head.
Use `gh pr merge <n> --squash --match-head-commit <full sha>`, never `--admin`. Releases
and outside contributions still need the Project Owner's approval after the applicable
steps in `CONTRIBUTING.md`. The Project Owner can merge by hand.

## How work runs here

- Keep changes small. Avoid speculative layers and single-use abstractions. Use descriptive
  names and explain non-obvious reasons. Keep desktop code in plain ES modules with JSDoc,
  React in function components and plain CSS with `frontend/src/styles/tokens.css`.
  Use Python dataclasses for app models, including in modules exempt from Ruff import checks.
- Design chat features for every provider. Add the table answer, the line in CONTRIBUTING.md
  under "Add a chat provider" and the test in the same pull request. Use `drivers/provider.py` and
  `frontend/src/state/chatAgents.ts` for capabilities. The server asks
  `ChatProvider` for the rest. Keep provider-specific decisions
  inside that provider's folder. A control can claim success only for implemented behavior.
- Keep `drivers/kit/` free of agent names and chat protocols. `drivers/acp/` knows the Agent
  Client Protocol and no agent by name. An agent's folder holds its record, its program and its
  answers. Give each new answer in `Dialect` a default that leaves existing agents unchanged.
- Test with injected time. Sleep only to poll real OS state in process tests. Guard an expected
  event with at least 30 seconds (`HANG_GUARD_S` or `HANG_GUARD_MS`) and no shorter timeout.
  To check absence, advance time or wait for a sibling event. Keep real work bounds distinct.
- Use VIKI Agent, `viki-agent`, `viki_agent` and existing `VIKI_*` names, including in storage.
  Use Kanban for cards. Keep user-facing strings in English, one `defineCatalog` table per
  catalog. Document other scripts used as data in the applicable English-only test's `DATA`.
- Look up symbols in docs and ADRs and read just the relevant sections unless a brief names
  a page. Update the one page owning a changed behavior in the same PR. Read **Write
  documentation** in `CONTRIBUTING.md` before editing the README, guide or Help. Cite symbols
  and restrict claims to tested or measured behavior. Use absolute claims only with a test.
- Keep plans in ignored `docs/work/` and process records out of commits. Record the change and
  open items (one line each) in the PR. Reserve ADRs for binding decisions (about 80 lines)
  and `docs/known-issues.md` for problems a user can hit. Put one user-visible change per line
  in the GitHub release, omitting mechanisms and test counts. Summarize for users in
  `frontend/src/help/whats-new.md`.

## Scope

### Changes requiring approval

Add no dependencies or lockfile edits. A maintainer adds and locks approved dependencies.
In the Project Owner's own session, a published security advisory permits the smallest fixed
version published before the existing npm or uv cutoff. Keep every cutoff fixed and limit
lockfile churn to that resolution's requirements. Require compatibility evidence for new
integrations. Preserve package boundaries. Keep `npmRebuild` off while the tar and
cross-spawn overrides rely on it.

No Tailwind, streamdown, assistant-ui, cmdk, shadcn, shiki, prism, mermaid, katex, rehype-raw,
state, query, routing or virtualization libraries. No telemetry, tray, remote assets, plugin
loader or dynamic provider or terminal roster. Voice stays optional. Limit Electron and its
installer builds to `desktop/`. Release checks require the setting or Check now and can only
notify and open the release page. Self-install waits for signed builds on each OS.

Use the app's stdlib SQLite store for transactional state. Add tables only with consuming
behavior. No ORM, cache file, transcript database, persisted transcript index or vector store.
Off Windows store only the sealing key ID beside the store. Keep conversation text out of
thread bindings, Bot usage, handover and learning indexes. Seal proposal bodies. Read learning
excerpts only to build the run's prompt.

### Providers and tools

- If reading history would start the agent, keep a private record in `<data>/chats/<id>`.
  Write each message before sending it. Stop the chat if the record cannot be written.
- Keep this app's settings for an agent under app data. Never change the user's own settings
  or fall back to them silently.
- Outside Auto, an agent that asks before each step must wait for the app's yes before
  changing anything. Send a yes only on the agent's own pipe. A hook may only hold back
  or refuse. End the process if a step ran without a yes. Offer a mode only on versions that
  passed its check.
- Keep provider credentials in native sign-in. The app may unseal only its own user-entered
  connection keys. Exclude connections and qualified defaults from exports and refuse
  portable imports of qualified defaults. Require explicit model selection for unconfigured
  history. Honor pinned identities across key rotation, keep active key snapshots and fail
  closed on unavailable routes. Preserve native routing for profiles, routines, suggestions
  and unpinned Bots. A Bot's pinned connection applies only to eligible Bot sessions.
- Only the loopback model gateway translates inference. Require a checked Claude version and
  host-managed environment. Bind a fresh capability to each process and revoke it at exit.
  Require verified HTTPS except on loopback. No redirects, retries, tools or stored history.
  Keep failed or incomplete routes latched until explicit close and reopen. A gateway run
  proves nothing about subscription sign-in or the native catalog.
- Start stock Codex over stdio through `winproc`. Keep its own sign-in and transcripts in
  private `<data>/codex`. Start login only on a user click with the authorized browser URL.
  Bind scope and thread before the first turn. Recheck original and extra roots at launch and
  before completing approvals. Keep thread and turn permissions aligned with the selected
  chat mode and verify the returned policy. Change modes between turns. Preserve the separate
  launch checks for selected Codex Bots (`profiles/profile_launch.py`). Codex writes directly
  under its native permissions. No Claude settings, VIKI CLI keys or local project trust.
  Supply fixed guidance to check applicable instructions. Keep file text out of developer
  instructions.
- Handovers run as workers under worker limits, in the asking chat's folders or only in the
  project or worktree it names (`SessionRoots.named`), never in more. Only eligible ordinary
  chats get app tools. Deny app tools to subagents. Preserve the once-only, capped return
  and stop, close, launch, window, failure, mode and plan checks in `code/handover_returns.py`.
- `message_chat` sends another chat a message (`app/message_tools.py`). Always show its card, in
  every mode and setting. Send exactly the shown text, once, to the shown chat.
- A check (role `review` in `worker_chats.role`) is a handover that only reads. Run it in a
  frozen copy of the asking folder or the named one, `<data>/review-runs/<session id>`, made
  before each ask (`code/review_copy.py`, `code/review_folders.py`). Write nothing in the copied
  folder or its `.git`. Let nothing there that an agent takes as settings or orders reach the
  copy as the change left it.
- An ordinary chat can go on with another agent and back. Keep it one chat made of parts
  (`conversations/chat_parts.py`). Send the conversation text that agent has not seen only with
  the next explicit message.
- No automatic process respawns or turn retries. Preserve WebSocket reconnection. A Kanban
  retry or Ops delivery is a fresh start and must respect an owner's Stop.
- Never install chat agents. Update them only on **Update all**, one at a time
  in Jobs via the installed updaters.
  Skip the SDK copy. Never run a package manager, stop another process to free a file or log
  updater output. Keep npm version lookups in `app/cli_updates.py` behind `updates.check`.
- Start terminals only from a window request, through `winproc.start_pty`. Allow trusted
  persistent code roots, their ready worktrees and the revalidated active persistent ordinary
  or protected vault (`code/terminals.py`, `_root`). Keep that vault exception exclusive to
  terminals. A terminal runs with the user's rights. Allow only the shell or a static roster
  ID, without agent arguments, settings edits, installation or resume. Write only window
  input and OSC 7501 probe replies. Keep output in memory and end terminals on app exit.
- Magpie alone may manage its own providers, agent settings, plugins, MCP, retries, failover,
  external catalogs and private data. A pinned Magpie connection can still change upstream.
  Keep its files and exports separate from VIKI's credentials, vault gates and permission
  cards. Ship only the pinned verified bundle with notices and SBOM. No runtime Magpie downloads.
  Start on loopback through `winproc` only on explicit open or use of its saved connection.
  Require explicit reopen after a crash. Keep `MAGPIE_NO_ACCOUNTS=1`, subscription access
  and user-count telemetry disabled, self-updates initially off and exports behind Save As.
  Preserve the separate dashboard boundary in rule 7.

### Vault names and metadata

- Identify notes by `(workspace_id, ref)` and native assets by `(source_id, relative_id)`.
  Show the exact, accessible ref even for duplicate titles. Use exact-ref bookmarks without
  relinking missing or moved notes.
- After supported metadata has actually been read, prefer a non-empty authored `title`, then
  `name`, then the first supported H1, then the path fallback. `name` supplies a label only.
  Preserve an authored title even when it equals `SKILL`, `README` or `index`. Before projection,
  preserve a non-generic legacy wire label. For the path fallback, ordinary files use their stem.
  Generic basenames `SKILL`, `README` and `index` (case-insensitive) use `parent / filename`, or
  the filename at the root. Full refs distinguish duplicate parents and display titles.
- Keep authored metadata optional. Preserve bytes, unknown fields, wire meanings, full-note
  hashes and offsets. No display-driven edits, migration, normalization or classification.
  Treat unsupported, unread, failed and truncated data separately from absent data.
- Keep directory scans content-free. Project selected notes from bytes already read and
  enrich lists only on demand via bounded prefixes (`VaultService.metadata`). Preserve
  admission, alias and private-path checks, caps and handle lifetimes. A prefix gives no
  full hash. Keep focus order and workspace identity stable as metadata arrives.
- Label counts by population and coverage. Partial reads cannot establish vault-wide counts
  or filters. Labels, metadata, filenames and location grant no native admission, permissions,
  memory approval or write authority. Require service approval of exact memory content.
- No metadata sidecars or personal label storage. Personal labels need maintainer approval
  for the consuming API or UI, schema, revisions, caps, data lifecycle, older clients and
  missing or moved refs. Never store extracted content as personal labels.

## Hard rules

Violations block review.

1. **Vault writes.** Never write protected roots (including Git metadata), read-only roots
   or provider homes. Bootstrap only a new or empty folder. Restore verified backups only
   into a new folder outside every registered root and register it read-only. Require per-vault
   validation and policy gates for any future Git sync.

   Otherwise publish only to admitted persistent ordinary vaults through
   `vaults/vault_publication.py`, under the mutation lease and journal. Recheck bootstrap,
   policy revision, root identity, protected overlap, filesystem support, permissions and
   excluded names and aliases at every depth. Refuse unsupported filesystems before writing.
   Require the expected SHA-256 or create-only absence at every step. Verify the private
   recovery copy before removing a note. Preserve replacement permissions and group where
   permitted, dropping group access otherwise. Create only needed parents and hash-checked
   create-only attachment copies under `attachments/` in addition to notes.
   Only Settings' explicit Save via the instructions PUT may replace an existing regular
   root file named exactly `AGENTS.md` or `CLAUDE.md` through `save_instruction` under the
   same gates. No creation, alternate spellings, nested targets, moves, deletes or code folders.

   Exclude top-level `bot-memory` in any case except recovery of journalled steps. Only Claude
   Code writes Bot memory. Limit app reads to the bounded view and proposal import. Only
   owner application of a sealed proposal publishes learning through `MemoryService`. Keep
   ordinary records under `memory/`. For saved protected or read-only vaults keep separate
   app reviews and private, exclusively created, hash-checked records in
   `<data>/bot-records/<workspace id>/memory/`. Leave existing records in place. Owner facts
   require an ordinary vault. No direct Bot, run or hook writes to those records.

   Native chat writes follow that agent's hooks and permissions. Claude Code itself saves
   per-folder MCP switches. Bot switches affect app settings only. Scope handles to one
   bounded vault read, save, operation or recovery step. Close other reads immediately.
2. **Processes.** Launch through `winproc`. Keep children in Jobs and preserve suspended
   adoption on Windows and controlling terminal setup without `preexec_fn` on POSIX.
   Magpie's internal launches stay within its own scope.
3. **Git.** Use `winproc.git()` for app Git operations.
4. **Claude launches.** Keep stock Claude Code and `drivers/claude/control.build_argv`.
   Add no flags. Preserve these exceptions in order and the combinations in `tests/test_control.py`.
   Compatibility captures require the requester's recorded approval and synthetic scratch data.

   1. App-generated MCP files only for pinned profile servers in ordinary workspaces or
      fenced, MCP-gated Bot sessions in ordinary, existing read-only or protected vaults.
   2. `login_argv` only from the user's Sign in request in its own console.
   3. Restrict tools to Read, Glob and Grep with strict MCP isolation only for inbox suggestions,
      Bot reflect or dream runs, Decision ideas and chats asked for a check. These are separate
      from Bot sessions. Run ideas in a new empty private folder with a deny-all hook. Run a
      check in its frozen copy, always in `manual` and without hooks, and refuse every permission
      it asks for (`Launch.reader`).
   4. Extra directories only for user-shared trusted projects in eligible ordinary chats or
      one app-created Bot code copy. Revalidate the registered persistent roots. Keep work
      homes private, disjoint from data and Bot copies, without links or top-level Claude
      instructions in added work folders. Apply chat changes only on Apply. For Bot copies
      require hooks disabled at creation, a bound Bot chat or claimed card run in an ordinary
      or protected vault and a ready trusted copy at each spawn. Refuse competing live card
      sessions or alternate paths. Exclude routines, forks and separate session roots.
   5. Private generated Bot settings only. Resolve Bot and root on every spawn, including
      resume. Keep auto memory off, exclude the vault's own instructions at all depths and
      target the Bot's private memory folder inside ordinary vaults or under app data otherwise.
      Reject links and non-directories throughout. No inline settings or extra keys.
   6. `update_argv` only for the user's Update all request.

   Strip inherited `VIKI_AGENT_*`. Only eligible ordinary window chats get fresh, revocable
   per-process CLI keys. Check worker status before every writable non-profile spawn and
   fail closed until bound. Exclude workers even when reopened, profiles, Bots and routines.
   Exclude missions, suggestions and bridges while the app drives them. A worker runs at
   its assigned root with hooks, without app MCP, a system prompt or CLI authority. Its only
   extra directories are the asking chat's, for handed-over work without a named folder. This
   limits access without sandboxing the user's account.
   Isolate and clean up per-process temporary folders. Keep upstream keys in the server.
   Preserve native sign-in methods unless explicitly disabled or unreadable. Apply subscription
   billing checks in those cases and refuse gateway billing conflicts.
5. **SDK and hooks.** Send only control frames to the public SDK. Route the rest to the
   session queue. Limit initialize additions to per-task stop, the eligible chat's app server
   and a Bot's pinned prompt. Assemble profile, memory rules, team and approved recall before
   each Bot spawn. Keep prompts out of argv and files.

   Only Bot sessions, workers and Decision ideas get SDK hooks. Preserve Bot write fencing,
   taint checks (including refusal without marking for app card runs), per-call MCP switches
   and push protection. Workers get write fencing and all MCP off, without taint or a push
   check: their rights are the asking chat's. Restrict worker writes to their assigned folders
   and session scratch. Protect vault records, Claude homes and app data outside scratch. Deny
   commands naming protected locations and, for Bots, recognized pushes, unsafe Git transports
   and non-read-only GitHub CLI commands.
   Check off the event loop and deny on deadline or error. The shell guard sees command text
   only. Indirection, aliases, scripts and filesystem links can evade it. Never treat it as
   isolation. Hooks may deny or defer to normal permissions. Ideas deny every tool.
6. **Permissions.** Offer Allow once and Deny only. Send only `setMode` in response to
   ExitPlanMode. Never forward suggestions, bypass permissions or use `dontAsk`. Header changes
   use the SDK mode control with allowed modes outside profile chats. Keep Bot auto mode
   contingent on the launch service's card ownership, profile, project trust or vault policy
   and current switches. Recheck on resume. Preserve the default Auto and pruned-run cases.

   The owner's handover setting controls worker starts and modes. Off refuses starts. The
   caller cannot choose a mode. Cap handovers at the lesser of that setting and the asking
   mode, never above auto. Show a card unless both allow auto. Start a worker in a worktree in
   auto only when both allow auto, else in its agent's ask mode. Recheck worker authority on
   spawn, resume and each turn, including the asking chat's current authority for auto or
   auto-review work.

   A chat asked for a check has one mode, `Provider.reader_mode`, whatever the asking mode is.
   Hold Codex to the `readOnly` sandbox and approval policy `never` on every turn. Read the role
   from the store at every spawn. Refuse mode changes and forks.
7. **Security.** Restrict hosts to loopback `127.0.0.1:8765` and `localhost:8765`. Check Origin
   before WebSocket acceptance and authenticate the first message within five seconds. Use
   window Bearer auth for REST except the static bundle and separate process surfaces.
   Reject Origin and window tokens on gateway and agent routes. Accept only the respective
   scoped capability. Safety-list changes require window Apply. Use per-launch tokens in
   sessionStorage. Deliver via the Windows browser URL fragment, private POSIX redirect
   (0600 in 0700) or the desktop host's stdout pipe. Keep tokens out of POSIX and desktop argv.

   Preserve strict CSP. Render untrusted content as text, without raw Markdown HTML. Open
   only HTTP, HTTPS and mailto via `open.url`. Use only the authenticated window WebSocket
   for terminals. Reject paths and arguments on start, ignore OSC 52, and open terminal links
   only on click over HTTP or HTTPS.
   Refuse desktop startup with the sandbox disabled before taking the single-instance lock.
   Isolate contexts, disable Node, restrict navigation and permissions to `APP_ORIGIN`, deny
   new windows and grant only microphone audio, notifications and clipboard writes. Keep
   Magpie in its own sandboxed nonpersistent session with a separate key, trusted return
   header and no preload, VIKI origin or launch token access.
8. **Logging.** VIKI logs at WARNING and above under `<data>/logs`. Exclude tokens, prompts,
   frame bodies and all terminal content including titles. Magpie owns its separate logs.
9. **Fixtures.** Use scripted or synthetic sessions scrubbed with `scripts/scrub_fixture.py`.
   Never copy real transcripts or vault text into the repository.
