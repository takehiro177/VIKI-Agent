/** A Bot's Home in the right sidebar: its header, its cards by state with Kanban's own answer
 * path, then Automations. The cards part reads the vault only while it is mounted, and only for a
 * Bot of the active vault: another vault's Bot has no cards here. Card titles, Bot names and
 * session text render as text nodes only. */
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import type { VaultApi } from "../../state/vaultApi";
import { RECEIPT_LABELS } from "../Bots/BotChatActivity";
import type { BotStatus } from "../Bots/botStatus";
import { botName } from "../Bots/team";
import { KanbanNeedsYou, type NeedsYouItem } from "../Kanban/KanbanNeedsYou";
import type { KanbanViewProps } from "../Kanban/KanbanView";
import {
  cardRuns,
  type KanbanCard,
  type KanbanNotice,
  kanbanLanes,
  type NeedsYouSet,
  needsYouSet,
  startTarget,
  wakeTarget,
} from "../Kanban/kanbanCards";
import { wakeThreadMessage } from "../Kanban/kanbanMessage";
import { type KanbanWrite, useCardAnswer, type WakeResult } from "../Kanban/useCardAnswer";
import { useKanbanRead } from "../Kanban/useKanbanRead";
import { Loading } from "../Loading/Loading";
import { BotHomeCards } from "./BotHomeCards";
import { BotHomeHeader, type BotMemoryAccess } from "./BotHomeHeader";
import { botCardGroups, botSeat, runChat } from "./botHomeGroups";
import { RailSection } from "./RailSection";

export interface BotHomeProps {
  bot: BotRow;
  role: string;
  status: BotStatus;
  /** Absent when no vault is active: the header and Automations still draw, the cards do not. */
  api?: Pick<VaultApi, "entries" | "metadata"> & Partial<Pick<VaultApi, "note">>;
  botsApi?: Pick<BotsApi, "list">;
  workspaceId: string;
  changes: number;
  online: boolean;
  /** A change here asks for a new read, as a Bot-owned routine change does. */
  refreshKey?: string;
  write: KanbanWrite | null;
  onWake?: KanbanViewProps["onWake"];
  onResume?: KanbanViewProps["onResume"];
  /** A stopped code card's Resume goes through Start, as on Kanban, so its worktree is reused. */
  onStartCard?: KanbanViewProps["onStartCard"];
  /** Lets a code card's worktree go once Approve or Cancel card passed its undo window, as on
   * Kanban. */
  onReleaseCard?: KanbanViewProps["onReleaseCard"];
  memory?: BotMemoryAccess;
  usage: boolean;
  folds: ReadonlyMap<string, boolean>;
  onFold(key: string, open: boolean): void;
  routines?: ReactNode;
  onShowBot(section: "team" | "usage", origin?: HTMLElement): void;
  onOpenChat(sessionId: string): void;
  /** Session ids of the chats waiting on the owner; their cards join Needs you. */
  asking?: ReadonlySet<string>;
  onOpenNote(ref: string): void;
  onOpenKanban(): void;
  onOpenSession(sessionId: string): void;
  nowMs?: number;
}

interface FrameProps {
  fresh: BotRow;
  role: string;
  status: BotStatus;
  memory?: BotMemoryAccess | undefined;
  usage: boolean;
  onShowBot: BotHomeProps["onShowBot"];
  routines?: ReactNode;
  onOpenSession(sessionId: string): void;
  cards: ReactNode;
}

/** The region: header, the cards part, then the routines slot and the latest-run receipt. */
function Frame({
  fresh,
  role,
  status,
  memory,
  usage,
  onShowBot,
  routines,
  onOpenSession,
  cards,
}: FrameProps): ReactElement {
  const receipt = fresh.latest_delivery;
  const receiptView = receipt ? (
    <section aria-label="Latest routine result">
      <p>{`Routine outcome: ${RECEIPT_LABELS[receipt.outcome]}`}</p>
      <button
        type="button"
        className="btn txt sm"
        onClick={() => onOpenSession(receipt.session_id)}
      >
        Open latest run chat
      </button>
      {receipt.state === "off" ? null : (
        <p>{`Mattermost delivery: ${RECEIPT_LABELS[receipt.state]}`}</p>
      )}
    </section>
  ) : null;
  return (
    <section className="bot-home" aria-label="Bot activity">
      <BotHomeHeader
        bot={fresh}
        role={role}
        status={status}
        {...(memory === undefined ? {} : { memory })}
        usage={usage}
        onShowBot={onShowBot}
      />
      {cards}
      {routines}
      {receiptView && !routines ? (
        <RailSection title={t("bots.activity.routines")}>{receiptView}</RailSection>
      ) : (
        receiptView
      )}
    </section>
  );
}

export function BotHome(props: BotHomeProps): ReactElement {
  const { api, bot, workspaceId } = props;
  if (api !== undefined && bot.workspace_id === workspaceId) {
    return <BotHomeRead {...props} api={api} />;
  }
  return (
    <Frame
      fresh={bot}
      role={props.role}
      status={props.status}
      memory={props.memory}
      usage={props.usage}
      onShowBot={props.onShowBot}
      routines={props.routines}
      onOpenSession={props.onOpenSession}
      cards={null}
    />
  );
}

function BotHomeRead({
  bot,
  role,
  status,
  api,
  botsApi,
  workspaceId,
  changes,
  online,
  refreshKey,
  write,
  onWake,
  onResume,
  onStartCard,
  onReleaseCard,
  memory,
  usage,
  folds,
  onFold,
  routines,
  onShowBot,
  onOpenChat,
  asking,
  onOpenNote,
  onOpenKanban,
  onOpenSession,
  nowMs,
}: BotHomeProps & { api: NonNullable<BotHomeProps["api"]> }): ReactElement {
  const { state, bots, request } = useKanbanRead({
    api,
    workspaceId,
    ...(botsApi === undefined ? {} : { botsApi }),
    changes,
    online,
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  const firstKey = useRef(refreshKey);
  useEffect(() => {
    if (firstKey.current === refreshKey) return;
    firstKey.current = refreshKey;
    request();
  }, [refreshKey, request]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { notice, saving, lockedRef, answer, undo } = useCardAnswer({
    write,
    ...(onWake === undefined
      ? {}
      : {
          // The ref never enters the message sent in the owner's voice: only the fixed text,
          // and a fresh task thread's own line (as KanbanView does).
          wake: (target: BotRow, ref: string) =>
            onWake(target, t("kanban.wake.message"), wakeThreadMessage(ref), ref),
        }),
    ...(onReleaseCard === undefined ? {} : { release: onReleaseCard }),
    onSettled: () => request(),
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  // A save conflict opens no undo window, so nothing else would ask for the read it needs.
  useEffect(() => {
    if (notice?.kind === "changed") request();
  }, [notice, request]);

  const [resuming, setResuming] = useState(false);
  const resumingRef = useRef(false);
  const [resumeNotice, setResumeNotice] = useState<KanbanNotice | null>(null);

  const ready = state.phase === "ready" && state.workspaceId === workspaceId ? state : null;
  const lanes = ready ? kanbanLanes(ready.listing, ready.items, nowMs ?? Date.now()) : [];
  const runs = cardRuns(bots, workspaceId);
  const fresh = bots.find((row) => row.bot_id === bot.bot_id) ?? bot;
  const set: NeedsYouSet = ready
    ? needsYouSet(lanes, ready.listing, runs, ready.waitingSince, asking)
    : { cards: [], held: [], stopped: [], asking: [] };
  const seat = botSeat(fresh, bots.length > 0 ? bots : [bot], workspaceId);
  const groups = botCardGroups({ lanes, set, runs, botId: bot.bot_id, seat });
  const stoppedRefs = new Set(set.stopped.map((card) => card.ref));
  const askingRefs = new Set(set.asking.map((card) => card.ref));

  function needsItem(card: KanbanCard): NeedsYouItem {
    const target = wakeTarget(card.owners, bots, workspaceId);
    const stoppedBot = stoppedRefs.has(card.ref) ? runs.get(card.ref)?.bot : undefined;
    const askingRun = askingRefs.has(card.ref) ? runs.get(card.ref) : undefined;
    return {
      card,
      read: ready?.bodies.get(card.ref) ?? null,
      ownerTags: null,
      botName: target && "bot" in target ? target.name : null,
      ...(stoppedBot === undefined ? {} : { stopped: { botName: botName(stoppedBot) } }),
      ...(askingRun?.run.session_id === undefined
        ? {}
        : { asking: { botName: botName(askingRun.bot), sessionId: askingRun.run.session_id } }),
    };
  }

  /** A stopped card's Resume: the run's own Bot (never the card's current wake target), at most
   * one in flight, as KanbanView's `resumeItem`. A code card (`startTarget` answers start)
   * resumes through Start with its owner Bot instead, so its worktree is reused. */
  async function resumeItem(item: NeedsYouItem): Promise<void> {
    if (resumingRef.current) return;
    const view = runs.get(item.card.ref);
    if (!view) return;
    const target = onStartCard ? startTarget(item.card, bots, workspaceId) : null;
    const starting = target?.kind === "start" ? target : null;
    if (!starting && !onResume) return;
    resumingRef.current = true;
    setResuming(true);
    let result: WakeResult;
    let runBot = view.bot;
    try {
      if (starting && onStartCard) {
        runBot = starting.bot;
        await onStartCard(item.card, starting.botId);
        result = "thread";
      } else if (onResume) {
        result = await onResume(view.bot, item.card.ref);
      } else {
        result = "failed";
      }
    } catch {
      result = "failed";
    }
    resumingRef.current = false;
    if (!mountedRef.current) return;
    setResuming(false);
    setResumeNotice(
      result === "thread"
        ? { kind: "resumed", title: item.card.title, bot: runBot }
        : result === "full"
          ? { kind: "resume_full", title: item.card.title, bot: runBot }
          : { kind: "resume_failed", title: item.card.title, bot: runBot },
    );
  }

  const needsProps = {
    embedded: true,
    counts: null,
    reading: ready?.reading ?? false,
    canWrite: write !== null,
    saving: saving || resuming,
    lockedRef,
    onAnswer: (item: NeedsYouItem, value: Parameters<typeof answer>[3]) => {
      if (!item.read || write === null) return;
      void answer(item.card, item.read, wakeTarget(item.card.owners, bots, workspaceId), value);
    },
    onUndo: () => {
      void undo();
    },
    onOpenNote,
    onResume: (item: NeedsYouItem) => {
      void resumeItem(item);
    },
    onOpenChat,
  };
  const activeNotice = notice ?? resumeNotice;

  const body = !ready ? (
    state.phase === "error" ? (
      <p role="alert">{t("kanban.error")}</p>
    ) : (
      <Loading>{t("kanban.loading")}</Loading>
    )
  ) : groups.length === 0 ? (
    <>
      <p className="rail-empty">{t("bots.home.noCards")}</p>
      <button type="button" className="btn txt sm" onClick={onOpenKanban}>
        {t("bots.home.openKanban")}
      </button>
      {activeNotice ? <KanbanNeedsYou {...needsProps} items={[]} notice={activeNotice} /> : null}
    </>
  ) : (
    <>
      {/* The notice and its Undo stay up after the answered card has left Needs you (or its
          group is folded): the window is still open until it ends. */}
      {activeNotice ? <KanbanNeedsYou {...needsProps} items={[]} notice={activeNotice} /> : null}
      <BotHomeCards
        groups={groups}
        folds={folds}
        onFold={onFold}
        renderNeeds={(cards) => (
          <>
            <KanbanNeedsYou {...needsProps} items={cards.map(needsItem)} notice={null} />
            {write === null ? (
              <>
                <p className="rail-empty">{t("bots.home.answerInKanban")}</p>
                <button type="button" className="btn txt sm" onClick={onOpenKanban}>
                  {t("bots.home.openKanban")}
                </button>
              </>
            ) : null}
          </>
        )}
        chatOf={(ref) => runChat(runs, ref)}
        onOpenChat={onOpenChat}
        onOpenNote={onOpenNote}
      />
    </>
  );

  return (
    <Frame
      fresh={fresh}
      role={role}
      status={status}
      memory={memory}
      usage={usage}
      onShowBot={onShowBot}
      routines={routines}
      onOpenSession={onOpenSession}
      cards={body}
    />
  );
}
