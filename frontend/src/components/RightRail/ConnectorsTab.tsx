/**
 * The right rail's Connectors tab: the chat's MCP servers (read-only; the Composer's dialog in
 * src/components/Composer/McpServers.tsx owns the switches), then whatever `skills` the caller
 * passes in.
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
import { Loading } from "../Loading/Loading";
import "./ConnectorsTab.css";
import { RailSection } from "./RailSection";
import type { RailSubject } from "./railSubject";

// Same words as the Composer's MCP dialog (src/components/Composer/McpServers.tsx).
const NOT_RUNNING_TEXT =
  "Claude Code is not running for this chat yet. Its MCP servers show here after you send a message.";

const STATUS_TEXT: Record<McpServerStatus, string> = {
  connected: "Connected",
  failed: "Failed",
  "needs-auth": "Needs authorization",
  pending: "Pending",
  disabled: "Disabled",
};

type McpRead =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; rows: McpServerRow[]; sessionId: string }
  | { kind: "not-started" }
  | { kind: "failed" };

export interface ConnectorsTabProps {
  active: boolean;
  subject: RailSubject;
  inventoryApi?: InventoryApi | undefined;
  skills: ReactNode;
  /** Changes when the chat in front starts or finishes a turn; while the tab is selected it reads again. */
  refreshKey?: string;
}

function McpBody({ read, onRetry }: { read: McpRead; onRetry: () => void }) {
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
      if (read.rows.length === 0)
        return <p className="rail-empty">This chat uses no MCP servers.</p>;
      return (
        <ul className="rail-mcp-list">
          {read.rows.map((row) => (
            <li key={row.name} className="rail-mcp-row">
              <span className="rail-mcp-name mono">{row.name}</span>
              <span className="rail-mcp-status" data-status={row.status}>
                {STATUS_TEXT[row.status]}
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
}: ConnectorsTabProps) {
  const [read, setRead] = useState<McpRead>({ kind: "idle" });
  const [attempt, setAttempt] = useState(0);
  const sessionId = subject.kind === "none" ? null : subject.sessionId;

  // `attempt` and `refreshKey` are only triggers: Retry bumps `attempt`, and a turn starting or
  // ending changes `refreshKey`, to run the effect again for the same chat.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the lines above.
  useEffect(() => {
    if (!active || !inventoryApi) return undefined;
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
  }, [active, sessionId, inventoryApi, attempt, refreshKey]);

  return (
    <>
      {inventoryApi ? (
        <RailSection
          title="MCP servers"
          className="rail-mcp"
          count={read.kind === "ready" ? read.rows.length : undefined}
          dim
        >
          <McpBody read={read} onRetry={() => setAttempt((n) => n + 1)} />
        </RailSection>
      ) : null}
      {skills}
    </>
  );
}
