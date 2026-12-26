/**
 * The Decision page: two tabs, what waits for the user (DecisionQueue.tsx) and how VIKI decides
 * (the settings the caller draws). Both panels stay mounted once drawn, so a half-made choice and
 * an open settings row survive a tab change; the settings are first drawn when their tab opens.
 * A link into the page opens the settings tab, a visit without one opens what waits.
 */
import { type ReactElement, type ReactNode, useId, useRef, useState } from "react";
import { t } from "../../i18n/t";
import { DecisionQueue, type DecisionQueueProps } from "./DecisionQueue";
import "./DecisionPage.css";

export interface DecisionPageProps extends Omit<DecisionQueueProps, "focusSerial"> {
  /** How many things need the user, the window's one count. */
  attention: number;
  onOpenApprovals(): void;
  /** The settings tab's content, first drawn when that tab is first opened. */
  settings(): ReactNode;
  /** Where a link into the page leads: a row of the settings tab, or null for what waits. Each
   * new `serial` is a new visit. */
  target: { row: string | null; serial: number };
}

const TABS = ["waiting", "settings"] as const;
type Tab = (typeof TABS)[number];

const tabFor = (row: string | null): Tab => (row ? "settings" : "waiting");

export function DecisionPage({
  attention,
  onOpenApprovals,
  settings,
  target,
  ...queue
}: DecisionPageProps): ReactElement {
  const id = useId();
  const [tab, setTab] = useState<Tab>(() => tabFor(target.row));
  const [visit, setVisit] = useState(target.serial);
  const [drawn, setDrawn] = useState(false);
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  // Set while rendering, so the panel is shown before the queue's effect focuses it.
  if (visit !== target.serial) {
    setVisit(target.serial);
    setTab(tabFor(target.row));
  }
  if (tab === "settings" && !drawn) setDrawn(true);

  function step(from: Tab, key: string): Tab | undefined {
    const at = TABS.indexOf(from);
    if (key === "ArrowRight") return TABS[(at + 1) % TABS.length];
    if (key === "ArrowLeft") return TABS[(at + TABS.length - 1) % TABS.length];
    if (key === "Home") return TABS[0];
    if (key === "End") return TABS[TABS.length - 1];
    return undefined;
  }

  return (
    <div className="dpage">
      <header className="page-head">
        <h1 className="page-title" tabIndex={-1}>
          {t("decision_queue.title")}
        </h1>
      </header>
      <div className="dpage-bar">
        <div className="page-tabs" role="tablist" aria-label={t("decision_queue.title")}>
          {TABS.map((name) => (
            <button
              key={name}
              ref={(node) => {
                buttons.current[name] = node;
              }}
              type="button"
              role="tab"
              id={`${id}-${name}`}
              aria-controls={`${id}-${name}-panel`}
              aria-selected={tab === name}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => setTab(name)}
              onKeyDown={(event) => {
                const next = step(name, event.key);
                if (!next) return;
                event.preventDefault();
                setTab(next);
                buttons.current[next]?.focus();
              }}
            >
              {t(`decision_queue.tab.${name}`)}
              {name === "waiting" && attention > 0 ? (
                <span className="attention-count">{attention}</span>
              ) : null}
            </button>
          ))}
        </div>
        {tab === "waiting" ? (
          <button type="button" className="btn txt sm" onClick={onOpenApprovals}>
            {t("decision_queue.approvals")}
          </button>
        ) : null}
      </div>
      <div
        role="tabpanel"
        id={`${id}-waiting-panel`}
        aria-labelledby={`${id}-waiting`}
        hidden={tab !== "waiting"}
      >
        <DecisionQueue {...queue} focusSerial={target.row === null ? target.serial : null} />
      </div>
      <div
        role="tabpanel"
        id={`${id}-settings-panel`}
        aria-labelledby={`${id}-settings`}
        hidden={tab !== "settings"}
      >
        {drawn ? settings() : null}
      </div>
    </div>
  );
}
