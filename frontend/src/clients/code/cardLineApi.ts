import { boundedJson } from "../boundedResponse";

// The wire format is the server's card-line routes
// (`POST /api/v2/kanban/{vault_id}/start|publish|release|check|unclaim|ops`). They answer only the
// window's own token. `start`, `publish` and `release` are the owner's click (or the start runner's
// own); `check` is a read that writes nothing, and `unclaim` takes back a claim whose chat never
// opened. Every field is checked before it is shown.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OID = /^[0-9a-f]{40}$/;
const START_KEY = /^[0-9a-f]{64}$/;
const BOT_BRANCH = /^viki\/bot-\d{8}-[0-9a-f]{6}$/;
const PULL_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/pull\/([1-9][0-9]*)$/;
const MAX_NUMBER = 2 ** 31 - 1;
const SMALL_MAX = 64 * 1024;
// Start makes a worktree (git work); publish pushes, then `gh` creates the pull request.
const START_TIMEOUT = 150_000;
const PUBLISH_TIMEOUT = 200_000;
const RELEASE_TIMEOUT = 15_000;
const CHECK_TIMEOUT = 15_000;
const UNCLAIM_TIMEOUT = 15_000;
const OPS_TIMEOUT = 15_000;
/** The most cards one `check` carries (the server refuses more). */
export const MAX_CHECK_CARDS = 16;

/** The refusal codes the server names for these routes: the card-line codes and the pull request
 * codes `pr_actions_api.py` already uses. A code not listed here still arrives as that code. */
export const CARD_LINE_REFUSALS = [
  "card_held",
  "not_code_card",
  "several_projects",
  "unknown_project",
  "not_card_worktree",
  "card_changed",
  "card_busy",
  "branch_not_ours",
  "no_base",
  "pr_changed",
  "stale_review",
  "nothing_to_publish",
  "not_pushed",
  "pr_exists",
  "create_refused",
  "gh_missing",
  "gh_signed_out",
  "not_github",
  "trust_required",
  "workspace_changed",
  "worktree_not_ready",
  "worktree_moved",
  "gh_timeout",
  "gh_failed",
  "overloaded",
  "invalid_body",
  "unauthorized",
  "forbidden_origin",
  "card_worktree_stuck",
  "card_cleaning",
  "limit",
  "untrusted",
  "missing",
  "folder_busy",
  "failed",
  "git_settings_changed",
  "git_settings_unavailable",
  "baseline_changed",
  "vault_not_ordinary",
  "vault_unavailable",
  "card_not_found",
  "invalid_input",
  "main_chat",
  "push_unknown",
  "not_repository",
  "unavailable",
  "not_found",
  "disconnected",
  "intake_timeout",
  "vault_locked",
  "unknown_workspace",
  "root_unavailable",
  "checkout_busy",
  "stale_base",
  "unsupported_branch",
  "unsupported_filesystem",
  "git_failed",
  "git_unavailable",
  "git_common_unavailable",
  "gh_invalid_output",
  "auto_off",
  "auto_held",
  "auto_full",
  "card_started",
  "auto_vault_off",
  "card_seat",
  "no_predicate",
  "predicate_changed",
  "not_proven",
  "proof_moved",
  "card_landing",
  "auto_unapproved",
  "auto_budget",
  "provider_unavailable",
  "models_unread",
  "model_unlisted",
  "launch_blocked",
  "auto_unchecked",
  "auto_moved",
  "auto_done",
  "auto_ci",
  "auto_foreign",
  "retry_early",
  "retry_used",
  "ops_busy",
  "ops_capped",
  "ops_given",
  "owner_stopped",
] as const;

export interface CardStartBody {
  ref: string;
  bot_id: string;
  session_id: string;
  /** A reply or fallback Resume can continue a card, but never grants its first Start. */
  wake?: true;
  /** Sent only when true; the body never carries `auto: false`. */
  auto?: true;
  /** SHA-256 hex of the card's state text; sent only with `auto`, and `session_id` is derived from it. */
  start_key?: string;
  /** Sent only when true, and only with `auto` and a `start_key`: the card's one automatic retry. */
  retry?: true;
}
/** Every value the confirm showed, plus the policy revision and root the window saw. The server
 * pins each one. */
export interface CardPublishBody {
  ref: string;
  worktree_id: string;
  policy_revision: number;
  root_physical_id: string;
  branch: string;
  base: string;
  head_oid: string;
  title: string;
  /** Sent only when true; the body never carries `auto: false`. */
  auto?: true;
}
export interface CardReleaseBody {
  ref: string;
}
export interface CardStartJson {
  run_id: string;
  /** `worktree_id` and `branch` are both null, with `made` false, for a card with no project,
   * worked in the vault. */
  worktree_id: string | null;
  branch: string | null;
  /** False when the card's existing worktree was reused. */
  made: boolean;
}
export interface CardPublishJson {
  outcome: "published";
  pushed_oid: string;
  /** Both null when `gh` created the draft but printed no link. */
  number: number | null;
  url: string | null;
}
export interface CardReleaseJson {
  released: string[];
}
/** One card of a dry run: the server answers the first reason this Bot's Start would be refused,
 * as the automatic start when `auto` is true. */
export interface CardCheckItem {
  ref: string;
  bot_id: string;
  auto: boolean;
  /** As on `CardStartBody`; sent only when present. */
  start_key?: string;
}
export type LandingHold = {
  run_id: string;
  head_oid: string;
  reason: "github" | "dependency" | "private_text" | "merge_refused" | "no_checks";
};

export interface CardUnclaimBody {
  ref: string;
  session_id: string;
}
/** Hands a troubled card to the Ops Bot; `session_id` is derived from `ops_key`. */
export interface CardOpsBody {
  ref: string;
  bot_id: string;
  session_id: string;
  ops_key: string;
}
export interface CardOpsJson {
  run_id: string;
}

/** The server's typed code, "not_found" for a 404 or 405 that carries none (an older server),
 * "invalid_vault" or "invalid_body" for a request refused before sending, or "unavailable". */
export class CardLineApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export interface CardLineApi {
  start(vaultId: string, body: CardStartBody, signal?: AbortSignal): Promise<CardStartJson>;
  publish(vaultId: string, body: CardPublishBody, signal?: AbortSignal): Promise<CardPublishJson>;
  release(vaultId: string, body: CardReleaseBody, signal?: AbortSignal): Promise<CardReleaseJson>;
  /** The refusal code (null: ready) each card's Start would get now, in order; writes nothing. */
  check(
    vaultId: string,
    cards: readonly CardCheckItem[],
    signal?: AbortSignal,
  ): Promise<(string | null)[]>;
  /** Takes back a claim whose chat never opened; true when the server deleted it. */
  letItLand?(vaultId: string, body: LandingHold, signal?: AbortSignal): Promise<void>;
  unclaim(vaultId: string, body: CardUnclaimBody, signal?: AbortSignal): Promise<boolean>;
  /** Claims a keyed task run of the Ops Bot for a troubled card. */
  ops(vaultId: string, body: CardOpsBody, signal?: AbortSignal): Promise<CardOpsJson>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const text = (value: unknown): value is string => str(value) && value.length > 0;
const uuid = (value: unknown): value is string => str(value) && UUID.test(value);
const unavailable = () => new CardLineApiError("unavailable");
const invalidBody = () => new CardLineApiError("invalid_body");
const startKey = (value: unknown): boolean =>
  value === undefined || (str(value) && START_KEY.test(value));
const wholeNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_NUMBER;
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => key in value);

function parseStart(answer: Record<string, unknown>): CardStartJson {
  if (
    !exact(answer, ["run_id", "worktree_id", "branch", "made"]) ||
    !uuid(answer.run_id) ||
    typeof answer.made !== "boolean"
  )
    throw unavailable();
  const { run_id, worktree_id, branch, made } = answer;
  if (worktree_id === null && branch === null && made === false)
    return { run_id, worktree_id, branch, made };
  if (!uuid(worktree_id) || !str(branch) || !BOT_BRANCH.test(branch)) throw unavailable();
  return { run_id, worktree_id, branch, made };
}

function parsePublish(answer: Record<string, unknown>): CardPublishJson {
  if (
    !exact(answer, ["outcome", "pushed_oid", "number", "url"]) ||
    answer.outcome !== "published" ||
    !str(answer.pushed_oid) ||
    !OID.test(answer.pushed_oid)
  )
    throw unavailable();
  if (answer.number === null && answer.url === null)
    return { outcome: "published", pushed_oid: answer.pushed_oid, number: null, url: null };
  if (
    !wholeNumber(answer.number) ||
    !str(answer.url) ||
    // The link is the pull request's own page, so opening it never leads elsewhere.
    PULL_URL.exec(answer.url)?.[1] !== String(answer.number)
  )
    throw unavailable();
  return {
    outcome: "published",
    pushed_oid: answer.pushed_oid,
    number: answer.number,
    url: answer.url,
  };
}

function parseRelease(answer: Record<string, unknown>): CardReleaseJson {
  const released = answer.released;
  if (!exact(answer, ["released"]) || !Array.isArray(released) || !released.every(uuid))
    throw unavailable();
  return { released: [...released] };
}

function parseCheck(answer: Record<string, unknown>, count: number): (string | null)[] {
  const codes = answer.codes;
  if (
    !exact(answer, ["codes"]) ||
    !Array.isArray(codes) ||
    codes.length !== count ||
    !codes.every((value) => value === null || text(value))
  )
    throw unavailable();
  return [...codes];
}

function parseUnclaim(answer: Record<string, unknown>): boolean {
  if (!exact(answer, ["unclaimed"]) || typeof answer.unclaimed !== "boolean") throw unavailable();
  return answer.unclaimed;
}

function parseOps(answer: Record<string, unknown>): CardOpsJson {
  if (!exact(answer, ["run_id"]) || !uuid(answer.run_id)) throw unavailable();
  return { run_id: answer.run_id };
}

export function createCardLineApi(token: string, fetchImpl: typeof fetch = fetch): CardLineApi {
  async function post(
    vaultId: string,
    action: "start" | "publish" | "release" | "check" | "unclaim" | "ops" | "let-it-land",
    body: unknown,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (!UUID.test(vaultId)) throw new CardLineApiError("invalid_vault");
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeout);
    try {
      const response = await fetchImpl(`/api/v2/kanban/${vaultId}/${action}`, {
        method: "POST",
        signal: controller.signal,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = record(await boundedJson(response, SMALL_MAX).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      if (error && str(error.code) && error.code) throw new CardLineApiError(error.code);
      throw response.status === 404 || response.status === 405
        ? new CardLineApiError("not_found")
        : unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  return {
    async start(vaultId, body, signal) {
      if (
        !text(body.ref) ||
        !uuid(body.bot_id) ||
        !uuid(body.session_id) ||
        !startKey(body.start_key)
      )
        throw invalidBody();
      const { auto, start_key, retry, ...rest } = body;
      if (body.wake !== undefined && (body.wake !== true || auto || start_key || retry))
        throw invalidBody();
      if (retry === true && !(auto === true && start_key)) throw invalidBody();
      return parseStart(
        await post(
          vaultId,
          "start",
          {
            ...rest,
            ...(auto === true ? { auto } : {}),
            ...(start_key ? { start_key } : {}),
            ...(retry === true ? { retry } : {}),
          },
          START_TIMEOUT,
          signal,
        ),
      );
    },
    async publish(vaultId, body, signal) {
      if (
        !text(body.ref) ||
        !uuid(body.worktree_id) ||
        !text(body.branch) ||
        !text(body.base) ||
        !text(body.title)
      )
        throw invalidBody();
      const { auto, ...rest } = body;
      return parsePublish(
        await post(
          vaultId,
          "publish",
          auto === true ? { ...rest, auto } : rest,
          PUBLISH_TIMEOUT,
          signal,
        ),
      );
    },
    async release(vaultId, body, signal) {
      if (!text(body.ref)) throw invalidBody();
      return parseRelease(await post(vaultId, "release", body, RELEASE_TIMEOUT, signal));
    },
    async check(vaultId, cards, signal) {
      if (
        cards.length < 1 ||
        cards.length > MAX_CHECK_CARDS ||
        !cards.every(
          (card) =>
            text(card.ref) &&
            uuid(card.bot_id) &&
            typeof card.auto === "boolean" &&
            startKey(card.start_key),
        )
      )
        throw invalidBody();
      // Rebuilt key by key, so a caller's extra field never reaches the server's exact-keys body.
      const body = {
        cards: cards.map(({ ref, bot_id, auto, start_key }) =>
          start_key ? { ref, bot_id, auto, start_key } : { ref, bot_id, auto },
        ),
      };
      return parseCheck(await post(vaultId, "check", body, CHECK_TIMEOUT, signal), cards.length);
    },
    async letItLand(vaultId, { run_id, head_oid, reason }, signal) {
      if (
        !uuid(run_id) ||
        !OID.test(head_oid) ||
        !["github", "dependency", "private_text", "merge_refused", "no_checks"].includes(reason)
      )
        throw invalidBody();
      const answer = await post(
        vaultId,
        "let-it-land",
        { run_id, head_oid, reason },
        RELEASE_TIMEOUT,
        signal,
      );
      if (!exact(answer, ["released"]) || answer.released !== true) throw unavailable();
    },
    async unclaim(vaultId, body, signal) {
      if (!text(body.ref) || !uuid(body.session_id)) throw invalidBody();
      const { ref, session_id } = body;
      return parseUnclaim(
        await post(vaultId, "unclaim", { ref, session_id }, UNCLAIM_TIMEOUT, signal),
      );
    },
    async ops(vaultId, body, signal) {
      if (
        !text(body.ref) ||
        !uuid(body.bot_id) ||
        !uuid(body.session_id) ||
        !str(body.ops_key) ||
        !START_KEY.test(body.ops_key)
      )
        throw invalidBody();
      const { ref, bot_id, session_id, ops_key } = body;
      return parseOps(
        await post(vaultId, "ops", { ref, bot_id, session_id, ops_key }, OPS_TIMEOUT, signal),
      );
    },
  };
}
