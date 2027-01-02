# Welcome to VIKI Agent

VIKI Agent is the Decision Engine for an autonomous software factory. You choose the chat agent and model. Replies can be wrong.

## What VIKI Agent is

The app runs on your computer. Your organization keeps what it knows, what it decided and why in one Markdown vault. For
example, it decided to keep identical rows because they can represent separate orders.
With that note, your chat agent can explain why a retry should resume after the
last saved row. Discarding matching rows could lose a valid order.

The **Decision Engine** works out what should happen next and tells you why. Under
**Decision** › **How VIKI decides**, select **Turn proactive VIKI on** and choose what it may
start. Bots take cards to a checked result and bring back the questions only a person can settle.

Start a chat in a vault, a trusted project or worktree, or without a folder. Choose your
agent beside the message box. VIKI Agent uses the installed CLI for that agent. Choose
Claude Code or Codex for each Bot in **Settings › Bots**. Routines and automatic card runs
use Claude Code.

Claude Code and Codex also work together. In an ordinary chat, ask for the other agent by name to
hand it a part of the work or to have it check a change. You can change the chat's agent from the
agent menu.

VIKI Agent opens in its own window or a Chromium app window. Change its assistant name with
**Assistant name** in **Settings** › **General**.

## What it is not

VIKI Agent is independent of Anthropic, OpenAI and GitHub.

## What you need

Choose your agent in the setup guide and install its CLI. You can also sign in under **Settings** › **Providers**.

- For Claude Code, use the [Claude Code setup guide](https://code.claude.com/docs/en/setup).
  Select **Sign in** to use your Claude plan. If the terminal window does not open, run
  `claude auth login` yourself in a terminal.
- For Codex, install [Codex CLI](https://developers.openai.com/codex/cli) 0.166.0 or later.
  Select **Sign in with ChatGPT**, finish in your browser, and use **Check Codex** to
  refresh its status.
- For GitHub Copilot, install [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) 1.0.127 or later.
  Select **Sign in with GitHub** and finish in your browser. Copilot can also use the GitHub CLI (gh) sign-in.

Use Windows 11, macOS on Apple silicon, or desktop Linux. Saving notes needs an NTFS
drive on Windows, an APFS drive on macOS, or an ext4, XFS, Btrfs or tmpfs drive on Linux.

## Your first five minutes

VIKI Agent shows **Loading** while it opens your folders and restores your chats.
The app opens as soon as it's ready, even if the animation is still playing.
If **Show app** appears after 10 seconds, select it to use the parts that are ready
while the rest load. If VIKI Agent can't open, select **Reload window** to try again.

1. On **Set up VIKI Agent**, set up your agent. Open the guide again from **Help** › **Setup guide**.
2. Choose **Create a vault**, **Open a folder**, or **Set up later**. Opening an existing
   folder registers it read-only for VIKI saves.
3. Select **New session** at the top of the left sidebar, or press `Alt`+`N`. Choose the
   agent beside the message box, type your message, and press `Enter`.
4. On a **Waiting for approval** card, review the request before choosing **Allow once**
   or **Deny**. To inspect tool activity, expand a tool group in the conversation.

## Things to try

Not sure what to ask? Start with one of these, in your own words:

- "Give me a short tour of this vault: its main folders and what they hold."
- "Find the decision we made about retries. Why did we choose it, and which notes explain it?"
- "We decided to release on Tuesdays, because support is short-staffed on Mondays. Record it so nobody has to ask again."
- "Draft a note about today's meeting, and show it to me before you save it."
- In a project: "Explain how this project is organized, then suggest one small improvement."
- "Plan how to tidy up my notes folder, and wait for my go-ahead before changing anything."
- In a project, with Claude Code and Codex set up, ask a Claude Code chat: "Have Codex check my change."

## Common questions

### Am I talking to a person?
You are talking to the AI model you selected for your chat.

### Which service receives my messages?
The selected agent sends your messages to its provider. A Claude Code chat with a custom
model connection uses the endpoint you set up in VIKI Agent.

### Do I need an API key?
You can use a Claude plan, a ChatGPT sign-in or a GitHub account with Copilot access. Claude Code also uses an
API key or cloud provider you configured in Claude Code. To use a custom model connection
through VIKI Agent, open **Providers** and enter the endpoint and any key it requires.

### What if I am not ready to set up a vault?
Choose **Set up later**. You can keep chatting and pick a vault another time.

### Where are my Bots?
Bots need an active vault. **Start with VIKI (recommended)** adds the team when you create the vault. The Bots appear in the **Bots** section of the left sidebar when the vault opens.

### Is anything VIKI Agent does sandboxed?
GitHub Copilot starts in **Ask**. Its permission cards do not sandbox commands. Claude Code uses its own permissions and hooks. Ordinary Codex chats and Codex Bot chats
default to **Full access** even in protected and read-only vaults. They can use files and
the network with your account’s permissions. VIKI Agent checks Bot commands and file
changes in **Full access** and **Ask for approval**. **Approve for me** turns off those
Bot checks. To sandbox an ordinary chat, choose
**Ask for approval** or **Approve for me** in the chat header or under **Settings** › **Chat** ›
**Codex permissions**. Codex workers always start in a sandbox. Choose who reviews their
requests under **Settings** › **Chat** › **Worker chats**.

### Where do my chats go?
Chat history stays on this computer. VIKI Agent keeps a local record of Copilot chats.
Reopen the chat from the sidebar to resume it with its agent.
