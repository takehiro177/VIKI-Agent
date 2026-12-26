/** The keys of the menus above the message box (`/` and `@`). The menu reads them from a `window`
 * listener in the CAPTURE phase, ahead of Composer's own handler, and ends only the keys it takes;
 * SlashMenu.tsx's docstring says why. */
import { type RefObject, useEffect } from "react";
import { isComposingKeydown } from "./ime";

/** True when something outside the composer holds focus, in which case none of these keys are
 * this menu's to take. The menu's open state is derived from the composer's TEXT alone, so a
 * half-typed `/wr` left in the box keeps it mounted while the user opens the search palette or
 * a close confirmation on top of it — and a capture-phase stopPropagation() at `window` would
 * then swallow that surface's Escape, arrows and Enter outright.
 *
 * Every such surface takes focus when it opens, or is opened by a click that does, so focus is
 * the honest test. `document.body` (and null) counts as the composer's: clicking the app's own
 * non-focusable chrome blurs there while the menu is legitimately still up, and no overlay in
 * this app leaves focus there — that is also the case the frozen accept test fires from, which
 * dispatches on a bare `window` with nothing focused. Only this menu and its message textarea
 * own command keys; other controls nested in `.composer-wrap` keep their own keyboard input. */
function focusIsElsewhere(menu: HTMLDivElement | null): boolean {
  const focused = document.activeElement;
  const message = menu?.closest(".composer-wrap")?.querySelector("textarea.composer-box");
  return (
    focused !== null && focused !== document.body && focused !== message && !menu?.contains(focused)
  );
}

export function useMenuKeys({
  menuRef,
  onMove,
  onPick,
  onClose,
  tabPicks = false,
  holdEnter = false,
}: {
  menuRef: RefObject<HTMLDivElement | null>;
  onMove: (step: 1 | -1) => void;
  /** Picks the highlighted row; absent without one, and Enter is then the composer's. */
  onPick: (() => void) | undefined;
  onClose: () => void;
  tabPicks?: boolean;
  /** Take Enter with no highlighted row too, while the rows are still being read. */
  holdEnter?: boolean;
}): void {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (document.querySelector('[aria-modal="true"]')) return;
      // The IME's own Enter (closing a candidate window) is never this menu's to read — leave it
      // unconsumed for Composer, which already knows to ignore it too.
      if (isComposingKeydown(event)) return;
      if (focusIsElsewhere(menuRef.current)) return;
      // Shift+Enter is the user writing a newline, not picking a row, and Shift+Tab moves focus.
      const picks = !event.shiftKey && (event.key === "Enter" || (tabPicks && event.key === "Tab"));
      if (event.key === "ArrowDown") onMove(1);
      else if (event.key === "ArrowUp") onMove(-1);
      else if (picks) {
        // No highlighted row (nothing matched): this key isn't the menu's to take — leave it for
        // Composer to send the user's text exactly as typed.
        if (!onPick && !holdEnter) return;
        onPick?.();
      } else if (event.key === "Escape") onClose();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
    // CAPTURE phase: runs before Composer's own React keydown handler in the event order.
    // stopPropagation() on a key this menu consumes then keeps it from ever reaching Composer,
    // rather than relying on Composer to recognise the menu is open and step aside on its own.
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [menuRef, onMove, onPick, onClose, tabPicks, holdEnter]);
}
