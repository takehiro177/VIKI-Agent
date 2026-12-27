import { CardLineApiError } from "../../clients/code/cardLineApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import { en, type Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { teamRoster } from "../Bots/team";
import { visibleText } from "../Cards/visibleText";
import type { KanbanViewProps } from "./KanbanView";
import { type CardAnswer, ownerLineText } from "./kanbanBody";
import { kanbanLanes } from "./kanbanCards";
import type { UseCardAnswerOptions } from "./useCardAnswer";
import type { UseKanbanReadResult } from "./useKanbanRead";

/** Ref and decide-option-label cap, in code points (/kanban asks for ~60-character titles). */
export const CARD_TEXT_CAP = 200;

/**
 * The text Kanban previews and, only on **Send message**, sends into the card's Bot's own chat.
 *
 * A ref — a Bot-writable file name — must never reach a message sent in the
 * owner's voice undetected; here a decide option's label is Bot-written too, and this function
 * and the ref-only `…ThreadMessage` ones below are the only places either is allowed to reach such a
 * message at all. The message is always exactly three
 * lines: a fixed instruction line with no Bot-written text on it at all, then the ref as its own
 * JSON string line, then the owner's line as its own JSON string line — so Bot-written text never
 * shares a line with template text. That separation matters because `JSON.stringify` escapes a
 * real quote but not a character that merely looks like one (e.g. U+02BA, U+2033, U+201D): on a
 * line that mixes template prose with a quoted ref, such a look-alike can paint as if the quote
 * had closed early and the rest of the line were new instructions, but a line that is nothing but
 * the ref has no template prose for it to blend into. Either part over `CARD_TEXT_CAP` code
 * points refuses outright (null), and so does any hidden character — a bidi override, a
 * zero-width space, a tag character, a raw line/paragraph separator — anywhere in the composed
 * text, since `JSON.stringify` escapes none of those either. The owner reads this exact string in
 * full before choosing to send it, so refusing rather than returning a text that wouldn't paint as
 * what it says keeps that read-then-Send step a true check: the preview and the sent text are
 * always the same string.
 *
 * `wakeThreadMessage`, `resumeThreadMessage`, `resumePlainThreadMessage`, `opsThreadMessage`,
 * `startThreadMessage`, `startPlainThreadMessage`,
 * `handoffThreadMessage`, `waitOverThreadMessage`, `checkThreadMessage` and `fixThreadMessage` are
 * the other such places: the owner never reads one of them before it is sent. A busy Bot's new
 * task thread, a stopped card's Resume and a code card's Start are sent unread by the owner's own
 * choice; the window-side Verifier launcher's claimed check and fix starts are sent unread the same
 * way, bounded instead by its own per-key and per-card caps. Each keeps the same cap and
 * hidden-character refusals, and keeps the ref alone on its own line so it still never shares a
 * line with template text.
 *
 * The first line of the texts that carry `{check}` in the catalog ends with a fixed catalog sentence pointing to
 * /kanban for how to ask for the check (`seated`: a Bot holds the Verifier seat, see `verifierSeated`), so it carries no
 * Bot-written text either.
 */
export function cardMessage(ref: string, answer: CardAnswer, date: string): string | null {
  // Review as is and Cancel card are the owner's own status change (kanbanBody.answerCard skips
  // the Needs you question for them too): neither has Bot-facing text to send, in
  // write mode or message mode.
  if (answer.kind === "review" || answer.kind === "cancel") return null;
  if ([...ref].length > CARD_TEXT_CAP) return null;
  if (answer.kind === "decide" && [...answer.option.label].length > CARD_TEXT_CAP) return null;
  const text = tf(answer.kind === "approve" ? "kanban.message.done" : "kanban.message.continue", {
    card: JSON.stringify(ref),
    line: JSON.stringify(ownerLineText(answer, date)),
  });
  return visibleText(text).hidden ? null : text;
}

/** The troubles a stopped or stalled card can have; each has a `kanban.ops.<trouble>`
 * sentence that `opsThreadMessage` puts in the Ops Bot's instruction line. */
export type Trouble =
  | "stalled"
  | "no_bot"
  | "waits_dead"
  | "spent"
  | "seat_locked"
  | "check_capped"
  | "question"
  | "unproven"
  | "no_predicate"
  | "check_missing"
  | "unread";

/** The catalog keys `refThreadMessage` may format: each puts the ref alone on its own JSON-string
 * line under a fixed instruction line, so a literal union (not the full `Key`) documents exactly
 * which rows share that one shape. */
type RefThreadKey =
  | "kanban.wake.thread"
  | "kanban.wake.resume_thread"
  | "kanban.wake.resume_plain_thread"
  | "kanban.wake.start_thread"
  | "kanban.wake.start_plain_thread"
  | "kanban.wake.handoff_thread"
  | "kanban.wake.handoff_plain_thread"
  | "kanban.wake.wait_over_thread"
  | "kanban.wake.wait_over_plain_thread"
  | "kanban.wake.check_thread"
  | "kanban.wake.fix_thread";

/** A card-line refusal in words: the kanban catalog's row for the code, else the projects one,
 * else the generic line; a request that failed with no answer says so. Own keys only, so a code like "toString" reads as generic. */
export function cardLineWords(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : "";
  for (const key of [`kanban.refusal.${code}`, `projects.refusal.${code}`]) {
    if (Object.hasOwn(en, key)) return t(key as Key);
  }
  // What `fetch` throws for a dropped connection, and its time limit.
  const unheard = error instanceof TypeError || error instanceof DOMException;
  return t(unheard ? "kanban.refusal.no_answer" : "kanban.refusal.other");
}

/** True when a Bot of this workspace holds the Verifier seat. */
export function verifierSeated(bots: readonly BotRow[], workspaceId: string): boolean {
  return teamRoster(bots, workspaceId).seats.some(
    (s) => s.seat.seat === "verifier" && s.bot !== null,
  );
}

const checkText = (seated: boolean): string =>
  tf(seated ? "kanban.wake.check_seated" : "kanban.wake.check_unseated", {});

/** The one-line wake text for a Bot's open chat; `seated` as in `verifierSeated`. */
export function wakeMessage(seated: boolean): string {
  return tf("kanban.wake.message", { check: checkText(seated) });
}

/** Shared by `wakeThreadMessage` and the Resume/check/fix messages below: the ref alone, as its
 * own JSON-string line under a fixed instruction line with no Bot-written text on it, with the
 * same cap and hidden-character refusals `cardMessage`'s doc above states. `seated` fills
 * `{check}` for the rows that carry it. */
function refThreadMessage(key: RefThreadKey, ref: string, seated = false): string | null {
  if ([...ref].length > CARD_TEXT_CAP) return null;
  const text = tf(key, { card: JSON.stringify(ref), check: checkText(seated) });
  return visibleText(text).hidden ? null : text;
}

/** The text Kanban sends, unread, into a busy Bot's new task thread; see `cardMessage`'s doc
 * above for the shared rule this follows. */
export function wakeThreadMessage(ref: string, seated: boolean): string | null {
  return refThreadMessage("kanban.wake.thread", ref, seated);
}

/** The text Kanban sends, unread, to Resume a stopped card: a fresh task thread of the run's
 * Bot, naming the card from its newest Handoff line. Same rule for the ref as `wakeThreadMessage`. */
export function resumeThreadMessage(ref: string, seated: boolean): string | null {
  return refThreadMessage("kanban.wake.resume_thread", ref, seated);
}

/** The text Kanban sends, unread, to Resume a stopped card with no project: as
 * `resumeThreadMessage`, but told to work in the vault. Same rule for the ref as `wakeThreadMessage`. */
export function resumePlainThreadMessage(ref: string, seated: boolean): string | null {
  return refThreadMessage("kanban.wake.resume_plain_thread", ref, seated);
}

/** The text Kanban sends, unread, to hand a troubled card to the Ops Bot: the trouble's
 * `kanban.ops.<trouble>` sentence on the instruction line, the ref alone on its own line. Same
 * cap and hidden-character refusals as `refThreadMessage`. */
export function forChief(trouble: Trouble): boolean {
  return trouble === "question" || trouble === "unproven" || trouble === "no_predicate";
}

export function opsThreadMessage(ref: string, trouble: Trouble): string | null {
  if ([...ref].length > CARD_TEXT_CAP) return null;
  const text = tf(forChief(trouble) ? "kanban.wake.chief_thread" : "kanban.wake.ops_thread", {
    trouble: t(`kanban.ops.${trouble}`),
    card: JSON.stringify(ref),
  });
  return visibleText(text).hidden ? null : text;
}

/** The text Kanban sends, unread, to Start a todo code card: the owner Bot's task thread in the
 * card's worktree, told to work only there, commit on its branch and never push. Same rule for the ref as
 * `wakeThreadMessage`. */
export function startThreadMessage(ref: string, seated: boolean): string | null {
  return refThreadMessage("kanban.wake.start_thread", ref, seated);
}

/** The text Kanban sends, unread, to Start a todo card with no project: the owner Bot's task
 * thread, told to work in the vault. Same rule for the ref as `wakeThreadMessage`. */
export function startPlainThreadMessage(ref: string, seated: boolean): string | null {
  return refThreadMessage("kanban.wake.start_plain_thread", ref, seated);
}

/** The text Kanban sends, unread, to start a card another seat handed on: the owner Bot's task
 * thread, continuing from the newest Handoff line (`plain`: a card with no project). Same rule
 * for the ref as `wakeThreadMessage`. */
export function handoffThreadMessage(ref: string, seated: boolean, plain: boolean): string | null {
  return refThreadMessage(
    plain ? "kanban.wake.handoff_plain_thread" : "kanban.wake.handoff_thread",
    ref,
    seated,
  );
}

/** The text Kanban sends, unread, to start a card whose waited-for cards are ready (`plain`: a
 * card with no project). Same rule for the ref as `wakeThreadMessage`. */
export function waitOverThreadMessage(ref: string, seated: boolean, plain: boolean): string | null {
  return refThreadMessage(
    plain ? "kanban.wake.wait_over_plain_thread" : "kanban.wake.wait_over_thread",
    ref,
    seated,
  );
}

/** The text the window-side Verifier launcher sends, unread, to start a claimed check task
 * thread. Same rule for the ref as `wakeThreadMessage`. */
export function checkThreadMessage(ref: string): string | null {
  return refThreadMessage("kanban.wake.check_thread", ref);
}

/** The text the window-side Verifier launcher sends, unread, to send a FAILed card back to its
 * worker's Bot for a fix. Same rule for the ref as `wakeThreadMessage`. */
export function fixThreadMessage(ref: string): string | null {
  return refThreadMessage("kanban.wake.fix_thread", ref);
}

/** Both views finish the same undo window. The server owns eligible auto
 * cards. On manual cards the answer claims the correct workspace, but as a wake: it never
 * grants the card's first Start.
 * Only the older window-driven runner sends a wake to a main chat. */
export function answerWake(
  kanban: UseKanbanReadResult,
  workspaceId: string,
  {
    onWake,
    onStartCard,
    autoVault,
    autoIds,
    nowMs,
  }: {
    onWake: KanbanViewProps["onWake"];
    onStartCard: KanbanViewProps["onStartCard"];
    autoVault: boolean | undefined;
    autoIds: ReadonlySet<string> | undefined;
    nowMs: number | undefined;
  },
): Pick<UseCardAnswerOptions, "wake"> {
  if (!onWake) return {};
  return {
    wake: async (bot, ref) => {
      const { serverRunner, bots, state, projects } = kanban;
      if (bot.workspace_id !== workspaceId) return "failed";
      if (!serverRunner) {
        const seated = verifierSeated(bots, workspaceId);
        return onWake(bot, wakeMessage(seated), wakeThreadMessage(ref, seated), ref);
      }
      if (state.phase !== "ready" || state.workspaceId !== workspaceId) return "failed";
      const card = kanbanLanes(state.listing, state.items, nowMs ?? Date.now())
        .flatMap((lane) => lane.cards)
        .find((row) => row.ref === ref);
      if (!card) return "failed";
      const project = card.project === undefined ? undefined : projects.get(card.project);
      if (card.project === undefined ? autoVault : project && autoIds?.has(project))
        return "queued";
      if (!onStartCard) return "failed";
      try {
        await onStartCard({ ...card, status: "todo" }, bot.bot_id, true);
      } catch (error) {
        // The answer is saved. The card now waits for the owner's Start.
        if (error instanceof CardLineApiError && error.code === "auto_unapproved")
          return "unapproved";
        throw error;
      }
      return "thread";
    },
  };
}
