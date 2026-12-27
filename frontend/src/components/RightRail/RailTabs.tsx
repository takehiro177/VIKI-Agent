/**
 * The right sidebar's tablist and its panels. Every panel stays mounted (only `hidden`
 * changes) so a tab's own state survives a switch.
 */
import { type KeyboardEvent, type ReactElement, type ReactNode, useRef } from "react";
import { Icon } from "../Icon/Icon";
import "./RailTabs.css";

const tabIcons = {
  home: "home",
  work: "gitBranch",
  overview: "dashboard",
  connectors: "plug",
  files: "document",
} as const;

export type RailTabId = "home" | "work" | "overview" | "connectors" | "files";

export const RAIL_TABS: readonly { id: RailTabId; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "work", label: "Work" },
  { id: "overview", label: "Overview" },
  { id: "connectors", label: "Connectors" },
  { id: "files", label: "Files" },
];

export interface RailTabsProps {
  /** Prefix for the tab and panel ids, so two rails on one page never share an id. */
  id: string;
  selected: RailTabId;
  onSelect: (tab: RailTabId) => void;
  home: ReactNode;
  work: ReactNode;
  overview: ReactNode;
  connectors: ReactNode;
  files: ReactNode;
  marks?: Partial<Record<RailTabId, ReactNode>>;
}

export function RailTabs({
  id,
  selected,
  onSelect,
  home,
  work,
  overview,
  connectors,
  files,
  marks,
}: RailTabsProps): ReactElement {
  const refs = useRef<Partial<Record<RailTabId, HTMLButtonElement | null>>>({});
  const panels: Record<RailTabId, ReactNode> = { home, work, overview, connectors, files };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const last = RAIL_TABS.length - 1;
    let next: number;
    if (event.key === "ArrowRight") next = index === last ? 0 : index + 1;
    else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else return;
    event.preventDefault();
    const tab = RAIL_TABS[next]?.id;
    if (!tab) return;
    onSelect(tab);
    refs.current[tab]?.focus();
  };

  return (
    <div className="right-rail-workspace">
      <div role="tablist" aria-label="Right sidebar" className="rail-tabs">
        {RAIL_TABS.map(({ id: tab, label }, index) => (
          <button
            key={tab}
            ref={(el) => {
              refs.current[tab] = el;
            }}
            type="button"
            role="tab"
            className="btn txt sm rail-tab"
            id={`${id}-tab-${tab}`}
            aria-controls={`${id}-panel-${tab}`}
            aria-selected={tab === selected}
            tabIndex={tab === selected ? 0 : -1}
            data-tab={tab}
            title={label}
            aria-label={label}
            aria-describedby={marks?.[tab] ? `${id}-mark-${tab}` : undefined}
            onClick={() => onSelect(tab)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            <span className="rail-tab-label">{label}</span>
            <Icon name={tabIcons[tab]} size={16} />
            {marks?.[tab] ? (
              <span className="rail-tab-mark" id={`${id}-mark-${tab}`}>
                {marks[tab]}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {RAIL_TABS.map(({ id: tab }) => (
        <section
          key={tab}
          className="right-rail-panel"
          role="tabpanel"
          id={`${id}-panel-${tab}`}
          aria-labelledby={`${id}-tab-${tab}`}
          data-tab={tab}
          hidden={tab !== selected}
        >
          {panels[tab]}
        </section>
      ))}
    </div>
  );
}
