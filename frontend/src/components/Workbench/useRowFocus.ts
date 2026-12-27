import { type FocusEvent, type RefObject, useEffect, useRef } from "react";

/** The row button a view or a confirm was opened from. */
export type RowAction = { id: string; action: string };

/**
 * Where focus goes in a list of rows whose buttons carry `data-<kind>` (the row's id) and
 * `data-action`, when a view or a confirm closes and when a re-read takes the focused button away.
 * `fallback` takes focus when no row is left.
 */
export function useRowFocus(
  kind: "check" | "preview",
  rows: unknown,
  fallback: RefObject<HTMLElement | null>,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** The row button that last had focus in the list, and where its row stood. */
  const lastFocus = useRef<{ button: HTMLButtonElement; id: string; index: number } | null>(null);
  /** The row button to focus once a view or a confirm closes. */
  const returnTo = useRef<RowAction | null>(null);

  /** Focuses that row button, or the row's first enabled one when it is missing or disabled.
   * A row another window took away leaves `fallback`. */
  function focusAction(target: RowAction | null) {
    if (target === null) return;
    const row = [
      ...(rootRef.current?.querySelectorAll<HTMLButtonElement>(`button[data-${kind}]`) ?? []),
    ].filter((button) => button.dataset[kind] === target.id);
    const wanted =
      row.find((button) => button.dataset.action === target.action && !button.disabled) ??
      row.find((button) => !button.disabled);
    (wanted ?? fallback.current)?.focus();
  }

  function giveBack() {
    focusAction(returnTo.current);
    returnTo.current = null;
  }

  function noteFocus(event: FocusEvent<HTMLUListElement>) {
    const button = event.target;
    if (!(button instanceof HTMLButtonElement)) return;
    const id = button.dataset[kind];
    const item = button.closest("li");
    if (id === undefined || item === null) return;
    lastFocus.current = { button, id, index: [...event.currentTarget.children].indexOf(item) };
  }

  // A re-read can remove or disable the button that had focus (a deleted row, a Cancel or Stop
  // that goes when its run ends), which drops focus to the page. A focus the user moved is left
  // alone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs once per list change.
  useEffect(() => {
    const last = lastFocus.current;
    const active = document.activeElement;
    if (last === null) return;
    if (active !== null && active !== document.body && active !== last.button) return;
    if (last.button.isConnected && !last.button.disabled) return;
    const items = [...(listRef.current?.children ?? [])];
    const item =
      items.find(
        (entry) => entry.querySelector<HTMLElement>(`[data-${kind}]`)?.dataset[kind] === last.id,
      ) ?? items[Math.min(last.index, items.length - 1)];
    (
      item?.querySelector<HTMLElement>(`button[data-${kind}]:not(:disabled)`) ?? fallback.current
    )?.focus();
  }, [rows]);

  return { rootRef, listRef, returnTo, focusAction, giveBack, noteFocus };
}
