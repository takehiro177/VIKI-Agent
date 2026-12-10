/**
 * The place chip beside a chat pane's other header controls: where this chat works. A worktree
 * chat reads "project › name" with its stage and opens a menu (branch from base, path, Show
 * worktree, Open terminal here); a main checkout or Bot worktree chat is a plain label; a vault
 * chat with shared projects reads "{n} projects" and opens Manage in Projects. Renders nothing
 * when there is no place to show.
 */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useState } from "react";
import { t, tf } from "../../i18n/t";
import type { Stage } from "../../state/stage";
import { StageMark } from "../Projects/StageMark";
import "./ChatPlaceChip.css";

export type ChatPlace =
  | {
      kind: "worktree";
      project: string;
      name: string;
      stage: Stage;
      branch: string;
      base: string;
      path: string;
      onShow: () => void;
      onOpenTerminal: () => void;
    }
  | { kind: "main"; project: string }
  | { kind: "bot"; project: string }
  | { kind: "vault"; count: number; onManage: () => void };

export interface ChatPlaceChipProps {
  place: ChatPlace | null;
}

export function ChatPlaceChip({ place }: ChatPlaceChipProps): ReactElement | null {
  // Radix opens the trigger on pointerdown, which a plain click never synthesizes: the same
  // bridge ModelChip.tsx/HeaderTrail.tsx use.
  const [open, setOpen] = useState(false);
  if (place === null) return null;
  if (place.kind === "main") {
    return (
      <span className="chip chat-place-chip">
        {tf("shell.place.main", { project: place.project })}
      </span>
    );
  }
  if (place.kind === "bot") {
    return (
      <span className="chip chat-place-chip">
        {tf("shell.place.bot", { project: place.project })}
      </span>
    );
  }
  if (place.kind === "vault" && place.count <= 0) return null;

  const trigger =
    place.kind === "worktree" ? (
      <>
        {tf("shell.place.worktree", { project: place.project, name: place.name })}
        <StageMark stage={place.stage} />
      </>
    ) : (
      tf(place.count === 1 ? "shell.place.projects.one" : "shell.place.projects.many", {
        n: place.count,
      })
    );

  return (
    <Dropdown.Root open={open} onOpenChange={setOpen}>
      <Dropdown.Trigger
        className="chip chat-place-chip chat-place-trigger"
        onClick={() => {
          if (!open) setOpen(true);
        }}
      >
        {trigger}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className="chat-place-menu menu-panel"
          aria-label={t("shell.place.label")}
          side="bottom"
          align="end"
          sideOffset={6}
        >
          {place.kind === "worktree" ? (
            <>
              <div className="mi">
                <span>{tf("projects.line.from", { branch: place.branch, base: place.base })}</span>
                <span className="mono d">{place.path}</span>
              </div>
              <Dropdown.Separator className="chat-place-sep" />
              <Dropdown.Item className="mi" onSelect={() => place.onShow()}>
                {t("shell.place.show")}
              </Dropdown.Item>
              <Dropdown.Item className="mi" onSelect={() => place.onOpenTerminal()}>
                {t("shell.place.terminal")}
              </Dropdown.Item>
            </>
          ) : (
            <Dropdown.Item className="mi" onSelect={() => place.onManage()}>
              {t("shell.place.manage")}
            </Dropdown.Item>
          )}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
