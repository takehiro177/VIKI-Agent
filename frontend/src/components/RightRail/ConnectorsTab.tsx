/**
 * The right rail's Connectors tab: the chat's MCP servers, then whatever `skills` the caller
 * passes in. Server rows are read-only: the Composer's dialog (src/components/Composer/McpServers.tsx)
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
  isSkillName,
  type McpServerRow,
  type McpServerStatus,
  type SkillDetails,
} from "../../clients/conversations/inventoryApi";
import { agentLabel, CHAT_CAPABILITIES, type ChatAgent } from "../../state/chatAgents";
import type { BotMcpOff } from "../Bots/botMcpOff";
import { Loading } from "../Loading/Loading";
import { ServerTools } from "../Mcp/ServerTools";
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
import { SkillsBrowser } from "./SkillsSummary";

// Same words as the Composer's MCP dialog (src/components/Composer/McpServers.tsx).
const notRunningText = (agent: ChatAgent) =>
  `${agentLabel(agent)} is not running for this chat yet. Its MCP servers show here after you send a message.`;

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
  tools?: readonly string[] | null;
  omitted?: boolean;
}

/** The rows to draw, derived from the live servers on every render so a switch changed elsewhere
 * redraws with no new read. A Bot's chat uses the Bot's rows as Bot settings draws them. */
function connectorRows(
  servers: readonly McpServerRow[],
  bot: ConnectorsBot | undefined,
): ConnectorRow[] {
  const capabilities = (server: McpServerRow) => ({
    tools: server.tools,
    omitted: server.tools_omitted,
  });
  if (!bot)
    return servers.map((server) => ({
      name: server.name,
      state: STATUS_STATE[server.status],
      ...capabilities(server),
    }));
  const own = liveOwnNames(servers);
  const mine = ownRows(servers, own);
  // The server's gate never refuses a Bot's own server (`mcp_gate_reason` in
  // src/viki_agent/messaging/bot_fence.py), so a stored switch that names one draws no second row.
  const ownNames = new Set(mine.map((row) => row.name));
  return [
    ...claudeCodeRows(servers, bot.off, own).filter((row) => !ownNames.has(row.name)),
    ...mine,
  ].map((row) => {
    const server = servers.find((value) => value.name === row.name);
    return {
      name: row.name,
      state: row.state,
      ...(server && row.state === "connected" ? capabilities(server) : {}),
    };
  });
}

type McpRead =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; rows: McpServerRow[]; sessionId: string }
  | { kind: "not-started" }
  | { kind: "unlisted" }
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
  agent?: ChatAgent;
  /** The active chat can accept a skill mention into its draft. Never send it. */
  onInsertSkill?: ((sessionId: string, mention: string) => void) | undefined;
  vaultSkills?: ReactNode;
  manage?: ReactNode;
  /** Changes when the chat in front starts or finishes a turn; while the tab is selected it reads again. */
  refreshKey?: string;
  /** Set only when the chat in front is a Bot's. */
  bot?: ConnectorsBot | undefined;
  /** The subject is a shared thread (a `thread` subject kind counts too): no MCP read, one line. */
  thread?: boolean | undefined;
}

const THREAD_TEXT =
  "A shared thread has no connectors of its own: each Bot's turn runs in a chat of that Bot.";

function ServerName({ row }: { row: ConnectorRow }) {
  const label = <span className="rail-mcp-name">{row.name}</span>;
  if (row.state !== "connected") return label;
  return (
    <ServerTools name={row.name} tools={row.tools} omitted={row.omitted}>
      {label}
    </ServerTools>
  );
}

function McpBody({
  read,
  rows,
  agent,
  onRetry,
}: {
  agent: ChatAgent;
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
      return (
        <p className="rail-empty">
          {CHAT_CAPABILITIES[agent].mcp === "profile"
            ? `Send a message to see this ${agentLabel(agent)} chat’s servers.`
            : notRunningText(agent)}
        </p>
      );
    case "unlisted":
      return (
        <p className="rail-empty">
          {`${agentLabel(agent)}'s MCP servers are not listed here. Select MCP settings to see where to add them.`}
        </p>
      );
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
              <ServerName row={row} />
              <span className="rail-mcp-status" data-status={row.state}>
                {botMcpStateText(row.state)}
              </span>
            </li>
          ))}
        </ul>
      );
  }
}

function NativeSkills({
  agent,
  names,
  details,
  insert,
}: {
  agent: ChatAgent;
  names: string[];
  details?: SkillDetails | undefined;
  insert?: ((mention: string) => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const label = agentLabel(agent);
  const metadata = new Map(details?.rows.map((item) => [item.name, item]));
  const skills = names.map((name) => {
    const detail = metadata.get(name);
    return {
      name,
      description: detail?.description,
      relative_id: name,
      source_id: detail?.scope ? `${label} · ${detail.scope}` : label,
    };
  });
  return (
    <>
      <p className="skill-catalog-status">
        <span>Skills returned: {names.length}</span> ·{" "}
        <span>
          Catalog coverage: {details ? (details.partial ? "partial" : "complete") : "unknown"}
        </span>
      </p>
      <details>
        <summary>Skills details</summary>
        <p>Enabled skills reported by {label} for this chat’s folder.</p>
        {names.length === 0 && (
          <p>
            {details?.partial === false
              ? "No enabled skills in this folder."
              : "No skills returned. Coverage is incomplete."}
          </p>
        )}
      </details>
      <SkillsBrowser
        skills={skills}
        query={query}
        setQuery={setQuery}
        openHere
        action={(name) => {
          if (!insert || !isSkillName(name)) return null;
          const mention = `/${name}`;
          return (
            <button
              type="button"
              className="btn txt sm"
              aria-label={`Insert ${mention} into draft`}
              onClick={() => insert(mention)}
            >
              Insert into draft
            </button>
          );
        }}
      />
    </>
  );
}

export function ConnectorsTab({
  active,
  subject,
  inventoryApi,
  skills,
  agent = "claude",
  onInsertSkill,
  vaultSkills,
  manage,
  refreshKey,
  bot,
  thread,
}: ConnectorsTabProps) {
  const [read, setRead] = useState<McpRead>({ kind: "idle" });
  const [native, setNative] = useState<{
    id: string;
    skills: string[] | null;
    refreshing?: boolean;
    details?: SkillDetails | undefined;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const isThread = thread === true || subject.kind === "thread";
  const sessionId = subject.kind === "none" || subject.kind === "thread" ? null : subject.sessionId;

  // `attempt` and `refreshKey` are only triggers: Retry bumps `attempt`, and a turn starting or
  // ending changes `refreshKey`, to run the effect again for the same chat.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the lines above.
  useEffect(() => {
    if (!active || !inventoryApi || isThread) return undefined;
    if (!CHAT_CAPABILITIES[agent].listsServers) {
      setNative(null);
      setRead({ kind: "unlisted" });
      return undefined;
    }
    if (sessionId === null) {
      setRead({ kind: "not-started" });
      return undefined;
    }
    const controller = new AbortController();
    setNative((previous) =>
      previous?.id === sessionId ? { ...previous, refreshing: true } : null,
    );
    // Rows of this same chat stay on screen while the re-read is pending, so a refresh does not
    // flash the loading line; every other state shows it.
    setRead((prev) =>
      prev.kind === "ready" && prev.sessionId === sessionId ? prev : { kind: "loading" },
    );
    inventoryApi.get(sessionId, controller.signal).then(
      (inventory) => {
        if (controller.signal.aborted) return;
        setNative({ id: sessionId, skills: inventory.skills, details: inventory.skill_details });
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
        setNative(null);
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
  }, [active, sessionId, agent, inventoryApi, attempt, refreshKey, isThread]);

  const rows =
    inventoryApi && read.kind === "ready" && read.sessionId === sessionId
      ? connectorRows(read.rows, bot)
      : null;
  const liveSkills = inventoryApi && native?.id === sessionId ? native.skills : null;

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
      <RailSection
        title="MCP servers"
        className="rail-mcp"
        count={rows ? rows.length : undefined}
        dim
      >
        {inventoryApi ? (
          <McpBody read={read} rows={rows} agent={agent} onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <p className="rail-empty">Server information is unavailable in this window.</p>
        )}
        {manage}
        {read.kind === "ready" && inventoryApi && (
          <button
            className="btn txt sm rail-connector-refresh"
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Refresh
          </button>
        )}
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
      {CHAT_CAPABILITIES[agent].skills === "text" ? (
        <RailSection title="Skills" className="skills-summary">
          {liveSkills ? (
            <NativeSkills
              key={sessionId}
              agent={agent}
              names={liveSkills}
              details={native?.details}
              insert={
                active && !native?.refreshing && subject.kind === "chat" && onInsertSkill
                  ? (mention) => onInsertSkill(subject.sessionId, mention)
                  : undefined
              }
            />
          ) : (
            <p className="rail-empty">
              {read.kind === "not-started"
                ? `Skills appear when ${agentLabel(agent)} starts.`
                : read.kind === "loading"
                  ? "Reading skills…"
                  : "Skill information is unavailable."}
            </p>
          )}
          {active && !bot && subject.kind !== "bot" && vaultSkills}
        </RailSection>
      ) : (
        skills
      )}
    </>
  );
}
