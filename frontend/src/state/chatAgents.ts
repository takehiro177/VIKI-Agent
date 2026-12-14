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

  function forget(key: string): void {
    setCodex((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }

  return {
    codex,
    agent(key: string): ChatAgent {
      return codex.has(key) ? "codex" : "claude";
    },
    choose(key: string, agent: ChatAgent): void {
      if (agent === "claude") forget(key);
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
    effort(key: string, effort: string): void {
      setCodex((current) => {
        const draft = current.get(key);
        return draft ? new Map(current).set(key, { ...draft, effort }) : current;
      });
    },
    forget,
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
  | { kind: "multiple_folders" };

/** A continuation keeps its source folder. Codex can work in one registered project root. */
export function continuationPlace(
  view: SessionView,
  roots: RootsSnapshot,
  rootsTracked: boolean,
  vaultSharesProject = false,
): ContinuationPlace {
  const root = roots.roots.get(view.sessionId);
  if (
    view.info?.additional_folders?.length ||
    root?.additional_workspace_ids?.length ||
    root?.additional_worktree_ids?.length
  )
    return { kind: "multiple_folders" };
  if (root) return { kind: "project", root };
  if (rootsTracked && !roots.rootsComplete) return { kind: "unavailable" };
  if (vaultSharesProject) return { kind: "multiple_folders" };
  return { kind: "vault" };
}
