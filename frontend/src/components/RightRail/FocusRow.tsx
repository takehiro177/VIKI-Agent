/**
 * Where the keyboard focus goes when a row of the right sidebar leaves with focus inside it: its
 * request was answered, its run ended, its lesson was decided. Without this the browser drops focus
 * to the page and the user walks back from the top of the window.
 */
import {
  type ComponentProps,
  type ReactElement,
  type RefObject,
  useLayoutEffect,
  useRef,
} from "react";

const FOCUSABLE = "button, a[href], input, select, textarea, [tabindex]";
/** Controls that act at one key press. A key already on its way down when a row left would press
 * the one that took its focus, on a row the user was not looking at. */
const ACTS = ".request-actions, .bot-home-lesson-actions, .run-mark";

/** Whether `element` could take focus now: not disabled, hidden or inert, by itself or through
 * something it sits in. */
function usable(element: HTMLElement): boolean {
  if (element.matches(":disabled")) return false;
  if (element.closest('[hidden], [inert], [aria-disabled="true"]')) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

/** `ancestors` is what the row sat in, nearest first, read while it was still attached. Of those
 * still in the page, the nearest that takes focus itself (a list given a `tabindex`) wins, else its
 * first usable control that does not act at once. A no-op when focus has gone somewhere of its own
 * accord, or when nothing is left to take it (never throws). */
function handOff(ancestors: readonly HTMLElement[]): void {
  const active = document.activeElement;
  if (active !== null && active !== document.body) return;
  for (const ancestor of ancestors) {
    if (!ancestor.isConnected) continue;
    const candidates = [
      ...(ancestor.matches(FOCUSABLE) ? [ancestor] : []),
      ...ancestor.querySelectorAll<HTMLElement>(FOCUSABLE),
    ];
    for (const candidate of candidates) {
      if (candidate.closest(ACTS) !== null || !usable(candidate)) continue;
      candidate.focus();
      if (document.activeElement === candidate) return;
    }
  }
}

/** Hands focus on when the component leaves the page with focus inside `ref`. */
export function useFocusHandOff(ref: RefObject<HTMLElement | null>): void {
  // A layout effect, not a passive one: its cleanup must run in the same synchronous mutation
  // that detaches this node, while `document.activeElement` can still be read as inside it. A
  // passive effect's cleanup is deferred past that point, too late to tell. Where focus goes is
  // decided only after that mutation: the same one can take the list, or the row, with it.
  useLayoutEffect(() => {
    const root = ref.current;
    return () => {
      if (!root?.contains(document.activeElement)) return;
      const ancestors: HTMLElement[] = [];
      for (let node = root.parentElement; node !== null; node = node.parentElement) {
        ancestors.push(node);
      }
      queueMicrotask(() => handOff(ancestors));
    };
  }, [ref]);
}

/** A `div` that hands focus on when it leaves. */
export function FocusRow(props: ComponentProps<"div">): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useFocusHandOff(ref);
  return <div {...props} ref={ref} />;
}
