import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { useEffect, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import { t, tf } from "../../i18n/t";
import { isMac } from "../../platform";
import type { AgentRow } from "../../state/terminalProtocol";
import type { Terminals } from "../../state/terminals";
import { runInDefault } from "../../state/terminalTabs";
import { AgentIcon } from "../AgentMark/AgentMark";
import { RunInMenu, type RunInPlace } from "./RunInMenu";
import "./NewTerminalMenu.css";

export interface NewTerminalMenuProps {
  /** The client the menu lists agents with (`agents()`); starting is the caller's job. */
  terminals: Pick<Terminals, "agents">;
  /** The eligible active vault and trusted projects, filtered by the caller. */
  vaultId?: string | null;
  folders: readonly WorkspaceJson[];
  worktrees: readonly WorktreeJson[];
  /** Undefined waits for the focused terminal's location. Null allows the default folder. */
  initial: { place: RunInPlace | null | undefined; program: string | null };
  /** Both given: the caller holds the open state. Neither: the menu holds its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onStart: (agent: string, place: RunInPlace) => void;
  onOpenUrl: (url: string) => void;
  onOpenSettings: () => void;
}

const SHELL = "shell";

/** The terminal button beside New session (the terminal icon and a caret): Shell, each installed agent, More agents, and Run in.
 * Opening it focuses the item for `initial.program`, so Enter repeats the last choice. */
export function NewTerminalMenu({
  terminals,
  vaultId = null,
  folders,
  worktrees,
  initial,
  open,
  onOpenChange,
  onStart,
  onOpenUrl,
  onOpenSettings,
}: NewTerminalMenuProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const setOpen = (next: boolean) => {
    if (open === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };

  // State, not a ref: the drawer is found after the trigger mounts, and a read on the first
  // render would see nothing and portal to the body, outside the drawer's focus trap.
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const drawer = trigger?.closest<HTMLElement>(".rail-drawer") ?? undefined;

  // No answer keeps the list of an earlier open: it does not mean that no agent is installed.
  const [agents, setAgents] = useState<readonly AgentRow[] | null>(null);
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    if (!isOpen) return;
    let live = true;
    setUnread(false);
    void terminals.agents().then((rows) => {
      if (!live) return;
      if (rows) setAgents(rows);
      else setUnread(true);
    });
    return () => {
      live = false;
    };
  }, [isOpen, terminals]);
  const installed = agents?.filter((agent) => agent.installed) ?? [];
  const missing = agents?.filter((agent) => !agent.installed) ?? [];

  // A choice made in Run in lasts until the menu closes; the next open starts from `initial`.
  const [chosen, setChosen] = useState<RunInPlace | null>(null);
  useEffect(() => {
    const place = initial.place;
    if (!isOpen) setChosen(null);
    else if (place) setChosen((current) => current ?? place);
  }, [isOpen, initial.place]);
  const target = chosen ?? initial.place;
  const place = runInDefault(null, target ?? null, folders, worktrees, vaultId);
  const changed =
    target && (target.workspaceId !== place?.workspaceId || target.worktreeId !== place.worktreeId);

  const items = useRef(new Map<string, HTMLDivElement>());
  const itemRef = (program: string) => (node: HTMLDivElement | null) => {
    if (node) items.current.set(program, node);
    else items.current.delete(program);
  };

  // The terminal location and agent list can arrive in either order. Move focus once
  // the program items exist, and again when the last program becomes available. Focus
  // that is still on the menu itself or on Shell has not been placed by the owner yet.
  const loaded = agents !== null;
  // State, as the trigger is: Radix mounts the items after the render that opens the menu.
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const programsShown = isOpen && target !== undefined && place !== null && !changed;
  useEffect(() => {
    if (!programsShown || content === null) return;
    const target = loaded ? (initial.program ?? SHELL) : SHELL;
    const wanted = items.current.get(target) ?? items.current.get(SHELL);
    const active = document.activeElement;
    const unplaced =
      active === null ||
      active === document.body ||
      active.getAttribute("role") === "menu" ||
      active === items.current.get(SHELL) ||
      active === trigger;
    if (wanted && unplaced) wanted.focus();
  }, [programsShown, content, loaded, initial.program, trigger]);

  const shortcut = isMac() ? "⌥⇧N" : "Alt+Shift+N";

  return (
    <Dropdown.Root open={isOpen} onOpenChange={setOpen} modal={false}>
      <Dropdown.Trigger
        ref={setTrigger}
        className="new-terminal-trigger"
        aria-label={t("terminals.new")}
        aria-keyshortcuts="Alt+Shift+N"
        title={`${t("terminals.new")} (${shortcut})`}
      >
        <AgentIcon agent={initial.program ?? SHELL} size={16} />
        <span className="new-terminal-caret" aria-hidden="true">
          ▾
        </span>
      </Dropdown.Trigger>
      <Dropdown.Portal container={drawer}>
        <Dropdown.Content
          ref={setContent}
          className="new-terminal-menu menu-panel"
          align="start"
          sideOffset={6}
          collisionPadding={8}
        >
          {target === undefined ? (
            <p className="new-terminal-note" role="status">
              {t("terminals.starting")}
            </p>
          ) : place === null ? (
            <>
              <p className="new-terminal-note">{t("terminals.no_folders")}</p>
              <Dropdown.Item
                ref={itemRef("settings")}
                className="mi"
                onSelect={() => onOpenSettings()}
              >
                {t("terminals.open_workspaces")}
              </Dropdown.Item>
            </>
          ) : changed ? (
            <p className="new-terminal-note" role="alert">
              {t("terminals.changed")}
            </p>
          ) : (
            <>
              {place.workspaceId === vaultId && (
                <p className="new-terminal-note">
                  {tf("terminals.vault_permissions", {
                    name: folders.find((folder) => folder.workspace_id === vaultId)?.name ?? "",
                  })}
                </p>
              )}
              <Dropdown.Item
                ref={itemRef(SHELL)}
                className="mi"
                onSelect={() => onStart(SHELL, place)}
              >
                <AgentIcon agent={SHELL} size={16} />
                <span className="new-terminal-label">{t("terminals.shell")}</span>
              </Dropdown.Item>
              {installed.map((agent) => (
                <Dropdown.Item
                  key={agent.id}
                  ref={itemRef(agent.id)}
                  className="mi"
                  onSelect={() => onStart(agent.id, place)}
                >
                  <AgentIcon agent={agent.id} label={agent.label} size={16} />
                  <span className="new-terminal-label">{agent.label}</span>
                </Dropdown.Item>
              ))}
              {agents === null && (
                <p className="new-terminal-note" role="status">
                  {t(unread ? "terminals.agents_unread" : "terminals.loading_agents")}
                </p>
              )}
              {missing.length > 0 && (
                <Dropdown.Sub>
                  <Dropdown.SubTrigger className="mi">
                    {t("terminals.more_agents")}
                  </Dropdown.SubTrigger>
                  <Dropdown.Portal container={drawer}>
                    <Dropdown.SubContent
                      className="new-terminal-menu menu-panel"
                      sideOffset={6}
                      collisionPadding={8}
                    >
                      <p className="new-terminal-note">{t("terminals.more_agents_note")}</p>
                      {missing.map((agent) => (
                        <Dropdown.Item
                          key={agent.id}
                          className="mi"
                          onSelect={() => onOpenUrl(agent.url)}
                        >
                          <AgentIcon agent={agent.id} label={agent.label} size={16} />
                          <span className="new-terminal-label">
                            {tf("terminals.get", { label: agent.label })}
                          </span>
                        </Dropdown.Item>
                      ))}
                    </Dropdown.SubContent>
                  </Dropdown.Portal>
                </Dropdown.Sub>
              )}
              <Dropdown.Separator className="new-terminal-sep" />
            </>
          )}
          {target !== undefined && place && (
            <RunInMenu
              folders={folders}
              worktrees={worktrees}
              place={changed ? null : place}
              onChange={setChosen}
              portalContainer={drawer ?? null}
            />
          )}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
