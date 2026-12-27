/**
 * The "Needs you" section atop the Kanban page: blocked cards waiting on a decision and
 * review cards waiting on an approval. The caller reads
 * each card's body and owner tags and hands them in as `items`; this component renders them and
 * reports the owner's choice back through `onAnswer`/`onUndo`/`onOpenNote`, or, in message mode,
 * through `message.onSend`/`message.onCancel`. It never saves or sends anything itself.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import { botName } from "../Bots/team";
import { Icon, type IconName } from "../Icon/Icon";
import "./Kanban.css";
import type { reviewAssessment } from "./cardChecks";
import { clearCardDraft, noteCardQuestions, setCardDraft, useCardDraft } from "./cardDrafts";
import type { CardAnswer, CardOption, CardRead } from "./kanbanBody";
import type { KanbanCard, KanbanNotice } from "./kanbanCards";
import { CARD_TEXT_CAP } from "./kanbanMessage";
import type { LandingLine } from "./landingLines";
import type { OwnerCloses } from "./reviewRoute";

export interface NeedsYouItem {
  card: KanbanCard;
  read: CardRead | null;
  /** Only a run for this exact handoff can supply a current verdict. */
  review?: ReturnType<typeof reviewAssessment>;
  proofRequired?: boolean;
  /** `reviewRoute`: Approve closes this proof card on the owner's own judgement. */
  closes?: OwnerCloses | null;
  /** The landing of the card's current proof in words. */
  landing?: LandingLine | null;
  onAddVerifier?: () => void;
  reviewUnapproved?: boolean;
  /** The lane's Start control and refusal for a card waiting on its owner's first Start. */
  start?: ReactNode;
  /** The card's owner tag(s), already rendered (BotTag or plain text), exactly as lanes show them. */
  ownerTags: ReactNode;
  /** The Bot the owner's answer will wake, for the reply/review hint; null when none resolves. */
  botName: string | null;
  /** Present for a stopped card (its newest run ended while the card was still todo/working,
   * `kanbanCards.runStopped`): the Bot whose run stopped, for the item's question and Resume. */
  stopped?: { botName: string };
  /** Present for an asking card (`needsYouSet().asking`): the Bot whose live run's chat waits on
   * the owner, and that chat's session id for Open chat. */
  asking?: { botName: string; sessionId: string };
  /** True when the card has a Publish waiting (the Kanban card shows the button): the item says
   * so before the owner approves. */
  publishWaiting?: true;
  /** Drawn right after the item's title (Bot Home's worktree chip); absent leaves the item as is. */
  extra?: ReactNode;
}

/** Message mode's per-item state (present only when `KanbanView` has no `write`): the one open
 * draft, if its ref and read sha match this item, and the refs already sent this visit, keyed by
 * the read sha256 and the Bot name they were sent to. `botName` on each is the target's name
 * fixed at compose/send time, never the item's own current one, which a re-read or a re-seat can
 * move to a different Bot underneath an open draft. */
export interface CardMessageView {
  draft: { ref: string; sha256: string; botName: string; text: string } | null;
  sent: ReadonlyMap<string, { sha256: string; botName: string }>;
  onSend(): void;
  onCancel(): void;
}

export interface KanbanNeedsYouProps {
  /** The vault the cards are in; typed answers are kept per vault and card. */
  workspaceId: string;
  items: NeedsYouItem[];
  /** `stopped` absent (an older caller) keeps the plain blocked/review summary; present — 0
   * included — folds it into the title count and switches the summary to its stopped-aware
   * wording. */
  counts: {
    blocked: number;
    review: number;
    stopped?: number;
    asking?: number;
    starts?: number;
  } | null;
  /** Card bodies are still being read: an item with no `read` is not yet known to be unreadable. */
  reading: boolean;
  canWrite: boolean;
  saving: boolean;
  /** A Bot list refresh can block new actions while the last save remains reversible. */
  awaitingRuns?: boolean;
  /** The one card ref mid its 10 s Undo window; that item's own controls stay disabled. */
  lockedRef: string | null;
  notice: KanbanNotice | null;
  /** What a Resume or a sent message ended with, on a line of its own: an answer's line and its
   * Undo stay beside it. */
  outcome?: KanbanNotice | null;
  /** Present only off the write path: the open draft to preview and this visit's sent refs.
   * Message mode is `!canWrite && message !== undefined`. */
  message?: CardMessageView;
  onAnswer(item: NeedsYouItem, answer: CardAnswer): void;
  onUndo(): void;
  onOpenNote(ref: string): void;
  /** A stopped item's Resume choice: a fresh task thread of the run's Bot, named unread.
   * Offered in both write and message mode. */
  onResume(item: NeedsYouItem): void;
  /** An asking item's Open chat: the session id of the chat that waits. Optional so existing
   * callers compile; without it an asking item draws no button. */
  onOpenChat?(sessionId: string): void;
  /** Mounted inside the right sidebar's Bot Home: no section, heading, counts or no-write line,
   * one-column controls (Kanban.css). */
  embedded?: boolean;
}

export function updatedText(ageDays: number): string {
  if (ageDays === 0) return t("kanban.card.updated_today");
  if (ageDays === 1) return t("kanban.card.updated_yesterday");
  return tf("kanban.card.updated_days", { days: ageDays });
}

type NeedsStage = "blocked" | "review" | "todo" | "working";

const LANE_GLYPH: Record<NeedsStage, IconName> = {
  blocked: "statusBlocked",
  review: "statusReview",
  todo: "statusTodo",
  working: "statusWorking",
};

/** The matching `kanban.lane.*` key per stage, as a table rather than a computed template key
 * (`t()` only accepts a literal catalog key). */
const LANE_LABEL_KEY: Record<
  NeedsStage,
  "kanban.lane.blocked" | "kanban.lane.review" | "kanban.lane.todo" | "kanban.lane.working"
> = {
  blocked: "kanban.lane.blocked",
  review: "kanban.lane.review",
  todo: "kanban.lane.todo",
  working: "kanban.lane.working",
};

function noticeText(notice: KanbanNotice): string {
  switch (notice.kind) {
    case "saved":
      return tf("kanban.notice.saved", { title: notice.title });
    case "changed":
      return tf("kanban.notice.changed", { title: notice.title });
    case "failed":
      return tf("kanban.notice.failed", { title: notice.title });
    case "save_unknown":
      return tf("kanban.notice.save_unknown", { title: notice.title });
    case "undone":
      return tf("kanban.notice.undone", { title: notice.title });
    case "undo_refused": {
      const refused = tf("kanban.notice.undo_refused", { title: notice.title });
      // "Saved" adds nothing to an answer that stands; what a Bot got, or didn't, does.
      return notice.ended.kind === "saved" ? refused : `${refused} ${noticeText(notice.ended)}`;
    }
    case "no_owner":
      return tf("kanban.notice.no_owner", { title: notice.title });
    case "message_refused":
      return tf("kanban.notice.message_refused", {
        title: notice.title,
        cap: CARD_TEXT_CAP,
      });
    case "message_changed":
      return tf("kanban.notice.message_changed", { title: notice.title });
    case "message_unread":
      return tf("kanban.notice.message_unread", { title: notice.title });
    case "woke":
      return tf("kanban.notice.woke", { bot: botName(notice.bot) });
    case "busy":
      return tf("kanban.notice.busy", { bot: botName(notice.bot) });
    case "thread":
      return tf("kanban.notice.thread", { bot: botName(notice.bot) });
    case "full":
      return tf("kanban.notice.full", { bot: botName(notice.bot) });
    case "wake_failed":
      return tf("kanban.notice.wake_failed", { bot: botName(notice.bot) });
    case "wake_unknown":
      return tf("kanban.notice.wake_unknown", { bot: botName(notice.bot) });
    case "message_busy":
      return tf("kanban.notice.message_busy", { bot: botName(notice.bot) });
    case "message_thread":
      return tf("kanban.notice.message_thread", { bot: botName(notice.bot) });
    case "message_full":
      return tf("kanban.notice.message_full", { bot: botName(notice.bot) });
    case "message_failed":
      return tf("kanban.notice.message_failed", { bot: botName(notice.bot) });
    case "resumed":
      return tf("kanban.notice.resumed", {
        bot: botName(notice.bot),
        title: notice.title,
      });
    case "resume_full":
      return tf("kanban.notice.resume_full", { bot: botName(notice.bot) });
    case "resume_failed":
      return notice.reason
        ? tf("kanban.notice.resume_refused", {
            title: notice.title,
            bot: botName(notice.bot),
            reason: notice.reason,
          })
        : tf("kanban.notice.resume_failed", {
            title: notice.title,
            bot: botName(notice.bot),
          });
    case "no_bot":
      return tf("kanban.notice.no_bot", { seat: notice.seat });
  }
}

/** What a typed answer to the item is for (`cardDrafts.ts`): a review's note is for the review, a
 * reply is for the question the card asks. */
const askedOf = ({ card, read }: NeedsYouItem): string =>
  card.status === "review" ? "review" : `reply ${read?.body.needs?.question ?? ""}`;

function focusOnMount(node: HTMLElement | null) {
  node?.focus();
}

function optionEffect(option: CardOption): string {
  return [option.recommended ? t("kanban.needs.recommended") : null, option.effect]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

/** A checklist and a sentence on a card are not independent verification. Keep unsupported
 * results, unfinished items and explicit requests ahead of routine closure decisions. */
function readyToClose({ review, read, publishWaiting }: NeedsYouItem): boolean {
  const body = read?.body;
  return Boolean(
    review?.verdict === "PASS" &&
      body?.findings &&
      body.done &&
      body.done.total > 0 &&
      body.done.total === body.done.done &&
      !body.needs?.question &&
      !publishWaiting,
  );
}

function priority(item: NeedsYouItem): number {
  if (item.asking) return 0;
  if (item.card.status === "blocked") return 1;
  const verdict = item.review?.verdict;
  if (item.stopped || verdict === "FAIL" || verdict === "NOT PROVEN" || item.review?.note) return 2;
  return readyToClose(item) ? 4 : 3;
}

function reviewReason({ review, read }: NeedsYouItem): string | null {
  if (review?.note === "capped") return t("kanban.needs.check_capped");
  if (review?.note === "missing") return t("kanban.needs.check_missing");
  if (review?.note === "no_worker") return t("kanban.needs.check_no_worker");
  if (review?.eligible === "fix") return t("kanban.needs.fix_eligible");
  if (review?.verdict === "PROVEN") return null;
  if (review?.verdict === "FAIL" || review?.verdict === "NOT PROVEN")
    return t("kanban.needs.check_failed");
  if (review?.eligible === "check") return t("kanban.needs.check_eligible");
  if (!review?.verdict) return t("kanban.needs.no_check");
  const body = read?.body;
  if (!body?.done) return t("kanban.needs.no_criteria");
  if (body.done.done !== body.done.total) return t("kanban.needs.incomplete");
  if (!body.findings) return t("kanban.needs.no_findings");
  return null;
}

/** How long after the preview mounts Send stays disabled: the preview renders where the
 * control that opened it was, within a frame, so without a delay the second click of a double
 * click on that control would land on Send and send a message the owner never read. */
export const SEND_ARM_MS = 600;

/** The message-mode preview: text, Send (armed `SEND_ARM_MS` after mount, ignoring a double
 * click's second click) and Cancel (never delayed). The caller keys this by the draft's ref,
 * sha256 and text, so a new draft remounts it and re-arms. */
export function MessagePreview({
  bot,
  text,
  disabled,
  onSend,
  onCancel,
}: {
  bot: string;
  text: string;
  disabled: boolean;
  onSend(): void;
  onCancel(): void;
}) {
  const labelId = useId();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), SEND_ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group, not a form control.
    <div className="kanban-needs-preview" role="group" aria-labelledby={labelId}>
      <p id={labelId}>{tf("kanban.needs.preview_label", { bot })}</p>
      <pre tabIndex={-1} ref={focusOnMount}>
        {text}
      </pre>
      <div>
        <button
          type="button"
          className="btn go sm"
          disabled={disabled || !armed}
          onClick={(event) => {
            // Ignore the second click of a double click; with a long system double-click
            // time it can still land here after Send arms.
            if (event.detail > 1) return;
            onSend();
          }}
        >
          {disabled ? t("kanban.needs.preview_sending") : t("kanban.needs.preview_send")}
        </button>
        <button type="button" className="btn alt sm" disabled={disabled} onClick={onCancel}>
          {t("kanban.needs.cancel")}
        </button>
      </div>
    </div>
  );
}

function NeedsYouArticle({
  workspaceId,
  item,
  disabled,
  canWrite,
  reading,
  message,
  onAnswer,
  onOpenNote,
  onResume,
  onOpenChat,
}: {
  workspaceId: string;
  item: NeedsYouItem;
  disabled: boolean;
  canWrite: boolean;
  reading: boolean;
  message: CardMessageView | undefined;
  onAnswer(item: NeedsYouItem, answer: CardAnswer): void;
  onOpenNote(ref: string): void;
  onResume(item: NeedsYouItem): void;
  onOpenChat: ((sessionId: string) => void) | undefined;
}) {
  const titleId = useId();
  const asks = askedOf(item);
  const draft = useCardDraft(workspaceId, item.card.ref, asks);
  const sendBackOpen = draft.note !== undefined;
  const replyText = draft.reply ?? "";
  const noteText = draft.note ?? "";
  const setReplyText = (text: string | undefined) =>
    setCardDraft(workspaceId, item.card.ref, asks, "reply", text);
  const setNoteText = (text: string | undefined) =>
    setCardDraft(workspaceId, item.card.ref, asks, "note", text);
  // A note box that comes back with its draft does not take the focus; one the owner opens does.
  const restored = useRef(sendBackOpen);
  function openSendBack(text: string) {
    restored.current = false;
    setNoteText(text);
  }
  // Message mode: the typed answer goes once it was sent on this read.
  const sent = item.read !== null && message?.sent.get(item.card.ref)?.sha256 === item.read.sha256;
  useEffect(() => {
    if (sent) clearCardDraft(workspaceId, item.card.ref);
  }, [sent, workspaceId, item.card.ref]);
  const {
    card,
    read,
    ownerTags,
    botName: ownerBotName,
    stopped,
    asking,
    publishWaiting,
    extra,
  } = item;
  const isReview = card.status === "review";
  const proofCard =
    item.proofRequired ||
    item.review?.verdict === "PROVEN" ||
    item.review?.verdict === "NOT PROVEN" ||
    read?.body.verdict === "PROVEN" ||
    read?.body.verdict === "NOT PROVEN";
  const closes = proofCard ? (item.closes ?? null) : null;
  const proofRequired = proofCard && closes === null;
  const needs = read?.body.needs ?? null;
  const hasOptions = !isReview && !stopped && needs !== null && needs.options.length > 0;
  const replyShown = !hasOptions || draft.reply !== undefined;
  const question = stopped
    ? tf("kanban.needs.stopped_question", { bot: stopped.botName })
    : needs?.question || (isReview && !proofRequired ? t("kanban.needs.review_question") : "");
  const missingQuestion =
    card.status === "blocked" && !stopped && !asking && !hasOptions && !question;
  const hint =
    isReview && proofRequired
      ? t("kanban.needs.proof_hint")
      : isReview
        ? ownerBotName
          ? tf("kanban.needs.review_hint", { bot: ownerBotName })
          : t("kanban.needs.review_hint_plain")
        : ownerBotName
          ? tf("kanban.needs.reply_hint", { bot: ownerBotName })
          : t("kanban.needs.reply_hint_plain");
  const done = read?.body.done ?? null;
  const reason = item.reviewUnapproved
    ? t("kanban.needs.review_unapproved")
    : isReview
      ? reviewReason(item)
      : null;
  const landingNote = item.landing ? `${item.landing.text}. ${item.landing.next}` : null;
  const closeNote =
    closes === "merged"
      ? t("kanban.card.merged_approve")
      : closes === "no_verifier"
        ? t("kanban.needs.no_verifier")
        : landingNote;
  const showRequest =
    closeNote === null && reason !== null && ownerBotName !== null && !item.review?.eligible;
  const what = read?.body.what;
  const now = read?.body.now;
  const stage: NeedsStage = isReview
    ? "review"
    : stopped || asking || item.start
      ? card.status === "working"
        ? "working"
        : "todo"
      : "blocked";

  /** Preparing a request only opens an editable note. Save and message preview share these controls. */
  function actionsBlock(hintText: string): ReactNode {
    return isReview ? (
      <div className="kanban-needs-actions">
        {sendBackOpen ? (
          <div className="kanban-needs-reply">
            <label>
              {t("kanban.needs.send_back_label")}
              <textarea
                ref={restored.current ? undefined : focusOnMount}
                rows={4}
                value={noteText}
                disabled={disabled}
                onChange={(event) => setNoteText(event.target.value)}
              />
            </label>
            <div>
              <button
                type="button"
                className="btn go sm"
                disabled={disabled || !/\S/.test(noteText)}
                onClick={() => onAnswer(item, { kind: "send_back", note: noteText })}
              >
                {t("kanban.needs.send_back")}
              </button>
              <button
                type="button"
                className="btn alt sm"
                disabled={disabled}
                onClick={() => setNoteText(undefined)}
              >
                {t("kanban.needs.cancel")}
              </button>
            </div>
          </div>
        ) : (
          <>
            {proofRequired ? null : (
              <button
                type="button"
                className={reason && !closeNote ? "btn alt sm" : "btn go sm"}
                disabled={disabled}
                onClick={() => onAnswer(item, { kind: "approve" })}
              >
                {t("kanban.needs.approve")}
              </button>
            )}
            {showRequest ? (
              <button
                type="button"
                className="btn go sm"
                disabled={disabled}
                onClick={() => openSendBack(t("kanban.needs.evidence_request"))}
              >
                {t("kanban.needs.request_evidence")}
              </button>
            ) : null}
            <button
              type="button"
              className="btn alt sm"
              disabled={disabled}
              onClick={() => openSendBack("")}
            >
              {t("kanban.needs.send_back_open")}
            </button>
          </>
        )}
        <span className="kanban-needs-hint">{hintText}</span>
      </div>
    ) : (
      <div className="kanban-needs-actions">
        {hasOptions ? (
          <div className="kanban-needs-options">
            {(needs?.options ?? []).map((option) => {
              const effect = optionEffect(option);
              return (
                <button
                  key={option.letter}
                  type="button"
                  className="kanban-needs-option"
                  data-recommended={option.recommended || undefined}
                  disabled={disabled}
                  onClick={() => onAnswer(item, { kind: "decide", option })}
                >
                  <b>{`${option.letter} · ${option.label}`}</b>
                  {effect ? <span>{effect}</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}
        {replyShown ? (
          <div className="kanban-needs-reply">
            <label>
              {t("kanban.needs.reply_label")}
              <textarea
                value={replyText}
                disabled={disabled}
                onChange={(event) => setReplyText(event.target.value)}
              />
            </label>
            <div>
              <button
                type="button"
                className="btn alt sm"
                disabled={disabled || !/\S/.test(replyText)}
                onClick={() => onAnswer(item, { kind: "reply", text: replyText })}
              >
                {t("kanban.needs.reply_send")}
              </button>
              {missingQuestion && ownerBotName && !replyText ? (
                <button
                  type="button"
                  className="btn txt sm"
                  disabled={disabled}
                  onClick={() => setReplyText(t("kanban.needs.clarify_note"))}
                >
                  {t("kanban.needs.ask_recommendation")}
                </button>
              ) : null}
              {hasOptions ? (
                <button
                  type="button"
                  className="btn alt sm"
                  disabled={disabled}
                  onClick={() => setReplyText(undefined)}
                >
                  {t("kanban.needs.cancel")}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="btn alt sm"
            disabled={disabled}
            onClick={() => setReplyText("")}
          >
            {t("kanban.needs.reply_open")}
          </button>
        )}
        <span className="kanban-needs-hint">{hintText}</span>
      </div>
    );
  }

  /** A stopped card's own choices (section 4): Resume first, recommended, bound as a task thread
   * of the run's Bot; Review as is and Cancel card only in write mode (the owner's own save, with
   * Undo, waking nobody); Open card stays in the meta row above regardless. Offered the same way
   * in message mode and in a Bot's Home without write too, minus the two write-only choices —
   * Resume never previews or saves, it sends unread like a busy wake (kanbanMessage.ts's doc). */
  function stoppedActionsBlock(): ReactNode {
    return (
      <div className="kanban-needs-actions">
        <div className="kanban-needs-options">
          <button
            type="button"
            className="kanban-needs-option"
            data-recommended="true"
            disabled={disabled}
            onClick={() => onResume(item)}
          >
            <b>{t("kanban.needs.resume")}</b>
            <span>{t("kanban.needs.recommended")}</span>
          </button>
        </div>
        {canWrite ? (
          <>
            <button
              type="button"
              className="btn alt sm"
              disabled={disabled}
              onClick={() => onAnswer(item, { kind: "review" })}
            >
              {t("kanban.needs.review_as_is")}
            </button>
            <button
              type="button"
              className="btn alt sm"
              disabled={disabled}
              onClick={() => onAnswer(item, { kind: "cancel" })}
            >
              {t("kanban.needs.cancel_card")}
            </button>
          </>
        ) : null}
      </div>
    );
  }

  /** Message mode's per-item ladder, first match wins: no Bot, already sent on this read, an open
   * draft for this read, else the write-mode actions with the message hint. The preview's label
   * and the sent line name the draft's/sent entry's own Bot (fixed when it was composed or sent),
   * never `ownerBotName` (the item's current one, which a re-read or a re-seat can move). */
  function messageBody(msg: CardMessageView, cardRead: CardRead): ReactNode {
    if (ownerBotName === null) {
      return <p className="kanban-needs-unread">{t("kanban.needs.no_bot_card")}</p>;
    }
    const sentEntry = msg.sent.get(card.ref);
    if (sentEntry !== undefined && sentEntry.sha256 === cardRead.sha256) {
      return (
        <p className="kanban-needs-unread">{tf("kanban.needs.sent", { bot: sentEntry.botName })}</p>
      );
    }
    const { draft } = msg;
    if (draft !== null && draft.ref === card.ref && draft.sha256 === cardRead.sha256) {
      return (
        <MessagePreview
          key={`${draft.ref}\u0000${draft.sha256}\u0000${draft.text}`}
          bot={draft.botName}
          text={draft.text}
          disabled={disabled}
          onSend={msg.onSend}
          onCancel={msg.onCancel}
        />
      );
    }
    return actionsBlock(tf("kanban.needs.message_hint", { bot: ownerBotName }));
  }

  return (
    <article
      className="kanban-needs-item"
      aria-labelledby={titleId}
      data-card={card.ref}
      tabIndex={-1}
    >
      <div className="kanban-needs-meta">
        <span className="kanban-chip" data-stage={stage}>
          <Icon name={LANE_GLYPH[stage]} size={14} />
          {t(LANE_LABEL_KEY[stage])}
        </span>
        {ownerTags}
        {card.ageDays === null ? null : <span>{updatedText(card.ageDays)}</span>}
        {done ? (
          <span>{tf("kanban.card.done_of", { done: done.done, total: done.total })}</span>
        ) : null}
        {item.review?.verdict === "PASS" ? <span>{t("kanban.card.verifier_pass")}</span> : null}
        {item.review?.verdict === "FAIL" ? <span>{t("kanban.card.verifier_fail")}</span> : null}
        {item.review?.verdict === "PROVEN" && closes !== "merged_other" ? (
          <span>{t("kanban.card.proven")}</span>
        ) : null}
        {item.review?.verdict === "NOT PROVEN" ? <span>{t("kanban.card.unproven")}</span> : null}
        {publishWaiting ? <span>{t("kanban.card.publish_waiting")}</span> : null}
        <button type="button" className="btn txt sm" onClick={() => onOpenNote(card.ref)}>
          {t("kanban.needs.open")}
        </button>
      </div>
      <div className="kanban-needs-context">
        <h3 id={titleId}>{card.title}</h3>
        {extra}
        {asking ? (
          <p className="kanban-needs-question">
            {tf("kanban.needs.asking_question", { bot: asking.botName })}
          </p>
        ) : item.start ? (
          what && what !== card.title ? (
            <p>{what}</p>
          ) : null
        ) : read ? (
          <>
            {what && what !== card.title && what !== question ? <p>{what}</p> : null}
            {now && now !== what && now !== card.title && now !== question ? <p>{now}</p> : null}
            {(closeNote ?? reason) ? (
              <p className="kanban-needs-reason">{closeNote ?? reason}</p>
            ) : null}
            {closes === "no_verifier" && item.onAddVerifier ? (
              <button type="button" className="btn txt sm" onClick={item.onAddVerifier}>
                {t("kanban.start.open_bots")}
              </button>
            ) : null}
            {missingQuestion ? (
              <p className="kanban-needs-reason">{t("kanban.needs.no_question")}</p>
            ) : null}
            {question ? <p className="kanban-needs-question">{question}</p> : null}
            {read.body.criteria || read.body.findings || read.body.verdict ? (
              <details className="kanban-needs-details">
                <summary>{t("kanban.needs.details")}</summary>
                {read.body.criteria ? <p>{read.body.criteria}</p> : null}
                {read.body.findings ? <p>{read.body.findings}</p> : null}
                {read.body.verdict && read.body.verdict !== item.review?.verdict ? (
                  <p>{tf("kanban.needs.unlinked", { verdict: read.body.verdict })}</p>
                ) : null}
              </details>
            ) : null}
          </>
        ) : !reading ? (
          <p className="kanban-needs-unread">{t("kanban.needs.unread")}</p>
        ) : null}
      </div>
      {asking ? (
        onOpenChat ? (
          <div className="kanban-needs-actions">
            <button
              type="button"
              className="btn go sm"
              onClick={() => onOpenChat(asking.sessionId)}
            >
              {t("kanban.needs.open_chat")}
            </button>
          </div>
        ) : null
      ) : item.start ? (
        <div className="kanban-needs-actions">{item.start}</div>
      ) : read ? (
        stopped ? (
          stoppedActionsBlock()
        ) : canWrite ? (
          actionsBlock(hint)
        ) : message !== undefined ? (
          messageBody(message, read)
        ) : null
      ) : null}
    </article>
  );
}

export function KanbanNeedsYou({
  workspaceId,
  items,
  counts,
  reading,
  canWrite,
  saving,
  awaitingRuns = false,
  lockedRef,
  notice,
  outcome = null,
  message,
  onAnswer,
  onUndo,
  onOpenNote,
  onResume,
  onOpenChat,
  embedded = false,
}: KanbanNeedsYouProps) {
  const id = useId();
  // Only the page's own list holds every card; Bot Home's is one Bot's.
  useEffect(() => {
    if (embedded || reading) return;
    const boxes = items.filter(
      (item) => item.read !== null && !item.stopped && !item.asking && !item.start,
    );
    noteCardQuestions(workspaceId, new Map(boxes.map((item) => [item.card.ref, askedOf(item)])));
  }, [embedded, reading, items, workspaceId]);
  if (items.length === 0 && notice === null && outcome === null) return null;
  const headingId = `${id}-needs-title`;
  const stoppedCount = counts?.stopped;
  const answerLine = notice ? (
    <p className="kanban-needs-notice" role="status">
      {noticeText(notice)}
      {notice.kind === "saved" && notice.undo ? (
        <button
          type="button"
          className="btn txt sm"
          ref={focusOnMount}
          disabled={saving}
          onClick={onUndo}
        >
          {t("kanban.notice.undo")}
        </button>
      ) : null}
    </p>
  ) : null;
  const noticeLine = (
    <>
      {notice?.missed ? (
        <p className="kanban-needs-notice" role="status">
          {notice.missed
            .map((ended) =>
              tf("kanban.notice.missed", { title: ended.title, ending: noticeText(ended) }),
            )
            .join(" ")}
        </p>
      ) : null}
      {answerLine}
      {outcome ? (
        <p className="kanban-needs-notice" role="status">
          {noticeText(outcome)}
        </p>
      ) : null}
    </>
  );
  const articles = [...items]
    .sort((a, b) => priority(a) - priority(b))
    .map((item) => (
      <NeedsYouArticle
        key={item.card.ref}
        workspaceId={workspaceId}
        item={item}
        disabled={saving || awaitingRuns || item.card.ref === lockedRef}
        canWrite={canWrite}
        reading={reading}
        message={message}
        onAnswer={onAnswer}
        onOpenNote={onOpenNote}
        onResume={onResume}
        onOpenChat={onOpenChat}
      />
    ));

  if (embedded) {
    return (
      <div className="kanban-needs-embedded">
        {noticeLine}
        {articles}
      </div>
    );
  }

  return (
    <section className="kanban-needs" aria-labelledby={headingId}>
      <h2 id={headingId}>
        {counts
          ? tf("kanban.needs.title_count", {
              count:
                counts.blocked +
                counts.review +
                (stoppedCount ?? 0) +
                (counts.asking ?? 0) +
                (counts.starts ?? 0),
            })
          : t("kanban.needs.title")}
        {counts ? (
          <span className="kanban-needs-summary">
            {" "}
            {tf(
              counts.asking
                ? stoppedCount === undefined
                  ? "kanban.needs.summary_asking"
                  : "kanban.needs.summary_stopped_asking"
                : stoppedCount === undefined
                  ? "kanban.needs.summary"
                  : "kanban.needs.summary_stopped",
              counts,
            )}
            {counts.starts
              ? ` · ${tf("kanban.needs.waiting_start", { count: counts.starts })}`
              : null}
          </span>
        ) : null}
      </h2>
      {noticeLine}
      {canWrite ? null : (
        <p className="kanban-needs-no-write">
          {message ? t("kanban.needs.message_mode") : t("kanban.needs.no_write")}
        </p>
      )}
      {articles}
    </section>
  );
}
