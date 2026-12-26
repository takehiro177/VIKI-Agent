import type { CardNeed } from "../../state/waitingRows";
import type { CardRunView, KanbanCard, NeedsYouSet } from "./kanbanCards";

/** `needsYouSet`'s cards with why each one needs the user, since when, and the chat its newest
 * run worked in, for Live now. A card shows once. `waitingSince` is the read's per-card time, in
 * seconds; `starts` are the cards that wait for their first Start. */
export function cardNeeds(
  set: NeedsYouSet,
  runs: ReadonlyMap<string, CardRunView>,
  waitingSince: ReadonlyMap<string, number>,
  starts: readonly KanbanCard[],
): CardNeed[] {
  const needs = new Map<string, CardNeed>();
  const add = (card: KanbanCard, why: CardNeed["why"], atMs: number) => {
    if (needs.has(card.ref)) return;
    const sessionId = runs.get(card.ref)?.run.session_id;
    needs.set(card.ref, {
      ref: card.ref,
      title: card.title,
      why,
      ...(Number.isFinite(atMs) ? { since: new Date(atMs).toISOString() } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
  };
  for (const card of set.cards) {
    const at = waitingSince.get(card.ref);
    add(card, card.status === "review" ? "review" : "blocked", at === undefined ? NaN : at * 1000);
  }
  // Before the stopped ones, as Kanban lists them: a card can wait for Start after a run ended.
  for (const card of starts) add(card, "start", NaN);
  for (const card of set.stopped) {
    add(card, "stopped", Date.parse(runs.get(card.ref)?.run.ended_at ?? ""));
  }
  for (const card of set.asking) add(card, "asking", NaN);
  return [...needs.values()];
}
