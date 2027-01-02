/**
 * The Composer's MCP servers button and its dialog: a session-scoped view onto the running chat's
 * MCP servers (src/clients/conversations/inventoryApi.ts), with per-server enable/disable and reconnect (src/clients/conversations/mcpServersApi.ts).
 * English-only, like the rest of the interface: a repo-wide test refuses Japanese UI text.
 *
 * The dialog loads on open and after every mutation; closing it aborts whatever GET is still in
 * flight (useEffect cleanup) and a mutation's own answer, once the dialog is gone, is dropped
 * rather than applied (`mountedRef`). A single `pending` flag disables every switch and Retry
 * button for the one request in flight at a time — the server itself is the source of truth for
 * each row's status, so there is nothing to gain from letting two changes race.
 */
import {
  type ReactElement,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  type InventoryApi,
  InventoryApiError,
  type InventoryReason,
  type McpServerRow,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import {
  type McpServersApi,
  McpServersApiError,
  type McpServersErrorCode,
} from "../../clients/conversations/mcpServersApi";
import { t } from "../../i18n/t";
import { agentLabel, CHAT_CAPABILITIES, type ChatAgent } from "../../state/chatAgents";
import { useModalFocus } from "../Dialog/useModalFocus";
import { Icon } from "../Icon/Icon";
import { Loading } from "../Loading/Loading";
import { MCP_GUIDES, type McpStart } from "../Mcp/McpSetup";
import { ServerTools } from "../Mcp/ServerTools";
import { type BotMcpRowState, botMcpStateText } from "../Profiles/botMcpRows";
import "./McpServers.css";

const notRunningText = (agent: ChatAgent) =>
  `${agentLabel(agent)} is not running for this chat yet. Its MCP servers show here after you send a message.`;

// A server this chat turned off is simply Off here; Bot settings says "Off in this vault" for the
// same status because there the switch is the Bot's own.
const STATUS_STATE: Record<McpServerRow["status"], BotMcpRowState> = {
  connected: "connected",
  failed: "failed",
  "needs-auth": "needs-auth",
  pending: "pending",
  disabled: "off",
};

// src/clients/conversations/inventoryApi.ts's own reason vocabulary (ToolsInventory.tsx's REASON_TEXT, English half only).
const REASON_TEXT: Record<InventoryReason, string> = {
  not_observed: "No turn has ended yet.",
  absent: "The reply did not include this.",
  unrecognized: "The reply had an unexpected shape.",
  timeout: "The request timed out.",
  unavailable: "This is unavailable.",
};

function reasonText(reason: InventoryReason | undefined): string {
  return reason ? REASON_TEXT[reason] : REASON_TEXT.unavailable;
}

// One line of fixed copy per refusal a switch or Retry can get. A code outside this
// map (unauthorized, forbidden_origin, invalid_input, overloaded, cancelled,
// invalid_response, unavailable) falls back to the generic line below.
const mutationErrorTexts = (name: string): Partial<Record<McpServersErrorCode, string>> => ({
  not_found: `${name} is not running for this chat.`,
  not_running: `${name} is not running for this chat.`,
  busy: "Available when this reply finishes.",
  unknown_server: `This chat's ${name} does not list that server.`,
  managed: "This server comes from a profile. Change it there.",
  not_approved: "Approve this server with /mcp in a terminal first.",
  blocked: "Your organization's policy blocks this server.",
  refused: `${name} did not change this server.`,
  not_connected: "The server is on but did not connect. Try Retry.",
  timeout: `${name} did not answer in time. The change may still apply.`,
});

const GENERIC_MUTATION_ERROR = "Something went wrong changing this server. Try again.";

function mutationErrorText(error: unknown, agent: ChatAgent): string {
  if (error instanceof McpServersApiError) {
    return mutationErrorTexts(agentLabel(agent))[error.code] ?? GENERIC_MUTATION_ERROR;
  }
  return GENERIC_MUTATION_ERROR;
}

// src/viki_agent/profiles/mcp_config.py's SERVER_PREFIX for the app's own servers (ToolsInventory.tsx's own constant).
const APP_SERVER_PREFIX = "viki_";

/** Plugin and app servers share the scope "dynamic"; the CLI's source and the name's own prefix
 * are what tell an app server apart (ToolsInventory.tsx's identical check). */
function isAppServer(row: McpServerRow): boolean {
  return row.source === "dynamic" && row.name.startsWith(APP_SERVER_PREFIX);
}

const SCOPE_LABEL: Record<string, string> = {
  claudeai: "claude.ai",
  user: "User",
  project: "Project",
  local: "Local",
  enterprise: "Enterprise",
};

function groupLabel(row: McpServerRow, agent: ChatAgent): string {
  if (CHAT_CAPABILITIES[agent].mcp === "profile") return agentLabel(agent);
  if (isAppServer(row)) return "Profile";
  if (row.scope === null) return "Other";
  return Object.hasOwn(SCOPE_LABEL, row.scope) ? (SCOPE_LABEL[row.scope] ?? row.scope) : row.scope;
}

/** Rows grouped by `groupLabel`, each group's own members in arrival order, and the groups
 * themselves in the order their first member appeared — a plain `Map` already keeps both. */
function groupServers(
  rows: readonly McpServerRow[],
  agent: ChatAgent,
): Array<[string, McpServerRow[]]> {
  const groups = new Map<string, McpServerRow[]>();
  for (const row of rows) {
    const label = groupLabel(row, agent);
    const members = groups.get(label);
    if (members) members.push(row);
    else groups.set(label, [row]);
  }
  return [...groups.entries()];
}

interface ServerRowProps {
  agent: ChatAgent;
  mutable: boolean;
  row: McpServerRow;
  pending: boolean;
  running: boolean;
  error: string | undefined;
  onToggle: (enabled: boolean) => void;
  onRetry: () => void;
}

function ServerRow({
  agent,
  mutable,
  row,
  pending,
  running,
  error,
  onToggle,
  onRetry,
}: ServerRowProps): ReactElement {
  const profile = CHAT_CAPABILITIES[agent].mcp === "profile";
  const label = <span className="mcp-server-name mono">{row.name}</span>;
  return (
    <li className="mcp-server-row">
      {row.status === "connected" ? (
        <ServerTools name={row.name} tools={row.tools} omitted={row.tools_omitted}>
          {label}
        </ServerTools>
      ) : (
        label
      )}
      <span className="mcp-server-status" data-status={row.status}>
        {botMcpStateText(STATUS_STATE[row.status])}
      </span>
      {profile ? (
        <span className="mcp-server-managed">Profile settings</span>
      ) : isAppServer(row) ? (
        <span className="mcp-server-managed">{t("mcp.dialog.managed")}</span>
      ) : (
        <input
          type="checkbox"
          role="switch"
          className="mcp-server-switch"
          aria-label={row.name}
          checked={row.status !== "disabled"}
          aria-checked={row.status !== "disabled"}
          disabled={!mutable || pending || running}
          onChange={(event) => onToggle(event.target.checked)}
        />
      )}
      {mutable && !isAppServer(row) && row.status === "failed" ? (
        <button
          type="button"
          className="btn txt sm"
          disabled={pending || running}
          onClick={onRetry}
        >
          Retry
        </button>
      ) : null}
      {row.status === "needs-auth" ? (
        <p className="mcp-server-note">
          {profile
            ? `Sign in to this server using VIKI Agent's ${agentLabel(agent)} profile.`
            : "Sign in with /mcp in a terminal."}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mcp-server-error">
          {error}
        </p>
      ) : null}
    </li>
  );
}

type DialogLoad =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "ready"; inventory: ToolInventory }
  | { kind: "not-running" }
  | { kind: "failed" };

interface McpServersDialogProps {
  inventoryApi: InventoryApi;
  api: McpServersApi | undefined;
  agent: ChatAgent;
  onChanged?: (() => void) | undefined;
  sessionId: string | null;
  running: boolean;
  start?: McpStart | undefined;
  onClose: () => void;
}

function McpServersDialog({
  agent,
  onChanged,
  inventoryApi,
  api,
  sessionId,
  running,
  start,
  onClose,
}: McpServersDialogProps): ReactElement {
  const heading = useId();
  const profile = CHAT_CAPABILITIES[agent].mcp === "profile";
  // An agent that lists no servers is never asked: its dialog is only where they are set up.
  const listed = CHAT_CAPABILITIES[agent].listsServers;
  const Guide = MCP_GUIDES[agent];
  const notRunning = profile
    ? `Send a message to start ${agentLabel(agent)} and see this chat's MCP servers.`
    : notRunningText(agent);
  const dialogRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  // Kept current every render so a mutation's trailing runLoad can tell, after its await, whether
  // the dialog has since moved on to a different session (or none).
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [load, setLoad] = useState<DialogLoad>({ kind: "idle" });
  const [filter, setFilter] = useState("");
  const [pending, setPending] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [setup, setSetup] = useState(false);

  useModalFocus({ active: true, dialogRef, initialFocusRef: filterRef, onDismiss: onClose });

  // Anchored above the composer, with no backdrop of its own to catch an outside click.
  useEffect(() => {
    function onOutsideMouseDown(event: MouseEvent): void {
      if (dialogRef.current && !dialogRef.current.contains(event.target as Node)) {
        onCloseRef.current();
      }
    }
    window.addEventListener("mousedown", onOutsideMouseDown);
    return () => window.removeEventListener("mousedown", onOutsideMouseDown);
  }, []);

  const runLoad = useCallback(
    (sid: string) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      // A reload keeps whatever is already on screen until the new answer lands; only a first
      // load (nothing ready yet) blanks the panel to the loading line.
      setLoad((previous) => (previous.kind === "ready" ? previous : { kind: "pending" }));
      inventoryApi.get(sid, controller.signal).then(
        (inventory) => {
          if (controller.signal.aborted) return;
          setLoad({ kind: "ready", inventory });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          if (
            error instanceof InventoryApiError &&
            (error.code === "not_running" || error.code === "not_found")
          ) {
            setLoad({ kind: "not-running" });
          } else {
            setLoad({ kind: "failed" });
          }
        },
      );
    },
    [inventoryApi],
  );

  useEffect(() => {
    // A new session starts clean: an old session's pending mutation or row errors are not its
    // business, and must not leave its switches locked or show its errors.
    setPending(false);
    setRowErrors({});
    if (sessionId === null || !listed) {
      controllerRef.current?.abort();
      setLoad({ kind: "idle" });
      return;
    }
    runLoad(sessionId);
  }, [sessionId, listed, runLoad]);

  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running && listed && sessionId && !pending) {
      setRowErrors({}); // what a reply held up can be tried again
      runLoad(sessionId);
    }
    wasRunning.current = running;
  }, [running, listed, sessionId, pending, runLoad]);

  // Closing the dialog unmounts it (the button below holds `open` state): this abort is what
  // "closing aborts the GET" means in practice, on top of the per-call abort runLoad does for a
  // reload that supersedes an earlier one still in flight.
  useEffect(() => {
    mountedRef.current = true; // StrictMode's development remount runs the cleanup below once first
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  async function mutate(name: string, action: (sid: string) => Promise<void>): Promise<void> {
    if (!api || pending || sessionId === null) return;
    const sid = sessionId;
    setPending(true);
    setRowErrors((previous) => {
      if (!Object.hasOwn(previous, name)) return previous;
      const next = { ...previous };
      delete next[name];
      return next;
    });
    let failure: string | null = null;
    try {
      await action(sid);
    } catch (error) {
      failure = mutationErrorText(error, agent);
    }
    onChanged?.(); // also after a refusal: a server that did not connect keeps its new setting
    // A late answer applies only while the dialog still shows the session it was sent for: once
    // closed, or once the session has since moved on, there is nothing of this answer left to show.
    if (!mountedRef.current || sessionIdRef.current !== sid) return;
    if (failure !== null) {
      const message = failure;
      setRowErrors((previous) => ({ ...previous, [name]: message }));
    }
    setPending(false);
    runLoad(sid);
  }

  function handleToggle(row: McpServerRow, enabled: boolean): void {
    if (!api || running || isAppServer(row)) return;
    void mutate(row.name, (sid) => api.setEnabled(sid, row.name, enabled));
  }

  function handleRetry(row: McpServerRow): void {
    if (!api || running || isAppServer(row) || row.status !== "failed") return;
    void mutate(row.name, (sid) => api.reconnect(sid, row.name));
  }

  function matchesFilter(row: McpServerRow): boolean {
    const query = filter.trim().toLowerCase();
    return (
      row.name.toLowerCase().includes(query) ||
      Boolean(
        row.status === "connected" && row.tools?.some((tool) => tool.toLowerCase().includes(query)),
      )
    );
  }

  function renderGroups(servers: readonly McpServerRow[]): ReactElement {
    const sections = groupServers(servers, agent)
      .map(([label, rows]) => [label, rows.filter(matchesFilter)] as const)
      .filter(([, rows]) => rows.length > 0);
    if (sections.length === 0) return <p role="status">No servers match.</p>;
    return (
      <>
        {sections.map(([label, rows]) => (
          <section key={label} className="mcp-servers-group">
            <h3>
              {label} ({rows.length})
            </h3>
            <ul>
              {rows.map((row) => (
                <ServerRow
                  key={row.name}
                  row={row}
                  agent={agent}
                  mutable={Boolean(api)}
                  pending={pending}
                  running={running}
                  error={Object.hasOwn(rowErrors, row.name) ? rowErrors[row.name] : undefined}
                  onToggle={(enabled) => handleToggle(row, enabled)}
                  onRetry={() => handleRetry(row)}
                />
              ))}
            </ul>
          </section>
        ))}
      </>
    );
  }

  function body(): ReactElement {
    if (load.kind === "idle" || load.kind === "not-running") {
      return <p role="status">{notRunning}</p>;
    }
    if (load.kind === "pending") {
      return <Loading>Loading…</Loading>;
    }
    if (load.kind === "failed") {
      return <p role="status">The tool inventory is unavailable.</p>;
    }
    const { inventory } = load;
    if (inventory.mcp_servers === null) {
      return (
        <p role="status">
          {inventory.reasons.mcp_servers === "not_observed"
            ? notRunning
            : reasonText(inventory.reasons.mcp_servers)}
        </p>
      );
    }
    if (inventory.mcp_servers.length === 0) {
      return <p role="status">This chat uses no MCP servers.</p>;
    }
    return renderGroups(inventory.mcp_servers);
  }

  return (
    <div
      ref={dialogRef}
      className="mcp-servers-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={heading}
      tabIndex={-1}
    >
      <div className="mcp-servers-dialog-head">
        <h2 id={heading}>MCP servers</h2>
        <button
          type="button"
          className="btn txt sm mcp-servers-close"
          aria-label="Close"
          onClick={onClose}
        >
          <span aria-hidden="true">
            <Icon name="close" size={14} />
          </span>
        </button>
      </div>
      {listed && !setup ? (
        <div className="mcp-servers-toolbar">
          <input
            ref={filterRef}
            type="text"
            className="mcp-servers-filter"
            placeholder="Filter servers"
            aria-label="Filter servers"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <button
            type="button"
            className="btn txt sm"
            disabled={sessionId === null || pending}
            onClick={() => {
              if (sessionId === null) return;
              setRowErrors({});
              runLoad(sessionId);
            }}
          >
            Refresh
          </button>
        </div>
      ) : null}
      <div className="mcp-servers-list">
        {!listed ? (
          <>
            <p role="status">{`${agentLabel(agent)}'s MCP servers are not listed here.`}</p>
            <Guide start={start} />
          </>
        ) : setup ? (
          <Guide start={start} />
        ) : (
          body()
        )}
      </div>
      {listed ? (
        <button type="button" className="btn alt sm" onClick={() => setSetup(!setup)}>
          {t(setup ? "mcp.setup.back" : "mcp.setup.title")}
        </button>
      ) : null}
      {listed && !setup ? (
        <p className="mcp-servers-note">
          {profile
            ? `${agentLabel(agent)} uses VIKI Agent's own profile. You can inspect tools and refresh here. Change server settings in the profile.`
            : !api
              ? "Server controls are unavailable in this window."
              : "Claude Code saves each choice for this chat's folder. New chats there, and /mcp in a terminal there, follow it."}
        </p>
      ) : null}
    </div>
  );
}

export interface McpServersButtonProps {
  agent?: ChatAgent;
  triggerRef?: Ref<HTMLButtonElement>;
  onChanged?: () => void;
  inventoryApi?: InventoryApi;
  api?: McpServersApi | undefined;
  sessionId: string | null;
  running: boolean;
  /** Where new chats start; the setup panel's "Where to put .mcp.json" needs it. */
  start?: McpStart | undefined;
}

/** Keep the same dialog in each composer. Only a folder-managed runtime may
 * receive the Claude Code mutation client, even if the host supplies both clients. */
export function McpServersButton({
  agent = "claude",
  triggerRef,
  onChanged,
  inventoryApi,
  api,
  sessionId,
  running,
  start,
}: McpServersButtonProps): ReactElement | null {
  const [open, setOpen] = useState(false);
  if (!inventoryApi) return null;
  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="model-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="MCP servers"
        title="MCP servers"
        onClick={(event) => {
          // Pointer activation doesn't focus buttons in every browser.
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
      >
        MCP
      </button>
      {open ? (
        <McpServersDialog
          key={JSON.stringify([agent, sessionId])}
          agent={agent}
          onChanged={onChanged}
          inventoryApi={inventoryApi}
          api={CHAT_CAPABILITIES[agent].mcp === "folder" ? api : undefined}
          sessionId={sessionId}
          running={running}
          start={start}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
