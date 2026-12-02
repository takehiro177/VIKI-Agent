import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import type { VaultApi } from "../../state/vaultApi";
import { BotTag, type ThreadBot } from "../Bots/BotThreadParts";
import { botName, type SeatId, seatFace, teamRoster } from "../Bots/team";
import { READINESS_TEXT, type TeamReadiness } from "../Bots/teamReadiness";
import { Icon, type IconName } from "../Icon/Icon";
import { Loading } from "../Loading/Loading";
import "./Kanban.css";
import { type CardCheckEntry, checkNote, reviewKey } from "./cardChecks";
import { KanbanNeedsYou, type NeedsYouItem, updatedText } from "./KanbanNeedsYou";
import { type CardRead, cardDate, handoffKeyText, readCard } from "./kanbanBody";
import {
  type CardRunView,
  cardRuns,
  KANBAN_READ_CAP,
  type KanbanCard,
  type KanbanLaneId,
  type KanbanListing,
  type KanbanNotice,
  kanbanAttention,
  kanbanLanes,
  kanbanNeedsYou,
  kanbanStopped,
  runStopped,
  type UnreadCode,
  wakeTarget,
} from "./kanbanCards";
import { cardMessage, wakeThreadMessage } from "./kanbanMessage";
import { type KanbanWrite, useCardAnswer, type WakeResult } from "./useCardAnswer";
import { useKanbanRead } from "./useKanbanRead";

export interface KanbanViewProps {
  api: Pick<VaultApi, "entries" | "metadata"> & Partial<Pick<VaultApi, "note">>;
  workspaceId: string;
  onOpenNote(ref: string): void;
  botsApi?: Pick<BotsApi, "list">;
  readiness: TeamReadiness;
  onOpenSeat(seat: SeatId): void;
  changes: number;
  online: boolean;
  write?: KanbanWrite;
  onWake?: (
    bot: BotRow,
    text: string,
    threadText: string | null,
    ref: string,
  ) => Promise<WakeResult>;
  /** A stopped card's Resume (section 4): a fresh task thread of the run's own Bot, named
   * unread (F11) by `resumeThreadMessage`. `thread` -> `resumed`, `full` -> `resume_full`, else
   * (`failed`; `sent`/`busy` never happen here) -> `resume_failed`. */
  onResume?: (bot: BotRow, ref: string) => Promise<WakeResult>;
  /** Opens the chat a card run works in; a run without `session_id` shows no button. */
  onOpenChat?(sessionId: string): void;
  nowMs?: number;
}

/** Message mode's one open draft (P3): composed from a tile, previewed, and sent only by the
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
/** `cardChecks.ts`'s `CheckNote` isn't exported; its three non-null values are read off `decide`'s
 * own return type instead, same technique `LANE_NAME`/`UNREAD_TEXT` use for a literal-key table. */
const CHECK_NOTE_KEY: Record<Exclude<ReturnType<typeof checkNote>, null>, Key> = {
  capped: "kanban.needs.check_capped",
  missing: "kanban.needs.check_missing",
  no_worker: "kanban.needs.check_no_worker",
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

/** The tile's own run-based note (section 4): a live run names the Bot working or checking it;
 * else, a run that ended while the card was still todo/working (`runStopped`) names the Bot that
 * stopped, in place of the age-only `kanban.card.stale` the caller falls back to when this is
 * null. */
function runNote(
  card: KanbanCard,
  view: CardRunView | undefined,
  modifiedS: number | undefined,
): string | null {
  if (!view) return null;
  if (view.run.state === "live") {
    return tf(view.run.kind === "check" ? "kanban.card.run_checking" : "kanban.card.run_live", {
      bot: botName(view.bot),
    });
  }
  return runStopped(card, view, modifiedS)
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

/** `NeedsYouItem.ownerTags` is a dumb `ReactNode` slot (KanbanNeedsYou.tsx's module doc): this
 * appends a review item's `checkNote` (section 4's capped/missing/no_worker) right after the
 * owner tags it would show anyway, with no change on KanbanNeedsYou.tsx's side. */
function ownerTagsWithCheckNote(
  card: KanbanCard,
  bots: readonly BotRow[],
  workspaceId: string,
  note: ReturnType<typeof checkNote>,
): ReactNode {
  const tags = ownerTags(card, bots, workspaceId);
  if (note === null) return tags;
  return (
    <>
      {tags}
      <span className="kanban-needs-checknote">{t(CHECK_NOTE_KEY[note])}</span>
    </>
  );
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
  nowMs,
}: KanbanViewProps) {
  const id = useId();
  const { state, bots, request } = useKanbanRead({
    api,
    workspaceId,
    ...(botsApi === undefined ? {} : { botsApi }),
    changes,
    online,
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  // Message mode (P3): one open draft, one send at a time, kept only in this component — a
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
    ...(onWake === undefined
      ? {}
      : {
          // F11: the ref (a Bot-writable file name) never enters the message sent in the
          // owner's voice — the main chat always gets only the fixed text; a fresh task
          // thread (P15b) is the only place the ref reaches, alone on its own line, through
          // `wakeThreadMessage`.
          wake: (bot: BotRow, ref: string) =>
            onWake(bot, t("kanban.wake.message"), wakeThreadMessage(ref), ref),
        }),
    onSettled: () => request(),
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  // A stopped card's Resume (section 4): at most one in flight, disabling the whole panel like
  // message mode's own `sending` — `onResume` itself can take as long as launching a task thread.
  const [resuming, setResuming] = useState(false);
  const resumingRef = useRef(false);
  // The review key (SHA-256 of a review card's `handoffKeyText`, P20's `reviewKey`) is async and
  // cached by that text, so a repeated text across renders/cards hashes once; `null` until a key
  // is ready, which `checkNote` already treats as "show nothing" (safe default).
  const [reviewKeys, setReviewKeys] = useState<ReadonlyMap<string, string>>(new Map());
  const pendingReviewKeysRef = useRef<Set<string>>(new Set());
  // A save conflict (useCardAnswer's "changed" notice) never calls onSettled — the save never
  // opened an undo window — so without this, Kanban would show the conflict notice and then sit
  // on the stale read that caused it until something else happened to ask for a new one.
  useEffect(() => {
    if (notice?.kind === "changed") request();
  }, [notice, request]);

  const ready = state.phase === "ready" && state.workspaceId === workspaceId ? state : null;
  const lanes = ready ? kanbanLanes(ready.listing, ready.items, nowMs ?? Date.now()) : [];
  // This workspace's Bots' newest run per card ref (section 4); used for the lane tile's run
  // label, for leaving a Checker-held review card out of Needs you, and for Resume's target Bot.
  const runs = cardRuns(bots, workspaceId);

  /** A review card's own cached review key (P20's `reviewKey`, hashed from its `handoffKeyText`),
   * or null while unread or not yet hashed — `checkNote` already treats that as "no note yet"
   * rather than guessing. */
  function reviewKeyFor(read: CardRead | null): string | null {
    const text = read ? handoffKeyText(read.source) : null;
    return text === null ? null : (reviewKeys.get(text) ?? null);
  }

  function buildNeedsYouItem(card: KanbanCard, stoppedBot?: BotRow): NeedsYouItem {
    const read = ready?.bodies.get(card.ref) ?? null;
    const target = wakeTarget(card.owners, bots, workspaceId);
    const entry: CardCheckEntry = {
      card,
      read,
      modifiedS: ready?.listing.modified.get(card.ref),
      key: card.status === "review" ? reviewKeyFor(read) : null,
    };
    const note = card.status === "review" ? checkNote(entry, bots, workspaceId) : null;
    return {
      card,
      read,
      ownerTags: ownerTagsWithCheckNote(card, bots, workspaceId, note),
      botName: target && "bot" in target ? target.name : null,
      ...(stoppedBot === undefined ? {} : { stopped: { botName: botName(stoppedBot) } }),
    };
  }

  // Section 4: a review card whose newest run is a live check or fix is the Checker's or its
  // worker's to finish right now, not the owner's — left out of Needs you until it needs the
  // owner again (a kept PASS/FAIL verdict, or no run at all, still shows as usual).
  const needsYouCards = ready
    ? kanbanNeedsYou(lanes, { ...ready.listing, modified: ready.waitingSince })
    : [];
  const needsYouBase = needsYouCards.filter((card) => {
    if (card.status !== "review") return true;
    const view = runs.get(card.ref);
    return !(view?.run.state === "live" && (view.run.kind === "check" || view.run.kind === "fix"));
  });
  const stoppedCards = ready ? kanbanStopped(lanes, ready.listing, runs) : [];
  const needsYouItems: NeedsYouItem[] = [
    ...needsYouBase.map((card) => buildNeedsYouItem(card)),
    ...stoppedCards.map((card) => buildNeedsYouItem(card, runs.get(card.ref)?.bot)),
  ];
  // `counts.stopped` is passed only with at least one stopped card (P12: 0 included, omitted
  // keeps today's wording) — `kanbanAttention` itself (P11, frozen) knows nothing of runs. The
  // review count leaves out the review cards hidden above (A-12), so the heading counts the items.
  const attention = ready ? kanbanAttention(ready.listing, lanes) : null;
  const listed = attention
    ? { ...attention, review: attention.review - (needsYouCards.length - needsYouBase.length) }
    : null;
  const counts =
    listed && stoppedCards.length > 0 ? { ...listed, stopped: stoppedCards.length } : listed;

  // The review key is async (SHA-256 through crypto.subtle.digest) and cached by its text
  // (`reviewKeys`); this dispatches exactly one hash per not-yet-cached, not-yet-pending text,
  // guarded by a ref so a render before that hash settles never dispatches it twice.
  const reviewTexts = new Set<string>();
  for (const card of needsYouBase) {
    if (card.status !== "review") continue;
    const text = handoffKeyText(ready?.bodies.get(card.ref)?.source ?? "");
    if (text !== null) reviewTexts.add(text);
  }
  useEffect(() => {
    for (const text of reviewTexts) {
      if (reviewKeys.has(text) || pendingReviewKeysRef.current.has(text)) continue;
      pendingReviewKeysRef.current.add(text);
      void reviewKey(text).then(
        (key) => {
          pendingReviewKeysRef.current.delete(text);
          if (mountedRef.current) {
            setReviewKeys((prev) => (prev.has(text) ? prev : new Map(prev).set(text, key)));
          }
        },
        () => {
          pendingReviewKeysRef.current.delete(text);
        },
      );
    }
  });

  /** A stopped card's Resume (section 4): the run's own Bot (never the card's current
   * `wakeTarget`, which can name a different seat than whoever actually stopped it), through the
   * `onResume` prop (App's `resumeCard`), mapped to its matching notice. At most one in flight,
   * disabling the whole panel the same way message mode's `sending` already does. */
  async function resumeItem(item: NeedsYouItem): Promise<void> {
    if (!onResume || resumingRef.current) return;
    const view = runs.get(item.card.ref);
    if (!view) return;
    resumingRef.current = true;
    setResuming(true);
    let result: WakeResult;
    try {
      result = await onResume(view.bot, item.card.ref);
    } catch {
      result = "failed";
    }
    resumingRef.current = false;
    if (!mountedRef.current) return;
    setResuming(false);
    const { bot } = view;
    setMessageNotice(
      result === "thread"
        ? { kind: "resumed", title: item.card.title, bot }
        : result === "full"
          ? { kind: "resume_full", title: item.card.title, bot }
          : { kind: "resume_failed", title: item.card.title, bot },
    );
  }

  /** The Bot `wakeTarget` currently resolves for a needs-you card, or null (no match, no owner,
   * or a seat with no Bot). An open draft's Bot is fixed at compose time, so both the preview and
   * Send must agree the card still currently resolves to that same Bot before using it. */
  function liveWakeBot(ref: string): BotRow | null {
    const match = needsYouItems.find((entry) => entry.card.ref === ref);
    if (!match) return null;
    const target = wakeTarget(match.card.owners, bots, workspaceId);
    return target && "bot" in target ? target.bot : null;
  }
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

  /** Message mode's Send (P3): the only `onWake` call on this path — no effect, timer or unmount
   * sends (contrast `useCardAnswer`'s wake-on-unmount, see its module doc). F11: the preview the
   * owner already read is the exact text this sends. A card can change between the preview
   * opening and Send, so this re-reads it first and only ever sends for the sha the preview was
   * composed from; a card that changed or can't be read sends nothing, and Kanban reads the cards
   * again. A re-read or a Bot re-seating the card before Send (`draftLive` false) hides the preview
   * and sends nothing; one that lands during the re-read still sends to the Bot the preview
   * named. On `thread`, that same read text becomes the busy Bot's new task thread too (P15b),
   * and the card counts as sent like `woke`; on `full`, the draft stays open like `busy`. */
  async function sendDraft(): Promise<void> {
    if (!draft || !onWake || sendingRef.current || !draftLive) return;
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
    } else {
      setMessageNotice({
        kind:
          result === "busy"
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
    <section className="kanban kanban-page" aria-labelledby={`${id}-title`}>
      <header className="page-head">
        <h1 className="page-title" id={`${id}-title`} tabIndex={-1} ref={focusHeading}>
          {t("kanban.title")}
        </h1>
        <p className="page-intro">{t("kanban.intro")}</p>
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
              items={needsYouItems}
              counts={counts}
              reading={ready.reading}
              canWrite={write !== undefined}
              saving={saving || sending || resuming}
              lockedRef={lockedRef}
              notice={notice ?? messageNotice}
              {...(write === undefined && onWake !== undefined
                ? {
                    message: {
                      // A draft whose Bot no longer matches the card's current wakeTarget (a
                      // re-read or a re-seat) is not shown — the actions return instead.
                      draft: draftLive ? draft : null,
                      sent,
                      onSend: () => {
                        void sendDraft();
                      },
                      onCancel: cancelDraft,
                    },
                  }
                : {})}
              onAnswer={(item, value) => {
                if (!item.read) return;
                if (write !== undefined) {
                  void answer(
                    item.card,
                    item.read,
                    wakeTarget(item.card.owners, bots, workspaceId),
                    value,
                  );
                  return;
                }
                if (!onWake || sendingRef.current) return;
                const target = wakeTarget(item.card.owners, bots, workspaceId);
                if (!target || !("bot" in target)) return;
                const text = cardMessage(item.card.ref, value, cardDate(nowMs ?? Date.now()));
                if (text === null) {
                  setMessageNotice({
                    kind: "message_refused",
                    title: item.card.title,
                  });
                  return;
                }
                setMessageNotice(null);
                setDraft({
                  ref: item.card.ref,
                  sha256: item.read.sha256,
                  title: item.card.title,
                  bot: target.bot,
                  botName: target.name,
                  text,
                });
              }}
              onUndo={() => {
                void undo();
              }}
              onOpenNote={onOpenNote}
              onResume={(item) => {
                void resumeItem(item);
              }}
            />
          </div>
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
          <div className="kanban-lanes">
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
                        const runLabel = runNote(
                          card,
                          runView,
                          ready.listing.modified.get(card.ref),
                        );
                        const chatId = runView?.run.session_id;
                        return (
                          <li key={card.ref} className="kanban-card">
                            <button
                              type="button"
                              className="btn txt"
                              aria-describedby={refId}
                              onClick={() => onOpenNote(card.ref)}
                            >
                              {card.title}
                            </button>
                            {lane.id === "blocked" || lane.id === "review" ? (
                              <span className="kanban-badge">{t("kanban.card.needs_you")}</span>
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
                            {card.ageDays === null && !done && !runLabel ? null : (
                              <p className="kanban-card-meta">
                                {card.ageDays === null ? null : (
                                  <span>{updatedText(card.ageDays)}</span>
                                )}
                                {runLabel ? (
                                  <span className="kanban-stale">{runLabel}</span>
                                ) : card.stale ? (
                                  <span className="kanban-stale">{t("kanban.card.stale")}</span>
                                ) : null}
                                {runLabel &&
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
