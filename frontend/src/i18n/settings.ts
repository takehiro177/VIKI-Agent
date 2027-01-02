/**
 * The settings view's chrome (nav tabs, review panel, read-only notice) and the general/chat/
 * privacy pages' own key labels and descriptions. The appearance page's four keys live in
 * `appearance.ts`; the source and applies chips live in `common.ts`.
 *
 * The `settings.value.<key>.<value>` rows below come from `src/viki_agent/app/settings.py`'s own allowed lists
 * (`KEYS`, via `PERMISSION_MODES` and `EFFORTS`), not from `testShell.ts`'s fixture, which
 * carries a narrower set: a value the backend can send with no row here would otherwise render
 * as a raw token. `<key>` is the setting key with its dots turned into underscores, the spelling
 * `settings.key.*` and `i18n/appearance.ts` already use.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "settings.title": "Settings",
    "settings.nav.label": "Settings sections",

    "settings.page.general.hint": "Names, avatars, Projects",
    "settings.page.appearance.hint": "Theme, size, motion",
    "settings.page.chat.hint": "Chat defaults and voice",
    "settings.page.providers.hint": "Chat agents and model connections",
    "settings.page.workspaces.hint": "Your vault and other vaults",
    "settings.page.bots.hint": "Bot agents and project routing",
    "settings.page.persona.hint": "AGENTS.md, CLAUDE.md and Persona",
    "settings.page.privacy.hint": "Folder paths in diagnostics",
    "settings.page.diagnostics.hint": "App details and troubleshooting",
    "settings.page.general.desc": "Names, avatars and code display.",
    "settings.page.appearance.desc": "Theme, text size, density and motion.",
    "settings.page.chat.desc":
      "Set defaults for new chats and choose how you speak to VIKI and hear replies.",
    "settings.page.providers.desc":
      "Set up your chat agents. Use Magpie or direct connections for local and hosted models in Claude Code.",
    "settings.page.workspaces.desc":
      "Your vault holds your notes and is where chats start. Switch to another vault here.",
    "settings.page.bots.desc":
      "Choose Claude Code or Codex, set Bot models and thinking levels, edit team instructions and check assigned projects.",
    "settings.page.persona.desc":
      "Read and edit your vault's AGENTS.md and CLAUDE.md, and choose how the assistant responds in its Persona section.",
    "settings.page.privacy.desc": "Choose whether diagnostics include folder paths.",
    "settings.page.diagnostics.desc":
      "Check the app's version, see where data goes, and inspect details to help troubleshoot a problem.",

    "settings.tab.general": "General",
    "settings.tab.appearance": "Appearance and Accessibility",
    "settings.tab.chat": "Chat",
    "settings.tab.providers": "Providers",
    "settings.tab.workspaces": "Vault",
    "settings.tab.bots": "Bots",
    "settings.bots.open_vault": "Open Vault settings",
    "settings.bots.projects_title": "Project routing",
    "settings.bots.open_project": "Open {project} settings",
    "settings.bots.project_tag": "project/{slug}",
    "settings.bots.no_vault": "Open a vault to see its Bots.",
    "settings.bots.unavailable": "Bots aren't available in this window.",
    "settings.bots.read_failed": "The Bots couldn't be read. Open this page again to try again.",
    "settings.bots.loading": "Reading this vault's Bots…",
    "settings.bots.stuck_title": "Bots that can't start a chat",
    "settings.bots.stuck.provider_unavailable":
      "Claude Code isn't ready to start chats. Check it in Settings › Providers.",
    "settings.bots.stuck.models_unread":
      "VIKI Agent hasn't read Claude Code's model list since it changed. Start any chat once, then try again.",
    "settings.bots.stuck.model_unlisted":
      "Its profile pins {model}, which Claude Code doesn't list now.",
    "settings.bots.stuck.launch_blocked": "Its profile can't start a chat now.",
    "settings.bots.switch": "Switch to {model}",
    "settings.bots.switched": "Switched to {model}.",
    "settings.bots.switch_changed": "This profile changed. Open this page again.",
    "settings.bots.switch_failed":
      "Couldn't confirm the switch. If this row still names the old model, try again or edit the profile in Bot settings.",
    "settings.bots.team_text_title": "Team text",
    "settings.bots.team_text_ready": "New team text is ready for {count} Bots.",
    "settings.bots.team_text_ready.one": "New team text is ready for {count} Bot.",
    "settings.bots.team_text_help":
      "Update all saves each selected Bot's purpose, instructions and any name change shown below. Your model and effort stay the same. Earlier revisions remain available.",
    "settings.bots.team_text_rename": "Rename {before} to {after} and update its text",
    "settings.bots.team_text_update": "Update all",
    "settings.bots.team_text_compare": "Compare",
    "settings.bots.team_text_changed": "{bot} changed since this page read it. Open it to compare.",
    "settings.bots.team_text_failed": "Couldn't update {bot}.",
    "settings.bots.team_text_unanswered":
      "No answer came for {bot}. The list shows what is there now.",
    "settings.bots.team_text_done": "Updated {count} Bots.",
    "settings.bots.team_text_done.one": "Updated {count} Bot.",
    "settings.vault.lead":
      "Your vault holds your notes and is where chats start. A project's trust, sharing and Claude account are on its page in Projects.",
    "settings.vault.account_heading": "Claude account per vault",
    "settings.vault.account_hint":
      "New chats in a vault run on the account chosen here, unless the chat or its Bot chooses another.",
    "settings.tab.persona": "Instructions and Persona",
    "settings.tab.privacy": "Privacy and Storage",
    "settings.tab.diagnostics": "Diagnostics and About",
    "settings.page.other": "Other",

    "field.account_folder_taken":
      "This folder belongs to the default account or to another account here.",
    "accounts.skipped":
      "Not used: this folder is the default account's, another account's or a file. Remove it and add another folder.",

    "settings.value.inherit": "Use {source}",
    "settings.value.empty": "(not set)",
    "settings.row.reset_to_inherited": "Reset",
    "settings.row.reset_unavailable":
      "No custom value is saved here, so there is nothing to reset.",
    "settings.row.personal_excluded": "Excluded from exports by default.",
    "settings.general.show_onboarding_again": "Open setup",
    "settings.general.onboarding.label": "Setup guide",
    "settings.general.onboarding.desc": "Set up a chat agent and choose a vault.",

    "settings.search.label": "Search settings",
    "settings.search.placeholder": "Search settings",
    "settings.search.results": "{count} settings match.",
    "settings.search.results.one": "{count} setting matches.",
    "settings.search.empty": "No settings match.",
    "settings.search.open_page": "Open this page",

    "settings.review.title": "Changed in another window",
    "settings.review.you_entered": "You entered",
    "settings.review.current": "Current value",
    "settings.review.reload_and_reenter": "Load the current values and re-enter",

    "settings.read_only.newer_version":
      "A newer version of VIKI is saving settings. This version is read-only.",
    "settings.read_only.corrupt": "The settings file could not be read.",
    "settings.read_only.guidance":
      "Close VIKI Agent and copy the whole app data folder somewhere safe. For settings saved by a newer version, use that version. For damaged settings, restore a complete backup made while VIKI Agent was closed.",

    "settings.key.identity_display_name.label": "Display name",
    "settings.key.identity_display_name.desc": "Shown beside your messages.",
    "settings.key.identity_assistant_name.label": "Assistant name",
    "settings.key.identity_assistant_name.desc": "Used in standard chats.",
    "settings.key.identity_user_avatar_id.label": "Your avatar",
    "settings.key.identity_user_avatar_id.desc": "Optional.",
    "settings.key.identity_assistant_avatar_id.label": "Assistant avatar",
    "settings.key.identity_assistant_avatar_id.desc": "Bots and profiles keep their own pictures.",
    "settings.key.workbench_code_font_size.label": "Code font size",
    "settings.key.workbench_code_font_size.desc":
      "Text size of code files and the editor in Projects, in pixels.",
    "settings.key.workbench_line_wrap.label": "Wrap long lines in code files",
    "settings.key.workbench_worktree_cleanup.label": "Clean up idle worktrees",
    "settings.key.workbench_worktree_cleanup.desc":
      "A merged, clean worktree that nothing is using is usually removed within about 10 minutes, with its ignored files and scratch folder. Other worktrees VIKI made are archived and removed once they sit idle: 24 hours for auto-named ones, 72 hours for ones you named. Restore archives from the Worktrees tab for 30 days. Copies in use by a Bot chat are kept, and copies of deleted chats are removed, or archived when they hold changes, even with this off. A copy VIKI Agent can't safely clean up stays in the Worktrees tab, marked Released.",
    "settings.key.code_work_home.label": "Work home",
    "settings.key.code_work_home.desc":
      "The folder that holds the worktrees chats make, one folder per project. Leave it empty to use viki-work in your home folder.",
    "settings.key.code_storage_budget_gb.label": "Work home budget (GB)",
    "settings.key.code_storage_budget_gb.desc":
      "Whole gigabytes, from 1 to 10000. There is no budget by default (Reset clears it). With one set, the Storage panel warns when the work home is over it.",

    "settings.key.chat_default_agent.label": "Default chat agent",
    "settings.key.chat_default_agent.desc":
      "Start new vault and project chats with this agent. Open chats keep their agent.",
    "settings.value.chat_default_agent.claude": "Claude Code",
    "settings.value.chat_default_agent.codex": "Codex",
    "settings.value.chat_default_agent.copilot": "GitHub Copilot",
    "settings.key.chat_copilot_mode.label": "GitHub Copilot permissions",
    "settings.key.chat_copilot_mode.desc":
      "New chats start in Ask unless you choose another mode. In Auto, GitHub’s review model can approve steps outside the chat’s folders. Full access lets Copilot use your files and network without asking.",
    "settings.value.chat_copilot_mode.ask": "Ask",
    "settings.value.chat_copilot_mode.accept_edits": "Accept edits",
    "settings.value.chat_copilot_mode.auto": "Auto",
    "settings.value.chat_copilot_mode.full_access": "Full access",
    "settings.key.chat_copilot_model.label": "GitHub Copilot model",
    "settings.key.chat_copilot_model.desc":
      "Choose a model from your Copilot account. Check your sign-in in Providers if the list is empty.",
    "settings.key.chat_copilot_effort.label": "GitHub Copilot effort",
    "settings.key.chat_copilot_effort.desc":
      "Choose a thinking level supported by the selected Copilot model.",
    "settings.key.chat_copilot_unchecked.label": "Use versions that could not be checked",
    "settings.key.chat_copilot_unchecked.desc":
      "VIKI Agent tries each new version of Copilot on this computer without using your sign-in or plan. It checks that Copilot asks before each step. A version that fails the check is never used. If the check can’t run, chats won’t start unless you turn this on.",
    "settings.key.chat_codex_mode.label": "Codex permissions",
    "settings.key.chat_codex_mode.desc":
      "Applies to new ordinary Codex chats. Workers have separate permissions. Full access lets Codex use your files and network outside the working folder without asking.",
    "settings.value.chat_codex_mode.ask": "Ask for approval",
    "settings.value.chat_codex_mode.auto_review": "Approve for me",
    "settings.value.chat_codex_mode.full_access": "Full access",
    "settings.key.chat_codex_model.label": "Codex model",
    "settings.key.chat_codex_model.desc":
      "Choose a model from your Codex account. Check your sign-in in Providers if the list is empty.",
    "settings.key.chat_codex_effort.label": "Codex effort",
    "settings.key.chat_codex_effort.desc":
      "Choose a thinking level supported by the selected Codex model.",
    "settings.key.chat_default_mode.label": "Claude Code permissions",
    "settings.key.chat_default_mode.desc":
      "Choose a permission mode for new Claude Code chats. Leave it unset to use Claude Code’s own setting.",
    "settings.key.chat_default_effort.label": "Default effort",
    "settings.key.chat_default_effort.desc":
      "The model's reasoning effort in new Claude Code chats: how much it thinks before answering.",
    "settings.key.chat_default_model.label": "Default model",
    "settings.key.chat_default_model.desc": "The model or connection a new Claude Code chat uses.",
    "settings.key.chat_other_sign_in.label": "Let Claude Code use its other sign-in methods",
    "settings.key.chat_other_sign_in.desc":
      "By default, Claude Code bills chats, routines and Bots to your configured plan, API key, Anthropic Console account or cloud provider. Turn this off to allow only your Claude subscription. Chats that would bill another account won’t start. Configure sign-in in Claude Code. VIKI Agent leaves out shell variables starting with ANTHROPIC_ or CLAUDE_CODE_, including ANTHROPIC_API_KEY. Model connections are unaffected.",
    "settings.key.chat_worker_agent.label": "Worker agent",
    "settings.key.chat_worker_agent.desc":
      "The viki-agent command uses this agent for new worker chats. Existing chats keep their agent.",
    "settings.value.chat_worker_agent.claude": "Claude Code",
    "settings.value.chat_worker_agent.copilot": "GitHub Copilot",
    "settings.value.chat_worker_agent.codex": "Codex",
    "settings.key.chat_worker_mode.label": "Hand work to other agents",
    "settings.key.chat_worker_mode.desc":
      "Lets Claude Code and Codex chats hand work to each other or to another chat of their own, up to 3 at once across all chats. Ask: a card asks you before each start, and the other agent's requests come to you. Auto: a chat in Auto, Approve for me or Full access starts it without a card, and auto mode or Codex reviews the requests. The other agent works in a mode no wider than the chat's, never Full access. Codex can edit files in the folder in each of them. Worker chats from the viki-agent command follow this too.",
    "settings.value.chat_worker_mode.off": "Off",
    "settings.value.chat_worker_mode.ask": "Ask",
    "settings.value.chat_worker_mode.auto": "Auto",
    "settings.key.chat_max_live_sessions.label": "Sessions running at once",
    "settings.key.chat_max_live_sessions.desc":
      "All agents share this limit (1 to 999). Chats, routines and Bots all count. Lowering the limit keeps running sessions open. New ones can start once enough have closed.",
    "settings.key.bots_daily_runs.label": "Daily automatic runs per vault",
    "settings.key.bots_daily_runs.desc":
      "Limit how many card runs the server starts in each vault per day. Resets at midnight UTC.",
    "settings.key.bots_max_tasks.label": "Tasks at once per Bot",
    "settings.key.bots_max_tasks.desc":
      "How many tasks one Bot works on at the same time, from 1 to 10: runs of a routine set to Only when a card is waiting, one per card, and task threads sent from a list in its chat or opened for a Kanban answer while its main chat is busy. At most 10 routine runs go at once across the app.",
    "settings.key.chat_claude_accounts.label": "Claude accounts",
    "settings.key.chat_claude_accounts.desc":
      "Add a Claude Code home for each Claude subscription you use, then choose one for a project in Projects, for a vault in Settings › Vault, for a Bot in Bot settings, or for a new chat beside its message box. Chats with no choice run on the default account.",
    "settings.number.range": "Enter a whole number from {min} to {max}.",

    "settings.value.chat_default_mode.acceptEdits": "Accept edits",
    "settings.value.chat_default_mode.auto": "Auto",
    "settings.value.chat_default_mode.default": "Default",
    "settings.value.chat_default_mode.manual": "Manual",
    "settings.value.chat_default_mode.plan": "Plan",
    "settings.mode.manual.desc":
      "Asks before edits and commands your Claude Code settings don't allow",
    "settings.mode.accept_edits.desc":
      "Edits files, and runs rm, mv, cp and sed, in this chat's folders without asking",
    "settings.mode.auto.desc": "A safety check approves routine actions",
    "settings.mode.plan.desc": "Plans first; changes nothing until you approve",

    "settings.value.chat_default_effort.low": "Low",
    "settings.value.chat_default_effort.medium": "Medium",
    "settings.value.chat_default_effort.high": "High",
    "settings.value.chat_default_effort.xhigh": "Very high",
    "settings.value.chat_default_effort.max": "Maximum",

    "settings.key.voice_dictation_language.label": "Dictation language",
    "settings.key.voice_dictation_language.desc":
      "Auto detects the language. The list holds the languages the current speech model handles well.",
    "settings.key.voice_model.label": "Dictation model",
    "settings.key.voice_model.desc":
      "Installed models only. Auto uses the best one installed for the CPU or GPU selected below.",
    "settings.key.voice_backend.label": "Dictation runs on",
    "settings.key.voice_backend.desc":
      "Auto uses the GPU when its files are installed, otherwise the CPU.",
    "settings.key.voice_pause_s.label": "Pause before voice input ends",
    "settings.key.voice_pause_s.desc":
      "A silence this long ends voice input in dictation and hands-free. Hands-free then " +
      "sends your message. Applies the next time you speak.",

    "settings.value.voice_dictation_language.auto": "Auto",
    "settings.value.voice_model.auto": "Auto",
    "settings.value.voice_backend.auto": "Auto",
    "settings.value.voice_backend.cpu": "CPU",
    "settings.value.voice_backend.cuda": "NVIDIA GPU (CUDA)",
    "settings.value.voice_backend.metal": "Apple GPU (Metal)",
    "settings.value.voice_pause_s.1.2": "1.2 s",
    "settings.value.voice_pause_s.2": "2 s",
    "settings.value.voice_pause_s.3": "3 s",
    "settings.value.voice_pause_s.4": "4 s",
    "settings.value.voice_pause_s.5": "5 s",
    "settings.value.unavailable": "{value} (not available here)",

    "settings.key.voice_speech_engine.label": "Read replies aloud with",
    "settings.key.voice_speech_engine.desc":
      "How VIKI reads replies aloud: this computer's system voices, VIKI's natural voices (a voice pack VIKI installs on Windows PCs with an NVIDIA graphics card), or your own Voicebox app.",
    "settings.value.voice_speech_engine.system": "System voices",
    "settings.value.voice_speech_engine.pack": "Natural voices",
    "settings.value.voice_speech_engine.voicebox": "My own Voicebox app (advanced)",

    "settings.key.voice_pack_voices.label": "Natural voice",
    "settings.key.voice_pack_voices.desc":
      "Which voice reads each language: Kokoro (fast), Qwen3 (more expressive, needs a strong GPU) or this computer's system voice.",

    "settings.key.voice_voicebox_profile.label": "Voicebox voice",
    "settings.key.voice_voicebox_profile.desc":
      "Read replies aloud with a voice from the Voicebox app on this computer, in the languages " +
      "Voicebox speaks. VIKI Agent sends the text to read to Voicebox. Off uses this computer's " +
      "own voices.",
    "settings.key.voice_voicebox_model_size.label": "Voicebox model size",
    "settings.key.voice_voicebox_model_size.desc":
      "The model size Voicebox uses: Qwen voices take 0.6B or 1.7B, TADA voices 1B or 3B, other " +
      "voices ignore it. 0.6B suits a GPU with 8 GB.",
    "settings.key.voice_voicebox_url.label": "Voicebox address",
    "settings.key.voice_voicebox_url.desc":
      "Where Voicebox answers on this computer: http with 127.0.0.1, localhost or [::1] and a " +
      "port. The Voicebox app uses http://127.0.0.1:17493.",
    "settings.key.voice_speak_while_writing.label": "Speak while VIKI writes",
    "settings.key.voice_speak_while_writing.desc":
      "In hands-free, start playing the spoken answer while VIKI is still writing the reply. " +
      "Needs a natural or Voicebox voice.",

    "settings.key.privacy_diagnostics_include_paths.label": "Include folder paths in diagnostics",

    "settings.persona.intro":
      "Persona is one section of AGENTS.md, between its two viki:persona marker lines. It sets the assistant's name, how it addresses you, its tone, reply language, guidance in chats and Do and Don't lists. {vault}'s instruction files are shown in full below.",
    "settings.persona.editor.warning":
      "AGENTS.md and CLAUDE.md steer every chat in this vault but Bot chats, which skip them. Changes apply to chats started or reopened after the save. Saving here doesn't go through Claude Code's permission prompts or hooks.",
    "settings.persona.editor.label": "Edit {name}",
    "settings.persona.editor.save": "Save {name}",
    "settings.persona.editor.discard": "Discard changes",
    "settings.persona.editor.discard_confirm": "Discard your unsaved changes to {name}?",
    "settings.persona.editor.reread_confirm":
      "Discard your unsaved changes and read the files again?",
    "settings.persona.editor.dirty": "Unsaved changes",
    "settings.persona.editor.saved": "Saved.",
    "settings.persona.editor.no_change": "Nothing changed on disk.",
    "settings.persona.editor.already": "Saved. {name} on disk already has this text.",
    "settings.persona.editor.conflict":
      "{name} changed on disk after you opened it. Your edit is kept and nothing was saved. The version on disk is below: choose “Replace the version on disk” to save your edit over it, or Discard changes to use it.",
    "settings.persona.editor.conflict_unread":
      "{name} changed on disk after you opened it, and the new version couldn't be read here. Your edit is kept and nothing was saved. Copy your edit, then check {name} in your own editor.",
    "settings.persona.editor.disk_version": "Version on disk",
    "settings.persona.editor.replace": "Replace the version on disk",
    "settings.persona.editor.replaced": "Saved. Your edit replaced the version on disk.",
    "settings.persona.editor.hidden":
      "Your text has invisible characters: text-direction marks, zero-width characters or control characters. They can make a line read differently on screen from what Claude Code receives. The lines that have them are below (the first {count} at most), with each one written as its code, such as <U+202E>.",
    "settings.persona.editor.hidden_lines": "Lines with invisible characters",
    "settings.persona.editor.cannot_edit":
      "The version on disk can't be edited here. Read the files again, or edit {name} in your own editor.",
    "settings.persona.editor.undo": "Put back the text from before your save",
    "settings.persona.editor.readonly.line_endings":
      "{name} uses line endings this editor can't keep (a lone CR, or a mix of kinds), so it is shown read-only. Edit it in your own editor.",
    "settings.persona.editor.readonly.control":
      "{name} contains control characters, so it is shown read-only. Edit it in your own editor.",
    "settings.persona.editor.refusal.read_only_windows":
      "{name} is read-only. Clear Read-only in its Properties, then save again.",
    "settings.persona.editor.refusal.read_only_posix":
      "{name} is read-only or locked. Make it writable, then save again.",
    "settings.persona.editor.refusal.unsafe":
      "VIKI Agent can't save {name} safely: it is a link, has other names, or its name on disk differs in letter case. Edit it in your own editor.",
    "settings.persona.editor.refusal.missing": "{name} was moved or deleted. Your edit is kept.",
    "settings.persona.editor.refusal.busy":
      "Another app is using {name}. Close it, then save again.",
    "settings.persona.editor.refusal.filesystem":
      "This vault's drive doesn't support saving from VIKI Agent.",
    "settings.persona.editor.refusal.changed":
      "This vault changed after this page read it, or it no longer accepts saves from VIKI Agent. Your edit is kept. Save again; if this message comes back, copy your edit before you leave this page.",
    "settings.persona.editor.refusal.character":
      "Line {line} has a character that can't be saved here: an invisible control character or a broken character. It is selected in the text. Delete it, then save again.",
    "settings.persona.editor.refusal.operation":
      "A note operation in this vault did not finish, so saving is blocked. Resolve it under “Unfinished operations” in the Vault view, then save again. Leaving this page drops your edit, so copy it first.",
    "settings.persona.editor.refusal.locked":
      "This vault is busy right now, for example with a backup. Your edit is kept. Try again in a moment.",
    "settings.persona.editor.refusal.protected":
      "This text matches the instructions of a protected vault, and saving it would lock this vault. Nothing was saved and your edit is kept. Change the text, then save again.",
    "settings.persona.editor.refusal.recovery":
      "In the Vault view, under “Saves stopped partway through”, choose “Finish this save” for {name}, or restart VIKI Agent if it isn't offered. That finishes the previous save, unless something changed in the meantime (for example the vault moved, its policy changed, or another program wrote {name}). {name} may be missing until VIKI Agent restarts or you finish the save. Discarding its record does not bring {name} back; if another program wrote it, that version stays.",
    "settings.persona.editor.refusal.overloaded": "Saving is busy. Try again in a moment.",
    "settings.persona.editor.refusal.too_large":
      "{name} would be over 2 MiB, so it can't be saved here.",
    "settings.persona.editor.refusal.other": "{name} couldn't be saved. Your edit is kept.",
    "settings.persona.editor.unheard":
      "No answer came, so {name} may already hold your edit. The edit is kept here. Save again to check.",
    "settings.persona.running_vault":
      "These are the instruction files in the running vault, {name}.",
    "settings.persona.files.title": "Instruction files in this vault",
    "settings.persona.files.path": "Path",
    "settings.persona.files.full_text_label": "Full text of {name}",
    "settings.persona.files.hidden":
      "This text has invisible characters (text-direction marks, zero-width characters or control characters), which can make a line read differently on screen from what Claude Code receives. Each one is written here as its code, such as <U+202E>.",
    "settings.persona.files.copy_path_label": "Copy {name} path",
    "settings.persona.files.line_one": "{count} line",
    "settings.persona.files.line_other": "{count} lines",
    "settings.persona.files.pill.marked": "Marked",
    "settings.persona.files.pill.marker_problem": "Invalid",
    "settings.persona.files.pill.unmarked": "Unmarked",
    "settings.persona.files.pill.absent": "Absent",
    "settings.persona.files.pill.unreadable": "Unreadable",
    "settings.persona.files.pill.linked": "Linked",
    "settings.persona.files.pill.unlinked": "Unlinked",
    "settings.persona.files.pill.missing": "Missing",
    "settings.persona.files.agents.marked": "Found a Persona section between the marker lines.",
    "settings.persona.files.agents.marker_problem":
      "Persona marker lines are missing, repeated, or out of order.",
    "settings.persona.files.agents.unmarked": "Found a Persona heading without marker lines.",
    "settings.persona.files.agents.absent": "Found no Persona section or Persona heading.",
    "settings.persona.files.agents.missing": "No AGENTS.md in this vault.",
    "settings.persona.files.agents.error": "Couldn't read AGENTS.md ({code}).",
    "settings.persona.files.claude.linked": "Found a standalone @AGENTS.md or @./AGENTS.md line.",
    "settings.persona.files.claude.unlinked":
      "Found no standalone @AGENTS.md or @./AGENTS.md line.",
    "settings.persona.files.claude.missing": "No CLAUDE.md in this vault.",
    "settings.persona.files.claude.error": "Couldn't read CLAUDE.md ({code}).",
    "settings.persona.state.unmarked":
      "This Persona heading has no marker lines. You can draft a conversion.",
    "settings.persona.state.absent": "No Persona section was found in AGENTS.md.",
    "settings.persona.state.edited":
      "This Persona section does not match the form. Review its text and draft a repair.",
    "settings.persona.state.marker_problem":
      "The Persona marker lines are missing, repeated, or out of order. Draft a repair in a chat.",
    "settings.persona.state.not_found": "This vault has no AGENTS.md.",
    "settings.persona.state.loading": "Reading instruction files…",
    "settings.persona.state.unavailable": "Instruction files are unavailable right now.",
    "settings.persona.state.invalid_encoding": "AGENTS.md could not be decoded as text.",
    "settings.persona.state.unsafe_path": "AGENTS.md could not be read safely.",
    "settings.persona.state.note_too_large": "AGENTS.md is too large to show here.",
    "settings.persona.draft.convert": "Draft the conversion in a new chat",
    "settings.persona.draft.repair": "Draft the repair in a new chat",
    "settings.persona.draft.add": "Add a Persona section…",
    "settings.persona.draft.open_add": "Add a Persona section",
    "settings.persona.draft.add_send": "Draft adding it in a new chat",
    "settings.persona.draft.sent":
      "Drafted in a new chat editor. Send it there to ask your agent to edit AGENTS.md under its own permissions.",
    "settings.persona.editor.proposal_dirty":
      "Save or discard your changes to AGENTS.md first, then open the update again.",
    "settings.persona.editor.proposal_stale":
      "AGENTS.md changed since the update was checked. Read it again first.",

    "settings.starter.badge": "Starter update available: see Settings > Instructions and Persona.",
    "settings.starter.error": "Couldn't check this vault's starter files.",
    "settings.starter.newer": "This vault's starter files are newer than this VIKI Agent's.",
    "settings.starter.current": "Starter files are up to date (version {to}).",
    "settings.starter.kept": "Kept as they were ({count})",
    "settings.starter.heading": "Starter update",
    "settings.starter.intro":
      "VIKI Agent ships starter version {to}; this vault was last updated to version {from}.",
    "settings.starter.group.add": "New files",
    "settings.starter.group.replace": "Unchanged since VIKI Agent added them",
    "settings.starter.group.editor": "AGENTS.md rules (your Persona stays)",
    "settings.starter.group.merge": "Files you changed: merged in the chat, with your OK",
    "settings.starter.group.manual": "Apply by hand (chats may not edit these)",
    "settings.starter.group.remove": "No longer shipped",
    "settings.starter.group.skip": "Couldn't read: left as is",
    "settings.starter.update_in_chat": "Update in a chat",
    "settings.starter.drafted": "Drafted in a new chat. Send it to apply the update.",
    "settings.starter.no_room": "No room for another chat draft. Close one and try again.",
    "settings.starter.open_agents": "Open AGENTS.md with the update",
    "settings.starter.agents_status":
      "Check the AGENTS.md editor below for changes or a warning before saving.",
    "settings.starter.hand_built_intro":
      "VIKI Agent's vault files changed between version {from} and {to}. You built this vault yourself, so compare them with yours before you take any.",
    "settings.starter.group.changed": "Changed by VIKI Agent",
    "settings.starter.review_in_chat": "Review in a chat",
    "settings.starter.review_drafted": "Drafted in a new chat. Send it to start the comparison.",
    "settings.starter.compared": "Compared from version {from}. Nothing new for this vault.",
  },
});
