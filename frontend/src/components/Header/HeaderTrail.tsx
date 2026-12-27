/** The header's right-hand trail: the running-agents pill, the permission-mode chip, the search
 * button, and whatever the caller appends after them (today, the ⋯ menu) — one owner for the
 * row's single `margin-left: auto` and its order. The mode chip is Radix Dropdown wired the same
 * way Composer/ModelChip.tsx wires its own: controlled `open` plus a click guard, because Radix
 * opens a trigger on pointerdown, which a plain `click` never synthesizes (see that file's own
 * comment for why the `if (!open)` guard, not an unconditional `setOpen(true)`, is load-bearing).
 * Its dropdown reuses ModelChip.css's row classes (`.chip-menu`, `.chip-check`, `.chip-model-*`)
 * rather than redefining them, hence the direct import below. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, type ReactNode, type Ref, useState } from "react";
import type { Key } from "../../i18n/index";
import { t } from "../../i18n/t";
import { isMac } from "../../platform";
import { CODEX_MODES, type CodexMode } from "../../state/chatAgents";
import { Spinner } from "../Loading/Loading";
import "./HeaderTrail.css";
import "../Composer/ModelChip.css";

export type ModeChoice = "default" | "acceptEdits" | "auto" | "plan" | CodexMode;

export interface ToolsToggle {
  historyOnly?: boolean;
  open: boolean;
  panelId: string;
  onToggle: () => void;
  buttonRef: Ref<HTMLButtonElement>;
}

interface ModeItem {
  value: ModeChoice;
  label: string;
  description?: string;
  descriptionKey?: Key;
}

const CLAUDE_ITEMS: readonly ModeItem[] = [
  {
    value: "default",
    label: "Manual",
    description: "",
    descriptionKey: "settings.mode.manual.desc",
  },
  {
    value: "acceptEdits",
    label: "Accept edits",
    description: "",
    descriptionKey: "settings.mode.accept_edits.desc",
  },
  { value: "auto", label: "Auto", description: "A safety check approves routine actions" },
  { value: "plan", label: "Plan", description: "Plans first; changes nothing until you approve" },
];

const itemsOf = (codex: boolean, codexBot = false): readonly ModeItem[] =>
  codex
    ? CODEX_MODES.map((value) => ({
        value,
        label: t(`settings.value.chat_codex_mode.${value}`),
        descriptionKey: codexBot
          ? (`codex.mode.bot.${value}` as const)
          : (`codex.mode.${value}` as const),
      }))
    : CLAUDE_ITEMS;

/** A mode as the chip names it. The CLI sometimes reports "manual" for the same choice
 * `session.set_mode` sends as "default". */
export const modeName = (mode: string, codex: boolean): string =>
  itemsOf(codex).find((item) => item.value === (mode === "manual" ? "default" : mode))?.label ??
  mode;

const WORKER_MODE_TITLE =
  "Set when another chat started this one. See Hand work to other agents in Settings.";

export function HeaderTrail({
  running = 0,
  onShowRuns,
  mode = "",
  modeLocked = false,
  confirmCurrentMode = false,
  onMode,
  codex = false,
  codexBot = false,
  codexWorker = false,
  readOnly = false,
  tools,
  children,
}: {
  running?: number;
  onShowRuns?: () => void;
  mode?: string;
  /** `"loading"`: the session that holds the mode is still on its way. */
  modeLocked?: boolean | "loading";
  confirmCurrentMode?: boolean;
  onMode?: (mode: ModeChoice) => void;
  codex?: boolean;
  codexBot?: boolean;
  codexWorker?: boolean;
  /** The chat reads a copy for another one: there is no mode to choose. */
  readOnly?: boolean;
  tools?: ToolsToggle;
  children?: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const current = mode === "manual" ? "default" : mode;
  const items = itemsOf(codex, codexBot);
  const label = modeName(mode, codex);
  const modeTitle =
    modeLocked === "loading"
      ? t("common.state.loading")
      : modeLocked
        ? codex
          ? "Change permissions between turns"
          : "Set by the bound profile"
        : "Permission mode for this chat";
  const findLabel = tools?.historyOnly
    ? "Send history"
    : `Find, select and export (${isMac() ? "⌘F" : "Ctrl+F"})`;

  return (
    <div className="header-trail">
      {running > 0 && onShowRuns ? (
        <button
          type="button"
          className="agents-pill"
          title="Show their runs in the VIKI panel"
          onClick={onShowRuns}
        >
          <Spinner className="agents-pill-ring" />
          {running === 1 ? "1 subagent running" : `${running} subagents running`}
        </button>
      ) : null}
      {codex && codexBot && <span className="bot-mode">Codex</span>}
      {readOnly ? (
        <button
          type="button"
          className="mode-chip"
          disabled
          title={t("handover.read_only.why")}
          aria-label={`Mode: ${t("handover.read_only")}. ${t("handover.read_only.why")}`}
        >
          {t("handover.read_only")}
        </button>
      ) : mode && codexWorker ? (
        <button
          type="button"
          className="mode-chip"
          disabled
          title={WORKER_MODE_TITLE}
          aria-label={`Mode: ${label}. ${WORKER_MODE_TITLE}`}
        >
          {label}
        </button>
      ) : mode && onMode ? (
        <Dropdown.Root open={open} onOpenChange={setOpen}>
          <Dropdown.Trigger
            className="mode-chip"
            disabled={Boolean(modeLocked)}
            title={modeTitle}
            aria-label={`Mode: ${label}. Change mode`}
            onClick={() => {
              if (!open) setOpen(true);
            }}
          >
            {label}
            <span aria-hidden="true">▾</span>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content
              className="chip-menu menu-panel permission-menu"
              side="bottom"
              align="end"
              sideOffset={6}
              collisionPadding={8}
            >
              <Dropdown.Label className="lbl">Mode</Dropdown.Label>
              {items.map((item) => (
                <Dropdown.Item
                  key={item.value}
                  disabled={Boolean(modeLocked)}
                  className={`mi${item.value === current ? " on" : ""}`}
                  onSelect={() => {
                    if (confirmCurrentMode || item.value !== current) onMode(item.value);
                  }}
                >
                  <span className="chip-check">{item.value === current ? "✓" : ""}</span>
                  <span className="chip-model-text">
                    <span className="chip-model-label">{item.label}</span>
                    <span className="d chip-model-desc">
                      {item.descriptionKey ? t(item.descriptionKey) : item.description}
                    </span>
                  </span>
                </Dropdown.Item>
              ))}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      ) : null}
      {tools ? (
        <button
          type="button"
          className="header-tools-button"
          ref={tools.buttonRef}
          aria-label={findLabel}
          title={tools.historyOnly ? findLabel : `${findLabel} · Send history`}
          aria-expanded={tools.open}
          aria-controls={tools.panelId}
          onClick={tools.onToggle}
        >
          <svg className="ico" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" />
          </svg>
        </button>
      ) : null}
      {children}
    </div>
  );
}
