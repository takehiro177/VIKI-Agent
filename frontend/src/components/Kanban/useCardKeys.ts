import { useEffect, useRef, useState } from "react";
import { reviewKey } from "./cardChecks";
import { type CardRead, handoffKeyText } from "./kanbanBody";
import type { KanbanCard } from "./kanbanCards";

/** The board and Bot Home use the same current handoff, even if its newest line repeats.
 * An older digest that arrives late can only match its own exact text. */
export function useCardKeys(
  cards: readonly KanbanCard[],
  bodies: ReadonlyMap<string, CardRead> | undefined,
  startTexts?: ReadonlySet<string>,
) {
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(new Map());
  const pending = useRef(new Set<string>());
  const texts = new Set(startTexts);
  const review = new Map<string, string>();
  for (const card of cards) {
    if (card.status !== "review") continue;
    const read = bodies?.get(card.ref);
    const text = read ? handoffKeyText(read.source) : null;
    if (text === null) continue;
    texts.add(text);
    const key = keys.get(text);
    if (key !== undefined) review.set(card.ref, key);
  }
  useEffect(() => {
    for (const text of texts) {
      if (keys.has(text) || pending.current.has(text)) continue;
      pending.current.add(text);
      void reviewKey(text).then(
        (key) => {
          pending.current.delete(text);
          setKeys((prev) => new Map(prev).set(text, key));
        },
        () => pending.current.delete(text),
      );
    }
  });
  return { review, keys };
}
