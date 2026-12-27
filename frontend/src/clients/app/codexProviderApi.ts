import type { CodexModelOption } from "../../protocol";
import { boundedJson } from "../boundedResponse";

const PATH = "/api/v2/provider/codex";
const STATES = ["missing", "outdated", "signed_out", "ready", "unavailable"] as const;

export type CodexState = (typeof STATES)[number];
export interface CodexStatus {
  state: CodexState;
  models: CodexModelOption[];
  login_pending: boolean;
  login_failed?: boolean;
  version?: string | null;
  reason?: "notify";
  config_path?: string;
}

export interface CodexWindow {
  used_percent: number;
  resets_at: number | null;
}

export interface CodexLimits {
  five_hour_limit: CodexWindow | null;
  weekly_limit: CodexWindow | null;
}

export interface CodexProviderApi {
  status(signal?: AbortSignal): Promise<CodexStatus>;
  limits(signal?: AbortSignal): Promise<CodexLimits>;
  startLogin(signal?: AbortSignal): Promise<void>;
  cancelLogin(signal?: AbortSignal): Promise<void>;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseWindow(value: unknown): CodexWindow | null {
  if (value === null) return null;
  const reading = record(value);
  const used = reading?.used_percent;
  const reset = reading?.resets_at;
  if (
    typeof used !== "number" ||
    !Number.isInteger(used) ||
    used < 0 ||
    used > 100 ||
    (reset !== null &&
      (typeof reset !== "number" || !Number.isInteger(reset) || reset <= 0 || reset > 253402300799))
  ) {
    throw new Error("codex_invalid_response");
  }
  return { used_percent: used, resets_at: reset };
}

function model(value: unknown): value is CodexModelOption {
  const row = record(value);
  return (
    typeof row?.value === "string" &&
    row.value.length > 0 &&
    typeof row.label === "string" &&
    typeof row.description === "string" &&
    Array.isArray(row.reasoning_efforts) &&
    row.reasoning_efforts.every((effort) => typeof effort === "string") &&
    (row.default_reasoning_effort === null || typeof row.default_reasoning_effort === "string") &&
    typeof row.is_default === "boolean"
  );
}

export function createCodexProviderApi(
  token: string,
  fetchImpl: typeof fetch = fetch,
): CodexProviderApi {
  async function request(path: string, method: "GET" | "POST" | "DELETE", signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetchImpl(path, {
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
      const {
        state,
        models,
        login_pending,
        login_failed = false,
        version,
        reason,
        config_path,
      } = await request(PATH, "GET", signal);
      const status = STATES.find((name) => name === state);
      if (
        !status ||
        !Array.isArray(models) ||
        !models.every(model) ||
        typeof login_pending !== "boolean" ||
        typeof login_failed !== "boolean" ||
        (login_pending && login_failed) ||
        (version != null &&
          (typeof version !== "string" || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version)))
      )
        throw new Error("codex_invalid_response");
      const account = {
        state: status,
        models,
        login_pending,
        login_failed,
        version: version ?? null,
      };
      if (reason === undefined && config_path === undefined) return account;
      if (
        status !== "unavailable" ||
        login_pending ||
        reason !== "notify" ||
        typeof config_path !== "string" ||
        config_path.length > 32_767 ||
        !config_path.isWellFormed() ||
        /\p{Cc}/u.test(config_path) ||
        !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(config_path) ||
        !/[\\/]codex[\\/]config\.toml$/.test(config_path)
      )
        throw new Error("codex_invalid_response");
      return { ...account, reason, config_path };
    },
    async limits(signal) {
      const { five_hour_limit, weekly_limit } = await request(`${PATH}/limits`, "GET", signal);
      return {
        five_hour_limit: parseWindow(five_hour_limit),
        weekly_limit: parseWindow(weekly_limit),
      };
    },
    async startLogin(signal) {
      if ((await request(`${PATH}/login`, "POST", signal)).opened !== true)
        throw new Error("codex_invalid_response");
    },
    async cancelLogin(signal) {
      if ((await request(`${PATH}/login`, "DELETE", signal)).cancelled !== true)
        throw new Error("codex_invalid_response");
    },
  };
}
