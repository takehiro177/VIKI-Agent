/** The Bots section of the left rail: one line per Bot of the active vault, and under an open Bot
 * its chats. `state/botTree.ts` decides which Bots and chats there are and in what order; this draws
 * them with no clock of its own (`nowMs` comes in) and no request. Names, titles and reasons render
 * as text nodes only. */

import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useId, useRef, useState } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import {
  BOTS_FOLD,
  type BotTree,
  type BotTreeBot,
  type BotTreeChat,
  botFoldKey,
  olderFoldKey,
} from "../../state/botTree";
import { agentLabel, type ChatAgent } from "../../state/chatAgents";
import { timeLabel } from "../../state/rows";
import { AgentIcon } from "../AgentMark/AgentMark";
import { BotFace } from "../Bots/BotFace";
import type { TaskLabel, TaskLabelOf } from "../Bots/botTaskLabel";
import { READINESS_TEXT } from "../Bots/teamReadiness";
import { Icon } from "../Icon/Icon";
import { type CardWorktree, chipFacts } from "../RightRail/botHomeWork";
import { StateMark } from "./StateMark";
import "./BotsSection.css";

/** `no_vault`: the active workspace is not a vault, so the list is not read and none is drawn. */
export type BotsSectionRead = "loading" | "ready" | "failed" | "no_vault";

/** One shared thread as a row: `id` is the shared thread's own id, never a chat's session id, and
 * it is opened only through `onOpenThread`. */
export interface ThreadRow {
  id: string;
  title: string;
  state: BotTreeChat["state"];
  modified: string | null;
  selected: boolean;
}

export interface BotsSectionProps {
  tree: BotTree;
  taskLabelOf?: TaskLabelOf;
  worktrees?: ReadonlyMap<string, CardWorktree>;
  providerOf?(sessionId: string): ChatAgent;
  read: BotsSectionRead;
  nowMs: number;
  onFold(key: string): void;
  /** The five that navigate get the modal their control sits in, when there is one (see
   * `modalArgs`), as the rail's own destinations do. */
  onOpenBot(bot: BotRow, modalOrigin?: HTMLElement): void;
  onOpenChat(sessionId: string, modalOrigin?: HTMLElement): void;
  onShowBot(bot: BotRow, modalOrigin?: HTMLElement): void;
  onNewBot(modalOrigin?: HTMLElement): void;
  onManage(modalOrigin?: HTMLElement): void;
  onRetry(): void;
  /** Optional so a caller that has no threads draws the section as before. */
  threads?: ThreadRow[];
  onOpenThread?(id: string, modalOrigin?: HTMLElement): void;
  onNewThread?(modalOrigin?: HTMLElement): void;
  /** Why New shared thread cannot be used now; it is disabled while this is set. */
  newThreadBlocked?: string;
}

/** The modal a control sits in, as the trailing argument of its callback: the rail is a modal
 * drawer below 800 px, and a view that refuses to be left under an open modal (the Vault) lets a
 * navigation through only when it names that modal as its origin. Docked, there is none, and the
 * callback gets no extra argument. */
function modalArgs(element: Element | null): [] | [HTMLElement] {
  const modal = element?.closest<HTMLElement>('[aria-modal="true"]');
  return modal ? [modal] : [];
}

/** The full sentence is the row's `title`; the short word is what a narrow row can show whole. */
const BLOCKED_REASON = {
  archived: { word: "Archived", sentence: t("profiles.reason.profile_blocked") },
  transcript_missing: {
    word: "No transcript",
    sentence: t("profiles.reason.transcript_missing"),
  },
} as const;

export function BotsSection({
  tree,
  taskLabelOf,
  worktrees,
  providerOf,
  read,
  nowMs,
  onFold,
  onOpenBot,
  onOpenChat,
  onShowBot,
  onNewBot,
  onManage,
  onRetry,
  threads,
  onOpenThread,
  onNewThread,
  newThreadBlocked,
}: BotsSectionProps): ReactElement {
  const blockedId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Held here, not inside Radix, so opening renders again: the portal target is read from the
  // trigger, which does not exist yet on the first render.
  const [menuOpen, setMenuOpen] = useState(false);

  let body: ReactElement | null = null;
  if (tree.open && read === "no_vault") {
    // No vault, so no list was read and nothing here can be acted on: one sentence, no rows.
    body = (
      <div className="rail-bots-note">
        <p>{READINESS_TEXT.no_vault}</p>
      </div>
    );
  } else if (tree.open) {
    const empty = tree.bots.length === 0;
    body = (
      <>
        {empty && read === "loading" ? (
          <ul className="rail-bot-list" aria-busy="true" aria-label="Loading Bots" />
        ) : null}
        {empty && read === "ready" ? (
          <div className="rail-bots-note">
            <p>No Bots yet.</p>
            <button
              type="button"
              className="rail-bots-link"
              onClick={(event) => onManage(...modalArgs(event.currentTarget))}
            >
              Add your team
            </button>
          </div>
        ) : null}
        {empty ? null : (
          <ul className="rail-bot-list">
            {tree.bots.map((node) => (
              <li key={node.bot.bot_id}>
                <BotItem
                  node={node}
                  taskLabelOf={taskLabelOf}
                  worktrees={worktrees}
                  providerOf={providerOf}
                  nowMs={nowMs}
                  onFold={onFold}
                  onOpenBot={onOpenBot}
                  onOpenChat={onOpenChat}
                  onShowBot={onShowBot}
                />
              </li>
            ))}
          </ul>
        )}
        {threads && threads.length > 0 ? (
          <ul className="rail-bot-list">
            {threads.map((row) => (
              <li key={row.id}>
                <ThreadItem row={row} nowMs={nowMs} onOpenThread={onOpenThread} />
              </li>
            ))}
          </ul>
        ) : null}
        {read === "failed" ? (
          <div className="rail-bots-note">
            <p role="status">Bots could not be read.</p>
            <button type="button" className="rail-bots-link" onClick={onRetry}>
              Retry
            </button>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <section className="rail-bots" aria-label="Bots and their chats">
      <div className="rail-fold-head">
        <button
          type="button"
          className="rail-fold"
          aria-expanded={tree.open}
          onClick={() => onFold(BOTS_FOLD)}
        >
          <Icon name="chevron" size={12} />
          <span className="rail-fold-label">Bots</span>
          {tree.count !== null ? (
            <>
              {" "}
              <span className="rail-fold-count">{tree.count}</span>
            </>
          ) : null}
        </button>
        <Dropdown.Root open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
          <Dropdown.Trigger
            ref={triggerRef}
            className="rail-bots-add"
            aria-label="Add or manage Bots"
            title="Add or manage Bots"
          >
            <Icon name="plus" size={14} />
          </Dropdown.Trigger>
          {/* Portalled so the rail's scroll box cannot clip it; into the drawer when the rail is
              one, because the drawer is modal and owns focus and Escape. */}
          <Dropdown.Portal container={triggerRef.current?.closest<HTMLElement>(".rail-drawer")}>
            <Dropdown.Content
              className="rail-bots-menu menu-panel"
              align="end"
              sideOffset={6}
              collisionPadding={8}
            >
              {/* The trigger, not the item: the menu is portalled, into the drawer only when the
                  trigger is in one. */}
              <Dropdown.Item
                className="mi"
                onSelect={() => onNewBot(...modalArgs(triggerRef.current))}
              >
                New Bot
              </Dropdown.Item>
              {onNewThread ? (
                <Dropdown.Item
                  className="mi"
                  disabled={newThreadBlocked !== undefined}
                  aria-describedby={newThreadBlocked !== undefined ? blockedId : undefined}
                  onSelect={() => onNewThread(...modalArgs(triggerRef.current))}
                >
                  New shared thread
                  {newThreadBlocked !== undefined ? (
                    <span id={blockedId} className="rail-bots-menu-reason">
                      {newThreadBlocked}
                    </span>
                  ) : null}
                </Dropdown.Item>
              ) : null}
              <Dropdown.Item
                className="mi"
                onSelect={() => onManage(...modalArgs(triggerRef.current))}
              >
                Manage Bots
              </Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      </div>
      {body}
    </section>
  );
}

interface BotItemProps {
  taskLabelOf: TaskLabelOf | undefined;
  worktrees: BotsSectionProps["worktrees"];
  providerOf: BotsSectionProps["providerOf"];
  node: BotTreeBot;
  nowMs: number;
  onFold(key: string): void;
  onOpenBot(bot: BotRow, modalOrigin?: HTMLElement): void;
  onOpenChat(sessionId: string, modalOrigin?: HTMLElement): void;
  onShowBot(bot: BotRow, modalOrigin?: HTMLElement): void;
}

function BotItem({
  node,
  taskLabelOf,
  worktrees,
  providerOf,
  nowMs,
  onFold,
  onOpenBot,
  onOpenChat,
  onShowBot,
}: BotItemProps): ReactElement {
  const { bot, name } = node;
  const meta =
    node.working > 0 ? `${node.working} working` : node.newest ? timeLabel(node.newest, nowMs) : "";
  const chatRow = (chat: BotTreeChat): ReactElement => (
    <li key={chat.sessionId}>
      <ChatItem
        chat={chat}
        name={name}
        task={chat.main ? undefined : taskLabelOf?.(bot, chat.sessionId, chat.title)}
        run={bot.card_runs?.find((run) => run.session_id === chat.sessionId)}
        worktrees={worktrees}
        provider={providerOf?.(chat.sessionId) ?? "claude"}
        nowMs={nowMs}
        // The main chat is the Bot's own front door: it opens through the Bot, which can start it.
        onClick={(row) => {
          const modal = modalArgs(row);
          if (chat.blocked) onShowBot(bot, ...modal);
          else if (chat.main) onOpenBot(bot, ...modal);
          else onOpenChat(chat.sessionId, ...modal);
        }}
      />
    </li>
  );

  return (
    <>
      <div className="rail-bot-row">
        <button
          type="button"
          className="rail-bot-chevron"
          aria-label={`${name} chats`}
          title={`${name} chats`}
          aria-expanded={node.open}
          onClick={() => onFold(botFoldKey(bot.bot_id))}
        >
          <Icon name="chevron" size={12} />
        </button>
        <button
          type="button"
          className="rail-bot-open"
          aria-label={`Open ${name}`}
          title={node.status.text}
          onClick={(event) => onOpenBot(bot, ...modalArgs(event.currentTarget))}
        >
          <BotFace
            profileId={bot.profile_id}
            identity={bot.profile?.identity ?? null}
            name={name}
            size={24}
            state={node.status.state}
            frontDoor={node.seat === "chief"}
            decorative
          />
          <span className="rail-bot-name">{name}</span>
          {meta ? <span className="rail-bot-meta">{meta}</span> : null}
        </button>
      </div>
      {node.open ? (
        <ul className="rail-bot-chats">
          {node.chats.map(chatRow)}
          {node.olderOpen ? node.older.map(chatRow) : null}
          {node.older.length > 0 ? (
            <li>
              <button
                type="button"
                className="rail-bot-older"
                aria-expanded={node.olderOpen}
                onClick={() => onFold(olderFoldKey(bot.bot_id))}
              >
                {node.olderOpen ? "Hide older" : `Show ${node.older.length} older`}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </>
  );
}

function ChatItem({
  chat,
  name,
  task,
  run,
  worktrees,
  provider,
  nowMs,
  onClick,
}: {
  chat: BotTreeChat;
  name: string;
  task: TaskLabel | undefined;
  run: NonNullable<BotRow["card_runs"]>[number] | undefined;
  worktrees: BotsSectionProps["worktrees"];
  provider: ChatAgent;
  nowMs: number;
  /** Gets the row's own button, from which the caller reads the modal it sits in. */
  onClick(row: HTMLElement): void;
}): ReactElement {
  const linked = run ? worktrees?.get(run.ref) : undefined;
  const worktree = task && task.copy?.worktree_id !== linked?.worktreeId ? undefined : linked;
  const copyName = worktree?.name ?? task?.copy?.name ?? task?.copy?.branch;
  const fallback =
    run?.ref.split("/").pop()?.replace(/\.md$/iu, "") || (chat.main ? "Main chat" : "Task chat");
  const title =
    task?.title ||
    (!chat.title.trim() || chat.title === name || chat.title === "Untitled session"
      ? fallback
      : chat.title);
  const pull = worktree?.row?.pull;
  const pr = task?.pr ?? (pull && pull.kind !== "none" ? `#${pull.number}` : "");
  const state = chat.state ?? (run?.state === "live" ? "working" : null);
  const details = [run?.kind, copyName, task ? pr : worktree && chipFacts(worktree).text]
    .filter(Boolean)
    .join(" · ");
  const reason = chat.blocked ? BLOCKED_REASON[chat.blocked] : null;
  const aside = reason?.word ?? (chat.modified ? timeLabel(chat.modified, nowMs) : "");
  return (
    <button
      type="button"
      className="rail-bot-chat"
      aria-current={chat.selected ? "true" : undefined}
      data-blocked={chat.blocked ? "true" : undefined}
      title={reason?.sentence ?? [title, details].filter(Boolean).join("\n")}
      onClick={(event) => onClick(event.currentTarget)}
    >
      <span className="rail-bot-glyph">
        {state ? (
          <StateMark state={state} size={14} />
        ) : (
          <span aria-hidden="true" title={agentLabel(provider)}>
            <AgentIcon agent={provider} size={14} />
          </span>
        )}
      </span>
      <span className="rail-bot-chat-lines">
        <span className="rail-bot-chat-title">{title}</span>
        {!state || run ? <span className="sr-only">{agentLabel(provider)}</span> : null}
        {run || state || task?.copy ? (
          <span className="rail-bot-chat-work">
            {state ? <AgentIcon agent={provider} size={14} /> : null}
            <span>{[run?.kind, copyName].filter(Boolean).join(" · ") || agentLabel(provider)}</span>
            {pr ? <strong>{pr}</strong> : null}
          </span>
        ) : null}
      </span>
      {aside ? <span className="rail-bot-chat-aside">{aside}</span> : null}
    </button>
  );
}

/** Shaped like a Bot's row so the two read as one list: the Bot threads icon sits where the face
 * does, and the chevron's column is left empty because a thread has no chats to fold. */
function ThreadItem({
  row,
  nowMs,
  onOpenThread,
}: {
  row: ThreadRow;
  nowMs: number;
  onOpenThread: BotsSectionProps["onOpenThread"];
}): ReactElement {
  const title = row.title || "New thread";
  const age = row.modified ? timeLabel(row.modified, nowMs) : "";
  return (
    <div className="rail-bot-row rail-thread-row">
      <span className="rail-thread-gap" aria-hidden="true" />
      <button
        type="button"
        className="rail-bot-open rail-thread-open"
        aria-current={row.selected ? "true" : undefined}
        onClick={(event) => onOpenThread?.(row.id, ...modalArgs(event.currentTarget))}
      >
        <span className="rail-thread-icon">
          <Icon name="threads" size={16} />
        </span>
        {row.state ? (
          <span className="rail-bot-glyph">
            <StateMark state={row.state} size={14} />
          </span>
        ) : null}
        <span className="rail-bot-name rail-thread-name">
          <span className="rail-thread-tag">#</span>{" "}
          <span className="rail-thread-title">{title.replace(/^#\s*/u, "")}</span>
        </span>{" "}
        {age ? <span className="rail-bot-meta">{age}</span> : null}
      </button>
    </div>
  );
}
