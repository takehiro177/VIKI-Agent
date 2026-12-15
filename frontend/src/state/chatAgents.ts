import { useState } from "react";
import type { SessionRootJson } from "../clients/code/rootsApi";
import type { CodexModelOption, SessionRow } from "../protocol";
import type { RootsSnapshot } from "./sessionRoots";
import type { SessionView } from "./view";

export type ChatAgent = NonNullable<SessionRow["provider"]>;
export const CHAT_AGENTS = ["claude", "codex"] as const satisfies readonly ChatAgent[];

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

export function otherAgent(agent: ChatAgent): ChatAgent {
  return agent === "codex" ? "claude" : "codex";
}

interface CodexDraft {
  model: string | null;
  effort?: string;
}

/** These choices only belong to editors that have yet to open a chat. */
export function useAgentDrafts() {
  const [codex, setCodex] = useState<ReadonlyMap<string, CodexDraft>>(() => new Map());

  // Only an explicit mode follows a draft across agents. Model and effort belong to Codex.
  const [modes, setModes] = useState<ReadonlyMap<string, string>>(() => new Map());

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
    modes,
    agent(key: string): ChatAgent {
      return codex.has(key) ? "codex" : "claude";
    },
    choose(key: string, agent: ChatAgent): void {
      if (agent === "claude") forgetModel(key);
      else
        setCodex((current) =>
          current.has(key) ? current : new Map(current).set(key, { model: null }),
        );
    },
    model(key: string, model: string | null, efforts: readonly string[]): void {
      setCodex((current) => {
        const draft = current.get(key);
        if (!draft) return current;
        return new Map(current).set(key, {
          model,
          ...(draft.effort && efforts.includes(draft.effort) ? { effort: draft.effort } : {}),
        });
      });
    },
    mode(key: string, mode: string): void {
      setModes((current) => new Map(current).set(key, mode));
    },
    effort(key: string, effort: string): void {
      setCodex((current) => {
        const draft = current.get(key);
        return draft ? new Map(current).set(key, { ...draft, effort }) : current;
      });
    },
    forget(key: string): void {
      forgetModel(key);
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
  | { kind: "unavailable" };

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
