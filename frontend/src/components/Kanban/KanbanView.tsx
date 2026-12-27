import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  type CardCheckItem,
  CardLineApiError,
  type CardPublishBody,
  type LandingHold,
  MAX_CHECK_CARDS,
} from "../../clients/code/cardLineApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import type { VaultApi } from "../../state/vaultApi";
import { BotTag, type ThreadBot } from "../Bots/BotThreadParts";
import { botName, type SeatId, seatFace, teamRoster } from "../Bots/team";
import { READINESS_TEXT, type TeamReadiness } from "../Bots/teamReadiness";
import { type CardStartGaps, cardStartGaps } from "../Bots/workSetup";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import { Icon, type IconName } from "../Icon/Icon";
import { Loading } from "../Loading/Loading";
import "./Kanban.css";
import {
  type CardCheckEntry,
  checkPassed,
  currentCheck,
  isProven,
  publishWaits,
  requiresProof,
  reviewAssessment,
  workerEntries,
  workerRun,
} from "./cardChecks";
import type { HealChip, HealView } from "./cardHeals";
import {
  firstStartMissing,
  handOffNote,
  startChecks,
  stateText,
  waitContext,
  waitState,
} from "./cardStarts";
import { KanbanNeedsYou, MessagePreview, type NeedsYouItem, updatedText } from "./KanbanNeedsYou";
import {
  type CardAnswer,
  type CardRead,
  cardDate,
  cardDecisions,
  handOffSeat,
  newestHandoff,
  readCard,
  waitsLine,
} from "./kanbanBody";
import {
  type CardRunView,
  cardRuns,
  cardsAwaitingStart,
  KANBAN_READ_CAP,
  type KanbanCard,
  type KanbanLaneId,
  type KanbanListing,
  type KanbanNotice,
  kanbanAttention,
  kanbanLanes,
  type NeedsYouSet,
  needsYouSet,
  runStopped,
  startTarget,
  type UnreadCode,
  wakeTarget,
} from "./kanbanCards";
import { answerWake, cardLineWords, cardMessage } from "./kanbanMessage";
import type { LandingLine } from "./landingLines";
import {
  autoSlugs,
  type CardCopyFacts,
  NO_ROUTE,
  type ReviewRoute,
  reviewPlaces,
  reviewRoute,
} from "./reviewRoute";
import { type KanbanWrite, useCardAnswer, type WakeResult } from "./useCardAnswer";
import { useCardKeys } from "./useCardKeys";
import { useCardMotion } from "./useCardMotion";
import { useKanbanRead, useLandingTime } from "./useKanbanRead";

/** Everything the Publish confirm shows and the server pins, read in one fresh health read of
 * the card copy's row: the confirm names `branch`, `base`, `title` and `head_oid`, and those
 * same values are what `onPublishCard` sends. */
export type CardPublishValues = Omit<CardPublishBody, "ref">;

export interface KanbanViewProps {
  api: Pick<VaultApi, "entries" | "metadata"> & Partial<Pick<VaultApi, "note">>;
  workspaceId: string;
  onOpenNote(ref: string): void;
  botsApi?: Pick<BotsApi, "list">;
  readiness: TeamReadiness;
  onOpenSeat(seat: SeatId): void;
  /** Bumped by the caller for each `kanban.changed` frame naming this workspace. */
  changes: number;
  online: boolean;
  write?: KanbanWrite;
  onWake?: (
    bot: BotRow,
    text: string,
    threadText: string | null,
    ref: string,
  ) => Promise<WakeResult>;
  /** A stopped card's Resume: a fresh task thread of the run's own Bot, named
   * unread by the resume text; `plain` is a card with no project. `thread` -> `resumed`,
   * `full` -> `resume_full`, else
   * (`failed`; `sent`/`busy` never happen here) -> `resume_failed`. */
  onResume?: (bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>;
  /** Opens the chat a card run works in; a run without `session_id` shows no button. */
  onOpenChat?(sessionId: string): void;
  /** Session ids of the chats waiting on the owner (a permission card or a question): a card
   * whose live run is one of them is listed in Needs you with Open chat. */
  asking?: ReadonlySet<string>;
  awaitingStart?: ReadonlySet<string> | undefined;
  /** Share a current dry run's approval answer with the starter, healer and sidebar. */
  onStartWait?: (workspaceId: string, ref: string, waiting: boolean) => void;
  nowMs?: number;
  /** Extra chip under a card's meta line, keyed by the card ref; null or no prop adds nothing. */
  cardChip?: (ref: string) => ReactNode;
  /** Start on a todo or working card whose `startTarget` answers start, and a stopped
   * card's Resume. App claims the run on the server, then opens the thread with the claimed
   * session. Resolves once the thread is open; rejects with the refusal (an error carrying a
   * string `code`). The button is busy meanwhile; without the prop a card shows neither the
   * button nor a note. */
  onStartCard?: (card: KanbanCard, botId: string, wake?: true) => Promise<void>;
  /** The server's dry run of Start: the refusal code (null: ready) each card would get, in order.
   * Asked once per read for the first 16 cards with a Start button; a rejection, a throw or an
   * answer of the wrong length shows nothing. */
  onCheckStarts?: (cards: CardCheckItem[]) => Promise<(string | null)[]>;
  /** Workspace ids of the projects switched to Bots work on their own: a todo card of one is
   * checked as the automatic start, the others as the owner's. */
  autoIds?: ReadonlySet<string>;
  /** This vault is switched to Bots work on their own: a todo card with no project is checked as
   * the automatic start, as a project card is with its project in `autoIds`. */
  autoVault?: boolean;
  /** The card's card-copy row in the Projects facts, by card ref: null with none, `openPr` true
   * once its branch has an open pull request. App computes it. */
  /** `lands`: the server publishes and merges this project's proven cards itself. */
  cardCopy?: (ref: string) => CardCopyFacts | null;
  /** One fresh health read of the card copy's row for a Publish click: exactly the values the
   * confirm shows and `onPublishCard` sends. Rejects when the row cannot be read. */
  readPublish?: (card: KanbanCard) => Promise<CardPublishValues>;
  /** Sends the confirmed values, exactly as read, to the server's publish. Rejects with the
   * refusal (a string `code`) or the abort error of a timeout. It may resolve with the pull
   * request's `{ number, url }`, both null when `gh` printed no link: the card then says so. */
  onPublishCard?: (card: KanbanCard, values: CardPublishValues) => Promise<unknown>;
  /** A publish ended in a timeout or a refusal, so what App knows of the row may be stale. */
  onPublishRefresh?: () => void;
  /** Lets a code card's worktree go once Approve or Cancel card passed its undo window;
   * best effort, its failure is ignored. */
  onLetItLand?: (hold: LandingHold) => Promise<void>;
  onReleaseCard?: (card: KanbanCard) => Promise<void>;
  /** The heal runner's view: its chips show on the tiles, and a stopped card it is healing leaves
   * Needs you. Without it (or from another workspace) the tiles and Needs you keep today's rule. */
  heal?: HealView | null;
  /** Brings this card into view and focuses it once Kanban is read, again for each `serial`. */
  focusCard?: { ref: string; serial: number };
}

/** Message mode's one open draft: composed from a tile, previewed, and sent only by the
 * Send button. `bot`/`botName` are the exact target `onWake` is called with and its name, both
 * fixed at compose time: a re-read or a Bot re-seating the card must not let the preview's label
 * or Send drift onto a different Bot than the one shown. `title` carries the card's display
 * title through to a notice, the same way `useCardAnswer`'s own `OpenWindow` does. */
interface MessageDraft {
  ref: string;
  sha256: string;
  title: string;
  bot: BotRow;
  botName: string;
  text: string;
}

const LANE_NAME: Record<KanbanLaneId, Key> = {
  todo: "kanban.lane.todo",
  working: "kanban.lane.working",
  blocked: "kanban.lane.blocked",
  review: "kanban.lane.review",
  done: "kanban.lane.done",
  cancelled: "kanban.lane.cancelled",
  other: "kanban.lane.other",
  unread: "kanban.lane.unread",
};
const GLYPH: Record<KanbanLaneId, IconName> = {
  todo: "statusTodo",
  working: "statusWorking",
  blocked: "statusBlocked",
  review: "statusReview",
  done: "statusDone",
  cancelled: "close",
  other: "statusOther",
  unread: "statusUnread",
};
const UNREAD_TEXT: Record<UnreadCode, Key> = {
  unsupported: "kanban.unread.unsupported",
  truncated: "kanban.unread.truncated",
  changed: "kanban.unread.changed",
  unreadable: "kanban.unread.unreadable",
  stopped: "kanban.unread.stopped",
  retry: "kanban.unread.retry",
  name: "kanban.unread.name",
  cap: "kanban.unread.cap",
};
const HEAL_CHIP_KEY: Record<HealChip, Key> = {
  ops_live: "kanban.heal.ops_live",
  chief_live: "kanban.heal.chief_live",
  chief_failed: "kanban.heal.chief_failed",
  ops_failed: "kanban.heal.ops_failed",
  retry_soon: "kanban.heal.retry_soon",
};

function coverageText({ reasons, omitted }: KanbanListing): string {
  const detail = [
    reasons.join(", "),
    omitted > 0 ? tf("kanban.coverage.omitted", { count: omitted }) : "",
  ]
    .filter(Boolean)
    .join("; ");
  return detail ? tf("kanban.coverage.detail", { detail }) : t("kanban.coverage");
}

function cardNote(card: KanbanCard, laneId: KanbanLaneId): string | null {
  if (card.unread)
    return tf(UNREAD_TEXT[card.unread.code], {
      reason: card.unread.reason ?? "",
      cap: KANBAN_READ_CAP,
    });
  return laneId === "other" && card.status !== null
    ? tf("kanban.card.status", { status: card.status })
    : null;
}

/** The tile's own run-based note, in this order: a live run names the Bot working or checking it;
 * else the card's hand-off note (`handNote`: waiting or handed); else, a run that ended while the
 * card was still todo/working (`runStopped`, given the card's body) names the Bot that stopped, in
 * place of the age-only `kanban.card.stale` the caller falls back to when this is null. */
function runNote(
  card: KanbanCard,
  view: CardRunView | undefined,
  modifiedS: number | undefined,
  read: CardRead | null,
  handNote: string | null,
): string | null {
  if (view?.run.state === "live") {
    return tf(view.run.kind === "check" ? "kanban.card.run_checking" : "kanban.card.run_live", {
      bot: botName(view.bot),
    });
  }
  if (handNote !== null) return handNote;
  if (!view) return null;
  return runStopped(card, view, modifiedS, read)
    ? tf("kanban.card.run_stopped", { bot: botName(view.bot) })
    : null;
}

/** `botsApi` already refuses a non-uuid `session_id`; this guards the prop for any other caller. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A slug naming a seat exactly is that seat's Bot, else the seat's face; any other slug is text. */
function ownerBot(slug: string, bots: readonly BotRow[], workspaceId: string): ThreadBot | null {
  const entry = teamRoster(bots, workspaceId).seats.find(({ seat }) => seat.seat === slug);
  if (!entry) return null;
  const { bot, seat } = entry;
  if (bot)
    return {
      key: bot.bot_id,
      name: botName(bot),
      profileId: bot.profile_id,
      identity: bot.profile?.identity ?? null,
    };
  return { key: `seat:${seat.seat}`, name: seat.name, ...seatFace(seat.seat) };
}

/** A card's owner markup: "No owner", or a label plus each owner's Bot tag or plain slug.
 * Shared by a lane card and its Needs-you item so the two read the same. */
function ownerTags(card: KanbanCard, bots: readonly BotRow[], workspaceId: string): ReactNode {
  if (card.owners.length === 0) return t("kanban.card.no_owner");
  return (
    <>
      <span>{t(card.owners.length === 1 ? "kanban.card.owner" : "kanban.card.owners")}</span>
      {card.owners.map((slug, slot) => {
        const bot = ownerBot(slug, bots, workspaceId);
        // A card can list a slug twice, so the slug alone is no key.
        const key = `${slug}-${slot}`;
        return bot ? <BotTag key={key} bot={bot} /> : <span key={key}>{slug}</span>;
      })}
    </>
  );
}

/** A publish that may have gone through: the request timed out or was aborted, its answer was
 * unreadable, the server could not tell whether the push landed (`push_unknown`), or the
 * connection dropped (any error that is not the server's own refusal), so the push or the pull
 * request may exist. A retry stays safe: the push is then a no-op and an open pull request is
 * refused. */
function maybeSent(error: unknown): boolean {
  if (!(error instanceof CardLineApiError)) return true;
  return error.code === "unavailable" || error.code === "push_unknown";
}

/** A publish answer that created the draft but carries no link (`url: null`). */
function noLink(published: unknown): boolean {
  return (
    typeof published === "object" &&
    published !== null &&
    "url" in published &&
    published.url === null
  );
}

const START_NOTE: Record<string, Key | undefined> = {
  one_tag: "kanban.start.several_projects",
  bot: "kanban.start.no_owner",
};

function startNote(card: KanbanCard, setup: CardStartGaps): string {
  return tf(START_NOTE[setup.gaps.join(",")] ?? "kanban.start.no_owner", {
    bot: setup.bot ? botName(setup.bot) : "",
    project: card.project ?? "",
    seat: setup.seatName ?? "",
  });
}

function focusHeading(node: HTMLHeadingElement | null) {
  node?.focus();
}

export function KanbanView({
  api,
  workspaceId,
  onOpenNote,
  botsApi,
  readiness,
  onOpenSeat,
  changes,
  online,
  write,
  onWake,
  onResume,
  onOpenChat,
  asking,
  awaitingStart,
  onStartWait,
  nowMs,
  cardChip,
  onStartCard,
  onCheckStarts,
  autoIds,
  autoVault,
  cardCopy,
  readPublish,
  onPublishCard,
  onPublishRefresh,
  onReleaseCard,
  onLetItLand,
  heal,
  focusCard,
}: KanbanViewProps) {
  const id = useId();
  const kanban = useKanbanRead({
    api,
    workspaceId,
    ...(botsApi === undefined ? {} : { botsApi }),
    changes,
    online,
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  const { state, bots, projects, botsRead, waiting: heldReviews, request } = kanban;
  const auto = autoSlugs(projects, autoIds);
  const knownRuns = botsApi === undefined || botsRead;
  // workspace switch remounts KanbanView (App's `key`) and drops all of it with the rest of state.
  const [draft, setDraft] = useState<MessageDraft | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<ReadonlyMap<string, { sha256: string; botName: string }>>(
    new Map(),
  );
  const [messageNotice, setMessageNotice] = useState<KanbanNotice | null>(null);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { notice, saving, lockedRef, answer, undo } = useCardAnswer({
    write: write ?? null,
    ...answerWake(kanban, workspaceId, { onWake, onStartCard, autoVault, autoIds, nowMs }),
    ...(onReleaseCard === undefined ? {} : { release: onReleaseCard }),
    onSettled: () => request(),
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  // The card line: Start and Publish are one click each per card, tracked by card ref. A ref
  // in `lineBusy` has a start, a fresh read or a publish in flight; `lineBusyRef` is the same set
  // read synchronously, so a second click cannot slip in before the next render.
  const lineBusyRef = useRef(new Set<string>());
  const [lineBusy, setLineBusy] = useState<ReadonlySet<string>>(new Set());
  const [lineNotes, setLineNotes] = useState<ReadonlyMap<string, { text: string; start: boolean }>>(
    new Map(),
  );
  // The dry run's refusal codes per card ref, from the last answer that was still current.
  const [startCodes, setStartCodes] = useState<ReadonlyMap<string, string>>(new Map());
  const checkFlight = useRef({ busy: false, again: false });
  const checkAsk = useRef<{
    items: CardCheckItem[];
    notes: typeof lineNotes;
    call: KanbanViewProps["onCheckStarts"];
    onWait: KanbanViewProps["onStartWait"];
  }>({
    items: [],
    notes: lineNotes,
    call: undefined,
    onWait: undefined,
  });
  // The one open Publish confirm: the card and the exact values it shows and will send.
  const [publishAsk, setPublishAsk] = useState<{
    card: KanbanCard;
    values: CardPublishValues;
  } | null>(null);
  // A stopped card's Resume: at most one in flight, disabling the whole panel like
  // message mode's own `sending` — `onResume` itself can take as long as launching a task thread.
  const [resuming, setResuming] = useState(false);
  const resumingRef = useRef(false);
  // A save conflict (useCardAnswer's "changed" notice) never calls onSettled — the save never
  // opened an undo window — so without this, Kanban would show the conflict notice and then sit
  // on the stale read that caused it until something else happened to ask for a new one.
  useEffect(() => {
    if (notice?.kind === "changed") request();
  }, [notice, request]);

  const ready = state.phase === "ready" && state.workspaceId === workspaceId ? state : null;
  const laneHost = useCardMotion(workspaceId, ready?.items);
  const pageRef = useRef<HTMLElement>(null);
  const focusedSerial = useRef<number | undefined>(undefined);
  const cardsRead = ready !== null && !ready.reading;
  useEffect(() => {
    if (!focusCard || !cardsRead || focusedSerial.current === focusCard.serial) return;
    focusedSerial.current = focusCard.serial;
    // Needs you comes before the lanes, so the first match is the card's entry when it has one.
    const card = [...(pageRef.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])].find(
      (node) => node.dataset.card === focusCard.ref,
    );
    card?.scrollIntoView?.({ block: "center" });
    card?.focus({ preventScroll: true });
  }, [focusCard, cardsRead]);
  const lanes = ready ? kanbanLanes(ready.listing, ready.items, nowMs ?? Date.now()) : [];
  const confirmVisible =
    publishAsk !== null &&
    lanes.some((lane) => lane.cards.some((card) => card.ref === publishAsk.card.ref));
  useEffect(() => {
    if (publishAsk && !confirmVisible) setPublishAsk(null);
  }, [publishAsk, confirmVisible]);
  // This workspace's Bots' newest run per card ref; used for the lane tile's run
  // label, for leaving a Verifier-held review card out of Needs you, and for Resume's target Bot.
  const runs = cardRuns(bots, workspaceId);
  const landingTime = useLandingTime(bots, workspaceId);
  // Why Start or Publish was refused says nothing once the card runs or has moved on.
  const spentNotes = lanes
    .flatMap((lane) => lane.cards)
    .filter((card) => {
      const note = lineNotes.get(card.ref);
      if (!note) return false;
      return (
        runs.get(card.ref)?.run.state === "live" ||
        (note.start
          ? ["review", "done", "cancelled"].includes(card.status ?? "")
          : card.status !== "review")
      );
    })
    .map((card) => card.ref)
    .join("\n");
  useEffect(() => {
    if (spentNotes === "") return;
    setLineNotes((now) => {
      const next = new Map(now);
      for (const ref of spentNotes.split("\n")) next.delete(ref);
      return next;
    });
  }, [spentNotes]);
  const rule = heal?.workspaceId === workspaceId ? heal : undefined;
  // With a heal view a stopped card's run is its worker run: an ended Ops run is not the one that
  // stopped it. Everything else keeps `runs` (the dry run below skips a card with any live run).
  const opsBotId = rule
    ? (teamRoster(bots, workspaceId).seats.find((s) => s.seat.seat === "ops")?.bot?.bot_id ?? null)
    : null;
  const stoppedRun = (card: KanbanCard): CardRunView | undefined =>
    rule
      ? (workerRun(card, workerEntries(bots, workspaceId, card.ref), opsBotId) ?? undefined)
      : runs.get(card.ref);

  const set: NeedsYouSet = ready
    ? needsYouSet(
        lanes,
        ready.listing,
        runs,
        ready.waitingSince,
        asking,
        ready.bodies,
        rule,
        nowMs ?? landingTime,
        reviewPlaces(
          lanes.flatMap((lane) => lane.cards),
          ready.bodies,
          ready.listing.modified,
          bots,
          workspaceId,
          nowMs ?? landingTime,
          cardCopy,
          auto,
        ),
      )
    : { cards: [], held: [], stopped: [], asking: [] };
  const startTexts = new Set<string>();
  for (const card of lanes.find((lane) => lane.id === "todo")?.cards ?? []) {
    const source = ready?.bodies.get(card.ref)?.source;
    if (source !== undefined && handOffSeat(source) !== null)
      startTexts.add(stateText(card, source));
  }
  const { review, keys: reviewKeys } = useCardKeys(set.cards, ready?.bodies, startTexts);

  // The dry run asks about the first cards (lane order) that show a Start button.
  const checkItems: CardCheckItem[] =
    onCheckStarts && ready && botsRead
      ? startChecks({
          workspaceId,
          bots,
          projects,
          lanes,
          bodies: ready.bodies,
          hashes: reviewKeys,
          autoIds,
          autoVault,
        }).slice(0, MAX_CHECK_CARDS)
      : [];
  checkAsk.current = {
    items: checkItems,
    notes: lineNotes,
    call: onCheckStarts,
    onWait: onStartWait,
  };
  // One dry run per read, once the Bots list is read, asking about what the latest render shows.
  // A read that lands while a call is in flight waits for it: the server answers one check at a
  // time, and the answer of the older read is dropped. A start key hashed after the read asks
  // again, as the cards waiting for their key were left out of the first ask.
  const readListing = ready?.listing;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reviewKeys` only triggers the re-ask
  useEffect(() => {
    if (!readListing || !botsRead || !checkAsk.current.call) return;
    const flight = checkFlight.current;
    if (flight.busy) {
      flight.again = true;
      return;
    }
    flight.busy = true;
    void (async () => {
      try {
        for (;;) {
          flight.again = false;
          const { items, call, notes } = checkAsk.current;
          let answer: (string | null)[] | null = null;
          if (call && items.length > 0) {
            try {
              answer = await call(items);
            } catch {
              answer = null;
            }
          }
          if (!mountedRef.current) return;
          if (flight.again) continue;
          const codes = new Map<string, string>();
          if (answer?.length === items.length) {
            const checked = answer;
            setLineNotes((previous) => {
              if (!previous.size) return previous;
              const next = new Map(previous);
              for (const [slot, item] of items.entries()) {
                const note = notes.get(item.ref);
                if (!note?.start || previous.get(item.ref) !== note) continue;
                // A ready answer explains nothing: the window's own refusals (no free task, the
                // chat did not open) are outside the dry run. Only a refusal code replaces a note.
                if (checked[slot] === null) continue;
                next.delete(item.ref);
              }
              return next;
            });
            for (const [slot, item] of items.entries()) {
              const code = answer[slot];
              const missing = firstStartMissing(code);
              if (item.auto && !lineBusyRef.current.has(item.ref) && missing !== null)
                checkAsk.current.onWait?.(workspaceId, item.ref, missing);
              if (code) codes.set(item.ref, code);
            }
          }
          setStartCodes(codes);
          return;
        }
      } finally {
        flight.busy = false;
      }
    })();
  }, [readListing, botsRead, reviewKeys, workspaceId]);

  function checkEntry(card: KanbanCard): CardCheckEntry {
    const read = ready?.bodies.get(card.ref) ?? null;
    return {
      card,
      read,
      modifiedS: ready?.listing.modified.get(card.ref),
      key: read?.reviewKey ?? review.get(card.ref) ?? null,
    };
  }

  /** Who finishes a review card (`reviewRoute`), from a settled read only: no action shows while the
   * runs or the card are read again. */
  function routeOf(entry: CardCheckEntry): ReviewRoute {
    return botsRead && !ready?.stale && !ready?.reading
      ? reviewRoute(
          entry,
          bots,
          workspaceId,
          cardCopy?.(entry.card.ref),
          holderOf(entry.card),
          auto,
        )
      : NO_ROUTE;
  }

  /** Publish is available ("a publish is waiting") with the three props and a card copy: on an older
   * card whose Verifier passed on its current key and that has no pull request open or merged, and
   * on a proven card where it is the route. */
  function publishAvailable(entry: CardCheckEntry): boolean {
    if (!cardCopy || !readPublish || !onPublishCard) return false;
    const copy = cardCopy(entry.card.ref);
    return (
      (!ready?.stale &&
        !ready?.reading &&
        botsRead &&
        publishWaits(entry, copy, bots, workspaceId)) ||
      (entry.card.status === "review" && copy !== null && routeOf(entry).action === "publish")
    );
  }

  /** The title of the other card of this project whose merge is under way, when this vault has it. */
  function holderOf(card: KanbanCard): string | undefined {
    if (card.project === undefined) return undefined;
    return lanes
      .flatMap((lane) => lane.cards)
      .find(
        (other) =>
          other.ref !== card.ref &&
          other.project === card.project &&
          LANDING_HOLDS.has(runs.get(other.ref)?.run.landing ?? ""),
      )?.title;
  }

  /** A review card whose check or fix the server refused until the owner's Start. A verdict that
   * passed ends the wait, so its landing state shows instead. */
  function reviewUnapproved(card: KanbanCard, entry: CardCheckEntry): boolean {
    return (
      card.status === "review" &&
      (awaitingStart?.has(card.ref) === true || heldReviews.has(card.ref)) &&
      !checkPassed(entry, bots, workspaceId) &&
      !isProven(entry, bots, workspaceId)
    );
  }

  function buildNeedsYouItem(
    card: KanbanCard,
    stoppedBot?: BotRow,
    askingRun?: CardRunView,
  ): NeedsYouItem {
    const entry = checkEntry(card);
    const route = routeOf(entry);
    const target = wakeTarget(card.owners, bots, workspaceId);
    return {
      card,
      read: entry.read,
      ownerTags: ownerTags(card, bots, workspaceId),
      proofRequired: !knownRuns || requiresProof(card, bots, workspaceId),
      closes: route.closes,
      landing: route.line,
      onAddVerifier: () => onOpenSeat("verifier"),
      review: reviewAssessment(
        entry,
        bots,
        workspaceId,
        ready?.stale || ready?.reading || (botsApi !== undefined && !botsRead),
      ),
      reviewUnapproved: reviewUnapproved(card, entry),
      botName: target && "bot" in target ? target.name : null,
      ...(stoppedBot === undefined ? {} : { stopped: { botName: botName(stoppedBot) } }),
      ...(askingRun?.run.session_id === undefined
        ? {}
        : { asking: { botName: botName(askingRun.bot), sessionId: askingRun.run.session_id } }),
      ...(publishAvailable(entry) ? { publishWaiting: true as const } : {}),
    };
  }

  function markBusy(ref: string, on: boolean): void {
    if (on) lineBusyRef.current.add(ref);
    else lineBusyRef.current.delete(ref);
    if (mountedRef.current) setLineBusy(new Set(lineBusyRef.current));
  }

  function putNote(ref: string, text: string | null, start = false): void {
    if (!mountedRef.current) return;
    setLineNotes((prev) => {
      const next = new Map(prev);
      if (text === null) next.delete(ref);
      else next.set(ref, { text, start });
      return next;
    });
  }

  /** Start (and a stopped code card's Resume): App claims and opens the thread. True once it
   * did, the refusal's words (also put under the card) when it was refused, null when this card
   * already has one in flight. Kanban reads again either way: the claim changes the card's runs. */
  async function startCard(card: KanbanCard, botId: string): Promise<boolean | string | null> {
    if (!onStartCard || lineBusyRef.current.has(card.ref)) return null;
    markBusy(card.ref, true);
    putNote(card.ref, null);
    let started: boolean | string = true;
    try {
      await onStartCard(card, botId);
    } catch (error) {
      started = cardLineWords(error);
      putNote(card.ref, started, true);
    }
    markBusy(card.ref, false);
    if (mountedRef.current) request();
    return started;
  }

  /** Publish's first click: one fresh read of the card copy's row, then the confirm with exactly
   * those values. Nothing is sent here. */
  async function askPublish(card: KanbanCard): Promise<void> {
    if (!readPublish || publishAsk !== null || lineBusyRef.current.has(card.ref)) return;
    markBusy(card.ref, true);
    putNote(card.ref, null);
    try {
      const values = await readPublish(card);
      // Another card's read may have opened its confirm meanwhile: that one stays.
      if (mountedRef.current) setPublishAsk((open) => open ?? { card, values });
    } catch (error) {
      // A read with no answer changed nothing, so the words for a lost write do not fit it.
      const unheard = error instanceof TypeError || error instanceof DOMException;
      putNote(card.ref, unheard ? t("kanban.refusal.other") : cardLineWords(error));
    }
    markBusy(card.ref, false);
  }

  /** The confirm's button: sends the values the confirm showed, as read, and nothing else. A
   * timeout reads as "may have gone through"; a timeout or a refusal asks App to refresh. */
  async function confirmPublish(): Promise<void> {
    const ask = publishAsk;
    if (!ask || !onPublishCard || lineBusyRef.current.has(ask.card.ref)) return;
    markBusy(ask.card.ref, true);
    putNote(ask.card.ref, null);
    try {
      const published = await onPublishCard(ask.card, ask.values);
      if (noLink(published)) {
        putNote(ask.card.ref, t("kanban.publish.no_link"));
        onPublishRefresh?.();
      }
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : null;
      putNote(
        ask.card.ref,
        maybeSent(error)
          ? t("kanban.publish.timeout")
          : code === "invalid_body"
            ? t("kanban.publish.title_invalid")
            : code === "predicate_changed" // the check no longer covers the card as it reads now
              ? t("kanban.refusal.not_proven")
              : cardLineWords(error),
      );
      onPublishRefresh?.();
    }
    markBusy(ask.card.ref, false);
    if (mountedRef.current) setPublishAsk((current) => (current === ask ? null : current));
  }

  // One card shows one state, in this order: waiting for the first Start (To do, In progress), a
  // question for the owner (Blocked, or a live chat that asks), then for a card in review not
  // proven, proven, held (Let it land), landed and reverted. The card's status splits the first
  // two from the rest, and `currentCheck` gives the rest one run to speak from.
  // `needsYouSet` leaves a review card whose newest run is a live check or fix out of
  // Needs you (the Verifier's or its worker's to finish) until it needs the owner again.
  const waiting = new Set(awaitingStart);
  for (const [ref, code] of startCodes) if (code === "auto_unapproved") waiting.add(ref);
  const starts = onStartCard ? cardsAwaitingStart(lanes, runs, waiting, bots, workspaceId) : [];
  const stoppedCards = set.stopped.filter((card) => !starts.includes(card));
  const askingCards = set.asking;
  const needsYouItems: NeedsYouItem[] = [
    ...set.cards.map((card) => buildNeedsYouItem(card)),
    ...stoppedCards.map((card) => buildNeedsYouItem(card, stoppedRun(card)?.bot)),
    ...askingCards.map((card) => buildNeedsYouItem(card, undefined, runs.get(card.ref))),
    ...starts.map((card) => ({
      ...buildNeedsYouItem(card),
      start: cardLine(card, runs.get(card.ref)),
    })),
  ];
  // `counts.stopped` is passed only with at least one stopped card (0 included, omitted
  // keeps today's wording) — `kanbanAttention` itself (frozen) knows nothing of runs. The
  // review count leaves out the review cards hidden above, so the heading counts the items.
  const attention = ready ? kanbanAttention(ready.listing, lanes) : null;
  const listed = attention
    ? {
        ...attention,
        review: set.cards.filter((card) => card.status === "review").length,
        blocked: set.cards.filter((card) => card.status === "blocked").length,
      }
    : null;
  const counts = listed
    ? {
        ...listed,
        starts: starts.length,
        ...(stoppedCards.length > 0 ? { stopped: stoppedCards.length } : {}),
        ...(askingCards.length > 0 ? { asking: askingCards.length } : {}),
      }
    : null;

  /** A stopped card's Resume: the run's own Bot (never the card's current
   * `wakeTarget`, which can name a different seat than whoever actually stopped it), through the
   * `onResume` prop (App's `resumeCard`), mapped to its matching notice; a code card's Start that
   * is refused carries the refusal's words in its `resume_failed` notice. At most one in flight,
   * disabling the whole panel the same way message mode's `sending` already does. */
  async function resumeItem(item: NeedsYouItem): Promise<void> {
    if (resumingRef.current) return;
    const view = stoppedRun(item.card);
    if (!view) return;
    // A card that is a Start target resumes through Start, so its worktree is reused;
    // any other card keeps `onResume`, with the run's own Bot.
    const target = onStartCard ? startTarget(item.card, bots, workspaceId) : null;
    const starting = target?.kind === "start" ? target : null;
    if (!starting && !onResume) return;
    resumingRef.current = true;
    setResuming(true);
    let result: WakeResult;
    let reason: string | undefined;
    let bot = view.bot;
    if (starting) {
      bot = starting.bot;
      const started = await startCard(item.card, starting.botId);
      if (started === null) {
        // This card already has a start in flight; that one reports its own result.
        resumingRef.current = false;
        if (mountedRef.current) setResuming(false);
        return;
      }
      result = started === true ? "thread" : "failed";
      if (typeof started === "string") reason = started;
    } else {
      try {
        result = await (onResume as NonNullable<typeof onResume>)(
          view.bot,
          item.card.ref,
          item.card.project === undefined,
        );
      } catch {
        result = "failed";
      }
    }
    resumingRef.current = false;
    if (!mountedRef.current) return;
    setResuming(false);
    setMessageNotice(
      result === "thread"
        ? { kind: "resumed", title: item.card.title, bot }
        : result === "full"
          ? { kind: "resume_full", title: item.card.title, bot }
          : {
              kind: "resume_failed",
              title: item.card.title,
              bot,
              ...(reason === undefined ? {} : { reason }),
            },
    );
  }

  /** A todo card's hand-off note: waiting for the card its `waits:` line names (the first one
   * when the line names too many to ever start), or handed to its owner Bot; null for any other
   * card or none. */
  function handNoteOf(card: KanbanCard, read: CardRead | null): string | null {
    if (!ready || card.status !== "todo" || read === null) return null;
    const wait = waitState(
      read.source,
      waitContext({
        workspaceId,
        bots,
        lanes,
        listing: ready.listing,
        bodies: ready.bodies,
        archive: ready.archive,
        hashes: reviewKeys,
      }),
    );
    const note = handOffNote(card, read.source, wait, bots, workspaceId);
    if (note === null) return null;
    if (note.kind !== "waiting") return tf("kanban.card.handed", { bot: note.bot });
    const { names, raw } = waitsLine(read.source);
    return tf("kanban.card.waiting", {
      card: note.card ?? names[0] ?? (raw.length > 60 ? `${raw.slice(0, 59)}…` : raw),
    });
  }

  /** A lane card's Start and Publish controls: Start where `startTarget` answers start (the
   * refusal's note instead where `cardStartGaps` finds a gap, with a button to the Bot-side
   * fix), Publish where it is available, the card's last refusal or timeout words, and
   * the open Publish confirm. Nothing without its props, and no Start while a Bot's run on the
   * card is live. */
  function cardLine(card: KanbanCard, runView: CardRunView | undefined): ReactNode {
    const busy = lineBusy.has(card.ref);
    const live = runView?.run.state === "live";
    const target = onStartCard && !live ? startTarget(card, bots, workspaceId) : null;
    const setup = onStartCard && !live && botsRead ? cardStartGaps(card, bots, workspaceId) : null;
    const fixSeat = setup?.gaps.includes("bot") ? setup.seat : null;
    const publishable = publishAvailable(checkEntry(card));
    const asking = publishAsk?.card.ref === card.ref ? publishAsk : null;
    const lineNote = lineNotes.get(card.ref)?.text;
    // The server's dry run, under Start; a click's own refusal replaces it.
    const startCode =
      target?.kind === "start" && !lineNote && !rule?.chips.has(card.ref)
        ? starts.includes(card)
          ? "auto_unapproved"
          : startCodes.get(card.ref)
        : undefined;
    const hasControl = target?.kind === "start" || publishable;
    return (
      <>
        {publishable ? (
          <p className="kanban-card-note">{t("kanban.card.publish_waiting")}</p>
        ) : null}
        {hasControl ? (
          <p className="kanban-card-meta">
            {target?.kind === "start" ? (
              <button
                type="button"
                className="btn alt sm"
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => {
                  void startCard(card, target.botId);
                }}
              >
                <Icon name="statusWorking" size={14} />
                {t("kanban.card.start")}
              </button>
            ) : null}
            {publishable ? (
              <button
                type="button"
                className="btn alt sm"
                disabled={busy || publishAsk !== null}
                aria-busy={busy || undefined}
                onClick={() => {
                  void askPublish(card);
                }}
              >
                <Icon name="statusReview" size={14} />
                {t("kanban.card.publish")}
              </button>
            ) : null}
          </p>
        ) : null}
        {startCode ? (
          <p className="kanban-card-note">{cardLineWords({ code: startCode })}</p>
        ) : null}
        {reviewUnapproved(card, checkEntry(card)) ? (
          <p className="kanban-card-note">{t("kanban.needs.review_unapproved")}</p>
        ) : null}
        {setup ? (
          <>
            <p className="kanban-card-note">{startNote(card, setup)}</p>
            {fixSeat ? (
              <p className="kanban-card-meta">
                <button type="button" className="btn alt sm" onClick={() => onOpenSeat(fixSeat)}>
                  {t("kanban.start.open_bots")}
                </button>
              </p>
            ) : null}
          </>
        ) : null}
        {lineNote ? (
          <p className="kanban-card-note" role="alert">
            {lineNote}
          </p>
        ) : null}
        {asking ? (
          <ConfirmDialog
            label={t("kanban.card.publish")}
            body={tf("kanban.publish.confirm", {
              branch: asking.values.branch,
              base: asking.values.base,
              title: asking.values.title,
              commit: asking.values.head_oid.slice(0, 12),
            })}
            confirmLabel={t("kanban.card.publish")}
            busy={busy}
            onConfirm={() => {
              void confirmPublish();
            }}
            onCancel={() => {
              if (!busy) setPublishAsk(null);
            }}
          />
        ) : null}
      </>
    );
  }

  /** The Bot `wakeTarget` currently resolves for a needs-you card, or null (no match, no owner,
   * or a seat with no Bot). An open draft's Bot is fixed at compose time, so both the preview and
   * Send must agree the card still currently resolves to that same Bot before using it. */
  function liveWakeBotForCard(card: KanbanCard): BotRow | null {
    const target = wakeTarget(card.owners, bots, workspaceId);
    return target && "bot" in target ? target.bot : null;
  }
  function liveWakeBot(ref: string): BotRow | null {
    const match = needsYouItems.find((entry) => entry.card.ref === ref);
    const card = match?.card ?? (returnCard?.ref === ref ? returnCard : null);
    return card ? liveWakeBotForCard(card) : null;
  }
  const [returnRef, setReturnRef] = useState<{ ref: string; sha256: string } | null>(null);
  const [returnText, setReturnText] = useState("");
  const returnCard =
    returnRef && ready?.bodies.get(returnRef.ref)?.sha256 === returnRef.sha256
      ? lanes.flatMap((lane) => lane.cards).find((card) => card.ref === returnRef.ref)
      : null;
  function submitAnswer(card: KanbanCard, read: CardRead | null, value: CardAnswer) {
    if (!read || !knownRuns) return;
    if (write !== undefined) {
      setMessageNotice(null);
      void answer(card, read, wakeTarget(card.owners, bots, workspaceId), value);
      return;
    }
    if (!onWake || sendingRef.current) return;
    const target = wakeTarget(card.owners, bots, workspaceId);
    if (!target || !("bot" in target)) return;
    const text = cardMessage(card.ref, value, cardDate(nowMs ?? Date.now()));
    if (text === null) {
      setMessageNotice({
        kind: "message_refused",
        title: card.title,
      });
      return;
    }
    setMessageNotice(null);
    setDraft({
      ref: card.ref,
      sha256: read.sha256,
      title: card.title,
      bot: target.bot,
      botName: target.name,
      text,
    });
  }
  function openReturn(card: KanbanCard) {
    const read = ready?.bodies.get(card.ref);
    if (!read) return;
    setReturnRef({ ref: card.ref, sha256: read.sha256 });
    setReturnText("");
    setDraft(null);
  }
  const decisions = lanes
    .flatMap((lane) => lane.cards)
    .flatMap((card) => {
      const read = ready?.bodies.get(card.ref);
      if (!read) return [];
      const check =
        botsRead && !ready?.reading && !ready?.stale
          ? currentCheck(checkEntry(card), bots, workspaceId)
          : null;
      const merged = check?.landing === "merged" && check.verdict === "PROVEN";
      const lines = cardDecisions(
        read.source,
        nowMs ?? landingTime,
        merged,
        merged && check.landing_pr && check.landing_at
          ? { number: check.landing_pr, at: check.landing_at }
          : undefined,
      );
      return lines.length ? [{ card, lines }] : [];
    });
  const draftLive = draft !== null && liveWakeBot(draft.ref)?.bot_id === draft.bot.bot_id;

  // A later read can bring a different sha for the open draft's card while its owners (and so
  // draftLive) stay the same, which would otherwise leave the preview showing stale text. Close
  // it the same way sendDraft's own pre-send re-read does — but never while sendDraft is already
  // mid its own re-read and resolution for this same draft, so the two never race to settle it.
  useEffect(() => {
    if (!draft || sendingRef.current) return;
    const draftSha = ready?.bodies.get(draft.ref)?.sha256;
    if (draftSha !== undefined && draftSha !== draft.sha256) {
      setDraft(null);
      setMessageNotice({ kind: "message_changed", title: draft.title });
      request();
    }
  }, [draft, ready, request]);

  /** Message mode's Send: the only `onWake` call on this path — no effect, timer or unmount
   * sends (contrast `useCardAnswer`'s wake-on-unmount, see its module doc). The preview the
   * owner already read is the exact text this sends. A card can change between the preview
   * opening and Send, so this re-reads it first and only ever sends for the sha the preview was
   * composed from; a card that changed or can't be read sends nothing, and Kanban reads the cards
   * again. A re-read or a Bot re-seating the card before Send (`draftLive` false) hides the preview
   * and sends nothing; one that lands during the re-read still sends to the Bot the preview
   * named. On `thread`, that same read text becomes the busy Bot's new task thread too,
   * and the card counts as sent like `woke`; on `full`, the draft stays open like `busy`. On
   * `unknown` the Bot may have it, so the draft closes: a second Send is not one press away. */
  async function sendDraft(): Promise<void> {
    if (!knownRuns || !draft || !onWake || sendingRef.current || !draftLive) return;
    const note = api.note;
    if (!note) return; // unreachable: message mode never composes a draft without a note() read.
    sendingRef.current = true;
    setSending(true);
    let raw: Record<string, unknown>;
    try {
      raw = await note(workspaceId, draft.ref);
    } catch {
      sendingRef.current = false;
      if (mountedRef.current) {
        setSending(false);
        setMessageNotice({ kind: "message_unread", title: draft.title });
        request();
      }
      return;
    }
    if (!mountedRef.current) {
      sendingRef.current = false;
      return;
    }
    const read = readCard(raw);
    if (read === null) {
      sendingRef.current = false;
      setSending(false);
      setMessageNotice({ kind: "message_unread", title: draft.title });
      request();
      return;
    }
    if (read.sha256 !== draft.sha256) {
      sendingRef.current = false;
      setSending(false);
      setDraft(null);
      setMessageNotice({ kind: "message_changed", title: draft.title });
      request();
      return;
    }
    let result: WakeResult;
    try {
      result = await onWake(draft.bot, draft.text, draft.text, draft.ref);
    } catch {
      result = "failed";
    }
    sendingRef.current = false;
    if (!mountedRef.current) return;
    setSending(false);
    if (result === "sent" || result === "thread") {
      setReturnRef(null);
      setSent((prev) =>
        new Map(prev).set(draft.ref, {
          sha256: draft.sha256,
          botName: draft.botName,
        }),
      );
      setDraft(null);
      setMessageNotice({
        kind: result === "sent" ? "woke" : "message_thread",
        title: draft.title,
        bot: draft.bot,
      });
    } else if (result === "unknown") {
      setDraft(null);
      setMessageNotice({ kind: "wake_unknown", title: draft.title, bot: draft.bot });
    } else {
      setMessageNotice({
        kind:
          result === "busy" || result === "unapproved"
            ? "message_busy"
            : result === "full"
              ? "message_full"
              : "message_failed",
        title: draft.title,
        bot: draft.bot,
      });
    }
  }

  function cancelDraft(): void {
    if (sendingRef.current) return;
    setDraft(null);
  }

  return (
    <section className="kanban kanban-page" aria-labelledby={`${id}-title`} ref={pageRef}>
      <header className="page-head">
        <h1 className="page-title" id={`${id}-title`} tabIndex={-1} ref={focusHeading}>
          {t("kanban.title")}
        </h1>
      </header>
      {state.phase === "loading" || (state.phase === "ready" && !ready) ? (
        <Loading>{t("kanban.loading")}</Loading>
      ) : null}
      {state.phase === "error" ? <p role="alert">{t("kanban.error")}</p> : null}
      {ready ? (
        <>
          {ready.listing.partial ? <p role="status">{coverageText(ready.listing)}</p> : null}
          {ready.stale ? <p role="status">{t("kanban.error")}</p> : null}
          <div>
            <KanbanNeedsYou
              workspaceId={workspaceId}
              items={needsYouItems}
              counts={counts}
              reading={ready.reading}
              canWrite={write !== undefined}
              saving={saving || sending || resuming}
              awaitingRuns={!knownRuns}
              lockedRef={lockedRef}
              notice={notice}
              outcome={messageNotice}
              {...(write === undefined && onWake !== undefined
                ? {
                    message: {
                      // A draft whose Bot no longer matches the card's current wakeTarget (a
                      // re-read or a re-seat) is not shown — the actions return instead.
                      draft: draftLive && returnCard?.ref !== draft?.ref ? draft : null,
                      sent,
                      onSend: () => {
                        void sendDraft();
                      },
                      onCancel: cancelDraft,
                    },
                  }
                : {})}
              onAnswer={(item, value) => {
                setReturnRef(null);
                submitAnswer(item.card, item.read, value);
              }}
              onUndo={() => {
                void undo();
              }}
              onOpenNote={onOpenNote}
              onResume={(item) => {
                void resumeItem(item);
              }}
              {...(onOpenChat ? { onOpenChat } : {})}
            />
          </div>
          {decisions.length ? (
            <details className="kanban-needs">
              <summary>{t("kanban.decisions")}</summary>
              {decisions.map(({ card, lines }) => (
                <div key={card.ref}>
                  <button type="button" className="btn txt" onClick={() => onOpenNote(card.ref)}>
                    {card.title}
                  </button>
                  <p>{lines.join("\n")}</p>
                  {write || (onWake && liveWakeBotForCard(card)) ? (
                    <button
                      type="button"
                      className="btn alt sm"
                      disabled={runs.get(card.ref)?.run.state === "live"}
                      onClick={() => openReturn(card)}
                    >
                      {t("kanban.needs.send_back_open")}
                    </button>
                  ) : null}
                </div>
              ))}
            </details>
          ) : null}
          {returnCard && ready.bodies.has(returnCard.ref) ? (
            <div className="kanban-needs-reply">
              <strong>{returnCard.title}</strong>
              {draftLive && draft?.ref === returnCard.ref ? (
                <MessagePreview
                  key={JSON.stringify([draft.ref, draft.sha256, draft.text])}
                  bot={botName(draft.bot)}
                  text={draft.text}
                  disabled={sending || !knownRuns}
                  onSend={() => void sendDraft()}
                  onCancel={cancelDraft}
                />
              ) : (
                <>
                  <label>
                    {t("kanban.needs.send_back_label")}
                    <textarea
                      rows={3}
                      value={returnText}
                      onChange={(event) => setReturnText(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn go sm"
                    disabled={
                      saving ||
                      sending ||
                      !knownRuns ||
                      !returnText.trim() ||
                      lockedRef === returnCard.ref ||
                      runs.get(returnCard.ref)?.run.state === "live"
                    }
                    onClick={() => {
                      submitAnswer(returnCard, ready.bodies.get(returnCard.ref) ?? null, {
                        kind: "send_back",
                        note: returnText,
                      });
                      if (write) setReturnRef(null);
                    }}
                  >
                    {t("kanban.needs.send_back")}
                  </button>
                  <button type="button" className="btn alt sm" onClick={() => setReturnRef(null)}>
                    {t("kanban.needs.cancel")}
                  </button>
                </>
              )}
            </div>
          ) : null}
          {ready.listing.refs.length === 0 ? (
            <div className="kanban-empty">
              <p>{t("kanban.empty")}</p>
              {readiness === "missing" ? <p>{READINESS_TEXT.missing}</p> : null}
              {readiness === "ready" ? <p>{t("kanban.empty.ask")}</p> : null}
              {readiness === "ready" ? (
                <button type="button" className="btn alt sm" onClick={() => onOpenSeat("chief")}>
                  {t("kanban.open_chief")}
                </button>
              ) : null}
            </div>
          ) : null}
          <div ref={laneHost} className="kanban-lanes">
            {lanes.map((lane) => {
              const name = t(LANE_NAME[lane.id]);
              return (
                <section
                  key={lane.id}
                  className="kanban-lane"
                  data-stage={lane.id}
                  aria-labelledby={`${id}-${lane.id}`}
                >
                  <h3
                    id={`${id}-${lane.id}`}
                    aria-label={tf("kanban.lane.heading", { lane: name, count: lane.cards.length })}
                  >
                    <span className="kanban-lane-glyph">
                      <Icon name={GLYPH[lane.id]} size={14} />
                    </span>
                    {name}
                    <span className="kanban-count">{lane.cards.length}</span>
                  </h3>
                  {lane.cards.length === 0 ? (
                    <p className="kanban-lane-empty">{t("kanban.lane.empty")}</p>
                  ) : (
                    <ul>
                      {lane.cards.map((card, index) => {
                        const refId = `${id}-${lane.id}-${index}`;
                        const note = cardNote(card, lane.id);
                        const body = ready.bodies.get(card.ref) ?? null;
                        const done = body?.body.done ?? null;
                        const runView = runs.get(card.ref);
                        const chip = rule?.chips.get(card.ref);
                        const review = lane.id === "review" || lane.id === "done";
                        const entry = review ? checkEntry(card) : null;
                        const check =
                          entry && botsRead && !ready.stale && !ready.reading
                            ? currentCheck(entry, bots, workspaceId)
                            : null;
                        const proven = check?.verdict === "PROVEN";
                        const closed =
                          body && lane.id === "done" ? newestHandoff(body.source) : null;
                        const proofNeeded = review && requiresProof(card, bots, workspaceId);
                        const route = entry ? routeOf(entry) : NO_ROUTE;
                        const finish =
                          lane.id === "review" &&
                          (route.closes === "merged" ||
                            (!proofNeeded && cardCopy?.(card.ref)?.merged === true));
                        const stoppedView = rule?.stopped.has(card.ref)
                          ? stoppedRun(card)
                          : undefined;
                        // A chip replaces the run note; a stopped card of the heal view says who
                        // stopped it in place of the hand-off note.
                        const runLabel = chip
                          ? null
                          : stoppedView
                            ? tf("kanban.card.run_stopped", { bot: botName(stoppedView.bot) })
                            : runNote(
                                card,
                                runView,
                                ready.listing.modified.get(card.ref),
                                body,
                                handNoteOf(card, body),
                              );
                        const chatId = runView?.run.session_id;
                        return (
                          <li
                            key={card.ref}
                            className="kanban-card"
                            data-card={card.ref}
                            data-lane={lane.id}
                            tabIndex={-1}
                          >
                            <button
                              type="button"
                              className="btn txt"
                              aria-describedby={refId}
                              onClick={() => onOpenNote(card.ref)}
                            >
                              {card.title}
                            </button>
                            {needsYouItems.some((item) => item.card.ref === card.ref) ? (
                              <span className="kanban-badge">{t("kanban.card.needs_you")}</span>
                            ) : null}
                            {route.check ? (
                              <LandingStatus
                                key={JSON.stringify([
                                  card.ref,
                                  route.check.run_id,
                                  route.check.head_oid,
                                  route.check.landing,
                                ])}
                                run={route.check}
                                line={route.line}
                                next={lane.id === "review" && !finish}
                                release={route.action === "release" ? onLetItLand : undefined}
                              />
                            ) : null}
                            {lane.id === "done" &&
                            body &&
                            botsRead &&
                            !ready.stale &&
                            !ready.reading &&
                            !proven &&
                            !(closed?.seat === "owner" && closed.status === "done") ? (
                              <p className="kanban-card-note">{t("kanban.card.without_proof")}</p>
                            ) : null}
                            {note ? <p className="kanban-card-note">{note}</p> : null}
                            {body?.body.now ? (
                              <p className="kanban-card-note">{body.body.now}</p>
                            ) : null}
                            {card.unread ? null : (
                              <p className="kanban-card-owners">
                                {ownerTags(card, bots, workspaceId)}
                              </p>
                            )}
                            {card.ageDays === null && !done && !runLabel && !chip ? null : (
                              <p className="kanban-card-meta">
                                {card.ageDays === null ? null : (
                                  <span>{updatedText(card.ageDays)}</span>
                                )}
                                {runLabel ? (
                                  <span className="kanban-stale">{runLabel}</span>
                                ) : card.stale ? (
                                  <span className="kanban-stale">{t("kanban.card.stale")}</span>
                                ) : null}
                                {(runLabel || chip) &&
                                runView &&
                                chatId &&
                                onOpenChat &&
                                SESSION_ID.test(chatId) ? (
                                  <button
                                    type="button"
                                    className="btn txt sm"
                                    aria-label={tf("kanban.card.open_chat_label", {
                                      bot: botName(runView.bot),
                                    })}
                                    onClick={() => onOpenChat(chatId)}
                                  >
                                    {t("kanban.card.open_chat")}
                                  </button>
                                ) : null}
                                {done ? (
                                  <span>
                                    {tf("kanban.card.done_of", {
                                      done: done.done,
                                      total: done.total,
                                    })}
                                  </span>
                                ) : null}
                              </p>
                            )}
                            {chip ? (
                              <p className="kanban-card-note">{t(HEAL_CHIP_KEY[chip])}</p>
                            ) : null}
                            {!chip &&
                            runView?.run.auto &&
                            lane.id !== "done" &&
                            lane.id !== "cancelled" ? (
                              <p className="kanban-card-note">{t("kanban.card.started_itself")}</p>
                            ) : null}
                            {finish ? (
                              <p className="kanban-card-note">{t("kanban.card.merged_approve")}</p>
                            ) : null}
                            {lane.id === "done" &&
                            body &&
                            runView?.run.state !== "live" &&
                            (write || (onWake && liveWakeBotForCard(card))) ? (
                              <button
                                type="button"
                                className="btn alt sm"
                                onClick={() => openReturn(card)}
                              >
                                {t("kanban.reopen")}
                              </button>
                            ) : null}
                            {cardLine(card, runView)}
                            {cardChip?.(card.ref) ?? null}
                            <small id={refId} className="kanban-card-ref">
                              {card.ref}
                            </small>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        </>
      ) : null}
    </section>
  );
}

/** The landing states that keep a project's other cards waiting (`LANDING_HOLDS_SQL`). */
const LANDING_HOLDS: ReadonlySet<string> = new Set([
  "merging",
  "queued",
  "postcheck",
  "trunk_red",
  "reverting",
]);

function LandingStatus({
  run,
  release,
  line,
  next,
}: {
  run: CardRunView["run"];
  line: LandingLine | null;
  /** Whether the next step shows: not on a closed card, nor where the tile says it already. */
  next: boolean;
  release: KanbanViewProps["onLetItLand"];
}) {
  const [state, setState] = useState<"ready" | "saving" | "error" | "sent">("ready");
  const { run_id, head_oid, landing } = run;
  const hold: LandingHold | null =
    run.verdict === "PROVEN" &&
    run_id &&
    head_oid &&
    (landing === "github" ||
      landing === "dependency" ||
      landing === "private_text" ||
      landing === "merge_refused" ||
      landing === "no_checks")
      ? { run_id, head_oid, reason: landing }
      : null;
  return (
    <>
      <p className="kanban-card-note">
        {[
          // The proof is of another commit than the merged one.
          landing === "merged_other"
            ? null
            : run.verdict === "PROVEN"
              ? t("kanban.card.proven")
              : run.verdict === "NOT PROVEN"
                ? t("kanban.card.unproven")
                : null,
          line?.text,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {line && next ? <p className="kanban-card-note">{line.next}</p> : null}
      {hold && release ? (
        <>
          <code>{hold.head_oid}</code>
          <button
            type="button"
            className="btn alt sm"
            disabled={state === "saving" || state === "sent"}
            onClick={() => {
              setState("saving");
              void release(hold).then(
                () => setState("sent"),
                () => setState("error"),
              );
            }}
          >
            {t(state === "sent" ? "kanban.landing.released" : "kanban.landing.release")}
          </button>
          {state === "error" ? <p role="alert">{t("kanban.landing.release_failed")}</p> : null}
        </>
      ) : null}
    </>
  );
}
