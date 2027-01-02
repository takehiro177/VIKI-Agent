/**
 * Product-framing lines and the data-flow table, in the exact English the UI renders them.
 * Repeated word for word in Help (frontend/src/help/topics/welcome.md, data.md, voice.md and
 * settings.md) and pinned against
 * the real network surface by tests/test_product_statements.py. Change the wording only here.
 */

import { agentLabel, CHAT_AGENTS, CHAT_CAPABILITIES } from "./state/chatAgents";

export const NPM_AGENTS = new Intl.ListFormat("en-GB").format(
  CHAT_AGENTS.filter((agent) => CHAT_CAPABILITIES[agent].npm).map(agentLabel),
);

/** Settings > Diagnostics > About, first line: what the product is. */
export const PRODUCT_LINE =
  "VIKI Agent is the Decision Engine for an autonomous software factory. You choose the chat agent and model. Replies can be wrong.";

/** Settings > Diagnostics > About, second line: who makes it. */
export const NOT_AFFILIATED = "VIKI Agent is independent of Anthropic, OpenAI and GitHub.";

/** One row of the "Where your data goes" card: a named flow and the fact that describes it. */
export interface DataFlow {
  label: string;
  fact: string;
}

/** Settings > Diagnostics > About, the "Where your data goes" card, in display order. */
export const DATA_FLOWS: readonly DataFlow[] = [
  {
    label: "Chats, routines and Bots",
    fact: "The agent you choose sends chat prompts, supported attachments and tool results to its model provider under your account. Bot chats include the Bot's instructions and team roster. Shared threads can pass results between providers. Routines and automatic card runs use Claude Code. Card messages sent to a Bot chat use that chat's agent. GitHub Copilot sends messages, images, instructions and tool results to GitHub. In Auto, its review model also receives proposed actions. Web tools and MCP servers can reach other sites under your permission rules.",
  },
  {
    label: "Model connections",
    fact: "For a saved model connection, VIKI Agent forwards Claude Code's model requests to the endpoint you chose, using the key you entered. Test connection sends a short prompt. List models requests model IDs.",
  },
  {
    label: "VIKI Agent itself",
    fact: "No VIKI account, payment or usage reporting. Nothing goes to VIKI Agent's maker.",
  },
  {
    label: "Update check",
    fact: "The installed app asks GitHub whether a newer VIKI Agent release exists, a minute after it starts and every 6 hours while Check for updates automatically is on, and when you choose Check now. GitHub counts each check as a download of the release's update file. Download opens the release page in your web browser; the app downloads and installs nothing itself.",
  },
  {
    label: "Agent updates",
    fact: `When you open Settings > Providers while Check for updates automatically is on, VIKI Agent asks the npm registry for the newest ${NPM_AGENTS} releases, at most once an hour. Update all runs each CLI's own updater, which contacts its vendor or your package registry.`,
  },
  {
    label: "Speech",
    fact: "Dictation, read aloud with system voices, and your own Voicebox app run on this computer. Installing dictation in Settings downloads pinned files from Hugging Face. The browser's online voices are not used.",
  },
  {
    label: "Natural voices",
    fact: "Off until you install them. Installing downloads pinned files from GitHub and Hugging Face; speech then runs on this computer.",
  },
  {
    label: "Messaging",
    fact: "Off until you set it up. Slack, Discord or Mattermost then carries your bridge messages, VIKI's final replies, its permission and question requests, and questions from your other chats once you send !viki questions on.",
  },
  {
    label: "Decision",
    fact: "Off until you turn on Proactive VIKI and save a TypeSafe key. Then TypeSafe's Decision model, at api.typesafe.ai, gets titles, facts with digits removed and excerpts up to your send level, and any question wording you propose, while it is tried and in every request once you approve it, under your key. Anything under a folder or tag on your Never send list stays out.",
  },
  {
    label: "Projects",
    fact: "Push sends the reviewed commit to the project's Git remote. Opening From GitHub uses the GitHub CLI (gh), signed in as you, to list your repositories. Clone downloads the project with Git. VIKI Agent also uses gh to read issues, pull requests, comments and checks. You can create a draft pull request, mark it ready or merge it. With “Bots work on their own” enabled and a proof command saved, VIKI Agent can automatically push a Bot's proven branch, open a pull request and merge it. Programs you run in checks, previews and terminals can access the network.",
  },
  {
    label: "Links",
    fact: "Links and pull request pages you open go to your web browser.",
  },
  {
    label: "Stored locally",
    fact: "VIKI Agent stores its own data and logs on this computer. Agents keep their chat history on this computer. VIKI Agent also keeps a local record of Copilot chats. Vaults stay in the folders you chose.",
  },
];
