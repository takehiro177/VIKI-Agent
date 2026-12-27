/** What one Bot's MCP rows say, from the live chat's servers and the Bot's stored switches. Pure:
 * no React and no fetch, so Bot settings and a Bot's home can draw the same rows. This is the one
 * place the row states are decided. */
import type { McpServerRow, McpServerStatus } from "../../clients/conversations/inventoryApi";
import type { Key } from "../../i18n";
import { t } from "../../i18n/t";
import type { BotMcpOff } from "../Bots/botMcpOff";

export type BotMcpRowState =
  | "connected"
  | "needs-auth"
  | "failed"
  | "pending"
  | "disabled"
  | "off"
  | "unchecked"
  | "new-chat";

export interface BotMcpRow {
  /** The server's own name, as the live chat lists it. */
  name: string;
  state: BotMcpRowState;
  /** The switch's position: the Bot may use the server. */
  on: boolean;
  /** False when the switch must stay still: the group is off, the vault turned the server off, or
   * the server is the Bot's own. */
  usable: boolean;
}

/** A Bot's own servers carry this prefix in the live chat (`mcp_config.py`). */
const OWN_PREFIX = "viki_";

const STATE_KEYS: Readonly<Record<BotMcpRowState, Key>> = {
  connected: "mcp.bot.state.connected",
  "needs-auth": "mcp.bot.state.needs_auth",
  failed: "mcp.bot.state.failed",
  pending: "mcp.bot.state.pending",
  disabled: "mcp.bot.state.disabled",
  off: "mcp.bot.state.off",
  unchecked: "mcp.bot.state.unchecked",
  "new-chat": "mcp.bot.state.new_chat",
};

export function botMcpStateText(state: BotMcpRowState): string {
  return t(STATE_KEYS[state]);
}

function byName(a: BotMcpRow, b: BotMcpRow): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** `source` "dynamic" is what an app's own `--mcp-config` file gives a server. */
function isLiveOwn(server: McpServerRow): boolean {
  return server.source === "dynamic" && server.name.startsWith(OWN_PREFIX);
}

function isOwn(server: McpServerRow, own: ReadonlySet<string>): boolean {
  return (
    isLiveOwn(server) ||
    (server.name.startsWith(OWN_PREFIX) && own.has(server.name.slice(OWN_PREFIX.length)))
  );
}

const STATUS_STATES: Readonly<Record<McpServerStatus, BotMcpRowState>> = {
  connected: "connected",
  "needs-auth": "needs-auth",
  failed: "failed",
  pending: "pending",
  disabled: "disabled",
};

/** The Bot's own servers as the live chat lists them, without the prefix: every server whose
 * `source` is "dynamic" and whose name starts with `viki_`. For a caller that has the live chat but
 * not the Bot's profile; the Composer dialog's `isAppServer` is the same check. */
export function liveOwnNames(servers: readonly McpServerRow[]): string[] {
  return servers.filter(isLiveOwn).map((server) => server.name.slice(OWN_PREFIX.length));
}

/** The "From your Claude Code" rows. `servers` is null when no live chat was read: then only the
 * names the Bot switched off show, so a switch is never hidden. The Bot's own servers are not listed
 * here: a live `viki_<name>` server that a running chat got from the app, even when it was removed
 * or renamed since, and one whose `<name>` is in `own`. Any other `viki_` server is an ordinary
 * row. Sorted by name, never by state, so a row keeps its place when its state changes. */
export function claudeCodeRows(
  servers: readonly McpServerRow[] | null,
  off: BotMcpOff,
  own: readonly string[],
): BotMcpRow[] {
  const ownNames = new Set(own);
  const stored = new Set(off.off);
  const rows = new Map<string, BotMcpRow>();
  for (const server of servers ?? []) {
    if (isOwn(server, ownNames)) continue;
    const botOff = off.all || stored.has(server.name);
    const state = botOff ? "off" : STATUS_STATES[server.status];
    rows.set(server.name, {
      name: server.name,
      state,
      on: !botOff && state !== "disabled",
      usable: !off.all && state !== "disabled",
    });
  }
  // A stored name the live chat does not list still gets its row, so the owner can turn it on.
  for (const name of stored) {
    if (!rows.has(name)) rows.set(name, { name, state: "off", on: false, usable: !off.all });
  }
  return [...rows.values()].sort(byName);
}

/** The Bot's own servers, one row for each name in `own`: its live `viki_<name>` server, or
 * "Starts in a new chat" when a live chat does not list it yet. They have no switch. */
export function ownRows(
  servers: readonly McpServerRow[] | null,
  own: readonly string[],
): BotMcpRow[] {
  const live = new Map((servers ?? []).map((server) => [server.name, server]));
  return [...new Set(own)]
    .map((name): BotMcpRow => {
      const serverName = `${OWN_PREFIX}${name}`;
      const server = live.get(serverName);
      let state: BotMcpRowState = "unchecked";
      if (servers !== null) state = server ? STATUS_STATES[server.status] : "new-chat";
      return { name: serverName, state, on: true, usable: false };
    })
    .sort(byName);
}
