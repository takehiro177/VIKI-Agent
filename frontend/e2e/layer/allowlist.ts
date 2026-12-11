/**
 * Offenders the layout audit (audit.ts) may report in a named scene, each with its reason.
 *
 * An entry matches an offender exactly on `scene`, `check` and `element`, where `element` is the
 * name audit.ts builds (`[data-region=R] ` of the nearest region, tag, `#id`, first two classes).
 * Every entry must match an offender in its scene's run, so a fixed element leaves a stale entry
 * that fails the run: the list only shrinks.
 *
 * The audit's rules: page-overflow (the document still scrolls when pushed to its end),
 * zero-size (content under 1 px wide or high), clipped (content cut by a hidden/clip ancestor with
 * no ellipsis engaging, or a control lying wholly outside one), control-outside (a control off the
 * window or across its scroller's sides), second-scrollbar (a scroller inside a scroller on the
 * same axis).
 * The last four rules skip elements that are not rendered, are `[inert]`, or sit in an absolutely
 * positioned box clipped to nothing (`.sr-only`). Rectangles are in viewport pixels; an element's
 * own pixels are scaled by `rect.width / offsetWidth` first, so root `zoom` does not shift an edge.
 */
import type { CheckId } from "./audit";

export interface AllowEntry {
  scene: string;
  check: CheckId;
  element: string;
  reason: string;
}

export const ALLOWLIST: readonly AllowEntry[] = [];
