/**
 * Half-made answers, kept per open request so they survive the card leaving the screen. Plain
 * memory in this window: no React, no I/O.
 */

export interface DraftValue {
  /** The picked option positions, per question text. */
  picked: ReadonlyMap<string, ReadonlySet<number>>;
  showOther: boolean;
  otherText: string;
}

export interface AnswerDraft {
  read(): DraftValue | undefined;
  write(value: DraftValue): void;
}

export interface AnswerDrafts {
  /** The same draft for the same request, for as long as the request is open. */
  of(requestId: string): AnswerDraft;
  /** Forgets every request that is not in `open`. */
  keep(open: ReadonlySet<string>): void;
}

export function createAnswerDrafts(): AnswerDrafts {
  const drafts = new Map<string, AnswerDraft>();
  return {
    of(requestId) {
      const known = drafts.get(requestId);
      if (known) return known;
      let value: DraftValue | undefined;
      const draft: AnswerDraft = {
        read: () => value,
        write(next) {
          value = next;
        },
      };
      drafts.set(requestId, draft);
      return draft;
    },
    keep(open) {
      for (const requestId of drafts.keys()) if (!open.has(requestId)) drafts.delete(requestId);
    },
  };
}
