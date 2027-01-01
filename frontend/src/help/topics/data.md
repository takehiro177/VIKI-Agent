# Your data and privacy

See where VIKI keeps your data, export or back up your vault, and reset the app without losing a chat or a vault.

## Where your data goes

**Settings** › **Diagnostics and About** shows the same list.

- Chats, routines and Bots: The agent you choose sends chat prompts, supported attachments and tool results to its model provider under your account. Bot chats include the Bot's instructions and team roster. Shared threads can pass results between providers. Routines and automatic card runs use Claude Code. Card messages sent to a Bot chat use that chat's agent. GitHub Copilot sends messages, images, instructions and tool results to GitHub. In Auto, its review model also receives proposed actions. Web tools and MCP servers can reach other sites under your permission rules.
- Model connections: For a saved model connection, VIKI Agent forwards Claude Code's model requests to the endpoint you chose, using the key you entered. Test connection sends a short prompt. List models requests model IDs.
- VIKI Agent itself: No VIKI account, payment or usage reporting. Nothing goes to VIKI Agent's maker.
- Update check: The installed app asks GitHub whether a newer VIKI Agent release exists, a minute after it starts and every 6 hours while Check for updates automatically is on, and when you choose Check now. GitHub counts each check as a download of the release's update file. Download opens the release page in your web browser; the app downloads and installs nothing itself.
- Agent updates: When you open Settings > Providers while Check for updates automatically is on, VIKI Agent asks the npm registry for the newest Claude Code, Codex and GitHub Copilot releases, at most once an hour. Update all runs each CLI's own updater, which contacts its vendor or your package registry.
- Speech: Dictation, read aloud with system voices, and your own Voicebox app run on this computer. Installing dictation in Settings downloads pinned files from Hugging Face. The browser's online voices are not used.
- Natural voices: Off until you install them. Installing downloads pinned files from GitHub and Hugging Face; speech then runs on this computer.
- Messaging: Off until you set it up. Slack, Discord or Mattermost then carries your bridge messages, VIKI's final replies, its permission and question requests, and questions from your other chats once you send !viki questions on.
- Decision: Off until you turn on Proactive VIKI and save a TypeSafe key. Then TypeSafe's Decision model, at api.typesafe.ai, gets titles, facts with digits removed and excerpts up to your send level, and any question wording you propose, while it is tried and in every request once you approve it, under your key. Anything under a folder or tag on your Never send list stays out.
- Projects: Push sends the reviewed commit to the project's Git remote. Opening From GitHub uses the GitHub CLI (gh), signed in as you, to list your repositories. Clone downloads the project with Git. VIKI Agent also uses gh to read issues, pull requests, comments and checks. You can create a draft pull request, mark it ready or merge it. With “Bots work on their own” enabled and a proof command saved, VIKI Agent can automatically push a Bot's proven branch, open a pull request and merge it. Programs you run in checks, previews and terminals can access the network.
- Links: Links and pull request pages you open go to your web browser.
- Stored locally: VIKI Agent stores its own data and logs on this computer. Agents keep their chat history on this computer. VIKI Agent also keeps a local record of Copilot chats. Vaults stay in the folders you chose.

With **Bots work on their own** enabled for a trusted project and a command saved under **Prove and merge**, VIKI Agent can push a commit that Verifier proved, open a pull request and merge it without asking you. A push to a public repository makes the changes public. Without a saved command, you decide when to merge.

Claude Code keeps transcripts under `~/.claude/projects/`, or in the folder of the Claude account a chat runs on. Codex stores chats started in
VIKI Agent under `codex/` in the app data folder. GitHub Copilot keeps its settings, hooks, servers and sessions in `copilot/` there. VIKI Agent saves a record under `chats/copilot/` before sending each message and stops the chat if it cannot write the record. Each process has a temporary folder under `session-tmp/`.

The app keeps its own data folder for each platform. Open **Data locations** in the App menu to see the exact paths on your computer.

## Export a chat

In a chat's row menu, choose **Select turns to export**, then tick the turns you want. Select **Export Markdown** for a readable file, or **Export JSON with attachments** to keep its attachments too. The chat's **Find, select and export** tools offer the same exports for the selected turns, and import a saved JSON archive.

An imported archive opens read-only, so you can look back at it without starting a new chat.

## Back up your vault

From the gear's **App menu**, select **Data locations** to open the Data view, then scroll to its **Backup** panel. Select **Back up** to copy a vault's notes to a folder outside every vault. This copy is not encrypted, so pick a destination only you can read.

Select **Restore into a new folder** to bring a backup back. It registers the copy read-only, in a new folder, and never replaces an existing vault.

## Diagnostics and settings files

In the same Data view, open **Export** and choose **Diagnostics** or **Settings**. Then pick what to include, such as **Folder paths**, **Identity**, or **Recent log lines**.

Inspect the file yourself before you share it with anyone. The **Import** panel only previews the incoming values; nothing changes until you select **Apply**.

## Reset

In **Data**, **Reset** clears only the categories you select. Resetting settings removes saved model connections and their API keys. It keeps permission modes, the choice about unchecked Copilot versions, your Claude accounts and where each is used, the choice about other sign-in methods, whether idle worktrees are cleaned up, Never send rules, the send level, hidden previews, what Decision watches, its permissions and limits, the agent for worker chats, and paused routines. Bots keep the agent they run on, their limits, automation choices, requirements to ask first and list of disabled servers. Resetting **Send history** removes the affected Bot thread groupings and releases their Bot worktrees, even with cleanup off. Type RESET to confirm, since this cannot be undone. Your chat transcripts and every vault stay untouched.
