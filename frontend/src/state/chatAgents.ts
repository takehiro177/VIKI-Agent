import { useState } from "react";
import type { SessionRootJson } from "../clients/code/rootsApi";
import type { Key } from "../i18n";
import { t } from "../i18n/t";
import type { AgentProvider, CodexModelOption, SessionRow } from "../protocol";
import type { RootsSnapshot } from "./sessionRoots";
import type { SessionView } from "./view";

export type ChatAgent = AgentProvider;

export const agentLabel = (agent: ChatAgent): string => t(`chat.agent.${agent}`);

interface ChatMode {
  reach: "read" | "ask" | "edits" | "auto" | "full";
  name: Key;
  detail: Key;
  botDetail: Key | null;
}

/** One agent's row of the table below. */
export interface AgentRow {
  setupUrl: string;
  npm: boolean;
  ownAccount: boolean;
  planUsage: boolean;
  otherDeclines: boolean;
  appTools: boolean;
  worker: boolean;
  reader: boolean;
  defaults: { mode: string; model: string; effort: string; unchecked: string | null };
  images: boolean;
  instructions: readonly string[];
  transcriptSearch: boolean;
  connectedModels: boolean;
  fork: boolean;
  profiles: boolean;
  botMode: string | null;
  detailedContext: boolean;
  mcp: "folder" | "profile";
  /** Whether a running chat reports its MCP servers, tools and skills to the window. */
  listsServers: boolean;
  modes: Record<string, ChatMode>;
  modeUnset: string | null;
  modeUnread: string | null;
  modeRestarts: boolean;
  steersByTurn: boolean;
  skills: "commands" | "text";
  /** Whether the skill list can be read before the agent runs. */
  skillsBeforeStart: boolean;
  /** Whether VIKI Agent keeps the chat's record itself, not the agent. */
  appRecord: boolean;
  /** How long the window waits to hear whether it is signed in: a little longer than the server. */
  statusSeconds: number;
  notes: boolean;
  replyTimes: boolean;
}

/** Every ordinary chat agent must declare its setup facts and supported composer features. */
export const CHAT_CAPABILITIES = {
  claude: {
    instructions: ["CLAUDE.md", "CLAUDE.local.md"],
    setupUrl: "https://code.claude.com/docs/en/setup",
    npm: true,
    ownAccount: false,
    otherDeclines: true,
    planUsage: true,
    appTools: true,
    worker: true,
    reader: true,
    defaults: {
      mode: "chat.default_mode",
      model: "chat.default_model",
      effort: "chat.default_effort",
      unchecked: null,
    },
    images: true,
    transcriptSearch: true,
    connectedModels: true,
    fork: true,
    profiles: true,
    botMode: null,
    detailedContext: true,
    mcp: "folder",
    listsServers: true,
    modes: {
      default: {
        reach: "ask",
        name: "settings.value.chat_default_mode.manual",
        detail: "settings.mode.manual.desc",
        botDetail: null,
      },
      acceptEdits: {
        reach: "edits",
        name: "settings.value.chat_default_mode.acceptEdits",
        detail: "settings.mode.accept_edits.desc",
        botDetail: null,
      },
      auto: {
        reach: "auto",
        name: "settings.value.chat_default_mode.auto",
        detail: "settings.mode.auto.desc",
        botDetail: null,
      },
      plan: {
        reach: "read",
        name: "settings.value.chat_default_mode.plan",
        detail: "settings.mode.plan.desc",
        botDetail: null,
      },
    },
    modeUnset: null,
    modeUnread: null,
    modeRestarts: false,
    steersByTurn: false,
    skills: "commands",
    skillsBeforeStart: true,
    appRecord: false,
    statusSeconds: 15,
    notes: true,
    replyTimes: false,
  },
  codex: {
    instructions: ["AGENTS.md", "AGENTS.override.md"],
    setupUrl: "https://developers.openai.com/codex/cli",
    npm: true,
    ownAccount: true,
    otherDeclines: false,
    planUsage: true,
    appTools: true,
    worker: true,
    reader: true,
    defaults: {
      mode: "chat.codex_mode",
      model: "chat.codex_model",
      effort: "chat.codex_effort",
      unchecked: null,
    },
    images: false,
    transcriptSearch: false,
    connectedModels: false,
    fork: false,
    profiles: false,
    botMode: "full_access",
    detailedContext: false,
    mcp: "profile",
    listsServers: true,
    modes: {
      ask: {
        reach: "ask",
        name: "settings.value.chat_codex_mode.ask",
        detail: "codex.mode.ask",
        botDetail: "codex.mode.bot.ask",
      },
      auto_review: {
        reach: "auto",
        name: "settings.value.chat_codex_mode.auto_review",
        detail: "codex.mode.auto_review",
        botDetail: "codex.mode.bot.auto_review",
      },
      full_access: {
        reach: "full",
        name: "settings.value.chat_codex_mode.full_access",
        detail: "codex.mode.full_access",
        botDetail: "codex.mode.bot.full_access",
      },
    },
    modeUnset: "full_access",
    modeUnread: "ask",
    modeRestarts: true,
    steersByTurn: true,
    skills: "text",
    skillsBeforeStart: true,
    appRecord: false,
    statusSeconds: 30,
    notes: false,
    replyTimes: true,
  },
  copilot: {
    instructions: ["AGENTS.md", ".github/copilot-instructions.md"],
    setupUrl:
      "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
    npm: true,
    ownAccount: true,
    otherDeclines: false,
    planUsage: false,
    appTools: false,
    worker: false,
    reader: false,
    defaults: {
      mode: "chat.copilot_mode",
      model: "chat.copilot_model",
      effort: "chat.copilot_effort",
      unchecked: "chat.copilot_unchecked",
    },
    images: true,
    transcriptSearch: false,
    connectedModels: false,
    fork: false,
    profiles: false,
    botMode: null,
    detailedContext: false,
    mcp: "profile",
    listsServers: false,
    modes: {
      ask: {
        reach: "ask",
        name: "settings.value.chat_copilot_mode.ask",
        detail: "copilot.mode.ask",
        botDetail: null,
      },
      accept_edits: {
        reach: "edits",
        name: "settings.value.chat_copilot_mode.accept_edits",
        detail: "copilot.mode.accept_edits",
        botDetail: null,
      },
      auto: {
        reach: "auto",
        name: "settings.value.chat_copilot_mode.auto",
        detail: "copilot.mode.auto",
        botDetail: null,
      },
      full_access: {
        reach: "full",
        name: "settings.value.chat_copilot_mode.full_access",
        detail: "copilot.mode.full_access",
        botDetail: null,
      },
    },
    modeUnset: "ask",
    modeUnread: "ask",
    modeRestarts: true,
    steersByTurn: true,
    skills: "commands",
    skillsBeforeStart: false,
    appRecord: true,
    statusSeconds: 95,
    notes: false,
    replyTimes: true,
  },
} as const satisfies {
  // Only Claude Code signs in without an account of its own.
  [A in ChatAgent]: AgentRow & { ownAccount: A extends "claude" ? false : true };
};
export const CHAT_AGENTS = Object.keys(CHAT_CAPABILITIES) as ChatAgent[];

export type AgentMode = {
  [A in ChatAgent]: keyof (typeof CHAT_CAPABILITIES)[A]["modes"];
}[ChatAgent];

export function agentModes(agent: ChatAgent): [AgentMode, ChatMode][] {
  return Object.entries(CHAT_CAPABILITIES[agent].modes) as [AgentMode, ChatMode][];
}

export function viewAgent(view: Pick<SessionView, "provider" | "info">): ChatAgent {
  return view.provider ?? view.info?.provider ?? "claude";
}

export type AccountAgent = {
  [A in ChatAgent]: (typeof CHAT_CAPABILITIES)[A]["ownAccount"] extends true ? A : never;
}[ChatAgent];

export function hasOwnAccount(agent: ChatAgent | undefined): agent is AccountAgent {
  return agent !== undefined && CHAT_CAPABILITIES[agent].ownAccount;
}

export const ACCOUNT_AGENTS = CHAT_AGENTS.filter(hasOwnAccount);

export function isChatAgent(value: unknown): value is ChatAgent {
  return CHAT_AGENTS.some((agent) => agent === value);
}

export function runsProfile(runtime: string): boolean {
  return isChatAgent(runtime) && CHAT_CAPABILITIES[runtime].profiles;
}

export function agentModelDefault(runtime: string): string {
  return isChatAgent(runtime) && hasOwnAccount(runtime)
    ? t(`chat.agent.bot.default.${runtime}`)
    : t("profiles.model.claudeDefault");
}

export function defaultMode(agent: ChatAgent, saved: unknown): string {
  const { modes, modeUnset, modeUnread } = CHAT_CAPABILITIES[agent];
  const first = Object.keys(modes)[0] ?? "";
  if (saved === undefined) return modeUnset ?? first;
  if (typeof saved === "string" && (modeUnread === null || Object.hasOwn(modes, saved)))
    return saved;
  return modeUnread ?? first;
}

export function defaultChatAgent(value: unknown): ChatAgent {
  return isChatAgent(value) ? value : "claude";
}

export function sessionAgent(
  sessionId: string,
  view: SessionView | undefined,
  sessions: readonly SessionRow[],
): ChatAgent {
  return (
    view?.provider ??
    view?.info?.provider ??
    sessions.find((row) => row.session_id === sessionId)?.provider ??
    "claude"
  );
}

interface AgentPick {
  model: string | null;
  effort?: string;
}

/** These choices only belong to editors that have yet to open a chat. */
export function useAgentDrafts(
  defaultAgent: ChatAgent,
  settings?: Readonly<Record<string, unknown>>,
) {
  const [choices, setChoices] = useState<ReadonlyMap<string, ChatAgent>>(() => new Map());
  const [picks, setPicks] = useState<ReadonlyMap<string, Partial<Record<AccountAgent, AgentPick>>>>(
    () => new Map(),
  );
  // Switching agents can restore that agent's own draft choice, never the other's.
  const [modes, setModes] = useState<ReadonlyMap<string, Partial<Record<ChatAgent, string>>>>(
    () => new Map(),
  );

  function defaults(agent: AccountAgent): AgentPick {
    const keys = CHAT_CAPABILITIES[agent].defaults;
    const model = settings?.[keys.model];
    const effort = settings?.[keys.effort];
    return {
      model: typeof model === "string" ? model : null,
      ...(typeof effort === "string" ? { effort } : {}),
    };
  }

  function updatePick(key: string, agent: AccountAgent, update: (pick: AgentPick) => AgentPick) {
    setPicks((current) => {
      const held = current.get(key);
      const pick = update(held?.[agent] ?? defaults(agent));
      return new Map(current).set(key, { ...held, [agent]: pick });
    });
  }

  function shownMode(key: string, agent: ChatAgent) {
    return (
      modes.get(key)?.[agent] ??
      defaultMode(agent, settings?.[CHAT_CAPABILITIES[agent].defaults.mode])
    );
  }

  return {
    choices,
    holds(key: string) {
      return choices.has(key) || picks.has(key) || modes.has(key);
    },
    pick(key: string, agent: AccountAgent) {
      return picks.get(key)?.[agent] ?? defaults(agent);
    },
    shownMode,
    requestedMode(key: string, agent: ChatAgent) {
      const picked = modes.get(key)?.[agent];
      if (picked !== undefined) return picked;
      if (CHAT_CAPABILITIES[agent].modeUnset === null) return undefined;
      // A default changed in another window must not turn a sandboxed draft into a
      // Full access send. Only request Full access explicitly when the user picked it.
      const shown = shownMode(key, agent);
      return agentModes(agent).find(([id, mode]) => id === shown && mode.reach !== "full")?.[0];
    },
    agent(key: string): ChatAgent {
      return choices.get(key) ?? defaultAgent;
    },
    choose(key: string, agent: ChatAgent): void {
      setChoices((current) => new Map(current).set(key, agent));
      if (hasOwnAccount(agent)) updatePick(key, agent, (pick) => pick);
    },
    model(
      key: string,
      agent: AccountAgent,
      model: string | null,
      efforts: readonly string[],
    ): void {
      updatePick(key, agent, ({ effort }) => ({
        model,
        ...(effort && efforts.includes(effort) ? { effort } : {}),
      }));
    },
    mode(key: string, agent: ChatAgent, mode: string): void {
      setModes((current) => new Map(current).set(key, { ...current.get(key), [agent]: mode }));
    },
    effort(key: string, agent: AccountAgent, effort: string): void {
      updatePick(key, agent, (draft) => ({ ...draft, effort }));
    },
    forget(key: string): void {
      function withoutKey<T>(current: ReadonlyMap<string, T>) {
        if (!current.has(key)) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      }
      setPicks(withoutKey);
      setChoices(withoutKey);
      setModes(withoutKey);
    },
  };
}

export function codexModelOption(models: readonly CodexModelOption[], model: string | null) {
  return models.find((option) => (model ? option.value === model : option.is_default));
}

export function accountChoices(
  view: SessionView | undefined,
  draft: AgentPick | undefined,
  catalog: readonly CodexModelOption[],
) {
  const models = view?.info?.models.filter((model) => "reasoning_efforts" in model) ?? catalog;
  const model = view?.info?.model ?? view?.savedModel ?? draft?.model ?? "";
  const option = codexModelOption(models, model);
  const efforts = option?.reasoning_efforts ?? [];
  const defaultEffort = option?.default_reasoning_effort ?? null;
  const saved = view?.info?.effort ?? view?.savedEffort ?? draft?.effort;
  return {
    models,
    model,
    efforts,
    defaultEffort,
    effort: saved && efforts.includes(saved) ? saved : (defaultEffort ?? ""),
  };
}

export type ContinuationPlace =
  | { kind: "vault" }
  | { kind: "project"; root: SessionRootJson }
  | { kind: "unavailable" }
  /** The chat was handed its work and stays with its agent. */
  | { kind: "handed" };

/** Keep the source's entire folder selection. The server rechecks it on send. */
export function continuationPlace(
  view: SessionView,
  roots: RootsSnapshot,
  rootsTracked: boolean,
): ContinuationPlace {
  const root = roots.roots.get(view.sessionId);

  if (root) return { kind: "project", root };
  if (rootsTracked && !roots.rootsComplete) return { kind: "unavailable" };

  return { kind: "vault" };
}
