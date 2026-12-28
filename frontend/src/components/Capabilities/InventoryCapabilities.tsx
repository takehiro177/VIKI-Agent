import { useId, useState } from "react";
import {
  type InventoryReason,
  isSkillName,
  type McpServerRow,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import { agentLabel, CHAT_CAPABILITIES } from "../../state/chatAgents";
import { localClock } from "../Context/localClock";
import { Loading } from "../Loading/Loading";
import { type InventoryChat, STATUS_WORDS, type useChatInventory } from "./useChatInventory";
import "./InventoryCapabilities.css";

export interface InventoryCapabilitiesProps {
  observation: ReturnType<typeof useChatInventory>;
  chats: readonly InventoryChat[];
  category: "skills" | "tools" | "plugins";
}

type Row = {
  key: string;
  name: string;
  origin: string;
  skill?: { description: string | null; scope: string | null };
  server?: McpServerRow;
  connection?: string;
  loaded?: boolean | null;
};
const CATEGORIES = {
  skills: {
    label: "Skills",
    noun: "skills",
    parts: ["skills"],
    unknown: "Skill count unavailable",
  },
  tools: {
    label: "Tools",
    noun: "tools",
    parts: ["system_tools", "mcp_tools"],
    unknown: "Tool count unavailable",
  },
  plugins: {
    label: "Plugins",
    noun: "plugin sources",
    parts: ["mcp_servers"],
    unknown: "Connection count unavailable",
  },
} as const;

const REASONS: Record<InventoryReason, string> = {
  not_observed: "No turn has ended yet.",
  absent: "The reply did not include this.",
  unrecognized: "The reply had an unexpected shape.",
  timeout: "The request timed out.",
  unavailable: "This is unavailable.",
};

function reportedRows(
  inventory: ToolInventory,
  category: InventoryCapabilitiesProps["category"],
  byServer: boolean,
): Row[] {
  if (category === "skills") {
    const details = new Map(inventory.skill_details?.rows.map((row) => [row.name, row]));
    return (inventory.skills ?? []).map((name, index) => ({
      key: `skill-${index}`,
      name: isSkillName(name) ? `/${name}` : name,
      origin: "Chat skill",
      skill: details.get(name) ?? { description: null, scope: null },
    }));
  }
  // Codex can report up to 256 names per server without a separate
  // loaded-tools list. Only expand the selected server's names.
  const servers = (inventory.mcp_servers ?? [])
    .filter((server) => byServer || server.source === "plugin")
    .map((server, index) => ({
      key: `server-${index}`,
      name: server.name,
      origin: "MCP server",
      server,
      ...(byServer ? { loaded: null } : {}),
    }));
  if (category === "plugins") return servers;
  return [
    ...(inventory.system_tools ?? []).map((name, index) => ({
      key: `system-${index}`,
      name,
      origin: "Built-in tool",
    })),
    ...(inventory.mcp_tools ?? []).map((tool, index) => ({
      key: `mcp-${index}`,
      name: tool.name,
      origin: "MCP tool",
      loaded: tool.loaded,
      connection: tool.server,
      server: inventory.mcp_servers?.find((server) => server.name === tool.server),
    })),
    ...(byServer ? servers : []),
  ];
}

export function InventoryCapabilities({
  observation,
  chats,
  category,
}: InventoryCapabilitiesProps) {
  const { chat, select, current, refresh } = observation;
  const inventory = current && "inventory" in current ? current.inventory : null;
  const { label } = CATEGORIES[category];
  const notice = !chat ? (
    "No running chat. Start a chat to observe its inventory."
  ) : !current ? (
    <Loading inline announce={false}>
      Loading inventory…
    </Loading>
  ) : "error" in current ? (
    current.error
  ) : null;

  return (
    <section className="inventory-capabilities" aria-label={`${label} inventory`}>
      <div className="capabilities-controls">
        <label>
          Running chat
          <select
            value={chat?.sessionId ?? ""}
            disabled={chats.length === 0}
            onChange={(event) => select(event.target.value)}
          >
            {chats.length === 0 && <option value="">No running chat</option>}
            {chats.map((item) => (
              <option key={item.sessionId} value={item.sessionId}>
                {item.agent ? `${agentLabel(item.agent)} · ` : ""}
                {item.title}
              </option>
            ))}
          </select>
        </label>
        <button className="btn alt sm" type="button" disabled={!chat} onClick={refresh}>
          Refresh inventory
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {chat && inventory && (
        <>
          <div className="capabilities-meta">
            <p>
              {inventory.observed_at === null
                ? "Observation time not reported"
                : `Observed: ${localClock(inventory.observed_at)}`}
            </p>
            <details>
              <summary>Details</summary>
              <code>Session: {chat.sessionId}</code>
            </details>
          </div>
          <InventoryReport
            key={category}
            category={category}
            inventory={inventory}
            byServer={
              category === "tools" &&
              CHAT_CAPABILITIES[chat.agent ?? "claude"].mcp === "profile" &&
              inventory.mcp_tools === null
            }
          />
        </>
      )}
    </section>
  );
}

function InventoryReport({
  inventory,
  category,
  byServer,
}: {
  inventory: ToolInventory;
  category: InventoryCapabilitiesProps["category"];
  byServer: boolean;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState("");
  const { parts, unknown } = CATEGORIES[category];
  const noun = byServer
    ? inventory.system_tools?.length
      ? "tools and servers"
      : "MCP servers"
    : CATEGORIES[category].noun;
  const rows = reportedRows(inventory, category, byServer);
  const needle = query.trim().toLowerCase();
  const filtered = rows.filter(
    (row) =>
      [
        row.name,
        row.skill?.description,
        row.skill?.scope,
        row.origin,
        row.connection,
        row.server?.source,
        row.server?.scope,
        row.server && STATUS_WORDS[row.server.status],
      ].some((value) => value?.toLowerCase().includes(needle)) ||
      (byServer && row.server?.tools?.some((name) => name.toLowerCase().includes(needle))),
  );
  const detail = filtered.find((row) => row.key === active) ?? filtered[0];
  const unknownParts = parts.filter((part) => inventory[part] === null);
  if (byServer && inventory.mcp_servers === null) unknownParts.push("mcp_servers");
  const unreportedSources =
    category === "plugins"
      ? (inventory.mcp_servers?.filter((server) => server.source === null).length ?? 0)
      : 0;
  const partial =
    unknownParts.length > 0 ||
    unreportedSources > 0 ||
    (category === "skills" && inventory.skill_details?.partial);

  return (
    <>
      <div className="capabilities-controls">
        <label>
          Search {category}
          <input
            type="search"
            value={query}
            placeholder={
              category === "skills" ? "/name, description or scope" : "Name, source or status"
            }
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <p role="status">
          {partial && rows.length === 0
            ? unknown
            : `${filtered.length} of ${rows.length} reported ${noun}`}
          {partial ? " · Partial observation" : ""}
        </p>
      </div>
      {unknownParts.map((part) => (
        <p key={part} className="inventory-capabilities-reason">
          {category === "tools"
            ? `${part === "system_tools" ? "Built-in tools" : part === "mcp_servers" ? "MCP servers" : "MCP tools"}: `
            : ""}
          {byServer && part !== "mcp_servers" && inventory.reasons[part] === "unrecognized"
            ? "No separate list reported."
            : REASONS[inventory.reasons[part] ?? "unavailable"]}
        </p>
      ))}
      {byServer && inventory.mcp_servers?.length === 0 && <p>No MCP servers reported.</p>}
      {unreportedSources > 0 && (
        <p className="inventory-capabilities-reason">
          Source not reported for {unreportedSources} connection{unreportedSources === 1 ? "" : "s"}
          . The plugin membership is unknown.
        </p>
      )}
      {rows.length === 0 && !partial && <p>No {noun} reported in this session.</p>}
      {rows.length > 0 && filtered.length === 0 && <p>No matching {category}.</p>}
      {detail && (
        <div className="capabilities-grid">
          <ul className="capabilities-list" aria-label={`Reported ${noun}`}>
            {filtered.map((row) => (
              <li key={row.key}>
                <button
                  type="button"
                  aria-pressed={detail.key === row.key}
                  onClick={() => setActive(row.key)}
                >
                  <strong>{row.name}</strong>
                  {row.skill ? (
                    <span className="capabilities-description">
                      {row.skill.description ?? "Description not reported."}
                    </span>
                  ) : (
                    <small>
                      {row.origin}
                      {row.server ? ` · ${STATUS_WORDS[row.server.status]}` : ""}
                    </small>
                  )}
                </button>
              </li>
            ))}
          </ul>
          <InventoryDetail detail={detail} />
        </div>
      )}
    </>
  );
}

function InventoryDetail({ detail }: { detail: Row }) {
  const detailId = useId();
  // A built-in tool has no connection, so these rows could only read "Not reported".
  const connected = detail.server !== undefined || detail.connection !== undefined;
  const evidence = detail.skill
    ? { Scope: detail.skill.scope }
    : {
        ...(connected
          ? {
              Source: detail.server?.source,
              Scope: detail.server?.scope,
              Status: detail.server && STATUS_WORDS[detail.server.status],
            }
          : {}),
        ...(detail.connection === undefined ? {} : { Connection: detail.connection }),
        ...(detail.loaded === undefined
          ? {}
          : {
              "Tool availability":
                detail.loaded === null ? null : detail.loaded ? "Loaded" : "Not loaded",
            }),
        ...(detail.server
          ? {
              Egress: detail.server.egress,
              "Server name": detail.server.server_name,
              "Server version": detail.server.server_version,
            }
          : {}),
      };
  return (
    <article className="capabilities-detail" aria-labelledby={detailId}>
      <span className="inventory-capabilities-badge">{detail.origin}</span>
      <h3 id={detailId}>{detail.name}</h3>
      {detail.skill && <p>{detail.skill.description ?? "Description not reported."}</p>}
      <dl>
        {Object.entries(evidence).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value ?? "Not reported"}</dd>
          </div>
        ))}
      </dl>
      {detail.server ? (
        <section aria-label="Reported server tools">
          <h4>Server tools</h4>
          {detail.server.tools_omitted && <p>Some tool names were omitted.</p>}
          {detail.server.tools === null ? (
            <p>Tools not reported</p>
          ) : detail.server.tools.length === 0 ? (
            !detail.server.tools_omitted && <p>No server tools reported</p>
          ) : (
            <ul>
              {detail.server.tools.map((name, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: provider names can repeat in this read-only snapshot.
                <li key={index}>{name}</li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </article>
  );
}
