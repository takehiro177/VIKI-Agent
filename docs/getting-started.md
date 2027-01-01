# Getting started

VIKI Agent is the Decision Engine for an autonomous software factory. Install it, connect a model
and open or create the vault your organization shares. The [guide](index.html) gives an
illustrated overview; these manuals have the full steps.

## What you need

- **Operating system:** Windows 11, macOS on Apple silicon, or desktop Linux on x86_64 or aarch64
  with glibc 2.28 or later. macOS also needs `git`, which Xcode Command Line Tools provide
  (`xcode-select --install`). Linux also needs X11 or Wayland, `xdg-open`, `git`, and a Secret
  Service available through `secret-tool` (package `libsecret-tools`). The `.deb` package
  declares `libsecret-tools`, `git` and `zenity | kdialog`, the folder picker's dialog, as
  dependencies.
- **Vault folder:** keep a vault in a folder that is not cloud-synced. On Windows, VIKI Agent
  refuses the OneDrive folders that the `OneDrive`, `OneDriveConsumer` and `OneDriveCommercial`
  environment variables name. On macOS, it refuses `~/Library/Mobile Documents` (iCloud Drive)
  and `~/Library/CloudStorage` (the cloud providers' folders) as cloud-synced, and the rest of
  `~/Library` as a system folder. On Linux, it refuses no folder for being cloud-synced.
- **Python:** Python 3.14 or newer and `uv`.
- **Node.js:** Node.js 24 with `npm` to build the interface.
- **Browser window:** Microsoft Edge on Windows by default. On macOS, discovery checks Edge,
  Chrome and Chromium. On Linux, install a non-confined Edge, Chrome or Chromium executable;
  snap and Flatpak launchers are skipped. See [Configuration](configuration.md) to select an
  explicit executable.
- **VIKI Agent's own window:** needs no installed browser.
- **Claude Code.** A source checkout runs the copy of Claude Code that `uv sync` installs with
  the Claude Agent SDK. The compiled app and installer builds run your own Claude Code, installed
  with Anthropic's installer. On Windows: `irm https://claude.ai/install.ps1 | iex`. On macOS or
  Linux: `curl -fsSL https://claude.ai/install.sh | bash`. See
  [Anthropic's setup guide](https://code.claude.com/docs/en/setup).
- **Codex.** Install Codex CLI 0.166.0 or later for Codex chats. See the
  [Codex CLI setup guide](https://developers.openai.com/codex/cli).
- **GitHub Copilot.** Install [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli)
  1.0.127 or later. On Windows, run `winget install GitHub.Copilot`. On macOS or Linux, run
  `curl -fsSL https://gh.io/copilot-install | bash`. With npm, use `npm install -g @github/copilot`.
  If your organization provides Copilot, it must allow Copilot CLI.
- **GitHub CLI (`gh`)** is optional for chat. Sign in to read a project's GitHub issues and
  pull requests, or to let VIKI Agent push and merge proven code. Without it, you can choose
  **Push, then open on GitHub** for an unpublished branch.

Choose the agent you want to use for a chat. Claude Code and Codex have separate sign-ins. Set up
both to let a chat [hand work to the other agent](using-the-app.md#hand-work-to-another-agent).
The one you pick in the setup guide also starts your later chats, until you change it in **Settings**.
You can [choose Codex for a Bot](bots.md#choose-an-agent-for-a-bot) for new chats.
Codex Bots start with **Full access** and can change files and use the network without asking.
VIKI Agent [checks their commands and file changes](security.md#codex-bot-permissions) first.
Routines and automatic card runs use Claude Code. A card sent to a Bot chat uses that chat's agent.

## What works on each platform

The app's own actions differ by platform and by the filesystem a vault or project sits on.

| Capability | Windows 11 | macOS and Linux |
|---|---|---|
| Chat, note browsing and search | Yes. Readiness and setup limits apply. | Yes. Readiness and setup limits apply. |
| App code editing, worktrees, commit, integrate and push | Yes, on NTFS, under trust checks. | Partly: APFS (macOS); ext4, XFS, Btrfs or tmpfs (Linux). Other filesystems refuse. |
| Checks and terminal | Yes, under trust and feature checks. Includes Decision's **Run my saved checks**. | Yes, under trust and feature checks. Starting a terminal on Linux needs xdg-terminal-exec or x-terminal-emulator. |
| Previews | Yes, under trust and feature checks. | No. |
| Create a vault in a new or empty folder | Yes. | Yes. |
| App save, rename, move, archive, delete and recovery restore in an ordinary vault the app created | Yes, on NTFS. | APFS on macOS and ext4, XFS, Btrfs or tmpfs on Linux. Other filesystems stay read-only. |
| App writes to a protected vault or an agent's home (`~/.claude`, `~/.codex` or `~/.copilot`) | Refused by design. | Refused by design. |
| Notes backup copy | Partly: under backup checks; ordinary vaults need NTFS. | Partly: under backup checks on supported local filesystems. Protected or read-only sources use a separate path. |
| Restore a verified backup into a new read-only folder | Yes, under restore policy and path checks. | Yes, under restore policy and path checks. |
| Sign in to Claude Code from the app | Yes, in a separate PowerShell login console. | Yes, in a login console in your system terminal. Linux needs a supported terminal launcher, or log in with the CLI yourself. |

These limits cover the app's own actions. Claude Code follows its own permissions and hooks, and
Codex follows the chat's [Codex permissions](using-the-app.md#choose-codex-permissions).
Copilot starts in [Ask](using-the-app.md#choose-github-copilot-permissions).
[Known issues](known-issues.md) lists more limits.

## Install the released app

Skip the source build below and install a prebuilt release instead. The repository's README
links each installer under **Download**:

- **Windows:** run the downloaded setup. It adds Start menu and desktop shortcuts.
- **macOS:** drag VIKI Agent to Applications.
- **Linux:** `sudo apt install ./viki-agent-linux-amd64.deb`, then open VIKI Agent from the app
  menu.

These builds are unsigned. See
[Known issues](known-issues.md#viki-agents-own-window-and-installers) for the steps Windows and
macOS ask for on first open.

### Check an installer

Download the checksum file for your system from the same release. Run the command in the
folder that holds both files.

- On Windows, run `Get-FileHash .\viki-agent-windows-x64-setup.exe` in PowerShell and compare
  the hash with the one in `SHA256SUMS-windows.txt`.
- On macOS, the checksum file lists both the disk image and the ZIP archive. To check just the
  disk image, run `grep -F viki-agent-macos-arm64.dmg SHA256SUMS-macos.txt | shasum -a 256 -c -`.
  To check the archive, replace `.dmg` with `.zip`.
- On Linux, run `sha256sum -c SHA256SUMS-linux.txt`.

### Update the released app

The installed app asks GitHub whether a newer release exists a minute after it starts and every
6 hours, while **Settings › Diagnostics and About**'s **Check for updates automatically** is on,
and whenever you choose that page's **Check now**. A ready update shows a notice: choose
**Download** to open the releases page in your browser, quit VIKI Agent, then run the new
installer. Your settings and chats are kept. On Windows, the installer's uninstall step does not
delete the app data folder (`deleteAppDataOnUninstall` is off).

## Install and start

Clone VIKI Agent's GitHub repository (the [guide](index.html#start) links to it), then run
these commands from its root on Windows, macOS, or Linux:

```sh
uv sync
npm --prefix frontend ci
npm --prefix frontend run build
uv run viki-agent
```

### First launch

VIKI Agent shows **Loading** while it opens your folders and restores your chats.
The app opens as soon as it's ready, even if the animation is still playing.
If **Show app** appears after 10 seconds, select it to use the parts that are ready
while the rest load. If VIKI Agent can't open, select **Reload window** to try again.

The first launch opens the setup guide on **Set up VIKI Agent**. Choose your agent
in the guide. You can also sign in from **Settings › Providers**.

- For **Claude Code**, select **Sign in** for your Claude plan if prompted. The app also uses
  an API key or cloud provider you configured in Claude Code. To use a model you connected
  through VIKI, open **Magpie routing and providers** or **Direct connections** and select **Use for new chats** on that connection. See
  [Using your own model](using-the-app.md#using-your-own-model).
- For **Codex**, follow **Install Codex CLI** and **Sign in to Codex**. Select **Sign in with
  ChatGPT** and finish in your browser. Select **Check Codex** to refresh the status. The
  Codex card in **Settings › Providers** shows **Ready** when the CLI and sign-in are ready.
  This sign-in is separate from Codex in your terminal.
- For **GitHub Copilot**, select **Sign in with GitHub**. Copilot opens your browser.
  Finish there or select **Cancel sign-in** in VIKI Agent. Select **Check GitHub Copilot**
  to refresh the status. Copilot may already be signed in through
  [your terminal or the GitHub CLI](security.md#github-copilot-sign-in-and-project-files).

A vault is a Markdown folder of what your organization knows, what it decided and why. Choose
**Create a vault**, **Open a folder** or **Set up later**. Opening a folder registers it read-only
for VIKI saves. If that folder already has its own Claude Code instructions, hooks,
settings or Git repository, review those before you confirm it. With **Set up later**, you can
chat without a vault. A new vault selection takes effect after you restart VIKI Agent. To work
on code, open **Projects**, choose **Add project…** and trust the folder on its **Settings** tab.
To return to the guide, use **Help › Setup guide**.

If your organization already keeps its vault in a private Git repository, clone it to a
local folder and choose **Open a folder**. Select the root of your clone. See
[Share a vault through Git](using-the-app.md#share-a-vault-through-git) for how to
contribute notes and coordinate Bot runs.

A new vault can start from either of these:

- **Start with VIKI (recommended):** adds folders, note templates, a place for
  [decisions](using-the-app.md#keep-a-decision), empty memory, Kanban, agents and skills.
- **Blank folder:** holds only a welcome note, and `.viki/vault.json` too if you tick
  **Write portable metadata**.

Open **New session**, choose your agent beside the message box, then send a
message. For model selection, switching agents and reviewing changes, see
[Chat and approve work](using-the-app.md#chat-and-approve-work).

### Stop and update

Closing the last app window gives running chats up to 300 seconds to finish. Waiting permission
requests are denied while no window is open.

Installed from a release instead of a source checkout? See
[Update the released app](#update-the-released-app) above; the steps below are for a source
checkout.

To update:

1. Stop running work first.
2. Wait for the app process to exit before you update the checkout or run `uv sync` or other
   upgrades.
   - **Windows:** confirm in Task Manager that the VIKI Agent process you launched has exited.
   - **macOS:** quit the browser if it remains open.
   - **Linux:** wait until the command you started VIKI Agent with, such as
     `uv run viki-agent`, returns to the prompt.
3. Back up VIKI Agent's [app data folder](configuration.md#app-data-location). An older version
   refuses to open app data that a newer version has updated.
4. Update the checkout, for example with `git pull`.
5. Repeat the install and start commands.

## VIKI Agent's own window

VIKI Agent can also open in its own window, on any desktop, with no Edge, Chrome or Chromium
installed. After the install steps above (`uv sync` and the built frontend are still needed),
run:

```sh
npm --prefix desktop ci
npm --prefix desktop start
```

- **First start:** downloads Electron from GitHub and checks it against the SHA-256 sums its npm
  package lists.
- **Closing the last window:** follows the usual rules above.
- **Quitting the app:** stops running chats at once.

## Notes and voice

Note saving, the note actions, and keeping a chat image in the vault are supported on Windows,
macOS and Linux. This needs a supported drive: NTFS on Windows, APFS on macOS, or ext4, XFS, Btrfs
or tmpfs on Linux. On another drive, such as a network drive, the vault stays read-only. Project
file editing, worktrees, and commit, integrate and push work on the same drives.

### Voice

Voice is optional. **Hands-free** needs dictation and a system voice; it needs no GPU. Dictation's CPU model installs from **Settings › Chat** with **Install
dictation**, on Windows, macOS and Linux, needing no GPU and no checkout; see
[Dictation](using-the-app.md#dictation). This checkout's `scripts/voice_setup.py` remains the way
to install the GPU (CUDA) backend's files, and to list or check what is installed. To inspect
available offline speech models and backends, run:

```sh
uv run python scripts/voice_setup.py --list
```

- **Install:** run `uv run python scripts/voice_setup.py` to install the recommended model and
  backend for this machine, GPU included.
- **Check:** then run `uv run python scripts/voice_setup.py --check` to check existing
  installation folders for missing, resized or irregular files.

Setup downloads the selected files; voice processing runs locally. GPU voice setup may require a
compatible NVIDIA driver and the Microsoft Visual C++ runtime on Windows.

## Optional local wheel

After building the frontend, create a local wheel with:

```sh
uv run python scripts/build_product.py
```

The wheel includes the built interface, app icon and bundled third-party license notices. The
frontend configuration skips local `.env` files and custom client environment variables; app
settings come from the local server.

> [!IMPORTANT]
> Keep personal settings, credentials and vault copies out of product resource folders.

The build scripts check resources and filenames:

- **Extra resources:** rejected outside the bundled interface, welcome note and starter set.
- **Private filenames:** wheel members and compiled backends are checked for private filenames
  such as `.env`, database files, private keys, logs and source maps.
- **Refusals:** a refusal names the file without showing its contents.
- **Runtime files:** the bundled certifi CA certificates and contained framework links are
  checked separately so those runtime files can be included.

## Optional compiled app

After building the frontend, build a standalone folder app with Nuitka. First download and
verify the pinned Magpie files that the app ships:

```sh
uv run python scripts/prepare_magpie.py
```

Then compile. The script refuses an editable install and prints the command to use instead, so
run exactly:

```sh
UV_PROJECT_ENVIRONMENT=<folder outside the repo> uv run --no-editable --no-dev --group build python scripts/compile.py
```

In PowerShell, set the variable first:
`$env:UV_PROJECT_ENVIRONMENT = "<folder outside the repo>"`, then run the same `uv run` command.

This needs:

- **Windows:** MSVC (Visual Studio 2022 or later with the C++ tools).
- **macOS:** Xcode.
- **Linux:** gcc and patchelf.

The result is the folder `dist/compiled/viki-agent.dist/`. Start `viki-agent` (`viki-agent.exe`
on Windows) in that folder. It runs without Python, uv or Node. Install the CLI for the agent
you want to use.

The GPU (CUDA) backend's files, and `--check` (`scripts/voice_setup.py` above), still need a
checkout; CPU dictation installs from **Settings › Chat** instead. The compiled app's own folder
is not a checkout, and VIKI Agent refuses it as a vault or project.

## Optional installers

After building the compiled app above (`scripts/compile.py`, which also writes
`dist/compiled/viki-agent-licences.json`), build installers for Windows, macOS or Linux with
electron-builder. `npm run dist` needs `npm ci` in both `frontend/` (the install steps above) and
`desktop/`.

Build on the OS and architecture you intend to install on. The installer command refuses
cross-platform and cross-architecture targets; Linux builds use the host's x64 or arm64
architecture (`viki-agent-linux-amd64.deb` or `viki-agent-linux-arm64.deb`), and releases carry
the x64 one:

```sh
npm --prefix desktop ci
npm --prefix desktop run dist
```

The result lands in `dist/desktop/`:

- the installers
- `latest*.yml`, the update feed for that OS (`latest.yml` on Windows, `latest-mac.yml` on
  macOS, `latest-linux.yml` on Linux)
- `SHA256SUMS-<os>.txt`
- four software-bill-of-materials files: `sbom-python.cdx.json`, `sbom-frontend.cdx.json`,
  `sbom-desktop.cdx.json` and `sbom-magpie.cdx.json`
- `THIRD-PARTY-NOTICES-<os>.txt`

These builds are unsigned. [Known issues](known-issues.md) lists what Windows and macOS ask when
you open one.

To [check an installer](#check-an-installer) you built, run the command for your system in
`dist/desktop/` using the checksum file from that build.
