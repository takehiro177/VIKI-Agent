/**
 * What closing the window would lose in Needs you: a typed reply or send-back note, and the Undo
 * window whose end still has to wake a Bot or free a worktree. Both live outside the views, so
 * leaving the page keeps them and only closing or reloading asks (`state/unsavedWork.ts`).
 */
import { useSyncExternalStore } from "react";
import { setUnsavedWork } from "../../state/unsavedWork";

/** An absent field is a box that is not open. */
export interface CardDraft {
  reply?: string;
  note?: string;
}

interface Kept extends CardDraft {
  /** What the text answers, as the card's box was drawn. */
  question: string;
  /** False once the card no longer asks it. No box shows the text then, so it holds nothing back;
   * it stays in case the question returns. */
  asked: boolean;
}

const NONE: CardDraft = {};
const drafts = new Map<string, Kept>();
const listeners = new Set<() => void>();
let windows = 0;

// Two vaults can hold the same card name.
const keyOf = (vault: string, ref: string): string => `${vault}\u0000${ref}`;

function report(): void {
  const typed = [...drafts.values()].some(
    (kept) => kept.asked && /\S/.test(`${kept.reply ?? ""}${kept.note ?? ""}`),
  );
  setUnsavedWork("kanban", typed || windows > 0);
}

function publish(): void {
  report();
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCardDraft(vault: string, ref: string, question: string): CardDraft {
  return useSyncExternalStore(subscribe, () => {
    const kept = drafts.get(keyOf(vault, ref));
    return kept?.question === question ? kept : NONE;
  });
}

/** `undefined` closes the box and drops its text. */
export function setCardDraft(
  vault: string,
  ref: string,
  question: string,
  field: keyof CardDraft,
  text: string | undefined,
): void {
  const key = keyOf(vault, ref);
  const kept = drafts.get(key);
  const same = kept?.question === question ? kept : NONE;
  drafts.set(key, { ...same, [field]: text, question, asked: true });
  publish();
}

/** `questions` holds what every card of the vault with an answer box asks now, by card. */
export function noteCardQuestions(vault: string, questions: ReadonlyMap<string, string>): void {
  const prefix = keyOf(vault, "");
  for (const [key, kept] of drafts) {
    if (!key.startsWith(prefix)) continue;
    const asked = questions.get(key.slice(prefix.length)) === kept.question;
    if (asked !== kept.asked) drafts.set(key, { ...kept, asked });
  }
  report();
}

/** Drops a card's draft; the returned function puts it back, unless a newer one is there. */
export function clearCardDraft(vault: string, ref: string): () => void {
  const key = keyOf(vault, ref);
  const kept = drafts.get(key);
  if (kept === undefined) return () => undefined;
  drafts.delete(key);
  publish();
  return () => {
    if (drafts.has(key)) return;
    drafts.set(key, kept);
    publish();
  };
}

/** Counts one open Undo window; the returned release is called once, when its work has run. */
export function holdWindow(): () => void {
  windows += 1;
  report();
  return () => {
    windows -= 1;
    report();
  };
}

/** Tests only: the store outlives every mount. */
export function resetCardDrafts(): void {
  drafts.clear();
  windows = 0;
  publish();
}
