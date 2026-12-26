/**
 * Holds the open cards of the Decision page for a moment after they change. An answer opens the
 * next entry in the same place, so the button under the pointer or the key on its way down would
 * otherwise answer a request nobody has read. Unlike the right rail's `useAnswerHold` this holds
 * keys too, and does not watch for scrolling.
 */
import { type KeyboardEvent, type MouseEvent, useLayoutEffect, useRef } from "react";

export const OPEN_HOLD_MS = 500;

/** Keys that move away or move on and answer nothing. */
const FREE_KEYS = new Set(["Tab", "Escape", "j", "k"]);

/** For the element that wraps the cards. */
export interface OpenHold {
  onMouseDownCapture(event: MouseEvent): void;
  onClickCapture(event: MouseEvent): void;
  onKeyDownCapture(event: KeyboardEvent): void;
}

function drop(event: MouseEvent | KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

export function useOpenHold(identity: string): OpenHold {
  const until = useRef(0);
  // The press now in progress began while held, so the click that completes it is held too.
  const pressHeld = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new identity is what starts a hold
  useLayoutEffect(() => {
    until.current = performance.now() + OPEN_HOLD_MS;
  }, [identity]);
  const holding = () => performance.now() < until.current;

  // A later click of a multi-click on a button; on text it stays a selection.
  const again = (event: MouseEvent) =>
    event.detail > 1 && (event.target as Element).closest("button") !== null;

  return {
    onMouseDownCapture(event) {
      pressHeld.current = holding();
      if (pressHeld.current || again(event)) drop(event);
    },
    onClickCapture(event) {
      // `detail` is 0 for a key's click and for a shortcut's, which no earlier press can hold.
      if (holding() || again(event) || (event.detail > 0 && pressHeld.current)) drop(event);
    },
    onKeyDownCapture(event) {
      const { key } = event;
      // Typed text answers nothing until Enter sends it.
      if (key !== "Enter" && (event.target as Element).closest("input, textarea")) return;
      const repeated = event.repeat && (key === "Enter" || key === " ");
      if (repeated || (holding() && !FREE_KEYS.has(key))) drop(event);
    },
  };
}
