import { en, type Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import type { AgentProvider } from "../../protocol";
import { agentLabel, isChatAgent } from "../../state/chatAgents";

export type HandoverState =
  | "starting"
  | "working"
  | "needs"
  | "finished"
  | "failed"
  | "limit"
  | "stopped"
  | "interrupted"
  | "refused";

export const STATE_WORD: Readonly<Record<HandoverState, string>> = {
  starting: t("handover.state.starting"),
  working: t("live_now.state.working"),
  needs: t("live_now.state.needs"),
  finished: t("handover.state.finished"),
  failed: t("live_now.state.failed"),
  limit: t("handover.state.limit"),
  stopped: t("chat_home.state.stopped"),
  interrupted: t("handover.state.interrupted"),
  refused: t("handover.state.refused"),
};

/** Why the app started nothing; "" for a code this window does not know. */
export function refusedLine(code: string, agent: string): string {
  const key = `handover.refused.${code}`;
  if (!Object.hasOwn(en, key)) return "";
  const name = isChatAgent(agent) ? agentLabel(agent) : agent;
  return tf(key as Key, { agent: name });
}

/** A folder's own name, from a path of any system. */
export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

export function isRunning(state: HandoverState): boolean {
  return state === "starting" || state === "working" || state === "needs";
}

/** "Waiting for Codex and Claude Code"; each agent is named once. */
export function waitingFor(agents: readonly AgentProvider[]): string {
  const names = [...new Set(agents.map(agentLabel))];
  const last = names.pop();
  if (last === undefined) return t("handover.waiting.unnamed");
  const all = names.length === 0 ? last : tf("handover.and", { first: names.join(", "), last });
  return tf("handover.waiting", { agents: all });
}

const two = (n: number) => String(n).padStart(2, "0");

/** `2:10` while it runs, `4 min` after; "" while a time it needs is unknown. */
export function handoverTime(
  state: HandoverState,
  startedAt: string | null,
  endedAt: string | null,
  nowMs: number,
): string {
  if (state === "refused" || startedAt === null) return "";
  const running = isRunning(state);
  const end = running ? nowMs : endedAt === null ? Number.NaN : Date.parse(endedAt);
  const ms = Math.max(0, end - Date.parse(startedAt));
  if (Number.isNaN(ms)) return "";
  if (running) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    return minutes < 60
      ? `${minutes}:${two(seconds % 60)}`
      : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
  }
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60
    ? tf("handover.time.min", { minutes })
    : tf("handover.time.hour", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}
