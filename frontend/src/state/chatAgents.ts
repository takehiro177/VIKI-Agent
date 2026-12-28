import { useState } from "react";
import type { SessionRootJson } from "../clients/code/rootsApi";
import { t } from "../i18n/t";
import type { AgentProvider, CodexModelOption, SessionRow } from "../protocol";
import type { RootsSnapshot } from "./sessionRoots";
import type { SessionView } from "./view";

export type ChatAgent = AgentProvider;
export const CODEX_MODES = ["ask", "auto_review", "full_access"] as const;
export type CodexMode = (typeof CODEX_MODES)[number];

export function defaultCodexMode(mode: unknown): CodexMode {
  if (mode === undefined) return "full_access";
  return CODEX_MODES.find((item) => item === mode) ?? "ask";
}

export const agentLabel = (agent: ChatAgent): string => t(`chat.agent.${agent}`);

/** Every ordinary chat agent must declare its setup facts and supported composer features. */
export const CHAT_CAPABILITIES = {
  claude: {
    setupUrl: "https://code.claude.com/docs/en/setup",
    ownAccount: false,
    defaults: {
      mode: "chat.default_mode",
      model: "chat.default_model",
      effort: "chat.default_effort",
    },
    images: true,
    transcriptSearch: true,
    connectedModels: true,
    fork: true,
    profiles: true,
    detailedContext: true,
    mcp: "folder",
  },
  codex: {
    setupUrl: "https://developers.openai.com/codex/cli",
    ownAccount: true,
    defaults: {
      mode: "chat.codex_mode",
      model: "chat.codex_model",
      effort: "chat.codex_effort",
    },
    images: false,
    transcriptSearch: false,
    connectedModels: false,
    fork: false,
    profiles: false,
    detailedContext: false,
    mcp: "profile",
  },
} as const satisfies Record<
  ChatAgent,
  {
    setupUrl: string;
    ownAccount: boolean;
    defaults: { mode: string; model: string; effort: string };
    images: boolean;
    transcriptSearch: boolean;
    connectedModels: boolean;
    fork: boolean;
    profiles: boolean;
    detailedContext: boolean;
    mcp: "folder" | "profile";
  }
>;
export const CHAT_AGENTS = Object.keys(CHAT_CAPABILITIES) as ChatAgent[];

export type AccountAgent = {
  [A in ChatAgent]: (typeof CHAT_CAPABILITIES)[A]["ownAccount"] extends true ? A : never;
}[ChatAgent];

export function hasOwnAccount(agent: ChatAgent): agent is AccountAgent {
  return CHAT_CAPABILITIES[agent].ownAccount;
}

export const ACCOUNT_AGENTS = CHAT_AGENTS.filter(hasOwnAccount);

export function isChatAgent(value: unknown): value is ChatAgent {
  return CHAT_AGENTS.some((agent) => agent === value);
}

/** The end of a branch per agent: a new agent fails the type check here, not as Claude Code. */
export function unreachableAgent(agent: never): never {
  throw new Error(`No branch for chat agent ${String(agent)}`);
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

interface CodexDraft {
  model: string | null;
  effort?: string;
}

/** These choices only belong to editors that have yet to open a chat. */
export function useAgentDrafts(
  defaultAgent: ChatAgent,
  settings?: Readonly<Record<string, unknown>>,
) {
  const model = settings?.["chat.codex_model"];
  const effort = settings?.["chat.codex_effort"];
  const defaults: CodexDraft = {
    model: typeof model === "string" ? model : null,
    ...(typeof effort === "string" ? { effort } : {}),
  };
  const codexMode = defaultCodexMode(settings?.["chat.codex_mode"]);
  const [choices, setChoices] = useState<ReadonlyMap<string, ChatAgent>>(() => new Map());
  const [codex, setCodex] = useState<ReadonlyMap<string, CodexDraft>>(() => new Map());

  // Switching agents can restore that agent's own draft choice, never the other's.
  const [modes, setModes] = useState<ReadonlyMap<string, Partial<Record<ChatAgent, string>>>>(
    () => new Map(),
  );

  function forgetModel(key: string): void {
    setCodex((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }

  return {
    codex,
    codexPick(key: string) {
      return codex.get(key) ?? defaults;
    },
    choices,
    modes,
    codexMode,
    requestedMode(key: string, agent: ChatAgent) {
      // A default changed in another window must not turn a sandboxed draft into a
      // Full access send. Only request Full access explicitly when the user picked it.
      return (
        modes.get(key)?.[agent] ??
        (agent === "codex" && codexMode !== "full_access" ? codexMode : undefined)
      );
    },
    agent(key: string): ChatAgent {
      return choices.get(key) ?? defaultAgent;
    },
    choose(key: string, agent: ChatAgent): void {
      setChoices((current) => new Map(current).set(key, agent));
      if (agent === "codex") {
        setCodex((current) => (current.has(key) ? current : new Map(current).set(key, defaults)));
      }
    },
    model(key: string, model: string | null, efforts: readonly string[]): void {
      setCodex((current) => {
        const draft = current.get(key) ?? defaults;
        return new Map(current).set(key, {
          model,
          ...(draft?.effort && efforts.includes(draft.effort) ? { effort: draft.effort } : {}),
        });
      });
    },
    mode(key: string, agent: ChatAgent, mode: string): void {
      setModes((current) => new Map(current).set(key, { ...current.get(key), [agent]: mode }));
    },
    effort(key: string, effort: string): void {
      setCodex((current) => {
        const draft = current.get(key) ?? defaults;
        return new Map(current).set(key, { ...draft, effort });
      });
    },
    forget(key: string): void {
      forgetModel(key);
      setChoices((current) => {
        if (!current.has(key)) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      });
      setModes((current) => {
        if (!current.has(key)) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      });
    },
  };
}

export function codexModelOption(models: readonly CodexModelOption[], model: string | null) {
  return models.find((option) => (model ? option.value === model : option.is_default));
}

export function codexChoices(
  view: SessionView | undefined,
  draft: CodexDraft | undefined,
  catalog: readonly CodexModelOption[],
) {
  const models = view?.info?.models.filter((model) => "reasoning_efforts" in model) ?? catalog;
  const model = view?.info?.model ?? view?.codexModel ?? draft?.model ?? "";
  const option = codexModelOption(models, model);
  const efforts = option?.reasoning_efforts ?? [];
  const defaultEffort = option?.default_reasoning_effort ?? null;
  const saved = view?.info?.effort ?? view?.codexEffort ?? draft?.effort;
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
