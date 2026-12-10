/** Each coding agent's own site icon, by the agent's id in the server's roster
 * (`src/viki_agent/code/terminal_roster.py`). The files live in `public/logos/agents/`, exactly as
 * each vendor's site serves them; `docs/agent-logos.md` records where each one came from. `dark` is
 * the file a vendor ships for dark pages, where it ships one; every other file reads on both themes
 * (some SVGs switch by the page's own color scheme). An id missing here gets a letter tile. */
export interface AgentIconFiles {
  light: string;
  dark?: string;
}

export const AGENT_ICON_DIR = "/logos/agents/";

export const AGENT_ICONS: Readonly<Record<string, AgentIconFiles>> = {
  claude: { light: "claude.svg" },
  codex: { light: "codex.svg" },
  gemini: { light: "gemini.png" },
  opencode: { light: "opencode.png" },
  copilot: { light: "copilot.svg", dark: "copilot-dark.svg" },
  cursor: { light: "cursor.svg", dark: "cursor-dark.svg" },
  aider: { light: "aider.png" },
  goose: { light: "goose.png" },
  amp: { light: "amp.svg" },
  qwen: { light: "qwen.png" },
  kimi: { light: "kimi.png" },
  crush: { light: "crush.png" },
  cline: { light: "cline.svg", dark: "cline-dark.svg" },
  auggie: { light: "auggie.svg" },
  droid: { light: "droid.svg" },
  hermes: { light: "hermes.png" },
  vibe: { light: "vibe.png" },
  kilo: { light: "kilo.svg" },
  codebuff: { light: "codebuff.png" },
};

/** The roster's plain-shell id (`terminal_roster.SHELL_ID`): drawn with the terminal glyph. */
export const SHELL_ID = "shell";

/** The icon files for `agent`, or null for the shell and for an id with no icon. Own keys only:
 * an agent id such as "constructor" must not read Object.prototype. */
export function agentIconFiles(agent: string): AgentIconFiles | null {
  return Object.hasOwn(AGENT_ICONS, agent) ? (AGENT_ICONS[agent] ?? null) : null;
}
