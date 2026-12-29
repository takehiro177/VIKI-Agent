import {
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { InventoryApi } from "../../clients/conversations/inventoryApi";
import type { McpServersApi } from "../../clients/conversations/mcpServersApi";
import type { BotsApi } from "../../clients/messaging/botsApi";
import {
  ACCENTS,
  blankProfileDocument,
  type ProfileApi,
  ProfileApiError,
  type ProfileComparison,
  type ProfileDefinition,
  type ProfileDocumentV1,
  type ProfileReceipt,
  type ProfileSummary,
} from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
  type ProfilePreview,
  type ProfileSessionIdentity,
  type ProviderCatalogView,
  type ProviderModelView,
} from "../../clients/profiles/profileLaunchApi";
import { t, tf } from "../../i18n/t";
import { ACCENT_LABELS } from "../../state/accentLabels";
import {
  type AccountAgent,
  agentLabel,
  agentModes,
  CHAT_CAPABILITIES,
  hasOwnAccount,
  isChatAgent,
  runsProfile,
} from "../../state/chatAgents";
import { useReportUnsavedWork } from "../../state/unsavedWork";
import { AgentIcon } from "../AgentMark/AgentMark";
import { Avatar } from "../Avatar/Avatar";
import { AvatarField } from "../Avatar/AvatarField";
import { AgentBotFields, BotAgentHint, BotAgentSelect, type BotAgents } from "../Bots/BotAgent";
import { BotAvatar } from "../Bots/BotAvatar";
import { BotHuesContext } from "../Bots/botHues";
import { seatProfile } from "../Bots/seatBots";
import { TEAM } from "../Bots/team";
import { useBotRows } from "../Bots/useBotRows";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import { LineDiff } from "../Diff/LineDiff";
import { Field } from "../Field/Field";
import { Loading } from "../Loading/Loading";
import type { AccountPicking } from "../Settings/claudeAccounts";
import { valueLabel } from "../Settings/pages";
import { rootScale } from "../Shell/useLayoutMode";
import { BotClaudeAccount } from "./BotClaudeAccount";
import { BotHueField } from "./BotHueField";
import { BotLookField } from "./BotLookField";
import { BotMcpOwn } from "./BotMcpOwn";
import { type BotMcpOffStore, BotMcpServers } from "./BotMcpServers";
import { readConfiguration } from "./mcpServersModel";
import { modelLabel, useConnectionLabels } from "./modelLabel";
import { ProfileBotLink } from "./ProfileBotLink";
import {
  type ClaudeBotChange,
  ClaudeBotSelects,
  ProfileEffortOptions,
  ProfileModelField,
  profileDefaultHelp,
} from "./ProfileModelField";
import { problemText, profileFullKey } from "./profileCopy";
import { typedOverSaved } from "./profileMerge";
import { SEAT_STARTERS, type SeatStarter, starterDocument } from "./seatStarters";
import "./ProfilesView.css";

type Phase = "loading" | "ready" | "error";
type Owner = { api: ProfileApi; archived: boolean; reload: number };
/** The last list read; it stays on screen while the same list is read again. */
type Listed = { api: ProfileApi; archived: boolean; rows: ProfileSummary[] };
type DetailOwner = { api: ProfileApi; profileId: string; reload: number };
type LookSnapshot = {
  api: ProfileApi;
  profileId: string;
  document: ProfileDocumentV1;
  baseline: ProfileDocumentV1;
  archived: boolean;
};
type LookFailure = { api: ProfileApi; profileId: string; operation: number };
type DiscardAction =
  | { kind: "choose"; profileId: string }
  | { kind: "new" }
  | { kind: "starter" | "starterText"; starter: SeatStarter };

const NO_ROWS: readonly ProfileSummary[] = [];

const ERRORS: Record<string, string> = {
  cancelled: "The request was cancelled.",
  invalid_input: "Check the profile fields.",
  invalid_document: "The profile fields are not valid.",
  invalid_response: "The profile service returned an invalid response.",
  response_too_large: "The profile response is too large.",
  not_found: "The profile or revision was not found.",
  conflict: "The profile changed. Select it in the list again, then try once more.",
  command_conflict: "This retry no longer matches the original change.",
  newer_version: "This profile was created by a newer version.",
  unauthorized: "Authentication is required.",
  forbidden_origin: "This window cannot change profiles.",
  avatar_missing: "The avatar is no longer available. Replace or reset it.",
  overloaded: "Profile operations are busy. Try again.",
  intake_timeout: "The profile request timed out.",
  unavailable: "Profiles are unavailable.",
};

function errorMessage(error: unknown): string {
  const code = error instanceof ProfileApiError ? error.code : "unavailable";
  const full = profileFullKey(code);
  if (full) return t(full);
  return ERRORS[code] ?? "Profiles are unavailable.";
}

function isConflict(error: unknown): boolean {
  return error instanceof ProfileApiError && error.code === "conflict";
}

function launchErrorMessage(error: unknown): string {
  if (!(error instanceof ProfileLaunchApiError)) return "Profile launch review is unavailable.";
  const messages: Partial<Record<ProfileLaunchApiError["code"], string>> = {
    workspace_restart_required:
      "Restart VIKI Agent in the selected vault before creating this draft.",
    workspace_unavailable: "The active vault is unavailable.",
    provider_unavailable: "The provider is unavailable.",
    settings_unavailable: "Settings are unavailable.",
    conflict: "The profile or vault changed. Reload before trying again.",
    command_conflict: "This retry no longer matches the original draft request.",
    session_exists: "That draft session already exists.",
    capacity: "The local draft limit has been reached.",
    cancelled: "The launch review was cancelled.",
  };
  return messages[error.code] ?? "Profile launch review is unavailable.";
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

interface ExecutionFieldGroup {
  key: string;
  labelKey:
    | "profiles.execution.context"
    | "profiles.execution.nativeAssets"
    | "profiles.execution.requiredTools"
    | "profiles.execution.deniedTools"
    | "profiles.execution.memory"
    | "profiles.execution.limits";
  value: (document: ProfileDocumentV1) => unknown;
  isSet: (document: ProfileDocumentV1) => boolean;
  clear: (document: ProfileDocumentV1) => ProfileDocumentV1;
  note?: string;
}

const EXECUTION_FIELD_GROUPS: readonly ExecutionFieldGroup[] = [
  {
    key: "context.items",
    labelKey: "profiles.execution.context",
    value: (document) => document.context.items,
    isSet: (document) => document.context.items.length > 0,
    clear: (document) => ({ ...document, context: { items: [] } }),
  },
  {
    key: "native_assets",
    labelKey: "profiles.execution.nativeAssets",
    value: (document) => document.native_assets,
    isSet: (document) => document.native_assets.length > 0,
    clear: (document) => ({ ...document, native_assets: [] }),
  },
  {
    key: "tools.required",
    labelKey: "profiles.execution.requiredTools",
    value: (document) => document.tools.required,
    isSet: (document) => document.tools.required.length > 0,
    clear: (document) => ({ ...document, tools: { ...document.tools, required: [] } }),
    note: "VIKI cannot enforce this, so it blocks launch.",
  },
  {
    key: "tools.denied",
    labelKey: "profiles.execution.deniedTools",
    value: (document) => document.tools.denied,
    isSet: (document) => document.tools.denied.length > 0,
    clear: (document) => ({ ...document, tools: { ...document.tools, denied: [] } }),
    note: "VIKI cannot enforce this, so it blocks launch.",
  },
  {
    key: "memory",
    labelKey: "profiles.execution.memory",
    value: (document) => document.memory,
    isSet: (document) =>
      document.memory.mode !== "provider_inherited" || document.memory.sources.length > 0,
    clear: (document) => ({ ...document, memory: { mode: "provider_inherited", sources: [] } }),
  },
  {
    key: "limits",
    labelKey: "profiles.execution.limits",
    value: (document) => document.limits,
    isSet: (document) => Object.values(document.limits).some((value) => value !== null),
    clear: (document) => ({
      ...document,
      limits: {
        timeout_seconds: null,
        max_root_tasks: null,
        token_budget: null,
        currency_budget: null,
      },
    }),
  },
];

function clearUnsupportedFields(document: ProfileDocumentV1): ProfileDocumentV1 {
  return EXECUTION_FIELD_GROUPS.reduce((current, group) => group.clear(current), document);
}

function profileValue(field: string, value: unknown, label: (model: string) => string): string {
  if (field === "runtime.model") {
    return typeof value === "string" ? label(value) : t("profiles.model.appDefault");
  }
  return json(value);
}

function executionFieldReason(
  key: string,
  preview: ProfilePreview | null,
  permissionMode: string | null,
): string {
  if (!preview) return t("profiles.notEvaluated");
  const rows = preview.fields.filter((row) => row.field === key || row.field.startsWith(`${key}.`));
  if (rows.length === 0) return t("profiles.notEvaluated");
  const problems = rows
    .filter((row) => row.status !== "supported")
    .map((row) =>
      problemText(row.field, {
        reason: row.reason,
        permissionMode: row.field === "runtime.permission_mode" ? permissionMode : null,
      }),
    );
  return problems.length === 0 ? t("profiles.available") : problems.join(" ");
}

/** The names of a profile's own MCP servers; null when the stored value is not a list this app can
 * read (it still blocks launch). */
function ownServerNames(value: Record<string, unknown> | null): readonly string[] | null {
  if (value === null) return [];
  return readConfiguration(value)?.map((draft) => draft.name) ?? null;
}

// Bounds match src/viki_agent/profiles/profile_document.py's byte limits (UTF-8), not the fields' UTF-16 maxLength.
const NAME_MAX_BYTES = 128;
const PURPOSE_MAX_BYTES = 2048;
const INSTRUCTIONS_MAX_BYTES = 65_536;

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function oversizedField(document: ProfileDocumentV1): { field: string; limit: number } | null {
  if (byteLength(document.identity.name) > NAME_MAX_BYTES)
    return { field: "Name", limit: NAME_MAX_BYTES };
  if (byteLength(document.identity.purpose) > PURPOSE_MAX_BYTES)
    return { field: "Purpose", limit: PURPOSE_MAX_BYTES };
  if (byteLength(document.instructions) > INSTRUCTIONS_MAX_BYTES)
    return { field: "Instructions", limit: INSTRUCTIONS_MAX_BYTES };
  return null;
}

function sameProviderObservation(
  capabilities: ProviderCatalogView,
  models: ProviderModelView,
): boolean {
  return (
    capabilities.provider === models.provider &&
    capabilities.adapter_version === models.adapter_version &&
    capabilities.native_version === models.native_version &&
    capabilities.observed_at === models.observed_at &&
    capabilities.catalog_key === models.catalog_key
  );
}

// The overview can grow in stages as the Bot's settings arrive. Keep it
// visible alongside the focused row. While editing, scroll only the list.
function keepBotRowVisible(row: HTMLButtonElement | null) {
  const list = row?.parentElement;
  if (!row || !list || typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(() => {
    const focused = list.querySelector(":focus");
    const options = { block: "nearest", container: focused ? "all" : "nearest" } as const;
    (focused ?? row).scrollIntoView(options);
    if (focused === row) {
      list
        .closest(".bot-settings")
        ?.querySelector(".profile-overview")
        ?.scrollIntoView({ block: "nearest" });
    }
  });
  observer.observe(list);
  return () => observer.disconnect();
}

export function ProfilesView({
  api,
  launchApi,
  workspaceId,
  workspaces,
  onPrepared,
  roleAgents,
  onRole,
  initialSelectedId,
  bots,
  onOpenBot,
  onOpenBotChat,
  botSettings = false,
  sections,
  agents,
  title = "Profiles",
  defaultModel,
  defaultMode,
  accountPicking,
  inventoryApi,
  mcpServersApi,
  mcpOff,
}: {
  api: ProfileApi;
  title?: string;
  launchApi?: ProfileLaunchApi;
  workspaceId?: string;
  workspaces?: readonly WorkspaceJson[];
  initialSelectedId?: string;
  bots?: BotsApi;
  botSettings?: boolean;
  /** The Bots page's section buttons, drawn under the head. */
  sections?: ReactNode;
  agents?: BotAgents | null;
  defaultModel?: string | null;
  defaultMode?: unknown;
  /** Bot settings' Claude account select; absent while no extra account runs this launch. */
  accountPicking?: AccountPicking | null;
  onOpenBot?(botId: string): void;
  /** Bot settings' MCP servers section: opens the chat of the Bot with this id. */
  onOpenBotChat?(botId: string): void;
  /** Bot settings' MCP servers section: the live read of the Bot's chat. */
  inventoryApi?: InventoryApi;
  /** Bot settings' MCP servers section: reconnects a server before it is read again. */
  mcpServersApi?: McpServersApi;
  /** Bot settings' per-server switches. Without it the section is not drawn. */
  mcpOff?: BotMcpOffStore;
  roleAgents?: readonly AccountAgent[];
  /** Opens an ordinary, editable chat. Bot authority and model settings stay here. */
  onRole?(agent: AccountAgent, context: string): void;
  /** The prepared session and the identity it is bound to, from the prepare answer itself. */
  onPrepared?(sessionId: string, identity: ProfileSessionIdentity | null): void;
}): ReactElement {
  const { set: setBotLook } = useContext(BotHuesContext);
  const [showArchived, setShowArchived] = useState(false);
  const [listed, setListed] = useState<Listed | null>(null);
  const [listPhase, setListPhase] = useState<Phase>("loading");
  const [listError, setListError] = useState("");
  const [listOwner, setListOwner] = useState<Owner | null>(null);
  const [listReload, setListReload] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [storedDefinition, setDefinition] = useState<ProfileDefinition | null>(null);
  const [detailOwner, setDetailOwner] = useState<DetailOwner | null>(null);
  const [detailPhase, setDetailPhase] = useState<Phase>("ready");
  const [detailError, setDetailError] = useState("");
  const [detailReload, setDetailReload] = useState(0);
  const [document, setDocument] = useState<ProfileDocumentV1 | null>(null);
  const [baseline, setBaseline] = useState<ProfileDocumentV1 | null>(null);
  const [newId, setNewId] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState("");
  const [lookFailure, setLookFailure] = useState<LookFailure | null>(null);
  const [removingMcp, setRemovingMcp] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const [pendingDiscard, setPendingDiscard] = useState<DiscardAction | null>(null);
  const [leftRevision, setLeftRevision] = useState("1");
  const [rightRevision, setRightRevision] = useState("1");
  const [comparison, setComparison] = useState<ProfileComparison | null>(null);
  const [compareError, setCompareError] = useState("");
  const [catalog, setCatalog] = useState<ProviderCatalogView | null>(null);
  const [models, setModels] = useState<ProviderModelView | null>(null);
  const [evidencePhase, setEvidencePhase] = useState<"unknown" | "loading" | "ready" | "error">(
    "unknown",
  );
  const [evidenceRetry, setEvidenceRetry] = useState(0);
  const evidenceRetryRef = useRef(0);
  const [preview, setPreview] = useState<ProfilePreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [preparing, setPreparing] = useState(false);
  const listGeneration = useRef(0);
  const detailGeneration = useRef(0);
  const mutationGeneration = useRef(0);
  // The generation a running Bot settings row save started in; null when none runs.
  const rowSave = useRef<number | null>(null);
  // Keep progress and errors next to the picks only for their own generation.
  const runtimeSave = useRef<number | null>(null);
  const [rowSaving, setRowSavingState] = useState(false);
  const mutationApi = useRef(api);
  const previewGeneration = useRef(0);
  const previewController = useRef<AbortController | null>(null);
  const launchApiRef = useRef(launchApi);
  const previewIds = useRef<{ key: string; commandId: string; sessionId: string } | null>(null);
  const compareGeneration = useRef(0);
  const compareController = useRef<AbortController | null>(null);
  const detailController = useRef<AbortController | null>(null);
  const command = useRef<{ key: string; id: string } | null>(null);
  // Kept with its command until a refresh, so pressing again gets the first copy's receipt.
  const duplicateTarget = useRef<{ key: string; id: string; commandId: string } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const lookSnapshot = useRef<LookSnapshot | null>(null);
  const lookResetOperation = useRef(0);
  const currentProfileRef = useRef({ api, profileId: selectedId, botSettings });
  const lookDraftGateRef = useRef({ api, profileId: selectedId, disabled: false, botSettings });
  currentProfileRef.current = { api, profileId: selectedId, botSettings };

  // Entry focus is the view's own, as in every non-chat view.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  if (mutationApi.current !== api) {
    mutationApi.current = api;
    ++mutationGeneration.current;
    ++compareGeneration.current;
    compareController.current?.abort();
    ++lookResetOperation.current;
  }
  if (launchApiRef.current !== launchApi) {
    launchApiRef.current = launchApi;
    ++previewGeneration.current;
    previewController.current?.abort();
  }

  useEffect(() => {
    const owner = api;
    ++lookResetOperation.current;
    setLookFailure(null);
    setMutating(false);
    setMutationError("");
    return () => {
      if (mutationApi.current === owner) {
        ++mutationGeneration.current;
        ++compareGeneration.current;
        compareController.current?.abort();
      }
    };
  }, [api]);

  const definition =
    detailOwner?.api === api &&
    detailOwner.profileId === selectedId &&
    detailOwner.reload === detailReload
      ? storedDefinition
      : null;
  const botAgents = botSettings && workspaceId && bots ? agents : null;
  const [botReload, setBotReload] = useState(0);
  const refreshBots = () => setBotReload((value) => value + 1);
  const team = useBotRows(
    selectedId || botAgents ? bots : null,
    botReload,
    json([selectedId, workspaceId]),
  );
  const [archiveFor, setArchiveFor] = useState<ProfileDefinition | null>(null);
  // A profile can serve Bots in more than one vault. Its link opens this vault's Bot,
  // but archiving affects every vault, including any routines shared by those rows.
  const linked =
    team.state === "ready" && definition && !newId
      ? team.bots.filter((row) => row.profile_id === definition.profile_id)
      : [];
  const names = linked.map((row) => {
    const name =
      row.profile && definition && row.profile.revision >= definition.revision
        ? row.profile.identity.name
        : definition?.document.identity.name;
    return linked.length > 1 && row.workspace?.name ? `${name} (${row.workspace.name})` : name;
  });
  const routines = new Set(linked.flatMap((row) => row.routine_ids)).size;
  const botNames = names.join(", ");
  const users =
    routines === 0
      ? botNames
      : tf(routines === 1 ? "profiles.usedByOne" : "profiles.usedByMany", {
          bots: botNames,
          count: routines,
        });
  const usage = users ? <p className="bot-agent-hint">{tf("profiles.usedBy", { users })}</p> : null;
  const botOf = (id: string) =>
    team.state === "ready"
      ? team.bots.find((bot) => bot.profile_id === id && bot.workspace_id === workspaceId)
      : undefined;
  const bot = definition && !newId ? botOf(definition.profile_id) : undefined;
  const picked = bot && botAgents?.picked?.get(bot.bot_id);
  const botAgent = hasOwnAccount(picked) ? picked : null;
  const initialMode = botAgent
    ? agentModes(botAgent).find(([key]) => key === CHAT_CAPABILITIES[botAgent].botMode)?.[1]
    : null;
  const readingAgent = botAgents && !newId && team.state === "loading";
  const unknownAgent = botAgents && !newId && (team.state === "error" || !botAgents.picked);
  const showClaude = !botAgent && !readingAgent && !unknownAgent;
  const claudeBot = !!(
    botAgents &&
    bot &&
    showClaude &&
    definition &&
    runsProfile(definition.document.runtime.provider)
  );
  const providerName = showClaude ? (document?.runtime.provider ?? null) : null;
  const evidenceProfile = definition?.profile_id ?? null;
  const evidenceRevision = definition?.revision ?? null;
  const isConnectionRef = (value: unknown): boolean =>
    typeof value === "string" && value.startsWith("viki-llm/");
  // Names load for Bot choices, and for a saved, draft or compared ref in either view.
  const connections = useConnectionLabels(
    (showClaude &&
      ((botSettings && document !== null) ||
        isConnectionRef(definition?.document.runtime.model) ||
        isConnectionRef(document?.runtime.model))) ||
      Boolean(
        comparison?.changes.some(
          (change) =>
            change.field === "runtime.model" &&
            (isConnectionRef(change.before) || isConnectionRef(change.after)),
        ),
      ),
    newId ?? selectedId,
  );
  const modelText = (model: string): string =>
    modelLabel(model, models, connections.labels, t("profiles.model.connected"));
  useEffect(() => {
    const retry = evidenceRetry;
    const mine = ++previewGeneration.current;
    previewController.current?.abort();
    setCatalog(null);
    setModels(null);
    setPreview(null);
    setPreviewError("");
    setPreparing(false);
    if (!launchApi || !providerName || !evidenceProfile || !evidenceRevision || !workspaceId) {
      setEvidencePhase("unknown");
      return;
    }
    if (!runsProfile(providerName)) {
      // No adapter evidence exists for this runtime; let prepare's own refusal show the blocker.
      setEvidencePhase("ready");
      return;
    }
    const controller = new AbortController();
    previewController.current = controller;
    setEvidencePhase("loading");
    Promise.all([
      launchApi.capabilities(providerName, controller.signal),
      launchApi.models(providerName, controller.signal),
    ]).then(
      ([capabilities, providerModels]) => {
        if (
          mine !== previewGeneration.current ||
          retry !== evidenceRetryRef.current ||
          launchApiRef.current !== launchApi
        )
          return;
        if (!sameProviderObservation(capabilities, providerModels)) {
          setPreviewError(
            "Provider evidence changed while it was being reviewed. Reload the profile.",
          );
          setEvidencePhase("error");
          return;
        }
        setCatalog(capabilities);
        setModels(providerModels);
        setEvidencePhase("ready");
      },
      (error) => {
        if (
          mine !== previewGeneration.current ||
          retry !== evidenceRetryRef.current ||
          controller.signal.aborted
        )
          return;
        setPreviewError(launchErrorMessage(error));
        setEvidencePhase("error");
      },
    );
    return () => {
      controller.abort();
      if (previewGeneration.current === mine) ++previewGeneration.current;
    };
  }, [evidenceProfile, evidenceRevision, evidenceRetry, launchApi, providerName, workspaceId]);

  useEffect(() => {
    const mine = ++listGeneration.current;
    const controller = new AbortController();
    setListPhase("loading");
    setListError("");
    setListOwner({ api, archived: showArchived, reload: listReload });
    api.list(showArchived, controller.signal).then(
      (result) => {
        if (mine !== listGeneration.current) return;
        setListed({ api, archived: showArchived, rows: result });
        setListPhase("ready");
      },
      (error) => {
        if (mine !== listGeneration.current || controller.signal.aborted) return;
        setListError(errorMessage(error));
        setListPhase("error");
      },
    );
    return () => {
      controller.abort();
      if (listGeneration.current === mine) ++listGeneration.current;
    };
  }, [api, showArchived, listReload]);

  useEffect(() => {
    const mine = ++detailGeneration.current;
    detailController.current?.abort();
    if (!selectedId) return;
    const controller = new AbortController();
    detailController.current = controller;
    setDetailOwner({ api, profileId: selectedId, reload: detailReload });
    setDefinition(null);
    setDocument(null);
    setBaseline(null);
    setDetailPhase("loading");
    setDetailError("");
    api.get(selectedId, undefined, controller.signal).then(
      (result) => {
        if (mine !== detailGeneration.current || result.profile_id !== selectedId) return;
        setDefinition(result);
        setDocument(result.document);
        setBaseline(result.document);
        setLeftRevision(String(result.revision));
        setRightRevision(String(result.current_revision));
        setDetailPhase("ready");
      },
      (error) => {
        if (mine !== detailGeneration.current || controller.signal.aborted) return;
        setDetailError(errorMessage(error));
        setDetailPhase("error");
      },
    );
    return () => {
      controller.abort();
      if (detailGeneration.current === mine) ++detailGeneration.current;
    };
  }, [api, detailReload, selectedId]);

  const ownedList =
    listOwner?.api === api &&
    listOwner.archived === showArchived &&
    listOwner.reload === listReload;
  const visibleRows =
    listed?.api === api && listed.archived === showArchived ? listed.rows : NO_ROWS;
  const visibleListPhase = ownedList ? listPhase : "loading";
  // Open a single Bot directly. Keep a profile draft or explicit selection intact.
  useEffect(() => {
    const only = visibleRows.length === 1 ? visibleRows[0] : undefined;
    if (botAgents && !showArchived && !selectedId && !newId && only) setSelectedId(only.profile_id);
  }, [botAgents, visibleRows, showArchived, selectedId, newId]);

  const overviewRef = useRef<HTMLElement>(null);
  const revealSelection = useRef(false);
  useLayoutEffect(() => {
    const overview = overviewRef.current;
    if (!definition || !overview || !revealSelection.current) return;
    revealSelection.current = false;
    const view = overview.closest(".app-view");
    if (!view) return;
    const bounds = view.getBoundingClientRect();
    const box = overview.getBoundingClientRect();
    if (box.top < bounds.top || box.bottom > bounds.bottom)
      view.scrollTop += (box.top - bounds.top) / rootScale();
  }, [definition]);

  function requestDiscard(action: DiscardAction): void {
    if (dirty) setPendingDiscard(action);
    else performDiscard(action);
  }

  function performDiscard(action: DiscardAction): void {
    if (action.kind === "choose") choose(action.profileId);
    else if (action.kind === "new") createNew();
    else if (action.kind === "starterText") applyStarterText(action.starter);
    else startFrom(action.starter);
  }

  function choose(profileId: string): void {
    revealSelection.current = botSettings;
    ++lookResetOperation.current;
    setLookFailure(null);
    ++previewGeneration.current;
    previewController.current?.abort();
    ++compareGeneration.current;
    compareController.current?.abort();
    ++mutationGeneration.current;
    setMutating(false);
    setNewId(null);
    setMutationError("");
    setComparison(null);
    setCompareError("");
    command.current = null;
    if (profileId === selectedId) {
      setDetailReload((value) => value + 1);
      return;
    }
    setSelectedId(profileId);
  }

  function createNew(): void {
    ++lookResetOperation.current;
    setLookFailure(null);
    ++previewGeneration.current;
    previewController.current?.abort();
    ++compareGeneration.current;
    compareController.current?.abort();
    ++mutationGeneration.current;
    setMutating(false);
    ++detailGeneration.current;
    detailController.current?.abort();
    const id = crypto.randomUUID();
    setSelectedId(null);
    setDefinition(null);
    setNewId(id);
    setDocument(blankProfileDocument());
    setBaseline(blankProfileDocument());
    setDetailPhase("ready");
    setDetailError("");
    setMutationError("");
    setComparison(null);
    setCompareError("");
    command.current = null;
  }

  /** A new profile only: replaces the draft with `starter`'s seat. */
  function startFrom(starter: SeatStarter): void {
    if (!newId) return;
    const next = starterDocument(starter);
    setDocument(next);
    setBaseline(next);
    setMutationError("");
  }

  /** A seat profile takes its starter's Purpose and Instructions; every other field stays. */
  function applyStarterText({ purpose, instructions }: SeatStarter): void {
    setDocument((current) =>
      current ? { ...current, identity: { ...current.identity, purpose }, instructions } : current,
    );
  }

  function commandId(operation: string, payload: unknown): string {
    const key = json([operation, payload]);
    if (command.current?.key !== key) command.current = { key, id: crypto.randomUUID() };
    return command.current.id;
  }

  /** Two revisions compared belong to the profile as it stood; a copy or a new revision has others. */
  function dropComparison(): void {
    ++compareGeneration.current;
    compareController.current?.abort();
    setComparison(null);
    setCompareError("");
  }

  function refresh(profileId: string): void {
    ++lookResetOperation.current;
    setLookFailure(null);
    dropComparison();
    setNewId(null);
    setSelectedId(profileId);
    setListReload((value) => value + 1);
    setDetailReload((value) => value + 1);
    command.current = null;
    duplicateTarget.current = null;
  }

  /** `target` is the document to save; the form's own working document by default. */
  async function save(target: ProfileDocumentV1 | null = document): Promise<void> {
    if (!target || (!newId && !definition)) return;
    runtimeSave.current = null;
    const oversized = oversizedField(target);
    if (oversized) {
      setMutationError(`${oversized.field} is over ${oversized.limit} bytes.`);
      return;
    }
    const payload = newId
      ? { profile_id: newId, document: target }
      : { profile_id: definition?.profile_id, revision: definition?.revision, document: target };
    const mine = ++mutationGeneration.current;
    setMutating(true);
    setMutationError("");
    try {
      const id = commandId(newId ? "create" : "revise", payload);
      const receipt = newId
        ? await api.create(newId, id, target)
        : definition
          ? await api.revise(definition.profile_id, id, definition.revision, target)
          : null;
      if (!receipt || mine !== mutationGeneration.current || mutationApi.current !== api) return;
      refresh(receipt.profile_id);
    } catch (error) {
      if (mine !== mutationGeneration.current || mutationApi.current !== api) return;
      if (!definition || newId || !isConflict(error)) {
        setMutationError(errorMessage(error));
        // With no answer a new profile may be saved: the list then has it to select.
        if (
          newId &&
          error instanceof ProfileApiError &&
          (error.status === 0 || error.code === "intake_timeout")
        )
          setListReload((value) => value + 1);
        return;
      }
      const read = await keepTyped(definition.profile_id, document ?? target);
      if (mine !== mutationGeneration.current || mutationApi.current !== api) return;
      if (!read) setMutationError(t("profiles.conflict.unread"));
      // Remove all is a choice on a clean form, not something typed.
      else if (target !== document) setMutationError(t("profiles.conflict.pick"));
    } finally {
      if (mine === mutationGeneration.current && mutationApi.current === api) setMutating(false);
    }
  }

  /** A Bot settings row save (Add, Remove, Edit) holds the whole view busy, from its click until
   * its re-read is over: Save revision, the list, New and the other actions are off, so nothing
   * else can change the selection or send a revision under it. `mutationGeneration` is bumped once
   * at the start; a choice, a mutation or another client taking over bumps it again, and the
   * re-read then answers for nobody. */
  function setRowSaving(busy: boolean): void {
    setRowSavingState(busy);
    if (busy) {
      rowSave.current = ++mutationGeneration.current;
      setMutating(true);
      return;
    }
    const mine = rowSave.current;
    rowSave.current = null;
    if (mine !== null && mine === mutationGeneration.current && mutationApi.current === api)
      setMutating(false);
  }

  /** Makes `saved` the revision this form edits; `working` gives the form's own document. */
  function takeSaved(
    saved: ProfileDefinition,
    working: (current: ProfileDocumentV1 | null) => ProfileDocumentV1 | null,
  ): void {
    setDefinition(saved);
    setBaseline(saved.document);
    setDocument(working);
    dropComparison();
    setLeftRevision(String(saved.revision));
    setRightRevision(String(saved.current_revision));
    setListReload((value) => value + 1);
    command.current = null;
  }

  /** The saved profile after a save was refused because it changed elsewhere; null when it could
   * not be read or this view has moved on. */
  async function readSaved(profileId: string): Promise<ProfileDefinition | null> {
    const mine = mutationGeneration.current;
    try {
      const saved = await api.get(profileId);
      const current = currentProfileRef.current;
      return mine === mutationGeneration.current &&
        current.api === api &&
        current.profileId === profileId
        ? saved
        : null;
    } catch {
      return null;
    }
  }

  /** After a refused save: the form edits the saved revision, with everything in `typed` that
   * differs from the old one laid over it. Nothing is sent; the next save is the user's own. False
   * when `readSaved` has nothing. */
  async function keepTyped(profileId: string, typed: ProfileDocumentV1): Promise<boolean> {
    const saved = await readSaved(profileId);
    if (!saved || !baseline) return false;
    const { document: merged, both } = typedOverSaved(baseline, typed, saved.document);
    takeSaved(saved, () => merged);
    if (json(merged) === json(saved.document)) setMutationError("");
    else if (saved.archived) setMutationError(t("profiles.conflict.archived"));
    else if (both.length === 0) setMutationError(t("profiles.conflict.kept"));
    else
      setMutationError(
        tf("profiles.conflict.both", { parts: both.map((label) => t(label)).join(", ") }),
      );
    return true;
  }

  /** The row save already saved one revision. The form becomes what it would be had the profile
   * always carried that server list: the saved definition and the baseline are that revision, and
   * only the working document's tools.mcp_configuration is replaced, so every other unsaved edit
   * stays and the next Save revision passes. The receipt carries no document, so the saved
   * revision is read again. It changes nothing unless the receipt's profile is the one now chosen
   * (read from a ref, before the read and after it). refresh() is not used: it resets the working
   * document. The busy state is the row save's own and ends with it. */
  async function rebaseOnSaved(receipt: ProfileReceipt): Promise<boolean> {
    const chosen = (): boolean =>
      currentProfileRef.current.api === api &&
      currentProfileRef.current.profileId === receipt.profile_id;
    if (!chosen()) return true;
    const mine = mutationGeneration.current;
    setMutationError("");
    try {
      const saved = await api.get(receipt.profile_id, receipt.revision);
      if (mine !== mutationGeneration.current || mutationApi.current !== api || !chosen())
        return true;
      takeSaved(saved, (current) =>
        current
          ? {
              ...current,
              tools: {
                ...current.tools,
                mcp_configuration: saved.document.tools.mcp_configuration,
              },
            }
          : current,
      );
      return true;
    } catch {
      // The row that saved says so, unless this view has moved on.
      return mine !== mutationGeneration.current || mutationApi.current !== api;
    }
  }

  async function removeAllMcp(): Promise<void> {
    setRemovingMcp(null);
    if (!document) return;
    await save({ ...document, tools: { ...document.tools, mcp_configuration: null } });
  }

  async function toggleArchived(): Promise<void> {
    if (!definition) return;
    const archived = !definition.archived;
    const payload = {
      profile_id: definition.profile_id,
      state_revision: definition.state_revision,
      archived,
    };
    const mine = ++mutationGeneration.current;
    setMutating(true);
    setMutationError("");
    try {
      const id = commandId("archive", payload);
      const receipt = await api.archive(
        definition.profile_id,
        id,
        definition.state_revision,
        archived,
      );
      if (mine !== mutationGeneration.current || mutationApi.current !== api) return;
      if (dirty) {
        // Text typed before the profile was archived elsewhere stays in the form.
        setDefinition({ ...definition, archived, state_revision: receipt.state_revision });
        setListReload((value) => value + 1);
      } else refresh(definition.profile_id);
    } catch (error) {
      if (mine === mutationGeneration.current && mutationApi.current === api)
        setMutationError(errorMessage(error));
    } finally {
      if (mine === mutationGeneration.current && mutationApi.current === api) setMutating(false);
    }
  }

  async function duplicate(): Promise<void> {
    if (!definition) return;
    const targetKey = json([definition.profile_id, definition.revision]);
    if (duplicateTarget.current?.key !== targetKey)
      duplicateTarget.current = {
        key: targetKey,
        id: crypto.randomUUID(),
        commandId: crypto.randomUUID(),
      };
    const target = duplicateTarget.current;
    const mine = ++mutationGeneration.current;
    setMutating(true);
    setMutationError("");
    try {
      const receipt = await api.duplicate(
        definition.profile_id,
        target.commandId,
        definition.revision,
        target.id,
        "claude",
      );
      if (mine === mutationGeneration.current && mutationApi.current === api)
        refresh(receipt.profile_id);
    } catch (error) {
      if (mine === mutationGeneration.current && mutationApi.current === api)
        setMutationError(errorMessage(error));
    } finally {
      if (mine === mutationGeneration.current && mutationApi.current === api) setMutating(false);
    }
  }

  async function compare(): Promise<void> {
    if (!definition) return;
    const mine = ++compareGeneration.current;
    compareController.current?.abort();
    const controller = new AbortController();
    compareController.current = controller;
    setCompareError("");
    setComparison(null);
    try {
      const result = await api.compare(
        definition.profile_id,
        Number(leftRevision),
        Number(rightRevision),
        controller.signal,
      );
      if (mine === compareGeneration.current && mutationApi.current === api) setComparison(result);
    } catch (error) {
      if (
        mine === compareGeneration.current &&
        mutationApi.current === api &&
        !controller.signal.aborted
      )
        setCompareError(errorMessage(error));
    }
  }

  async function createDraft(): Promise<void> {
    if (!launchApi || !workspaceId || !definition || definition.archived) return;
    const key = json([definition.profile_id, definition.revision, workspaceId]);
    if (previewIds.current?.key !== key) {
      previewIds.current = {
        key,
        commandId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
      };
    }
    const ids = previewIds.current;
    const mine = ++previewGeneration.current;
    previewController.current?.abort();
    const controller = new AbortController();
    previewController.current = controller;
    setPreparing(true);
    setPreview(null);
    setPreviewError("");
    try {
      const result = await launchApi.prepare(
        definition.profile_id,
        ids.commandId,
        ids.sessionId,
        definition.revision,
        workspaceId,
        controller.signal,
      );
      if (mine !== previewGeneration.current || launchApiRef.current !== launchApi) return;
      setPreview(result);
      if ("session_id" in result) {
        previewIds.current = null;
        onPrepared?.(result.session_id, result.identity ?? null);
      }
    } catch (error) {
      if (mine !== previewGeneration.current || controller.signal.aborted) return;
      setPreviewError(launchErrorMessage(error));
    } finally {
      if (mine === previewGeneration.current && launchApiRef.current === launchApi)
        setPreparing(false);
    }
  }

  const profileId = newId ?? definition?.profile_id ?? null;
  const seat =
    definition && !newId ? TEAM.find((s) => s.profileId === definition.profile_id) : undefined;
  const starter = seat?.starter;
  const purposeDiffers = Boolean(
    starter && definition && definition.document.identity.purpose !== starter.purpose,
  );
  const instructionsDiffer = Boolean(
    starter && definition && definition.document.instructions !== starter.instructions,
  );
  const missingSeats =
    bots &&
    !showArchived &&
    visibleListPhase === "ready" &&
    (workspaces ?? []).some(
      (workspace) =>
        workspace.workspace_id === workspaceId &&
        workspace.kind === "vault" &&
        workspace.persistent,
    ) &&
    TEAM.some((s) => seatProfile(visibleRows, s) === null);
  const seatNote = missingSeats ? (
    <p className="profiles-note" role="note">
      {t("bots.config.missingSeats")}
    </p>
  ) : null;
  const dirty = Boolean(document && baseline && json(baseline) !== json(document));
  // App asks before leaving the view on the same signal.
  useReportUnsavedWork("profile", dirty);

  const runtimeDisabled =
    dirty ||
    mutating ||
    rowSaving ||
    !!definition?.archived ||
    !botAgents?.writable ||
    botAgents.pending !== null;
  const runtimeStatus = claudeBot && runtimeSave.current === mutationGeneration.current;

  async function changeClaudeRuntime(change: ClaudeBotChange): Promise<void> {
    if (!claudeBot || !definition || runtimeDisabled || rowSave.current !== null) return;
    const { profile_id, revision, document } = definition;
    const target = { ...document, runtime: { ...document.runtime, ...change } };
    const listAtStart = listGeneration.current;
    setRowSaving(true);
    const mine = mutationGeneration.current;
    runtimeSave.current = mine;
    const current = () =>
      mine === mutationGeneration.current &&
      currentProfileRef.current.api === api &&
      currentProfileRef.current.profileId === profile_id &&
      currentProfileRef.current.botSettings;
    setMutationError("");
    try {
      const id = commandId("revise", { profile_id, revision, document: target });
      const receipt = await api.revise(profile_id, id, revision, target);
      if (!current() || receipt.profile_id !== profile_id) return;
      // The clean form sent this exact document. Apply its receipt in place so the next
      // choice uses the new revision even when the profile service goes offline.
      const saved = { ...receipt, current_revision: receipt.revision };
      setDefinition({ ...definition, ...saved, document: target });
      setBaseline(target);
      setDocument(target);
      // A list requested before this save can still return the previous revision.
      if (visibleListPhase === "loading" || listAtStart !== listGeneration.current) {
        setListReload((value) => value + 1);
      } else {
        setListed(
          (list) =>
            list && {
              ...list,
              rows: list.rows.map((row) =>
                row.profile_id === profile_id ? { ...row, ...saved, runtime: target.runtime } : row,
              ),
            },
        );
      }
      ++compareGeneration.current;
      compareController.current?.abort();
      setComparison(null);
      setCompareError("");
      setLeftRevision(String(receipt.revision));
      setRightRevision(String(receipt.revision));
      command.current = null;
    } catch (error) {
      if (!current()) return;
      const saved = isConflict(error) ? await readSaved(profile_id) : null;
      if (!current()) return;
      if (saved) takeSaved(saved, () => saved.document);
      setMutationError(saved ? t("profiles.conflict.pick") : errorMessage(error));
    } finally {
      if (rowSave.current === mine) setRowSaving(false);
    }
  }

  function retryModels() {
    setEvidenceRetry((value) => {
      const next = value + 1;
      evidenceRetryRef.current = next;
      return next;
    });
  }

  // The Workspaces fieldset's own checkbox rows: persistent vaults only. An allowlisted id
  // naming a listed but non-persistent workspace still renders as "Unknown workspace" below,
  // so it can be unchecked.
  const shownWorkspaces = (workspaces ?? []).filter(
    (workspace) => workspace.kind === "vault" && workspace.persistent,
  );
  const modelsForField =
    evidencePhase === "loading" ? "loading" : evidencePhase === "error" ? "failed" : models;
  const permissionMode = document?.runtime.permission_mode ?? null;
  const ownServers = document ? ownServerNames(document.tools.mcp_configuration) : [];
  const hasOwnMcp = ownServers === null || ownServers.length > 0;
  // The launch review's reason for this field, shown beside the row once a review has one.
  const mcpReason = preview?.fields.some(
    (row) =>
      row.field === "tools.mcp_configuration" || row.field.startsWith("tools.mcp_configuration."),
  )
    ? executionFieldReason("tools.mcp_configuration", preview, permissionMode)
    : null;
  const mode =
    typeof defaultMode === "string" ? valueLabel("chat.default_mode", defaultMode) : null;
  const inherited = mode
    ? tf("profiles.permission.inherited", { mode })
    : t("profiles.permission.default");
  const permissionLabel =
    permissionMode === null
      ? inherited
      : permissionMode === "plan"
        ? t("profiles.permission.plan")
        : problemText("runtime.permission_mode", { permissionMode });

  const loadedLook =
    botSettings &&
    !newId &&
    selectedId &&
    definition?.profile_id === selectedId &&
    document &&
    baseline
      ? {
          api,
          profileId: selectedId,
          document,
          baseline,
          archived: definition.archived,
        }
      : null;
  if (loadedLook) lookSnapshot.current = loadedLook;
  const retainedLook =
    botSettings &&
    !newId &&
    selectedId &&
    lookSnapshot.current?.api === api &&
    lookSnapshot.current.profileId === selectedId
      ? lookSnapshot.current
      : null;
  const activeLook = loadedLook ?? retainedLook;
  const sameProfileReloading = Boolean(
    activeLook &&
      selectedId &&
      detailOwner?.api === api &&
      detailOwner.profileId === selectedId &&
      (detailOwner.reload !== detailReload || detailPhase === "loading"),
  );
  const lookDraftActionsDisabled = Boolean(
    activeLook &&
      (mutating || activeLook.archived || sameProfileReloading || detailPhase !== "ready"),
  );
  lookDraftGateRef.current = {
    api,
    profileId: activeLook?.profileId ?? selectedId,
    disabled: lookDraftActionsDisabled,
    botSettings,
  };
  const visibleLookFailure =
    activeLook &&
    lookFailure?.api === api &&
    lookFailure.profileId === activeLook.profileId &&
    lookFailure.operation === lookResetOperation.current;

  function canUpdateLookDraft(ownerApi: ProfileApi, ownerProfileId: string): boolean {
    const current = currentProfileRef.current;
    const gate = lookDraftGateRef.current;
    return (
      current.api === ownerApi &&
      current.profileId === ownerProfileId &&
      current.botSettings &&
      gate.api === ownerApi &&
      gate.profileId === ownerProfileId &&
      gate.botSettings &&
      !gate.disabled
    );
  }

  function resetBotLook(ownerApi: ProfileApi, ownerProfileId: string): void {
    if (!canUpdateLookDraft(ownerApi, ownerProfileId)) return;
    const operation = ++lookResetOperation.current;
    setLookFailure(null);
    setDocument((current) =>
      current ? { ...current, identity: { ...current.identity, avatar_asset_id: null } } : current,
    );
    function failed(): void {
      if (
        operation === lookResetOperation.current &&
        currentProfileRef.current.api === ownerApi &&
        currentProfileRef.current.profileId === ownerProfileId &&
        currentProfileRef.current.botSettings
      )
        setLookFailure({ api: ownerApi, profileId: ownerProfileId, operation });
    }
    if (!setBotLook) {
      failed();
      return;
    }
    void setBotLook(ownerProfileId, { icon: null }).catch(failed);
  }

  const profileOverview =
    document && profileId ? (
      <section ref={overviewRef} className="profile-overview" aria-label="Profile overview">
        <div className="profile-overview-identity">
          {botSettings ? (
            <BotAvatar
              profileId={profileId}
              identity={document.identity}
              name={document.identity.name}
              size={64}
            />
          ) : (
            <Avatar
              name={document.identity.name}
              avatarId={document.identity.avatar_asset_id}
              accent={document.identity.accent}
              shape={document.identity.shape}
              size={40}
            />
          )}
          <div>
            <p className="profile-configuration-label">
              {newId || dirty ? "Draft" : "Saved configuration"}
            </p>
            <h2>{document.identity.name}</h2>
            {document.identity.purpose ? <p>{document.identity.purpose}</p> : null}
          </div>
        </div>
        {readingAgent ? (
          <Loading>Reading Bot agent…</Loading>
        ) : unknownAgent ? (
          <p role="alert">Couldn't read the Bot agent. Reopen Bot settings to try again.</p>
        ) : (
          <dl className="profile-overview-configuration">
            <div className={botAgents && bot ? "profile-agent" : undefined}>
              <dt>{botAgents && bot ? "Agent for new chats" : t("profiles.runtime.runsOn")}</dt>
              <dd>
                {botAgents && bot ? (
                  <BotAgentSelect
                    agents={botAgents}
                    id={bot.bot_id}
                    name={document.identity.name}
                    disabled={dirty || mutating || !!definition?.archived}
                  />
                ) : isChatAgent(document.runtime.provider) ? (
                  <>
                    <AgentIcon agent={document.runtime.provider} size={14} />
                    {agentLabel(document.runtime.provider)}
                  </>
                ) : (
                  document.runtime.provider
                )}
              </dd>
            </div>
            {botAgent && botAgents && bot ? (
              <AgentBotFields
                agent={botAgent}
                agents={botAgents}
                id={bot.bot_id}
                name={document.identity.name}
                disabled={dirty || mutating || !!definition?.archived}
              />
            ) : claudeBot ? (
              <ClaudeBotSelects
                runtime={document.runtime}
                name={document.identity.name}
                models={modelsForField}
                connections={connections}
                disabled={runtimeDisabled}
                busy={runtimeStatus && rowSaving}
                error={runtimeStatus ? mutationError : ""}
                onChange={changeClaudeRuntime}
                onRetry={retryModels}
              />
            ) : (
              <div>
                <dt>Model</dt>
                <dd>
                  {document.runtime.model
                    ? modelText(document.runtime.model)
                    : t("profiles.model.appDefault")}
                </dd>
              </div>
            )}
            <div>
              <dt>{botAgent ? "Initial permissions" : t("profiles.overview.permissionSetting")}</dt>
              <dd>{initialMode ? t(initialMode.name) : permissionLabel}</dd>
            </div>
          </dl>
        )}
        {showClaude && !permissionMode && (
          <p className="bot-agent-hint">
            {mode
              ? tf("profiles.permission.defaultHelp", { mode })
              : t("profiles.permission.defaultUnknown")}
          </p>
        )}
        {claudeBot && !document.runtime.model && (
          <p className="bot-agent-hint">{profileDefaultHelp(defaultModel, modelsForField)}</p>
        )}
        {botAgents && bot && !unknownAgent && (
          <BotAgentHint agents={botAgents} ids={[bot.bot_id]} claudeProfile={claudeBot} />
        )}
        {botAgents &&
          definition &&
          !definition.archived &&
          team.state === "ready" &&
          !bot &&
          onOpenBot && (
            <p>
              Choose Use as Bot to add this profile to the vault. Then choose its chat agent in Bot
              settings.
            </p>
          )}
        {bots && onOpenBot && workspaceId && definition && !newId ? (
          <ProfileBotLink
            api={bots}
            team={team}
            // Also the profile: a revision saved elsewhere refuses this one's Bot.
            refresh={() => {
              refreshBots();
              setDetailReload((value) => value + 1);
            }}
            profileId={profileId}
            revision={definition.current_revision}
            workspaceId={workspaceId}
            disabled={dirty || mutating || definition.archived}
            onOpen={onOpenBot}
          />
        ) : null}
      </section>
    ) : null;

  const botLook = activeLook ? (
    <>
      <BotLookField
        profileId={activeLook.profileId}
        name={activeLook.document.identity.name}
        design={activeLook.document.identity}
        avatar={activeLook.document.identity.avatar_asset_id}
        compact={botSettings}
        imageRemovalPending={Boolean(
          activeLook.baseline.identity.avatar_asset_id &&
            !activeLook.document.identity.avatar_asset_id,
        )}
        draftDisabled={lookDraftActionsDisabled}
        onUpload={(avatar) => {
          if (!canUpdateLookDraft(api, activeLook.profileId)) return;
          setDocument((current) =>
            current
              ? { ...current, identity: { ...current.identity, avatar_asset_id: avatar } }
              : current,
          );
        }}
        onReset={() => resetBotLook(api, activeLook.profileId)}
      />
      {visibleLookFailure ? <p role="alert">{t("bots.icon.failed")}</p> : null}
    </>
  ) : null;

  return (
    <section className={`profiles-view${botSettings ? " bot-settings" : ""}`} aria-label="Profiles">
      <header className="page-head">
        <h1 className="page-title" ref={headingRef} tabIndex={-1}>
          {title}
        </h1>
        {!botSettings ? (
          <>
            <p className="page-intro" role="note">
              {t("bots.config.help")}
            </p>
            <div className="page-actions profiles-toolbar">
              <label>
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(event) => setShowArchived(event.target.checked)}
                />{" "}
                Show archived
              </label>
              <button
                type="button"
                className="btn alt sm"
                disabled={rowSaving}
                onClick={() => requestDiscard({ kind: "new" })}
              >
                New profile
              </button>
            </div>
          </>
        ) : null}
      </header>
      {archiveFor && archiveFor === definition && !newId && !definition.archived ? (
        <ConfirmDialog
          label={t("profiles.archive.title")}
          body={users ? tf("profiles.archive.impact", { users }) : t("profiles.archive.unknown")}
          confirmLabel={t("profiles.archive.action")}
          cancelLabel={t("profiles.archive.keep")}
          destructive
          onConfirm={() => {
            setArchiveFor(null);
            if (!dirty && !mutating) void toggleArchived();
          }}
          onCancel={() => setArchiveFor(null)}
        />
      ) : null}
      {sections}
      {pendingDiscard ? (
        <ConfirmDialog
          label={t("bots.confirm.discard")}
          body={
            pendingDiscard.kind === "starterText"
              ? "This replaces the Purpose and Instructions you typed. Your other changes stay."
              : "Discard your unsaved changes to this profile?"
          }
          confirmLabel={t("bots.confirm.discardAction")}
          destructive
          irreversible
          onConfirm={() => {
            const action = pendingDiscard;
            setPendingDiscard(null);
            performDiscard(action);
          }}
          onCancel={() => setPendingDiscard(null)}
        />
      ) : null}
      {removingMcp !== null && removingMcp === profileId ? (
        <ConfirmDialog
          label={t("profiles.mcp.removeAllTitle")}
          body={t("profiles.mcp.removeAllBody")}
          confirmLabel={t("profiles.mcp.removeAll")}
          destructive
          onConfirm={() => void removeAllMcp()}
          onCancel={() => setRemovingMcp(null)}
        />
      ) : null}
      {botSettings ? (
        <>
          {profileOverview || botLook ? (
            <div className="bot-settings-selected">
              {profileOverview}
              {botLook}
            </div>
          ) : null}
          <div className="bot-settings-catalog-head">
            <h2>{t("profiles.catalog.title")}</h2>
            <div className="page-actions profiles-toolbar">
              <label>
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(event) => setShowArchived(event.target.checked)}
                />{" "}
                Show archived
              </label>
              <button
                type="button"
                className="btn alt sm"
                disabled={rowSaving}
                onClick={() => requestDiscard({ kind: "new" })}
              >
                New profile
              </button>
            </div>
          </div>
        </>
      ) : null}
      {botSettings ? seatNote : null}
      <div className="profiles-layout">
        <div className="profiles-catalog">
          {!botSettings ? seatNote : null}
          {visibleListPhase === "loading" && visibleRows.length === 0 ? (
            <Loading>Loading profiles…</Loading>
          ) : null}
          {visibleListPhase === "error" ? (
            <p role="alert">
              {listError}{" "}
              <button
                type="button"
                className="btn alt sm"
                onClick={() => setListReload((value) => value + 1)}
              >
                {t("common.button.retry")}
              </button>
            </p>
          ) : null}
          {visibleListPhase === "ready" && visibleRows.length === 0 ? (
            <p>No profiles found.</p>
          ) : null}
          {visibleRows.length > 0 ? (
            <nav
              className="profiles-list"
              aria-label={showArchived ? "Archived profiles" : "Active profiles"}
            >
              {visibleRows.map((profile) => {
                const row = botOf(profile.profile_id);
                const runtime =
                  readingAgent || unknownAgent
                    ? null
                    : row && botAgents?.picked
                      ? agentLabel(botAgents.picked.get(row.bot_id) ?? "claude")
                      : profile.runtime.provider;
                return (
                  <button
                    type="button"
                    key={profile.profile_id}
                    ref={
                      botSettings && profile.profile_id === selectedId
                        ? keepBotRowVisible
                        : undefined
                    }
                    className="profile-summary"
                    aria-label={`${profile.identity.name} — ${runtime ? `${runtime} — ` : ""}revision ${profile.revision}`}
                    aria-describedby={
                      profile.identity.purpose ? `profile-purpose-${profile.profile_id}` : undefined
                    }
                    aria-current={profile.profile_id === selectedId || undefined}
                    disabled={rowSaving}
                    onClick={() =>
                      requestDiscard({ kind: "choose", profileId: profile.profile_id })
                    }
                  >
                    {botSettings ? (
                      <BotAvatar
                        profileId={profile.profile_id}
                        identity={profile.identity}
                        name={profile.identity.name}
                        size={40}
                      />
                    ) : (
                      <Avatar
                        name={profile.identity.name}
                        avatarId={profile.identity.avatar_asset_id}
                        accent={profile.identity.accent}
                        shape={profile.identity.shape}
                        size={32}
                      />
                    )}
                    <span className="profile-summary-content">
                      <strong className="profile-summary-name">{profile.identity.name}</strong>
                      {profile.identity.purpose ? (
                        <span
                          id={`profile-purpose-${profile.profile_id}`}
                          className="profile-summary-purpose"
                        >
                          {profile.identity.purpose}
                        </span>
                      ) : null}
                      <span className="profile-summary-runtime">
                        {runtime && `${runtime} — `}revision {profile.revision}
                      </span>
                    </span>
                  </button>
                );
              })}
            </nav>
          ) : null}
          {botSettings && activeLook ? (
            <BotHueField
              profileId={activeLook.profileId}
              name={activeLook.document.identity.name}
            />
          ) : null}
        </div>
        <div className="profile-detail">
          {!botSettings ? botLook : null}
          {detailPhase === "loading" ? <Loading>Loading profile…</Loading> : null}
          {detailPhase === "error" ? (
            <p role="alert">
              {detailError}{" "}
              <button
                type="button"
                className="btn alt sm"
                onClick={() => setDetailReload((value) => value + 1)}
              >
                {t("common.button.retry")}
              </button>
            </p>
          ) : null}
          {!document && detailPhase === "ready" ? (
            <p className="profile-selection-hint">Select a profile to review its configuration.</p>
          ) : null}
          {document && profileId ? (
            <>
              {!botSettings ? profileOverview : null}
              {showClaude &&
              botSettings &&
              bots &&
              workspaceId &&
              definition &&
              !newId &&
              mcpOff ? (
                <BotMcpServers
                  bots={bots}
                  team={team}
                  refresh={refreshBots}
                  profileId={profileId}
                  workspaceId={workspaceId}
                  {...(inventoryApi ? { inventoryApi } : {})}
                  {...(mcpServersApi ? { mcpServersApi } : {})}
                  folders={workspaces ?? []}
                  own={ownServerNames(definition.document.tools.mcp_configuration) ?? []}
                  mcpOff={mcpOff}
                  {...(onOpenBotChat ? { onOpenChat: onOpenBotChat } : {})}
                  disabled={mutating}
                  renderOwn={(live) => (
                    <BotMcpOwn
                      live={live}
                      api={api}
                      definition={definition}
                      disabled={mutating || definition.archived}
                      onRevised={rebaseOnSaved}
                      onStale={() =>
                        document
                          ? keepTyped(definition.profile_id, document)
                          : Promise.resolve(false)
                      }
                      onBusy={setRowSaving}
                    />
                  )}
                />
              ) : null}
              {showClaude &&
              botSettings &&
              bots &&
              workspaceId &&
              accountPicking &&
              definition &&
              !newId ? (
                <BotClaudeAccount bot={bot} picking={accountPicking} />
              ) : null}
              <form
                className="profile-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <h2>{newId ? "New profile" : "Profile definition"}</h2>
                {seat && starter && definition && (purposeDiffers || instructionsDiffer) ? (
                  <div className="profile-starter-compare">
                    <p>{tf("bots.starter.differs", { name: seat.name })}</p>
                    <details>
                      <summary>{t("bots.starter.compare")}</summary>
                      {purposeDiffers ? (
                        <>
                          <h3>{t("bots.starter.purpose")}</h3>
                          <LineDiff
                            before={definition.document.identity.purpose}
                            after={starter.purpose}
                          />
                        </>
                      ) : null}
                      {instructionsDiffer ? (
                        <>
                          <h3>{t("bots.starter.instructions")}</h3>
                          <LineDiff
                            before={definition.document.instructions}
                            after={starter.instructions}
                          />
                        </>
                      ) : null}
                    </details>
                    <button
                      type="button"
                      className="btn alt sm"
                      disabled={mutating || definition.archived}
                      onClick={() => {
                        // Asks only when typed text here would be replaced.
                        if (
                          document.identity.purpose !== baseline?.identity.purpose ||
                          document.instructions !== baseline?.instructions
                        )
                          setPendingDiscard({ kind: "starterText", starter });
                        else applyStarterText(starter);
                      }}
                    >
                      {t("bots.starter.use")}
                    </button>
                  </div>
                ) : null}
                {newId ? (
                  <fieldset className="profile-seat-starters" disabled={mutating}>
                    <legend>{t("profiles.startSeat")}</legend>
                    <div className="profile-seat-starter-buttons">
                      {SEAT_STARTERS.map((starter) => (
                        <button
                          type="button"
                          key={starter.name}
                          className="btn alt sm"
                          title={starter.purpose}
                          onClick={() => requestDiscard({ kind: "starter", starter })}
                        >
                          {starter.name}
                        </button>
                      ))}
                    </div>
                    <p className="profile-seat-starter-note">{t("profiles.seatStarterNote")}</p>
                  </fieldset>
                ) : null}
                {definition?.archived ? <p>Unarchive this profile to edit it.</p> : null}
                <fieldset disabled={mutating || Boolean(definition?.archived)}>
                  <legend>{t("profiles.identity")}</legend>
                  <label>
                    Name{" "}
                    <input
                      required
                      maxLength={128}
                      value={document.identity.name}
                      onChange={(event) =>
                        setDocument({
                          ...document,
                          identity: { ...document.identity, name: event.target.value },
                        })
                      }
                    />
                  </label>
                  <label>
                    Purpose{" "}
                    <textarea
                      maxLength={2048}
                      value={document.identity.purpose}
                      onChange={(event) =>
                        setDocument({
                          ...document,
                          identity: { ...document.identity, purpose: event.target.value },
                        })
                      }
                    />
                  </label>
                  {!botSettings ? (
                    <label>
                      Accent{" "}
                      <select
                        value={document.identity.accent}
                        onChange={(event) =>
                          setDocument({
                            ...document,
                            identity: {
                              ...document.identity,
                              accent: event.target.value as ProfileDocumentV1["identity"]["accent"],
                            },
                          })
                        }
                      >
                        {ACCENTS.map((value) => (
                          <option key={value} value={value}>
                            {ACCENT_LABELS[value as ProfileDocumentV1["identity"]["accent"]]}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label>
                    Shape{" "}
                    <select
                      value={document.identity.shape}
                      onChange={(event) =>
                        setDocument({
                          ...document,
                          identity: {
                            ...document.identity,
                            shape: event.target.value as ProfileDocumentV1["identity"]["shape"],
                          },
                        })
                      }
                    >
                      {["circle", "rounded", "square"].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  {!botSettings ? (
                    <AvatarField
                      label="Avatar"
                      name={document.identity.name}
                      accent={document.identity.accent}
                      shape={document.identity.shape}
                      avatarId={document.identity.avatar_asset_id}
                      disabled={mutating || Boolean(definition?.archived)}
                      onChange={(avatarId) =>
                        setDocument({
                          ...document,
                          identity: { ...document.identity, avatar_asset_id: avatarId },
                        })
                      }
                    />
                  ) : null}
                </fieldset>
                <fieldset disabled={mutating || Boolean(definition?.archived)}>
                  <legend>{t("profiles.instructions")}</legend>
                  <Field label={t("profiles.field.instructions")}>
                    {(control) => (
                      <textarea
                        {...control}
                        disabled={mutating || Boolean(definition?.archived)}
                        maxLength={65_536}
                        value={document.instructions}
                        onChange={(event) =>
                          setDocument({ ...document, instructions: event.target.value })
                        }
                      />
                    )}
                  </Field>
                  {botSettings && (showClaude || botAgent) ? (
                    <p className="profiles-note" role="note">
                      {botAgent
                        ? tf("chat.agent.bot.instructions", { agent: agentLabel(botAgent) })
                        : t("profiles.botMemoryRule")}
                    </p>
                  ) : null}
                </fieldset>
                {showClaude && (
                  <fieldset disabled={mutating || Boolean(definition?.archived)}>
                    <legend>{claudeBot ? "Permissions" : t("profiles.modelPermissions")}</legend>
                    <p className="profile-runtime-line">
                      {isChatAgent(document.runtime.provider) ? (
                        <AgentIcon agent={document.runtime.provider} size={16} />
                      ) : null}
                      {t("profiles.runtime.runsOn")}:{" "}
                      {isChatAgent(document.runtime.provider)
                        ? agentLabel(document.runtime.provider)
                        : document.runtime.provider}
                    </p>
                    {!runsProfile(document.runtime.provider) ? (
                      <button
                        type="button"
                        className="btn alt sm"
                        onClick={() =>
                          setDocument({
                            ...document,
                            runtime: { ...document.runtime, provider: "claude" },
                          })
                        }
                      >
                        {t("profiles.runtime.useClaudeCode")}
                      </button>
                    ) : null}
                    {!claudeBot && (
                      <>
                        <ProfileModelField
                          value={document.runtime.model}
                          models={modelsForField}
                          {...(defaultModel !== undefined ? { defaultModel } : {})}
                          botSettings={botSettings}
                          connections={connections}
                          onChange={(model) =>
                            setDocument({
                              ...document,
                              runtime: { ...document.runtime, model },
                            })
                          }
                          onRetry={retryModels}
                        />
                        <Field label={t("profiles.field.effort")}>
                          {(control) => (
                            <select
                              {...control}
                              value={document.runtime.effort}
                              onChange={(event) =>
                                setDocument({
                                  ...document,
                                  runtime: {
                                    ...document.runtime,
                                    effort: event.target
                                      .value as ProfileDocumentV1["runtime"]["effort"],
                                  },
                                })
                              }
                            >
                              <ProfileEffortOptions />
                            </select>
                          )}
                        </Field>
                      </>
                    )}
                    <Field label={t("profiles.field.permission")}>
                      {(control) => (
                        <select
                          {...control}
                          value={document.runtime.permission_mode ?? ""}
                          onChange={(event) =>
                            setDocument({
                              ...document,
                              runtime: {
                                ...document.runtime,
                                permission_mode: (event.target.value ||
                                  null) as ProfileDocumentV1["runtime"]["permission_mode"],
                              },
                            })
                          }
                        >
                          <option value="">{inherited}</option>
                          {permissionMode !== null && permissionMode !== "plan" ? (
                            <option value={permissionMode} disabled>
                              {permissionMode} —{" "}
                              {problemText("runtime.permission_mode", { permissionMode })}
                            </option>
                          ) : null}
                          <option value="plan">{t("profiles.permission.plan")}</option>
                        </select>
                      )}
                    </Field>
                  </fieldset>
                )}
                <fieldset disabled={mutating || Boolean(definition?.archived)}>
                  <legend>{t("profiles.whatItCanUse")}</legend>
                  <Field label={t("profiles.field.vaults")} group>
                    {(control) => (
                      <fieldset {...control}>
                        {document.workspace.allowed_workspace_ids.length === 0 ? (
                          <p>{t("profiles.workspace.anyVault")}</p>
                        ) : null}
                        {shownWorkspaces.map((workspace) => (
                          <label key={workspace.workspace_id}>
                            <input
                              type="checkbox"
                              disabled={mutating || Boolean(definition?.archived)}
                              checked={document.workspace.allowed_workspace_ids.includes(
                                workspace.workspace_id,
                              )}
                              onChange={(event) => {
                                const ids = document.workspace.allowed_workspace_ids;
                                setDocument({
                                  ...document,
                                  workspace: {
                                    allowed_workspace_ids: event.target.checked
                                      ? [...ids, workspace.workspace_id]
                                      : ids.filter((id) => id !== workspace.workspace_id),
                                  },
                                });
                              }}
                            />{" "}
                            {workspace.name}
                          </label>
                        ))}
                        {document.workspace.allowed_workspace_ids
                          .filter(
                            (id) =>
                              !shownWorkspaces.some((workspace) => workspace.workspace_id === id),
                          )
                          .map((id) => (
                            <label key={id}>
                              <input
                                type="checkbox"
                                disabled={mutating || Boolean(definition?.archived)}
                                checked
                                onChange={() =>
                                  setDocument({
                                    ...document,
                                    workspace: {
                                      allowed_workspace_ids:
                                        document.workspace.allowed_workspace_ids.filter(
                                          (allowedId) => allowedId !== id,
                                        ),
                                    },
                                  })
                                }
                              />{" "}
                              {`Unknown vault (${id.slice(0, 8)})`}
                            </label>
                          ))}
                      </fieldset>
                    )}
                  </Field>
                  {!botSettings ? (
                    <Field label={t("profiles.field.mcp")} hint={t("profiles.hint.mcpRow")} group>
                      {(control) => (
                        <fieldset {...control}>
                          <p>{t("profiles.mcp.inherited")}</p>
                          {ownServers && ownServers.length > 0 ? (
                            <>
                              <p>{tf("profiles.mcp.own", { count: ownServers.length })}</p>
                              <ul>
                                {ownServers.map((name) => (
                                  <li key={name}>{name}</li>
                                ))}
                              </ul>
                            </>
                          ) : null}
                          {ownServers === null ? <p>{t("profiles.mcp.unreadable")}</p> : null}
                          {mcpReason ? <p>{mcpReason}</p> : null}
                          {hasOwnMcp && !newId ? (
                            <button
                              type="button"
                              className="btn alt sm"
                              disabled={mutating || dirty || Boolean(definition?.archived)}
                              onClick={() => setRemovingMcp(profileId)}
                            >
                              {t("profiles.mcp.removeAll")}
                            </button>
                          ) : null}
                        </fieldset>
                      )}
                    </Field>
                  ) : null}
                </fieldset>
                {usage}
                <button
                  type="submit"
                  className="btn go"
                  disabled={mutating || Boolean(definition?.archived) || !(newId || dirty)}
                >
                  {newId ? "Create profile" : "Save revision"}
                </button>
                {!runtimeStatus && mutationError ? <p role="alert">{mutationError}</p> : null}
              </form>
              {botSettings && onRole && definition && !newId
                ? roleAgents?.map((agent) => (
                    <details key={agent} className="profile-agent-role">
                      <summary>
                        <AgentIcon agent={agent} size={16} /> {t(`chat.agent.bot.role.${agent}`)}
                      </summary>
                      <p>{tf("chat.agent.bot.copy", { agent: agentLabel(agent) })}</p>
                      <button
                        type="button"
                        className="btn alt sm"
                        disabled={dirty || definition.archived || mutating}
                        onClick={() => {
                          const { identity, instructions } = definition.document;
                          onRole(
                            agent,
                            [`Role: ${identity.name}`, identity.purpose, instructions]
                              .filter(Boolean)
                              .join("\n\n"),
                          );
                        }}
                      >
                        {t(`chat.agent.bot.open.${agent}`)}
                      </button>
                    </details>
                  ))
                : null}

              {!botSettings || definition ? (
                <details className="profile-advanced">
                  <summary>{botSettings ? "Manage profile" : t("profiles.advanced")}</summary>
                  {!botSettings ? (
                    <>
                      <p>Profile ID: {profileId}</p>
                      <section aria-label="Provenance">
                        <h3>Provenance</h3>
                        <p>Kind: {document.provenance.kind}</p>
                        <pre>{json(document.provenance)}</pre>
                      </section>
                    </>
                  ) : null}
                  {definition ? (
                    <>
                      {!botSettings ? (
                        <section aria-label="Revision">
                          <h3>Revision</h3>
                          <p>
                            Selected {definition.revision}
                            {"; current "}
                            {definition.current_revision}
                            {"; state "}
                            {definition.state_revision}
                          </p>
                          <p>{definition.archived ? "Archived" : "Active"}</p>
                        </section>
                      ) : null}
                      {dirty && !definition.archived ? (
                        <p>Save or discard this edit first.</p>
                      ) : null}
                      {usage}
                      <button
                        type="button"
                        disabled={
                          mutating || (!definition.archived && (dirty || team.state === "loading"))
                        }
                        onClick={() => {
                          if (!definition.archived && (users || team.state === "error"))
                            setArchiveFor(definition);
                          else void toggleArchived();
                        }}
                      >
                        {definition.archived ? "Unarchive" : "Archive"}
                      </button>
                      <button
                        type="button"
                        className="btn alt sm"
                        disabled={mutating || dirty}
                        onClick={() => void duplicate()}
                      >
                        {t("profiles.duplicateAsClaudeCode")}
                      </button>
                      {!botSettings || definition.current_revision > 1 ? (
                        <section aria-label="Compare revisions">
                          <h3>Compare revisions</h3>
                          <label>
                            Left revision{" "}
                            <input
                              type="number"
                              min="1"
                              value={leftRevision}
                              onChange={(event) => setLeftRevision(event.target.value)}
                            />
                          </label>
                          <label>
                            Right revision{" "}
                            <input
                              type="number"
                              min="1"
                              value={rightRevision}
                              onChange={(event) => setRightRevision(event.target.value)}
                            />
                          </label>
                          <button type="button" onClick={() => void compare()}>
                            Compare
                          </button>
                          {compareError ? <p role="alert">{compareError}</p> : null}
                          {comparison?.changes.length === 0 ? <p>No differences found.</p> : null}
                          {comparison?.changes.map((change) => (
                            <div key={change.field}>
                              <h4>{change.field}</h4>
                              <pre>{profileValue(change.field, change.before, modelText)}</pre>
                              <pre>{profileValue(change.field, change.after, modelText)}</pre>
                            </div>
                          ))}
                        </section>
                      ) : null}
                    </>
                  ) : null}
                </details>
              ) : null}
              {EXECUTION_FIELD_GROUPS.some((group) => group.isSet(document)) ? (
                <section
                  aria-label={t("profiles.cannotApplyChat")}
                  className="profile-cannot-apply"
                >
                  <h3>{t("profiles.cannotApplyChat")}</h3>
                  {EXECUTION_FIELD_GROUPS.filter((group) => group.isSet(document)).map((group) => (
                    <fieldset key={group.key}>
                      <legend>{t(group.labelKey)}</legend>
                      <p>{json(group.value(document))}</p>
                      {group.note ? <p>{group.note}</p> : null}
                      <p>{executionFieldReason(group.key, preview, permissionMode)}</p>
                      <button
                        type="button"
                        disabled={mutating || Boolean(definition?.archived)}
                        onClick={() => setDocument(group.clear(document))}
                      >
                        {t("profiles.clear")}
                      </button>
                    </fieldset>
                  ))}
                  <button
                    type="button"
                    className="btn alt sm"
                    disabled={mutating || Boolean(definition?.archived)}
                    onClick={() => setDocument(clearUnsupportedFields(document))}
                  >
                    {t("profiles.clearAll")}
                  </button>
                </section>
              ) : null}
              {definition && !botSettings ? (
                <section aria-label={t("profiles.tryChat")} className="profile-try-chat">
                  <h3>{t("profiles.tryChat")}</h3>
                  <p>
                    {tf("profiles.savedRuntimeLine", {
                      provider: isChatAgent(definition.document.runtime.provider)
                        ? agentLabel(definition.document.runtime.provider)
                        : definition.document.runtime.provider,
                      model: definition.document.runtime.model
                        ? modelText(definition.document.runtime.model)
                        : t("profiles.model.appDefault"),
                      effort: t(`profiles.effort.${definition.document.runtime.effort}`),
                      permission:
                        definition.document.runtime.permission_mode === null
                          ? inherited
                          : definition.document.runtime.permission_mode === "plan"
                            ? t("profiles.permission.plan")
                            : problemText("runtime.permission_mode", {
                                permissionMode: definition.document.runtime.permission_mode,
                              }),
                    })}
                  </p>
                  <button
                    type="button"
                    className="btn alt"
                    disabled={
                      preparing ||
                      evidencePhase !== "ready" ||
                      !launchApi ||
                      !workspaceId ||
                      dirty ||
                      definition.archived
                    }
                    onClick={() => void createDraft()}
                  >
                    {preparing ? t("profiles.tryChat.starting") : t("profiles.startChat")}
                  </button>
                  <div className="profile-chat-guidance">
                    {evidencePhase === "loading" ? (
                      <Loading>Loading provider evidence…</Loading>
                    ) : null}
                    {!preview ? <p>{t("profiles.tryChat.notEvaluated")}</p> : null}
                    {!launchApi ? <p>{t("profiles.tryChat.unavailable")}</p> : null}
                    {!workspaceId ? <p>{t("profiles.tryChat.workspaceRequired")}</p> : null}
                    {dirty ? <p>{t("profiles.tryChat.saveFirst")}</p> : null}
                    {definition.archived ? <p>{t("profiles.tryChat.archived")}</p> : null}
                    {previewError ? <p role="alert">{previewError}</p> : null}
                    {preview?.blockers.length ? (
                      <ul aria-label={t("profiles.tryChat.blockersLabel")}>
                        {preview.blockers.map((blocker) => {
                          const field = preview.fields.find((row) => row.field === blocker);
                          return (
                            <li key={blocker}>
                              {problemText(blocker, {
                                reason: field?.reason ?? null,
                                permissionMode:
                                  blocker === "runtime.permission_mode"
                                    ? definition.document.runtime.permission_mode
                                    : null,
                              })}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </div>
                  <details>
                    <summary>{t("profiles.technicalEvidence")}</summary>
                    {evidencePhase === "ready" && catalog && models ? (
                      <>
                        <p>
                          Provider evidence: {catalog.native_version ?? "No native version"}
                          {"; observed "}
                          {catalog.observed_at ?? "never"}.
                        </p>
                        <ul aria-label="Provider capabilities">
                          {catalog.capabilities.map((item) => (
                            <li key={item.id}>
                              {item.id}: {item.status}
                              {item.reason ? ` (${item.reason})` : ""}
                            </li>
                          ))}
                        </ul>
                        <p>
                          Models: {models.status};{" "}
                          {models.models.length
                            ? models.models.map((item) => item.label).join(", ")
                            : "none observed"}
                        </p>
                      </>
                    ) : null}
                    {preview ? (
                      <section aria-label="Effective profile fields">
                        <h4>Effective profile fields</h4>
                        <ul>
                          {preview.fields.map((item) => (
                            <li key={item.field}>
                              <strong>{item.field}</strong>: {item.status}; source {item.source}
                              {"; value "}
                              <code>
                                {profileValue(item.field, item.effective_value, modelText)}
                              </code>
                              {item.reason ? `; ${item.reason}` : ""}
                            </li>
                          ))}
                        </ul>
                        {preview.blockers.length ? (
                          <p>
                            {tf("profiles.tryChat.blockerFields", {
                              fields: preview.blockers.join(", "),
                            })}
                          </p>
                        ) : (
                          <p>No capability blockers.</p>
                        )}
                        {"session_id" in preview ? (
                          <p>Local draft created for session {preview.session_id}.</p>
                        ) : null}
                      </section>
                    ) : null}
                  </details>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
