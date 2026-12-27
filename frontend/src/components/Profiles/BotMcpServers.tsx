/** The "MCP servers" section of Bot settings, as far as the owner's Claude Code goes: a switch for
 * the whole group and one for each server, read from the Bot's main chat. The Bot's own servers
 * and the add field are drawn by the caller through `renderOwn`, which shares this read and its
 * Check again. A switch's position comes from `mcpOff.text` only, so a saved change shows through
 * the store and never through state here that could disagree with it. Every answer is dropped once
 * the Bot (profile and workspace) or a client changes. */
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type InventoryApi,
  InventoryApiError,
  type McpServerRow,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import type { McpServersApi } from "../../clients/conversations/mcpServersApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { Key } from "../../i18n";
import { t } from "../../i18n/t";
import {
  BotMcpOffLimit,
  type BotMcpOffLimitReason,
  parseBotMcpOff,
  readBotMcpOff,
  withBotMcpOff,
  withServerOff,
} from "../Bots/botMcpOff";
import type { BotRowsState } from "../Bots/useBotRows";
import "./BotMcpServers.css";
import { type BotMcpRow, botMcpStateText, claudeCodeRows } from "./botMcpRows";

export interface BotMcpOffStore {
  /** The stored `bots.mcp_off` text from the settings snapshot; undefined when it has none. */
  text: string | undefined;
  /** False when settings are read-only here or this server has no such setting. */
  writable: boolean;
  /** Sends the whole map's text; rejects with an Error whose `code` is the server's. */
  save(text: string): Promise<void>;
  reload(): Promise<void>;
}

export interface BotMcpLive {
  /** The live chat's servers; null when none was read (no live chat, or not read yet). */
  servers: readonly McpServerRow[] | null;
  checking: boolean;
}

type Read =
  | { kind: "loading" }
  | { kind: "live"; servers: readonly McpServerRow[] }
  // The Bot's chat is not running (or has seen no servers yet): the empty state.
  | { kind: "none" }
  // The read failed or the client is missing: "Not checked yet".
  | { kind: "unchecked" };

/** `name` null is the group switch; `off` is the position asked for. */
interface Change {
  name: string | null;
  off: boolean;
}

const LIMITS: Readonly<Record<BotMcpOffLimitReason, Key>> = {
  bots: "mcp.bot.error.limit_bots",
  names: "mcp.bot.error.limit_names",
  name: "mcp.bot.error.limit_name",
  length: "mcp.bot.error.limit_length",
};

/** The settings refusals a person can act on; any other code keeps the general sentence. Try again
 * stays off where repeating the same change cannot help. */
const SAVE_REFUSALS: Readonly<Record<string, { message: Key; retry: boolean }>> = {
  settings_too_large: { message: "mcp.bot.error.too_large", retry: false },
  read_only: { message: "mcp.bot.error.read_only", retry: true },
  invalid_settings: { message: "mcp.bot.error.refused", retry: false },
};

function classify(inventory: ToolInventory): Read {
  if (inventory.mcp_servers) return { kind: "live", servers: inventory.mcp_servers };
  return inventory.reasons.mcp_servers === "not_observed"
    ? { kind: "none" }
    : { kind: "unchecked" };
}

function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

function botIn(rows: readonly BotRow[], profileId: string, workspaceId: string): BotRow | null {
  return (
    rows.find((row) => row.profile_id === profileId && row.workspace_id === workspaceId) ?? null
  );
}

export function BotMcpServers({
  bots,
  team,
  refresh,
  profileId,
  workspaceId,
  inventoryApi,
  mcpServersApi,
  folders,
  own,
  mcpOff,
  onOpenChat,
  disabled = false,
  renderOwn,
}: {
  bots: BotsApi;
  team: BotRowsState;
  refresh(): void;
  profileId: string;
  workspaceId: string;
  inventoryApi?: InventoryApi;
  mcpServersApi?: McpServersApi;
  folders: readonly WorkspaceJson[];
  own: readonly string[];
  mcpOff: BotMcpOffStore;
  /** Opens this Bot's own chat. It gets the Bot's id: the caller knows only the profile. */
  onOpenChat?: (botId: string) => void;
  /** Stops the switches only; reading and copying stay available. */
  disabled?: boolean;
  renderOwn?: (live: BotMcpLive) => ReactNode;
}): ReactElement | null {
  const id = useId();
  const bot = team.state === "ready" ? botIn(team.bots, profileId, workspaceId) : null;
  const scope = `${profileId}:${workspaceId}:${bot?.bot_id}:${bot?.chat_session_id}`;
  const [owner, setOwner] = useState({ bots, inventoryApi, mcpServersApi, scope });
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState<Change | null>(null);
  const [failure, setFailure] = useState<{ message: Key; retry: Change | null } | null>(null);
  const [copied, setCopied] = useState<Key | null>(null);
  // The polite live region's text: what a save is doing, then that it ended well; empty on a
  // failure, which speaks through its own alert.
  const [announce, setAnnounce] = useState<Key | null>(null);
  const reading = useRef<AbortController | null>(null);
  // A save cannot be aborted; its answer counts only while the generation it started in lasts.
  const generation = useRef(0);

  if (
    owner.bots !== bots ||
    owner.inventoryApi !== inventoryApi ||
    owner.mcpServersApi !== mcpServersApi ||
    owner.scope !== scope
  ) {
    reading.current?.abort();
    reading.current = null;
    generation.current += 1;
    setOwner({ bots, inventoryApi, mcpServersApi, scope });
    setRead({ kind: "loading" });
    setChecking(false);
    setPending(null);
    setFailure(null);
    setCopied(null);
    setAnnounce(null);
  }
  useEffect(
    () => () => {
      reading.current?.abort();
      generation.current += 1;
    },
    [],
  );

  const sessionId = bot?.chat_session_id;
  const load = useCallback(
    async (session: string, reconnect: readonly string[]): Promise<void> => {
      reading.current?.abort();
      if (!inventoryApi) {
        setRead({ kind: "unchecked" });
        return;
      }
      const controller = new AbortController();
      reading.current = controller;
      setChecking(true);
      if (mcpServersApi && reconnect.length > 0) {
        // One at a time: the server refuses a third at once. A failed reconnect changes nothing,
        // since the read below reports what the chat now says.
        for (const name of reconnect) {
          await mcpServersApi.reconnect(session, name).catch(() => {});
          if (controller.signal.aborted) return;
        }
      }
      try {
        const inventory = await inventoryApi.get(session, controller.signal);
        if (controller.signal.aborted) return;
        setRead(classify(inventory));
      } catch (error) {
        if (controller.signal.aborted) return;
        const gone =
          error instanceof InventoryApiError &&
          (error.code === "not_running" || error.code === "not_found");
        setRead({ kind: gone ? "none" : "unchecked" });
      }
      setChecking(false);
    },
    [inventoryApi, mcpServersApi],
  );
  useEffect(() => {
    if (sessionId === undefined) return;
    void load(sessionId, []);
    return () => reading.current?.abort();
  }, [sessionId, load]);

  if (!bot) {
    // Not back yet, or read fine with no Bot for this profile and workspace: nothing is drawn. The
    // section is per Bot. Only a failed read says so.
    if (team.state !== "error") return null;
    return (
      <section className="bot-mcp" aria-labelledby={`${id}-title`}>
        <h3 id={`${id}-title`}>{t("mcp.bot.title")}</h3>
        <p role="alert" className="bot-mcp-error">
          {t("mcp.bot.unread")}{" "}
          <button type="button" className="btn txt sm" onClick={refresh}>
            {t("mcp.bot.try_again")}
          </button>
        </p>
      </section>
    );
  }

  const botId = bot.bot_id;
  const off = readBotMcpOff(parseBotMcpOff(mcpOff.text), botId);
  const servers = read.kind === "live" ? read.servers : null;
  const rows = claudeCodeRows(servers, off, own);
  // A lasting state really disables a control. While a save runs the control only reads as
  // disabled (aria-disabled) and ignores use, so the keyboard stays where it was.
  const stopped = disabled || !mcpOff.writable;
  const busy = pending !== null;
  const locked = stopped || busy;
  const vault =
    folders.find((folder) => folder.workspace_id === workspaceId) ??
    folders.find((folder) => folder.kind === "vault");

  /** Another window can give the Bot a new main chat, so the Bot is read again first. A new chat id
   * is loaded by the effect above; the same one, or no answer, asks the chat already known. */
  function check(names: readonly string[]): void {
    if (sessionId === undefined || checking) return;
    const controller = new AbortController();
    reading.current?.abort();
    reading.current = controller;
    setChecking(true);
    bots.list(controller.signal).then(
      (list) => {
        if (controller.signal.aborted) return;
        const row = botIn(list.bots, profileId, workspaceId);
        if (row?.chat_session_id === sessionId) {
          void load(sessionId, names);
          return;
        }
        setChecking(false);
        refresh();
      },
      () => {
        if (!controller.signal.aborted) void load(sessionId, names);
      },
    );
  }
  const checkAgain = (): void =>
    check(
      rows.filter((row) => row.state === "failed" || row.state === "needs-auth").map((r) => r.name),
    );

  /** The text to save for `next` on top of `map`; throws BotMcpOffLimit for what would not fit. */
  function textFor(map: ReturnType<typeof parseBotMcpOff>, next: Change): string {
    const entry = readBotMcpOff(map, botId);
    return withBotMcpOff(
      map,
      botId,
      next.name === null
        ? { all: next.off, off: entry.off }
        : withServerOff(entry, next.name, next.off),
    );
  }

  function send(text: string, next: Change, started: number): void {
    setPending(next);
    setFailure(null);
    setAnnounce("mcp.bot.saving");
    mcpOff.save(text).then(
      () => {
        if (generation.current !== started) return;
        setPending(null);
        setAnnounce("mcp.bot.saved");
      },
      async (error: unknown) => {
        const code = errorCode(error);
        const stale = code === "stale_revision";
        if (stale) {
          try {
            await mcpOff.reload();
          } catch {
            // The message below still tells the owner to try again.
          }
        }
        if (generation.current !== started) return;
        setPending(null);
        setAnnounce(null);
        const own = code === null ? undefined : SAVE_REFUSALS[code];
        setFailure({
          message: stale ? "mcp.bot.error.stale" : (own?.message ?? "mcp.bot.error.failed"),
          retry: own?.retry === false ? null : next,
        });
      },
    );
  }

  /** The 64-Bot limit is reached: entries of Bots that no longer exist can fill it and nothing
   * else clears them. Only now the Bots are read again (never an older list: another window may
   * have saved a switch for a Bot this one has not listed), the entries of Bots the fresh list
   * lacks are dropped, and the change is tried once more. */
  function changeAfterPruning(next: Change, started: number): void {
    setPending(next);
    setFailure(null);
    setAnnounce("mcp.bot.saving");
    const refuse = (): void => {
      if (generation.current !== started) return;
      setPending(null);
      setAnnounce(null);
      setFailure({ message: LIMITS.bots, retry: null });
    };
    bots.list().then((list) => {
      if (generation.current !== started) return;
      const living = new Set(list.bots.map((row) => row.bot_id));
      const kept = Object.fromEntries(
        Object.entries(parseBotMcpOff(mcpOff.text)).filter(([id]) => living.has(id)),
      );
      try {
        send(textFor(kept, next), next, started);
      } catch {
        refuse();
      }
    }, refuse);
  }

  function change(next: Change): void {
    if (locked) return;
    const started = generation.current;
    let text: string;
    try {
      text = textFor(parseBotMcpOff(mcpOff.text), next);
    } catch (error) {
      if (error instanceof BotMcpOffLimit && error.reason === "bots") {
        changeAfterPruning(next, started);
        return;
      }
      const reason = error instanceof BotMcpOffLimit ? error.reason : null;
      setAnnounce(null);
      setFailure({ message: reason ? LIMITS[reason] : "mcp.bot.error.failed", retry: null });
      return;
    }
    send(text, next, started);
  }

  async function copyPath(): Promise<void> {
    setCopied(null);
    try {
      if (!vault || typeof navigator.clipboard?.writeText !== "function")
        throw Error("unavailable");
      await navigator.clipboard.writeText(vault.root);
      setCopied("mcp.bot.signin.copied");
    } catch {
      setCopied("mcp.bot.signin.copy_failed");
    }
  }

  const titleId = `${id}-title`;
  const groupId = `${id}-group`;
  const groupOffId = `${id}-group-off`;
  const needsSignIn = rows.some((row) => row.state === "needs-auth");
  const live: BotMcpLive = { servers, checking };

  function renderRow(row: BotMcpRow): ReactElement {
    const saving = pending?.name === row.name;
    return (
      <li key={row.name} className="bot-mcp-row" data-state={row.state}>
        <span className="bot-mcp-name mono">{row.name}</span>
        <span className="bot-mcp-state">
          {saving ? t("mcp.bot.saving") : botMcpStateText(row.state)}
        </span>
        {row.state === "failed" ? (
          <button
            type="button"
            className="btn txt sm"
            disabled={checking}
            onClick={() => check([row.name])}
          >
            {t("mcp.bot.retry")}
          </button>
        ) : null}
        <input
          type="checkbox"
          role="switch"
          className="bot-mcp-switch"
          aria-label={row.name}
          checked={row.on}
          aria-checked={row.on}
          aria-busy={saving}
          aria-describedby={off.all ? groupOffId : undefined}
          aria-disabled={busy && !stopped && row.usable ? true : undefined}
          disabled={stopped || !row.usable}
          onChange={(event) => change({ name: row.name, off: !event.target.checked })}
        />
        {row.state === "disabled" ? (
          <p className="bot-mcp-note">{t("mcp.bot.disabled_note")}</p>
        ) : null}
      </li>
    );
  }

  return (
    <section className="bot-mcp" aria-labelledby={titleId}>
      <h3 id={titleId}>{t("mcp.bot.title")}</h3>
      <p role="status" className="sr-only">
        {announce ? t(announce) : ""}
      </p>
      <p className="bot-mcp-note">{t("mcp.bot.hint")}</p>
      {mcpOff.writable ? null : <p className="bot-mcp-note">{t("mcp.bot.read_only")}</p>}
      <section className="bot-mcp-group" aria-labelledby={groupId}>
        <div className="bot-mcp-head">
          <h4 id={groupId}>{t("mcp.bot.group")}</h4>
          <span className="bot-mcp-state">
            {pending?.name === null
              ? t("mcp.bot.saving")
              : t(off.all ? "mcp.bot.state.off" : "mcp.bot.state.on")}
          </span>
          <input
            type="checkbox"
            role="switch"
            className="bot-mcp-switch"
            aria-label={t("mcp.bot.group_switch")}
            checked={!off.all}
            aria-checked={!off.all}
            aria-busy={pending?.name === null}
            aria-disabled={busy && !stopped ? true : undefined}
            disabled={stopped}
            onChange={(event) => change({ name: null, off: !event.target.checked })}
          />
        </div>
        {off.all ? (
          <p id={groupOffId} className="bot-mcp-note">
            {t("mcp.bot.group_off")}
          </p>
        ) : null}
        {read.kind === "none" ? (
          <div className="bot-mcp-empty">
            <p className="bot-mcp-note">{t("mcp.bot.empty")}</p>
            {onOpenChat ? (
              <button type="button" className="btn alt sm" onClick={() => onOpenChat(botId)}>
                {t("mcp.bot.open_chat")}
              </button>
            ) : null}
          </div>
        ) : null}
        {read.kind === "unchecked" ? (
          <p className="bot-mcp-note">{botMcpStateText("unchecked")}</p>
        ) : null}
        {read.kind === "live" ? (
          <p className="bot-mcp-note">
            {t("mcp.bot.stale")}
            {rows.length === 0 ? ` ${t("mcp.bot.none_listed")}` : ""}
          </p>
        ) : null}
        {rows.length > 0 ? <ul className="bot-mcp-list">{rows.map(renderRow)}</ul> : null}
        {needsSignIn ? (
          <details className="bot-mcp-signin">
            <summary>{t("mcp.bot.signin.title")}</summary>
            <ol>
              <li>
                {t("mcp.bot.signin.step1")}{" "}
                {vault ? (
                  <button type="button" className="btn txt sm" onClick={() => void copyPath()}>
                    {t("mcp.bot.signin.copy")}
                  </button>
                ) : null}
                {copied ? <span role="status">{t(copied)}</span> : null}
              </li>
              <li>{t("mcp.bot.signin.step2")}</li>
              <li>{t("mcp.bot.signin.step3")}</li>
            </ol>
          </details>
        ) : null}
        {inventoryApi ? (
          <button type="button" className="btn txt sm" disabled={checking} onClick={checkAgain}>
            {checking ? t("mcp.bot.checking") : t("mcp.bot.check_again")}
          </button>
        ) : null}
        {failure ? (
          <p role="alert" className="bot-mcp-error">
            {t(failure.message)}
            {failure.retry ? (
              <>
                {" "}
                <button
                  type="button"
                  className="btn txt sm"
                  disabled={stopped}
                  aria-disabled={busy ? true : undefined}
                  onClick={() => failure.retry && change(failure.retry)}
                >
                  {t("mcp.bot.try_again")}
                </button>
              </>
            ) : null}
          </p>
        ) : null}
      </section>
      {renderOwn ? renderOwn(live) : null}
    </section>
  );
}
