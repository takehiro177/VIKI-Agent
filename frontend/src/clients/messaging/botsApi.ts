/** Bounded private Bots client. Conversation history stays with the native provider. */
import { CHAT_AGENTS, type ChatAgent, isChatAgent } from "../../state/chatAgents";
import { boundedJson } from "../boundedResponse";
import { ACCENTS, type ProfileIdentityV1 } from "../profiles/profileApi";
import {
  type ProfileLaunchErrorCode,
  type ProfilePreview,
  parseProfilePreview,
} from "../profiles/profileLaunchApi";
import {
  currentThread,
  type SavedBotThread,
  type SavedThreadState,
  savedBotThread,
} from "./botThreadGroups";

export type BotOutcome = "succeeded" | "failed" | "cancelled" | "expired" | "blocked" | "unknown";
export type BotAttention = "silent" | "defer" | "notify";
export type BotAttentionReason =
  | "muted_by_owner"
  | "later_by_owner"
  | "show_all"
  | "waiting_on_you"
  | "due_or_overdue"
  | "due_soon"
  | "runs_to_review"
  | "runs_working"
  | "inbox_pressure"
  | "inbox_below_nudge"
  | "uncommitted_changes"
  | "routines_paused"
  | "routine_soon"
  | "routine_later";
export type BotDeliveryState =
  | "held"
  | "off"
  | "unavailable"
  | "sending"
  | "sent"
  | "failed"
  | "unknown";
export type BotDeliveryReason =
  | "none"
  | "off"
  | "held"
  | "not_connected"
  | "workspace_mismatch"
  | "stale_bot"
  | "stale_consent"
  | "policy_changed"
  | "app_closing"
  | "send_failed"
  | "send_unknown"
  | "unsupported_outcome"
  | "capacity";
export interface BotDeliveryReceipt {
  attempt_id: string;
  routine_id: string;
  session_id: string;
  outcome: BotOutcome;
  attention: BotAttention;
  reason: BotAttentionReason;
  state: BotDeliveryState;
  delivery_reason: BotDeliveryReason;
  created_at: string;
  updated_at: string;
}
export interface BotDelivery {
  enabled: boolean;
  available: boolean;
  reason:
    | "off"
    | "ready"
    | "not_connected"
    | "workspace_mismatch"
    | "bot_unavailable"
    | "app_closing";
}
export interface BotCardRun {
  ref: string;
  kind: "thread" | "task" | "routine" | "check" | "fix";
  review_key: string | null;
  fixes: number;
  run_id?: string;
  verdict?: "PROVEN" | "NOT PROVEN";
  reasons?: string[];
  proof_key?: string;
  check_context?: string;
  head_oid?: string;
  base_oid?: string;
  landing?: string;
  landing_at?: string;
  landing_pr?: number;
  /** What keeps an unfinished merge from going on, or what a finished one left open: a code. */
  landing_reason?: string;
  /** On a merged run: true while the server will still close the card itself. */
  closing?: boolean;
  auto_kind?: "start" | "retry" | "check" | "fix" | "chief" | "ops";
  state: "live" | "ended";
  started_at: string;
  ended_at: string | null;
  /** Absent from an older server's runs; the chat this run works in. */
  session_id?: string;
  /** Absent unless the run is an auto run; the server sends only `true`. */
  auto?: true;
  /** Absent unless an auto run's check published its work itself; the server sends only `true`. */
  auto_published?: true;
  /** This Bot's task runs of the card; absent at 0 and from an older server. */
  starts?: number;
  /** Absent unless the run ended after a turn its owner stopped; the server sends only `true`. */
  stopped?: true;
}
export interface BotRow {
  bot_id: string;
  profile_id: string;
  workspace_id: string;
  chat_session_id: string;
  state_revision: number;
  created_at: string;
  updated_at: string;
  profile: { revision: number; archived: boolean; identity: ProfileIdentityV1 } | null;
  workspace: {
    name: string;
    policy: "ordinary" | "existing_readonly" | "protected";
    active: boolean;
  } | null;
  chat: { profile_revision: number | null; started: boolean; archived: boolean };
  routine_ids: string[];
  delivery: BotDelivery;
  latest_delivery: BotDeliveryReceipt | null;
  /** Absent from an older server's rows; this Bot's newest run per card, newest first: at most 16
   * cards, and in the list also every card that Kanban shows in the active vault. */
  card_runs?: BotCardRun[];
  /** The Kanban view is independent of the recent activity limit. */
  kanban_runs?: BotCardRun[];
  /** Original work preceding an Ops or Chief intervention in Kanban. */
  kanban_workers?: BotCardRun[];
  /** Checks of removed Bots that still land or have merged, of any vault. No Bot row is theirs, so
   * the list's first row carries them for the whole list. */
  kanban_removed?: { workspace_id: string; run: BotCardRun }[];
  /** Absent from an older server's rows; null when the Bot's profile can start a chat. */
  launch?: BotLaunch | null;
}
export type BotLaunchCode =
  | "provider_unavailable"
  | "models_unread"
  | "model_unlisted"
  | "launch_blocked";
export interface BotLaunch {
  code: BotLaunchCode;
  field: string | null;
  reason: string | null;
  model: string | null;
  closest: string | null;
}
export interface BotSchedulerStatus {
  state: "running" | "stopped" | "unavailable";
  attended: boolean;
  paused: boolean;
}
export interface BotProject {
  workspace_id: string;
  slug: string;
}
export interface BotsList {
  bots: BotRow[];
  scheduler: BotSchedulerStatus;
  /** Absent from an older server's list; the registered projects, sorted by slug. */
  projects?: BotProject[];
  card_runner?: true;
  /** Cards the server would work on but for the owner's first Start; absent when none. */
  kanban_waiting?: { workspace_id: string; ref: string }[];
}
export interface BotChatStatus {
  state:
    | "unprepared"
    | "prepared"
    | "reopenable"
    | "archived"
    | "transcript_missing"
    | "blocked"
    | "unavailable";
  blockers: string[];
}
export interface BotDetail {
  bot: BotRow;
  chat_status: BotChatStatus;
}
export interface BotCreated {
  bot: BotRow;
  replayed: boolean;
}
export interface BotChanged {
  bot: BotRow;
}
export interface BotRemoved {
  removed: true;
  bot_id: string;
  paused_routine_ids: string[];
}
export interface BotsReset {
  workspace_id: string;
  removed_bot_ids: string[];
  paused_routine_ids: string[];
}
export interface BotChatResult {
  bot_id: string;
  state_revision: number;
  preview: ProfilePreview;
}
export interface BotThread {
  session_id: string;
  profile_revision: number;
  created_at: string;
  started: boolean;
  title: string;
  archived: boolean;
}
export interface BotThreads {
  bot_id: string;
  threads: BotThread[];
  has_more: boolean;
}
export type BotFilePlace = "vault" | "folder" | "outside";
export interface BotWrittenFile {
  place: BotFilePlace;
  path: string;
  folder: string | null;
  at: string;
  session_id: string;
  title: string | null;
  writes: number;
}
export type BotFilesReason =
  | ""
  | "cancelled"
  | "time_budget"
  | "scan_budget"
  | "agent_chats"
  | "chat_cap"
  | "file_budget"
  | "row_cap"
  | "response_budget"
  | "read_failed";
export interface BotFiles {
  bot_id: string;
  files: BotWrittenFile[];
  state: "ready" | "partial";
  reason: BotFilesReason;
  agents: ChatAgent[];
  scanned: number;
  total: number;
}
export type BotsErrorCode =
  | ProfileLaunchErrorCode
  | "busy"
  | "profile_missing"
  | "profile_archived"
  | "profile_changed"
  | "workspace_missing"
  | "delivery_unavailable"
  | "profile_blocked"
  | "corrupt"
  | "protection"
  | "app_closing"
  | "git_settings_changed"
  | "main_chat"
  | "card_held"
  | "checked"
  | "capped"
  | "ungranted"
  | "auto_unapproved"
  | "not_repository"
  | "card_line";
export class BotsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: BotsErrorCode,
  ) {
    super("The Bot operation could not be completed.");
    this.name = "BotsApiError";
  }
}
export interface BotsApi {
  /** `unreadable`, sent only when it is not 0, counts the saved threads the server left out. */
  groups?(
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<{ threads: SavedBotThread[]; unreadable?: number }>;
  saveGroup?(
    workspaceId: string,
    threadId: string,
    expectedRevision: number,
    state: SavedThreadState,
  ): Promise<SavedBotThread>;
  removeGroup?(workspaceId: string, threadId: string, expectedRevision: number): Promise<void>;
  list(signal?: AbortSignal): Promise<BotsList>;
  get(botId: string, signal?: AbortSignal): Promise<BotDetail>;
  threads?(botId: string, signal?: AbortSignal): Promise<BotThreads>;
  files?(botId: string, signal?: AbortSignal): Promise<BotFiles>;
  create(
    botId: string,
    profileId: string,
    expectedProfileRevision: number,
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<BotCreated>;
  chat(bot: BotRow, signal?: AbortSignal): Promise<BotChatResult>;
  newChat(botId: string, expectedStateRevision: number, signal?: AbortSignal): Promise<BotChanged>;
  setDelivery(
    botId: string,
    expectedStateRevision: number,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<BotChanged>;
  cardRun?(
    botId: string,
    body: {
      session_id: string;
      ref: string;
      kind: "thread" | "task" | "check" | "fix";
      thread_id: string | null;
      review_key: string | null;
    },
    signal?: AbortSignal,
  ): Promise<{ run_id: string; replayed: boolean }>;
  remove(botId: string, expectedStateRevision: number, signal?: AbortSignal): Promise<BotRemoved>;
  reset(workspaceId: string, signal?: AbortSignal): Promise<BotsReset>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CODE = /^[a-z][a-z0-9_.:-]{0,127}$/;
const REVIEW_KEY = /^[0-9a-f]{64}$/;
// A project slug (`projects.py`: lowercase letters, digits and hyphens, at most 32).
const FOLDER_SLUG = /^[a-z0-9-]{1,32}$/;
const ENCODER = new TextEncoder();
const RESPONSE_MAX = 256 << 10;
const LIST_MAX = 2 << 20;
const CHAT_MAX = 2 << 20;
const BODY_MAX = 4 << 10;
const TIMEOUT = 15_000;
// The Bot routes share one limiter, 4 requests wide, that answers 429 `overloaded` before it runs
// anything. The window's own roster readers (the Bots page, the rails, the card runners) can fill
// it for a moment, so a request it refused is sent once more after this pause. No other answer is
// sent again.
const OVERLOAD_RETRY_MS = 1000;
const OUTCOMES: readonly BotOutcome[] = [
  "succeeded",
  "failed",
  "cancelled",
  "expired",
  "blocked",
  "unknown",
];
const ATTENTION: readonly BotAttention[] = ["silent", "defer", "notify"];
const REASONS: readonly BotAttentionReason[] = [
  "muted_by_owner",
  "later_by_owner",
  "show_all",
  "waiting_on_you",
  "due_or_overdue",
  "due_soon",
  "runs_to_review",
  "runs_working",
  "inbox_pressure",
  "inbox_below_nudge",
  "uncommitted_changes",
  "routines_paused",
  "routine_soon",
  "routine_later",
];
const DELIVERY_STATES: readonly BotDeliveryState[] = [
  "held",
  "off",
  "unavailable",
  "sending",
  "sent",
  "failed",
  "unknown",
];
const DELIVERY_REASONS: readonly BotDeliveryReason[] = [
  "none",
  "off",
  "held",
  "not_connected",
  "workspace_mismatch",
  "stale_bot",
  "stale_consent",
  "policy_changed",
  "app_closing",
  "send_failed",
  "send_unknown",
  "unsupported_outcome",
  "capacity",
];
const LAUNCH_CODES: readonly BotLaunchCode[] = [
  "provider_unavailable",
  "models_unread",
  "model_unlisted",
  "launch_blocked",
];
const CARD_RUN_KINDS: readonly string[] = ["thread", "task", "routine", "check", "fix"];
const CARD_BIND_KINDS: readonly string[] = ["thread", "task", "check", "fix"];
const ERRORS = new Set<BotsErrorCode>([
  "invalid_input",
  "not_found",
  "conflict",
  "command_conflict",
  "capacity",
  "newer_version",
  "workspace_restart_required",
  "session_exists",
  "transcript_missing",
  "provider_unavailable",
  "settings_unavailable",
  "workspace_unavailable",
  "invalid_catalog",
  "unauthorized",
  "forbidden_origin",
  "overloaded",
  "intake_timeout",
  "disconnected",
  "unavailable",
  "busy",
  "profile_missing",
  "profile_archived",
  "profile_changed",
  "workspace_missing",
  "delivery_unavailable",
  "profile_blocked",
  "corrupt",
  "protection",
  "app_closing",
  "git_settings_changed",
  "main_chat",
  "card_held",
  "checked",
  "capped",
  "ungranted",
  "auto_unapproved",
  "not_repository",
  "card_line",
]);
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    object(value) && Object.keys(value).length === keys.length && keys.every((key) => key in value)
  );
}
function uuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}
function revision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}
function text(value: unknown, maximum: number, minimum = 1): value is string {
  if (typeof value !== "string" || !value.isWellFormed()) return false;
  const bytes = ENCODER.encode(value).byteLength;
  return bytes >= minimum && bytes <= maximum;
}
function stamp(value: unknown): value is string {
  if (typeof value !== "string" || !STAMP.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}
function member(value: unknown, choices: readonly string[]): boolean {
  return typeof value === "string" && choices.includes(value);
}
function ids(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 64 &&
    value.every(uuid) &&
    new Set(value).size === value.length
  );
}
function codes(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 64 &&
    value.every((item) => text(item, 128) && CODE.test(item)) &&
    new Set(value).size === value.length
  );
}
function identity(value: unknown): boolean {
  return (
    exact(value, ["name", "purpose", "avatar_asset_id", "accent", "shape"]) &&
    text(value.name, 128) &&
    text(value.purpose, 2048, 0) &&
    (value.avatar_asset_id === null || uuid(value.avatar_asset_id)) &&
    member(value.accent, ACCENTS) &&
    member(value.shape, ["circle", "rounded", "square"])
  );
}
function receipt(value: unknown): boolean {
  return (
    exact(value, [
      "attempt_id",
      "routine_id",
      "session_id",
      "outcome",
      "attention",
      "reason",
      "state",
      "delivery_reason",
      "created_at",
      "updated_at",
    ]) &&
    [value.attempt_id, value.routine_id, value.session_id].every(uuid) &&
    member(value.outcome, OUTCOMES) &&
    member(value.attention, ATTENTION) &&
    member(value.reason, REASONS) &&
    member(value.state, DELIVERY_STATES) &&
    member(value.delivery_reason, DELIVERY_REASONS) &&
    stamp(value.created_at) &&
    stamp(value.updated_at)
  );
}
function kanbanRef(value: unknown): value is string {
  if (typeof value !== "string" || !value.isWellFormed() || !value.startsWith("kanban/"))
    return false;
  return [...value].length <= 200;
}
function reviewKey(value: unknown, kind: unknown): boolean {
  if (kind === "check" || kind === "fix")
    return typeof value === "string" && REVIEW_KEY.test(value);
  return value === null;
}
function oid(value: unknown): boolean {
  return typeof value === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);
}
function cardRunEntry(value: unknown): value is BotCardRun {
  if (
    !exact(value, [
      "ref",
      "kind",
      "review_key",
      "fixes",
      "state",
      "started_at",
      "ended_at",
      // Additive: runs from an older server carry no session_id key at all.
      ...(object(value) && "session_id" in value ? ["session_id"] : []),
      ...(object(value) && "auto" in value ? ["auto"] : []),
      ...(object(value) && "auto_published" in value ? ["auto_published"] : []),
      ...(object(value) && "starts" in value ? ["starts"] : []),
      ...(object(value) && "stopped" in value ? ["stopped"] : []),
      ...[
        "run_id",
        "verdict",
        "reasons",
        "proof_key",
        "check_context",
        "head_oid",
        "base_oid",
        "landing",
        "landing_at",
        "landing_pr",
        "closing",
        "landing_reason",
        "auto_kind",
      ].filter((key) => object(value) && key in value),
    ]) ||
    ("run_id" in value && !uuid(value.run_id)) ||
    ("verdict" in value &&
      (value.kind !== "check" ||
        value.state !== "ended" ||
        !member(value.verdict, ["PROVEN", "NOT PROVEN"]))) ||
    ("check_context" in value &&
      (typeof value.check_context !== "string" || !/^[0-9a-f]{64}$/.test(value.check_context))) ||
    ("proof_key" in value &&
      (typeof value.proof_key !== "string" || !/^[0-9a-f]{64}$/.test(value.proof_key))) ||
    ("reasons" in value &&
      (!Array.isArray(value.reasons) ||
        !value.reasons.every((reason) => typeof reason === "string"))) ||
    ("head_oid" in value && !oid(value.head_oid)) ||
    ("base_oid" in value && !oid(value.base_oid)) ||
    ("landing" in value && typeof value.landing !== "string") ||
    ("landing_reason" in value && !text(value.landing_reason, 128)) ||
    ("closing" in value && typeof value.closing !== "boolean") ||
    ("landing_at" in value && !stamp(value.landing_at)) ||
    ("landing_pr" in value &&
      (!Number.isSafeInteger(value.landing_pr) || (value.landing_pr as number) < 1)) ||
    ("auto_kind" in value &&
      !member(value.auto_kind, ["start", "retry", "check", "fix", "chief", "ops"])) ||
    ("stopped" in value && (value.stopped !== true || value.state !== "ended")) ||
    ("session_id" in value && !uuid(value.session_id)) ||
    ("auto" in value && value.auto !== true) ||
    ("auto_published" in value && value.auto_published !== true) ||
    ("starts" in value &&
      !(
        Number.isSafeInteger(value.starts) &&
        (value.starts as number) >= 0 &&
        (value.starts as number) <= 256
      )) ||
    !kanbanRef(value.ref) ||
    !member(value.kind, CARD_RUN_KINDS) ||
    !reviewKey(value.review_key, value.kind) ||
    !Number.isInteger(value.fixes) ||
    (value.fixes as number) < 0 ||
    (value.fixes as number) > 2 ||
    !member(value.state, ["live", "ended"]) ||
    !stamp(value.started_at)
  )
    return false;
  return value.ended_at === null
    ? value.state === "live"
    : value.state === "ended" && stamp(value.ended_at);
}
function cardRuns(value: unknown): value is BotCardRun[] {
  return Array.isArray(value) && value.every(cardRunEntry);
}
function launchText(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "string" && value.isWellFormed() && [...value].length <= 256)
  );
}
function launch(value: unknown): value is BotLaunch {
  return (
    value === null ||
    (exact(value, ["code", "field", "reason", "model", "closest"]) &&
      member(value.code, LAUNCH_CODES) &&
      [value.field, value.reason, value.model, value.closest].every(launchText))
  );
}
function projects(value: unknown): value is BotProject[] {
  return (
    Array.isArray(value) &&
    value.length <= 256 &&
    value.every(
      (item) =>
        exact(item, ["workspace_id", "slug"]) &&
        uuid(item.workspace_id) &&
        typeof item.slug === "string" &&
        FOLDER_SLUG.test(item.slug),
    ) &&
    new Set(value.map((item) => item.workspace_id)).size === value.length &&
    new Set(value.map((item) => item.slug)).size === value.length
  );
}
function row(value: unknown): value is BotRow {
  if (
    !exact(value, [
      "bot_id",
      "profile_id",
      "workspace_id",
      "chat_session_id",
      "state_revision",
      "created_at",
      "updated_at",
      "profile",
      "workspace",
      "chat",
      "routine_ids",
      "delivery",
      "latest_delivery",
      // An older server still sends code_folder: the key is allowed and its value ignored.
      ...(object(value) && "code_folder" in value ? ["code_folder"] : []),
      // An older server sends no card_runs key at all.
      ...(object(value) && "card_runs" in value ? ["card_runs"] : []),
      ...(object(value) && "launch" in value ? ["launch"] : []),
    ])
  )
    return false;
  if ("card_runs" in value && !cardRuns(value.card_runs)) return false;
  if ("launch" in value && !launch(value.launch)) return false;
  if (
    ![value.bot_id, value.profile_id, value.workspace_id, value.chat_session_id].every(uuid) ||
    !revision(value.state_revision) ||
    !stamp(value.created_at) ||
    !stamp(value.updated_at)
  )
    return false;
  if (
    value.profile !== null &&
    !(
      exact(value.profile, ["revision", "archived", "identity"]) &&
      revision(value.profile.revision) &&
      typeof value.profile.archived === "boolean" &&
      identity(value.profile.identity)
    )
  )
    return false;
  if (
    value.workspace !== null &&
    !(
      exact(value.workspace, ["name", "policy", "active"]) &&
      typeof value.workspace.name === "string" &&
      value.workspace.name.isWellFormed() &&
      value.workspace.name.length >= 1 &&
      value.workspace.name.length <= 256 &&
      member(value.workspace.policy, ["ordinary", "existing_readonly", "protected"]) &&
      typeof value.workspace.active === "boolean"
    )
  )
    return false;
  return (
    exact(value.chat, ["profile_revision", "started", "archived"]) &&
    (value.chat.profile_revision === null || revision(value.chat.profile_revision)) &&
    typeof value.chat.started === "boolean" &&
    typeof value.chat.archived === "boolean" &&
    ids(value.routine_ids) &&
    exact(value.delivery, ["enabled", "available", "reason"]) &&
    typeof value.delivery.enabled === "boolean" &&
    typeof value.delivery.available === "boolean" &&
    member(value.delivery.reason, [
      "off",
      "ready",
      "not_connected",
      "workspace_mismatch",
      "bot_unavailable",
      "app_closing",
    ]) &&
    (value.latest_delivery === null || receipt(value.latest_delivery))
  );
}
const FILE_REASONS: readonly string[] = [
  "cancelled",
  "time_budget",
  "scan_budget",
  "agent_chats",
  "chat_cap",
  "file_budget",
  "row_cap",
  "response_budget",
  "read_failed",
];
function plain(value: string, maximumPoints: number, minimumPoints: number): boolean {
  const points = [...value];
  return (
    points.length >= minimumPoints &&
    points.length <= maximumPoints &&
    !points.some((character) => (character.codePointAt(0) ?? 0) < 32)
  );
}
function count(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
function writtenFile(value: unknown): boolean {
  if (
    !exact(value, ["place", "path", "folder", "at", "session_id", "title", "writes"]) ||
    !member(value.place, ["vault", "folder", "outside"]) ||
    !text(value.path, 2048) ||
    !plain(value.path as string, 512, 1) ||
    !stamp(value.at) ||
    !uuid(value.session_id) ||
    !Number.isSafeInteger(value.writes) ||
    (value.writes as number) < 1
  )
    return false;
  if (value.place === "folder") {
    if (!text(value.folder, 1020) || !plain(value.folder as string, 255, 1)) return false;
  } else if (value.folder !== null) return false;
  if (value.place !== "outside") {
    const path = value.path as string;
    if (path.startsWith("/") || path.split("/").some((part) => part === "" || part === ".."))
      return false;
  }
  return value.title === null || (text(value.title, 1024, 0) && plain(value.title, 256, 0));
}
function invalid(code: "invalid_input" | "invalid_response"): never {
  throw new BotsApiError(0, code);
}
function serverError(status: number, body: unknown): BotsApiError {
  const code = object(body) && object(body.error) ? body.error.code : null;
  return new BotsApiError(
    status,
    typeof code === "string" && ERRORS.has(code as BotsErrorCode)
      ? (code as BotsErrorCode)
      : "unavailable",
  );
}

export function createBotsApi(token: string, fetchImpl: typeof fetch = fetch): BotsApi {
  const base = "/api/v2/bots";
  const pause = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const done = (): void => {
        signal?.removeEventListener("abort", stop);
        resolve();
      };
      const stop = (): void => {
        clearTimeout(timer);
        reject(new BotsApiError(0, "cancelled"));
      };
      const timer = setTimeout(done, OVERLOAD_RETRY_MS);
      signal?.addEventListener("abort", stop, { once: true });
    });
  async function request(
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
    payload?: object,
    signal?: AbortSignal,
    chat = false,
    maximumBody = BODY_MAX,
  ): Promise<{ status: number; body: unknown }> {
    try {
      return await send(path, method, payload, signal, chat, maximumBody);
    } catch (error) {
      if (!(error instanceof BotsApiError) || error.code !== "overloaded") throw error;
      await pause(signal);
      return send(path, method, payload, signal, chat, maximumBody);
    }
  }
  async function send(
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
    payload: object | undefined,
    signal: AbortSignal | undefined,
    chat: boolean,
    maximumBody: number,
  ): Promise<{ status: number; body: unknown }> {
    if (signal?.aborted) throw new BotsApiError(0, "cancelled");
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    if (body !== undefined && ENCODER.encode(body).byteLength > maximumBody)
      return invalid("invalid_input");
    const controller = new AbortController();
    const relay = (): void => controller.abort();
    signal?.addEventListener("abort", relay, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TIMEOUT);
    try {
      const response = await fetchImpl(path, {
        method,
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${token}`,
          // This window reads more than 16 card runs for a Bot; an older one refuses the list.
          ...(method === "GET" && path === base ? { "x-viki-card-runs": "kanban" } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body } : {}),
      });
      let parsed: unknown;
      try {
        const maximum = method === "GET" && path === base ? LIST_MAX : RESPONSE_MAX;
        parsed = await boundedJson(response, chat ? CHAT_MAX : maximum);
      } catch (error) {
        if (controller.signal.aborted) throw error;
        if (error instanceof Error && error.message === "response_too_large")
          throw new BotsApiError(0, "response_too_large");
        if (!response.ok) throw serverError(response.status, null);
        return invalid("invalid_response");
      }
      if (
        !response.ok &&
        !(chat && response.status === 422 && exact(parsed, ["bot_id", "state_revision", "preview"]))
      )
        throw serverError(response.status, parsed);
      return { status: response.status, body: parsed };
    } catch (error) {
      if (error instanceof BotsApiError) throw error;
      if (signal?.aborted) throw new BotsApiError(0, "cancelled");
      if (timedOut) throw new BotsApiError(408, "intake_timeout");
      throw new BotsApiError(0, "unavailable");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", relay);
    }
  }
  function mutation(botId: string, expectedStateRevision: number): void {
    if (!uuid(botId) || !revision(expectedStateRevision)) invalid("invalid_input");
  }
  function changed(body: unknown, status: number, botId: string): BotChanged {
    if (status !== 200 || !exact(body, ["bot"]) || !row(body.bot) || body.bot.bot_id !== botId)
      return invalid("invalid_response");
    return { bot: body.bot };
  }
  return {
    async groups(workspaceId, signal) {
      if (!uuid(workspaceId)) return invalid("invalid_input");
      const { body } = await request(
        `/api/v2/bot-threads/${workspaceId}`,
        "GET",
        undefined,
        signal,
        true,
      );
      if (
        !exact(body, [
          "threads",
          ...(object(body) && "unreadable" in body ? ["unreadable"] : []),
        ]) ||
        ("unreadable" in body && !count(body.unreadable)) ||
        !Array.isArray(body.threads) ||
        body.threads.length > 20 ||
        !body.threads.every((row) => savedBotThread(row) && row.workspace_id === workspaceId) ||
        new Set(body.threads.map((row) => row.thread_id)).size !== body.threads.length
      )
        return invalid("invalid_response");
      const { unreadable } = body as { unreadable?: number };
      return {
        threads: body.threads.map(currentThread),
        ...(unreadable === undefined ? {} : { unreadable }),
      };
    },
    async saveGroup(workspaceId, threadId, expectedRevision, state) {
      if (
        !uuid(workspaceId) ||
        !uuid(threadId) ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0
      )
        return invalid("invalid_input");
      const { body } = await request(
        `/api/v2/bot-threads/${workspaceId}/${threadId}`,
        "PUT",
        { expected_revision: expectedRevision, state },
        undefined,
        false,
        65536,
      );
      if (
        !savedBotThread(body) ||
        body.thread_id !== threadId ||
        body.workspace_id !== workspaceId ||
        body.revision !== expectedRevision + 1
      )
        return invalid("invalid_response");
      return currentThread(body);
    },
    async removeGroup(workspaceId, threadId, expectedRevision) {
      if (!uuid(workspaceId) || !uuid(threadId) || !revision(expectedRevision))
        return invalid("invalid_input");
      const { body } = await request(`/api/v2/bot-threads/${workspaceId}/${threadId}`, "DELETE", {
        expected_revision: expectedRevision,
      });
      if (!exact(body, ["removed"]) || body.removed !== true) return invalid("invalid_response");
    },
    async list(signal) {
      const { body, status } = await request(base, "GET", undefined, signal);
      if (
        status !== 200 ||
        !exact(body, [
          "bots",
          "scheduler",
          ...(object(body) && "projects" in body ? ["projects"] : []),
          ...(object(body) && "card_runner" in body ? ["card_runner"] : []),
          ...(object(body) && "kanban_runs" in body ? ["kanban_runs"] : []),
          ...(object(body) && "kanban_waiting" in body ? ["kanban_waiting"] : []),
        ]) ||
        ("card_runner" in body && body.card_runner !== true) ||
        ("projects" in body && !projects(body.projects)) ||
        !Array.isArray(body.bots) ||
        body.bots.length > 64 ||
        !body.bots.every(row) ||
        new Set(body.bots.map((item) => item.bot_id)).size !== body.bots.length ||
        !exact(body.scheduler, ["state", "attended", "paused"]) ||
        !member(body.scheduler.state, ["running", "stopped", "unavailable"]) ||
        typeof body.scheduler.attended !== "boolean" ||
        typeof body.scheduler.paused !== "boolean"
      )
        return invalid("invalid_response");
      const result = body as unknown as BotsList;
      if (
        "kanban_waiting" in body &&
        (!result.card_runner ||
          !Array.isArray(body.kanban_waiting) ||
          body.kanban_waiting.length > 128 ||
          !body.kanban_waiting.every(
            (item) =>
              exact(item, ["workspace_id", "ref"]) &&
              uuid(item.workspace_id) &&
              kanbanRef(item.ref),
          ))
      )
        return invalid("invalid_response");
      if (!("kanban_runs" in body)) return result;
      if (!result.card_runner || !Array.isArray(body.kanban_runs) || body.kanban_runs.length > 128)
        return invalid("invalid_response");
      const byBot = new Map<string, BotCardRun[]>();
      const workers = new Map<string, BotCardRun[]>();
      const removed: NonNullable<BotRow["kanban_removed"]> = [];
      const refs = new Set<string>();
      let vault: string | undefined;
      for (const item of body.kanban_runs) {
        if (
          !exact(item, [
            "bot_id",
            "run",
            ...(object(item) && "worker" in item ? ["worker"] : []),
            ...(object(item) && "removed" in item ? ["removed", "workspace_id"] : []),
          ]) ||
          !uuid(item.bot_id) ||
          !cardRunEntry(item.run)
        )
          return invalid("invalid_response");
        if ("removed" in item) {
          if (
            item.removed !== true ||
            "worker" in item ||
            !uuid(item.workspace_id) ||
            (vault && vault !== item.workspace_id) ||
            item.run.kind !== "check" ||
            refs.has(item.run.ref)
          )
            return invalid("invalid_response");
          vault = item.workspace_id;
          refs.add(item.run.ref);
          removed.push({ workspace_id: item.workspace_id, run: item.run });
          continue;
        }
        const bot = result.bots.find((row) => row.bot_id === item.bot_id);
        if (!bot || (vault && vault !== bot.workspace_id) || refs.has(item.run.ref))
          return invalid("invalid_response");
        vault = bot.workspace_id;
        refs.add(item.run.ref);
        if ("worker" in item) {
          const worker = item.worker;
          if (
            !exact(worker, ["bot_id", "run"]) ||
            !uuid(worker.bot_id) ||
            !cardRunEntry(worker.run) ||
            !["chief", "ops"].includes(item.run.auto_kind ?? "") ||
            !["task", "fix"].includes(worker.run.kind) ||
            worker.run.state !== "ended" ||
            worker.run.ref !== item.run.ref ||
            !result.bots.some((row) => row.bot_id === worker.bot_id && row.workspace_id === vault)
          )
            return invalid("invalid_response");
          const prior = workers.get(worker.bot_id) ?? [];
          prior.push(worker.run);
          workers.set(worker.bot_id, prior);
        }
        const entries = byBot.get(bot.bot_id) ?? [];
        entries.push(item.run);
        byBot.set(bot.bot_id, entries);
      }
      // Do not let a stale activity entry win after a clock reset or Bot re-seating.
      const bots = result.bots.map((bot) =>
        bot.workspace_id === vault
          ? {
              ...bot,
              kanban_workers: workers.get(bot.bot_id) ?? [],
              kanban_runs: [
                ...(byBot.get(bot.bot_id) ?? []),
                ...(bot.card_runs ?? []).filter((run) => !refs.has(run.ref)),
              ],
            }
          : bot,
      );
      const [first, ...rest] = bots;
      if (first && removed.length > 0)
        return { ...result, bots: [{ ...first, kanban_removed: removed }, ...rest] };
      return { ...result, bots };
    },
    async get(botId, signal) {
      if (!uuid(botId)) return invalid("invalid_input");
      const { body, status } = await request(`${base}/${botId}`, "GET", undefined, signal);
      if (
        status !== 200 ||
        !exact(body, ["bot", "chat_status"]) ||
        !row(body.bot) ||
        body.bot.bot_id !== botId ||
        !exact(body.chat_status, ["state", "blockers"]) ||
        !member(body.chat_status.state, [
          "unprepared",
          "prepared",
          "reopenable",
          "archived",
          "transcript_missing",
          "blocked",
          "unavailable",
        ]) ||
        !codes(body.chat_status.blockers)
      )
        return invalid("invalid_response");
      return body as unknown as BotDetail;
    },
    async threads(botId, signal) {
      if (!uuid(botId)) return invalid("invalid_input");
      const { body, status } = await request(`${base}/${botId}/threads`, "GET", undefined, signal);
      if (
        status !== 200 ||
        !exact(body, ["bot_id", "threads", "has_more"]) ||
        body.bot_id !== botId ||
        typeof body.has_more !== "boolean" ||
        !Array.isArray(body.threads) ||
        body.threads.length > 50 ||
        !body.threads.every(
          (item) =>
            exact(item, [
              "session_id",
              "profile_revision",
              "created_at",
              "started",
              "title",
              "archived",
            ]) &&
            uuid(item.session_id) &&
            revision(item.profile_revision) &&
            stamp(item.created_at) &&
            typeof item.started === "boolean" &&
            typeof item.archived === "boolean" &&
            text(item.title, 1024, 0) &&
            [...(item.title as string)].length <= 256 &&
            ![...(item.title as string)].some((character) => character.charCodeAt(0) < 32),
        ) ||
        new Set(body.threads.map((item) => item.session_id)).size !== body.threads.length
      )
        return invalid("invalid_response");
      return body as unknown as BotThreads;
    },
    async files(botId, signal) {
      if (!uuid(botId)) return invalid("invalid_input");
      const { body, status } = await request(`${base}/${botId}/files`, "GET", undefined, signal);
      if (
        status !== 200 ||
        !exact(body, ["bot_id", "files", "state", "reason", "agents", "scanned", "total"]) ||
        body.bot_id !== botId ||
        !Array.isArray(body.files) ||
        body.files.length > 100 ||
        !body.files.every(writtenFile) ||
        !member(body.state, ["ready", "partial"]) ||
        (body.state === "ready") !== (body.reason === "") ||
        (body.reason !== "" && !member(body.reason, FILE_REASONS)) ||
        !Array.isArray(body.agents) ||
        body.agents.length > CHAT_AGENTS.length ||
        !body.agents.every(isChatAgent) ||
        new Set(body.agents).size !== body.agents.length ||
        (body.reason === "agent_chats" && body.agents.length === 0) ||
        (body.state === "ready" && body.agents.length > 0) ||
        !count(body.scanned) ||
        !count(body.total) ||
        body.scanned > body.total ||
        body.total > 51
      )
        return invalid("invalid_response");
      return body as unknown as BotFiles;
    },
    async create(botId, profileId, expectedProfileRevision, workspaceId, signal) {
      if (![botId, profileId, workspaceId].every(uuid) || !revision(expectedProfileRevision))
        return invalid("invalid_input");
      const { body, status } = await request(
        base,
        "POST",
        {
          bot_id: botId,
          profile_id: profileId,
          expected_profile_revision: expectedProfileRevision,
          workspace_id: workspaceId,
        },
        signal,
      );
      if (
        (status !== 200 && status !== 201) ||
        !exact(body, ["bot", "replayed"]) ||
        !row(body.bot) ||
        typeof body.replayed !== "boolean" ||
        body.bot.bot_id !== botId ||
        body.bot.profile_id !== profileId ||
        body.bot.workspace_id !== workspaceId
      )
        return invalid("invalid_response");
      return { bot: body.bot, replayed: body.replayed };
    },
    async chat(bot, signal) {
      const {
        bot_id: botId,
        profile_id: profileId,
        workspace_id: workspaceId,
        chat_session_id: sessionId,
        state_revision: stateRevision,
      } = bot;
      if (![botId, profileId, workspaceId, sessionId].every(uuid) || !revision(stateRevision))
        return invalid("invalid_input");
      const { body, status } = await request(
        `${base}/${botId}/chat`,
        "POST",
        { expected_state_revision: stateRevision },
        signal,
        true,
      );
      if (
        (status !== 200 && status !== 422) ||
        !exact(body, ["bot_id", "state_revision", "preview"]) ||
        body.bot_id !== botId ||
        body.state_revision !== stateRevision
      )
        return invalid("invalid_response");
      const preview = parseProfilePreview(body.preview, status);
      if (
        !preview ||
        preview.profile_id !== profileId ||
        ("bot_memory" in preview && preview.bot_memory?.bot_id !== botId) ||
        ("session_id" in preview &&
          (preview.session_id !== sessionId || preview.workspace_id !== workspaceId))
      )
        return invalid("invalid_response");
      return { bot_id: botId, state_revision: stateRevision, preview };
    },
    async newChat(botId, expectedStateRevision, signal) {
      mutation(botId, expectedStateRevision);
      const result = await request(
        `${base}/${botId}/new-chat`,
        "POST",
        { expected_state_revision: expectedStateRevision },
        signal,
      );
      return changed(result.body, result.status, botId);
    },
    async setDelivery(botId, expectedStateRevision, enabled, signal) {
      mutation(botId, expectedStateRevision);
      if (typeof enabled !== "boolean") return invalid("invalid_input");
      const result = await request(
        `${base}/${botId}/delivery`,
        "POST",
        { expected_state_revision: expectedStateRevision, enabled },
        signal,
      );
      return changed(result.body, result.status, botId);
    },
    async cardRun(botId, body, signal) {
      if (
        !uuid(botId) ||
        !uuid(body.session_id) ||
        !kanbanRef(body.ref) ||
        !member(body.kind, CARD_BIND_KINDS) ||
        (body.thread_id !== null && !uuid(body.thread_id)) ||
        !reviewKey(body.review_key, body.kind)
      )
        return invalid("invalid_input");
      const { body: parsed, status } = await request(
        `${base}/${botId}/card-run`,
        "POST",
        {
          session_id: body.session_id,
          ref: body.ref,
          kind: body.kind,
          thread_id: body.thread_id,
          review_key: body.review_key,
        },
        signal,
      );
      if (
        (status !== 200 && status !== 201) ||
        !exact(parsed, ["run_id", "replayed"]) ||
        !uuid(parsed.run_id) ||
        typeof parsed.replayed !== "boolean"
      )
        return invalid("invalid_response");
      return { run_id: parsed.run_id, replayed: parsed.replayed };
    },
    async remove(botId, expectedStateRevision, signal) {
      mutation(botId, expectedStateRevision);
      const { body, status } = await request(
        `${base}/${botId}`,
        "DELETE",
        { expected_state_revision: expectedStateRevision },
        signal,
      );
      if (
        status !== 200 ||
        !exact(body, ["removed", "bot_id", "paused_routine_ids"]) ||
        body.removed !== true ||
        body.bot_id !== botId ||
        !ids(body.paused_routine_ids)
      )
        return invalid("invalid_response");
      return { removed: true, bot_id: botId, paused_routine_ids: body.paused_routine_ids };
    },
    async reset(workspaceId, signal) {
      if (!uuid(workspaceId)) return invalid("invalid_input");
      const { body, status } = await request(
        `${base}/reset`,
        "POST",
        { workspace_id: workspaceId },
        signal,
      );
      if (
        status !== 200 ||
        !exact(body, ["workspace_id", "removed_bot_ids", "paused_routine_ids"]) ||
        body.workspace_id !== workspaceId ||
        !ids(body.removed_bot_ids) ||
        !ids(body.paused_routine_ids)
      )
        return invalid("invalid_response");
      return {
        workspace_id: workspaceId,
        removed_bot_ids: body.removed_bot_ids,
        paused_routine_ids: body.paused_routine_ids,
      };
    },
  };
}
