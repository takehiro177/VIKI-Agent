# Coding agent icons

VIKI Agent shows each coding agent's own site icon beside its name: in the terminal menu
beside **New session**, on the agent's terminal tab, in the live list, in search and in the
README's list of supported agents. Each icon comes from the agent maker's own site and is
used only to identify that agent. Product names, logos and icons are trademarks of their
respective owners; VIKI Agent is not affiliated with, endorsed by or sponsored by them.

The files are bundled; the app never loads an icon from the internet. The artwork, colors,
backgrounds and proportions are unchanged. Each SVG adds only a nonvisual accessible
`<title>`: removing each exact title gives back the downloaded bytes. Three agents ship a
second file for dark pages, and VIKI Agent shows it in its dark theme. An agent without an
icon here shows the first letter of its name in a small tile.

If you own one of these marks and want it removed, open an issue on the project's Issues
page; the agent then shows a letter tile.

The files are in `frontend/public/logos/agents/` in the source, and the build copies them
into the app's bundled `logos/agents/` folder (`src/viki_agent/resources/ui/logos/agents/`).
They were retrieved on 2026-12-09.

| Agent | File | What it is | Source |
| --- | --- | --- | --- |
| Claude Code | `claude.svg` | Claude's icon, as claude.com serves it. | [Original](https://claude.com/icon.svg) |
| Codex | `codex.svg` | OpenAI's icon from openai.com; it follows the page's color scheme. | [Original](https://openai.com/favicon.svg) |
| Gemini CLI | `gemini.png` | Gemini CLI's icon from its documentation site, geminicli.com. | [Original](https://geminicli.com/icon.png) |
| OpenCode | `opencode.png` | OpenCode's icon from opencode.ai. | [Original](https://opencode.ai/favicon-96x96-v3.png) |
| GitHub Copilot CLI | `copilot.svg` | GitHub's mark from github.com; GitHub retired a standalone Copilot logo in 2025. | [Original](https://github.githubassets.com/favicons/favicon.svg) |
| GitHub Copilot CLI | `copilot-dark.svg` | The same mark, for dark pages. | [Original](https://github.githubassets.com/favicons/favicon-dark.svg) |
| Cursor CLI | `cursor.svg` | Cursor's icon from cursor.com. | [Original](https://cursor.com/marketing-static/favicon-light.svg) |
| Cursor CLI | `cursor-dark.svg` | The same mark, for dark pages. | [Original](https://cursor.com/marketing-static/favicon.svg) |
| Aider | `aider.png` | Aider's icon from aider.chat. | [Original](https://aider.chat/assets/icons/favicon-32x32.png) |
| Goose | `goose.png` | Goose's icon from its documentation site, goose-docs.ai; served as favicon.ico, the file is a PNG. | [Original](https://goose-docs.ai/img/favicon.ico) |
| Amp | `amp.svg` | Amp's icon from ampcode.com. | [Original](https://ampcode.com/favicon.svg?v=2) |
| Qwen Code | `qwen.png` | Qwen Code's icon from its documentation site. | [Original](https://qwenlm.github.io/qwen-code-docs/favicon.png?v=2) |
| Kimi Code | `kimi.png` | Kimi's icon from kimi.com. | [Original](https://www.kimi.com/pwa-192.png) |
| Crush | `crush.png` | Charm's icon from charm.land; Crush is Charm's agent. | [Original](https://charm.land/touchicon_120w.cb99943f6c77d35b.png) |
| Cline | `cline.svg` | Cline's icon from cline.bot. | [Original](https://cline.bot/assets/branding/logos/cline-icon-dark.svg) |
| Cline | `cline-dark.svg` | The same mark, for dark pages. | [Original](https://cline.bot/assets/branding/logos/cline-icon-white.svg) |
| Auggie | `auggie.svg` | Augment Code's icon from augmentcode.com; it follows the page's color scheme. | [Original](https://www.augmentcode.com/favicon.svg) |
| Droid | `droid.svg` | Factory's icon from factory.ai, which now serves factory.com. | [Original](https://factory.com/favicon.svg) |
| Hermes Agent | `hermes.png` | Hermes Agent's icon from its site; the agent's address now serves hermesagent.com. | [Original](https://web-assets.nousresearch.com/marketing/90a5d382c7e796843b9dcf59518ec75c791d6ffc/assets/hermes-agent/icon.png) |
| Mistral Vibe | `vibe.png` | Mistral AI's icon from mistral.ai: the PNG image stored in its favicon.ico, taken out byte for byte, so its upstream hash is the .ico's. | [Original](https://mistral.ai/favicon.ico) |
| Kilo Code | `kilo.svg` | Kilo Code's icon from kilo.ai. | [Original](https://kilo.ai/favicon/favicon.svg?v=3) |
| Codebuff | `codebuff.png` | Codebuff's icon; codebuff.com now serves freebuff.com. | [Original](https://freebuff.com/favicon/apple-touch-icon.png?v=2026-11-15) |

| File | Upstream SHA-256 | Bundled SHA-256 |
| --- | --- | --- |
| `claude.svg` | `b150888bc7257af83e3b85d3c2be4294f88986026f8168f6c12fc1fde6697350` | `cf41e46c09e5559804b15e3cc2d9d72e67a7228967081d9c73abdd885ffeeb6f` |
| `codex.svg` | `ed615b8fd9703863918daae6106396a42926fd167abc1bcad4aca860ff0f7ba6` | `85e9917786d88e93f0e0ba517257b908901a9caadce8792bbf7620f7b0b932c6` |
| `gemini.png` | `351e9f5b1bf863d738cd7be4ed040a625a1419450ae7fc490143e4042b7c2438` | `351e9f5b1bf863d738cd7be4ed040a625a1419450ae7fc490143e4042b7c2438` |
| `opencode.png` | `aa34092540de60c889610edfa3c25316e215f12d88af29cfba530d09aee7265c` | `aa34092540de60c889610edfa3c25316e215f12d88af29cfba530d09aee7265c` |
| `copilot.svg` | `6a9577cd4f7fa6b75bde1025af85b944e9dd1388373b55ccba6e9f80ac2eae60` | `29bdac32a6a705471b1538eeb8be933b3d200b7d9720cc5c8dca23eb0bf39270` |
| `copilot-dark.svg` | `aaefddf5fb6fb27b69945bb1c3d4452fc06923d6f68396fac5f786c3a12487ac` | `f7fa57d84f4be5e5ea37e4cf2e2a1fece04662d1aa35ad914868f9e273ab2fbf` |
| `cursor.svg` | `78f169abca311d70e18ada789ccf1a55b4ca0306822f21a9ab0c2658ed88dbe0` | `af6ee136eaee84ab5294629fce97a457e8f33002ff03d731b147785b6b55a377` |
| `cursor-dark.svg` | `878309a7f82021e76cdf211188dd052fe6aaf2f435c24887a731d8a19582d260` | `51df7c1500c8cae6cbb05fab096cc0c92e3d0f43a1dc865f974d272df96054c5` |
| `aider.png` | `76df46f16497adaaf724c98db79a6e32058f84dc8de384a35d2a7d38f7437bbb` | `76df46f16497adaaf724c98db79a6e32058f84dc8de384a35d2a7d38f7437bbb` |
| `goose.png` | `902bebf8d1dddfaa1175e2c6a09dfe2c37c5c92f7b86b93ead83a789e43f09ff` | `902bebf8d1dddfaa1175e2c6a09dfe2c37c5c92f7b86b93ead83a789e43f09ff` |
| `amp.svg` | `480fa1640e709361fb73f0c85b3cb7e1d4a2c5a4ab9eecf9a1e3619d47c25a66` | `d7580b25a7ac45faaab1a7ec27c5d653a47b74495a4e8aa9d788e7aa4119039e` |
| `qwen.png` | `ad7aaf529ec001319a5fdd5481a147d1293355a8c6619e65036eb459c8291521` | `ad7aaf529ec001319a5fdd5481a147d1293355a8c6619e65036eb459c8291521` |
| `kimi.png` | `6c14f9c3062e953b3ed57ae3e19db931c1c1bba38d4d8d55550544f31d55e469` | `6c14f9c3062e953b3ed57ae3e19db931c1c1bba38d4d8d55550544f31d55e469` |
| `crush.png` | `ab70f9b15a5f3252aeaa506e2f2a884191824ab3620cba7835d9fb09ff70a2ad` | `ab70f9b15a5f3252aeaa506e2f2a884191824ab3620cba7835d9fb09ff70a2ad` |
| `cline.svg` | `a34dcb49437c420e107c986e1e63b721d64843e82238ba0c43786447c92e0589` | `fe5c97daf56361d5d89b4a0be3040992f993aed2c295459722a9bb9829028225` |
| `cline-dark.svg` | `b291fd6e5338ebedb248c340a549221de517acd3b0d17158b07f334173ccd2c6` | `60fc50c972b748fe659b562413d6b317531ffa6a16b92b2118588703fe2f8265` |
| `auggie.svg` | `5151bb83fc6ee1f848f183923f25ea92fc2125ec0e7495e2a55b47dc4fd10e81` | `c11125cb5fce15bf8c15022f576a2fa3e0768b6739bf9a4e5e63ab8071aaccfc` |
| `droid.svg` | `416ea4962d7b0b8be8bec7f7190c13c22d5f20fdcac401aa72886fd5c81d2fb2` | `a7ff371479637258f37d50bd10ef6af12f9bff2d19ef023acacd3fb30a1fc0d5` |
| `hermes.png` | `5fbced606189c9bfc2925a16f8903333041cabbf1f8699fe9fe9b3e24504048f` | `5fbced606189c9bfc2925a16f8903333041cabbf1f8699fe9fe9b3e24504048f` |
| `vibe.png` | `320ccbbf53158067d4c84637dbfe52de7616d3c181c91198fae75eb1bc5f0c71` | `d86c682405d9aec39e06078e3e793d9e8ecb6d10a1d0a2c64c4fea8c905f5ae6` |
| `kilo.svg` | `729bf088d9a114d567f133acf36f613cabd83662e4616afcea5ea403e87be8d2` | `8619229ae768c583ebbb7ff0de4ac9197a51706f4ee96fc39fcf2c28779ba8ae` |
| `codebuff.png` | `d6b764732e2d3fcba0a58d824d03e05e5d22620f6b880bdccc153cfc9f735213` | `d6b764732e2d3fcba0a58d824d03e05e5d22620f6b880bdccc153cfc9f735213` |
