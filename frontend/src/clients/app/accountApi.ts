import type { CodexModelOption } from "../../protocol";
import {
  type AccountAgent,
  CHAT_AGENTS,
  type ChatAgent,
  hasOwnAccount,
} from "../../state/chatAgents";
import { boundedJson } from "../boundedResponse";

const PATHS: Record<ChatAgent, { limits: string; login: string }> = {
  // The wire format is the server's `POST /api/v2/provider/login`.
  claude: { limits: "/api/v2/limits", login: "/api/v2/provider/login" },
  codex: { limits: "/api/v2/provider/codex/limits", login: "/api/v2/provider/codex/login" },
};
const STATES = ["missing", "outdated", "signed_out", "ready", "unavailable"] as const;

export type AccountState = (typeof STATES)[number];
export interface AccountStatus {
  state: AccountState;
  models: CodexModelOption[];
  login_pending: boolean;
  login_failed?: boolean;
  version?: string | null;
  reason?: "notify";
  config_path?: string;
}

/** Bounded, read-only client for plan rate limits (server: src/viki_agent/conversations/limits_api.py). */

export type RateLimitStatus = "allowed" | "allowed_warning" | "rejected";

export type LimitingWindow =
  | "five_hour"
  | "seven_day"
  | "seven_day_opus"
  | "seven_day_sonnet"
  | "overage";

export interface PlanWindow {
  utilization: number | null;
  resets_at: number | null;
}

export interface PlanLimitReading {
  observed_at: string | null;
  status: RateLimitStatus | null;
  limiting: LimitingWindow | null;
  utilization: number | null;
  resets_at: number | null;
  windows: {
    five_hour: PlanWindow | null;
    seven_day: PlanWindow | null;
  };
}

/** The server's typed code, or "unavailable" when the answer carries none. */
export class AccountApiError extends Error {
  constructor(
    readonly code: string,
    readonly status = 0,
    message = code,
  ) {
    super(message);
  }
}

/** Whose Claude account is meant: a chat's, else a Bot's, else a new chat's. */
export interface LimitsOf {
  sessionId?: string | null | undefined;
  botId?: string | null | undefined;
}

export interface AccountApi {
  limits(signal?: AbortSignal, of?: LimitsOf): Promise<PlanLimitReading | null>;
  /** With `account` (an extra Claude account's id, or "default"), the console signs in there;
   * without it, the sign-in is the one Claude Code is set up with. */
  startLogin(signal?: AbortSignal, account?: string): Promise<void>;
}

export interface AskedAccountApi extends AccountApi {
  status(signal?: AbortSignal): Promise<AccountStatus>;
  cancelLogin(signal?: AbortSignal): Promise<void>;
}

export type AccountApis = {
  [A in ChatAgent]?: A extends AccountAgent ? AskedAccountApi : AccountApi;
};

export function createAccountApis(token: string): AccountApis {
  return Object.fromEntries(CHAT_AGENTS.map((agent) => [agent, createAccountApi(agent, token)]));
}

const MAX_RESPONSE = 64 << 10;
const CODE = /^[a-z][a-z0-9_.:-]{0,127}$/;
const STATUSES: readonly RateLimitStatus[] = ["allowed", "allowed_warning", "rejected"];
const WINDOWS: readonly LimitingWindow[] = [
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "overage",
];
const MAX_STRING_CHARS = 256;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    object(value) && Object.keys(value).length === keys.length && keys.every((key) => key in value)
  );
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_STRING_CHARS;
}
function nullableText(value: unknown): value is string | null {
  return value === null || text(value);
}
function status(value: unknown): value is RateLimitStatus {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}
function window(value: unknown): value is LimitingWindow {
  return typeof value === "string" && (WINDOWS as readonly string[]).includes(value);
}
function nullableWindow(value: unknown): value is LimitingWindow | null {
  return value === null || window(value);
}
function finite(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10;
}
function safeInt(value: unknown): boolean {
  return Number.isSafeInteger(value) && typeof value === "number" && value > 0;
}
function nullableUtilization(value: unknown): value is number | null {
  return value === null || finite(value);
}
function nullableResetsAt(value: unknown): value is number | null {
  return value === null || safeInt(value);
}
function planWindow(value: unknown): value is PlanWindow | null {
  if (value === null) return true;
  if (!exact(value, ["utilization", "resets_at"])) return false;
  const u = value.utilization;
  const r = value.resets_at;
  return (u === null || finite(u)) && (r === null || safeInt(r)) && !(u === null && r === null);
}

function parseLimits(value: unknown): PlanLimitReading | null {
  if (!exact(value, ["observation"])) return null;

  const obs = value.observation;

  if (!exact(obs, ["observed_at", "status", "limiting", "utilization", "resets_at", "windows"])) {
    return null;
  }

  if (!nullableText(obs.observed_at)) return null;
  if (obs.status !== null && !status(obs.status)) return null;

  const windows = obs.windows;
  if (!object(windows) || Object.keys(windows).length !== 2) return null;
  if (!planWindow(windows.five_hour) || !planWindow(windows.seven_day)) return null;

  if (!nullableWindow(obs.limiting)) return null;
  if (!nullableUtilization(obs.utilization)) return null;
  if (!nullableResetsAt(obs.resets_at)) return null;

  return {
    observed_at: obs.observed_at,
    status: obs.status,
    limiting: obs.limiting,
    utilization: obs.utilization,
    resets_at: obs.resets_at,
    windows: {
      five_hour: windows.five_hour,
      seven_day: windows.seven_day,
    },
  };
}

function serverError(status_: number, body: unknown): AccountApiError {
  const candidate = object(body) && object(body.error) ? body.error.code : null;
  return new AccountApiError(
    typeof candidate === "string" && CODE.test(candidate) ? candidate : "unavailable",
    status_,
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return object(value) ? value : null;
}

function parseWindow(value: unknown): PlanWindow | null {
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
  return { utilization: used / 100, resets_at: reset };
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

export function createAccountApi(
  agent: ChatAgent,
  token: string,
  fetchImpl: typeof fetch = fetch,
): AskedAccountApi {
  const paths = PATHS[agent];
  const own = hasOwnAccount(agent);
  const timeoutMs = own ? 30_000 : 15_000;

  async function request(path: string, method: "GET" | "DELETE", signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(timeoutMs);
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

  async function readLimits(signal?: AbortSignal, of: LimitsOf = {}): Promise<unknown> {
    if (signal?.aborted) throw new AccountApiError("cancelled");
    const controller = new AbortController();
    const relay = (): void => controller.abort();
    signal?.addEventListener("abort", relay, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const query = new URLSearchParams();
      if (of.sessionId) query.set("session_id", of.sessionId);
      if (of.botId) query.set("bot_id", of.botId);
      const response = await fetchImpl(`${paths.limits}${query.size > 0 ? `?${query}` : ""}`, {
        method: "GET",
        signal: controller.signal,
        headers: { authorization: `Bearer ${token}` },
      });
      let parsed: unknown;
      try {
        parsed = await boundedJson(response, MAX_RESPONSE);
      } catch (error) {
        if (controller.signal.aborted) throw error;
        if (!response.ok) throw serverError(response.status, null);
        throw new AccountApiError("invalid_response");
      }
      if (!response.ok) throw serverError(response.status, parsed);
      return parsed;
    } catch (error) {
      if (error instanceof AccountApiError) throw error;
      if (signal?.aborted) throw new AccountApiError("cancelled");
      if (timedOut) throw new AccountApiError("timeout");
      throw new AccountApiError("unavailable");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", relay);
    }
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
      } = await request(`/api/v2/provider/${agent}`, "GET", signal);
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
    async limits(signal, of) {
      if (own) {
        const { five_hour_limit, weekly_limit } = await request(paths.limits, "GET", signal);
        return {
          observed_at: null,
          status: null,
          limiting: null,
          utilization: null,
          resets_at: null,
          windows: {
            five_hour: parseWindow(five_hour_limit),
            seven_day: parseWindow(weekly_limit),
          },
        };
      }
      const raw = await readLimits(signal, of);
      if (exact(raw, ["observation"]) && raw.observation === null) return null;
      const parsed = parseLimits(raw);
      if (parsed === null) throw new AccountApiError("invalid_response");
      return parsed;
    },
    async startLogin(signal, account) {
      if (signal?.aborted) throw new Error("cancelled");
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, timeoutMs);
      try {
        const query = account === undefined ? "" : `?account=${encodeURIComponent(account)}`;
        const response = await fetchImpl(`${paths.login}${query}`, {
          method: "POST",
          signal: controller.signal,
          headers: { authorization: `Bearer ${token}` },
        });
        const answer = record(
          await boundedJson(response, own ? 1 << 20 : MAX_RESPONSE).catch(() => null),
        );
        if (response.ok && answer && answer.opened === true && Object.keys(answer).length === 1) {
          return;
        }
        if (response.ok && answer === null) throw new Error("unreadable answer");
        // A refusal carries {error: {code, message}}; the code alone is acted on.
        const error = record(answer?.error);
        throw typeof error?.code === "string" && error.code
          ? new AccountApiError(error.code, response.status)
          : new AccountApiError(
              "unavailable",
              response.status,
              own ? "codex_unavailable" : "unavailable",
            );
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
    },
    async cancelLogin(signal) {
      if ((await request(paths.login, "DELETE", signal)).cancelled !== true)
        throw new Error("codex_invalid_response");
    },
  };
}
