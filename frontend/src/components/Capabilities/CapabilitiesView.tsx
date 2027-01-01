import { type ReactNode, type Ref, useId, useRef, useState } from "react";
import type { InventoryApi } from "../../clients/conversations/inventoryApi";
import type { NativeAssetsApi } from "../../clients/profiles/nativeAssetsApi";
import { Icon } from "../Icon/Icon";
import { InventoryCapabilities } from "./InventoryCapabilities";
import { NativeCapabilities } from "./NativeCapabilities";
import {
  type InventoryChat,
  listingChats,
  STATUS_WORDS,
  useChatInventory,
} from "./useChatInventory";
import "./CapabilitiesView.css";

const TABS = ["Skills", "Subagents", "Tools", "Plugins"] as const;
const ICONS = {
  Skills: "document",
  Subagents: "agents",
  Tools: "terminal",
  Plugins: "plug",
} as const;
type Tab = (typeof TABS)[number];

export interface CapabilitiesViewProps {
  headingRef?: Ref<HTMLHeadingElement>;
  nativeApi?: NativeAssetsApi;
  inventoryApi?: InventoryApi;
  chats: readonly InventoryChat[];
  /** The chat the person was last in; it opens first while it runs. */
  preferredChatId?: string | undefined;
  canManageNative?: boolean;
  native?: ReactNode;
}

export function CapabilitiesView(props: CapabilitiesViewProps) {
  const id = useId();
  const [tab, setTab] = useState<Tab>("Skills");
  const [skillSource, setSkillSource] = useState<"catalog" | "live" | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const chats = listingChats(props.chats);
  // Arrow navigation crosses Subagents. Keep the chat observation for the whole page.
  const observation = useChatInventory(props.inventoryApi, chats, props.preferredChatId);
  const { chat, current } = observation;
  const liveSkills = skillSource ? skillSource === "live" : chat !== undefined;
  const catalog = !liveSkills || !props.inventoryApi;
  const broken =
    current && "inventory" in current
      ? (current.inventory.mcp_servers ?? []).filter(
          (server) => server.status === "failed" || server.status === "needs-auth",
        )
      : [];
  const canManage = props.canManageNative && props.native != null;
  function focusTab(name: Tab) {
    setTab(name);
    buttons.current[TABS.indexOf(name)]?.focus();
  }

  return (
    <section className="capabilities-view" aria-label="Capabilities">
      <h1 className="page-title" ref={props.headingRef} tabIndex={-1}>
        Capabilities
      </h1>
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
            aria-controls={`${id}-panel`}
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
              focusTab(TABS[next] as Tab);
            }}
          >
            <Icon name={ICONS[name]} />
            {name}
          </button>
        ))}
      </div>
      {chat && broken.length > 0 && (
        <section className="capabilities-attention" aria-label="Connections that are not working">
          <p>Connections that are not working in {chat.title}:</p>
          <ul>
            {broken.map((server, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: provider names can repeat in this read-only snapshot.
              <li key={index}>
                <strong>{server.name}</strong>: {STATUS_WORDS[server.status]}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`}>
        {tab === "Skills" && props.nativeApi && props.inventoryApi && (
          <fieldset aria-label="Skill source" className="capabilities-source">
            <button
              type="button"
              aria-pressed={!liveSkills}
              onClick={() => setSkillSource("catalog")}
            >
              <Icon name="folder" size={14} />
              Claude Code catalog
            </button>
            <button type="button" aria-pressed={liveSkills} onClick={() => setSkillSource("live")}>
              <Icon name="chat" size={14} />
              Running chat skills
            </button>
          </fieldset>
        )}
        {tab === "Skills" && !props.nativeApi && (
          <p>Native skill discovery is unavailable in this environment.</p>
        )}
        {tab === "Subagents" ? (
          <>
            {canManage && (
              <div className="capabilities-row">
                <h2>Claude Code catalog</h2>
                <button
                  type="button"
                  className="btn alt sm"
                  onClick={() => {
                    setSkillSource("catalog");
                    focusTab("Skills");
                  }}
                >
                  Browse Skills
                </button>
              </div>
            )}
            {props.native ?? <p>Native subagent discovery is unavailable in this environment.</p>}
          </>
        ) : tab === "Skills" && catalog && props.nativeApi ? (
          <NativeCapabilities
            api={props.nativeApi}
            onManage={canManage ? () => focusTab("Subagents") : undefined}
            // A catalog in use stays when a chat starts; an untouched one gives way to its skills.
            onUse={() => setSkillSource("catalog")}
          />
        ) : props.inventoryApi ? (
          <InventoryCapabilities
            observation={observation}
            chats={chats}
            category={tab === "Tools" ? "tools" : tab === "Plugins" ? "plugins" : "skills"}
          />
        ) : tab !== "Skills" ? (
          <p>Session inventory is unavailable in this environment.</p>
        ) : null}
      </div>
    </section>
  );
}
