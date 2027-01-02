import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "chat.agent.claude": "Claude Code",
    "chat.agent.copilot": "GitHub Copilot",
    "chat.agent.codex": "Codex",
    "chat.agent.short.claude": "Claude",
    "chat.agent.short.copilot": "Copilot",
    "chat.agent.short.codex": "Codex",
    "chat.agent.excerpt_note.claude":
      "Content Claude Code loads automatically, such as CLAUDE.md, is not shown here.",
    "chat.agent.excerpt_note.codex":
      "This count excludes instructions Codex reads, such as AGENTS.md.",
    "chat.agent.excerpt_note.copilot":
      "This count excludes instructions GitHub Copilot reads, such as AGENTS.md.",
    "copilot.mode.ask": "Read files in this chat’s folders. Ask before edits and commands.",
    "copilot.mode.accept_edits":
      "Read and edit ordinary files in this chat’s folders. Ask before running commands.",
    "copilot.mode.auto":
      "Let GitHub’s review model decide what can run. VIKI Agent asks you about steps it turns down.",
    "copilot.mode.full_access":
      "Use files, commands and the network without asking, even outside this chat’s folders.",
    // The help names the model default and both role controls.
    "chat.agent.bot.default.codex": "Codex default",
    "chat.agent.bot.role.codex": "Use this role in Codex",
    "chat.agent.bot.open.codex": "Open Codex chat",
    "chat.agent.bot.hint.codex":
      "New Codex Bot chats start with Full access. Codex can edit files, run commands and use the network without asking. Change permissions in the chat header.",
    "chat.agent.bot.default.copilot": "GitHub Copilot default",
    "chat.agent.bot.role.copilot": "Use this role in GitHub Copilot",
    "chat.agent.bot.open.copilot": "Open GitHub Copilot chat",
    "chat.agent.bot.hint.copilot": "GitHub Copilot can't run Bots.",
    "chat.agent.bot.unavailable": "{agent} is unavailable in this window.",
    "chat.agent.bot.no_models": "No {agent} models found.",
    "chat.agent.bot.review": "{agent} uses this Bot’s saved instructions and team list.",
    "chat.agent.bot.instructions":
      "{agent} receives these instructions when a new Bot chat starts.",
    "chat.agent.bot.copy":
      "Copy the saved name, purpose and instructions to a separate {agent} chat. The Bot's agent stays the same.",
    "chat.agent.waiting.turn": "Waiting for {agent} to accept your message.",
    "chat.agent.waiting.step": "Waiting — {agent} reads this after its current step.",
    "chat.agent.waiting.held": "Waiting — goes to {agent} when this reply ends.",
    "chat.agent.account.sign_in.copilot": "Sign in with GitHub",
    "chat.agent.account.sign_in.codex": "Sign in with ChatGPT",
    "chat.agent.account.sign_in_again": "Sign in again",
    "chat.agent.account.cancel": "Cancel sign-in",
    // Written out, one per agent: the help names these buttons (helpDrift).
    "chat.agent.account.check.claude": "Check Claude Code",
    "chat.agent.account.check.copilot": "Check GitHub Copilot",
    "chat.agent.account.check.codex": "Check Codex",
    "chat.agent.account.checking": "Checking {agent}…",
    "chat.agent.account.unknown": "{agent} status is unknown.",
    "chat.agent.account.guide.copilot": "GitHub Copilot CLI setup",
    "chat.agent.account.guide.codex": "Codex CLI setup",
    "chat.agent.account.install": "Install or update the {agent} CLI, then check {agent}.",
    "chat.agent.account.missing": "CLI not found",
    "chat.agent.account.outdated": "Update needed",
    "chat.agent.account.signed_out": "Signed out",
    "chat.agent.account.ready": "Ready",
    "chat.agent.account.unavailable": "Unavailable",
    "chat.agent.account.notify":
      "{agent} can't start: its settings file in VIKI Agent's data folder names a program to run after each turn. Remove the notify line from {path}, then try again.",
    "chat.agent.account.settings":
      "{agent} would use {path}, which VIKI Agent did not write. Move that file away, then check {agent} again.",
    "chat.agent.account.browser":
      "Use your browser to finish signing in. VIKI Agent is checking for completion.",
    "chat.agent.account.error.check":
      "Couldn't check {agent}. Try again when the CLI is available.",
    "chat.agent.account.error.sign_in":
      "Couldn't confirm {agent} sign-in. Check its status to continue.",
    "chat.agent.account.error.cancel": "Couldn't cancel sign-in. Check its status to continue.",
    "chat.agent.account.about.codex":
      "Codex keeps a separate sign-in and chat history for VIKI Agent.",
    "chat.agent.account.about.copilot":
      "By default, Copilot keeps its sign-in in this computer’s credential store. It may share it with Copilot in a terminal. Without its own sign-in, it uses the GitHub CLI (gh) sign-in. VIKI Agent keeps Copilot’s settings, hooks, servers and chats in a private folder under app data. Your terminal settings don’t apply here. Copilot still reads AGENTS.md, .github/copilot-instructions.md, .github/instructions and skills in .github, .agents and .claude in the project. It also reads skills in folders above the project.",
    "chat.agent.account.pending": "Sign-in in progress",
    "chat.agent.label": "Agent: {agent}",
    "chat.agent.row": "{now} now, {before} before",
    "chat.agent.choose": "Choose an agent",
    "chat.agent.continue.claude": "Continue with Claude Code",
    "chat.agent.continue.copilot": "Continue with GitHub Copilot",
    "chat.agent.continue.codex": "Continue with Codex",
    "chat.agent.continue_detail":
      "This chat goes on here with {agent}, which gets the text it has not seen.",
    "chat.agent.new": "New chat with {agent}",
    "chat.agent.limit.title": "{agent} has reached its usage limit",
    "chat.agent.limit.title_model": "{agent} has reached its usage limit for {model}",
    "chat.agent.limit.monthly": "Your monthly allowance is used up. The reset time is unknown.",
    "chat.agent.limit.kept": "What it did so far is kept.",
    "chat.agent.limit.paid":
      "You reached your plan's limit, so this chat goes on with paid extra usage.",
    "chat.agent.limit.paid_title": "Using paid extra usage",
    "chat.agent.limit.too": "{agent} is at its usage limit too.",
    "chat.agent.limit.too_until": "{agent} is at its usage limit too, until {time}.",
    "chat.agent.limit.draft": "Continue where this chat stopped.",

    "chat.agent.continue.unavailable": "VIKI couldn’t confirm this chat’s folder.",
    "chat.agent.continue.handed": "This chat was handed its work, so it stays with its agent.",
    "chat.agent.wait": "Finish the current reply or answer its request before switching.",
    "chat.agent.background":
      "Agents of this chat still work in the background. Wait for them before switching.",
    "chat.agent.text_only":
      "Switch with a text message. Remove attached files and excerpts, and save slash commands for the next turn.",
    "chat.agent.mode_failed":
      "Couldn’t confirm the permission mode. Choose a mode in the chat header, then send again.",
    "chat.agent.failed": "Couldn’t switch agents. Your message is still here.",
    "chat.agent.on_its_way":
      "An earlier message to {agent} is still on its way. Wait until it shows here, then send this one.",
    "chat.agent.unconfirmed":
      "Couldn’t confirm that your message went out, so it is still here. Look at the chat before you send it again.",
    "chat.agent.starts_new":
      "{agent} can’t go on in its earlier session, so it starts a new one. Check its mode here, then send again.",
    "chat.agent.no_context":
      "No completed exchange is available to continue. Wait for a reply or start a new chat.",
    "chat.agent.message": "Talk to {assistant}…",
    "chat.agent.mode_pending": "VIKI is changing this chat’s permissions.",
    "chat.agent.model_default": "CLI default",
    "chat.agent.message_skills": "Talk to {assistant}… / for skills",
    "chat.agent.send.account_required": "Check {agent} and sign in before sending.",
    "chat.agent.send.workspace_unavailable":
      "{agent} needs an available chat folder and writable app storage.",
    "chat.agent.send.switch_model": "Choose a model from the current {agent} model list.",
    "chat.agent.send.text_only": "Image attachments are unavailable in {agent} chats.",
    "chat.agent.send.remove_media": "Remove images",
    "chat.agent.next":
      "Your next message goes to {agent}, with the text of this chat it has not seen.",
    "chat.agent.next_mode":
      "Your next message goes to {agent} in {mode}, with the text of this chat it has not seen.",
    "chat.agent.commands_end": "Commands that {agent} runs in the background stop then.",
    "chat.agent.changed": "{to} took over from {from}.",
    "chat.agent.changed_model": "{to}, with {model}, took over from {from}.",
    "chat.agent.earlier": "Earlier messages in this chat",
    "chat.agent.earlier_gone":
      "The full messages can’t be read any more. This is what {agent} was told of them.",
    "chat.agent.earlier_elsewhere":
      "The full messages are in another chat. This is what {agent} was told of them.",
    "chat.agent.gone": "Some messages here can’t be read any more.",
    "chat.agent.export":
      "An export of this chat holds the messages since {agent} took over. Earlier ones can’t be selected.",
    "chat.agent.earlier_more_one": "1 more message is not shown here.",
    "chat.agent.earlier_more": "{count} more messages are not shown here.",
    "chat.agent.mention.label": "Agents to hand work to",
    "chat.agent.mention.hand": "Hand a part to {agent}",
    "chat.agent.mention.hand_same": "Hand a part to another {agent}",
    "chat.agent.mention.missing": "Not installed",
    "chat.agent.mention.signed_out": "Not signed in",
    "chat.agent.mention.not_ready": "Not ready. Check Providers in Settings.",
  },
});
