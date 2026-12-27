import { useLayoutEffect, useRef } from "react";
import { rootScale } from "../Shell/useLayoutMode";

interface Position {
  lane: string;
  left: number;
  top: number;
}

/** Compare card positions within Kanban so scrolling and resizing alone do not
 * animate the cards. A new vault owns a fresh set of positions. */
export function useCardMotion(workspace: string, items: unknown) {
  const host = useRef<HTMLDivElement>(null);
  const prior = useRef<{ workspace: string; positions: Map<string, Position> } | null>(null);
  useLayoutEffect(() => {
    const container = host.current;
    if (!container || !items) {
      prior.current = null;
      return;
    }
    const previous = prior.current?.workspace === workspace ? prior.current.positions : null;
    const origin = container.getBoundingClientRect();
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // The root zoom is already in the measured places and is applied to a transform again.
    const scale = rootScale();
    const next = new Map<string, Position>();
    for (const card of container.querySelectorAll<HTMLElement>("[data-card][data-lane]")) {
      const { card: ref, lane } = card.dataset;
      if (!ref || !lane) continue;
      const rect = card.getBoundingClientRect();
      const left = rect.left - origin.left;
      const top = rect.top - origin.top;
      next.set(ref, { lane, left, top });
      const from = previous?.get(ref);
      if (!from || from.lane === lane || reduced || !card.animate) continue;
      card.animate(
        [
          {
            transform: `translate(${(from.left - left) / scale}px, ${(from.top - top) / scale}px)`,
            zIndex: 1,
          },
          { transform: "translate(0, 0)", zIndex: 1 },
        ],
        { duration: 300, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
    prior.current = { workspace, positions: next };
  }, [items, workspace]);
  return host;
}
