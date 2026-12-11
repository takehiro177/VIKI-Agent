/**
 * Offenders the layout audit (audit.ts) may report in a named scene, each with its reason.
 *
 * An entry matches an offender exactly on `scene`, `check` and `element`, where `element` is the
 * name audit.ts builds (`[data-region=R] ` of the nearest region, tag, `#id`, first two classes).
 * Every entry must match an offender in its scene's run, so a fixed element leaves a stale entry
 * that fails the run: the list only shrinks. An entry may also carry `max`, the largest `size` (in
 * viewport pixels, the measure some rules give an offender) that it excuses: a bigger offender of
 * the same check and element is unexpected, so a known fault cannot grow unseen.
 *
 * The audit's rules: page-overflow (the document still scrolls when pushed to its end),
 * zero-size (content under 1 px wide or high), clipped (content cut by a hidden/clip ancestor with
 * no ellipsis engaging, or a control lying wholly outside one), control-outside (a control off the
 * window or across its scroller's sides), second-scrollbar (a scroller inside a scroller on the
 * same axis), sideways-scroll (a box that scrolls on x although no style rule asks for it).
 * The last four rules skip elements that are not rendered, are `[inert]`, or sit in an absolutely
 * positioned box clipped to nothing (`.sr-only`). Rectangles are in viewport pixels; an element's
 * own pixels are scaled by `rect.width / offsetWidth` first, so root `zoom` does not shift an edge.
 */
import type { CheckId, Offender } from "./audit";

export interface AllowEntry {
  scene: string;
  check: CheckId;
  element: string;
  reason: string;
  /** The largest `Offender.size` this entry excuses; no `max` excuses any size. */
  max?: number;
}

export const ALLOWLIST: readonly AllowEntry[] = [
  {
    scene: "chat-narrow",
    check: "sideways-scroll",
    element: "[data-region=conversation] div.conversation-scroll",
    // max 60: the 26 px measured, plus room for font differences between Windows and Linux, and
    // far below the hundreds of pixels a lost wrapping rule produces.
    max: 60,
    reason:
      "A reply's 12-column table is wider than the 400 px column, so the whole conversation pane scrolls sideways (26 px). To fix in the app, not here: a wide reply table gets its own sideways scroller, as fenced code has.",
  },
];

/**
 * Compares one scene's offenders with that scene's entries. `stale` names the entries that match
 * no offender of their check and element (delete them); `unexpected` names the offenders no entry
 * excuses, including one that grew past its entry's `max`.
 */
export function judgeScene(
  entries: readonly AllowEntry[],
  offenders: readonly Offender[],
): { stale: string[]; unexpected: string[] } {
  const same = (entry: AllowEntry, offender: Offender): boolean =>
    entry.check === offender.check && entry.element === offender.element;
  const excuses = (entry: AllowEntry, offender: Offender): boolean =>
    same(entry, offender) &&
    (entry.max === undefined || (offender.size !== undefined && offender.size <= entry.max));
  const stale = entries
    .filter((entry) => !offenders.some((offender) => same(entry, offender)))
    .map((entry) => `${entry.check} ${entry.element}`);
  const unexpected = offenders
    .filter((offender) => !entries.some((entry) => excuses(entry, offender)))
    .map((offender) => {
      const bound = entries.find((entry) => same(entry, offender))?.max;
      const grown =
        bound === undefined
          ? ""
          : ` (grew from at most ${bound} to ${offender.size === undefined ? "no size" : Math.round(offender.size)})`;
      return `${offender.check} ${offender.element}: ${offender.detail}${grown}`;
    });
  return { stale, unexpected };
}
