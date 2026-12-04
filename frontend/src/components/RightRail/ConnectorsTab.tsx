/**
 * The right rail's Connectors tab: the chat's MCP servers, then whatever `skills` the caller
 * passes in. The tab is read-only: the Composer's dialog (src/components/Composer/McpServers.tsx)
 * owns a chat's switches and Bot settings owns a Bot's. For a Bot's chat the rows follow the Bot's
 * own switches over the live servers, so the tab says what Bot settings says.
 *
 * The inventory is read only while the tab is active: the effect below starts no read when the
 * tab is hidden, and its cleanup aborts the read in flight when the tab is deselected, the chat
 * changes or the tab unmounts. A read that was aborted never writes state, so a late answer for a
 * chat or a tab the person has left is dropped. Deselecting keeps the last state on screen.
 */
import { type ReactNode, useEffect, useState } from "react";
import {
  type InventoryApi,
  InventoryApiError,
  type McpServerRow,
  type McpServerStatus,
} from "../../clients/conversations/inventoryApi";
import type { BotMcpOff } from "../Bots/botMcpOff";
import { Loading } from "../Loading/Loading";
import {
  type BotMcpRowState,
  botMcpStateText,
  claudeCodeRows,
  liveOwnNames,
  ownRows,
} from "../Profiles/botMcpRows";
import "./ConnectorsTab.css";
import { RailSection } from "./RailSection";
import type { RailSubject } from "./railSubject";

// Same words as the Composer's MCP dialog (src/components/Composer/McpServers.tsx).
const NOT_RUNNING_TEXT =
  "Claude Code is not running for this chat yet. Its MCP servers show here after you send a message.";

// A plain chat's own status words, the Composer dialog's STATUS_STATE: a server this chat turned
// off is simply Off.
const STATUS_STATE: Record<McpServerStatus, BotMcpRowState> = {
  connected: "connected",
  failed: "failed",
  "needs-auth": "needs-auth",
  pending: "pending",
  disabled: "off",
};

interface ConnectorRow {
  name: string;
  state: BotMcpRowState;
}

/** The rows to draw, derived from the live servers on every render so a switch changed elsewhere
 * redraws with no new read. A Bot's chat uses the Bot's rows as Bot settings draws them. */
function connectorRows(
  servers: readonly McpServerRow[],
  bot: ConnectorsBot | undefined,
): ConnectorRow[] {
  if (!bot)
    return servers.map((server) => ({ name: server.name, state: STATUS_STATE[server.status] }));
  const own = liveOwnNames(servers);
  const mine = ownRows(servers, own);
  // The server's gate never refuses a Bot's own server (`mcp_gate_reason` in
  // src/viki_agent/messaging/bot_fence.py), so a stored switch that names one draws no second row.
  const ownNames = new Set(mine.map((row) => row.name));
  return [
    ...claudeCodeRows(servers, bot.off, own).filter((row) => !ownNames.has(row.name)),
    ...mine,
  ].map((row) => ({ name: row.name, state: row.state }));
}

type McpRead =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; rows: McpServerRow[]; sessionId: string }
  | { kind: "not-started" }
  | { kind: "failed" };

export interface ConnectorsBot {
  /** This Bot's stored switches (`bots.mcp_off`). */
  off: BotMcpOff;
  /** Opens Bot settings on this Bot. Without it the link is not drawn. */
  onOpenSettings?: (() => void) | undefined;
}

export interface ConnectorsTabProps {
  active: boolean;
  subject: RailSubject;
  inventoryApi?: InventoryApi | undefined;
  skills: ReactNode;
  /** Changes when the chat in front starts or finishes a turn; while the tab is selected it reads again. */
  refreshKey?: string;
  /** Set only when the chat in front is a Bot's. */
  bot?: ConnectorsBot | undefined;
  /** The subject is a shared thread (a `thread` subject kind counts too): no MCP read, one line. */
  thread?: boolean | undefined;
}

const THREAD_TEXT =
  "A shared thread has no connectors of its own: each Bot's turn runs in a chat of that Bot.";

function McpBody({
  read,
  rows,
  onRetry,
}: {
  read: McpRead;
  rows: readonly ConnectorRow[] | null;
  onRetry: () => void;
}) {
  switch (read.kind) {
    case "idle":
      return null;
    case "loading":
      return <Loading announce={false}>Reading MCP servers…</Loading>;
    case "not-started":
      return <p className="rail-empty">{NOT_RUNNING_TEXT}</p>;
    case "failed":
      return (
        <>
          <p className="rail-empty">Could not read this chat's MCP servers.</p>
          <button type="button" className="btn txt sm" onClick={onRetry}>
            Retry
          </button>
        </>
      );
    case "ready":
      if (!rows || rows.length === 0)
        return <p className="rail-empty">This chat uses no MCP servers.</p>;
      return (
        <ul className="rail-mcp-list">
          {rows.map((row) => (
            <li key={row.name} className="rail-mcp-row">
              <span className="rail-mcp-name mono">{row.name}</span>
              <span className="rail-mcp-status" data-status={row.state}>
                {botMcpStateText(row.state)}
              </span>
            </li>
          ))}
        </ul>
      );
  }
}

export function ConnectorsTab({
  active,
  subject,
  inventoryApi,
  skills,
  refreshKey,
  bot,
  thread,
}: ConnectorsTabProps) {
  const [read, setRead] = useState<McpRead>({ kind: "idle" });
  const [attempt, setAttempt] = useState(0);
  const isThread = thread === true || subject.kind === "thread";
  const sessionId = subject.kind === "none" || subject.kind === "thread" ? null : subject.sessionId;

  // `attempt` and `refreshKey` are only triggers: Retry bumps `attempt`, and a turn starting or
  // ending changes `refreshKey`, to run the effect again for the same chat.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the lines above.
  useEffect(() => {
    if (!active || !inventoryApi || isThread) return undefined;
    if (sessionId === null) {
      setRead({ kind: "not-started" });
      return undefined;
    }
    const controller = new AbortController();
    // Rows of this same chat stay on screen while the re-read is pending, so a refresh does not
    // flash the loading line; every other state shows it.
    setRead((prev) =>
      prev.kind === "ready" && prev.sessionId === sessionId ? prev : { kind: "loading" },
    );
    inventoryApi.get(sessionId, controller.signal).then(
      (inventory) => {
        if (controller.signal.aborted) return;
        if (inventory.mcp_servers) {
          setRead({ kind: "ready", rows: inventory.mcp_servers, sessionId });
        } else if (inventory.reasons.mcp_servers === "not_observed") {
          setRead({ kind: "not-started" });
        } else {
          setRead({ kind: "failed" });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof InventoryApiError) {
          if (error.code === "cancelled") return;
          if (error.code === "not_running" || error.code === "not_found") {
            setRead({ kind: "not-started" });
            return;
          }
        }
        setRead({ kind: "failed" });
      },
    );
    return () => controller.abort();
  }, [active, sessionId, inventoryApi, attempt, refreshKey, isThread]);

  const rows = read.kind === "ready" ? connectorRows(read.rows, bot) : null;

  if (isThread) {
    return (
      <>
        {inventoryApi ? (
          <RailSection title="MCP servers" className="rail-mcp" dim>
            <p className="rail-empty">{THREAD_TEXT}</p>
          </RailSection>
        ) : null}
        {skills}
      </>
    );
  }

  return (
    <>
      {inventoryApi ? (
        <RailSection
          title="MCP servers"
          className="rail-mcp"
          count={rows ? rows.length : undefined}
          dim
        >
          <McpBody read={read} rows={rows} onRetry={() => setAttempt((n) => n + 1)} />
          {bot?.onOpenSettings && read.kind !== "idle" ? (
            <button
              type="button"
              className="btn txt sm rail-mcp-settings"
              onClick={bot.onOpenSettings}
            >
              Change in Bot settings
            </button>
          ) : null}
        </RailSection>
      ) : null}
      {skills}
    </>
  );
}
