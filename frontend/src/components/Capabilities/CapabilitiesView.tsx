import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { InventoryApi } from "../../clients/conversations/inventoryApi";
import type { NativeAssetsApi } from "../../clients/profiles/nativeAssetsApi";
import type { ToolsInventoryChat } from "../Profiles/ToolsInventory";
import { InventoryCapabilities } from "./InventoryCapabilities";
import { NativeCapabilities } from "./NativeCapabilities";
import "./CapabilitiesView.css";

const TABS = ["Skills", "Subagents", "Tools", "Plugins"] as const;
type Tab = (typeof TABS)[number];

export interface CapabilitiesViewProps {
  nativeApi?: NativeAssetsApi;
  inventoryApi?: InventoryApi;
  chats: readonly ToolsInventoryChat[];
  onManageNative?(): void;
  native?: ReactNode;
  nativeVisit?: number;
}

export function CapabilitiesView(props: CapabilitiesViewProps) {
  const id = useId();
  const [tab, setTab] = useState<Tab>(props.nativeVisit ? "Subagents" : "Skills");
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    if (props.nativeVisit) setTab("Subagents");
  }, [props.nativeVisit]);

  return (
    <section className="capabilities-view" aria-label="Capabilities">
      <span className="capabilities-eyebrow">VIKI AGENT · CAPABILITIES</span>
      <header className="page-head">
        <h1 className="page-title">Shape what comes next.</h1>
        <p className="page-intro">Explore your tools for your next session.</p>
      </header>
      <div className="capabilities-tabs" role="tablist" aria-label="Capability categories">
        {TABS.map((name, index) => (
          <button
            key={name}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="tab"
            id={`${id}-${name}`}
            aria-controls={`${id}-${name}-panel`}
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            onClick={() => setTab(name)}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
              else if (event.key === "ArrowLeft") next = (index + TABS.length - 1) % TABS.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = TABS.length - 1;
              else return;
              event.preventDefault();
              setTab(TABS[next] as Tab);
              buttons.current[next]?.focus();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {tab === "Subagents" && props.onManageNative ? (
        <button type="button" className="btn txt sm" onClick={props.onManageNative}>
          Browse Skills
        </button>
      ) : null}
      <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}`}>
        {tab === "Skills" ? (
          props.nativeApi ? (
            <NativeCapabilities api={props.nativeApi} onManage={props.onManageNative} />
          ) : (
            <p>Native skill discovery is unavailable in this environment.</p>
          )
        ) : tab === "Subagents" ? (
          (props.native ?? <p>Native subagent discovery is unavailable in this environment.</p>)
        ) : props.inventoryApi ? (
          <InventoryCapabilities
            key={tab}
            api={props.inventoryApi}
            chats={props.chats}
            category={tab === "Tools" ? "tools" : "plugins"}
          />
        ) : (
          <p>Session inventory is unavailable in this environment.</p>
        )}
      </div>
    </section>
  );
}
