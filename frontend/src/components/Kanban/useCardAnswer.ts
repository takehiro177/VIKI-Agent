/**
 * useCardAnswer: writes an owner's Kanban answer back onto its card, holds the result open for a
 * 10 s undo, then (Decide/Reply/Send back only — `answerWakes`; never Approve, Review as is or
 * Cancel card) wakes the Bot that owns the card so it can continue. Approve and Cancel card of a
 * code card (a card with a `project`) instead release its worktree through `release`, once the
 * window ends with no undo.
 *
 * At most one save is in flight, and at most one undo window is open, at a time, both guarded by a
 * ref set synchronously at the top of `answer` (`busyRef`) so a second call cannot slip in while
 * the first is still awaiting anything, finishing an earlier window's wake included. Calling
 * `answer` again while a window is open finishes that window first — its wake runs right away
 * rather than waiting out the rest of the 10 s — before starting the new one. Unmounting does the
 * same, whether a window was already open or its save was still settling: the wake still has to
 * reach the Bot, but nothing is left to show the result to, so every state update is skipped. An
 * Undo whose write-back fails leaves the answer standing, so it ends the window the same way.
 * An ending a later `answer` cut short and whose Bot was not reached stays on that answer's own
 * notices (`missed`), until an answer starts with no window open.
 *
 * A save that throws may still have landed (a slow disk, a lost reply), so the card is read once:
 * holding the text, it goes on as saved. An Undo is read back the same way, and wakes no Bot when
 * the card cannot be read.
 *
 * `write`, `wake`, `onSettled` and `nowMs` are read through refs, kept current every render, so
 * `answer` and `undo` keep one identity across renders.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { VaultApi, VaultSaveOutcome } from "../../state/vaultApi";
import { clearCardDraft, holdWindow } from "./cardDrafts";
import {
  answerCard,
  answerWakes,
  type CardAnswer,
  type CardRead,
  cardDate,
  readCard,
} from "./kanbanBody";
import type { KanbanCard, KanbanEnding, KanbanNotice, WakeTarget } from "./kanbanCards";

/** How long a save can still be undone before its Bot (if any) is woken. */
export const UNDO_MS = 10_000;

export type WakeResult =
  | "sent"
  | "thread"
  | "busy"
  | "full"
  | "unapproved"
  | "failed"
  /** The server starts the Bot itself. */
  | "queued"
  /** No receipt: the Bot may have the message. */
  | "unknown";

export interface KanbanWrite {
  api: Pick<VaultApi, "saveNote" | "note">;
  workspaceId: string;
  policyRevision: number;
  rootPhysicalId: string;
}

export interface UseCardAnswerOptions {
  write: KanbanWrite | null;
  wake?: (bot: BotRow, ref: string) => Promise<WakeResult>;
  /** Frees a code card's worktree. Called once, best effort and unawaited, when an Approve
   * or Cancel card of a card with a project ends past its undo window; never otherwise. */
  release?: (card: KanbanCard) => Promise<void>;
  onSettled: () => void;
  nowMs?: number;
}

export interface UseCardAnswerResult {
  notice: KanbanNotice | null;
  saving: boolean;
  lockedRef: string | null;
  answer: (
    card: KanbanCard,
    read: CardRead,
    target: WakeTarget,
    answer: CardAnswer,
  ) => Promise<void>;
  undo: () => Promise<void>;
}

/** Same technique as `state/conversationSearch.ts`'s private `revision` helper: a lowercase hex
 * SHA-256, the form `VaultApi.saveNote`'s `expectedSha256` takes. */
async function sha256Hex(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The endings that leave an answered card waiting with no Bot told. */
const MISSED: ReadonlySet<KanbanEnding["kind"]> = new Set([
  "busy",
  "full",
  "wake_failed",
  "wake_unknown",
  "no_bot",
  "no_owner",
]);

/** Whether the card at `ref` now holds `text`; null when it cannot be read. */
export async function holds(
  kw: { api: Pick<VaultApi, "note">; workspaceId: string },
  ref: string,
  text: string,
): Promise<boolean | null> {
  try {
    const read = readCard(await kw.api.note(kw.workspaceId, ref));
    return read && read.source === text;
  } catch {
    return null;
  }
}

/** What a successful save is holding open: enough to undo it, and what to do once it finishes.
 * `title` is the card's own display title, carried through for `finish`/`undo` to put on a
 * notice — the hook holds no user-facing text itself; `frontend/src/i18n/kanban.ts` composes the
 * message shown around it (and around `botName(notice.bot)` for a Bot-naming notice). */
interface OpenWindow {
  ref: string;
  title: string;
  previous: string;
  writtenSha: string;
  /** `!answerWakes(answer)`: Approve, Review as is and Cancel card all skip the wake. */
  skipWake: boolean;
  target: WakeTarget;
  /** The card to release when this window ends: set for Approve or Cancel card of a code card
   * only, and only while a `release` callback exists. */
  release: KanbanCard | null;
  /** Lets the window close without asking again, once this window's end has run. */
  free: () => void;
  /** Gives the owner's typed answer back to its box, for Undo. */
  retype: () => void;
}

export function useCardAnswer({
  write,
  wake,
  release,
  onSettled,
  nowMs,
}: UseCardAnswerOptions): UseCardAnswerResult {
  const [feedback, setFeedback] = useState<{ notice: KanbanNotice; window?: OpenWindow } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);

  const writeRef = useRef(write);
  writeRef.current = write;
  const wakeRef = useRef(wake);
  wakeRef.current = wake;
  const releaseRef = useRef(release);
  releaseRef.current = release;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const nowMsRef = useRef(nowMs);
  nowMsRef.current = nowMs;

  const openRef = useRef<OpenWindow | null>(null);
  const missedRef = useRef<readonly KanbanEnding[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  // Checked and set synchronously at the top of `answer`, before any `await`: `saving` (React
  // state) only flips on the next render, so a second call arriving while the first is still
  // finishing an earlier window — awaiting that window's own wake — would otherwise read the old,
  // stale `saving` and slip through the same instant the first call is working with `openRef` and
  // `timerRef`.
  const busyRef = useRef(false);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** Shows `ending`, beside the endings of `missedRef`. */
  const show = useCallback((ending: KanbanEnding, window?: OpenWindow): void => {
    const missed = missedRef.current;
    setFeedback({
      notice: missed.length > 0 ? { ...ending, missed } : ending,
      ...(window === undefined ? {} : { window }),
    });
  }, []);

  /** Ends the open window and answers how it ended: a `skipWake` answer (Approve, Review as is,
   * Cancel card) just drops its undo; Decide/Reply/Send back wake the target's Bot, if any. Safe to call with no window open
   * (the natural case once undo or a timer already ended it); every state update is skipped once
   * `mountedRef` is false (unmount; see module doc). */
  const endWindow = useCallback(
    async (open: OpenWindow, undoFailed = false): Promise<KanbanEnding> => {
      const settle = (next: KanbanEnding): KanbanEnding => {
        open.free();
        if (!mountedRef.current) return next;
        show(undoFailed ? { kind: "undo_refused", title: open.title, ended: next } : next);
        onSettledRef.current();
        return next;
      };
      if (open.skipWake) {
        // Past the undo window: the owner's Approve or Cancel card stands, so the card's worktree
        // is let go. Best effort: a failure blocks and shows nothing, and the settle never waits.
        const released = open.release;
        const releaseFn = releaseRef.current;
        if (released && releaseFn) {
          try {
            releaseFn(released).catch(() => undefined);
          } catch {
            // A callback that throws is as best-effort as one that rejects.
          }
        }
        return settle({ kind: "saved", title: open.title, undo: false });
      }
      const { target } = open;
      if (target === null) return settle({ kind: "no_owner", title: open.title });
      if ("seat" in target) return settle({ kind: "no_bot", title: open.title, seat: target.seat });
      const { bot } = target;
      const wakeFn = wakeRef.current;
      let result: WakeResult = "failed";
      if (wakeFn) {
        try {
          result = await wakeFn(bot, open.ref);
        } catch {
          result = "failed";
        }
      }
      if (result === "unapproved" || result === "queued")
        return settle({ kind: "saved", title: open.title, undo: false });
      const kind =
        result === "sent"
          ? "woke"
          : result === "failed" || result === "unknown"
            ? (`wake_${result}` as const)
            : result;
      return settle({ kind, title: open.title, bot });
    },
    [show],
  );

  const finish = useCallback(async (): Promise<KanbanEnding | null> => {
    const open = openRef.current;
    if (!open) return null;
    openRef.current = null;
    clearTimer();
    return endWindow(open);
  }, [clearTimer, endWindow]);

  // Unmount only: a window still open gets finished at once rather than left to its timer, which
  // would fire after this hook is gone. `finish` still wakes the Bot but touches no state (module
  // doc).
  useEffect(() => {
    mountedRef.current = true; // StrictMode's development remount runs the cleanup below once first
    return () => {
      mountedRef.current = false;
      void finish();
    };
  }, [finish]);

  const undo = useCallback(async (): Promise<void> => {
    const open = openRef.current;
    if (!open) return;
    openRef.current = null;
    clearTimer();
    // As for the timer's `finish`: a failed write-back still wakes, and no answer may start over it.
    busyRef.current = true;
    setSaving(true);
    const kw = writeRef.current;
    let status: "saved" | "no_change" | "conflict" | "unknown" | null = null;
    if (kw) {
      try {
        status = (
          await kw.api.saveNote(
            kw.workspaceId,
            kw.policyRevision,
            kw.rootPhysicalId,
            open.ref,
            open.previous,
            open.writtenSha,
          )
        ).status;
      } catch {
        const held = await holds(kw, open.ref, open.previous);
        status = held === null ? "unknown" : held ? "saved" : null;
      }
    }
    if (status !== "saved" && status !== "unknown") {
      // The answer stands, so what the end of the window owes still happens.
      await endWindow(open, true);
    } else {
      open.free();
      open.retype();
      if (mountedRef.current) {
        show({ kind: status === "saved" ? "undone" : "save_unknown", title: open.title });
        onSettledRef.current();
      }
    }
    busyRef.current = false;
    if (mountedRef.current) setSaving(false);
  }, [clearTimer, endWindow, show]);

  const answer = useCallback(
    async (
      card: KanbanCard,
      read: CardRead,
      target: WakeTarget,
      value: CardAnswer,
    ): Promise<void> => {
      const kw = writeRef.current;
      if (!kw || busyRef.current) return;
      busyRef.current = true;
      setSaving(true);
      try {
        const earlier = await finish();
        if (earlier === null) missedRef.current = [];
        else if (MISSED.has(earlier.kind)) missedRef.current = [...missedRef.current, earlier];
        const next = answerCard(
          read.source,
          value,
          cardDate(nowMsRef.current ?? Date.now()),
          card.owners[0] ?? null,
        );
        let status: VaultSaveOutcome["status"];
        try {
          status = (
            await kw.api.saveNote(
              kw.workspaceId,
              kw.policyRevision,
              kw.rootPhysicalId,
              card.ref,
              next,
              read.sha256,
            )
          ).status;
        } catch (error) {
          const held = await holds(kw, card.ref, next);
          if (held === false) throw error;
          if (held === null) {
            if (mountedRef.current) {
              setSaving(false);
              show({ kind: "save_unknown", title: card.title });
              onSettledRef.current();
            }
            return;
          }
          status = "saved";
        }
        if (status === "conflict") {
          if (mountedRef.current) {
            setSaving(false);
            show({ kind: "changed", title: card.title });
          }
          return;
        }
        const retype = clearCardDraft(kw.workspaceId, card.ref);
        const writtenSha = await sha256Hex(next);
        const skipWake = !answerWakes(value);
        const released =
          (value.kind === "approve" || value.kind === "cancel") && card.project !== undefined
            ? card
            : null;
        const owes = skipWake
          ? released !== null && releaseRef.current !== undefined
          : target !== null && "bot" in target;
        // The save already happened; the window is recorded regardless of mount state so its
        // wake is never dropped, even when the component unmounted while this save, or the sha
        // above, was still in flight.
        openRef.current = {
          ref: card.ref,
          title: card.title,
          previous: read.source,
          writtenSha,
          skipWake,
          target,
          release: released,
          free: owes ? holdWindow() : () => undefined,
          retype,
        };
        if (!mountedRef.current) {
          void finish();
          return;
        }
        setSaving(false);
        show({ kind: "saved", title: card.title, undo: true }, openRef.current);
        timerRef.current = setTimeout(() => {
          // The timer, not `answer`, is what starts this `finish`, so nothing has set the busy
          // guard yet: without it, a second answer could run while this one's wake (seconds, once
          // the Bot's process has to start) is still in flight, and the Undo button would stay
          // enabled (it reads `saving`) for a window that already ended underneath it.
          busyRef.current = true;
          setSaving(true);
          void finish().finally(() => {
            busyRef.current = false;
            if (mountedRef.current) setSaving(false);
          });
        }, UNDO_MS);
      } catch {
        if (mountedRef.current) {
          setSaving(false);
          show({ kind: "failed", title: card.title });
        }
      } finally {
        busyRef.current = false;
      }
    },
    [finish, show],
  );

  return {
    notice: feedback?.notice ?? null,
    saving,
    lockedRef: feedback?.window?.ref ?? null,
    answer,
    undo,
  };
}
