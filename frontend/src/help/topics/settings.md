# Settings

Change how VIKI looks, sounds and behaves, and review what each vault and project can do.

## Opening Settings

Select **Settings** from the gear (**App menu**) at the bottom of the left sidebar, or press `Ctrl`+`,` (`⌘`+`,` on macOS).

## Settings pages

Settings opens on these pages, in this order:

- **General**: names and avatars, and **Projects** settings: code font size, line wrap, idle-worktree cleanup, **Work home** and **Work home budget (GB)**.
- **Appearance and Accessibility**: theme, display size, spacing and animations.
- **Chat**: defaults for new chats, voice input and reading replies aloud.
- **Providers**: agent setup and sign-in, Magpie routing and chat models.
- **Vault**: the folder of what your organization knows and decided, your other vaults, and each vault's Claude account. A project's trust, sharing and Claude account are on its page in **Projects**.
- **Bots**: choose Claude Code or Codex for each Bot's new chats. Edit profiles, review team instructions and check project routing.
- **Instructions and Persona**: shows this vault's `AGENTS.md` and `CLAUDE.md` in full, with their paths. In an Ordinary vault you can edit either file here: its **Save** button replaces the file, and **Discard changes** goes back to the saved text. Each agent loads instructions according to its own rules when you start or reopen the chat. Bots use their profile instructions. If the file changed on disk after you opened it, saving stops, your edit stays and the version on disk is shown. Select **Replace the version on disk** to save your edit over it, or **Discard changes** to use it. Text-direction marks, zero-width characters and other characters that draw nothing are written as their code, such as `<U+202E>`, with a warning, and the editor lists the lines that hold them; the file itself keeps them. A character the file can't hold, a control character or a broken one, stops **Save** and is selected in the text. A protected vault, or a file with control characters or line endings the editor can't keep (a lone CR, or a mix of kinds), is shown read-only. A missing file can't be edited here. The Persona form drafts a change to the Persona section in a new chat for Claude Code.
- **Privacy and Storage**: folder paths in diagnostics.
- **Diagnostics and About**: the app's version, update checks, where your data goes, and a diagnostics report.

## Finding a setting

Use **Search settings** to search labels and descriptions. Results also find pages such as
**Providers**, **Vault**, **Bots** and **Instructions and Persona**. Select **Open this page** to reach
the matching controls.

## Saving changes

Changes on **General**, **Chat** and **Privacy and Storage** save automatically. Text fields
save when you leave the field or press Enter. On **Appearance and Accessibility**, changes
preview immediately; select **Apply** to keep them or **Cancel** to return to the saved values.

If these pages can't read your saved settings, select **Refresh**.

## Proactive suggestions and automation

Open **Decision** in the left sidebar, then **How VIKI decides**, to choose what VIKI
watches, how it reaches you and what work it can start. **Learning** explains how your
feedback affects suggestions. Scheduled work is in **Routines**, and chat bridges are in
**Messaging**.

## Defaults for new sessions

Choose **Default chat agent** on **Chat** or **Providers** to pick the agent for new vault and project chats. Existing chats keep their agent. In **Chat**, look for each agent's logo on its card. Each agent has its own permissions. Ordinary Codex chats start with **Full access** unless you choose **Ask for approval** or **Approve for me**. **Codex model** and **Codex effort** apply to Codex. **Default model** and **Default effort** apply to Claude Code, including saved model connections.

For GitHub Copilot, choose **GitHub Copilot model**, **GitHub Copilot effort** and **GitHub Copilot permissions**. New chats start in **Ask** by default.

VIKI Agent tries each new version of Copilot on this computer without your sign-in or plan. It checks that Copilot asks before each step, once for each version. Your first message after an update can wait half a minute for it. A version that fails is never used. If the check cannot run, chats stay off unless you turn on **Use versions that could not be checked**. Reset keeps this choice.

**Sessions running at once** sets how many sessions can run at the same time. The default is 30, and you can choose any whole number from 1 to 999. Chats, routines and Bots all count. The setting applies to the next session you start. If you lower it, running sessions continue, and new sessions can start once enough have closed. Each running session uses memory for its own agent process.

**Tasks at once per Bot**: how many tasks one Bot works on at the same time, 5 by default, from 1 to 10. These tasks are:

- Runs of a routine set to **Only when a card is waiting**, one per card.
- Task threads sent from a list in its chat or opened for a Kanban answer while its main chat is busy.

Under **Worker chats**, choose **Claude Code** (the default) or **Codex** as the **Worker agent** for new workers. Existing workers keep their agent. An ordinary Claude Code chat can start workers in worktrees it created. Up to 3 workers run at once across all chats, and one chat can start 12 in all.

**Hand work to other agents** sets what a chat may start: these workers, and work it hands to another agent in the chat itself. **Ask** (the default) sends the other agent's approval requests to you, and handed-over work waits for your **Allow once** before it starts. **Auto** starts it without a card when the chat itself is in **Auto**, **Approve for me** or **Full access**, and lets auto mode or Codex review requests. **Off** blocks starts and follow-up messages from the calling chat. Claude Code workers use Manual or auto mode. Codex workers can make local edits in either mode and don't inherit **Full access**. With **Auto**, a worker works without asking you only while the chat that started it is in **Auto** too. An agent that doesn't ask can push commits or change GitHub without you seeing it first, so protect important branches on GitHub.

**Claude accounts** lists the Claude subscriptions VIKI Agent can run on (up to 8). Select **Add account**, restart VIKI Agent, then sign in. Each account needs a folder of its own: the default account's folder can't be added. Pick one per vault in **Vault**, per project in **Projects**, per Bot in **Bot settings**, or per new chat.

## Codex sign-in

In **Providers**, find the **Codex** card and select **Sign in with ChatGPT**. Finish sign-in in your browser. When the card says **Ready**, choose **Codex** in a new chat to see the models reported by the CLI. **Check Codex** refreshes the account status. VIKI Agent uses its own Codex profile for sign-in and conversation history. If VIKI Agent can't find Codex, use **Codex CLI setup** to install it and check again.

In **Providers**, each agent’s card shows its logo, version, installation and sign-in status. Git has its own check below the model connections. Claude Code and Codex show weekly usage in the chat’s status bar, with the local reset time when available. A dash means the agent has no current figure. Copilot has no plan meter.

## GitHub Copilot sign-in

In **Providers**, choose **Sign in with GitHub**. Copilot opens your browser. Finish there or choose **Cancel sign-in** in VIKI Agent. Choose **Check GitHub Copilot** to refresh the status.

By default, Copilot keeps your sign-in in this computer’s credential store. Copilot in a terminal may share it. Without its own sign-in, Copilot uses the GitHub CLI (`gh`) sign-in.

VIKI Agent keeps Copilot’s settings, hooks, servers and chats in a private folder under app data. Your terminal settings do not apply. Copilot still reads `AGENTS.md`, `.github/copilot-instructions.md`, `.github/instructions` and skills in `.github`, `.agents` and `.claude` in the project. It also reads skills in folders above the project.

## Connecting your own model

In **Providers**, check **Current default**. Choose **Claude Code sign-in** to use your existing
setup, **Magpie routing and providers** to manage providers and routing groups, or
**Direct connections** for a local model server or cloud API without Magpie.
Claude Code runs tools and handles permissions for all three options. Other agents have their own model lists.
VIKI can save up to eight Magpie models and direct connections in total.
Selecting **Use for new chats** also sets Claude Code as the default agent.

With a custom model such as Qwen, that model supplies the replies and tool requests.
Claude Code remains installed and manages the conversation, tool execution and permission
prompts. The serving endpoint must support streaming replies and tool calling.
Add the endpoint in Magpie, add its model to VIKI and select it for a new chat. Requests pass
through VIKI's local gateway and Magpie to the model. A direct connection uses Claude Code
and VIKI's gateway and skips Magpie; Magpie's routing groups and failover do not apply.
Anthropic does not support using Claude Code with non-Claude models.

Claude Code 2.1.281 or later must be installed. Use **Check Claude Code** on **Providers** if
its version is unknown. Resolve any provider or authentication conflict reported there before
starting a chat.

Adding a model does not change your default. Select **Use for new chats** beside a saved model,
or choose it under **Default model** on **Chat**. New Claude Code chats use that default, including chats
started by automation.
Before starting a chat, its model menu also offers saved connections for that chat alone.
Inbox suggestions use Claude Code's native models. In
**Bot settings** on the Bots page (**Manage Bots** under **Add or manage Bots** in the left sidebar), a Bot can pin a saved connection for its Claude Code chats, task threads and
Bot-thread turns. Its routine runs use the native default. The endpoint can receive the prompts, attachments, earlier
replies, recalled Bot memory records, project instructions, skills, tool results and files a chat reads. Changing
the default does not retarget saved chats or a Bot that pins a connection. When an existing terminal conversation has no saved VIKI model choice,
select a model explicitly before sending it through a connection. A running chat keeps its
connection; close and reopen it or start a new chat before choosing a different one.
**Use Claude Code sign-in for new chats** returns new chats to Claude Code's own sign-in.

If a model-review notice appears, your draft stays in the editor. Select **Reopen chat**,
review the model, then select **Send**. Reopening does not send the draft.

**Remove connection** removes its saved key and settings. If it was the default, new chats
return to Claude Code's own sign-in. Its conversation history remains,
but a chat using that connection cannot continue after its process closes. A failed or removed
connection does not fall back to a different provider. Choose a model with tool-calling support;
image input and reasoning controls also depend on the endpoint and model.
A failed or interrupted connection blocks further requests until you close and reopen the chat. So
does a model that sends nothing for 5 minutes. A reply that keeps arriving has no time limit.
If a prior subscription billing error is shown, you can open a new session and choose a custom
connection; provider or authentication settings conflicts must be repaired first.

## Other Claude Code sign-in methods

By default, chats, routines and Bots that use Claude Code's own models run on the sign-in your
Claude Code is set up with, such as your Claude plan, an API key, an Anthropic Console login or
a cloud provider. That account is billed. To start chats only on your Claude subscription
sign-in, turn off **Let Claude Code use its other sign-in methods** on **Settings › Chat**. It
takes effect on the next launch, and a chat that would bill another account then does not
start. A chat on a model connection still does not start while Claude Code's
settings would bill another account; remove that setting, and the change takes effect after
VIKI Agent restarts. Set your sign-in in Claude Code's own settings: VIKI Agent does not
pass `ANTHROPIC_*` or `CLAUDE_CODE_*` variables from your shell, such as `ANTHROPIC_API_KEY`,
to Claude Code.

## Exporting personal settings

In the **Data** export preview, select **Identity** to include personal setting values such as
Bot icon and color choices. Leave it unchecked to omit those values. The export still omits saved
model connections, their keys and a default model set to one of those connections.

## Magpie routing and providers

In **Magpie routing and providers**, select **Open Magpie** to manage providers, routing groups and
usage. In VIKI Agent's own window, Magpie opens in the main content area with VIKI's colors,
typography and font size. VIKI's navigation stays available; select Back to chat models
to return to **Magpie routing and providers**. In a browser window, Magpie opens in your system browser.

1. Add providers and, optionally, a routing group in Magpie. Enter provider API keys there.
2. Return to **Magpie routing and providers** and select **Choose a model or group**.
3. Select **List models**, choose a **Magpie model or routing group**, and **Add model to VIKI**.
4. Select **Use for new chats** to make it the default, or choose it in a new chat's model menu.

**List models** fetches model IDs without generating a reply. If you enabled gateway
authentication in Magpie, expand **Gateway access key** and enter Magpie's gateway key before
selecting **List models**.
Otherwise, leave it empty. You do not need to enter Magpie's provider API keys in VIKI.

To replace a gateway key, select **Update gateway key** beside the saved model, enter the new
key and select **Save gateway key**. Close and reopen chats using it so they pick up the new
key. VIKI encrypts the saved model choice and gateway key on this computer. Settings and
diagnostics exports omit them and their default-model reference; portable settings imports
cannot restore those references.

Magpie starts when you open it or use its saved model, and VIKI stops it when VIKI begins to
quit. On macOS and Linux, after a crash or a forced kill, a Magpie left running is stopped the
next time VIKI starts; on Windows it ends with VIKI. If Magpie stops unexpectedly, select
**Open Magpie** to restart it. Installed copies of VIKI Agent include Magpie; a copy run from
source prepares it once with `uv run python scripts/prepare_magpie.py` in the repository folder,
then you open **Settings › Providers** again.

Magpie groups can retry requests and switch models or providers according to their routing
settings. Editing a group in Magpie can change the provider used by an open VIKI chat.
Claude Code handles the chat's tool permissions; Magpie's plugins and agent-management
features have their own behavior. VIKI starts Magpie with its subscription accounts turned
off, so it doesn't read the sign-ins of Claude Code, Codex or other agents, or use subscription
plans; it can still change agent settings. Its provider keys and usage data are separate from VIKI's encrypted
connection settings and are not included in VIKI settings exports or settings reset.

Configure VIKI through its saved Magpie connection. Changing Claude Code's provider on
Magpie's Agents page can cause VIKI's provider check to refuse startup. Disconnect that
Claude Code configuration in Magpie and run **Check Claude Code** again if this happens.

## Direct connections without Magpie

Choose **Connect a local model** in **Providers** for Ollama or LM Studio. Local chat requires Claude Code 2.1.281 or later for tool and permission handling. **Test connection** verifies text. **Test tool calling** uses up to two synthetic requests and a simulated result, without executing tools. The endpoint may charge for testing. Changing the URL clears the draft key and model.

Under **Direct connections**, open **Add connection**. Enter a name, API base URL, API format, model ID and an API key if the server requires one.
Choose Chat Completions, Responses API or Anthropic Messages to match the server. Local
servers can use HTTP on this computer; remote servers require HTTPS. Include the server's
API prefix, such as `/v1`, in the base URL. Start and configure your local model server
before connecting it.

**List models** asks the endpoint for model IDs without generating a reply. **Test connection**
sends a short fixed prompt and checks for a complete streamed reply. Your provider may charge
for the test. Available model IDs appear as suggestions. Select **Save connection**, then
**Use for new chats**, or choose the connection in a new chat's model menu.

Direct connections and their API keys are encrypted on this computer. Settings and diagnostics
exports omit them and their default-model references; portable settings imports cannot restore
those references. To replace an expired key, select **Update API key** beside the connection,
enter the new key and select **Save API key**. Close and reopen chats using it so they pick up
the new key.

## Compacting a custom-model chat

`/compact` is Claude Code's built-in command for summarizing a conversation so you can
continue with less context. When Claude Code offers it in the chat's command menu, VIKI
forwards it to Claude Code. Compaction support depends on the selected model and serving API,
even when ordinary chat replies work.

Automatic compaction follows Claude Code's context management. VIKI does not discover your
custom endpoint's configured context limit, and token counting for context checks is an
estimate. A server with a smaller context limit may reject a long conversation before
automatic compaction starts. Request compaction before that limit is reached.

## Switching vaults

On the **Vault** page, choose **Change vault…** to pick a folder or **New vault…** to create one. Wait for the current selection to finish before choosing another vault. After you select a different vault, VIKI Agent reopens with that vault. Save your edits, finish active turns and checks, and close extra windows, terminals and previews before switching. A session pinned with `VIKI_VAULT` stays in its configured folder. **Other vaults** lists every vault you have registered besides the active one, each with **Use this vault** to switch to it.

## Names and avatars

On **General**, **Names and avatars** sets your name, the assistant name and their
avatars. **Your avatar** appears beside your messages. **Assistant avatar** appears
beside replies and on its row in the right sidebar's subagent library. Bots and profiles
use their own pictures.

## Vault and project details

In **General**, choose **Open setup** to step through agent and vault setup in the current window.

**Details** on your vault shows what VIKI Agent found in the folder, with a collapsed **Preview** for each available instruction file. **Git identity** and **Git root commits found** show whether VIKI Agent could read the folder's Git history. With the instruction files' contents, that is how it recognises a copy of a protected vault, and **Inherits from** names the protected vault a copy came from. **Overlapping folders** lists other registered folders that sit inside or around the folder, and **Paths note saves never write** lists `CLAUDE.md`, `.claude/` and `.git/`.

On a project's **Settings** tab in **Projects**, the **Trust** card lists
**Files the Code editor won't save**, protected paths such as
`.git/`, `.claude/`, `.codex/`, `.copilot/`, `.viki/`, `.env` and credential or key files. Trust
controls which projects chats can use and which projects a code card's Bot can work in. Claude Code still applies its own permissions to actions in a trusted
folder, Bot worktrees included.

## Diagnostics and About

This page shows the app's version and where your data goes. Open **View report details** in
the diagnostics report to inspect its individual fields.

The installed app keeps `THIRD-PARTY-NOTICES.txt` in its resources folder (`Contents/Resources` on macOS).

## MCP servers

Open **MCP servers** from the chat bar or **MCP settings** in **Connectors**. In Codex, choose **Add an MCP server** for a configuration example. Edit `codex/config.toml` in VIKI Agent's app data folder and start a new chat. These settings affect the whole Codex profile. **Refresh** reads the running chat's list.

For GitHub Copilot, add servers to `copilot/mcp-config.json` in VIKI Agent’s data folder and start a new chat. Copilot does not report its running servers here.

In Claude Code, **Where to put .mcp.json** names the folder where new chats start, with
**Copy folder path**. Claude Code reads the `.mcp.json` at that folder's top level. A chat in a project
starts there, or in its worktree, and reads the `.mcp.json` there. Projects shared with vault chats
and a Bot's worktree add their files, skills, commands, agents and plugin choices, but
Claude Code does not read their `.mcp.json`. In chat-only mode, chats start in VIKI Agent's own
folder: choose **All my folders** in the setup commands, or set a vault in
**Vault**. A running chat keeps the servers it started with, so start a new chat after you change
`.mcp.json`. The switches in a chat's **MCP servers** dialog are saved by Claude Code in its own
`~/.claude.json`. VIKI Agent writes nothing there. A Bot's own servers, named `viki_…`, are added in **Bot settings** on the Bots page, then **MCP servers**, where you can also switch off servers from your Claude Code for that Bot. They run for that Bot's Claude Code chats in any vault.
