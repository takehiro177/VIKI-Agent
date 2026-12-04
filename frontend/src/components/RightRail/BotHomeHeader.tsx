/** The top of a Bot's Home in the right sidebar: who the Bot is, what it is doing, and the three
 * controls that stay at hand. Every item that needs a confirmation or a page of its own opens the
 * Bots page on this Bot through `onShowBot`, where today's confirmations live; nothing here
 * confirms or deletes. Names, roles and status text render as text nodes only. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useEffect, useRef, useState } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import type { VaultApi } from "../../state/vaultApi";
import { BotFace } from "../Bots/BotFace";
import { BotMemoryDialog } from "../Bots/BotMemoryDialog";
import type { BotStatus } from "../Bots/botStatus";
import { botName } from "../Bots/team";
import "./BotHomeHeader.css";

/** What the Memory button may open: App builds it (`botActivityMemory`) only for the Bot, chat and
 * vault in front, and the header checks it again against the row it draws. */
export interface BotMemoryAccess {
  api: Pick<VaultApi, "entries" | "note" | "metadata">;
  sessionId: string;
  botId: string;
  workspaceId: string;
  activeWorkspaceId: string;
  workspacePolicy: string;
  onOpenInVault?(ref: string): void;
  onOpenUrl(url: string): void;
  onOpenInEditor?(ref: string): void;
  onDraftReplacement?(request: string): Promise<boolean>;
}

export interface BotHomeHeaderProps {
  bot: BotRow;
  role: string;
  status: BotStatus;
  memory?: BotMemoryAccess;
  /** Usage is the whole team's: it opens the Bots page's Usage section, and is drawn only when
   * that page can show it. */
  usage: boolean;
  onShowBot(section: "team" | "usage", origin?: HTMLElement): void;
}

/** The modal a control sits in: the rail is a modal drawer below 800 px, and a view that refuses
 * to be left under an open modal lets a navigation through only when it names that modal. */
function originOf(element: Element | null): HTMLElement | undefined {
  return element?.closest<HTMLElement>('.rail-drawer, [aria-modal="true"]') ?? undefined;
}

export function BotHomeHeader({
  bot,
  role,
  status,
  memory,
  usage,
  onShowBot,
}: BotHomeHeaderProps): ReactElement {
  const name = botName(bot);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  // Held here, not inside Radix, so opening renders again: the portal target is read from the
  // trigger, which does not exist yet on the first render.
  const [menuOpen, setMenuOpen] = useState(false);

  const canViewMemory =
    memory?.botId === bot.bot_id &&
    memory.workspaceId === memory.activeWorkspaceId &&
    bot.workspace?.policy === memory.workspacePolicy;
  const kept = memory?.workspacePolicy === "ordinary" ? "vault" : "app";
  // Open only for the Bot, chat and workspace it was opened for.
  const memoryContext = JSON.stringify([
    bot.bot_id,
    memory?.sessionId,
    memory?.botId,
    memory?.workspaceId,
    memory?.activeWorkspaceId,
    memory?.workspacePolicy,
  ]);
  const [memoryOpen, setMemoryOpen] = useState<{
    context: string;
    api: BotMemoryAccess["api"];
  } | null>(null);
  useEffect(() => {
    setMemoryOpen((open) =>
      open && (open.context !== memoryContext || open.api !== memory?.api) ? null : open,
    );
  }, [memory?.api, memoryContext]);
  const isMemoryOpen =
    canViewMemory && memoryOpen?.context === memoryContext && memoryOpen.api === memory?.api;

  const items: { key: Parameters<typeof t>[0]; section: "team" | "usage" }[] = [
    { key: "bots.home.menu.newChat", section: "team" },
    { key: "bots.home.menu.newThread", section: "team" },
    ...(usage ? [{ key: "bots.home.menu.usage" as const, section: "usage" as const }] : []),
    { key: "bots.home.menu.delivery", section: "team" },
    { key: "bots.home.menu.remove", section: "team" },
  ];

  return (
    <header className="bot-home-header">
      <div className="bot-home-header-who">
        <BotFace
          profileId={bot.profile_id}
          identity={bot.profile?.identity ?? null}
          name={name}
          size={32}
          state={status.state}
          decorative
        />
        <div className="bot-home-header-text">
          <strong className="bot-home-header-name">{name}</strong>
          {role ? <span className="bot-home-header-role">{role}</span> : null}
          <span className="bot-home-header-status">{status.text}</span>
        </div>
      </div>
      <div className="bot-home-header-actions">
        {canViewMemory ? (
          <button
            type="button"
            className="btn txt sm bot-home-header-btn"
            onClick={() => memory && setMemoryOpen({ context: memoryContext, api: memory.api })}
          >
            {t("bots.chat.memory")}
          </button>
        ) : null}
        <button
          ref={settingsRef}
          type="button"
          className="btn txt sm bot-home-header-btn"
          aria-label={tf("bots.home.settingsFor", { name })}
          onClick={() => onShowBot("team", originOf(settingsRef.current))}
        >
          {t("bots.home.settings")}
        </button>
        <Dropdown.Root open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
          <Dropdown.Trigger
            ref={triggerRef}
            className="btn txt sm bot-home-header-btn bot-home-header-more"
            aria-label={tf("bots.home.moreFor", { name })}
          >
            {t("bots.home.more")}
          </Dropdown.Trigger>
          {/* Portalled so the rail's scroll box cannot clip it; into the drawer when the rail is
              one, because the drawer is modal and owns focus and Escape. */}
          <Dropdown.Portal container={triggerRef.current?.closest<HTMLElement>(".rail-drawer")}>
            <Dropdown.Content
              className="bot-home-header-menu menu-panel"
              align="end"
              sideOffset={6}
              collisionPadding={8}
            >
              {items.map((item) => (
                <Dropdown.Item
                  key={item.key}
                  className="mi"
                  onSelect={() => onShowBot(item.section, originOf(triggerRef.current))}
                >
                  {t(item.key)}
                </Dropdown.Item>
              ))}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      </div>
      {memory && isMemoryOpen ? (
        <BotMemoryDialog
          api={memory.api}
          workspaceId={memory.workspaceId}
          bot={{ bot_id: bot.bot_id, name }}
          onClose={() => setMemoryOpen(null)}
          kept={kept}
          {...(kept === "vault" && memory.onOpenInVault
            ? { onOpenInVault: memory.onOpenInVault }
            : {})}
          onOpenUrl={memory.onOpenUrl}
          {...(memory.onOpenInEditor ? { onOpenInEditor: memory.onOpenInEditor } : {})}
          {...(memory.onDraftReplacement ? { onDraftReplacement: memory.onDraftReplacement } : {})}
        />
      ) : null}
    </header>
  );
}
