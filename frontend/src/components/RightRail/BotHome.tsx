/** A Bot's Home in the right sidebar: its header, its cards by state with Kanban's own answer
 * path, then Automations. The cards part reads the vault only while it is mounted, and only for a
 * Bot of the active vault: another vault's Bot has no cards here. Card titles, Bot names and
 * session text render as text nodes only. */
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { LimitsApi } from "../../clients/conversations/limitsApi";
import type { BotLearningApi } from "../../clients/messaging/botLearningApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import type { HealthRead, ProjectGroup, ProjectsTimers, PullRead } from "../../state/projects";
import type { VaultApi } from "../../state/vaultApi";
import { RECEIPT_LABELS } from "../Bots/BotChatActivity";
import type { BotStatus } from "../Bots/botStatus";
import { botName, teamRoster } from "../Bots/team";
import {
  checkPassed,
  currentCheck,
  isProven,
  publishWaits,
  requiresProof,
  reviewAssessment,
  workerEntries,
  workerRun,
} from "../Kanban/cardChecks";
import type { HealView } from "../Kanban/cardHeals";
import { KanbanNeedsYou, type NeedsYouItem } from "../Kanban/KanbanNeedsYou";
import type { KanbanViewProps } from "../Kanban/KanbanView";
import {
  cardRuns,
  cardsAwaitingStart,
  type KanbanCard,
  type KanbanNotice,
  kanbanLanes,
  type NeedsYouSet,
  needsYouSet,
  startTarget,
  wakeTarget,
} from "../Kanban/kanbanCards";
import { answerWake, cardLineWords } from "../Kanban/kanbanMessage";
import { autoSlugs, NO_ROUTE, reviewPlaces, reviewRoute } from "../Kanban/reviewRoute";
import { type KanbanWrite, useCardAnswer, type WakeResult } from "../Kanban/useCardAnswer";
import { useCardKeys } from "../Kanban/useCardKeys";
import { useKanbanRead } from "../Kanban/useKanbanRead";
import { Loading } from "../Loading/Loading";
import { BotHomeCards, BotHomeChip } from "./BotHomeCards";
import { BotHomeHeader, type BotMemoryAccess } from "./BotHomeHeader";
import { BotHomeLessons, LESSONS_FOLD } from "./BotHomeLessons";
import { BotHomeUsage } from "./BotHomeUsageLine";
import { useClosedBodies } from "./botHomeClosed";
import {
  botCardGroups,
  botSeat,
  HOME_FOLD,
  homeFoldDefault,
  runChat,
  shownRows,
} from "./botHomeGroups";
import { type BotHomeRefreshInput, useBotHomeRefresh } from "./botHomeRefresh";
import { type CardWorktree, cardWorktrees, closedResult, homeProjects } from "./botHomeWork";
import { RailSection } from "./RailSection";

/** The most closed rows whose bodies are read, even after Show more. */
const CLOSED_READ_MAX = 20;
const NO_TIMES: ReadonlyMap<string, number> = new Map();
const NO_WORKTREES: ReadonlyMap<string, CardWorktree> = new Map();
const noop = (): void => {};

/** What Bot Home needs from the projects store to show where a card works; App passes it only
 * when the code and roots clients exist. */
export interface BotHomeWork {
  taskCopy?: BotHomeRefreshInput["taskCopy"];
  groups: readonly ProjectGroup[];
  pulls?: ReadonlyMap<string, PullRead> | undefined;
  health?: ReadonlyMap<string, HealthRead> | undefined;
  refreshRoots: () => void;
  /** The store's health read for these projects (it keeps its own gap). */
  nudge: (projectIds: readonly string[]) => void;
  /** The pull-request read of one project; absent without a pulls client. */
  askPulls?: ((projectId: string) => void) | undefined;
  onOpenWorktree: (workspaceId: string, worktreeId: string) => void;
}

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
  autoVault?: boolean;
  autoIds?: ReadonlySet<string>;
  onWake?: KanbanViewProps["onWake"];
  onResume?: KanbanViewProps["onResume"];
  /** A stopped code card's Resume goes through Start, as on Kanban, so its worktree is reused. */
  onStartCard?: KanbanViewProps["onStartCard"];
  /** Lets a code card's worktree go once Approve or Cancel card passed its undo window, as on
   * Kanban. */
  onReleaseCard?: KanbanViewProps["onReleaseCard"];
  /** The card's copy, as on Kanban, so Home too says before Approve that a publish waits. */
  cardCopy?: KanbanViewProps["cardCopy"];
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
  /** The Bots page on an empty seat, as on Kanban. */
  onOpenSeat?: KanbanViewProps["onOpenSeat"];
  onOpenSession(sessionId: string): void;
  nowMs?: number;
  /** Whether this Home is on screen; the usage, lessons, project and closed-card reads run only
   * while it is. */
  shown?: boolean;
  /** App's refresh cue (`${selectedId}:${replyLanded}`): a new value reads the facts again. */
  cue?: string;
  work?: BotHomeWork;
  limitsApi?: LimitsApi;
  learningApi?: BotLearningApi;
  /** ISO stamps of this Bot's next routine runs, for the usage line. */
  nextRuns?: readonly string[];
  /** A chat's title for a lesson's evidence session, or null when unknown. */
  labelOf?: (sessionId: string) => string | null;
  /** The pull-request poll's timers; a test passes its own. */
  timers?: ProjectsTimers;
  /** The heal runner's view: a stopped card it is healing leaves Needs you; without it, today's rule. */
  heal?: HealView | null;
  /** The vault's cards whose automatic start waits for the owner's first Start. */
  awaitingStart?: ReadonlySet<string> | undefined;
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
  top?: ReactNode;
  cards: ReactNode;
}

function Frame({
  fresh,
  role,
  status,
  memory,
  usage,
  onShowBot,
  routines,
  onOpenSession,
  top,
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
      {top}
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
  autoVault,
  autoIds,
  onWake,
  onResume,
  onStartCard,
  onReleaseCard,
  cardCopy,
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
  onOpenSeat,
  onOpenSession,
  nowMs,
  shown = true,
  cue = "",
  work,
  limitsApi,
  learningApi,
  nextRuns = [],
  labelOf,
  timers,
  heal,
  awaitingStart,
}: BotHomeProps & { api: NonNullable<BotHomeProps["api"]> }): ReactElement {
  const kanban = useKanbanRead({
    readDone: false,
    api,
    workspaceId,
    ...(botsApi === undefined ? {} : { botsApi }),
    changes,
    online,
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  const { state, bots, botsRead, waiting: heldReviews, request } = kanban;
  const knownRuns = botsApi === undefined || botsRead;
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
    ...answerWake(kanban, workspaceId, { onWake, onStartCard, autoVault, autoIds, nowMs }),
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
  const [startRefusal, setStartRefusal] = useState<{ ref: string; text: string } | null>(null);
  const [resumeNotice, setResumeNotice] = useState<KanbanNotice | null>(null);

  const ready = state.phase === "ready" && state.workspaceId === workspaceId ? state : null;
  const lanes = ready ? kanbanLanes(ready.listing, ready.items, nowMs ?? Date.now()) : [];
  const runs = cardRuns(bots, workspaceId);
  const fresh = bots.find((row) => row.bot_id === bot.bot_id) ?? bot;
  const rule = heal?.workspaceId === workspaceId ? heal : undefined;
  // With a heal view a stopped card's run is its worker run (an Ops run is not the one that stopped).
  const opsBotId = rule
    ? (teamRoster(bots, workspaceId).seats.find((s) => s.seat.seat === "ops")?.bot?.bot_id ?? null)
    : null;
  const stoppedRun = (card: KanbanCard) =>
    rule
      ? (workerRun(card, workerEntries(bots, workspaceId, card.ref), opsBotId) ?? undefined)
      : runs.get(card.ref);
  const autoProjects = autoSlugs(kanban.projects, autoIds);
  const copyOf = (ref: string) => cardCopy?.(ref) ?? null;
  const set: NeedsYouSet = ready
    ? needsYouSet(
        lanes,
        ready.listing,
        runs,
        ready.waitingSince,
        asking,
        ready.bodies,
        rule,
        nowMs,
        reviewPlaces(
          lanes.flatMap((lane) => lane.cards),
          ready.bodies,
          ready.listing.modified,
          bots,
          workspaceId,
          nowMs ?? Date.now(),
          copyOf,
          autoProjects,
        ),
      )
    : { cards: [], held: [], stopped: [], asking: [] };
  const seat = botSeat(fresh, bots.length > 0 ? bots : [bot], workspaceId);
  const stoppedRefs = new Set(set.stopped.map((card) => card.ref));
  // A stopped card's Resume goes through Start already.
  const starts = onStartCard
    ? cardsAwaitingStart(lanes, runs, awaitingStart, bots, workspaceId).filter(
        (card) => !stoppedRefs.has(card.ref),
      )
    : [];
  const groups = botCardGroups({ lanes, set, runs, botId: bot.bot_id, seat, starts });
  const askingRefs = new Set(set.asking.map((card) => card.ref));

  // Where each card works: the Bot's needs, working, planned and closed cards, one worktree per card.
  const groupCards = (id: string) => groups.find((g) => g.id === id)?.cards ?? [];
  const { review } = useCardKeys(groupCards("needs"), ready?.bodies);
  const worktrees = work
    ? cardWorktrees({
        groups: work.groups,
        ...(work.pulls === undefined ? {} : { pulls: work.pulls }),
        ...(work.health === undefined ? {} : { health: work.health }),
        vaultId: workspaceId,
        refs: new Set(
          ["needs", "working", "planned", "closed"].flatMap((id) =>
            groupCards(id).map((c) => c.ref),
          ),
        ),
      })
    : NO_WORKTREES;

  // Closed rows read their Verifier verdict only while Closed is open, for the rows drawn.
  const closedCards = groupCards("closed");
  const [closedAll, setClosedAll] = useState(false);
  useEffect(() => {
    if (closedCards.length === 0) setClosedAll(false);
  }, [closedCards.length]);
  const closedOpen = folds.get(HOME_FOLD("closed")) ?? homeFoldDefault("closed");
  const closedRefs = closedCards
    .slice(0, closedAll ? CLOSED_READ_MAX : shownRows(closedCards.length))
    .map((card) => card.ref);

  // Projects asked for health and pull requests: Needs you and In progress first, so the cap
  // keeps them; a closed card's project joins only while its row is drawn.
  const liveRefs = new Set(["needs", "working"].flatMap((id) => groupCards(id).map((c) => c.ref)));
  const planned = new Set(groupCards("planned").map((card) => card.ref));
  const drawnClosed = new Set(closedOpen ? closedRefs : []);
  const asked = new Map<string, CardWorktree>();
  for (const wanted of [liveRefs, planned, drawnClosed]) {
    for (const [ref, w] of worktrees) if (wanted.has(ref)) asked.set(ref, w);
  }
  const projects = homeProjects(asked);
  useBotHomeRefresh({
    active: shown && work !== undefined,
    projectIds: projects.ids,
    openIds: projects.open,
    taskCopy: work?.taskCopy,
    cue,
    rootsKey: changes,
    pulls: work?.pulls,
    refreshRoots: work?.refreshRoots ?? noop,
    nudge: work?.nudge ?? noop,
    ...(work?.askPulls === undefined ? {} : { askPulls: work.askPulls }),
    ...(timers === undefined ? {} : { timers }),
  });

  const closedBodies = useClosedBodies({
    api,
    workspaceId,
    refs: closedRefs,
    modified: ready?.listing.modified ?? NO_TIMES,
    active: shown && closedOpen && ready !== null,
    cue,
  });

  const autoWords = (ref: string): string | null => {
    return runs.get(ref)?.run.auto ? t("kanban.card.started_itself") : null;
  };

  const lessonsApi = fresh.workspace ? learningApi : undefined;
  const canAnswer =
    lessonsApi !== undefined &&
    fresh.workspace?.active === true &&
    fresh.profile !== null &&
    !fresh.profile.archived;
  const titles = new Map(lanes.flatMap((lane) => lane.cards.map((c) => [c.ref, c.title] as const)));
  const sessionTitles = new Map<string, string>();
  for (const run of fresh.card_runs ?? []) {
    const title = titles.get(run.ref);
    if (run.session_id !== undefined && title !== undefined)
      sessionTitles.set(run.session_id, title);
  }
  const sourceOf = (sessionId: string): string | null =>
    sessionTitles.get(sessionId) ?? labelOf?.(sessionId) ?? null;

  function needsItem(card: KanbanCard): NeedsYouItem {
    const target = wakeTarget(card.owners, bots, workspaceId);
    const stoppedBot = stoppedRefs.has(card.ref) ? stoppedRun(card)?.bot : undefined;
    const askingRun = askingRefs.has(card.ref) ? runs.get(card.ref) : undefined;
    const worktree = work ? worktrees.get(card.ref) : undefined;
    const auto = autoWords(card.ref);
    const read = ready?.bodies.get(card.ref) ?? null;
    const entry = {
      card,
      read,
      modifiedS: ready?.listing.modified.get(card.ref),
      key: read?.reviewKey ?? review.get(card.ref) ?? null,
    };
    const route =
      botsRead && !ready?.stale && !ready?.reading
        ? reviewRoute(entry, bots, workspaceId, copyOf(card.ref), undefined, autoProjects)
        : NO_ROUTE;
    return {
      card,
      read,
      // Kanban's rule (`reviewUnapproved`): a verdict that passed ends the wait.
      reviewUnapproved:
        card.status === "review" &&
        (awaitingStart?.has(card.ref) === true || heldReviews.has(card.ref)) &&
        !checkPassed(entry, bots, workspaceId) &&
        !isProven(entry, bots, workspaceId),
      ...(starts.includes(card) ? { start: startControl(card) } : {}),
      proofRequired: !knownRuns || requiresProof(card, bots, workspaceId),
      closes: route.closes,
      landing: route.line,
      ...((botsRead &&
        !ready?.stale &&
        !ready?.reading &&
        publishWaits(entry, copyOf(card.ref), bots, workspaceId)) ||
      route.action === "publish"
        ? { publishWaiting: true as const }
        : {}),
      ...(onOpenSeat ? { onAddVerifier: () => onOpenSeat("verifier") } : {}),
      review: reviewAssessment(
        entry,
        bots,
        workspaceId,
        ready?.stale || ready?.reading || !botsRead,
      ),
      ownerTags: null,
      botName: target && "bot" in target ? target.name : null,
      ...(stoppedBot === undefined ? {} : { stopped: { botName: botName(stoppedBot) } }),
      ...(askingRun?.run.session_id === undefined
        ? {}
        : { asking: { botName: botName(askingRun.bot), sessionId: askingRun.run.session_id } }),
      ...(worktree || auto
        ? {
            extra: (
              <>
                {worktree && work ? (
                  <BotHomeChip worktree={worktree} onOpen={work.onOpenWorktree} />
                ) : null}
                {auto ? <p className="bot-home-auto">{auto}</p> : null}
              </>
            ),
          }
        : {}),
    };
  }

  /** The first Start, as on Kanban's card: the button, and why it waits or was refused. */
  function startControl(card: KanbanCard): ReactNode {
    const refused = startRefusal?.ref === card.ref ? startRefusal.text : null;
    return (
      <>
        <button
          type="button"
          className="btn alt sm"
          disabled={resuming || !knownRuns}
          onClick={() => void startCard(card)}
        >
          {t("kanban.card.start")}
        </button>
        <p className="kanban-card-note" role={refused === null ? undefined : "alert"}>
          {refused ?? cardLineWords({ code: "auto_unapproved" })}
        </p>
      </>
    );
  }

  async function startCard(card: KanbanCard): Promise<void> {
    const target = startTarget(card, bots, workspaceId);
    if (resumingRef.current || !onStartCard || target?.kind !== "start") return;
    resumingRef.current = true;
    setResuming(true);
    setStartRefusal(null);
    let text: string | null = null;
    try {
      await onStartCard(card, target.botId);
    } catch (error) {
      text = cardLineWords(error);
    }
    resumingRef.current = false;
    if (!mountedRef.current) return;
    setResuming(false);
    if (text !== null) setStartRefusal({ ref: card.ref, text });
    request();
  }

  /** A stopped card's Resume: the run's own Bot (never the card's current wake target), at most
   * one in flight, as KanbanView's `resumeItem`. A code card (`startTarget` answers start)
   * resumes through Start with its owner Bot instead, so its worktree is reused; a refused Start
   * carries the refusal's words in the `resume_failed` notice. */
  async function resumeItem(item: NeedsYouItem): Promise<void> {
    if (resumingRef.current) return;
    const view = stoppedRun(item.card);
    if (!view) return;
    const target = onStartCard ? startTarget(item.card, bots, workspaceId) : null;
    const starting = target?.kind === "start" ? target : null;
    if (!starting && !onResume) return;
    resumingRef.current = true;
    setResuming(true);
    let result: WakeResult;
    let runBot = view.bot;
    let reason: string | undefined;
    try {
      if (starting && onStartCard) {
        runBot = starting.bot;
        try {
          await onStartCard(item.card, starting.botId);
          result = "thread";
        } catch (error) {
          result = "failed";
          reason = cardLineWords(error);
        }
      } else if (onResume) {
        result = await onResume(view.bot, item.card.ref, item.card.project === undefined);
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
          : {
              kind: "resume_failed",
              title: item.card.title,
              bot: runBot,
              ...(reason === undefined ? {} : { reason }),
            },
    );
  }

  const needsProps = {
    workspaceId,
    embedded: true,
    counts: null,
    reading: ready?.reading ?? false,
    canWrite: write !== null,
    saving: saving || resuming,
    awaitingRuns: !knownRuns,
    lockedRef,
    onAnswer: (item: NeedsYouItem, value: Parameters<typeof answer>[3]) => {
      if (!knownRuns || !item.read || write === null) return;
      setResumeNotice(null);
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
  // An answer's line and its Undo stay up after the answered card has left Needs you (or its group
  // is folded): the window is still open until it ends. A Resume has a line of its own.
  const notices = (
    <>
      {notice ? <KanbanNeedsYou {...needsProps} items={[]} notice={notice} /> : null}
      {resumeNotice ? <KanbanNeedsYou {...needsProps} items={[]} notice={resumeNotice} /> : null}
    </>
  );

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
      {notices}
    </>
  ) : (
    <>
      {notices}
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
        worktreeOf={work ? (ref) => worktrees.get(ref) ?? null : undefined}
        autoOf={autoWords}
        resultOf={(ref) => {
          const worktree = worktrees.get(ref);
          const read = closedBodies.get(ref) ?? null;
          const card = lanes
            .find((lane) => lane.id === "done")
            ?.cards.find((card) => card.ref === ref);
          const entry = card && {
            card,
            read,
            modifiedS: ready?.listing.modified.get(ref),
            key: read?.reviewKey ?? null,
          };
          const proven =
            !!entry &&
            !!ready &&
            botsRead &&
            !ready.stale &&
            isProven(entry, bots, workspaceId) &&
            currentCheck(entry, bots, workspaceId)?.landing !== "merged_other";
          return closedResult({
            read,
            proven,
            fixes: runs.get(ref)?.run.fixes ?? null,
            ...(worktree === undefined ? {} : { worktree }),
          });
        }}
        onOpenWorktree={work?.onOpenWorktree}
        onExpand={(id) => {
          if (id === "closed") setClosedAll(true);
        }}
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
      top={
        <>
          <BotHomeUsage
            {...(limitsApi === undefined ? {} : { limitsApi })}
            botId={bot.bot_id}
            nextRuns={nextRuns}
            shown={shown}
            cue={cue}
            nowMs={nowMs ?? Date.now()}
          />
          {lessonsApi ? (
            <BotHomeLessons
              botId={bot.bot_id}
              api={lessonsApi}
              canAnswer={canAnswer}
              allowProfile={fresh.workspace?.policy === "ordinary"}
              shown={shown}
              cue={cue}
              nowMs={nowMs ?? Date.now()}
              sourceOf={sourceOf}
              open={folds.get(LESSONS_FOLD) ?? true}
              onFold={onFold}
              onOpenLearning={() => onShowBot("team")}
            />
          ) : null}
        </>
      }
      cards={body}
    />
  );
}
