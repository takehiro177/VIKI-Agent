/** The handovers of a reply that stand in a row: one is its card alone, more stand under one count.
 * Three cards show; the rest wait behind Show more, except those that need the user, failed or hit a
 * usage limit. A card once shown stays shown, so a change of state never takes one away from under
 * the pointer or the focus. */
import { type ReactElement, useId, useState } from "react";
import { t, tf } from "../../i18n/t";
import { AgentIcon } from "../AgentMark/AgentMark";
import { HandoverCard, type HandoverCardProps } from "./HandoverCard";
import type { HandoverState } from "./words";
import "./Handover.css";

export interface HandoverGroupProps {
  items: readonly (HandoverCardProps & { id: string })[];
}

const SHOWN = 3;
const LOGOS = 5;
const ATTENTION: ReadonlySet<HandoverState> = new Set(["needs", "failed", "limit"]);

function counts(items: HandoverGroupProps["items"]): string {
  const of = (...states: HandoverState[]) =>
    items.filter((item) => states.includes(item.state)).length;
  const needs = of("needs");
  return (
    [
      [needs, needs === 1 ? "handover.count.needs.one" : "handover.count.needs.many"],
      [of("starting", "working"), "handover.count.working"],
      [of("finished"), "handover.count.finished"],
      [of("failed"), "handover.count.failed"],
      [of("limit"), "handover.count.limit"],
      [of("stopped", "interrupted"), "handover.count.stopped"],
      [of("refused"), "handover.count.refused"],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, key]) => tf(key, { count }))
    .join(" · ");
}

export function HandoverGroup({ items }: HandoverGroupProps): ReactElement {
  const [all, setAll] = useState(false);
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  const listId = useId();
  const shown = items.filter(
    (item, index) => all || index < SHOWN || ATTENTION.has(item.state) || kept.has(item.id),
  );
  if (!all && shown.some((item) => !kept.has(item.id))) {
    setKept(new Set([...kept, ...shown.map((item) => item.id)]));
  }
  const several = items.length > 1;
  const title = tf("handover.group.title", { count: items.length });
  const folds = items.some((item, index) => index >= SHOWN && !ATTENTION.has(item.state));

  function toggle(): void {
    if (all) setKept(new Set());
    setAll(!all);
  }

  // The list keeps its place in the tree, so a card stays unfolded when a second one joins it.
  return (
    <div {...(several ? { className: "handover-group", role: "group", "aria-label": title } : {})}>
      {several ? (
        <div className="handover-group-head">
          <span className="handover-logos" aria-hidden="true">
            {items.slice(0, LOGOS).map((item) => (
              <span key={item.id}>
                <AgentIcon agent={item.to} size={16} />
              </span>
            ))}
          </span>
          <strong>{title}</strong>
          <span className="handover-counts">{counts(items)}</span>
        </div>
      ) : null}
      <div className="handover-list" id={listId}>
        {shown.map(({ id, ...card }) => (
          <HandoverCard key={id} {...card} />
        ))}
      </div>
      {folds && (all || shown.length < items.length) ? (
        <button
          type="button"
          className="btn txt sm handover-fold"
          aria-expanded={all}
          aria-controls={listId}
          onClick={toggle}
        >
          {all ? t("handover.group.less") : t("vault.action.show_more")}
        </button>
      ) : null}
    </div>
  );
}
