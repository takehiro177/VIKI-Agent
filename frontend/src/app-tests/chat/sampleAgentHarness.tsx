/**
 * A sample agent, for tests only: its row and words stand in Codex's place, so whatever the
 * window shows for it comes from the table and the catalog.
 */
import { afterEach, beforeEach, expect } from "vitest";
import type { AccountStatus } from "../../clients/app/accountApi";
import { en, type Key } from "../../i18n";
import { type AgentRow, CHAT_CAPABILITIES } from "../../state/chatAgents";
import { settingsFixture } from "../../testShell";

const word = (key: string) => key as Key;

/** Words only the sample has. Each key names `codex`, the slot it stands in. */
const WORDS: Record<string, string> = {
  "settings.value.chat_codex_mode.ask": "Check with me",
  "settings.value.chat_codex_mode.careful": "Careful",
  "settings.value.chat_codex_mode.free": "No checks",
  "codex.mode.ask": "Sample asks you before it acts.",
  "codex.mode.careful": "Sample checks its own requests.",
  "codex.mode.free": "Sample acts without asking.",
};

const mode = (name: string, reach: "ask" | "auto" | "full") => ({
  reach,
  name: word(`settings.value.chat_codex_mode.${name}`),
  detail: word(`codex.mode.${name}`),
  botDetail: null,
});

/** Differs from Codex where the table allows it. The settings keys are those of the slot. */
export const SAMPLE_ROW = {
  setupUrl: "https://sample.invalid/setup",
  npm: false,
  ownAccount: true,
  otherDeclines: false,
  planUsage: false,
  appTools: false,
  worker: false,
  reader: false,
  defaults: {
    mode: "chat.codex_mode",
    model: "chat.codex_model",
    effort: "chat.codex_effort",
    unchecked: null,
  },
  images: true,
  instructions: ["SAMPLE.md"],
  transcriptSearch: false,
  connectedModels: false,
  fork: false,
  profiles: false,
  botMode: null,
  detailedContext: true,
  mcp: "folder",
  modes: {
    ask: mode("ask", "ask"),
    careful: mode("careful", "auto"),
    free: mode("free", "full"),
  },
  modeUnset: "ask",
  modeUnread: "ask",
  modeRestarts: true,
  steersByTurn: false,
  skills: "commands",
  listsServers: true,
  skillsBeforeStart: true,
  appRecord: false,
  statusSeconds: 30,
  notes: true,
  replyTimes: false,
} satisfies AgentRow;

export const SAMPLE_MODELS = [
  {
    value: "sample-large",
    label: "Sample Large",
    description: "",
    is_default: true,
    reasoning_efforts: ["quick", "deep"],
    default_reasoning_effort: "quick",
  },
  {
    value: "sample-small",
    label: "Sample Small",
    description: "",
    is_default: false,
    reasoning_efforts: ["quick"],
    default_reasoning_effort: "quick",
  },
];

export function sampleAccount(state: AccountStatus["state"] = "ready") {
  return {
    status: async (): Promise<AccountStatus> => ({
      state,
      models: state === "ready" ? SAMPLE_MODELS : [],
      login_pending: false,
    }),
    limits: async () => null,
    startLogin: async () => {},
    cancelLogin: async () => {},
  };
}

/** The server's settings for the slot: the sample's modes, none stored. */
export function sampleSettings(values: Record<string, unknown> = {}) {
  const settings = settingsFixture(values);
  const key = "chat.codex_mode";
  const spec = settings.keys[key];
  if (!spec) throw new Error(`no ${key} in the fixture`);
  return {
    ...settings,
    keys: {
      ...settings.keys,
      [key]: { ...spec, allowed: Object.keys(SAMPLE_ROW.modes), default: null },
    },
    effective: { ...settings.effective, [key]: values[key] ?? null },
  };
}

/** For each test of the file: the sample's row and words go in, and afterwards Codex's return. */
export function standInForCodex(): void {
  const row = { ...CHAT_CAPABILITIES.codex };
  const words = en as Record<string, string>;
  let catalog: Record<string, string>;
  beforeEach(() => {
    catalog = { ...words };
    for (const [key, text] of Object.entries(catalog))
      if (key.includes("codex")) words[key] = text.replaceAll("Codex", "Sample");
    Object.assign(words, WORDS);
    Object.assign(CHAT_CAPABILITIES.codex, SAMPLE_ROW);
  });
  afterEach(() => {
    Object.assign(CHAT_CAPABILITIES.codex, row);
    for (const key of Object.keys(words)) if (!(key in catalog)) delete words[key];
    Object.assign(words, catalog);
  });
}

/** Nothing on screen says Codex, except a shared sentence that also names Claude Code: such a
 * sentence lists the agents. */
export function expectNoCodex(): void {
  const labels = [...document.body.querySelectorAll("*")].flatMap((element) =>
    ["aria-label", "title", "placeholder", "alt"].map((name) => element.getAttribute(name) ?? ""),
  );
  let shown = [document.body.textContent, ...labels].join("\n");
  for (const text of Object.values(en))
    if (text.includes("Codex") && text.includes("Claude Code")) shown = shown.replaceAll(text, "");
  expect(shown).not.toMatch(/.{0,60}Codex.{0,60}/);
}
