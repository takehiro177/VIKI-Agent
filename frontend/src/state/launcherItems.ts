/**
 * What the launcher lists and what its buttons do, shared with the Decision page. The launcher
 * owns the reads: App's DecisionLauncher sets this after each one, and the page listens to it here,
 * so both show one list from one read, and a read redraws the page's list and not the whole window.
 */
import type {
  FeedbackReason,
  FeedbackValue,
  ItemAction,
  ItemView,
} from "../clients/decisionLoop/types";

export interface LauncherItems {
  /** The items in the launcher's order; null until a read lands, and after one that failed. */
  items: readonly ItemView[] | null;
  /** Why the last read or feedback failed (`DecisionLoopApiError.code`), or null. */
  error: string | null;
  /** The `startKey`s of the actions whose request is still on its way, pressed here or there. */
  pending: ReadonlySet<string>;
  /** One of an item's buttons. */
  act(action: ItemAction, item: ItemView): void;
  /** Answers whether the server saved it. */
  feedback(item: ItemView, value: FeedbackValue, reason?: FeedbackReason): Promise<boolean>;
  /** Counts these items (by `item_key`) as seen. */
  shown(keys: string[]): void;
  retry(): void;
}

/** Why a press in the launcher or on one of its items did nothing. */
export interface LauncherNotice {
  text: string;
  /** The item whose button it was; null for the panel's own controls. */
  itemKey: string | null;
}

export interface LauncherItemsStore {
  get(): LauncherItems | null;
  set(next: LauncherItems | null): void;
  subscribe(listener: () => void): () => void;
}

export function createLauncherItems(): LauncherItemsStore {
  let now: LauncherItems | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set(next) {
      now = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
