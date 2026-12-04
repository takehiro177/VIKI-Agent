import type { ReactNode } from "react";
import { isMac } from "../../platform";
import { Icon, type IconName } from "../Icon/Icon";
import "./LeftRail.css";

export type RailDestination =
  | "chat"
  | "capabilities"
  | "messaging"
  | "bots"
  | "kanban"
  | "vault"
  | "agents"
  | "routines"
  | "projects"
  | "decision";

const DESTINATIONS: Record<RailDestination, { label: string; icon: IconName }> = {
  chat: { label: "Chat", icon: "chat" },
  capabilities: { label: "Capabilities", icon: "capabilities" },
  messaging: { label: "Messaging", icon: "messaging" },
  bots: { label: "Bots", icon: "bots" },
  kanban: { label: "Kanban", icon: "kanban" },
  vault: { label: "Vault", icon: "folder" },
  agents: { label: "Agents", icon: "agents" },
  routines: { label: "Routines", icon: "routines" },
  projects: { label: "Projects", icon: "code" },
  decision: { label: "Decision", icon: "decision" },
};

export interface LeftRailProps {
  onSearch?: () => void;
  onNewConversation?: (modalOrigin?: HTMLElement) => void;
  /** Refused creation actions stay focusable so their readiness reason can be announced. */
  newSession?: { disabled: boolean; describedBy?: string };
  onNavigate?: (destination: RailDestination, modalOrigin?: HTMLElement) => void;
  destinations?: readonly RailDestination[];
  /** Destinations that keep their slot but cannot be used yet. */
  waiting?: readonly RailDestination[];
  currentView?: string;
  routinesAttention?: number;
  /** Kanban cards waiting for the owner; drawn like `routinesAttention`. */
  kanbanNeeds?: number;
  workspace?: { label: string; detail?: string };
  onWorkspace?: (modalOrigin?: HTMLElement) => void;
  /** The New menu, drawn on New session's row right after it. */
  newMenu?: ReactNode;
  /** Live now, between the destinations and the list: it stays in view while the list scrolls. */
  live?: ReactNode;
  /** The Bots section: the first thing inside the scrolling list, above the session list. */
  bots?: ReactNode;
  /** Folds the session list under a "Chats" heading; drawn only beside `bots`. */
  chatsFold?: { open: boolean; onToggle(): void };
  /** The existing session list and its controls. */
  children?: ReactNode;
}

/** Optional destinations share App's navigation actions; the session list stays in its slot. */
export function LeftRail({
  onSearch,
  onNewConversation,
  newSession,
  onNavigate,
  destinations = ["chat", "capabilities"],
  waiting = [],
  currentView,
  routinesAttention = 0,
  kanbanNeeds = 0,
  workspace,
  onWorkspace,
  newMenu,
  live,
  bots,
  chatsFold,
  children,
}: LeftRailProps) {
  // Without `bots` the list is exactly the children, so callers that never pass it keep their DOM.
  const sessions = bots ? (
    <>
      {bots}
      {chatsFold ? (
        // Not a `.lbl`: the day labels are the only `.lbl` inside the list.
        <div className="rail-fold-head">
          <button
            type="button"
            className="rail-fold"
            aria-expanded={chatsFold.open}
            onClick={chatsFold.onToggle}
          >
            <Icon name="chevron" size={12} />
            <span className="rail-fold-label">Chats</span>
          </button>
        </div>
      ) : null}
      {chatsFold && !chatsFold.open ? null : children}
    </>
  ) : (
    children
  );
  const newButton = onNewConversation ? (
    <button
      type="button"
      className="rail-nav-button rail-new new-session"
      data-region="new-session"
      aria-disabled={newSession?.disabled === true ? true : undefined}
      aria-describedby={newSession?.disabled ? newSession.describedBy : undefined}
      onClick={(event) => {
        if (newSession?.disabled) return;
        onNewConversation(
          event.currentTarget.closest<HTMLElement>('[aria-modal="true"]') ?? undefined,
        );
      }}
    >
      <Icon name="plus" />
      <span>New session</span>
    </button>
  ) : null;
  return (
    <nav className="left-rail" data-region="left-rail" aria-label="Navigation and sessions">
      {onNewConversation ? (
        <div className="rail-navigation">
          {newButton && newMenu ? (
            // The navigation is a one-column grid, so the button and the menu share one item.
            <div className="rail-new-split">
              {newButton}
              {newMenu}
            </div>
          ) : (
            newButton
          )}
        </div>
      ) : null}
      <button type="button" className="rail-search" onClick={onSearch}>
        <Icon name="search" size={14} />
        <span>Search sessions</span>
        <span className="rail-search-hint mono">{isMac() ? "⌘K" : "Ctrl K"}</span>
      </button>
      {onNavigate ? (
        // One row of icons under Search. An icon draws no label, so its name is both the
        // accessible name and the tooltip, and a count rides on its corner.
        <nav className="rail-icons" aria-label="Destinations">
          {destinations.map((destination) => {
            const attention =
              destination === "routines"
                ? routinesAttention
                : destination === "kanban"
                  ? kanbanNeeds
                  : 0;
            const name =
              attention <= 0
                ? DESTINATIONS[destination].label
                : `${DESTINATIONS[destination].label}, ${attention} need you`;
            return (
              <button
                type="button"
                key={destination}
                className="rail-nav-button rail-icon"
                disabled={waiting.includes(destination)}
                aria-label={name}
                title={name}
                aria-current={currentView === destination ? "page" : undefined}
                onClick={(event) =>
                  onNavigate(
                    destination,
                    event.currentTarget.closest<HTMLElement>('[aria-modal="true"]') ?? undefined,
                  )
                }
              >
                <Icon name={DESTINATIONS[destination].icon} />
                {attention > 0 ? (
                  <span className="rail-count" aria-hidden="true">
                    {attention}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
      ) : null}
      {live ? (
        // One box for both lists, so Live now's share is of what the navigation and the footer
        // leave, never of the whole rail.
        <div className="rail-lists">
          <div className="rail-live">{live}</div>
          <div className="rail-sessions">{sessions}</div>
        </div>
      ) : (
        <div className="rail-sessions">{sessions}</div>
      )}
      {workspace || onWorkspace ? (
        <div className="rail-footer">
          {onWorkspace ? (
            <button
              type="button"
              className="rail-workspace"
              aria-label="Choose workspace"
              onClick={(event) =>
                onWorkspace(
                  event.currentTarget.closest<HTMLElement>('[aria-modal="true"]') ?? undefined,
                )
              }
            >
              <Icon name="folder" />
              <span>
                <strong>{workspace?.label ?? "Workspace"}</strong>
                {workspace?.detail ? <small>{workspace.detail}</small> : null}
              </span>
            </button>
          ) : (
            <div className="rail-workspace">
              <span>
                <strong>{workspace?.label}</strong>
                {workspace?.detail ? <small>{workspace.detail}</small> : null}
              </span>
            </div>
          )}
          <small className="rail-local">Local app · Claude permissions</small>
        </div>
      ) : null}
    </nav>
  );
}
