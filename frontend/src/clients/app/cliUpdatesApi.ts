import { CHAT_AGENTS as IDS } from "../../state/chatAgents";
import { boundedJson } from "../boundedResponse";

const PATH = "/api/v2/cli-updates";
const PLANS = ["update", "command", "missing"] as const;
const STATES = ["idle", "waiting", "updating", "updated", "unchanged", "failed", "broken"] as const;
const REASONS = ["", "locked", "timeout", "start", "exit", "offline"] as const;

export interface CliAgent {
  id: (typeof IDS)[number];
  plan: (typeof PLANS)[number];
  command: string;
  version: string;
  latest: string;
  state: (typeof STATES)[number];
  previous: string;
  reason: (typeof REASONS)[number];
  output: string;
}

export interface CliStatus {
  running: boolean;
  agents: CliAgent[];
}

export interface CliUpdatesApi {
  status(signal?: AbortSignal): Promise<CliStatus>;
  updateAll(signal?: AbortSignal): Promise<CliStatus>;
}

function invalid(): never {
  throw new Error("cli_updates_invalid_response");
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T {
  return values.find((known) => known === value) ?? invalid();
}

function text(value: unknown): string {
  return typeof value === "string" ? value : invalid();
}

function version(value: unknown): string {
  const found = text(value);
  return found === "" || /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(found) ? found : invalid();
}

function agent(value: unknown, id: CliAgent["id"]): CliAgent {
  const row = record(value);
  return {
    id: row.id === id ? id : invalid(),
    plan: oneOf(PLANS, row.plan),
    command: text(row.command),
    version: version(row.version),
    latest: version(row.latest),
    state: oneOf(STATES, row.state),
    previous: version(row.previous),
    reason: oneOf(REASONS, row.reason),
    output: text(row.output),
  };
}

export function createCliUpdatesApi(token: string, fetchImpl: typeof fetch = fetch): CliUpdatesApi {
  async function request(method: "GET" | "POST", signal?: AbortSignal): Promise<CliStatus> {
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetchImpl(PATH, {
      method,
      headers: { authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error("cli_updates_unavailable");
    const body = record(await boundedJson(response, 1 << 16));
    const rows = body.agents;
    if (typeof body.running !== "boolean" || !Array.isArray(rows) || rows.length !== IDS.length)
      return invalid();
    return { running: body.running, agents: IDS.map((id, index) => agent(rows[index], id)) };
  }

  return {
    status: (signal) => request("GET", signal),
    updateAll: (signal) => request("POST", signal),
  };
}
