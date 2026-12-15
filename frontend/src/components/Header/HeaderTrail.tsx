/** The header's right-hand trail: the running-agents pill, the permission-mode chip, the search
 * button, and whatever the caller appends after them (today, the ⋯ menu) — one owner for the
 * row's single `margin-left: auto` and its order. The mode chip is Radix Dropdown wired the same
 * way Composer/ModelChip.tsx wires its own: controlled `open` plus a click guard, because Radix
 * opens a trigger on pointerdown, which a plain `click` never synthesizes (see that file's own
 * comment for why the `if (!open)` guard, not an unconditional `setOpen(true)`, is load-bearing).
 * Its dropdown reuses ModelChip.css's row classes (`.chip-menu`, `.chip-check`, `.chip-model-*`)
 * rather than redefining them, hence the direct import below. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, type ReactNode, type Ref, useId, useState } from "react";
import type { Key } from "../../i18n/index";
import { t } from "../../i18n/t";
import { isMac } from "../../platform";
import { Spinner } from "../Loading/Loading";
import "./HeaderTrail.css";
import "../Composer/ModelChip.css";

export type ModeChoice = "default" | "acceptEdits" | "auto" | "plan";
type CodexAccess = "read-only" | "vault-edits" | "vault-edits-unavailable";

interface CodexAccessControl {
  kind: "vault" | "host";
  enabled: boolean;
  disabled: boolean;
  onChange: (allow: boolean) => void;
  root?: string;
}

const CODEX_ACCESS = {
  "read-only": ["codex.access.read_only", "codex.access.read_only_detail"],

  "vault-edits-unavailable": ["codex.access.read_only", "codex.access.vault_edits_unavailable"],
} as const;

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

const MODE_ITEMS: readonly ModeItem[] = [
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

export function HeaderTrail({
  running = 0,
  onShowRuns,
  mode = "",
  modeLocked = false,
  onMode,
  codexAccess,
  codexAccessControl,
  tools,
  children,
}: {
  running?: number;
  onShowRuns?: () => void;
  mode?: string;
  modeLocked?: boolean;
  onMode?: (mode: ModeChoice) => void;
  codexAccess?: CodexAccess | undefined;
  codexAccessControl?: CodexAccessControl | undefined;
  tools?: ToolsToggle;
  children?: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const accessDetails = useId();
  // The CLI sometimes reports "manual" for the same choice `session.set_mode` sends as
  // "default"; folding it in here makes both the checkmark and the label fall out of one lookup.
  const current = mode === "manual" ? "default" : mode;
  const vaultMode = codexAccess === "vault-edits";
  const access = codexAccess && codexAccess !== "vault-edits" ? CODEX_ACCESS[codexAccess] : null;
  const items = MODE_ITEMS;
  const label = items.find((item) => item.value === current)?.label ?? mode;
  const modeTitle = vaultMode
    ? t(modeLocked ? "codex.access.vault_mode_locked" : "codex.access.vault_edits_detail")
    : modeLocked
      ? "Set by the bound profile"
      : "Permission mode for this chat";
  const findLabel = tools?.historyOnly
    ? "Send history"
    : `Find, select and export (${isMac() ? "⌘F" : "Ctrl+F"})`;
  const host = codexAccessControl?.kind === "host";
  const accessLabel = t(host ? "codex.access.allow_host" : "codex.access.allow_vault_edits");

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
      {access && !codexAccessControl ? (
        <span className="mode-chip mode-chip-static" title={t(access[1])}>
          {t(access[0])}
        </span>
      ) : access || (mode && onMode) ? (
        <Dropdown.Root open={open} onOpenChange={setOpen}>
          <Dropdown.Trigger
            className="mode-chip"
            disabled={!access && modeLocked && !codexAccessControl}
            title={codexAccessControl?.root ?? (access ? t(access[1]) : modeTitle)}
            aria-label={
              access
                ? undefined
                : `Mode: ${label}. Change mode${host && codexAccessControl?.enabled ? ` · ${t("codex.access.host_enabled")}` : ""}`
            }
            onClick={() => {
              if (!open) setOpen(true);
            }}
          >
            {access ? t(access[0]) : label}
            {host && codexAccessControl?.enabled ? ` · ${t("codex.access.host_enabled")}` : null}
            <span aria-hidden="true">▾</span>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content
              className="chip-menu menu-panel permission-menu"
              side="bottom"
              align="end"
              sideOffset={6}
            >
              {mode && onMode ? (
                <>
                  <Dropdown.Label className="lbl">
                    {access && !host ? "Mode when vault edits are allowed" : "Mode"}
                  </Dropdown.Label>
                  {items.map((item) => (
                    <Dropdown.Item
                      key={item.value}
                      disabled={modeLocked}
                      className={`mi${item.value === current ? " on" : ""}`}
                      onSelect={() => {
                        if (item.value !== current) onMode?.(item.value);
                      }}
                    >
                      <span className="chip-check">{item.value === current ? "✓" : ""}</span>
                      <span className="chip-model-text">
                        <span className="chip-model-label">{item.label}</span>
                        <span className="d chip-model-desc">
                          {codexAccess
                            ? t(`codex.mode.${item.value}`)
                            : item.descriptionKey
                              ? t(item.descriptionKey)
                              : item.description}
                        </span>
                      </span>
                    </Dropdown.Item>
                  ))}
                </>
              ) : null}
              {codexAccessControl ? (
                <>
                  {mode && onMode ? <Dropdown.Separator className="sep" /> : null}
                  <Dropdown.CheckboxItem
                    className="mi"
                    checked={codexAccessControl.enabled}
                    disabled={codexAccessControl.disabled}
                    onCheckedChange={codexAccessControl.onChange}
                    aria-label={accessLabel}
                    aria-describedby={accessDetails}
                  >
                    <span className="chip-check">
                      <Dropdown.ItemIndicator>✓</Dropdown.ItemIndicator>
                    </span>
                    <span className="chip-model-text" id={accessDetails}>
                      <span className="chip-model-label">{accessLabel}</span>
                      <span className="d chip-model-desc">
                        {t(
                          host
                            ? "codex.access.host_detail"
                            : "codex.access.vault_write_control_detail",
                        )}
                      </span>
                      {codexAccessControl.root ? (
                        <span className="d mono chip-model-desc">{codexAccessControl.root}</span>
                      ) : null}
                    </span>
                  </Dropdown.CheckboxItem>
                </>
              ) : null}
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
