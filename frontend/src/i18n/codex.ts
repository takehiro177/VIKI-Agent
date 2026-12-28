import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "codex.mode.ask": "Work in the selected folders and ask you before going beyond the sandbox.",
    "codex.mode.bot.ask": "VIKI Agent checks each command and file change before asking you.",
    "codex.mode.bot.auto_review":
      "Codex reviews requests and may ask you to decide. VIKI Agent's Bot checks don't decide requests in this mode.",
    "codex.mode.bot.full_access":
      "Works without asking you. VIKI Agent checks commands and file changes and can refuse pushes or edits to protected files.",
    "codex.mode.auto_review":
      "Let Codex review requests for extra access and approve or deny them.",
    "codex.mode.full_access":
      "Use files, commands and the network with your account’s permissions, even outside the selected folders.",
    "codex.vault.draft": "Draft in vault",
  },
});
