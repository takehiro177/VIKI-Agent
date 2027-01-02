# Contributing to VIKI Agent

VIKI Agent is licensed under the [GNU Affero General Public License](LICENSE), version 3 or any
later version. External contributions also require the
[Contributor License Agreement](CLA.md) before merge. You keep ownership while granting the
Project Owner copyright and patent rights, including commercial relicensing rights. Using the app
does not require a CLA.

## Before submitting

- Read [AGENTS.md](AGENTS.md) for the repository's rules and narrower test commands.
- Run the full check from the repository root: `uv run python scripts/check.py` runs the lint,
  type checks and test suites, and `uv run python scripts/linux_check.py` runs the Linux suites
  in Docker. For a change only under `frontend/` or `docs/`, or to a Markdown file in the
  repository root, `uv run python scripts/check.py --since origin/main` is enough on Windows. A
  change to documentation alone needs fewer checks and no Linux run: `AGENTS.md`, "Repository
  rules", names them. A test that fails and then passes when rerun alone is reported as flaky and
  does not fail the check, for the stages the check reruns (the top of `scripts/check.py` lists
  them). If three or more tests pass only on a rerun, run each alone three times before merging.
- For an early answer on the Python tests, push a branch named `shards/<name>`, or start the
  **Test shards** workflow from the Actions tab. It runs them in eight parts on GitHub's Windows
  runners. A pushed branch is public, and the run does not replace the checks above.
- After editing a page under `docs/`, run `npm --prefix frontend run build:docs` and commit the
  rebuilt pages in `docs/manual/`. The full check runs `check:docs` to catch a stale manual.
- The Linux check uses the merge base of your branch and `public/main` if that ref exists,
  otherwise the merge base with `origin/main`. Use `--base <ref>` to choose another ref.
  If a step such as lint or build fails without listing individual tests,
  the check reports a new failure even if the same step failed on the base. Compare both logs.
- Look for `[NOT RUN]` in the Python check output. It counts tests skipped because of the
  computer's settings and says if the private-word scan was off. For the release check on
  Windows, enable Developer Mode, close VIKI Agent to free port 8765 and add `--require-env`,
  which fails if any `[NOT RUN]` line is printed.
- Describe the change, how you verified it, and any remaining limitations.
- Include only material you are authorized to contribute. Identify third-party files, their
  sources and licenses, and any rights you cannot grant; their licenses must allow distribution
  under the GNU Affero General Public License.
- Keep secrets, personal conversation records, credentials and private vault content out of the
  contribution. Do not post private contact details to sign the CLA.

## Write documentation

Every page answers one reader. The README and the guide's front page (`docs/index.html`) answer
someone deciding whether to try VIKI Agent. The manuals (`docs/*.md`) and Help
(`frontend/src/help/`) answer someone using it. `tests/test_doc_style.py` checks the rules a test
can check, and a review checks the rest.

On every page:

1. Give every sentence a job. Ask what the reader does with it at that point of the page, and cut
   it when there is no answer. A label that repeats its heading, a caption that tells how to read
   the picture and a reassurance under a button have none.
2. State a fact once, on the page that owns it, and link to it from elsewhere.
3. Describe the app as it is today. A pull request that removes a control removes it from the
   pages too, and no page shows a button, face or state the app does not have.
4. Use one name for one thing, and the name the reader knows: "local LLM", not "a local endpoint
   you connect directly". Define a product term in the sentence that first uses it. Keep two kinds
   of choice in separate lists, such as what you connect to and how requests are routed.
5. Write plain sentences: one idea each, active voice, no em dashes, no "not just X but Y", no
   filler such as "in order to", no adverb without a number behind it. A colon introduces a list,
   an example or a label. It does not join two clauses.
6. Avoid words that fit any product: crucial, seamless, powerful, robust, comprehensive, leverage,
   unlock, empower, streamline, supercharge, revolutionize, game-changing, cutting-edge,
   effortless, delve, pivotal, vibrant, testament, and "harness" or "paradigm" as metaphors. Say
   what the feature does.
7. Name a link by where it goes. No "Learn more", and no arrow after link text. The mark "↗"
   belongs only on a link that leaves the site.
8. Headings and labels use sentence case and end without a period. No exclamation marks.

On the README and the guide's front page:

9. Say what VIKI Agent is first: the Decision Engine for an autonomous software factory. Group its
   features under the three capabilities of [the vision](docs/concepts.md#the-vision), in this
   order: collective memory, decision intelligence and proactive execution. Claude Code and Codex
   working together is a main feature with a group of its own, the last one. A feature that serves
   none of the three capabilities comes just before that group or stays in the manuals. Keep the
   vision and what the app does today apart, so no page presents a goal as a feature.
10. Lead with what only VIKI Agent does. A feature earns a place when it is unique to VIKI Agent or
    answers a rival's headline feature. What every chat app or coding agent already has, such as
    attachments, permission prompts, saving and exporting, stays in the manuals.
11. Sell a feature by its outcome ("Verifier tests the result before it reaches you"), not by a
    scheme the reader must learn first ("pick a workflow", "one loop, four moves").
12. Show the product. A current picture of the app replaces a paragraph that lists its controls.
    Retake a picture when the screen it shows changes.
13. No films, videos or audio, embedded or linked (the Project Owner's decision, 2026-12-17). Use
    short silent clips of the app as animated WebP, and still pictures, each with alt text that
    says what it shows.
14. Keep limits, caveats, matrices and recovery steps in the manuals, one link away. On the front
    page say the simple true thing ("Your data stays on your computer") and link to the detail.
15. Keep the page quiet: no small label above a heading, no decorative numbering (real steps keep
    their numbers), no badge or dot without live state, no icon added for decoration, no
    gradients, glows, edge stripes or looping motion.
16. Run the swap test. Put another product's name into the sentence. If it still reads true,
    rewrite it with VIKI Agent's own nouns or cut it.

In the manuals and Help:

17. A page is for lookup. Open each section with what the reader can do or what happens, then give
    the limits and exceptions.
18. Bold only what the app shows, spelled as the app spells it.
19. Removing a sentence never removes a fact. Move the fact to the page that owns it.

These rules come from the Project Owner's review of the README and the guide (2026-12-17), the
Project Owner's product vision (rule 9, 2026-12-24 and 2026-12-28) and two skills applied to this
documentation: unslop by Damir Sokolovsky (CC BY 4.0) and unslop-ui by Felipe Basurto (MIT), whose writing rules
adapt Lauren Tan's unslop (MIT).

## Add a chat provider

Use GitHub Copilot as the example for the Agent Client Protocol (ACP), Codex for a CLI with
its own protocol.
The server lives in `src/viki_agent/` and the window in `frontend/src/`. Replace `<id>` with
the same short identifier throughout. The roster is part of the build.

1. Add the id to `AgentProvider` in `drivers/provider.py` and `protocol.ts` in the same order.
   Run both type checkers as you go. They name the places that need another answer.
2. In `drivers/<id>/`, put a `Provider` in `record.py`. Give it an `id`, display `name` and
   private folder name `home`. Keep this module free of imports from the rest of the app
   apart from `drivers/provider.py`. Implement `cli.py` to find and update the program.

   For ACP, add `dialect.py`. In `drivers/acp/dialect.py`, `AcpAgent` asks for the record,
   oldest version, launch and sign-in arguments, environment names and files, commands and tools
   to refuse. Subclass `Dialect` to supply the private environment, settings, hook, steps and
   signed-out `rehearsal`. Override only the protocol answers that differ, such as who spoke,
   how a message joins a reply and when it ends. Pass the class and finder to `AcpAccount`
   (`drivers/acp/account.py`) and `AcpChats` (`drivers/acp/chats.py`). Try a release with
   `uv run python scripts/acp_trial.py <id> --cli <absolute-path>` after adding the class to
   `scripts/acp_trial.py`. For tests, follow the sample in `tests/providers/` and script the
   program in `tests/fake_acp.py`.

   For another protocol, implement `account.py`, `driver.py` and `chats.py`.
   Pass the record, history and `OwnServices` to `OwnChats`. Override `open` to call
   `open_own` in `drivers/own_chats.py` with the CLI finder and a driver factory. Read every
   field of `OwnStart` in the factory. Leave the folder, worker and Bot checks in the shared code.

   For either route, return the record from `provider` in `drivers/roster.py`. Extend `provider_cli`,
   `provider_account` and `provider_chats` in `drivers/setup.py`. Set `own_account` to true.
   For an agent with `own_account`, `provider_chats` must return a chat adapter even if the
   agent cannot run workers. The app looks up each enabled account's chats when it sets up
   workers in `server.py` and cannot start if the adapter is missing.
   Codex sets `CODEX_HOME` to a private codex folder under the app data folder.
   If the CLI has no documented way to isolate its settings, verify the native folder and
   account it uses before choosing `home` and describe any shared sign-in in
   `chat.agent.account.about.<id>` instead of promising a separate one.
   Check the minimum supported CLI version on startup of its process and report the
   `outdated` account state for older versions, as in `drivers/codex/account.py`.
   If reading history requires starting the agent, use a private chat record for `OwnHistory`
   outside the thread binding. Write before sending and stop on a failed write. Set `app_record`
   for it. A `missing` page is empty for a new chat, but the window warns that it cannot find
   the record when it expects one.
3. Add an `AgentRow` to `CHAT_CAPABILITIES` in `state/chatAgents.ts`. Match the server's
   defaults, modes and reach. Set `listsServers`, `skillsBeforeStart`, `appRecord` and
   `statusSeconds` to what the agent does. Add the account hook to `accounts` in `App.tsx`,
   error wording to `ERROR_COPY` in `components/Cards/ErrorCard.tsx` and setup help to
   `MCP_GUIDES` in `components/Mcp/McpSetup.tsx`. Add the agent's names and prompts in
   `i18n/chatAgents.ts`.
   Register a local logo in `components/AgentMark/agentIcons.ts` or use the letter tile.
   In `i18n/settings.ts`, add `settings.value.chat_default_agent.<id>` and
   `settings.value.chat_worker_agent.<id>`. Label and describe each new setting.
   Check `components/Settings/pages.unit.test.ts` and fix the shared catalog entries named by
   `i18n/agentWords.unit.test.ts`. Check the npm notice in `components/Settings/UpdatesCard.tsx`
   and the product, update and history statements in `productFacts.ts`. The window's `npm` flag
   lists the agents whose versions VIKI checks there.
   Keep the wording in `help/topics/welcome.md` and `help/topics/data.md` in sync.
   The first paragraph of `help/topics/welcome.md` stays within 160 characters
   (`help/helpTopics.unit.test.ts`). `components/Settings/UpdatesCard.unit.test.tsx` expects the
   npm sentence, and `components/Settings/ModelConnectionsPanel.unit.test.tsx` reads wording you
   change here.
   `productFacts.unit.test.ts` checks those copies. `tests/test_product_statements.py` checks
   the network paths against the data flow labels.
4. Add `home` to `EXCLUDED_DIRS` in `state/vaultApi.ts` and `private_directories` in
   `scripts/private-files.json`. Include it in `error.denied_destination` and
   `error.backup.denied_destination` in `i18n/errors.data.ts`. In `tests/conftest.py` follow
   `no_real_copilot` so tests cannot discover an installed CLI.
5. In `tests/drivers/agents.py` add an `Agent` subclass to `AGENTS` in roster order. Script
   the process behind the real driver and account. List optional protocols in `offers` and
   explain each gap in `gaps`. Extend the failed-save check in `tests/drivers/test_contract.py`
   beyond `CodexAgent` if your driver saves a thread. The server tests need no edits in
   `tests/providers/`. `test_a_third_agent_passes_the_same_tests` reruns them in a child
   process with two extra agents, one with optional features enabled and one without.
   The window sample takes Codex's place in the table. Keep `unlisted` free for refusal tests.
   Check the fixtures below when adding an id. Extend a process script only for an agent
   that speaks its protocol.
   - `tests/app/test_cli_updates.py` installs two CLIs and expects all others to be missing.
     `tests/app/test_settings.py` checks the worker choices and `tests/app/test_settings_reset.py`
     protects each permission default.
   - `tests/workspace_code/test_worker_chats.py`, `tests/workspace_code/test_handovers.py` and
     `tests/workspace_code/test_review_chats.py` use fake worker accounts. In
     `tests/test_handovers_server.py`, Claude Code and Codex have scripted processes.
     Other workers use a stub driver. Add a process script to test actual file writes.
   - `app-tests/chat/usageLimit.unit.test.tsx` scripts a switch between two agents. Add cases
     for the new agent's availability, destination and starting mode. Check the unknown-id
     cases in `state/catalog.unit.test.ts`, `tests/test_provider_seams.py`,
     `tests/conversations/test_codex_sessions.py` and `tests/conversations/test_session_existing_only.py`.
6. Run these checks from the repository root, then follow [Before submitting](#before-submitting).
   - `uv run pyright` and `npm --prefix frontend run typecheck`
   - `uv run pytest -q tests/drivers tests/providers tests/test_provider_seams.py tests/test_provider_guide.py tests/test_product_statements.py`
   - `uv run pytest -q tests/app/test_cli_updates.py tests/app/test_settings.py tests/app/test_settings_reset.py tests/workspace_code/test_worker_chats.py tests/workspace_code/test_handovers.py tests/workspace_code/test_review_chats.py tests/test_handovers_server.py tests/conversations/test_codex_sessions.py tests/conversations/test_session_existing_only.py`
   - `npm --prefix frontend run test -- --maxWorkers=2 src/app-tests/chat src/components/Settings src/components/Onboarding src/i18n src/productFacts.unit.test.ts src/state/catalog.unit.test.ts src/help src/clients/app src/app-tests/vaults/sourcesHelp.unit.test.tsx src/components/RightRail/ChatHome.unit.test.tsx`
7. Recheck the vendor's current terms for CLI integration, sign-in and model use.
   Get the Project Owner's approval for the provider's sign-in, storage and permission rules
   in `AGENTS.md`. Document setup, permissions and limits in the manual and rebuild it.

For each new chat feature, add its table answer, a row here and a test in the same pull request.
Use the table answer wherever the app chooses what to offer. Keep provider-specific code in
the provider's folder.

| Feature | What to connect | If unavailable | Check |
| --- | --- | --- | --- |
| Find, update and set up the CLI | Implement `ProviderCli`. Set `cli` with `program` and `installers` for Windows then macOS and Linux. Add `setupUrl` and `onboarding.guide.<id>.*` in `i18n/onboarding.ts`. | Set `npm` or `winget` to `None` for each missing package. | `test_its_cli_is_found_and_updated`, `test_no_test_finds_a_real_cli` |
| Account and plan usage | Implement `AskedAccount` from `drivers/account.py`. Set `ownAccount` to true and add `chat.agent.account.*.<id>`. Start sign-in through `begin` only on a click. Support cancellation. Share concurrent status checks. Keep the last ready or signed-out answer in `known` for offers until the program, version or account may have changed. Check again before handing work over. Report a list of usage windows, each with a unique id, utilization and reset time. | Return `None` from `limits` and turn off `planUsage` for no reading. Use `None` for unknown reset times. | `test_an_account_says_whether_it_can_run`, `test_a_sign_in_starts_on_a_click_and_can_be_left`, `test_usage_windows_are_read_or_none` |
| Start, list, reopen and read history | Implement `OwnHistory`. Pass the `cli` path to the driver. Resume `thread_id` or call `save_thread` for a new thread before sending. Stop if the save fails. | Return a history page marked `missing` for a lost transcript. | `test_a_chat_starts_replies_and_opens_again`, `test_nothing_is_sent_when_the_chats_record_cannot_be_written` |
| Reply, stop, fail or crash | Implement `AgentDriver` from `drivers/base.py`. Send events through `emit`. End each turn once with `TurnDone` and release the process on close. When process exit clears background agents, set process_exit on `BackgroundChanged` to failed or stopped. | Required. | `test_a_prompt_gets_one_reply_and_one_end`, `test_stop_ends_the_turn`, `test_a_failed_turn_says_why_and_the_chat_goes_on`, `test_a_crash_ends_the_turn_and_the_chat` |
| Tool rows and outside text | Map `ToolStarted` names to `components/Conversation/toolKinds.ts`. Use the command and edit names in `decision_loop/chat_watch.py`. The names in `messaging/bot_taint.py` mark Bot chats that read outside text through web or MCP tools. | Required for the app to recognize the action. | `test_a_tool_has_a_name_the_app_acts_on` |
| Approvals | Provide a mode that asks. Emit `PermissionRequested`, list the request in `pending` and accept one answer through `respond`. | Required. | `test_a_request_waits_for_one_answer_and_the_agent_hears_it`, `test_a_request_is_answered_from_the_window` |
| Questions | Emit `QuestionAsked` and implement `PermissionDetailsDriver`. Set `otherDeclines` if Other sends a reason for declining. | Explain the `question` gap and ask in the reply. | `test_a_question_waits_for_one_answer_and_the_agent_hears_it`, `test_a_question_is_answered_from_the_window` |
| Message during a reply | Implement `SteerDriver`. Match `steers_by_turn` and `steersByTurn` to whether the message can join only the reply that runs: its request names that turn, or the agent refuses it when no reply runs. Have the scripted agent report which. | Raise `SteerRefused` for a message the turn does not take, before writing any of it. `session.py` holds that message, and every message to a driver without the protocol, and sends it after the reply. The driver test still requires both acceptance and refusal. | `test_a_message_to_a_working_agent_joins_its_turn_or_is_refused`, `test_a_message_it_does_not_take_is_the_next_one`, `test_what_waits_in_a_worker_chat_runs_after_its_stop_but_not_after_stop_all` |
| Permissions, model and thinking level | In `modes`, map each permission mode to its reach on the server. Match that reach and add menu text in the window. Set `mode_restarts` and `modeRestarts` to true and omit `ModeDriver`. Set `defaults` with `ChatDefaults` keys for `mode`, `model` and `effort`. Match `unchecked` on both sides. It names the switch for an untried version (off by default, kept on reset). A failed check always blocks the chat. Use `None` and `null` without a switch. Choose `mode_unset` and `mode_unread` from those modes and copy them to `modeUnset` and `modeUnread`. Use `TurnChoiceDriver`, `CodexModelOption` and `settings.key.chat_<id>_*`. | If settings cannot be read, allow at most the ask level. Leave `reasoning_efforts` empty for no levels. | `test_every_permission_mode_has_a_reach`, `test_mode_model_and_level_follow_the_table`, `test_a_new_chat_starts_from_its_settings` |
| Usage limit card | Emit `RateLimit` before the turn ends. Use `usage_limit` for the `Error` code. | Set `resets_at` to `0` for an unknown reset, otherwise use epoch seconds. | `test_a_usage_limit_is_told_apart_with_its_reset_time`, `test_a_usage_limit_names_its_reset` |
| Project settings and instructions | List lowercase file and folder names in `project_paths` besides `home`. Review copies also exclude slash paths at any depth. Give `instructions` the exact filenames and choose base or omit for each. Match the names in the window. Set `shell_skills` when the agent uses the shell to read skills. | Use empty maps and false. | `test_review_omits_project_settings_at_any_depth`, `test_both_sides_name_the_same_chat_defaults` |
| Folders and shared projects | Set `pins_folders` to true. Pin `cwd` and `additional_roots`. Call `check_roots` at launch, before sending and before completing an approval, and approve nothing inside the paths it returned last. | Refuse to send if it raises. | `test_nothing_is_sent_once_the_folders_have_changed`, `test_a_start_uses_everything_it_is_given` |
| Hand over work, collect results and message chats | Enable `app_tools` and `appTools` and pass the supplied tools to the driver. | Set the flag to false to disable calling these tools. | `test_an_app_tool_call_reaches_the_app_and_asks_on_a_card`, `test_it_hands_work_over_and_takes_it`, `test_its_chats_get_messages` |
| Workers and reviews | For a `worker`, map ask and auto in `worker_modes` to modes within those limits. Give `reader_mode` at most ask permissions and enforce read-only access for a `reader`. | Use `None` for each unsupported role and turn off its `worker` or `reader` flag in the window. | `test_it_works_as_a_worker`, `test_it_checks_work_and_changes_nothing` |
| Bots | Set `bots` to a `BotLaunch` with starting `mode`, `checked` modes and instruction file `rules`. Match `botMode`. Honor `bot_prompt` and `guard`. Add a Bot class to `KINDS`. Extend `keeps_promises` and the stop check beyond `CodexBotAgent`. Every `AccountAgent` needs `chat.agent.bot.*.<id>` and `bots.thread.text_only.<id>` in `i18n/bots.ts` even with Bots off. The first Bot receives the pictures in a shared thread. | Set `bots` to `None` and `botMode` to `null`. | `test_a_bots_checks_stop_a_turn_and_the_chat_goes_on`, `test_a_bot_runs_on_it` |
| Switch agents and surface waiting cards | Implement `whole_history` and add `chat.agent.continue.<id>`. VIKI finds waiting cards from chat events. | Required. | `test_a_chat_goes_on_with_it_and_back`, `test_its_waiting_card_reaches_the_look` |
| Files by path | Use the chat's `components/Composer/MediaComposer.tsx` for desktop files. Paths travel as editable message text and grant no access. | Without a path, offer text insertion or an image where supported. | `components/Composer/MediaComposer.unit.test.tsx` |
| Images, skills and MCP | Pair `images` with `TurnInputDriver` and use `read_image`. Set `image_limits` with the bytes per file and per message and the longest side in pixels. For `skills` use `text` with `SkillsDriver` and `preview_skills`, or `commands` for native commands. Use `InventoryDriver` to list tools and `McpControlDriver` for `mcp` set to `folder`. Update the Claude Code footer in `components/Composer/McpServers.tsx` for folder controls. | Disable images, return `None` from the preview without skills and set `mcp` to `profile` without folder controls. | `test_the_window_claims_what_the_driver_offers`, `test_a_picture_reaches_the_agent` |
| Context, runs, reply times, drafts, errors and logo | Pair `ContextDriver` with `detailedContext`. Use `RunsDriver` for background runs and `replyTimes` for elapsed time. With `notes` off, a Markdown block can become a draft in a writable vault. With it on, the sources strip can show the note badge. Supply `ERROR_COPY` and register the logo in `components/AgentMark/agentIcons.ts`. | Omit unsupported protocols, turn off their features and use an empty error map. A missing logo gives a letter tile. | Test both window choices for each new agent. The Codex cases are in `app-tests/vaults/sourcesHelp.unit.test.tsx` and `components/RightRail/ChatHome.unit.test.tsx`. See also `app-tests/chat/sampleAgent.unit.test.tsx`, `test_the_window_claims_what_the_driver_offers` |
| Claude Code only | Leave `forks`, `fork`, `profiles`, `plan_pause`, `watches_bot_chats`, `connectedModels` and `transcriptSearch` false. Omit `StartFactsDriver`. | The in-chat `viki-agent` command, Between chats, subagent transcripts, Bot memory and Usage, Mattermost, Slack and Discord chats, multiple accounts, routines, automatic card runs and chats VIKI starts itself stay with Claude Code. | `test_the_answers_fit_together`, `test_the_window_claims_what_the_driver_offers` |

## Accept the agreement

Ask a maintainer in your pull request for the approved canonical repository commit containing CLA
version 1.0 and the README's Project Owner identification. Read both at that immutable revision,
then post this statement in your pull request from your own authenticated GitHub account, filling
in the fields:

> I have read and agree to VIKI Agent Contributor License Agreement version 1.0 and intend this
> comment to be my electronic signature. The canonical CLA and README revision is: [full commit
> SHA and links to both files at that revision]. I accept for my contributions in this pull request
> through head commit: [full head SHA]. I act [for myself / as an authorized representative of named
> entity]. I have authority to grant these rights. Third-party material and exceptions: [list or none].

Every external author must accept for the rights they hold, or be covered by a representative's
express authorization. Update the acceptance when the pull request head changes. A commit
`Signed-off-by` trailer or a checked box is not a substitute for this acceptance. If you cannot
make the capacity or authority representations, discuss an authorized arrangement before
contributing; an account or comment does not supply missing authority.

## Proof before merge

Your pull request merges only on the Project Owner's word, and it needs your acceptance first.
GitHub asks the Project Owner to look at it through `.github/CODEOWNERS`. A maintainer checks your
acceptance by hand: the head commit it covers, every contributing rights holder, the CLA and
README revision you accepted, and the third-party restrictions you disclosed. No bot or signing
service confirms it, so keep your acceptance comment, because it is the record. Acceptance does
not guarantee merge.

A pull request from the Project Owner's own sessions needs no person's review, and the Project
Owner does not sign an agreement with themselves for their own work. It merges on proof: a fresh
session that wrote none of the change returns PASS on the exact head commit, the checks
`AGENTS.md` requires for the change run on that commit, and the session that built the change
merges it at that commit. `AGENTS.md`, "Repository rules", has the exact rule.

## Release a version (maintainers)

1. Bump the version in the three version fields, keeping them identical: `pyproject.toml`,
   `desktop/package.json` and `frontend/package.json`.
2. Lock the roots: `uv lock`, then `npm install --package-lock-only` in `frontend/` and in
   `desktop/`.
3. In `frontend/src/help/whats-new.md`, put the release's entries under `## VIKI Agent <V>`, first
   on the page, with no `## Unreleased` left. Check it with
   `uv run python scripts/release_assets.py version --tag v<V>`.
4. Open a pull request with these changes. Before it merges, run `npm --prefix desktop run e2e`
   on Windows at its head, by hand and with VIKI Agent closed. Merge it once a maintainer approves
   it.
5. Tag the merge commit and push the tag: `git tag v<V> <merge commit>`, then
   `git push <remote> v<V>`.
6. Pushing the tag starts `.github/workflows/release.yml`, which builds the three installers and
   stages their checksums, update feeds and SBOMs into a draft release (its `release` job's
   `gh release create`). On each system it builds, the workflow starts the compiled app before
   it builds the installer, and stops if that fails. Watch it with `gh run watch`.
7. Once it finishes, check the draft's assets: `gh release view v<V> --json assets`.
8. Write the release notes on the draft release, then publish it: `gh release edit v<V>
   --draft=false`.

To check the workflow without publishing anything, run it by hand instead of pushing a tag:
`gh workflow run release.yml --ref main`. This builds and stages the same assets as a real
release but creates none: only a tag push runs the workflow's `release` job.
