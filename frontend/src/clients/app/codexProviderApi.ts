import type { ModelOption } from "../../protocol";
import { boundedJson } from "../boundedResponse";

const PATH = "/api/v2/provider/codex";
const STATES = ["missing", "signed_out", "ready", "unavailable"] as const;

export type CodexState = (typeof STATES)[number];
export interface CodexStatus {
  state: CodexState;
  models: ModelOption[];
  login_pending: boolean;
}

export interface CodexProviderApi {
  status(signal?: AbortSignal): Promise<CodexStatus>;
  startLogin(signal?: AbortSignal): Promise<void>;
  cancelLogin(signal?: AbortSignal): Promise<void>;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function model(value: unknown): value is ModelOption {
  const row = record(value);
  return (
    typeof row?.value === "string" &&
    row.value.length > 0 &&
    typeof row.label === "string" &&
    typeof row.description === "string"
  );
}

export function createCodexProviderApi(
  token: string,
  fetchImpl: typeof fetch = fetch,
): CodexProviderApi {
  async function request(method: "GET" | "POST" | "DELETE", signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetchImpl(method === "GET" ? PATH : `${PATH}/login`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error("codex_unavailable");
    const body = record(await boundedJson(response, 1 << 20));
    if (!body) throw new Error("codex_invalid_response");
    return body;
  }

  return {
    async status(signal) {
      const { state, models, login_pending } = await request("GET", signal);
      const status = STATES.find((name) => name === state);
      if (
        !status ||
        !Array.isArray(models) ||
        !models.every(model) ||
        typeof login_pending !== "boolean"
      )
        throw new Error("codex_invalid_response");
      return { state: status, models, login_pending };
    },
    async startLogin(signal) {
      if ((await request("POST", signal)).opened !== true)
        throw new Error("codex_invalid_response");
    },
    async cancelLogin(signal) {
      if ((await request("DELETE", signal)).cancelled !== true)
        throw new Error("codex_invalid_response");
    },
  };
}
