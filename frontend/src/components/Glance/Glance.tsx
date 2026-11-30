/**
 * The At a glance view: every chat with a process in this app in five columns (`state/glance.ts` builds
 * them), each card with its group, title, when it entered its state and one derived line. Open
 * selects the chat and Stop stops its running turn, the way Agents › Running work does; a card
 * live elsewhere has no action. Every card's text is a text node.
 */
import { type ReactElement, type ReactNode, useId } from "react";
import type { Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import {
  GLANCE_COLUMNS,
  type GlanceColumn,
  type Glance as GlanceData,
  glanceGroups,
} from "../../state/glance";
import { timeLabel } from "../../state/rows";
import "./Glance.css";

const COLUMN_NAME: Record<GlanceColumn, Key> = {
  needs: "glance.column.needs",
  working: "glance.column.working",
  failed: "glance.column.failed",
  done: "glance.column.done",
  idle: "glance.column.idle",
};

/** Module-level so the ref keeps one identity: React calls it when the heading mounts (entering
 * the view), not on every render. */
function focusOnMount(element: HTMLHeadingElement | null): void {
  element?.focus();
}

export interface GlanceProps {
  glance: GlanceData;
  nowMs: number;
  onOpen: (sessionId: string) => void;
  onStop: (sessionId: string) => void;
  renderBack?: (onBack: () => void) => ReactNode;
  onBack?: () => void;
}

export function Glance({
  glance,
  nowMs,
  onOpen,
  onStop,
  renderBack,
  onBack,
}: GlanceProps): ReactElement {
  const id = useId();
  const empty = GLANCE_COLUMNS.every((column) => glance[column].length === 0);
  return (
    <section className="glance glance-page" aria-labelledby={`${id}-title`}>
      {renderBack && onBack ? renderBack(onBack) : null}
      <header className="page-head">
        <h1 className="page-title" id={`${id}-title`} tabIndex={-1} ref={focusOnMount}>
          {t("glance.title")}
        </h1>
        <p className="page-intro">{t("glance.lead")}</p>
      </header>
      {empty ? <p role="status">{t("glance.empty")}</p> : null}
      <div className="glance-columns">
        {GLANCE_COLUMNS.map((column) => {
          const name = t(COLUMN_NAME[column]);
          const cards = glance[column];
          const headingId = `${id}-${column}`;
          return (
            <section
              key={column}
              className="glance-column"
              data-column={column}
              aria-labelledby={headingId}
            >
              <h2
                id={headingId}
                aria-label={tf("glance.column_label", { column: name, count: cards.length })}
              >
                {name}
                <span className="glance-count" aria-hidden="true">
                  {cards.length}
                </span>
              </h2>
              {cards.length === 0 ? (
                <p className="glance-empty">{t("glance.column_empty")}</p>
              ) : (
                glanceGroups(cards).map((group, index) => (
                  <div key={group.key} className="glance-group">
                    <h3 className="glance-group-name" id={`${headingId}-${index}`}>
                      {group.label}
                    </h3>
                    <ul aria-labelledby={`${headingId}-${index}`}>
                      {group.cards.map((card) => {
                        const since = card.since ? timeLabel(card.since, nowMs) : "";
                        return (
                          <li key={card.sessionId} className="glance-card">
                            <p className="glance-card-title">{card.title}</p>
                            {card.elsewhere || since ? (
                              <p className="glance-card-meta">
                                {card.elsewhere ? (
                                  <span className="chip dim">{t("glance.elsewhere")}</span>
                                ) : null}
                                {since ? <span>{tf("glance.since", { time: since })}</span> : null}
                              </p>
                            ) : null}
                            {card.line ? <p className="glance-card-line">{card.line}</p> : null}
                            {card.elsewhere ? null : (
                              <div className="glance-card-actions">
                                <button
                                  type="button"
                                  className="btn alt sm"
                                  aria-label={tf("glance.open_label", { title: card.title })}
                                  onClick={() => onOpen(card.sessionId)}
                                >
                                  {t("glance.open")}
                                </button>
                                {card.stoppable ? (
                                  <button
                                    type="button"
                                    className="btn alt sm"
                                    aria-label={tf("glance.stop_label", { title: card.title })}
                                    onClick={() => onStop(card.sessionId)}
                                  >
                                    {t("glance.stop")}
                                  </button>
                                ) : null}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}
